const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server/index.js');

const gemini = (text) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
const groq = (text) => ({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });
const REWRITE = { paragraphs: ['One.', 'Two.'] };
const GOOD = '{"paragraphs":["1","2"]}';

async function start(t, fetchImpl = async () => gemini(GOOD), env = {}) {
  const server = createApp({ env: { TOKEN_SECRET: 'test-secret-1234567890', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q', ...env }, usersFile: ':memory:', fetchImpl });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  t.mock.method(console, 'warn', () => {});
  const call = async (url, body, token, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    });
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  const signup = async (email = 'a@b.co') => (await call('/auth/signup', { email, password: 'password1' })).body.token;
  return { call, signup };
}

test('refuses to start with a missing, short or example TOKEN_SECRET', () => {
  for (const TOKEN_SECRET of [undefined, 'short', 'change-me-to-a-long-random-string']) assert.throws(() => createApp({ env: { TOKEN_SECRET }, usersFile: ':memory:' }));
});

test('sign-up and sign-in', async (t) => {
  const { call } = await start(t);
  const status = async (url, email, password) => (await call(url, { email, password })).status;
  assert.equal(await status('/auth/signup', 'a@b.co', 'password1'), 200);
  assert.equal(await status('/auth/signup', 'A@B.co', 'password2'), 409, 'must not overwrite the account');
  assert.equal(await status('/auth/login', 'a@b.co', 'password1'), 200);
  assert.equal(await status('/auth/login', 'a@b.co', 'password2'), 401);
  assert.equal(await status('/auth/login', 'nobody@b.co', 'password1'), 401);
  assert.equal(await status('/auth/signup', 'bad', 'password1'), 400);
  assert.equal(await status('/auth/signup', 'c@d.co', 'short'), 400);
  assert.equal((await call('/auth/login', 'null')).status, 400);
});

test('password guessing is limited', async (t) => {
  const { call } = await start(t);
  const seen = [];
  for (let i = 0; i < 21; i++) seen.push((await call('/auth/login', { email: 'bad' })).status);
  assert.equal(seen[19], 400);
  assert.equal(seen[20], 429);
});

test('AI routes need a valid token', async (t) => {
  const { call, signup } = await start(t);
  assert.equal((await call('/ai/rewrite', REWRITE)).status, 401);
  const token = await signup();
  const forged = `${Buffer.from('{"email":"a@b.co","exp":9e15}').toString('base64url')}.${token.split('.')[1]}`;
  assert.equal((await call('/ai/rewrite', REWRITE, forged)).status, 401);
  assert.deepEqual((await call('/ai/rewrite', REWRITE, token)).body, { paragraphs: ['1', '2'] });
  assert.equal((await call('/ai/rewrite', { paragraphs: [] }, token)).status, 400);
  assert.equal((await call('/ai/ask', { question: ' ' }, token)).status, 400);
});

test('falls back to Groq when Gemini errors or returns the wrong number of paragraphs', async (t) => {
  for (const bad of [{ ok: false, status: 500 }, gemini('{"paragraphs":["only one"]}')]) {
    const { call, signup } = await start(t, async (url) => (url.includes('google') ? bad : groq(GOOD)));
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
  assert.equal((await call('/ai/rewrite', REWRITE, await signup('c@d.co'))).status, 200);
});

test('CORS allows extensions only; oversized bodies are rejected', async (t) => {
  const { call } = await start(t);
  const origin = async (Origin) => (await call('/auth/login', {}, null, { Origin })).headers.get('access-control-allow-origin');
  assert.equal(await origin('https://evil.example'), null);
  assert.equal(await origin('chrome-extension://abc'), 'chrome-extension://abc');
  assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'x'.repeat(70000) })).status, 413);
});
