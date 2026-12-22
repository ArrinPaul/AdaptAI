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
| **Seeing** | High contrast, text up to 2×, line spacing |
| **Reading** | OpenDyslexic letters, and plain-language rewriting of up to 15 paragraphs or list items |
| **Clicking** | Buttons at least 44 px tall, and more space around menu links |
| **Listening** | Reads your selection or the page aloud, with pause, resume and speed |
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
cp .env.example .env     # then fill in TOKEN_SECRET and your keys
npm start                # http://localhost:8787
```

Then create an account from the AdaptAI toolbar menu. To use a backend on another machine, put its https address under **Server address** on the settings page.

### Hosting the backend

- It is one process with a SQLite file. Set `USERS_FILE` to a path that survives restarts.
- Put it behind https. Set `HOST=0.0.0.0` if your host needs it, and `TRUST_PROXY=1` if a proxy sits in front, so sign-in limits apply per visitor.
- Anyone who can reach it can create an account and use your AI quota, up to 30 requests a minute each. Set a spending limit with your AI provider.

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
server/index.js    Accounts, limits and AI calls
index.html         Landing page
test/              Unit and server tests
e2e/               The real extension in a real browser
```

## Privacy and security

See [PRIVACY.md](PRIVACY.md). In short: page text leaves your browser only if you turn on plain language and adapt a page, or ask a question. AI keys stay on the backend.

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
- Rewriting covers the first 15 suitable paragraphs. Links stay when their words survive the rewrite, and the rest return on Restore.
- There is no password reset or email verification yet. Both need an email service.
- Rate limits are kept in memory, so run one backend process.
- The extension has no icons yet, which the Chrome Web Store requires.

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
