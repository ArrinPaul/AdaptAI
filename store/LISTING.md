# Chrome Web Store listing

Copy these into the developer dashboard. Pictures are in this folder: five screenshots (1280×800) and the small promo tile (440×280). Make them again with `node scripts/make-store-art.js`.

**Name:** AdaptAI

**Category:** Accessibility

**Short description:** taken from the manifest.

**Description**

Make any web page easier to read. Choose your settings once, and every page you open follows them.

For people with low vision, dyslexia, or trouble hitting small buttons, and anyone tired of dense pages.

- Larger text, more line spacing and seven colour themes, from calm cream to high contrast
- OpenDyslexic letters
- Read aloud, with each word marked as it is spoken
- Focus, which hides menus and adverts and dims all but one paragraph
- Larger buttons
- PDFs as easy-to-read pages
- Different settings for any site

With a free account for people aged 18 or over, an AI service can also rewrite difficult paragraphs in plain language, explain a word you select, and answer questions about the page, in 16 languages.

AdaptAI has no ads and no tracking. Page text is sent only when you ask for an AI feature.

**Single purpose:** Making web pages and PDFs easier to read for each person.

**Why each permission is needed**

| Permission | Reason |
| :--- | :--- |
| Access to all websites | Reading settings must apply on whatever page the person opens, including tabs already open when AdaptAI is installed |
| storage | Keeps the person's reading settings and sign-in |
| scripting | Adds AdaptAI to tabs that were open before it was installed or updated |

**Data use form:** collects email address and password (account), and website content (only when an AI feature is used). Not sold, not used for anything else.

**Privacy policy:** https://arrinpaul.github.io/AdaptAI/privacy

## Before you submit

- [ ] The backend is hosted on https, and `DEFAULT_BACKEND` in `extension/background.js` points to it
- [ ] `GMAIL_USER` and `GMAIL_APP_PASSWORD` (or `RESEND_API_KEY` and `MAIL_FROM`), `DAILY_PER_USER` and `DAILY_TOTAL` are set there, plus a spending limit with the AI provider
- [ ] The Gemini project is a **paid** one, and Groq has zero data retention turned on (see SECURITY.md)
- [ ] A contact email is in PRIVACY.md and TERMS.md
- [ ] A lawyer has read PRIVACY.md and TERMS.md
- [ ] Sign-up, plain language, Ask and Explain work with the real AI
- [ ] Hindi and Tamil are checked by native speakers
- [ ] At least five people with dyslexia or low vision have tried it (see USER_TESTING.md)
- [ ] A test account for the store reviewer
