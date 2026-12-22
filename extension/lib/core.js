// Pure logic with no chrome.* calls, so Node tests can load it.
// UMD: sets self.AdaptCore in the extension and module.exports in Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AdaptCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function buildSystemPrompt(userProfile, scrapedPageText) {
    const visual = userProfile?.visual || {};
    const cognitive = userProfile?.cognitive || {};

    const systemInstruction = `You are AdaptAI, an intelligent real-time web accessibility and text restructuring engine.
Analyze the user's accessibility profile and the provided webpage text content.

User Persona: ${userProfile?.personaName || 'Accessibility User'}
Preferences:
- High Contrast Theme Required: ${visual.highContrast ? 'YES' : 'NO'}
- Font Scale Required: ${visual.fontScale || 1.0}x
- Dyslexia-Friendly Font Required: ${cognitive.dyslexicFont ? 'YES' : 'NO'}
- AI Text Restructuring Required: ${cognitive.simplifyText ? 'YES' : 'NO'}

CRITICAL INSTRUCTIONS:
1. CSS Variable Overrides:
   - If High Contrast is YES: set "--adapt-bg-color": "#09090b", "--adapt-text-color": "#f4f4f5", "--adapt-font-scale": "${visual.fontScale || 1.4}".
   - Else: set "--adapt-bg-color": "#09090b", "--adapt-text-color": "#f4f4f5", "--adapt-font-scale": "${visual.fontScale || 1.0}".
2. Text Restructuring (Keep SAME text/facts, restructured for plain-language legibility):
   - If Text Restructuring is YES: Take each original paragraph from the webpage content and RESTRUCTURE the text in-place.
     * Keep the EXACT same facts, entities, numbers, names, and information from the original text.
     * Do NOT write high-level summaries or meta-labels (NEVER prepend with "Summary:", "Simplified Summary:", etc.).
     * Restructure long, convoluted, passive sentences into clear, direct, readable sentences using plain language.
     * Return an array of strings in "simplifiedText", where each string directly corresponds to the restructured version of each input paragraph.
   - If NO: return an empty array [] for "simplifiedText".
3. Voice Intent:
   - Determine if navigation intent (e.g. "scroll_down") is requested or set to null.

You MUST respond strictly using the required JSON schema without markdown formatting.`;

    const userContent = `Webpage Content Scraped From DOM:\n${scrapedPageText}`;
    return { systemInstruction, userContent };
  }

  function validatePersonalizationPayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (!Array.isArray(payload.recommendations)) return false;
    return payload.recommendations.every(
      (rec) => rec && typeof rec.type === 'string' && typeof rec.instruction === 'string'
    );
  }

  // Offline rewrite used when both AI calls fail.
  function localRewrite(paragraph) {
    return paragraph
      .replace(/;\s+/g, '. ')
      .replace(/,\s+which\s+/gi, '. This ')
      .replace(/,\s+and\s+furthermore\s+/gi, '. Also, ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  return { buildSystemPrompt, validatePersonalizationPayload, localRewrite };
});
