<div align="center">

# AdaptAI

### A Chrome extension that adapts web pages to how you read

_Contrast, text size, dyslexia-friendly fonts, plain-language rewriting and read-aloud, set once for every site._

[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-Manifest_V3-4285F4?logo=googlechrome&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES2020-F7DF1E?logo=javascript&logoColor=black)
![Gemini](https://img.shields.io/badge/Gemini-API-8E75B2?logo=googlegemini&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-Llama_3.3-F55036)
![Web Speech](https://img.shields.io/badge/Web_Speech-API-4285F4)

[Quickstart](#quickstart) · [Features](#features) · [How it works](#how-it-works) · [Methodology](./METHODOLOGY.md) · [Project status](#project-status) · [Report an issue](https://github.com/ArrinPaul/AdaptAI/issues)

</div>

---

## About

Most of the web assumes one kind of reader. AdaptAI lets you choose how you read best, then applies that to the pages you visit: larger text, high contrast, OpenDyslexic letters, more line spacing and larger buttons.

AI is optional. If you turn on plain language, difficult paragraphs are rewritten by Google Gemini, with Groq as a backup. You can also ask questions about a page. Everything else runs on your computer without an account.

**Who it is for:** people with low vision, dyslexia or motor difficulty, and anyone who finds dense pages hard to read.

> This started as a hackathon prototype. Read [Project status](#project-status) before relying on it.

## Table of Contents

1. [About](#about)
2. [Features](#features)
3. [Quickstart](#quickstart)
4. [How it works](#how-it-works)
5. [Tech stack](#tech-stack)
6. [Project structure](#project-structure)
7. [Privacy and security](#privacy-and-security)
8. [Testing](#testing)
9. [Project status](#project-status)
10. [Troubleshooting](#troubleshooting)
11. [Contributing](#contributing)
12. [License](#license)

## Features

| Area | What it does |
| :--- | :--- |
| **Automatic** | Your settings apply to every site as it opens. Turn it off everywhere, or for one site from the toolbar menu. Never sends page text |
| **Setup** | Five short steps with a preview. A click test suggests larger buttons if small targets are slow or hard for you to hit |
| **Settings page** | Change every setting at any time, with a live preview |
| **Seeing** | Text up to 2×, line spacing, and seven colour themes from cream to high contrast |
| **Reading** | OpenDyslexic letters, plain-language rewriting, and a meaning for any word you select |
| **Clicking** | Buttons at least 44 px tall, and more space around menu links |
| **Listening** | Reads your selection or the page aloud and highlights each word |
| **Focus** | Hides menus and adverts, and dims everything except one paragraph |
| **PDFs** | Shows the text of a PDF as a normal page, so all of this works on it |
| **Per site** | Any site can have its own settings, or be left as it is |
| **Languages** | The app in English, Hindi and Tamil. AI can write in 16 languages |
| **Assistant** | Answers questions about the page or the text you selected |
| **Restore** | Puts the page back exactly as it was, at once |
| **Shortcuts** | `Alt+A` adapts or restores. `Ctrl+Shift+U` opens the assistant (`Option+A` and `Command+Shift+U` on Mac). Change them at `chrome://extensions/shortcuts` |

## Quickstart

To use everything except the AI features, you only need Chrome 120 or later (or another Chromium browser):

1. Download this repository and open `chrome://extensions`.
2. Turn on **Developer mode**, click **Load unpacked** and choose the `extension/` folder.
3. Follow the setup page that opens, then open any article.

For plain language and the assistant, also run the backend. It needs [Node](https://nodejs.org) 22.13 or later and a key from [Gemini](https://aistudio.google.com/), [Groq](https://console.groq.com/) or both:

```bash
npm run setup            # makes .env. Put your AI key in it, then run this again to test it
npm start                # http://localhost:8787
```

Then sign in with Google from the AdaptAI toolbar menu. That needs a `GOOGLE_CLIENT_ID` in `.env`, see step 2 below. To use a backend on another machine, put its https address under **Server address** on the settings page.

### Hosting the backend

The server runs on [Render](https://render.com) and keeps its data in [Turso](https://turso.tech). Both have a free plan.

1. **Turso:** create a database and a token for it. Its address is `TURSO_DATABASE_URL` and the token is `TURSO_AUTH_TOKEN`.
2. **Google:** in the [Google Cloud console](https://console.cloud.google.com/auth/clients), create an OAuth client of the type **Web application**. Add `https://hokfclbpdfjjbiaebpadmgencffolclg.chromiumapp.org/` as an authorised redirect URI, and later the same address with the ID that the Chrome Web Store gives. The client ID is `GOOGLE_CLIENT_ID`. Publish the consent screen, or only test users can sign in.
3. **Test them:** run `npm run setup -- --hosting`. It writes `.env.production`. Fill in the keys and run it again.
4. **Render:** choose **New**, **Blueprint** and this repository. `render.yaml` does the rest, and Render asks for the four values.
5. Set `DEFAULT_BACKEND` in `extension/background.js` to the address that Render shows.

On another host, use the `Dockerfile` with https, the same settings, and `CLIENT_IP_HEADER` set to the header in which that host puts the visitor's address. Get that one right: without it all visitors share one sign-in limit.

- **Free plan:** Render's free server sleeps after 15 minutes without use, and the next AI request waits about a minute.
- **Cost:** `DAILY_PER_USER` and `DAILY_TOTAL` cap AI requests per day. Also set a spending limit with your AI provider.
- **Keys:** changing `DATA_KEY` gives everyone a new, empty account. Use a paid Gemini project: on the free tier Google may use people's text to improve its products.
- **One process:** short-term limits are in memory. Move them before running more than one copy.

## How it works

```mermaid
sequenceDiagram
    actor U as Reader
    participant C as Content script
    participant W as Service worker
    participant S as Backend
    participant A as Gemini or Groq
    C->>C: Apply saved settings as the page opens
    U->>C: Adapt, or Plain language
    opt Plain language is on
        C->>W: Up to 15 paragraphs
        W->>S: Paragraphs and sign-in token
        S->>A: Prompt built on the server
        A-->>S: Rewritten paragraphs
        S-->>C: Checked: same number, plain text
        C->>C: Swap the text and keep matching links
    end
    U->>C: Restore
    C->>C: Put the original elements back
```

More detail is in [METHODOLOGY.md](./METHODOLOGY.md).

## Tech stack

| Layer | Technology |
| :--- | :--- |
| Extension | Manifest V3, plain JavaScript, HTML and CSS, no build step |
| Backend | Node with no dependencies: built-in HTTP server. Data in Turso, or in a SQLite file on your own computer. Sign in with Google |
| AI | Gemini (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`), Groq (`GROQ_MODEL`, default `openai/gpt-oss-120b`) |
| PDFs | [pdf.js](https://mozilla.github.io/pdf.js/) 6.5.438, bundled under the Apache 2.0 licence |
| Fonts | [Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/) and [OpenDyslexic](https://opendyslexic.org/), bundled under the SIL Open Font License |
| Tests | Node test runner, jsdom, Playwright |

## Project structure

```text
extension/
  lib/core.js      Settings rules, prompts and reply checks. Shared with the backend
  content.js       Adapts the page. Toolbar, reading aloud, assistant
  styles.css       What each setting does to a page
  background.js    Shortcuts, sign-in, calls to the backend
  ui/ui.css        Colours, type and controls for all AdaptAI pages
  popup/  onboarding/  profile/
  pdf/             PDF reader
  lib/strings.js   Translations
  vendor/          pdf.js
server/index.js    Accounts, limits and AI calls
index.html         Landing page, with privacy.html
store/             Chrome Web Store text and pictures
test/              Unit and server tests
e2e/               The real extension in a real browser
```

## Privacy and security

See [PRIVACY.md](PRIVACY.md), [TERMS.md](TERMS.md) and [SECURITY.md](SECURITY.md). In short: page text leaves your browser only when you press a button for an AI feature, and only after you agree. The server stores no page text, and never receives names or email addresses. AI features are for people aged 18 or over.

The web pages are made from those documents: run `node scripts/make-legal-pages.js` after changing one.

## Testing

```bash
npm ci
npm run check                               # syntax
npm test                                    # logic, page edge cases, server
npx playwright-core install chromium        # once
npm run test:e2e                            # the extension in Chromium, with a fake AI provider
```

Every pull request runs all of these plus CodeQL. `main` accepts a change only when they pass.

## Project status

- Rewrites have not been tested with readers. An AI can also get facts wrong, so use Restore to check anything important.
- Rewriting works in parts of up to 15 paragraphs, one part for each press. Links whose words did not survive follow after the text in brackets, and Restore brings the original back. A very long paragraph takes several requests.
- On sites that put their text in plain boxes, plain language rewrites only boxes that read like prose, so menus and mail rows stay as they are.
- Hindi and Tamil were translated by AI and need a check by native speakers.
- PDFs lose their pictures, unusual tables and columns can come out in the wrong order, and scans have no text to show.
- Some voices, mostly online ones, do not report words, so only the paragraph is highlighted.

## Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| "Cannot reach the AdaptAI server" | Start the backend with `npm start`, or check **Server address** in settings |
| "No AI key is set on the server" | Add `GEMINI_API_KEY` or `GROQ_API_KEY` to `.env` and restart |
| "The AI service is not responding" | The backend prints the reason. Often the key or model name is wrong |
| Nothing happens on a page | Chrome blocks extensions on its own pages and the Web Store |
| A shortcut does nothing | The toolbar icon shows **Off** or **!** when AdaptAI is off or the page is off limits. If a shortcut says "Not set" in the AdaptAI menu, another program uses those keys. Pick others at `chrome://extensions/shortcuts` |

## Contributing

Issues and pull requests are welcome. Work on a branch, keep changes small, add a test, and never commit `.env` or an API key.

## License

Released under the MIT License. See [LICENSE](LICENSE).
