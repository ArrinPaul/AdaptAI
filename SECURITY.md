# Security

## Reporting a problem

Please do not describe a security problem in a public issue. Open an issue that says only that you have a security report, and the maintainer will arrange a private way to send it.

## How data is protected

| Risk | Protection |
| :--- | :--- |
| Stolen AI keys | Kept on the server only, never in the extension |
| Stolen database | No email addresses, only keyed one-way codes. Passwords salted and hashed with scrypt. No page text |
| Password guessing | 20 account actions per internet address in 15 minutes, and 50 wrong passwords an hour per account from all addresses together. Email codes stop after five wrong tries, and work only for the device that asked for them |
| Stolen sign-in | Expires after 7 days. A new password signs out every device |
| Websites calling the API | Refused by the server and by the browser: only extensions are allowed |
| Websites pressing AdaptAI's own buttons | The toolbar is closed to the page around it |
| Harmful text in a page or an AI reply | Page text is marked as untrusted. Replies are shown as text, never as code |
| Sending private pages by mistake | Consent first, only on a button press, never from pages with password, card or one-time code fields, also in frames |
| Running out of money | Daily limits per person and in total |
| Bad code reaching users | Tests, a real-browser test and CodeQL must pass before a change is merged |

## Running the server safely

- Use https. Keep `TOKEN_SECRET`, `DATA_KEY` and the AI keys in the host's secret store.
- Use a **paid** Gemini project. On the free tier Google may use the text to improve its products and have people read it.
- Turn on zero data retention in Groq's data controls.
- Encrypt the disk and back up `/data` somewhere only you can reach.

## If data leaks

1. **Stop it.** Take the server offline or change the leaked key. Changing `TOKEN_SECRET` signs everyone out.
2. **Write down** when you noticed, what happened, which data and how many people. Keep the logs.
3. **Report it.** Deadlines are short, and you may owe more than one report. In India, CERT-In expects certain incidents within 6 hours, and from May 2027 the Data Protection Board must be told without delay, with details within 72 hours. Under the GDPR it is 72 hours.
4. **Tell the people affected** in plain words: what happened, what it means for them, and what to do.
5. **Fix the cause**, add a test for it, and publish what changed.
