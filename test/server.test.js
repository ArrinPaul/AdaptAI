const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createApp, sendGmail } = require('../server/index.js');

const gemini = (text) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
const groq = (text) => ({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });
const OK = { adult: true, terms: require('../extension/lib/core.js').TERMS_VERSION };
const REWRITE = { paragraphs: ['One.', 'Two.'] };
const GOOD = '{"paragraphs":["1","2"]}';

async function start(t, fetchImpl = async () => gemini(GOOD), env = {}, usersFile = ':memory:', gmail = undefined) {
  t.mock.method(console, 'log', () => {});
  const server = createApp({ env: { TOKEN_SECRET: 'test-secret-1234567890', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q', ...env }, usersFile, fetchImpl, gmail });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  t.mock.method(console, 'warn', () => {});
  const call = async (url, body, token, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    });
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  const signup = async (email = 'a@b.co') => (await call('/auth/signup', { email, password: 'password1', ...OK })).body.token;
  return { call, signup };
}

test('refuses to start with a missing, short or example TOKEN_SECRET', () => {
  for (const TOKEN_SECRET of [undefined, 'short', 'change-me-to-a-long-random-string']) assert.throws(() => createApp({ env: { TOKEN_SECRET }, usersFile: ':memory:' }));
});

test('sign-up and sign-in', async (t) => {
  const { call } = await start(t);
  const status = async (url, email, password) => (await call(url, { email, password, ...OK })).status;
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
  const forged = `${Buffer.from('{"id":"a@b.co","exp":9e15}').toString('base64url')}.${token.split('.')[1]}`;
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
  assert.equal((await call('/ai/rewrite', REWRITE, await signup('c@d.co'))).status, 200);
});

test('CORS allows extensions only; oversized bodies are rejected', async (t) => {
  const { call } = await start(t);
  const origin = async (Origin) => (await call('/auth/login', {}, null, { Origin })).headers.get('access-control-allow-origin');
  assert.equal(await origin('https://evil.example'), null);
  assert.equal(await origin('chrome-extension://abc'), 'chrome-extension://abc');
  assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'x'.repeat(140000) })).status, 413);
});

// Catches the emails instead of sending them.
function mailbox() {
  const codes = [];
  const fetchImpl = async (url, opt) => {
    if (new URL(url).hostname !== 'api.resend.com') return gemini(GOOD);
    codes.push(JSON.parse(opt.body).text.match(/\d{6}/)[0]);
    return { ok: true, json: async () => ({}) };
  };
  return { codes, fetchImpl };
}
const mailed = async (codes, n) => { for (let i = 0; i < 100 && codes.length < n; i++) await new Promise((r) => setTimeout(r, 10)); assert.equal(codes.length, n); };
const MAIL = { RESEND_API_KEY: 'r', MAIL_FROM: 'AdaptAI <hi@example.com>' };

test('with email set up, AI needs a confirmed address', async (t) => {
  const { codes, fetchImpl } = mailbox();
  const { call, signup } = await start(t, fetchImpl, MAIL);
  const token = await signup();
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 403);
  assert.equal((await call('/auth/verify', { email: 'a@b.co', code: 'nope' }, token)).status, 400);
  assert.equal((await call('/auth/verify', { email: 'other@b.co', code: codes[0] }, token)).status, 401, 'a code works for one address only');
  assert.equal((await call('/auth/verify', { email: 'a@b.co', code: codes[0] })).status, 401, 'needs the sign-in that chose the password');
  assert.equal((await call('/auth/verify', { email: 'a@b.co', code: codes[0] }, token)).status, 200);
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 200);
  assert.equal((await call('/auth/verify', { email: 'a@b.co', code: codes[0] }, token)).status, 400, 'a code works once');
});

