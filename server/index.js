// AdaptAI backend: holds the AI keys, signs users in, rate-limits, and makes the AI calls.
// Prompts are built here, so an account can only rewrite or ask, not use the keys for anything else.
// Run: npm start (reads .env). Needs Node 22.13+ for the built-in SQLite.
// shortcut: rate limits live in memory, so run ONE process; move them to a shared store before adding more.
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { fitParagraphs, buildRewritePrompt, parseRewrite, buildAskPrompt } = require('../extension/lib/core.js');

const scrypt = promisify(crypto.scrypt);
const MAX_BODY = 64 * 1024;
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;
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

  const db = new DatabaseSync(usersFile);
  db.exec('CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, created TEXT NOT NULL) STRICT');
  const findUser = db.prepare('SELECT salt, hash FROM users WHERE email = ?');
  const addUser = db.prepare('INSERT OR IGNORE INTO users (email, salt, hash, created) VALUES (?, ?, ?, ?)');

  const aiLimited = createLimiter(30, 60 * 1000); // per account
  const authLimited = createLimiter(20, 15 * 60 * 1000); // per IP, sign-in and sign-up together

  const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  function makeToken(email) {
    const body = Buffer.from(JSON.stringify({ email, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
    return `${body}.${sign(body)}`;
  }
  function verifyToken(token) {
    const [body, sig] = String(token || '').split('.');
    if (!body || !sig) return null;
    const good = Buffer.from(sign(body));
    const given = Buffer.from(sig);
    if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()); // safe: we signed it
    return p.exp > Date.now() && findUser.get(p.email) ? p.email : null;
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

  async function auth(req, kind) {
    // Behind a proxy every request shares one address; TRUST_PROXY=1 uses the address the proxy added.
    const forwarded = env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
    if (authLimited(forwarded || req.socket.remoteAddress)) throw fail(429, 'Too many attempts. Try again in 15 minutes');
    const { email, password } = await readJson(req);
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) throw fail(400, 'Enter a valid email address');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw fail(400, 'Use a password of 8 or more characters');
    const key = email.toLowerCase();

    if (kind === 'signup') {
      const salt = crypto.randomBytes(16).toString('hex');
      const { changes } = addUser.run(key, salt, await hash(password, salt), new Date().toISOString());
      if (!changes) throw fail(409, 'That email already has an account. Sign in instead');
      return { token: makeToken(key) };
    }
    const user = findUser.get(key);
    // Always hash, so timing does not reveal whether the account exists.
    const given = Buffer.from(await hash(password, user ? user.salt : '0'.repeat(32)));
    if (!user || !crypto.timingSafeEqual(given, Buffer.from(user.hash))) throw fail(401, 'Email or password is incorrect');
    return { token: makeToken(key) };
  }

  async function ai(req, task) {
    const email = verifyToken((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!email) throw fail(401, 'Sign in to use AI features');
    if (aiLimited(email)) throw fail(429, 'Too many requests. Wait a minute and try again');
    const body = await readJson(req);
    if (task === 'rewrite') {
      const paragraphs = fitParagraphs(body.paragraphs);
      if (!paragraphs.length) throw fail(400, 'Nothing to rewrite');
      return { paragraphs: await callAi(buildRewritePrompt(paragraphs), true, (t) => parseRewrite(t, paragraphs.length)) };
    }
    if (typeof body.question !== 'string' || !body.question.trim()) throw fail(400, 'Type a question first');
    return {
      text: await callAi(buildAskPrompt(body.question, body.selectedText, body.pageText), false, (t) => {
        if (!t || !t.trim()) throw new Error('empty answer');
        return t.trim();
      }),
    };
  }

  const routes = {
    'GET /health': async () => ({ ok: true }),
    'POST /auth/signup': (req) => auth(req, 'signup'),
    'POST /auth/login': (req) => auth(req, 'login'),
    'POST /ai/rewrite': (req) => ai(req, 'rewrite'),
    'POST /ai/ask': (req) => ai(req, 'ask'),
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
  createApp().listen(port, host, () => console.log(`AdaptAI backend on http://${host}:${port}`));
}
