const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createApp, missingForPublic } = require('../server/index.js');
const { CLIENT_ID, NONCE, signIn, withGoogle } = require('./fixtures/google.js');

const gemini = (text) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
const groq = (text) => ({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });
const OK = { nonce: NONCE, adult: true, terms: require('../extension/lib/core.js').TERMS_VERSION };
const REWRITE = { paragraphs: ['One.', 'Two.'] };
const GOOD = '{"paragraphs":["1","2"]}';
const ENV = { TOKEN_SECRET: 'test-secret-1234567890', GOOGLE_CLIENT_ID: CLIENT_ID };
const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'adaptai-')), 'a.db');

async function start(t, fetchImpl = async () => gemini(GOOD), env = {}, dataFile = ':memory:') {
  const server = createApp({ env: { ...ENV, GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q', ...env }, dataFile, fetchImpl: withGoogle(fetchImpl) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const call = async (url, body, token, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    });
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  const signup = async (person = 'person-1') => (await call('/auth/google', { idToken: signIn(person), ...OK })).body.token;
  return { call, signup };
}

test('refuses to start with a missing, short or example TOKEN_SECRET', () => {
  for (const TOKEN_SECRET of [undefined, 'short', 'change-me-to-a-long-random-string']) assert.throws(() => createApp({ env: { TOKEN_SECRET }, dataFile: ':memory:' }));
});

test('only a genuine, fresh Google sign-in for this app gets in', async (t) => {
  const { call } = await start(t, undefined, { TRUST_PROXY: '1' });
  let n = 0;
  const status = async (idToken, extra = {}) => (await call('/auth/google', { idToken, ...OK, ...extra }, null, { 'X-Forwarded-For': `10.0.0.${n++}` })).status;
  assert.equal(await status(signIn('1')), 200);
  assert.equal(await status(signIn('1', { iss: 'accounts.google.com' })), 200);
  const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const [h, , s] = signIn('1').split('.');
  const bad = {
    'another key': signIn('1', {}, { key: stranger }), 'unknown key name': signIn('1', {}, { kid: 'k9' }), 'no signature kind': signIn('1', {}, { alg: 'none' }), 'weak signature kind': signIn('1', {}, { alg: 'HS256' }),
    'another app': signIn('1', { aud: 'other.apps.googleusercontent.com' }), 'another issuer': signIn('1', { iss: 'https://evil.example' }), 'too old': signIn('1', { exp: Date.now() / 1000 - 5 }), 'no end': signIn('1', { exp: undefined }),
    'another sign-in': signIn('1', { nonce: 'some-other-nonce-value' }), 'no person': signIn(undefined), 'person of the wrong kind': signIn({ a: 1 }),
    'changed person': `${h}.${signIn('2').split('.')[1]}.${s}`, 'no signature': signIn('1').split('.').slice(0, 2).join('.'), nothing: undefined, junk: 'a.b.c', 'null parts': 'bnVsbA.bnVsbA.x',
  };
  for (const [name, idToken] of Object.entries(bad)) assert.equal(await status(idToken), 401, name);
  assert.equal(await status(signIn('1', { nonce: '' }), { nonce: '' }), 401, 'an empty nonce ties nothing together');
});

test('signing in needs an adult who accepts the current terms, and a server that is set up', async (t) => {
  const { call } = await start(t);
  for (const extra of [{ adult: undefined }, { adult: false }, { terms: 'old' }]) assert.equal((await call('/auth/google', { idToken: signIn('1'), ...OK, ...extra })).status, 400);
  assert.deepEqual((await call('/auth/client', {})).body, { clientId: CLIENT_ID });
  const none = await start(t, undefined, { GOOGLE_CLIENT_ID: '' });
  assert.equal((await none.call('/auth/client', {})).status, 503);
  assert.equal((await none.call('/auth/google', { idToken: signIn('1', { aud: '' }), ...OK })).status, 503);
});

test('the same person comes back to the same account', async (t) => {
  const { call, signup } = await start(t);
  await call('/ai/rewrite', REWRITE, await signup());
  const { data } = (await call('/auth/export', {}, await signup())).body;
  assert.equal(data.aiRequestsPerDay[0].count, 1);
  assert.equal(data.termsAccepted, OK.terms);
  assert.deepEqual((await call('/auth/export', {}, await signup('person-2'))).body.data.aiRequestsPerDay, []);
});

test('account actions are limited per address, a /64 block counts as one, and a made-up X-Forwarded-For does not help', async (t) => {
  const { call } = await start(t, undefined, { TRUST_PROXY: '1' });
  const seen = [];
  for (let i = 0; i < 21; i++) seen.push((await call('/auth/client', {}, null, { 'X-Forwarded-For': `2001:db8::${i + 1}` })).status);
  assert.deepEqual(seen.slice(19), [200, 429]);
  const render = await start(t, undefined, { CLIENT_IP_HEADER: 'CF-Connecting-IP', TRUST_PROXY: '1' });
  const tries = async (ip, fake) => (await render.call('/auth/client', {}, null, { 'CF-Connecting-IP': ip, 'X-Forwarded-For': fake })).status;
  for (let i = 0; i < 20; i++) assert.equal(await tries('10.0.0.1', `1.1.1.${i}`), 200);
  assert.equal(await tries('10.0.0.1', '9.9.9.9'), 429);
  assert.equal(await tries('10.0.0.2', '9.9.9.9'), 200);
});

test('AI routes need a valid token', async (t) => {
  const { call, signup } = await start(t);
  assert.equal((await call('/ai/rewrite', REWRITE)).status, 401);
  const token = await signup();
  const forged = `${Buffer.from('{"id":"x","version":1,"exp":9e15}').toString('base64url')}.${token.split('.')[1]}`;
  assert.equal((await call('/ai/rewrite', REWRITE, forged)).status, 401);
  assert.deepEqual((await call('/ai/rewrite', REWRITE, token)).body, { paragraphs: ['1', '2'] });
  assert.equal((await call('/ai/rewrite', { paragraphs: [] }, token)).status, 400);
  assert.equal((await call('/ai/ask', { question: ' ' }, token)).status, 400);
});

test('falls back to Groq when Gemini errors or returns the wrong number of paragraphs', async (t) => {
  for (const bad of [{ ok: false, status: 500 }, gemini('{"paragraphs":["only one"]}')]) {
    const { call, signup } = await start(t, async (url) => (new URL(url).hostname.endsWith('.googleapis.com') ? bad : groq(GOOD)));
    assert.deepEqual((await call('/ai/rewrite', REWRITE, await signup())).body.paragraphs, ['1', '2']);
  }
});

test('502 with a reason when no provider works', async (t) => {
  const down = await start(t, async () => ({ ok: false, status: 500 }));
  assert.equal((await down.call('/ai/rewrite', REWRITE, await down.signup())).status, 502);
  const noKeys = await start(t, undefined, { GEMINI_API_KEY: '', GROQ_API_KEY: '' });
  assert.match((await noKeys.call('/ai/ask', { question: 'x' }, await noKeys.signup())).body.error, /No AI key/);
});

test('AI calls are limited per account, not across accounts', async (t) => {
  const { call, signup } = await start(t);
  const token = await signup();
  let last;
  for (let i = 0; i < 31; i++) last = await call('/ai/rewrite', REWRITE, token);
  assert.equal(last.status, 429);
  assert.equal((await call('/ai/rewrite', REWRITE, await signup('person-2'))).status, 200);
});

test('CORS allows extensions only; oversized bodies are rejected', async (t) => {
  const { call } = await start(t);
  const origin = async (Origin) => (await call('/auth/client', {}, null, { Origin })).headers.get('access-control-allow-origin');
  assert.equal(await origin('https://evil.example'), null);
  assert.equal(await origin('chrome-extension://abc'), 'chrome-extension://abc');
  assert.equal((await call('/auth/google', { idToken: 'x'.repeat(140000) })).status, 413);
});

test('daily limits: per person, and a cap for everyone together', async (t) => {
  const { call, signup } = await start(t, undefined, { DAILY_PER_USER: '2', DAILY_TOTAL: '3' });
  const [a, b] = [await signup(), await signup('person-2')];
  const status = async (token) => (await call('/ai/rewrite', REWRITE, token)).status;
  assert.deepEqual([await status(a), await status(a), await status(a)], [200, 200, 429]);
  assert.deepEqual([await status(b), await status(b)], [200, 503]);
  const together = await start(t, undefined, { DAILY_PER_USER: '3' });
  const token = await together.signup();
  const all = await Promise.all(Array.from({ length: 9 }, () => together.call('/ai/rewrite', REWRITE, token)));
  assert.equal(all.filter((r) => r.status === 200).length, 3, 'nine at once do not slip past a limit of three');
});

test('empty questions and AI outages do not use up the allowance, but a useless answer does', async (t) => {
  let answer = { ok: false, status: 500 };
  const { call, signup } = await start(t, async () => answer, { DAILY_PER_USER: '1', GROQ_API_KEY: '' });
  const token = await signup();
  assert.equal((await call('/ai/ask', { question: { toString: 1 } }, token)).status, 400);
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 502);
  answer = gemini('nonsense');
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 502);
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 429);
});

