// npm run setup: makes .env if there is none, says what is filled in, and tries every AI feature with the real keys.
// Never prints a key. It sends one made-up sentence to each AI service, and one email from the Gmail account to itself.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createApp, missingForPublic, sendGmail } = require('../server/index.js');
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
  const env = { ...process.env, GEMINI_API_KEY: '', GROQ_API_KEY: '', [name]: process.env[name], RESEND_API_KEY: '', GMAIL_USER: '', DATA_KEY: '', TOKEN_SECRET: randomBytes(32).toString('hex') };
  const server = createApp({ env, usersFile: ':memory:' });
  try {
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const call = async (url, body, token) => {
      const reply = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      return { ok: reply.ok, ...await reply.json() };
    };
    const { token } = await call('/auth/signup', { email: 'setup@example.com', password: randomBytes(12).toString('hex'), adult: true, terms: TERMS_VERSION });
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
  let mailFailed = false;
  console.log(`Settings from ${file}`);
  for (const name of ['GEMINI_API_KEY', 'GROQ_API_KEY']) {
    console.log(`${name}: ${process.env[name] ? 'filled in, trying it' : 'empty'}`);
    if (process.env[name] && await tryService(name)) working++;
  }
  const { GMAIL_USER, GMAIL_APP_PASSWORD, RESEND_API_KEY, MAIL_FROM } = process.env;
  if (RESEND_API_KEY && MAIL_FROM) console.log('Email: Resend is filled in. Sign up once to test it');
  else if (GMAIL_USER && GMAIL_APP_PASSWORD) {
    console.log('Email: Gmail is filled in, trying it');
    try {
      await sendGmail({ user: GMAIL_USER, password: GMAIL_APP_PASSWORD, to: GMAIL_USER, subject: 'AdaptAI test', body: 'AdaptAI can send email from this account.' });
      console.log('  works   Look for "AdaptAI test" in that inbox');
    } catch (e) { mailFailed = true; console.log(`  FAILED  ${e.message}`); }
  } else console.log('Email: empty (fine on your own computer: codes are printed in the server window)');
  if (hosting) {
    const missing = missingForPublic(process.env);
    console.log(missing.length ? `\nStill needed before the server can go online:\n- ${missing.join('\n- ')}` : '\nEverything the public server needs is filled in. Keep a copy of this file somewhere safe: without DATA_KEY all accounts are lost.');
    process.exitCode = missing.length || !working || mailFailed ? 1 : 0;
    return;
  }
  console.log(working ? '\nThe AI features work. Start the server with: npm start' : '\nNo AI key works yet. Get one at https://aistudio.google.com/apikey and put it in .env after GEMINI_API_KEY=');
  process.exitCode = working ? 0 : 1;
})();
