// Service worker: shortcuts, accounts, and calls to the AdaptAI backend, which holds the AI keys.
const DEFAULT_BACKEND = 'http://localhost:8787';

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: 'onboarding/onboarding.html' });
});

// ---- Talking to a tab ----
// Tabs that were open before the extension loaded have no content script yet, so add it on first use.
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['styles.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/core.js', 'content.js'] });
    return chrome.tabs.sendMessage(tabId, message);
  }
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  const action = { trigger_adaptation: 'toggle_adapt', activate_ai_assistant: 'toggle_assistant' }[command];
  const { extensionEnabled } = await chrome.storage.local.get('extensionEnabled');
  if (!action || !tab?.id || extensionEnabled === false) return;
  sendToTab(tab.id, { action }).catch((e) => console.warn('[AdaptAI] This page cannot be changed:', e.message));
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
  if (res.status === 401 && token) await chrome.storage.local.remove(['authToken', 'authEmail']);
  if (!res.ok) throw new Error(data.error || `The server returned an error (${res.status})`);
  return data;
}

async function signIn(path, { email, password }) {
  const { token } = await callBackend(path, { email, password });
  await chrome.storage.local.set({ authToken: token, authEmail: email.toLowerCase() });
}

async function callAi(path, body) {
  const { authToken } = await chrome.storage.local.get('authToken');
  if (!authToken) throw new Error('Sign in from the AdaptAI menu to use AI features');
  return callBackend(path, body, authToken);
}

const handlers = {
  rewrite: ({ paragraphs }) => callAi('/ai/rewrite', { paragraphs }),
  ask: ({ question, selectedText, pageText }) => callAi('/ai/ask', { question, selectedText, pageText }),
  auth_login: (m) => signIn('/auth/login', m),
  auth_signup: (m) => signIn('/auth/signup', m),
  auth_logout: () => chrome.storage.local.remove(['authToken', 'authEmail']),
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