test('deleting an account really removes it, keeps the daily limits, and old sign-ins stay out of a new account', async (t) => {
  const { call, signup } = await start(t, undefined, { DAILY_PER_USER: '2', DAILY_TOTAL: '2' });
  const old = await signup();
  await call('/ai/rewrite', REWRITE, old);
  await call('/ai/rewrite', REWRITE, old);
  assert.equal((await call('/auth/delete', {})).status, 401);
  assert.equal((await call('/auth/delete', {}, old)).status, 200);
  for (const url of ['/auth/export', '/auth/delete']) assert.equal((await call(url, {}, old)).status, 401);
  const fresh = await signup();
  assert.equal((await call('/ai/rewrite', REWRITE, old)).status, 401);
  assert.equal((await call('/auth/export', {}, old)).status, 401);
  assert.equal((await call('/ai/rewrite', REWRITE, fresh)).status, 429);
  assert.equal((await call('/ai/rewrite', REWRITE, await signup('person-2'))).status, 503);
});

test('the database and the sign-in never hold the number Google gives a person', async (t) => {
  const file = tempFile();
  const { call, signup } = await start(t, undefined, {}, file);
  const token = await signup('112233445566');
  await call('/ai/rewrite', REWRITE, token);
  assert.ok(!fs.readFileSync(file).includes('112233445566'));
  assert.ok(!Buffer.from(token.split('.')[0], 'base64url').toString().includes('112233445566'));
});

