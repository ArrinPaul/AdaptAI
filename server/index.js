// AdaptAI backend: holds the AI keys, signs users in, rate-limits, and makes the AI calls.
// Prompts are built here, so an account can only rewrite or ask, not use the keys for anything else.
// Run: npm start (reads .env). Needs Node 22.13+ for the built-in SQLite.
// shortcut: rate limits live in memory, so run ONE process; move them to a shared store before adding more.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { fitParagraphs, buildRewritePrompt, parseRewrite, buildAskPrompt, buildExplainPrompt } = require('../extension/lib/core.js');

const scrypt = promisify(crypto.scrypt);
const MAX_BODY = 128 * 1024; // 20,000 characters of page text in Hindi or Tamil take 60 KB
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;
const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_TRIES = 5;
const DAY_MS = 24 * 3600 * 1000;
const TERMS_VERSION = '2026-12-22'; // change it with terms.html
// No brackets, quotes or commas: mail systems read `name<address>` as another way to write the same address.
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,250}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });
const text = (v) => (typeof v === 'string' ? v : '');

// One home or office usually holds a whole /64 block of IPv6 addresses, so the block counts as one.
function network(address = '') {
  if (!address.includes(':')) return address;
  if (address.includes('.')) return address.split(':').at(-1);
  const [head, tail] = address.split('::').map((part) => part.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':');
}