test('password reset signs out old sessions; codes cannot be guessed; unknown emails are not revealed', async (t) => {
  const { codes, fetchImpl } = mailbox();
  const { call, signup } = await start(t, fetchImpl, { ...MAIL, TRUST_PROXY: '1' });
  const old = await signup();
  const shape = async (email) => { const { body } = await call('/auth/forgot', { email }); const { ticket } = body; body.ticket = ticket.length; return { body, ticket }; };
  const nobody = await shape('nobody@b.co'), owner = await shape('a@b.co');
  assert.deepEqual(nobody.body, owner.body);
  await mailed(codes, 2);
  for (let i = 0; i < 5; i++) await call('/auth/reset', { email: 'a@b.co', code: 'x', ticket: owner.ticket, password: 'password2' });
  assert.equal((await call('/auth/reset', { email: 'a@b.co', code: codes.at(-1), ticket: owner.ticket, password: 'password2' })).status, 400, 'five wrong tries end the code');
  const { ticket } = (await call('/auth/forgot', { email: 'a@b.co' })).body;
  await mailed(codes, 3);
  // A stranger, from another address, asks for codes and guesses. The owner's code still works.
  const from = { 'X-Forwarded-For': '10.1.1.1' };
  const theirs = (await call('/auth/forgot', { email: 'a@b.co' }, null, from)).body.ticket;
  await mailed(codes, 4);
  for (const t2 of [theirs, undefined]) for (let i = 0; i < 5; i++) await call('/auth/reset', { email: 'a@b.co', code: 'x', ticket: t2, password: 'password9' }, null, from);
  assert.equal((await call('/auth/reset', { email: 'a@b.co', code: codes[2], ticket: theirs, password: 'password9' }, null, from)).status, 400);
  const fresh = await call('/auth/reset', { email: 'a@b.co', code: codes[2], ticket, password: 'password2' });
  assert.equal(fresh.status, 200);
  assert.equal((await call('/ai/rewrite', REWRITE, old)).status, 401);
  assert.equal((await call('/ai/rewrite', REWRITE, fresh.body.token)).status, 200);
  assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'password1' })).status, 401);
});

test('deleting an account needs the password and really removes it', async (t) => {
  const { call, signup } = await start(t);
  const token = await signup();
  assert.equal((await call('/auth/delete', { email: 'a@b.co', password: 'wrong-one' })).status, 401);
  assert.equal((await call('/auth/delete', { email: 'a@b.co', password: 'password1' })).status, 200);
  assert.equal((await call('/ai/rewrite', REWRITE, token)).status, 401);
  assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'password1' })).status, 401);
});

test('daily limits: per person, and a cap for everyone together', async (t) => {
  const { call, signup } = await start(t, undefined, { DAILY_PER_USER: '2', DAILY_TOTAL: '3' });
  const [a, b] = [await signup(), await signup('c@d.co')];
  const status = async (token) => (await call('/ai/rewrite', REWRITE, token)).status;
  assert.deepEqual([await status(a), await status(a), await status(a)], [200, 200, 429]);
  assert.deepEqual([await status(b), await status(b)], [200, 503]);
});

test('a database from the previous version keeps its accounts', async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const file = require('node:path').join(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'adaptai-')), 'u.db');
  const db = new DatabaseSync(file);
  const crypto = require('node:crypto');
  db.exec('CREATE TABLE users (email TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, created TEXT NOT NULL) STRICT');
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run('a@b.co', 's', crypto.scryptSync('password1', 's', 64).toString('hex'), '');
  db.close();
  const { call } = await start(t, undefined, MAIL, file);
  const { status, body } = await call('/auth/login', { email: 'a@b.co', password: 'password1' });
  assert.equal(status, 200);
  assert.equal(body.verified, true);
});

test('sign-up needs an adult who accepts the current terms', async (t) => {
  const { call } = await start(t);
  for (const extra of [{}, { ...OK, adult: false }, { ...OK, terms: 'old' }]) {
    assert.equal((await call('/auth/signup', { email: 'a@b.co', password: 'password1', ...extra })).status, 400);
  }
});

test('the database never holds an email address, and people can download what it does hold', async (t) => {
  const file = require('node:path').join(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'adaptai-')), 'u.db');
  const { call, signup } = await start(t, undefined, {}, file);
  const token = await signup('someone@example.com');
  await call('/ai/rewrite', REWRITE, token);
  assert.ok(!require('node:fs').readFileSync(file).includes('someone'));
  assert.ok(!Buffer.from(token.split('.')[0], 'base64url').toString().includes('someone'));
  assert.equal((await call('/auth/export', { email: 'someone@example.com', password: 'wrong-one' })).status, 401);
  const { data } = (await call('/auth/export', { email: 'someone@example.com', password: 'password1' })).body;
  assert.equal(data.termsAccepted, OK.terms);
  assert.equal(data.aiRequestsPerDay[0].count, 1);
});