test('old records are removed on time', async (t) => {
  const file = tempFile();
  const { signup } = await start(t, undefined, {}, file);
  await signup();
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const [{ id }] = db.prepare('SELECT id FROM users').all();
  const day = (ago) => new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10);
  const use = db.prepare('INSERT INTO usage VALUES (?, ?, 1)');
  use.run(day(400), id); use.run(day(300), id); use.run(day(2), 'deleted'); use.run(day(0), 'deleted');
  await (await start(t, undefined, {}, file)).signup(); // waits until the new server has used the database
  const left = () => db.prepare('SELECT day FROM usage ORDER BY day').all().map((r) => r.day);
  for (let i = 0; i < 100 && left().length > 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(left(), [day(300), day(0)]);
});

// Answers like Turso's web address, from a database in memory.
function fakeTurso() {
  const db = new DatabaseSync(':memory:');
  const state = { down: false, seen: [] };
  const fetchImpl = async (url, options) => {
    if (new URL(url).hostname !== 'db.turso.io') return gemini(GOOD);
    state.seen.push([url, options.headers.Authorization]);
    if (state.down) return { ok: false, status: 503 };
    const [{ stmt }, last] = JSON.parse(options.body).requests;
    assert.equal(last.type, 'close');
    for (const a of stmt.args) assert.equal(typeof a.value, 'string', 'Turso takes numbers as text');
    try {
      const rows = db.prepare(stmt.sql).all(...stmt.args.map((a) => (a.type === 'integer' ? Number(a.value) : a.value)));
      const cols = Object.keys(rows[0] || {});
      const cell = (v) => (v === null ? { type: 'null' } : typeof v === 'number' ? { type: 'integer', value: String(v) } : { type: 'text', value: v });
      return { ok: true, json: async () => ({ results: [{ type: 'ok', response: { type: 'execute', result: { cols: cols.map((name) => ({ name })), rows: rows.map((r) => cols.map((c) => cell(r[c]))) } } }, { type: 'ok', response: { type: 'close' } }] }) };
    } catch (e) { return { ok: true, json: async () => ({ results: [{ type: 'error', error: { message: e.message } }] }) }; }
  };
  return { state, fetchImpl };
}
const TURSO = { TURSO_DATABASE_URL: 'libsql://db.turso.io', TURSO_AUTH_TOKEN: 'secret-token' };