// Sends one plain-text email from a Gmail account, over an encrypted connection from the first byte.
// The address and text must be plain ASCII without line breaks in the headers; EMAIL_RE and the check below see to that.
async function sendGmail({ user, password, to, subject, body }, connect = () => tls.connect({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' })) {
  if (/[^\x21-\x7e]/.test(to)) throw new Error('Gmail needs an address in plain English letters');
  const socket = connect();
  socket.on('error', () => {}); // reported by the read below
  const timer = setTimeout(() => socket.destroy(new Error('Gmail did not answer in time')), 15000);
  const chunks = socket.setEncoding('utf8')[Symbol.asyncIterator]();
  let buffer = '';
  // A reply ends with a line that has a space after its number: "250-more", then "250 done".
  async function say(line, expected) {
    if (line) socket.write(`${line}\r\n`);
    let end;
    while (!(end = /^\d{3} .*\r?\n/m.exec(buffer))) {
      const { value, done } = await chunks.next();
      if (done) throw new Error('Gmail closed the connection');
      buffer += value;
    }
    buffer = buffer.slice(end.index + end[0].length);
    if (!end[0].startsWith(expected)) throw new Error(`Gmail answered: ${end[0].trim()}`);
  }
  try {
    await say('', '220');
    await say('EHLO adaptai', '250');
    // Google shows an app password in groups of four letters. The spaces are not part of it.
    await say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${password.replace(/\s/g, '')}`).toString('base64')}`, '235');
    await say(`MAIL FROM:<${user}>`, '250');
    await say(`RCPT TO:<${to}>`, '250');
    await say('DATA', '354');
    await say([`From: AdaptAI <${user}>`, `To: <${to}>`, `Subject: ${subject}`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', ...body.split('\n'), '.'].join('\r\n'), '250');
    socket.write('QUIT\r\n');
  } finally { clearTimeout(timer); socket.end(); socket.unref(); }
}

// Sliding window: returns true once `key` has made more than `max` calls in `windowMs`. `count` false only looks.
function createLimiter(max, windowMs) {
  const hits = new Map();
  // Forget keys (some are internet addresses) once their window has passed.
  setInterval(() => { for (const [k, t] of hits) if (Date.now() - t.at(-1) > windowMs) hits.delete(k); }, windowMs).unref();
  const limited = (key, count = true) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return true;
    if (count) hits.set(key, [...recent, now]);
    return false;
  };
  limited.forget = (key) => hits.delete(key);
  return limited;
}

function createApp({ env = process.env, fetchImpl = fetch, gmail = sendGmail, usersFile = env.USERS_FILE || path.join(__dirname, 'users.db') } = {}) {
  const secret = env.TOKEN_SECRET;
  if (!secret || secret.length < 16 || secret.startsWith('change-me')) throw new Error('Set TOKEN_SECRET to 16+ random characters');
  const geminiModel = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const groqModel = env.GROQ_MODEL || 'openai/gpt-oss-120b';

  const perUserDaily = Number(env.DAILY_PER_USER) || 100;
  const totalDaily = Number(env.DAILY_TOTAL) || 2000; // the spending cap: AI requests a day for everyone together
  const resendOn = Boolean(env.RESEND_API_KEY && env.MAIL_FROM); // used first when both are filled in
  const gmailOn = !resendOn && Boolean(env.GMAIL_USER && env.GMAIL_APP_PASSWORD);
  const mailOn = resendOn || gmailOn;

  // Email addresses are never stored. An account is found by a keyed hash of its address, which people type
  // each time. Changing DATA_KEY makes existing accounts unreachable, so keep it when TOKEN_SECRET changes.
  const dataKey = env.DATA_KEY || secret;
  const userId = (email) => crypto.createHmac('sha256', dataKey).update(`email:${email.normalize('NFC').toLowerCase()}`).digest('base64url');

  const db = new DatabaseSync(usersFile);
  db.exec('PRAGMA busy_timeout = 3000'); // wait for a backup or another tool instead of failing at once
  db.exec('PRAGMA secure_delete = ON'); // deleted accounts are overwritten, not only unlinked
  db.exec('CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, created TEXT NOT NULL) STRICT');
  if (db.prepare('PRAGMA user_version').get().user_version < 1) {
    // Accounts made before email checks existed count as verified.
    db.exec(`BEGIN;
      ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE users ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
      CREATE TABLE codes (email TEXT PRIMARY KEY, code TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE usage (day TEXT NOT NULL, email TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, email)) STRICT;
      PRAGMA user_version = 1;
      COMMIT`);
  }
  if (db.prepare('PRAGMA user_version').get().user_version < 2) {
    db.exec('BEGIN; ALTER TABLE users RENAME COLUMN email TO id; ALTER TABLE codes RENAME COLUMN email TO id; ALTER TABLE usage RENAME COLUMN email TO id; ALTER TABLE users ADD COLUMN terms TEXT; DELETE FROM codes');
    for (const table of ['users', 'usage']) {
      const change = db.prepare(`UPDATE ${table} SET id = ? WHERE id = ?`);
      for (const { id } of db.prepare(`SELECT DISTINCT id FROM ${table}`).all()) change.run(userId(id), id);
    }
    db.exec('PRAGMA user_version = 2; COMMIT; VACUUM');
  }
  const findUser = db.prepare('SELECT salt, hash, verified, version, created, terms FROM users WHERE id = ?');
  // Signing up again replaces an account only while its email was never confirmed.
  const addUser = db.prepare(`INSERT INTO users (id, salt, hash, created, verified, terms, version) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET terms = excluded.terms, created = excluded.created, salt = excluded.salt, hash = excluded.hash, verified = excluded.verified, version = excluded.version WHERE verified = 0`);
  // Random, so a token from a deleted account never fits a new account with the same address.
  const newVersion = () => crypto.randomInt(1, 2 ** 47);
  const setVerified = db.prepare('UPDATE users SET verified = 1 WHERE id = ?');
  const setPassword = db.prepare('UPDATE users SET salt = ?, hash = ?, verified = 1, version = ? WHERE id = ?');
  const saveCode = db.prepare('INSERT OR REPLACE INTO codes (id, code, expires) VALUES (?, ?, ?)');
  const tryCode = db.prepare('UPDATE codes SET tries = tries + 1 WHERE id = ? AND expires > ? AND tries < ? RETURNING code');
  const dropCode = db.prepare('DELETE FROM codes WHERE id = ?');
  const addUsage = db.prepare('INSERT INTO usage (day, id, count) VALUES (?, ?, 1) ON CONFLICT (day, id) DO UPDATE SET count = count + 1');
  const dropUsage = db.prepare('UPDATE usage SET count = count - 1 WHERE day = ? AND id = ?');
  const usageToday = db.prepare('SELECT COALESCE(SUM(count), 0) AS total, COALESCE(SUM(CASE WHEN id = ? THEN count END), 0) AS mine FROM usage WHERE day = ?');

  const listUsage = db.prepare('SELECT day, count FROM usage WHERE id = ? ORDER BY day');

  // Keep nothing longer than PRIVACY.md says.
  function cleanUp() {
    const before = (days) => new Date(Date.now() - days * DAY_MS).toISOString();
    db.prepare('DELETE FROM codes WHERE expires < ?').run(Date.now());
    db.prepare('DELETE FROM usage WHERE day < ?').run(before(366).slice(0, 10));
    db.prepare('DELETE FROM users WHERE verified = 0 AND created < ?').run(before(7));
    // Today's count outlives a deleted account, so deleting and signing up again does not reset the daily limits.
    db.prepare('DELETE FROM usage WHERE day < ? AND id NOT IN (SELECT id FROM users)').run(before(0).slice(0, 10));
  }
  cleanUp();
  const cleaner = setInterval(() => { try { cleanUp(); } catch (e) { console.error('[clean-up] failed, will try again:', e.message); } }, 3600 * 1000);
  cleaner.unref();

  const aiLimited = createLimiter(30, 60 * 1000); // per account
  const authLimited = createLimiter(20, 15 * 60 * 1000); // per IP, all account actions together
  const guessLimited = createLimiter(50, 3600 * 1000); // wrong passwords per account, from all addresses together
  // Per inbox and sender, so a stranger's requests do not use up the owner's, and in total, so nobody can flood an inbox.
  const mailLimited = createLimiter(3, 15 * 60 * 1000);
  const inboxLimited = createLimiter(12, 60 * 60 * 1000);
  const gmailLimited = createLimiter(400, DAY_MS); // Gmail allows about 500 a day, and may block an account that goes over

  const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  // The version changes with the password, which signs out every other device.
  function makeToken(id, version) {
    const body = Buffer.from(JSON.stringify({ id, version, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
    return `${body}.${sign(body)}`;
  }
  function verifyToken(token) {
    const [body, sig] = String(token || '').split('.');
    if (!body || !sig) return null;
    const good = Buffer.from(sign(body));
    const given = Buffer.from(sig);
    if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()); // safe: we signed it
    return p.exp > Date.now() && findUser.get(p.id || '')?.version === p.version ? p.id : null;
  }
  const hash = async (pw, salt) => (await scrypt(pw, salt, 64)).toString('hex');

  async function post(url, headers, body) {
    const r = await fetchImpl(url, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  const providers = {
    async gemini({ systemInstruction, userContent }, json) {
      const data = await post(`https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent`,
        { 'x-goog-api-key': env.GEMINI_API_KEY }, {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: userContent }] }],
          generationConfig: json ? { responseMimeType: 'application/json' } : {},
        });
      return data.candidates[0].content.parts.filter((part) => !part.thought).map((part) => part.text || '').join('');
    },
    async groq({ systemInstruction, userContent }, json) {
      const data = await post('https://api.groq.com/openai/v1/chat/completions', { Authorization: `Bearer ${env.GROQ_API_KEY}` }, {
        model: groqModel,
        // This model thinks first. Its thoughts stay out of the answer.
        ...(groqModel.startsWith('openai/gpt-oss') ? { include_reasoning: false, reasoning_effort: 'low' } : {}),
        messages: [{ role: 'system', content: systemInstruction }, { role: 'user', content: userContent }],
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      });
      return data.choices[0].message.content;
    },
  };
  // Tries each configured provider until one gives an answer that `parse` accepts.
  async function callAi(prompt, json, parse) {
    let answered = false; // a provider that answered may charge for it, even when the answer is no use
    const order = [env.GEMINI_API_KEY && 'gemini', env.GROQ_API_KEY && 'groq'].filter(Boolean);
    for (const name of order) {
      try {
        const reply = await providers[name](prompt, json);
        answered = true;
        return parse(reply);
      }
      catch (e) { console.warn(`[ai] ${name} failed: ${e.message}`); }
    }
    throw Object.assign(fail(502, order.length ? 'The AI service is not responding' : 'No AI key is set on the server'), { free: !answered });
  }

  async function readJson(req) {
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw fail(413, 'Request is too large');
      chunks.push(c);
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* handled below */ }
    if (!data || typeof data !== 'object') throw fail(400, 'Request is not valid JSON');
    return data;
  }

  // Six-digit codes are typed into the extension, so no web pages or links are needed.
  async function sendCode(codeId, email, subject, from) {
    const inbox = userId(email.replace(/\+[^@]*@/, '@'));
    if (mailLimited(`${inbox} ${from}`) || inboxLimited(inbox)) throw fail(429, 'Too many codes sent. Try again in 15 minutes');
    if (gmailOn && gmailLimited('all')) throw fail(503, 'No more codes can be sent today. Try again tomorrow');
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    saveCode.run(codeId, sign(`${codeId}:${code}`), Date.now() + CODE_TTL_MS);
    if (!mailOn) { console.log(`[mail] not set up. Code for ${email}: ${code}`); return; }
    const body = `Your AdaptAI code is ${code}\n\nIt works for 15 minutes. If you did not ask for it, ignore this email.`;
    try {
      if (gmailOn) await gmail({ user: env.GMAIL_USER, password: env.GMAIL_APP_PASSWORD, to: email, subject, body });
      else await post('https://api.resend.com/emails', { Authorization: `Bearer ${env.RESEND_API_KEY}` }, {
        from: env.MAIL_FROM, to: [email], subject, text: body,
      });
    } catch (e) {
      console.error('[mail] failed:', e.message);
      throw fail(502, 'The email could not be sent. Try again later');
    }
  }
  function useCode(codeId, code) {
    const row = tryCode.get(codeId, Date.now(), CODE_TRIES);
    const given = Buffer.from(sign(`${codeId}:${text(code).trim()}`));
    if (!row || !crypto.timingSafeEqual(given, Buffer.from(row.code))) throw fail(400, 'That code is wrong or too old');
    dropCode.run(codeId);
  }
  const session = (id, { version, verified }) => ({ token: makeToken(id, version), verified: Boolean(verified) });
  const checkPassword = (password) => {
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw fail(400, 'Use a password of 8 or more characters');
  };
  // The same letter can be typed as different codes on different keyboards. NFC makes them equal.
  async function newPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    return [salt, await hash(password.normalize('NFC'), salt)];
  }
  // Returns the account as it was when its password was checked, so a reset at the same moment still wins.
  // A stranger can fill the limit, so a device that is signed in has one of its own, and a reset clears it.
  async function signedIn(id, password, message, tokenId) {
    const counter = tokenId === id ? `${id}:signed-in` : id;
    if (guessLimited(counter, false)) throw fail(429, 'Too many wrong passwords for this account. Try again in an hour, or reset the password');
    const user = findUser.get(id);
    // Always hash, so timing does not reveal whether the account exists.
    const given = Buffer.from(await hash(text(password).slice(0, 200).normalize('NFC'), user ? user.salt : '0'.repeat(32)));
    if (user && crypto.timingSafeEqual(given, Buffer.from(user.hash))) return user;
    guessLimited(counter);
    throw fail(401, message);
  }

  const accountActions = {
    async signup(id, { password, adult, terms }, email, _tokenId, from) {
      checkPassword(password);
      // The AI providers do not allow use by under-18s, and Indian law needs a parent's consent for them.
      if (adult !== true || terms !== TERMS_VERSION) throw fail(400, 'Confirm that you are 18 or older and accept the terms');
      const user = { version: newVersion(), verified: mailOn ? 0 : 1 };
      const { changes } = addUser.run(id, ...await newPassword(password), new Date().toISOString(), user.verified, terms, user.version);
      if (!changes) throw fail(409, 'That email already has an account. Sign in instead');
      // The account exists either way, so a mail problem is reported next to it, not instead of it.
      const mailError = mailOn ? await sendCode(id, email, 'Confirm your email for AdaptAI', from).then(() => undefined, (e) => e.message) : undefined;
      return { ...session(id, user), mailError };
    },
    async login(id, { password }) {
      checkPassword(password);
      return session(id, await signedIn(id, password, 'Email or password is incorrect'));
    },
    // Only the device that chose the password can confirm it. Otherwise someone could sign up again with
    // another person's address, and that person's code would confirm the stranger's password.
    async verify(id, { code }, _email, tokenId) {
      if (tokenId !== id) throw fail(401, 'Sign in again, then type the code');
      useCode(id, code);
      setVerified.run(id);
      return { ok: true };
    },
    async forgot(id, _body, email, tokenId, from) {
      // The ticket ties a code to whoever asked for it, so a stranger can neither replace it nor use up its tries.
      const ticket = crypto.randomBytes(16).toString('base64url');
      if (tokenId === id) await sendCode(id, email, 'Your AdaptAI code', from);
      // The same answer, just as fast, for every other address, so this does not reveal who has an account.
      else setImmediate(async () => { try { if (findUser.get(id)) await sendCode(`${id}.${ticket}`, email, 'Reset your AdaptAI password', from); } catch (e) { console.warn('[mail] no code sent:', e.message); } });
      return { ok: true, mailOff: !mailOn, ticket };
    },
    async reset(id, { code, password, ticket }) {
      checkPassword(password);
      const made = await newPassword(password);
      useCode(`${id}.${text(ticket)}`, code);
      const user = { version: newVersion(), verified: 1 };
      if (!setPassword.run(...made, user.version, id).changes) throw fail(400, 'That code is wrong or too old');
      guessLimited.forget(id);
      return session(id, user);
    },
    // Everything held about a person, for their right to see it.
    async export(id, { password }, _email, tokenId) {
      const { created, verified, terms } = await signedIn(id, password, 'The password is incorrect', tokenId);
      return { data: { created, emailConfirmed: Boolean(verified), termsAccepted: terms, aiRequestsPerDay: listUsage.all(id), note: 'Your email address is stored only as a one-way code, and your password only as a salted hash. Page text, questions and answers are not stored.' } };
    },
    async delete(id, { password }, _email, tokenId) {
      await signedIn(id, password, 'The password is incorrect', tokenId);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      db.prepare('DELETE FROM codes WHERE substr(id, 1, ?) = ?').run(id.length, id); // with the tickets after it
      db.prepare('DELETE FROM usage WHERE id = ? AND day < ?').run(id, today()); // cleanUp removes today's count tomorrow
      return { ok: true };
    },
  };
  const today = () => new Date().toISOString().slice(0, 10);
  const bearer = (req) => verifyToken((req.headers.authorization || '').replace(/^Bearer /, ''));
  async function account(req, action) {
    // Behind a proxy every request seems to come from the proxy. Hosts name the real address in a header of their own,
    // which visitors cannot set (CLIENT_IP_HEADER). TRUST_PROXY=1 uses the last address in X-Forwarded-For instead.
    const forwarded = env.CLIENT_IP_HEADER ? String(req.headers[env.CLIENT_IP_HEADER.toLowerCase()] || '').trim()
      : env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
    const from = network(forwarded || req.socket.remoteAddress);
    if (authLimited(from)) throw fail(429, 'Too many attempts. Try again in 15 minutes');
    const body = await readJson(req);
    if (typeof body.email !== 'string' || !EMAIL_RE.test(body.email)) throw fail(400, 'Enter a valid email address');
    return accountActions[action](userId(body.email), body, body.email, bearer(req), from);
  }

  async function ai(req, task) {
    const id = bearer(req);
    if (!id) throw fail(401, 'Sign in to use AI features');
    if (aiLimited(id)) throw fail(429, 'Too many requests. Wait a minute and try again');
    const body = await readJson(req);
    if (!bearer(req)) throw fail(401, 'Sign in to use AI features'); // deleted or signed out while the request arrived
    if (!findUser.get(id).verified) throw fail(403, 'Confirm your email first, from the AdaptAI menu');

    let run;
    if (task === 'rewrite') {
      const paragraphs = fitParagraphs(Array.isArray(body.paragraphs) ? body.paragraphs.map(text) : []);
      if (!paragraphs.length) throw fail(400, 'Nothing to rewrite');
      run = async () => ({ paragraphs: await callAi(buildRewritePrompt(paragraphs, body.language), true, (t) => parseRewrite(t, paragraphs.length)) });
    } else {
      const [word, sentence, question, selectedText, pageText] = ['word', 'sentence', 'question', 'selectedText', 'pageText'].map((name) => text(body[name]));
      if (!(task === 'explain' ? word : question).trim()) throw fail(400, task === 'explain' ? 'Select a word first' : 'Type a question first');
      const prompt = task === 'explain' ? buildExplainPrompt(word, sentence, body.language) : buildAskPrompt(question, selectedText, pageText, body.language);
      run = async () => ({
        text: await callAi(prompt, false, (t) => {
          if (!t || !t.trim()) throw new Error('empty answer');
          return t.trim();
        }),
      });
    }

    const day = today();
    const { total, mine } = usageToday.get(id, day);
    if (mine >= perUserDaily) throw fail(429, 'You have used all your AI requests for today');
    if (total >= totalDaily) throw fail(503, 'AdaptAI has reached its limit for today. Try again tomorrow');
    addUsage.run(day, id); // counted before the call, so parallel requests cannot slip past the cap
    try { return await run(); } catch (e) {
      if (e.free) dropUsage.run(day, id);
      throw e;
    }
  }

  const routes = {
    'GET /health': async () => ({ ok: true }),
    ...Object.fromEntries(Object.keys(accountActions).map((a) => [`POST /auth/${a}`, (req) => account(req, a)])),
    'POST /ai/rewrite': (req) => ai(req, 'rewrite'),
    'POST /ai/ask': (req) => ai(req, 'ask'),
    'POST /ai/explain': (req) => ai(req, 'explain'),
  };

  // A request that trickles in must not hold a place for minutes.
  const server = http.createServer({ requestTimeout: 20000, headersTimeout: 10000, connectionsCheckingInterval: 5000 }, async (req, res) => {
    const origin = req.headers.origin || '';
    // Browsers may call this API from extensions only. A web page cannot send JSON without asking first,
    // and is refused here even if it tries.
    if (origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    let status = 200;
    let body;
    try {
      const route = Object.hasOwn(routes, `${req.method} ${req.url}`) && routes[`${req.method} ${req.url}`];
      if (!route) throw fail(404, 'Not found');
      if (origin && !origin.startsWith('chrome-extension://')) throw fail(403, 'Not allowed from a web page');
      if (req.method === 'POST' && !/^application\/json\b/i.test(req.headers['content-type'] || '')) throw fail(415, 'Send JSON');
      body = await route(req);
    } catch (e) {
      status = e.status || 500;
      if (!e.status) console.error(e);
      body = { error: e.status ? e.message : 'Something went wrong on the server' };
    }
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  });
  server.on('close', () => { clearInterval(cleaner); db.close(); });
  return server;
}

// What a server that other people can reach may not start without.
function missingForPublic(env) {
  const long = (value) => (value || '').length >= 32;
  return [
    !long(env.TOKEN_SECRET) && 'TOKEN_SECRET: 32 or more random characters',
    !long(env.DATA_KEY) && 'DATA_KEY: 32 or more random characters. Never change it later',
    env.DATA_KEY && env.DATA_KEY === env.TOKEN_SECRET && 'DATA_KEY must differ from TOKEN_SECRET',
    !(env.GEMINI_API_KEY || env.GROQ_API_KEY) && 'GEMINI_API_KEY or GROQ_API_KEY',
    !(env.GMAIL_USER && env.GMAIL_APP_PASSWORD) && !(env.RESEND_API_KEY && env.MAIL_FROM) && 'GMAIL_USER and GMAIL_APP_PASSWORD, or RESEND_API_KEY and MAIL_FROM: without email, anyone can sign up with any address',
    env.NODE_TLS_REJECT_UNAUTHORIZED === '0' && 'remove NODE_TLS_REJECT_UNAUTHORIZED: with it, keys and text can be read on the way',
  ].filter(Boolean);
}

module.exports = { createApp, missingForPublic, sendGmail };

if (require.main === module) {
  const port = Number(process.env.PORT) || 8787;
  const host = process.env.HOST || '127.0.0.1'; // set HOST=0.0.0.0 when a proxy or container needs it
  const missing = host === '127.0.0.1' ? [] : missingForPublic(process.env);
  if (missing.length) {
    console.error(`Not started. This server can be reached by others, so it still needs:\n- ${missing.join('\n- ')}`);
    process.exit(1);
  }
  // On your own computer a secret is made once and kept, so accounts survive a restart.
  if (!process.env.TOKEN_SECRET && host === '127.0.0.1') {
    const file = path.join(__dirname, '.local-secret');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    process.env.TOKEN_SECRET = fs.readFileSync(file, 'utf8');
  }
  const server = createApp();
  server.listen(port, host, () => console.log(`AdaptAI backend on http://${host}:${port}`));
  // The host sends SIGTERM before each update: finish what is running, then close the database.
  process.on('SIGTERM', () => { server.close(() => process.exit(0)); server.closeIdleConnections(); });
}
