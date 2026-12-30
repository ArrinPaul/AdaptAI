// Service worker: shortcuts, accounts, and calls to the AdaptAI backend, which holds the AI keys.
importScripts('lib/core.js', 'lib/strings.js');
const DEFAULT_BACKEND = 'http://localhost:8787';

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Setup, and again when the terms have changed: it asks to accept them.
  const { termsAccepted } = await chrome.storage.local.get('termsAccepted');
  if (reason === 'install' || (reason === 'update' && termsAccepted?.version !== self.AdaptCore.TERMS_VERSION)) chrome.tabs.create({ url: 'onboarding/onboarding.html' });
  // Tabs that are already open have no working copy of AdaptAI after an install or update.
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
    if (!tab.discarded) addToTab(tab.id).catch(() => {}); // some sites, like the Web Store, are off limits
  }
});

// ---- Talking to a tab ----
async function addToTab(tabId) {
  await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ['styles.css'] });
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['lib/core.js', 'lib/strings.js', 'lib/marks.js', 'content.js'] });
}
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await addToTab(tabId);
    return chrome.tabs.sendMessage(tabId, message);
  }
}

// A shortcut must never seem to do nothing, so the toolbar icon says why. The badge clears when the shortcut works, and on the next page.
async function explain(tabId, text, title) {
  const t = self.AdaptStrings.translator((await chrome.storage.local.get('language')).language);
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#ffe16b' });
  chrome.action.setBadgeText({ tabId, text: text && t(text) });
  chrome.action.setTitle({ tabId, title: t(title) });
}
async function runCommand(command, tab) {
  const action = { trigger_adaptation: 'toggle_adapt', activate_ai_assistant: 'toggle_assistant' }[command];
  if (!action || !tab?.id) return;
  const { extensionEnabled } = await chrome.storage.local.get('extensionEnabled');
  if (extensionEnabled === false) { await explain(tab.id, 'Off', 'AdaptAI is off. Click to turn it on'); return; }
  try { await sendToTab(tab.id, { action }); await explain(tab.id, '', 'AdaptAI'); }
  catch { await explain(tab.id, '!', 'The browser does not let extensions change this page'); }
}
chrome.commands.onCommand.addListener(runCommand);
chrome.storage.onChanged.addListener(async (changes) => {
  if (changes.extensionEnabled?.newValue) for (const { id } of await chrome.tabs.query({})) explain(id, '', 'AdaptAI').catch(() => {});
});

// ---- Backend ----
// A free host puts the server to sleep when nobody uses it, and waking takes about a minute. Chrome ends a request
// that waits longer than 30 seconds, so AdaptAI first asks, in short tries, whether the server is awake.
let lastAnswer = 0;
async function wake(server) {
  if (Date.now() - lastAnswer < 10 * 60 * 1000) return;
  for (const end = Date.now() + 90 * 1000; ;) {
    try {
      if ((await fetch(`${server}/health`, { signal: AbortSignal.timeout(20000) })).ok) return;
    } catch (e) {
      if (e.name !== 'TimeoutError') throw e; // nothing there at all
    }
    if (Date.now() > end) throw new Error('No answer');
    await new Promise((r) => { setTimeout(r, 2000); });
  }
}
async function callBackend(path, body, token) {
  const { backendUrl } = await chrome.storage.local.get('backendUrl');
  const server = backendUrl || DEFAULT_BACKEND;
  let res;
  try {
    await wake(server);
    res = await fetch(server + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35000), // the server may try two providers for 15 s each
    });
    lastAnswer = Date.now();
  } catch {
    throw new Error('Cannot reach the AdaptAI server');
  }
  const data = await res.json().catch(() => ({}));
  // A late answer about an old sign-in must not end a newer one.
  if (res.status === 401 && token && (await chrome.storage.local.get('authToken')).authToken === token) await signOut();
  if (!res.ok) throw new Error(data.error || 'The server returned an error');
  return data;
}

