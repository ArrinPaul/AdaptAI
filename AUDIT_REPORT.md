# AdaptAI Audit Report (phase 1: read-only)

Branch: `audit/initial-report`. Date: 2026-12-22. No code was changed except this file.

> **Status, 2026-12-22.** This is the original report, kept as a record. Everything in it is fixed except rotating the keys (1), which only the owner can do.
> Two findings were wrong. Finding 12 said `scripting` was unused, but the popup used it, so the permission is back. Finding 4 said any page could trigger the AI, but only the reader can.
> The report also missed bugs that browser tests found later: settings could not be changed, the click test did nothing, setup ended on a missing page, choosing larger text forced dark mode, and the offline rewrite broke grammar.

**What this repo does:** AdaptAI is a Chrome extension (Manifest V3) that restyles and rewrites web pages for accessibility. It uses Gemini, with Groq as a backup, plus a landing page (`index.html`) and a demo page. There is **no backend, no login, no database, no tests runner, no CI, no package.json**. Load assumed: one user per browser, but the extension runs on every site they visit.

## Must fix

1. **Real API keys sit in plain files; the keys also ship inside the extension** (`extension/env.js`, `.env`, `background.js:4-10`)
   - **What this is:** The extension reads Gemini and Groq keys from `env.js` and calls the AI APIs straight from the browser.
   - **Problem:** `env.js` and `.env` hold live-looking keys. They are git-ignored and not in git history (checked), which is good. But any packed or published extension contains them, and anyone can unzip it. Gemini also gets the key in the URL (`?key=`), which shows up in logs.
   - **Fix:** Treat both keys as burned: rotate them. Move AI calls behind a small backend that holds the keys and checks the user. This is the real "backend and auth" work you described. Until then, ship with no keys.
   - **If we skip it:** Anyone can steal the keys and run up your bill.

2. **HTML injection from AI output** (`profile/profile.html:252-257`)
   - **What this is:** The profile page shows the AI's recommendations in a list.
   - **Problem:** `rec.type` and `rec.instruction` go straight into `innerHTML`. They come from the model (which reads untrusted page text) and from storage. A reply such as `<img src=x onerror=...>` runs inside the extension page, which has extension powers.
   - **Fix:** Build each `<li>` with `createElement` and `textContent`.
   - **If we skip it:** A hostile web page can steer the AI into running script in your extension.

3. **The AI can set any CSS variable to any value on any site** (`content.js:374-376`, `background.js:506-522`)
   - **What this is:** The AI returns `cssUpdates`, and the page script applies every key it gets.
   - **Problem:** No allow-list. Names and values are not checked. A prompt-injected page can make the model return odd keys or values (e.g. `url(...)` that pings an outside server, or huge sizes that break the layout).
   - **Fix:** Allow only the 4 known names (`--adapt-font-scale`, `-bg-color`, `-text-color`, `-line-height`). Check values with a simple pattern (a number in range, a `#hex` colour).
   - **If we skip it:** Page content can steer how the extension changes the page.

4. **Any web page can trigger the AI and drain your quota** (`manifest.json:21-27`, `content.js:665`, `background.js:105-119`)
   - **What this is:** The assistant sends page text and your question to the background worker.
   - **Problem:** The whole page text (up to 15 paragraphs) plus the user's selected text is sent to Google/Groq on every run with no limit and no warning. The worker also has no rate limit, so repeated clicks or a loop spend the keys fast. Page text is also pasted directly into the prompt, so a page can inject instructions ("prompt injection").
   - **Fix:** Add a cooldown (e.g. one call per 10 s per tab), cap the text size, tell the user on first use what is sent, and wrap page text as quoted data in the prompt.
   - **If we skip it:** Quota burn, and private page text (email, bank pages) leaves the browser without clear consent. The extension runs on `<all_urls>`, so this includes logged-in pages.

5. **The shared fallback object is changed on every call** (`background.js:325-336`, `:484`, `:506-545`)
   - **What this is:** `mockGeminiFallback` is the default result when both APIs fail.
   - **Problem:** The code does `transformationData = mockGeminiFallback` and then edits it. It is the same object each time, so one tab's text, `dyslexicFont` and `motorAssist` leak into the next request. Text from one site can show up when adapting another.
   - **Fix:** Copy it first: `transformationData = structuredClone(mockGeminiFallback)`.
   - **If we skip it:** Wrong text and settings appear after any failed API call.

