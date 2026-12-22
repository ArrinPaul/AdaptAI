// AdaptAI backend: holds the AI keys, signs users in, rate-limits, and makes the AI calls.
// Prompts are built here, so an account can only rewrite or ask, not use the keys for anything else.
// Run: npm start (reads .env). Needs Node 22.13+ for the built-in SQLite.
// shortcut: rate limits live in memory, so run ONE process; move them to a shared store before adding more.
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { fitParagraphs, buildRewritePrompt, parseRewrite, buildAskPrompt, buildExplainPrompt } = require('../extension/lib/core.js');

const scrypt = promisify(crypto.scrypt);
const MAX_BODY = 64 * 1024;
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;
const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_TRIES = 5;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

// Sliding window: returns true once `key` has made more than `max` calls in `windowMs`.
function createLimiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    if (hits.size > 10000) for (const [k, t] of hits) if (now - t.at(-1) > windowMs) hits.delete(k);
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

  const db = new DatabaseSync(usersFile);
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
  const findUser = db.prepare('SELECT salt, hash, verified, version FROM users WHERE email = ?');
  // Signing up again replaces an account only while its email was never confirmed.
  const addUser = db.prepare(`INSERT INTO users (email, salt, hash, created, verified) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (email) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, verified = excluded.verified, version = version + 1 WHERE verified = 0`);
  const setVerified = db.prepare('UPDATE users SET verified = 1 WHERE email = ?');
  const setPassword = db.prepare('UPDATE users SET salt = ?, hash = ?, verified = 1, version = version + 1 WHERE email = ?');
  const saveCode = db.prepare('INSERT OR REPLACE INTO codes (email, code, expires) VALUES (?, ?, ?)');
  const tryCode = db.prepare('UPDATE codes SET tries = tries + 1 WHERE email = ? AND expires > ? AND tries < ? RETURNING code');
  const dropCode = db.prepare('DELETE FROM codes WHERE email = ?');
  const addUsage = db.prepare('INSERT INTO usage (day, email, count) VALUES (?, ?, 1) ON CONFLICT (day, email) DO UPDATE SET count = count + 1');
  const usageToday = db.prepare('SELECT COALESCE(SUM(count), 0) AS total, COALESCE(SUM(CASE WHEN email = ? THEN count END), 0) AS mine FROM usage WHERE day = ?');

  const aiLimited = createLimiter(30, 60 * 1000); // per account
  const authLimited = createLimiter(20, 15 * 60 * 1000); // per IP, all account actions together
  const mailLimited = createLimiter(3, 15 * 60 * 1000); // per address, so nobody can flood an inbox

  const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  // The version changes with the password, which signs out every other device.
  function makeToken(email) {
    const body = Buffer.from(JSON.stringify({ email, version: findUser.get(email).version, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
    return `${body}.${sign(body)}`;
  }
  function verifyToken(token) {
    const [body, sig] = String(token || '').split('.');
    if (!body || !sig) return null;
    const good = Buffer.from(sign(body));
    const given = Buffer.from(sig);
    if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()); // safe: we signed it
    return p.exp > Date.now() && findUser.get(p.email)?.version === p.version ? p.email : null;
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
  async function sendCode(email, subject) {
    if (mailLimited(email)) throw fail(429, 'Too many codes sent. Try again in 15 minutes');
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    saveCode.run(email, sign(`${email}:${code}`), Date.now() + CODE_TTL_MS);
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
  function useCode(email, code) {
    const row = tryCode.get(email, Date.now(), CODE_TRIES);
    const given = Buffer.from(sign(`${email}:${String(code).trim()}`));
    if (!row || !crypto.timingSafeEqual(given, Buffer.from(row.code))) throw fail(400, 'That code is wrong or too old');
    dropCode.run(email);
  }
  const session = (email) => ({ token: makeToken(email), verified: Boolean(findUser.get(email).verified) });
  const checkPassword = (password) => {
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw fail(400, 'Use a password of 8 or more characters');
  };
  async function passwordMatches(user, password) {
    // Always hash, so timing does not reveal whether the account exists.
    const given = Buffer.from(await hash(password, user ? user.salt : '0'.repeat(32)));
    return Boolean(user) && crypto.timingSafeEqual(given, Buffer.from(user.hash));
  }

  const accountActions = {
    async signup(email, { password }) {
      checkPassword(password);
      const salt = crypto.randomBytes(16).toString('hex');
      const { changes } = addUser.run(email, salt, await hash(password, salt), new Date().toISOString(), mailOn ? 0 : 1);
      if (!changes) throw fail(409, 'That email already has an account. Sign in instead');
      if (mailOn) await sendCode(email, 'Confirm your email for AdaptAI');
      return session(email);
    },
    async login(email, { password }) {
      checkPassword(password);
      if (!await passwordMatches(findUser.get(email), password)) throw fail(401, 'Email or password is incorrect');
      return session(email);
    },
    async verify(email, { code }) {
      useCode(email, code);
      setVerified.run(email);
      return { ok: true };
    },
    async forgot(email) {
      // The same answer either way, so this does not reveal who has an account.
      if (findUser.get(email)) await sendCode(email, 'Reset your AdaptAI password');
      return { ok: true };
    },
    async reset(email, { code, password }) {
      checkPassword(password);
      useCode(email, code);
      const salt = crypto.randomBytes(16).toString('hex');
      setPassword.run(salt, await hash(password, salt), email);
      return session(email);
    },
    async delete(email, { password }) {
      if (typeof password !== 'string' || !await passwordMatches(findUser.get(email), password.slice(0, 200))) throw fail(401, 'The password is incorrect');
      for (const table of ['users', 'codes', 'usage']) db.prepare(`DELETE FROM ${table} WHERE email = ?`).run(email);
      return { ok: true };
    },
  };
  async function account(req, action) {
    // Behind a proxy every request shares one address; TRUST_PROXY=1 uses the address the proxy added.
    const forwarded = env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
    if (authLimited(forwarded || req.socket.remoteAddress)) throw fail(429, 'Too many attempts. Try again in 15 minutes');
    const body = await readJson(req);
    if (typeof body.email !== 'string' || !EMAIL_RE.test(body.email)) throw fail(400, 'Enter a valid email address');
    return accountActions[action](body.email.toLowerCase(), body);
  }

  async function ai(req, task) {
    const email = verifyToken((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!email) throw fail(401, 'Sign in to use AI features');
    if (aiLimited(email)) throw fail(429, 'Too many requests. Wait a minute and try again');
    if (!findUser.get(email).verified) throw fail(403, 'Confirm your email first, from the AdaptAI menu');
    const body = await readJson(req);
    const day = new Date().toISOString().slice(0, 10);
    const { total, mine } = usageToday.get(email, day);
    if (mine >= perUserDaily) throw fail(429, 'You have used all your AI requests for today');
    if (total >= totalDaily) throw fail(503, 'AdaptAI has reached its limit for today. Try again tomorrow');
    addUsage.run(day, email); // counted before the call, so parallel requests cannot slip past the cap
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
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  server.on('close', () => db.close());
  return server;
}

module.exports = { createApp };

if (require.main === module) {
  const port = Number(process.env.PORT) || 8787;
  const host = process.env.HOST || '127.0.0.1'; // set HOST=0.0.0.0 when a proxy or container needs it
  if (host !== '127.0.0.1' && !(process.env.RESEND_API_KEY && process.env.MAIL_FROM)) console.warn('Email is not set up: anyone can sign up with any address. Set RESEND_API_KEY and MAIL_FROM');
  createApp().listen(port, host, () => console.log(`AdaptAI backend on http://${host}:${port}`));
}
