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

Then create an account from the AdaptAI toolbar menu. To use a backend on another machine, put its https address under **Server address** on the settings page.

### Hosting the backend

`fly.toml` is ready for [Fly.io](https://fly.io), which costs a few dollars a month for this size. Install its [command line tool](https://fly.io/docs/flyctl/install/), then in PowerShell:

```powershell
npm run setup -- --hosting                         # writes .env.production. Fill in the keys, run it again to test them
fly auth login
fly apps create adaptai-reader                     # if the name is taken, choose another and put it in fly.toml
Get-Content .env.production | fly secrets import -a adaptai-reader
fly deploy --ha=false                              # one machine, never more
```

Then set `DEFAULT_BACKEND` in `extension/background.js` to `https://adaptai-reader.fly.dev`. On another host, use the `Dockerfile` with a volume at `/data`, https, the same settings, and `CLIENT_IP_HEADER` set to the header in which that host puts the visitor's address. Get that one right: without it all visitors share one sign-in limit.

- **Cost:** `DAILY_PER_USER` and `DAILY_TOTAL` cap AI requests per day. Also set a spending limit with your AI provider.
- **Keys:** set `DATA_KEY` once and never change it. Use a paid Gemini project: on the free tier Google may use people's text to improve its products.
- **Email:** people confirm their address and reset passwords with a code. Set `GMAIL_USER` and `GMAIL_APP_PASSWORD` (free, up to 400 codes a day, use an account made only for this), or `RESEND_API_KEY` and `MAIL_FROM` (needs a domain that you own). A public server does not start without one of them. Gmail keeps every email it sends, so empty its Sent and Bin folders often. If you use Resend, change the Gmail lines in `PRIVACY.md`.
- **One process:** accounts are in one SQLite file and short-term limits in memory. Move both before running more than one copy.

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
| Backend | Node with no dependencies: built-in HTTP server, SQLite and scrypt |
| AI | Gemini (`GEMINI_MODEL`, default `gemini-2.5-flash`), Groq (`GROQ_MODEL`, default `llama-3.3-70b-versatile`) |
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

See [PRIVACY.md](PRIVACY.md), [TERMS.md](TERMS.md) and [SECURITY.md](SECURITY.md). In short: page text leaves your browser only when you press a button for an AI feature, and only after you agree. The server stores no page text and no readable email addresses. AI features are for people aged 18 or over.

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
