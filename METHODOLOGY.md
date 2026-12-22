# Methodology

How AdaptAI decides what to change on a page. [Back to README](./README.md)

## 1. Settings

Setup asks what is easiest to read and what helps with long text, then runs a click test. Every answer maps directly to a setting, and every setting can be changed later. There are no scores and no diagnosis.

| Answer | Setting |
| :--- | :--- |
| Larger text | Text at 1.5× |
| High contrast | Light text on `#09090b` |
| Plain language | Paragraphs are rewritten by AI |
| OpenDyslexic letters | The page font changes |
| More space between lines | Line height 1.8 |
| Click test averages over 1.2 s, or has two misses | Suggests larger buttons. The reader confirms |

The click test thresholds are a judgement, not a clinical measure. `normalizeProfile` in `extension/lib/core.js` limits every saved value to a safe range.

## 2. Applying settings

The content script writes the active settings to one `data-adaptai` attribute on the page, and `styles.css` holds one block of rules per setting. A setting that is off changes nothing, so larger text alone keeps the page's colours. The AI has no influence on styling.

Once setup is done, settings apply to each page before it is drawn. The reader can turn this off everywhere or per site. Restore leaves that page alone until it is reloaded. Automatic adapting never starts a rewrite.

For the contrast themes, the content script finds every element that paints its own background and recolours it, including content added later.

## 3. Plain language

Runs only when the reader presses Adapt or Plain language.

1. Collect up to 15 visible `<p>` elements, and `<li>` elements inside `main` or `article`, longer than 40 characters. Skip navigation, footers, code, editable text, and anything with an image or a control inside.
2. Stop before the text passes about 7,500 characters. Paragraphs are never cut in half.
3. The backend builds the prompt. Page text is fenced and marked as untrusted, because a page can contain text aimed at the AI.
4. Gemini is tried first, then Groq, with 15 seconds each. A reply counts only if it has exactly one string per paragraph. Otherwise text could land in the wrong place.
5. Rewrites are inserted as plain text, never as HTML. A link is kept when its words appear in the new text.

If it fails, the text stays as it was and the toolbar says why. There is no offline rewrite: an earlier rule-based one broke grammar.

## 4. Restore

The original nodes are kept in memory and put back, so links and their behaviour return exactly. Adapting the same text again reuses the last rewrite without another AI call.

## 5. Limitations

- Whether rewrites help readers has not been tested.
- An AI can change or drop facts despite the prompt.
- Content that loads after Adapt is styled but not rewritten.
