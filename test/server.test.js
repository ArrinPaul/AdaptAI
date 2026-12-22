const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createApp } = require('../server/index.js');

async function start(fetchImpl) {
  const usersFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-')), 'users.json');
  const env = { TOKEN_SECRET: 'test-secret-1234567890', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' };
  const server = createApp({ env, usersFile, fetchImpl });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body, token, headers = {}) => {
    const r = await fetch(base + p, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    });
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  return { server, call, base };
}

const geminiOk = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }) });
const AI = { mode: 'json', systemInstruction: 's', userContent: 'u' };

test('refuses to start without a TOKEN_SECRET', () => assert.throws(() => createApp({ env: {} })));

test('signup, duplicate, login, bad password', async () => {
  const { server, call } = await start(geminiOk);
  try {
    const s = await call('/auth/signup', { email: 'a@b.co', password: 'password1' });
    assert.equal(s.status, 201); assert.ok(s.body.token);
    assert.equal((await call('/auth/signup', { email: 'A@B.co', password: 'password1' })).status, 409);
    assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'password1' })).status, 200);
    assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'wrongwrong' })).status, 401);
    assert.equal((await call('/auth/login', { email: 'nobody@b.co', password: 'password1' })).status, 401);
    assert.equal((await call('/auth/signup', { email: 'bad', password: 'password1' })).status, 400);
    assert.equal((await call('/auth/signup', { email: 'c@d.co', password: 'short' })).status, 400);
  } finally { server.close(); }
});

test('/ai needs a valid token and forwards to the provider', async () => {
  const { server, call } = await start(geminiOk);
  try {
    assert.equal((await call('/ai', AI)).status, 401);
    assert.equal((await call('/ai', AI, 'forged.token')).status, 401);
    const { body: { token } } = await call('/auth/signup', { email: 'a@b.co', password: 'password1' });
    const ok = await call('/ai', AI, token);
    assert.equal(ok.status, 200); assert.equal(ok.body.text, '{"a":1}');
    assert.equal((await call('/ai', { ...AI, mode: 'bad' }, token)).status, 400);
    assert.equal((await call('/ai', { ...AI, userContent: 'x'.repeat(30000) }, token)).status, 400);
  } finally { server.close(); }
});

test('falls back to Groq when Gemini fails; 502 when both fail', async () => {
  let n = 0;
  const f = async (url) => {
    n++;
    if (String(url).includes('google')) return { ok: false, status: 500 };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'hi' } }] }) };
  };
  const { server, call } = await start(f);
  try {
    const { body: { token } } = await call('/auth/signup', { email: 'a@b.co', password: 'password1' });
    assert.equal((await call('/ai', { ...AI, mode: 'text' }, token)).body.text, 'hi');
  } finally { server.close(); }
  const { server: s2, call: c2 } = await start(async () => ({ ok: false, status: 500 }));
  try {
    const { body: { token } } = await c2('/auth/signup', { email: 'a@b.co', password: 'password1' });
    assert.equal((await c2('/ai', AI, token)).status, 502);
  } finally { s2.close(); }
});

test('rate limit kicks in after 30 calls a minute', async () => {
  const { server, call } = await start(geminiOk);
  try {
    const { body: { token } } = await call('/auth/signup', { email: 'a@b.co', password: 'password1' });
    let last;
    for (let i = 0; i < 31; i++) last = await call('/ai', AI, token);
    assert.equal(last.status, 429);
  } finally { server.close(); }
});

test('CORS only echoes extension origins; oversized body is rejected', async () => {
  const { server, call } = await start(geminiOk);
  try {
    const web = await call('/auth/login', {}, null, { Origin: 'https://evil.example' });
    assert.equal(web.headers.get('access-control-allow-origin'), null);
    const ext = await call('/auth/login', {}, null, { Origin: 'chrome-extension://abc' });
    assert.equal(ext.headers.get('access-control-allow-origin'), 'chrome-extension://abc');
    const big = await call('/auth/login', { email: 'a@b.co', password: 'x'.repeat(70000) });
    assert.equal(big.status, 413);
  } finally { server.close(); }
});
