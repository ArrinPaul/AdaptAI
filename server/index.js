// AdaptAI backend: holds the AI keys, signs users in, rate-limits, and makes the AI calls.
// Prompts are built here, so an account can only rewrite or ask, not use the keys for anything else.
// Run: npm start (reads .env). Needs Node 22.13+ for the built-in SQLite.
// shortcut: rate limits live in memory, so run ONE process; move them to a shared store before adding more.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { fitParagraphs, buildRewritePrompt, parseRewrite, buildAskPrompt, buildExplainPrompt } = require('../extension/lib/core.js');

const MAX_BODY = 128 * 1024; // 20,000 characters of page text in Hindi or Tamil take 60 KB
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const TERMS_VERSION = '2026-12-31'; // change it with terms.html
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

// Runs one SQL statement and gives its rows: in Turso when it is set up, otherwise in a file on this computer.
function openDatabase({ env, fetchImpl, dataFile }) {
  if (!env.TURSO_DATABASE_URL) {
    const db = new DatabaseSync(dataFile);
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA secure_delete = ON'); // deleted accounts are overwritten, not only unlinked
    return { run: async (sql, ...args) => db.prepare(sql).all(...args), close: () => db.close() };
  }
  const url = `${env.TURSO_DATABASE_URL.trim().replace(/^libsql:/, 'https:').replace(/\/+$/, '')}/v2/pipeline`;
  const typed = (value) => (typeof value === 'number' ? { type: 'integer', value: String(value) } : { type: 'text', value });
  async function run(sql, ...args) {
    try {
      const reply = await fetchImpl(url, {
        method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.TURSO_AUTH_TOKEN}` },
        body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql, args: args.map(typed) } }, { type: 'close' }] }),
      });
      if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
      const [first] = (await reply.json()).results;
      if (first.type !== 'ok') throw new Error(first.error?.message);
      const { cols, rows } = first.response.result;
      return rows.map((row) => Object.fromEntries(row.map((cell, i) => [cols[i].name, cell.type === 'integer' ? Number(cell.value) : cell.value ?? null])));
    } catch (e) {
      console.error('[database] failed:', e.message);
      throw fail(503, 'The account service is not responding. Try again');
    }
  }
  return { run, close() {} };
}

// Checks a Google sign-in and gives Google's lasting number for that person. Only that number is asked for, no name or email.
function createGoogleCheck(clientId, fetchImpl) {
  let keys = [];
  let fetched = 0;
  const refused = () => fail(401, 'Google sign-in did not work. Try again');
  async function findKey(kid) {
    const known = keys.find((k) => k.kid === kid);
    // Google changes its keys every few days. At most one look a minute, so made-up key names cannot cause a flood.
    if (known && Date.now() - fetched < DAY_MS / 4) return known;
    if (Date.now() - fetched > 60 * 1000) {
      try {
        const reply = await fetchImpl('https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(8000) });
        if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
        ({ keys } = await reply.json());
        fetched = Date.now();
      } catch (e) {
        if (known) return known;
        console.error('[google] keys not loaded:', e.message);
        throw fail(502, 'Google did not respond. Try again');
      }
    }
    return keys.find((k) => k.kid === kid);
  }
  return async (idToken, nonce) => {
    const parts = text(idToken).split('.');
    let head, claims;
    try { [head, claims] = parts.slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString())); } catch { throw refused(); }
    if (parts.length !== 3 || head?.alg !== 'RS256' || !claims) throw refused();
    const jwk = await findKey(head.kid);
    if (!jwk || !crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw refused();
    const good = ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) && claims.aud === clientId
      && claims.exp * 1000 > Date.now() && text(nonce).length >= 16 && claims.nonce === nonce && text(claims.sub);
    if (!good) throw refused();
    return claims.sub;
  };
}

// Sliding window: returns true once `key` has made more than `max` calls in `windowMs`.
function createLimiter(max, windowMs) {
  const hits = new Map();
  // Forget keys (some are internet addresses) once their window has passed.
  setInterval(() => { for (const [k, t] of hits) if (Date.now() - t.at(-1) > windowMs) hits.delete(k); }, windowMs).unref();
  const limited = (key) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return true;
    hits.set(key, [...recent, now]);
    return false;
  };
  return limited;
}

function createApp({ env = process.env, fetchImpl = fetch, dataFile = env.DATA_FILE || path.join(__dirname, 'adaptai.db') } = {}) {
  const secret = env.TOKEN_SECRET;
  if (!secret || secret.length < 16 || secret.startsWith('change-me')) throw new Error('Set TOKEN_SECRET to 16+ random characters');
  const geminiModel = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const groqModel = env.GROQ_MODEL || 'openai/gpt-oss-120b';

  const perUserDaily = Number(env.DAILY_PER_USER) || 100;
  const totalDaily = Number(env.DAILY_TOTAL) || 2000; // the spending cap: AI requests a day for everyone together

  // Google's number for a person is never stored, only a keyed hash of it. Changing DATA_KEY gives everyone a new, empty account.
  const dataKey = env.DATA_KEY || secret;
  const userId = (sub) => crypto.createHmac('sha256', dataKey).update(`google:${sub}`).digest('base64url');
  const googlePerson = createGoogleCheck(env.GOOGLE_CLIENT_ID, fetchImpl);

  const database = openDatabase({ env, fetchImpl, dataFile });
  // Made on first use and tried again after a failure, so a database that is down for a moment does not stop the server.
  let tables;
  async function sql(statement, ...args) {
    tables ??= (async () => {
      await database.run('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, created TEXT NOT NULL, terms TEXT NOT NULL, version INTEGER NOT NULL) STRICT');
      await database.run('CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, id TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, id)) STRICT');
    })().catch((e) => { tables = undefined; throw e; });
    await tables;
    return database.run(statement, ...args);
  }

  // Keep nothing longer than PRIVACY.md says.
  async function cleanUp() {
    const day = (ago) => new Date(Date.now() - ago * DAY_MS).toISOString().slice(0, 10);
    try {
      await sql('DELETE FROM usage WHERE day < ?', day(366));
      // Today's count outlives a deleted account, so deleting and signing up again does not reset the daily limits.
      await sql('DELETE FROM usage WHERE day < ? AND id NOT IN (SELECT id FROM users)', day(0));
    } catch (e) { console.error('[clean-up] failed, will try again:', e.message); }
  }
  const cleaned = cleanUp();
  const cleaner = setInterval(cleanUp, 3600 * 1000);
  cleaner.unref();

  const aiLimited = createLimiter(30, 60 * 1000); // per account
  const authLimited = createLimiter(20, 15 * 60 * 1000); // per IP, all account actions together

  const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
  // The version is new for each new account, so a token from a deleted account never fits a later one.
  function makeToken(id, version) {
    const body = Buffer.from(JSON.stringify({ id, version, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
    return `${body}.${sign(body)}`;
  }
  // Only says that we signed it. Whether the account still exists is asked together with what the request needs.
  function bearer(req) {
    const [body, sig] = (req.headers.authorization || '').replace(/^Bearer /, '').split('.');
    const good = Buffer.from(sign(body || ''));
    const given = Buffer.from(sig || '');
    if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) throw signedOut();
    const token = JSON.parse(Buffer.from(body, 'base64url').toString()); // safe: we signed it
    if (!(token.exp > Date.now())) throw signedOut();
    return token;
  }
  const signedOut = () => fail(401, 'Sign in to use AI features');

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

  const accountActions = {
    // The extension needs the number of this server's Google sign-in before it can open Google's window.
    async client() {
      if (!env.GOOGLE_CLIENT_ID) throw fail(503, 'Google sign-in is not set up on this server');
      return { clientId: env.GOOGLE_CLIENT_ID };
    },
    async google(req, { idToken, nonce, adult, terms }) {
      if (!env.GOOGLE_CLIENT_ID) throw fail(503, 'Google sign-in is not set up on this server');
      // The AI providers do not allow use by under-18s, and Indian law needs a parent's consent for them.
      if (adult !== true || terms !== TERMS_VERSION) throw fail(400, 'Confirm that you are 18 or older and accept the terms');
      const id = userId(await googlePerson(idToken, nonce));
      const [{ version }] = await sql('INSERT INTO users (id, created, terms, version) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET terms = excluded.terms RETURNING version',
        id, new Date().toISOString(), terms, crypto.randomInt(1, 2 ** 47));
      return { token: makeToken(id, version) };
    },
    // Everything held about a person, for their right to see it.
    async export(req) {
      const { id, version } = bearer(req);
      const [user] = await sql('SELECT created, terms FROM users WHERE id = ? AND version = ?', id, version);
      if (!user) throw signedOut();
      const aiRequestsPerDay = await sql('SELECT day, count FROM usage WHERE id = ? ORDER BY day', id);
      return { data: { created: user.created, termsAccepted: user.terms, aiRequestsPerDay, note: 'Your Google account is stored only as a one-way code. Your name and email address are never received. Page text, questions and answers are not stored.' } };
    },
    async delete(req) {
      const { id, version } = bearer(req);
      if (!(await sql('DELETE FROM users WHERE id = ? AND version = ? RETURNING id', id, version)).length) throw signedOut();
      await sql('DELETE FROM usage WHERE id = ? AND day < ?', id, today()); // cleanUp removes today's count tomorrow
      return { ok: true };
    },
  };
  const today = () => new Date().toISOString().slice(0, 10);
  async function account(req, action) {
    // Behind a proxy every request seems to come from the proxy. Hosts name the real address in a header of their own,
    // which visitors cannot set (CLIENT_IP_HEADER). TRUST_PROXY=1 uses the last address in X-Forwarded-For instead.
    const forwarded = env.CLIENT_IP_HEADER ? String(req.headers[env.CLIENT_IP_HEADER.toLowerCase()] || '').trim()
      : env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
    const from = network(forwarded || req.socket.remoteAddress);
    if (authLimited(from)) throw fail(429, 'Too many attempts. Try again in 15 minutes');
    const body = await readJson(req);
    return accountActions[action](req, body);
  }

  async function ai(req, task) {
    const { id, version } = bearer(req);
    if (aiLimited(id)) throw fail(429, 'Too many requests. Wait a minute and try again');
    const body = await readJson(req);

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
    // One statement, so parallel requests cannot slip past a limit. Counted before the call to the AI.
    const counted = await sql(`INSERT INTO usage (day, id, count) SELECT ?, id, 1 FROM users WHERE id = ? AND version = ?
      AND (SELECT COALESCE(SUM(count), 0) FROM usage WHERE day = ? AND id = ?) < ? AND (SELECT COALESCE(SUM(count), 0) FROM usage WHERE day = ?) < ?
      ON CONFLICT (day, id) DO UPDATE SET count = count + 1 RETURNING count`, day, id, version, day, id, perUserDaily, day, totalDaily);
    if (!counted.length) {
      const [why] = await sql('SELECT (SELECT version FROM users WHERE id = ?) AS version, (SELECT COALESCE(SUM(count), 0) FROM usage WHERE day = ? AND id = ?) AS mine', id, day, id);
      if (why.version !== version) throw signedOut(); // deleted since
      if (why.mine >= perUserDaily) throw fail(429, 'You have used all your AI requests for today');
      throw fail(503, 'AdaptAI has reached its limit for today. Try again tomorrow');
    }
    try { return await run(); } catch (e) {
      if (e.free) await sql('UPDATE usage SET count = count - 1 WHERE day = ? AND id = ?', day, id).catch(() => {});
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
  server.on('close', () => { clearInterval(cleaner); cleaned.finally(database.close); });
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
    !(env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN) && 'TURSO_DATABASE_URL and TURSO_AUTH_TOKEN: without them accounts are lost at each restart',
    !env.GOOGLE_CLIENT_ID && 'GOOGLE_CLIENT_ID: without it nobody can sign in',
    env.NODE_TLS_REJECT_UNAUTHORIZED === '0' && 'remove NODE_TLS_REJECT_UNAUTHORIZED: with it, keys and text can be read on the way',
  ].filter(Boolean);
}

module.exports = { createApp, missingForPublic, openDatabase };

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