// Opens Google's own window. AdaptAI asks only for a number that stands for the person, not for a name or email.
async function signIn({ adult, terms }) {
  const { clientId } = await callBackend('/auth/client', {});
  const nonce = crypto.randomUUID(); // ties Google's answer to this one sign-in
  const query = new URLSearchParams({ client_id: clientId, response_type: 'id_token', scope: 'openid', redirect_uri: chrome.identity.getRedirectURL(), nonce, prompt: 'select_account' });
  let idToken;
  try {
    const back = await chrome.identity.launchWebAuthFlow({ url: `https://accounts.google.com/o/oauth2/v2/auth?${query}`, interactive: true });
    idToken = new URLSearchParams(new URL(back).hash.slice(1)).get('id_token');
  } catch { /* closed or refused */ }
  if (!idToken) throw new Error('Google sign-in did not finish. Try again');
  const { token } = await callBackend('/auth/google', { idToken, nonce, adult, terms });
  await chrome.storage.local.set({ authToken: token });
}
// step: google, export or delete.
async function account({ step, ...details }) {
  if (step === 'google') {
    // The menu closes when Google's window opens, so a problem is kept until the menu is opened again.
    await chrome.storage.session.remove('authError');
    try { await signIn(details); } catch (e) { await chrome.storage.session.set({ authError: e.message }); throw e; }
    return {};
  }
  const { authToken } = await chrome.storage.local.get('authToken');
  const { data } = await callBackend(`/auth/${step}`, {}, authToken);
  if (step === 'delete') await signOut();
  return { data };
}
const signOut = () => chrome.storage.local.remove('authToken');

async function callAi(path, body) {
  const { authToken } = await chrome.storage.local.get('authToken');
  if (!authToken) throw new Error('Sign in from the AdaptAI menu to use AI features');
  // Checked here, in the one place every AI request passes through.
  const { aiConsent } = await chrome.storage.local.get('aiConsent');
  if (aiConsent?.version !== self.AdaptCore.AI_CONSENT_VERSION) throw new Error('AI_CONSENT');
  return callBackend(path, body, authToken);
}

const handlers = {
  rewrite: ({ paragraphs, language }) => callAi('/ai/rewrite', { paragraphs, language }),
  ask: ({ question, selectedText, pageText, language }) => callAi('/ai/ask', { question, selectedText, pageText, language }),
  explain: ({ word, sentence, language }) => callAi('/ai/explain', { word, sentence, language }),
  account,
  sign_out: signOut,
  // Is there a password or card form in a frame of this page? Each frame looks for itself.
  check_frames: async (_message, tabId) => {
    // Does not wait for frames that are still loading: some never finish. Without an answer the text is not sent.
    const results = await Promise.race([new Promise((_, no) => { setTimeout(no, 3000, new Error('No reply')); }), chrome.scripting.executeScript({ injectImmediately: true, target: { tabId, allFrames: true }, func: () => Boolean(self.adaptaiIsPrivate?.()) })]);
    return { private: results.some((r) => r.result) };
  },
  open_pdf: ({ url }) => { chrome.tabs.create({ url: `pdf/reader.html?src=${encodeURIComponent(url)}` }); return Promise.resolve(); },
  to_tab: ({ tabId, message }) => sendToTab(tabId, message),
};

// Every reply is { ok: true, ...result } or { ok: false, error }.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // A page and the frames in it share one look. Only the page itself sets it.
  if (request?.action === 'look' && sender.tab && sender.frameId === 0) { chrome.tabs.sendMessage(sender.tab.id, { action: 'look', look: request.look }).catch(() => {}); return false; }
  if (request?.action === 'get_look' && sender.tab) { chrome.tabs.sendMessage(sender.tab.id, { action: 'get_look' }, { frameId: 0 }).then((look) => sendResponse({ look }), () => sendResponse({})); return true; }
  const handler = Object.hasOwn(handlers, request?.action) && handlers[request.action];
  if (!handler) return false;
  handler(request, sender.tab?.id).then(
    (result) => sendResponse({ ok: true, ...result }),
    (e) => sendResponse({ ok: false, error: e.message }),
  );
  return true;
});
