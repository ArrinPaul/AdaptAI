// AdaptAI backend: holds the AI keys, signs users in, rate-limits, and forwards AI calls.
// No dependencies. Run: TOKEN_SECRET=... GEMINI_API_KEY=... GROQ_API_KEY=... node server/index.js
// shortcut: users live in one JSON file and rate limits in memory, so run ONE process.
// Move both to a real database/Redis before running more than one instance.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');

const MAX_BODY = 64 * 1024;
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;
const RATE_LIMIT = 30; // AI calls per user per minute
const GEMINI_MODEL = 'gemini-2.5-flash';
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

function createApp({ env = process.env, fetchImpl = fetch, usersFile = env.USERS_FILE || 'server/users.json' } = {}) {
  if (!env.TOKEN_SECRET || env.TOKEN_SECRET.length < 16) throw new Error('TOKEN_SECRET (16+ chars) is required');
  const secret = env.TOKEN_SECRET;
  const hits = new Map(); // email -> [timestamps]

  const loadUsers = () => (fs.existsSync(usersFile) ? JSON.parse(fs.readFileSync(usersFile, 'utf8')) : {});
  const saveUsers = (u) => fs.writeFileSync(usersFile, JSON.stringify(u));

  const b64 = (b) => Buffer.from(b).toString('base64url');
  const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  function makeToken(email) {
    const body = b64(JSON.stringify({ email, exp: Date.now() + TOKEN_TTL_MS }));
    return `${body}.${sign(body)}`;
  }
  function verifyToken(token) {
    const [body, sig] = String(token || '').split('.');
    if (!body || !sig) return null;
    const good = Buffer.from(sign(body));
    const given = Buffer.from(sig);
    if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString());
      return p.exp > Date.now() ? p.email : null;
    } catch { return null; }
  }
  const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');

  function rateLimited(email) {
    const now = Date.now();
    const recent = (hits.get(email) || []).filter((t) => now - t < 60000);
    recent.push(now);
    hits.set(email, recent);
    return recent.length > RATE_LIMIT;
  }

  async function callAi({ mode, systemInstruction, userContent }) {
    const timeout = AbortSignal.timeout(15000);
    if (env.GEMINI_API_KEY) {
      try {
        const body = {
          contents: [{ role: 'user', parts: [{ text: `${systemInstruction}\n\n${userContent}` }] }],
          generationConfig: mode === 'json' ? { responseMimeType: 'application/json', temperature: 0.2 } : {},
        };
        const r = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
          method: 'POST', signal: timeout,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: JSON.stringify(body),
        });
        if (r.ok) {
          const t = (await r.json()).candidates?.[0]?.content?.parts?.[0]?.text;
          if (t) return t;
        }
      } catch { /* fall through to Groq */ }
    }
    if (!env.GROQ_API_KEY) throw new Error('no AI provider available');
    const r = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [{ role: 'system', content: systemInstruction }, { role: 'user', content: userContent }],
        ...(mode === 'json' ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    if (!r.ok) throw new Error(`upstream ${r.status}`);
    return (await r.json()).choices[0].message.content;
  }

  async function readJson(req) {
    let size = 0; const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 });
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); }
    catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    // Only browser extensions (and no web pages) may call this API.
    if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Vary', 'Origin');
    }
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    try {
      if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
      if (req.method !== 'POST') return send(404, { error: 'not found' });

      if (req.url === '/auth/signup' || req.url === '/auth/login') {
        const { email, password } = await readJson(req);
        if (typeof email !== 'string' || !EMAIL_RE.test(email) || typeof password !== 'string' || password.length < 8 || password.length > 200)
          return send(400, { error: 'valid email and password (8+ chars) required' });
        const key = email.toLowerCase();
        const users = loadUsers();
        if (req.url === '/auth/signup') {
          if (Object.hasOwn(users, key)) return send(409, { error: 'account exists' });
          const salt = crypto.randomBytes(16).toString('hex');
          users[key] = { salt, hash: hash(password, salt) };
          saveUsers(users);
          return send(201, { token: makeToken(key) });
        }
        const u = Object.hasOwn(users, key) ? users[key] : null;
        // Always hash, so timing does not reveal whether the account exists.
        const h = hash(password, u ? u.salt : 'x'.repeat(32));
        if (!u || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.hash))) return send(401, { error: 'invalid credentials' });
        return send(200, { token: makeToken(key) });
      }

      if (req.url === '/ai') {
        const email = verifyToken((req.headers.authorization || '').replace(/^Bearer /, ''));
        if (!email) return send(401, { error: 'sign in required' });
        if (rateLimited(email)) return send(429, { error: 'slow down' });
        const { mode, systemInstruction, userContent } = await readJson(req);
        if (!['json', 'text'].includes(mode) || typeof systemInstruction !== 'string' || typeof userContent !== 'string'
          || systemInstruction.length > 8000 || userContent.length > 20000)
          return send(400, { error: 'bad request' });
        try { return send(200, { text: await callAi({ mode, systemInstruction, userContent }) }); }
        catch { return send(502, { error: 'AI provider failed' }); }
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(e.status || 500, { error: e.status ? e.message : 'server error' });
    }
  });
  return server;
}

module.exports = { createApp };

if (require.main === module) {
  const port = Number(process.env.PORT) || 8787;
  createApp().listen(port, () => console.log(`AdaptAI backend on :${port}`));
}
