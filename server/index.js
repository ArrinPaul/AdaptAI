// AdaptAI backend: holds the AI keys, signs users in, rate-limits, and makes the AI calls.
// Prompts are built here, so an account can only rewrite or ask, not use the keys for anything else.
// Run: npm start (reads .env). Needs Node 22.13+ for the built-in SQLite.
// shortcut: rate limits live in memory, so run ONE process; move them to a shared store before adding more.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { fitParagraphs, buildRewritePrompt, parseRewrite, buildAskPrompt, buildExplainPrompt } = require('../extension/lib/core.js');

const scrypt = promisify(crypto.scrypt);
const MAX_BODY = 64 * 1024;
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;
const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_TRIES = 5;
const DAY_MS = 24 * 3600 * 1000;
const TERMS_VERSION = '2026-12-22'; // change it with terms.html
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

// Sliding window: returns true once `key` has made more than `max` calls in `windowMs`.
function createLimiter(max, windowMs) {
  const hits = new Map();
  // Forget keys (some are internet addresses) once their window has passed.
  setInterval(() => { for (const [k, t] of hits) if (Date.now() - t.at(-1) > windowMs) hits.delete(k); }, windowMs).unref();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return true;
    recent.push(now);
    hits.set(key, recent);
    return false;
  };
}

