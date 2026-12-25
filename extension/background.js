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
async function callBackend(path, body, token) {
  const { backendUrl } = await chrome.storage.local.get('backendUrl');
  let res;
  try {
    res = await fetch((backendUrl || DEFAULT_BACKEND) + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35000), // the server may try two providers for 15 s each
    });
  } catch {
    throw new Error('Cannot reach the AdaptAI server');
  }
  const data = await res.json().catch(() => ({}));
  // A late answer about an old sign-in must not end a newer one.
  if (res.status === 401 && token && !/export|delete/.test(path) && // there it means a wrong password
     (await chrome.storage.local.get('authToken')).authToken === token) await signOut();
  if (!res.ok) throw new Error(data.error || 'The server returned an error');
  return data;
}

// step: signup, login, verify, forgot, reset, export or delete.
async function account({ step, email, ...details }) {
  // Confirming an address, or asking for another code, is tied to the sign-in on this computer.
  const { authToken } = ['verify', 'forgot', 'export', 'delete'].includes(step) ? await chrome.storage.local.get('authToken') : {};
  const reply = await callBackend(`/auth/${step}`, { ...details, email, action: undefined }, authToken);
  if (reply.token) await chrome.storage.local.set({ authToken: reply.token, authEmail: email.toLowerCase(), authVerified: reply.verified });
  if (step === 'verify') await chrome.storage.local.set({ authVerified: true });
  if (step === 'delete') await signOut();
  return { data: reply.data, mailOff: reply.mailOff, mailError: reply.mailError, ticket: reply.ticket };
}
const signOut = () => chrome.storage.local.remove(['authToken', 'authEmail', 'authVerified']);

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
