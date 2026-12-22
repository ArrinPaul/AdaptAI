// Service worker: shortcuts, accounts, and calls to the AdaptAI backend, which holds the AI keys.
importScripts('lib/core.js');
const DEFAULT_BACKEND = 'http://localhost:8787';

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: 'onboarding/onboarding.html' });
  // Tabs that are already open have no working copy of AdaptAI after an install or update.
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
    if (!tab.discarded) addToTab(tab.id).catch(() => {}); // some sites, like the Web Store, are off limits
  }
});

// ---- Talking to a tab ----
async function addToTab(tabId) {
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['styles.css'] });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/core.js', 'lib/strings.js', 'content.js'] });
}
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await addToTab(tabId);
    return chrome.tabs.sendMessage(tabId, message);
  }
}

// A shortcut must never seem to do nothing, so the toolbar icon says why. The badge clears on the next page.
function explain(tabId, text, title) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#ffe16b' });
  chrome.action.setBadgeText({ tabId, text });
  chrome.action.setTitle({ tabId, title });
}
async function runCommand(command, tab) {
  const action = { trigger_adaptation: 'toggle_adapt', activate_ai_assistant: 'toggle_assistant' }[command];
  if (!action || !tab?.id) return;
  const { extensionEnabled } = await chrome.storage.local.get('extensionEnabled');
  if (extensionEnabled === false) { explain(tab.id, 'Off', 'AdaptAI is off. Click to turn it on'); return; }
  try { await sendToTab(tab.id, { action }); }
  catch { explain(tab.id, '!', 'The browser does not let extensions change this page'); }
}
chrome.commands.onCommand.addListener(runCommand);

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
  if (res.status === 401 && token) await signOut();
  if (!res.ok) throw new Error(data.error || `The server returned an error (${res.status})`);
  return data;
}

// step: signup, login, verify, forgot, reset, export or delete.
async function account({ step, email, ...details }) {
  const reply = await callBackend(`/auth/${step}`, { ...details, email, action: undefined });
  if (reply.token) await chrome.storage.local.set({ authToken: reply.token, authEmail: email.toLowerCase(), authVerified: reply.verified });
  if (step === 'verify') await chrome.storage.local.set({ authVerified: true });
  if (step === 'delete') await signOut();
  return { data: reply.data };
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
  open_pdf: ({ url }) => { chrome.tabs.create({ url: `pdf/reader.html?src=${encodeURIComponent(url)}` }); return Promise.resolve(); },
  to_tab: ({ tabId, message }) => sendToTab(tabId, message),
};

// Every reply is { ok: true, ...result } or { ok: false, error }.
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  const handler = Object.hasOwn(handlers, request?.action) && handlers[request.action];
  if (!handler) return false;
  handler(request).then(
    (result) => sendResponse({ ok: true, ...result }),
    (e) => sendResponse({ ok: false, error: e.message }),
  );
  return true;
});