6. **`executeVoiceIntent` does not exist** (`content.js:505-507`)
   - **What this is:** If the AI returns a `voiceIntent` (like "scroll_down"), the page script calls this function.
   - **Problem:** It is not defined anywhere in the repo (grepped). The call throws `ReferenceError`, which stops `isPageAdaptedState = true` from running (line 509). The page is half-adapted and the toggle gets stuck. The prompt invites the model to return an intent, so this is easy to hit.
   - **Fix:** Either write the small function or delete lines 504-507 and the voice-intent part of the prompt and schema.
   - **If we skip it:** Random crash on adapt, and the restore toggle stops working.

7. **The assistant panel is not an assistant** (`content.js:639-681`)
   - **What this is:** A chat box with "Summarize", "Explain", "Key takeaways" buttons.
   - **Problem:** It sends the question through the page-adapt pipeline (`process_with_ai`). That pipeline expects JSON, but gets a plain string, so the local rewrite fails. The reply shown is `simplifiedText[0]` or a fixed sentence ("I have analyzed the page..."). The user's question is never answered. Worse, the reply also runs `apply_transformations`, which restyles the page (or restores it, if it was already adapted) every time someone chats. The reply listener is removed only if a reply comes; if the extension is off, it leaks.
   - **Fix:** Give chat its own message type and prompt that returns plain text. Or hide the panel until it works.
   - **If we skip it:** This feature looks like it works and does not. This is the clearest example of "teammate code you should not trust".

## Should fix

8. **Toolbar icon click and the popup fight each other** (`manifest.json:50-52`, `background.js:56-58`)
   - **What this is:** The icon should adapt the page.
   - **Problem:** `default_popup` is set, so Chrome opens the popup and never fires `action.onClicked`. That handler is dead. The title "Adapt this page" is also misleading. Adapting only happens through the shortcut or whatever the popup offers.
   - **Fix:** Delete the dead handler, or remove the popup. Pick one.
   - **If we skip it:** Dead code and confusing behaviour.

9. **Gemini call times out too fast, and the model is old** (`background.js:182`, `:370`, `:387`)
   - **What this is:** Gemini is tried first with a 2.5-second limit, then Groq.
   - **Problem:** A rewrite of 15 paragraphs rarely returns in 2.5 s, so Gemini will often abort and Groq will be used. Groq has no timeout at all (`:449`), so a hung call never finishes. `gemini-1.5-flash` is an old model name and may be retired; check against current Gemini docs.
   - **Fix:** Timeout of ~15 s for both, and make the model name a single constant, updated to a current model.
   - **If we skip it:** Slow or silent failures, and the main AI path may simply return 404.

10. **Restore can put text in the wrong paragraph** (`content.js:429-437`, `:451-469`, `:22-28`)
    - **What this is:** Adapt swaps paragraph text; restore puts the originals back by position.
    - **Problem:** Both sides find paragraphs by "text longer than 20 characters", measured at that moment. After a rewrite, a paragraph can drop below 20 characters (or a page can add/remove paragraphs), so positions shift and old text lands in the wrong paragraph. Also the scraper sends only the first 15 paragraphs, but the page swaps all of them, so AI text is applied only to the first 15 and the rest are left unchanged, or are mismatched.
    - **Fix:** Store the element reference with its original text (`[{el, text}]`), and restore from that. Use the same 15 element list for scrape and apply.
    - **If we skip it:** Restore damages the page text. It affects real pages with dynamic content.

11. **Page text is replaced with `innerText`, which destroys links and formatting** (`content.js:466`)
    - **What this is:** Rewritten text replaces each paragraph.
    - **Problem:** `innerText` assignment deletes every child element in that `<p>`: links, bold, citations. Restore then also sets plain text, so links are lost until reload. Wikipedia-style pages break most.
    - **Fix:** Save `innerHTML` for restore, and keep links by only changing text nodes, or skip paragraphs that contain links.
    - **If we skip it:** Users lose links after using Restore.

12. **Manifest asks for too much** (`manifest.json:5-12`, `:14-18`)
    - **What this is:** Permissions and exposed files.
    - **Problem:** `scripting` is never used (grepped: no `chrome.scripting`). Explicit Google/Groq host entries are covered by `<all_urls>`. `onboarding.html`, `profile.html` and `styles.css` are web-accessible to **every site**, so any page can detect the extension (fingerprinting) and iframe your profile pages.
    - **Fix:** Remove `scripting`. Drop the redundant hosts. Keep only the hosts the worker calls (not `<all_urls>`) and remove the two HTML pages from `web_accessible_resources`.
    - **If we skip it:** A bigger review problem for the Chrome Web Store, and a bigger attack surface.