function createApp({ env = process.env, fetchImpl = fetch, usersFile = env.USERS_FILE || path.join(__dirname, 'users.db') } = {}) {
  const secret = env.TOKEN_SECRET;
  if (!secret || secret.length < 16 || secret.startsWith('change-me')) throw new Error('Set TOKEN_SECRET to 16+ random characters');
  const geminiModel = env.GEMINI_MODEL || 'gemini-2.5-flash';
  const groqModel = env.GROQ_MODEL || 'llama-3.3-70b-versatile';

  const perUserDaily = Number(env.DAILY_PER_USER) || 100;
  const totalDaily = Number(env.DAILY_TOTAL) || 2000; // the spending cap: AI requests a day for everyone together
  const mailOn = Boolean(env.RESEND_API_KEY && env.MAIL_FROM);

  // Email addresses are never stored. An account is found by a keyed hash of its address, which people type
  // each time. Changing DATA_KEY makes existing accounts unreachable, so keep it when TOKEN_SECRET changes.
  const dataKey = env.DATA_KEY || secret;
  const userId = (email) => crypto.createHmac('sha256', dataKey).update(`email:${email.toLowerCase()}`).digest('base64url');

  const db = new DatabaseSync(usersFile);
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
  const addUser = db.prepare(`INSERT INTO users (id, salt, hash, created, verified, terms) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET terms = excluded.terms, salt = excluded.salt, hash = excluded.hash, verified = excluded.verified, version = version + 1 WHERE verified = 0`);
  const setVerified = db.prepare('UPDATE users SET verified = 1 WHERE id = ?');
  const setPassword = db.prepare('UPDATE users SET salt = ?, hash = ?, verified = 1, version = version + 1 WHERE id = ?');
  const saveCode = db.prepare('INSERT OR REPLACE INTO codes (id, code, expires) VALUES (?, ?, ?)');
  const tryCode = db.prepare('UPDATE codes SET tries = tries + 1 WHERE id = ? AND expires > ? AND tries < ? RETURNING code');
  const dropCode = db.prepare('DELETE FROM codes WHERE id = ?');
  const addUsage = db.prepare('INSERT INTO usage (day, id, count) VALUES (?, ?, 1) ON CONFLICT (day, id) DO UPDATE SET count = count + 1');
  const usageToday = db.prepare('SELECT COALESCE(SUM(count), 0) AS total, COALESCE(SUM(CASE WHEN id = ? THEN count END), 0) AS mine FROM usage WHERE day = ?');

  const listUsage = db.prepare('SELECT day, count FROM usage WHERE id = ? ORDER BY day');

  // Keep nothing longer than PRIVACY.md says.
  function cleanUp() {
    const before = (days) => new Date(Date.now() - days * DAY_MS).toISOString();
    db.prepare('DELETE FROM codes WHERE expires < ?').run(Date.now());
    db.prepare('DELETE FROM usage WHERE day < ?').run(before(366).slice(0, 10));
    db.prepare('DELETE FROM users WHERE verified = 0 AND created < ?').run(before(7));
  }
  cleanUp();
  const cleaner = setInterval(cleanUp, DAY_MS);
  cleaner.unref();

  const aiLimited = createLimiter(30, 60 * 1000); // per account
  const authLimited = createLimiter(20, 15 * 60 * 1000); // per IP, all account actions together
  const mailLimited = createLimiter(3, 15 * 60 * 1000); // per address, so nobody can flood an inbox

  const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  // The version changes with the password, which signs out every other device.
  function makeToken(id) {
    const body = Buffer.from(JSON.stringify({ id, version: findUser.get(id).version, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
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
          generationConfig: json ? { responseMimeType: 'application/json', temperature: 0.2 } : {},
        });
      return data.candidates[0].content.parts[0].text;
    },
    async groq({ systemInstruction, userContent }, json) {
      const data = await post('https://api.groq.com/openai/v1/chat/completions', { Authorization: `Bearer ${env.GROQ_API_KEY}` }, {
        model: groqModel,
        messages: [{ role: 'system', content: systemInstruction }, { role: 'user', content: userContent }],
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      });
      return data.choices[0].message.content;
    },
  };
  // Tries each configured provider until one gives an answer that `parse` accepts.
  async function callAi(prompt, json, parse) {
    const order = [env.GEMINI_API_KEY && 'gemini', env.GROQ_API_KEY && 'groq'].filter(Boolean);
    for (const name of order) {
      try { return parse(await providers[name](prompt, json)); }
      catch (e) { console.warn(`[ai] ${name} failed: ${e.message}`); }
    }
    throw fail(502, order.length ? 'The AI service is not responding' : 'No AI key is set on the server');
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
  async function sendCode(id, email, subject) {
    if (mailLimited(id)) throw fail(429, 'Too many codes sent. Try again in 15 minutes');
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    saveCode.run(id, sign(`${id}:${code}`), Date.now() + CODE_TTL_MS);
    if (!mailOn) { console.log(`[mail] not set up. Code for ${email}: ${code}`); return; }
    try {
      await post('https://api.resend.com/emails', { Authorization: `Bearer ${env.RESEND_API_KEY}` }, {
        from: env.MAIL_FROM, to: [email], subject,
        text: `Your AdaptAI code is ${code}\n\nIt works for 15 minutes. If you did not ask for it, ignore this email.`,
      });
    } catch (e) {
      console.error('[mail] failed:', e.message);
      throw fail(502, 'The email could not be sent. Try again later');
    }
  }
  function useCode(id, code) {
    const row = tryCode.get(id, Date.now(), CODE_TRIES);
    const given = Buffer.from(sign(`${id}:${String(code).trim()}`));
    if (!row || !crypto.timingSafeEqual(given, Buffer.from(row.code))) throw fail(400, 'That code is wrong or too old');
    dropCode.run(id);
  }
  const session = (id) => ({ token: makeToken(id), verified: Boolean(findUser.get(id).verified) });
  const checkPassword = (password) => {
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw fail(400, 'Use a password of 8 or more characters');
  };
  async function passwordMatches(user, password) {
    // Always hash, so timing does not reveal whether the account exists.
    const given = Buffer.from(await hash(password, user ? user.salt : '0'.repeat(32)));
    return Boolean(user) && crypto.timingSafeEqual(given, Buffer.from(user.hash));
  }

  const rightPassword = async (id, password) => typeof password === 'string' && passwordMatches(findUser.get(id), password.slice(0, 200));

  const accountActions = {
    async signup(id, { password, adult, terms }, email) {
      checkPassword(password);
      // The AI providers do not allow use by under-18s, and Indian law needs a parent's consent for them.
      if (adult !== true || terms !== TERMS_VERSION) throw fail(400, 'Confirm that you are 18 or older and accept the terms');
      const salt = crypto.randomBytes(16).toString('hex');
      const { changes } = addUser.run(id, salt, await hash(password, salt), new Date().toISOString(), mailOn ? 0 : 1, terms);
      if (!changes) throw fail(409, 'That email already has an account. Sign in instead');
      if (mailOn) await sendCode(id, email, 'Confirm your email for AdaptAI');
      return session(id);
    },
    async login(id, { password }) {
      checkPassword(password);
      if (!await passwordMatches(findUser.get(id), password)) throw fail(401, 'Email or password is incorrect');
      return session(id);
    },
    async verify(id, { code }) {
      useCode(id, code);
      setVerified.run(id);
      return { ok: true };
    },
    async forgot(id, _body, email) {
      // The same answer either way, so this does not reveal who has an account.
      if (findUser.get(id)) await sendCode(id, email, 'Reset your AdaptAI password');
      return { ok: true };
    },
    async reset(id, { code, password }) {
      checkPassword(password);
      useCode(id, code);
      const salt = crypto.randomBytes(16).toString('hex');
      setPassword.run(salt, await hash(password, salt), id);
      return session(id);
    },
    // Everything held about a person, for their right to see it.
    async export(id, { password }) {
      if (!await rightPassword(id, password)) throw fail(401, 'The password is incorrect');
      const { created, verified, terms } = findUser.get(id);
      return { data: { created, emailConfirmed: Boolean(verified), termsAccepted: terms, aiRequestsPerDay: listUsage.all(id), note: 'Your email address is stored only as a one-way code, and your password only as a salted hash. Page text, questions and answers are not stored.' } };
    },
    async delete(id, { password }) {
      if (!await rightPassword(id, password)) throw fail(401, 'The password is incorrect');
      for (const table of ['users', 'codes', 'usage']) db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
      return { ok: true };
    },
  };
  async function account(req, action) {
    // Behind a proxy every request shares one address; TRUST_PROXY=1 uses the address the proxy added.
    const forwarded = env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
    if (authLimited(forwarded || req.socket.remoteAddress)) throw fail(429, 'Too many attempts. Try again in 15 minutes');
    const body = await readJson(req);
    if (typeof body.email !== 'string' || !EMAIL_RE.test(body.email)) throw fail(400, 'Enter a valid email address');
    return accountActions[action](userId(body.email), body, body.email);
  }

  async function ai(req, task) {
    const id = verifyToken((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!id) throw fail(401, 'Sign in to use AI features');
    if (aiLimited(id)) throw fail(429, 'Too many requests. Wait a minute and try again');
    if (!findUser.get(id).verified) throw fail(403, 'Confirm your email first, from the AdaptAI menu');
    const body = await readJson(req);
    const day = new Date().toISOString().slice(0, 10);
    const { total, mine } = usageToday.get(id, day);
    if (mine >= perUserDaily) throw fail(429, 'You have used all your AI requests for today');
    if (total >= totalDaily) throw fail(503, 'AdaptAI has reached its limit for today. Try again tomorrow');
    addUsage.run(day, id); // counted before the call, so parallel requests cannot slip past the cap
    if (task === 'rewrite') {
      const paragraphs = fitParagraphs(body.paragraphs);
      if (!paragraphs.length) throw fail(400, 'Nothing to rewrite');
      return { paragraphs: await callAi(buildRewritePrompt(paragraphs, body.language), true, (t) => parseRewrite(t, paragraphs.length)) };
    }
    const wanted = task === 'explain' ? body.word : body.question;
    if (typeof wanted !== 'string' || !wanted.trim()) throw fail(400, task === 'explain' ? 'Select a word first' : 'Type a question first');
    const prompt = task === 'explain' ? buildExplainPrompt(body.word, body.sentence, body.language) : buildAskPrompt(body.question, body.selectedText, body.pageText, body.language);
    return {
      text: await callAi(prompt, false, (t) => {
        if (!t || !t.trim()) throw new Error('empty answer');
        return t.trim();
      }),
    };
  }

  const routes = {
    'GET /health': async () => ({ ok: true }),
    ...Object.fromEntries(Object.keys(accountActions).map((a) => [`POST /auth/${a}`, (req) => account(req, a)])),
    'POST /ai/rewrite': (req) => ai(req, 'rewrite'),
    'POST /ai/ask': (req) => ai(req, 'ask'),
    'POST /ai/explain': (req) => ai(req, 'explain'),
  };

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    // Browsers may call this API from extensions only, never from web pages.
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

module.exports = { createApp };

if (require.main === module) {
  const port = Number(process.env.PORT) || 8787;
  const host = process.env.HOST || '127.0.0.1'; // set HOST=0.0.0.0 when a proxy or container needs it
  if (host !== '127.0.0.1' && !(process.env.RESEND_API_KEY && process.env.MAIL_FROM)) console.warn('Email is not set up: anyone can sign up with any address. Set RESEND_API_KEY and MAIL_FROM');
  // On your own computer a secret is made once and kept, so accounts survive a restart.
  if (!process.env.TOKEN_SECRET && host === '127.0.0.1') {
    const file = path.join(__dirname, '.local-secret');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    process.env.TOKEN_SECRET = fs.readFileSync(file, 'utf8');
  }
  createApp().listen(port, host, () => console.log(`AdaptAI backend on http://${host}:${port}`));
}