test('old records are removed on time', async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const file = require('node:path').join(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'adaptai-')), 'u.db');
  const env = { TOKEN_SECRET: 'test-secret-1234567890' };
  createApp({ env, usersFile: file }).emit('close');
  const db = new DatabaseSync(file);
  const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
  const user = db.prepare('INSERT INTO users (id, salt, hash, created, verified) VALUES (?, 1, 1, ?, ?)');
  user.run('old-unconfirmed', ago(8), 0); user.run('new-unconfirmed', ago(6), 0); user.run('old-confirmed', ago(900), 1);
  const use = db.prepare("INSERT INTO usage VALUES (?, 'old-confirmed', 1)");
  use.run(ago(400).slice(0, 10)); use.run(ago(300).slice(0, 10));
  createApp({ env, usersFile: file }).emit('close');
  assert.deepEqual(db.prepare('SELECT id FROM users ORDER BY id').all().map((r) => r.id), ['new-unconfirmed', 'old-confirmed']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM usage').get().n, 1);
  db.close();
});

test('deleting the account does not reset the daily limits, and old sign-ins stay out of a new account', async (t) => {
  const { call, signup } = await start(t, undefined, { DAILY_PER_USER: '2', DAILY_TOTAL: '2' });
  const old = await signup();
  await call('/ai/rewrite', REWRITE, old);
  await call('/ai/rewrite', REWRITE, old);
  await call('/auth/delete', { email: 'a@b.co', password: 'password1' });
  const fresh = await signup();
  assert.equal((await call('/ai/rewrite', REWRITE, old)).status, 401);
  assert.equal((await call('/ai/rewrite', REWRITE, fresh)).status, 429);
  assert.equal((await call('/ai/rewrite', REWRITE, await signup('c@d.co'))).status, 503);
});

test('signing up again with someone else\'s unconfirmed address does not get it confirmed', async (t) => {
  const { codes, fetchImpl } = mailbox();
  const { call, signup } = await start(t, fetchImpl, MAIL);
  const owner = await signup();
  await call('/auth/signup', { email: 'a@b.co', password: 'stranger1', ...OK });
  assert.equal((await call('/auth/verify', { email: 'a@b.co', code: codes[1] }, owner)).status, 401);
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

test('a mail problem at sign-up still gives the account; a server without mail says so', async (t) => {
  const broken = await start(t, async () => ({ ok: false, status: 500 }), MAIL);
  t.mock.method(console, 'error', () => {});
  const { status, body } = await broken.call('/auth/signup', { email: 'a@b.co', password: 'password1', ...OK });
  assert.equal(status, 200);
  assert.ok(body.token && /could not be sent/.test(body.mailError));
  const none = await start(t);
  assert.equal((await none.call('/auth/forgot', { email: 'a@b.co' })).body.mailOff, true);
});

test('wrong passwords are limited per account from any number of addresses, and a /64 block counts as one', async (t) => {
  const { call, signup } = await start(t, undefined, { TRUST_PROXY: '1' });
  const token = await signup();
  const login = async (from, password) => (await call('/auth/login', { email: 'a@b.co', password }, null, { 'X-Forwarded-For': from })).status;
  for (let i = 0; i < 50; i += 10) assert.deepEqual(new Set(await Promise.all(Array.from({ length: 10 }, (_, j) => login(`10.0.${i}.${j}`, 'wrong-one')))), new Set([401]));
  assert.equal(await login('10.9.9.9', 'password1'), 429);
  assert.equal((await call('/auth/export', { email: 'a@b.co', password: 'password1' }, token)).status, 200, 'the owner, still signed in, is not locked out');
  const seen = [];
  for (let i = 0; i < 21; i++) seen.push((await call('/auth/login', { email: 'bad' }, null, { 'X-Forwarded-For': `2001:db8::${i + 1}` })).status);
  assert.equal(seen[20], 429);
});

test('web pages, form posts and disguised addresses are refused; accents can be typed either way', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'password1' }, null, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/auth/login', { email: 'a@b.co', password: 'password1' }, null, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('/auth/signup', { email: 'x<a@b.co>', password: 'password1', ...OK })).status, 400);
  assert.equal((await call('/auth/signup', { email: 'jos\u00e9@b.co', password: 'pass\u00e9word', ...OK })).status, 200);
  assert.equal((await call('/auth/login', { email: 'jose\u0301@b.co', password: 'passe\u0301word' })).status, 200);
});