13. **Dyslexic font loads from a public CDN with no integrity check** (`content.js:354-356`)
    - **What this is:** The font is fetched from jsDelivr on every site.
    - **Problem:** Strict-CSP sites (banks, GitHub) can block it, so the feature silently does nothing. It also tells a third party which sites you open. Bundling the font file and exposing it via `web_accessible_resources` fixes both.
    - **Fix:** Ship the `.woff` in the extension.
    - **If we skip it:** The dyslexia feature fails on strict sites, and the CDN sees browsing metadata.

14. **Landing page links go to `http://localhost:8080`** (`index.html:351-371`)
    - **What this is:** The marketing page's buttons.
    - **Problem:** Every call-to-action points to localhost. They are broken for any real visitor. Also the extension profile and onboarding pages open as normal web pages there, not as the extension, so `chrome.storage` is missing and the code falls back to `localStorage`, giving a different data store from the real extension.
    - **Fix:** Use relative links or a real URL; link "Install" to the store.
    - **If we skip it:** The landing page can't be launched.

15. **No tests that can run, no CI** (whole repo)
    - **What this is:** There is no `package.json`, no test runner, no `.github/`. The "test suites" are console functions (`window.__runTrackATests`, `self.runTrackBTests`) that nobody calls automatically.
    - **Problem:** They also change the real page and storage when run (content suite swaps the first paragraph; background suite runs the full pipeline against live APIs). Several asserts are weak (e.g. `scraped.length <= 2005` while the scraper has no 2000 cap, so it is a leftover from older code and may fail).
    - **Fix:** Add `package.json` with a plain Node test runner (`node --test`) and jsdom/Playwright later; split pure functions (prompt builder, fallback rewrite, validators) so they can be tested without Chrome. Add CI after items 1-7 are fixed.
    - **If we skip it:** Nothing stops a bad merge. That is exactly your concern about teammate work.

## Nice to have

16. **Dead and duplicated code** (`content.js:6-15`, `:333-335`, `background.js:7-10`, `:211`, `:27-86`)
    - `handleVoiceCommand` is never called. `mockGeminiResponse` duplicates `mockGeminiFallback`. The `self.ENV || {...}` default is useless because `env.js` always runs first. `triggerPageAdaptation` and `triggerAssistantActivation` are copies that differ by one message name. `typeof chrome !== 'undefined'` checks are pointless in an extension script. Folding these saves about 60 lines.

17. **Small bugs and noise**
    - `background.js:132`: `return true` for every message with no `sendResponse` leaves ports open and logs "message channel closed" errors.
    - `content.js:268`: `ttsBtn.innerText = ...` wipes the button's icon.
    - `content.js:616`: shows `...` even for short selections.
    - `content.js:381`: light mode is guessed by comparing a few exact colour strings, so `rgb(255,255,255)` or `#FFFFFF` counts as dark. The AI can return any colour format.
    - `content.js:735-741`: the toolbar is injected up to twice (`DOMContentLoaded` and `load`).
    - `handleReadAloud` reads the raw JSON from `scrapePageDOM()` aloud (it says "domain", "structuredDOM"...) when nothing is selected.
    - `alert()` at `content.js:196` blocks the page.
    - Many `console.log` calls print the full user profile and page payload (`background.js:257`, `:549`), which is private data in a shared console.

## Verdict
Do not publish yet. Fix 1 (rotate keys, move AI behind a backend) first, then 2-7 (they are quick), then add tests (15) so the rest can be fixed safely.

Lean: about -60 lines, 0 dependencies possible.

## Not checked
- **Not run:** nothing was executed. There is no test runner; I could not load the extension in Chrome or call the AI APIs.
- **Not read line by line:** `popup.js`, `profile.js`, `onboarding.js`, and all the `.html`/`.css` files (only searched for risky patterns), `demo/index.html`, `README.md`, `METHODOLOGY.md`. Their findings are partial.
- **Not covered yet:** UI/visual review, accessibility of the extension's own UI (contrast, keyboard, focus), the landing page's design, and authentication (none exists).
