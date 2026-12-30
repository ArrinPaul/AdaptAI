// npm run setup: makes .env if there is none, says what is filled in, and tries every AI feature with the real keys.
// Never prints a key. It sends one made-up sentence to each AI service, and asks the database for nothing but a number.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createApp, missingForPublic, openDatabase } = require('../server/index.js');
const google = require('../test/fixtures/google.js');
const { TERMS_VERSION } = require('../extension/lib/core.js');

const root = path.join(__dirname, '..');
const hosting = process.argv.includes('--hosting');
const file = path.join(root, hosting ? '.env.production' : '.env');
if (!fs.existsSync(file)) {
  const secret = () => randomBytes(32).toString('hex');
  const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  fs.writeFileSync(file, hosting ? example.replace(/^TOKEN_SECRET=$/m, () => `TOKEN_SECRET=${secret()}`).replace(/^DATA_KEY=$/m, () => `DATA_KEY=${secret()}`) : example, { mode: 0o600 });
  console.log(`Made ${file}. Open it in a text editor, fill in the keys, save, and run this again.`);
}
process.loadEnvFile(file);

const SAMPLE = 'The municipal committee deliberated extensively before ratifying the proposed expenditure of 40 euros.';
async function tryService(name) {
  const errors = [];
  const { warn } = console;
  console.warn = (line) => errors.push(line);
  const env = { ...process.env, GEMINI_API_KEY: '', GROQ_API_KEY: '', [name]: process.env[name], TURSO_DATABASE_URL: '', GOOGLE_CLIENT_ID: google.CLIENT_ID, TOKEN_SECRET: randomBytes(32).toString('hex') };
  const server = createApp({ env, dataFile: ':memory:', fetchImpl: google.withGoogle(fetch) });
  try {
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const call = async (url, body, token) => {
      const reply = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      return { ok: reply.ok, ...await reply.json() };
    };
    const { token } = await call('/auth/google', { idToken: google.signIn('setup'), nonce: google.NONCE, adult: true, terms: TERMS_VERSION });
    const results = {
      'Plain language': await call('/ai/rewrite', { paragraphs: [SAMPLE, SAMPLE], language: 'hi' }, token),
      Ask: await call('/ai/ask', { question: 'How much was agreed?', pageText: SAMPLE }, token),
      Explain: await call('/ai/explain', { word: 'ratifying', sentence: SAMPLE }, token),
    };
    for (const [feature, reply] of Object.entries(results)) {
      console.log(`  ${reply.ok ? 'works ' : 'FAILED'}  ${feature}: ${(reply.ok ? reply.text || reply.paragraphs[0] : errors.at(-1) || reply.error).slice(0, 110)}`);
    }
    return Object.values(results).every((reply) => reply.ok);
  } finally { console.warn = warn; server.close(); server.closeAllConnections(); }
}

(async () => {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') console.log('Warning: NODE_TLS_REJECT_UNAUTHORIZED=0 is set in this window. It makes connections unsafe. Remove it.');
  let working = 0;
  let otherFailed = false;
  console.log(`Settings from ${file}`);
  for (const name of ['GEMINI_API_KEY', 'GROQ_API_KEY']) {
    console.log(`${name}: ${process.env[name] ? 'filled in, trying it' : 'empty'}`);
    if (process.env[name] && await tryService(name)) working++;
  }
  const { TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, GOOGLE_CLIENT_ID } = process.env;
  if (TURSO_DATABASE_URL && TURSO_AUTH_TOKEN) {
    console.log('Turso: filled in, trying it');
    try { await openDatabase({ env: process.env, fetchImpl: fetch }).run('SELECT 1 AS one'); console.log('  works'); } catch { otherFailed = true; console.log('  FAILED  See the line above. Check the address and the token'); }
  } else console.log('Turso: empty (fine on your own computer: accounts are kept in server/adaptai.db)');
  const idLooksRight = /^[\w-]+\.apps\.googleusercontent\.com$/.test(GOOGLE_CLIENT_ID || '');
  if (GOOGLE_CLIENT_ID && !idLooksRight) otherFailed = true;
  console.log(`GOOGLE_CLIENT_ID: ${!GOOGLE_CLIENT_ID ? 'empty, so nobody can sign in' : idLooksRight ? 'looks right. Sign in once to test it' : 'FAILED  It should end in .apps.googleusercontent.com'}`);
  if (hosting) {
    const missing = missingForPublic(process.env);
    console.log(missing.length ? `\nStill needed before the server can go online:\n- ${missing.join('\n- ')}` : '\nEverything the public server needs is filled in.');
    process.exitCode = missing.length || !working || otherFailed ? 1 : 0;
    return;
  }
  console.log(working ? '\nThe AI features work. Start the server with: npm start' : '\nNo AI key works yet. Get one at https://aistudio.google.com/apikey and put it in .env after GEMINI_API_KEY=');
  process.exitCode = working ? 0 : 1;
})();