test('a public server does not start half set up', () => {
  const { missingForPublic } = require('../server/index.js');
  const good = { TOKEN_SECRET: 'a'.repeat(32), DATA_KEY: 'b'.repeat(32), GEMINI_API_KEY: 'g', RESEND_API_KEY: 'r', MAIL_FROM: 'x@example.com' };
  assert.deepEqual(missingForPublic(good), []);
  assert.deepEqual(missingForPublic({ ...good, RESEND_API_KEY: '', GMAIL_USER: 'x@gmail.com', GMAIL_APP_PASSWORD: 'p' }), []);
  for (const change of [{ TOKEN_SECRET: '' }, { DATA_KEY: 'short' }, { DATA_KEY: good.TOKEN_SECRET }, { GEMINI_API_KEY: '' }, { MAIL_FROM: '' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' }]) {
    assert.equal(missingForPublic({ ...good, ...change }).length, 1, JSON.stringify(change));
  }
});

test('the header of the host decides who is who, and a made-up X-Forwarded-For does not help', async (t) => {
  const { call } = await start(t, undefined, { CLIENT_IP_HEADER: 'Fly-Client-IP' });
  const tries = async (ip, fake) => (await call('/auth/login', { email: 'bad' }, null, { 'Fly-Client-IP': ip, 'X-Forwarded-For': fake })).status;
  for (let i = 0; i < 20; i++) assert.equal(await tries('10.0.0.1', `1.1.1.${i}`), 400);
  assert.equal(await tries('10.0.0.1', '9.9.9.9'), 429);
  assert.equal(await tries('10.0.0.2', '9.9.9.9'), 400, 'other visitors are not affected');
});

test('the thoughts of an AI model never reach the reader', async (t) => {
  const { call, signup } = await start(t, async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: 'The ' }, { text: 'answer.' }] } }] }) }));
  assert.equal((await call('/ai/ask', { question: 'x' }, await signup())).body.text, 'The answer.');
});

// Speaks like Gmail, without encryption, and keeps what it was told.
async function fakeGmail(t, { login = '235 2.7.0 Accepted' } = {}) {
  const seen = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inMail = false;
    socket.on('error', () => {});
    socket.write('220 smtp.gmail.com ESMTP\r\n');
    socket.on('data', (data) => {
      buffer += data;
      for (let end; (end = buffer.indexOf(inMail ? '\r\n.\r\n' : '\r\n')) >= 0;) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + (inMail ? 5 : 2));
        seen.push(line);
        if (inMail) { inMail = false; socket.write('250 OK\r\n'); continue; }
        if (line === 'QUIT') { socket.end('221 bye\r\n'); return; }
        inMail = line === 'DATA';
        // The answer to EHLO has several lines and comes in two pieces, as it can on a real network.
        if (line.startsWith('EHLO')) { socket.write('250-smtp.gmail.com\r\n250-AUTH PL'); setTimeout(() => socket.write('AIN\r\n250 SMTPUTF8\r\n'), 20); } else socket.write(`${inMail ? '354 Go' : line.startsWith('AUTH') ? login : '250 OK'}\r\n`);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { seen, gmail: (mail) => sendGmail(mail, () => net.connect(server.address().port, '127.0.0.1')) };
}
const GMAIL = { GMAIL_USER: 'codes@gmail.com', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop' };

test('a code sent through Gmail reaches the right address and works', async (t) => {
  const { seen, gmail } = await fakeGmail(t);
  const { call } = await start(t, undefined, GMAIL, ':memory:', gmail);
  const { body } = await call('/auth/signup', { email: 'a@b.co', password: 'password1', ...OK });
  assert.equal(body.verified, false);
  assert.equal(Buffer.from(seen[1].split(' ')[2], 'base64').toString(), '\0codes@gmail.com\0abcdefghijklmnop');
  assert.deepEqual(seen.slice(2, 5), ['MAIL FROM:<codes@gmail.com>', 'RCPT TO:<a@b.co>', 'DATA']);
  assert.match(seen[5], /^From: AdaptAI <codes@gmail\.com>\r\nTo: <a@b\.co>\r\nSubject: /);
  const code = /code is (\d{6})/.exec(seen[5])[1];
  assert.equal((await call('/auth/verify', { email: 'a@b.co', code }, body.token)).status, 200);
});

test('Gmail problems give a clear error and never log the password', async (t) => {
  const { gmail } = await fakeGmail(t, { login: '535 5.7.8 Username and Password not accepted' });
  const errors = t.mock.method(console, 'error', () => {});
  const { call } = await start(t, undefined, GMAIL, ':memory:', gmail);
  await call('/auth/signup', { email: 'a@b.co', password: 'password1', ...OK });
  const log = errors.mock.calls.map((c) => c.arguments.join(' ')).join();
  assert.match(log, /535/);
  assert.doesNotMatch(log, /abcd|AUTH/);
  const mail = { user: 'u@gmail.com', password: 'p', subject: 's', body: 'b' };
  await assert.rejects(sendGmail({ ...mail, to: 'é@b.co' }), /plain English/);
  await assert.rejects(sendGmail({ ...mail, to: 'a@b.co' }, () => net.connect(1, '127.0.0.1')), /ECONNREFUSED/);
});
