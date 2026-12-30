// Stands in for Google in tests and in "npm run setup": its public keys, and sign-ins that it signed.
const crypto = require('node:crypto');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const CLIENT_ID = 'test.apps.googleusercontent.com';
const NONCE = 'a-nonce-of-16-or-more';
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function signIn(sub, claims = {}, { alg = 'RS256', kid = 'k1', key = privateKey } = {}) {
  const body = `${part({ alg, kid })}.${part({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub, nonce: NONCE, exp: Date.now() / 1000 + 600, ...claims })}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`;
}
// Answers for Google's address, and passes everything else on.
const withGoogle = (fetchImpl) => async (url, options) => (new URL(url).hostname === 'www.googleapis.com'
  ? { ok: true, json: async () => ({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] }) } : fetchImpl(url, options));

module.exports = { CLIENT_ID, NONCE, signIn, withGoogle };