test('accounts and limits work the same in Turso', async (t) => {
  const { state, fetchImpl } = fakeTurso();
  const { call, signup } = await start(t, fetchImpl, { ...TURSO, DAILY_PER_USER: '2' });
  const token = await signup();
  const seen = [];
  for (let i = 0; i < 3; i++) seen.push((await call('/ai/rewrite', REWRITE, token)).status);
  assert.deepEqual(seen, [200, 200, 429]);
  assert.equal((await call('/auth/export', {}, token)).body.data.aiRequestsPerDay[0].count, 2);
  assert.equal((await call('/auth/delete', {}, token)).status, 200);
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 401);
  assert.deepEqual(state.seen[0], ['https://db.turso.io/v2/pipeline', 'Bearer secret-token']);
});

test('a database that is down is said plainly, costs no AI request, and works again by itself', async (t) => {
  const { state, fetchImpl } = fakeTurso();
  state.down = true;
  const { call, signup } = await start(t, fetchImpl, TURSO);
  const { status, body } = await call('/auth/google', { idToken: signIn('1'), ...OK });
  assert.deepEqual([status, body.error], [503, 'The account service is not responding. Try again']);
  state.down = false;
  const token = await signup();
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 200);
});

test('web pages and form posts are refused', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('/auth/client', {}, null, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/auth/client', {}, null, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('/auth/google', 'null')).status, 400);
});

test('a public server does not start half set up', () => {
  const good = { TOKEN_SECRET: 'a'.repeat(32), DATA_KEY: 'b'.repeat(32), GEMINI_API_KEY: 'g', GOOGLE_CLIENT_ID: 'c', ...TURSO };
  assert.deepEqual(missingForPublic(good), []);
  for (const change of [{ TOKEN_SECRET: '' }, { DATA_KEY: 'short' }, { DATA_KEY: good.TOKEN_SECRET }, { GEMINI_API_KEY: '' }, { TURSO_AUTH_TOKEN: '' }, { GOOGLE_CLIENT_ID: '' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' }]) {
    assert.equal(missingForPublic({ ...good, ...change }).length, 1, JSON.stringify(change));
  }
});

test('the thoughts of an AI model never reach the reader', async (t) => {
  const { call, signup } = await start(t, async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: 'The ' }, { text: 'answer.' }] } }] }) }));
  assert.equal((await call('/ai/ask', { question: 'x' }, await signup())).body.text, 'The answer.');
});
