const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSystemPrompt, validatePersonalizationPayload, localRewrite } = require('../extension/lib/core.js');

test('buildSystemPrompt reflects profile and embeds page text', () => {
  const { systemInstruction, userContent } = buildSystemPrompt(
    { personaName: 'P', visual: { fontScale: 1.5 }, cognitive: { simplifyText: true } }, 'PAGE');
  assert.match(systemInstruction, /User Persona: P/);
  assert.match(systemInstruction, /Font Scale Required: 1.5x/);
  assert.match(systemInstruction, /AI Text Restructuring Required: YES/);
  assert.match(userContent, /PAGE$/);
});

test('buildSystemPrompt tolerates a missing profile', () => {
  assert.match(buildSystemPrompt(undefined, 'x').systemInstruction, /Accessibility User/);
});

test('validatePersonalizationPayload', () => {
  assert.equal(validatePersonalizationPayload(null), false);
  assert.equal(validatePersonalizationPayload({ recommendations: 'no' }), false);
  assert.equal(validatePersonalizationPayload({ recommendations: [null] }), false);
  assert.equal(validatePersonalizationPayload({ recommendations: [{ type: 'a' }] }), false);
  assert.equal(validatePersonalizationPayload({ recommendations: [{ type: 'a', instruction: 'b' }] }), true);
});

test('localRewrite splits long sentences and collapses spaces', () => {
  assert.equal(localRewrite('A; B,  which is C'), 'A. B. This is C');
});
