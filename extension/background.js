// background.js - service worker: wiring, auth state, and AI calls through the AdaptAI backend.
// No API keys live here. The backend (server/index.js) holds them and checks the user's token.
import './lib/core.js';

const { buildSystemPrompt, buildAssistantPrompt, validatePersonalizationPayload, localRewrite, sanitizeCssUpdates } = self.AdaptCore;

const DEFAULT_BACKEND = 'http://localhost:8787';
const API_TIMEOUT_MS = 20000;
const COOLDOWN_MS = 10000;
const ONBOARDING_URL = 'onboarding/onboarding.html';

const lastCall = new Map(); // "kind:tabId" -> timestamp; per-tab cooldown so a page cannot burn quota
function tooSoon(tabId, kind, ms) {
  const key = `${kind}:${tabId}`;
  const now = Date.now();
  if (now - (lastCall.get(key) ?? 0) < ms) return true;
  lastCall.set(key, now);
  return false;
}
chrome.tabs.onRemoved.addListener((id) => { lastCall.delete(`adapt:${id}`); lastCall.delete(`chat:${id}`); });

const storageGet = (keys) => new Promise((resolve) => chrome.storage.local.get(keys, resolve));

// ---------------------------------------------------------------
// Lifecycle, shortcuts and tab messaging
// ---------------------------------------------------------------
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') chrome.tabs.create({ url: ONBOARDING_URL });
});

// Sends an action to a tab if onboarding is done and the extension is on.
async function sendToTab(tab, action) {
  if (!tab || !tab.id) return;
  const res = await storageGet(['extensionEnabled', 'onboardingCompleted']);
  if (res.onboardingCompleted !== true) { chrome.tabs.create({ url: ONBOARDING_URL }); return; }
  if (res.extensionEnabled === false) return;
  chrome.tabs.sendMessage(tab.id, { action }, () => void chrome.runtime.lastError);
}

chrome.commands.onCommand.addListener((command) => {
  const action = { trigger_adaptation: 'scrape_page', activate_ai_assistant: 'toggle_assistant' }[command];
  if (!action) return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => sendToTab(tabs && tabs[0], action));
});

// Tell every tab when the on/off switch or theme changes.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes.extensionEnabled || changes.extensionTheme)) return;
  chrome.tabs.query({}, (tabs) => tabs.forEach((tab) => {
    if (!tab.id) return;
    const ignore = () => void chrome.runtime.lastError;
    if (changes.extensionEnabled) {
      chrome.tabs.sendMessage(tab.id, { action: 'extension_state_changed', enabled: changes.extensionEnabled.newValue !== false }, ignore);
    }
    if (changes.extensionTheme) {
      chrome.tabs.sendMessage(tab.id, { action: 'extension_theme_changed', theme: changes.extensionTheme.newValue || 'dark' }, ignore);
    }
  }));
});

// ---------------------------------------------------------------
// Backend client and auth
// ---------------------------------------------------------------
async function backendUrl() {
  const { backendUrl } = await storageGet(['backendUrl']);
  return (backendUrl || DEFAULT_BACKEND).replace(/\/+$/, '');
}

async function authRequest(kind, email, password) {
  const res = await fetch(`${await backendUrl()}/auth/${kind}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  await chrome.storage.local.set({ authToken: data.token, authEmail: String(email).toLowerCase() });
}

// mode: 'json' for the page pipeline, 'text' for the assistant. Returns the model's text.
async function callBackendAi(mode, { systemInstruction, userContent }) {
  const { authToken } = await storageGet(['authToken']);
  if (!authToken) throw new Error('Sign in to use AI features.');
  const res = await fetch(`${await backendUrl()}/ai`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
    body: JSON.stringify({ mode, systemInstruction, userContent }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (res.status === 401) await chrome.storage.local.remove(['authToken', 'authEmail']);
  if (!res.ok) throw new Error(`AI request failed (${res.status})`);
  return (await res.json()).text;
}

const parseJsonReply = (text) => JSON.parse(String(text).replace(/^```(?:json)?\s*|\s*```$/g, ''));

// ---------------------------------------------------------------
// Message router
// ---------------------------------------------------------------
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const tabId = sender.tab ? sender.tab.id : null;

  if (request.action === 'process_with_ai') {
    storageGet(['extensionEnabled']).then((res) => {
      if (res.extensionEnabled === false) return;
      if (tabId !== null && tooSoon(tabId, 'adapt', COOLDOWN_MS)) return;
      handleAiProcessRequest(request.pageText, tabId);
    });
    return false;
  }

  if (request.action === 'assistant_query') {
    if (tabId !== null && tooSoon(tabId, 'chat', 2000)) { sendResponse({ status: 'rate_limited' }); return false; }
    answerAssistantQuery(request).then((text) => sendResponse({ status: 'success', text }))
      .catch((err) => { console.warn('[AdaptAI] Assistant failed:', err.message); sendResponse({ status: 'error', message: err.message }); });
    return true;
  }

  if (request.action === 'generate_personalization_recommendations') {
    generateAndStorePersonalization(request.profile)
      .then((recommendations) => sendResponse({ status: 'success', recommendations }))
      .catch(() => sendResponse({ status: 'fallback', recommendations: getFallbackRecommendations() }));
    return true;
  }

  if (request.action === 'auth_signup' || request.action === 'auth_login') {
    authRequest(request.action === 'auth_signup' ? 'signup' : 'login', request.email, request.password)
      .then(() => sendResponse({ status: 'success' }))
      .catch((err) => sendResponse({ status: 'error', message: err.message }));
    return true;
  }

  if (request.action === 'auth_logout') {
    chrome.storage.local.remove(['authToken', 'authEmail']).then(() => sendResponse({ status: 'success' }));
    return true;
  }
  return false;
});

// ---------------------------------------------------------------
// Profile and recommendations
// ---------------------------------------------------------------
function getFallbackRecommendations() {
  return [
    { type: 'visual', instruction: 'Enforce Dark Zinc High-Contrast background (#09090b) and white text hierarchy.' },
    { type: 'reading', instruction: 'Apply 1.5x typography font scaling and expanded paragraph line spacing.' },
    { type: 'content', instruction: 'Prioritize primary headings and synthesize concise paragraph summaries.' },
    { type: 'interaction', instruction: 'Highlight action targets and links with high-contrast yellow accents.' },
  ];
}

function getDefaultFallbackProfile() {
  return {
    personaName: 'Standard Assist Persona',
    visual: { highContrast: true, fontScale: 1.5 },
    cognitive: { dyslexicFont: true, simplifyText: true },
    audio: { enabled: true },
  };
}

async function getUserProfileFromStorage() {
  const { userProfile } = await storageGet(['userProfile']);
  return userProfile || getDefaultFallbackProfile();
}

async function generateAndStorePersonalization(userProfile) {
  const name = String(userProfile.personaName || 'Custom Assist Persona').slice(0, 80);
  const scores = userProfile.diagnosticScores || {};
  const systemInstruction = `You are AdaptAI's accessibility personalization engine.
Persona: ${name}
Scores: Visual ${scores.visualScore || '85/100'}, Cognitive ${scores.cognitiveScore || '90/100'}, Motor ${scores.motorScore || '95/100'}
Return a JSON object: {"recommendations":[{"type":"visual","instruction":"..."},{"type":"reading","instruction":"..."},{"type":"content","instruction":"..."},{"type":"interaction","instruction":"..."}]}`;

  let recommendations = getFallbackRecommendations();
  try {
    const parsed = parseJsonReply(await callBackendAi('json', { systemInstruction, userContent: 'Generate the 4 recommendations.' }));
    if (validatePersonalizationPayload(parsed)) recommendations = parsed.recommendations;
  } catch (e) {
    console.warn('[AdaptAI] Personalization AI unavailable, using fallback:', e.message);
  }
  await chrome.storage.local.set({ userProfile: { ...userProfile, personalizationRecommendations: recommendations, lastUpdated: new Date().toISOString() } });
  return recommendations;
}

// ---------------------------------------------------------------
// Page adaptation pipeline
// ---------------------------------------------------------------
const FALLBACK_RESULT = {
  cssUpdates: { '--adapt-font-scale': '1.4', '--adapt-bg-color': '#09090b', '--adapt-text-color': '#f4f4f5', '--adapt-line-height': '1.6' },
  simplifiedText: [], dyslexicFont: false, motorAssist: false, voiceIntent: null,
};

const RESULT_FORMAT = `\n\nReturn a JSON object with EXACTLY this shape:
{"cssUpdates":{"--adapt-font-scale":"1.4","--adapt-bg-color":"#09090b","--adapt-text-color":"#f4f4f5"},"simplifiedText":["one string per input paragraph"]}`;

async function handleAiProcessRequest(pageText, tabId) {
  const profile = await getUserProfileFromStorage();
  const { systemInstruction, userContent } = buildSystemPrompt(profile, pageText);

  let result = structuredClone(FALLBACK_RESULT);
  try {
    const parsed = parseJsonReply(await callBackendAi('json', { systemInstruction: systemInstruction + RESULT_FORMAT, userContent }));
    if (parsed && typeof parsed === 'object') {
      result.cssUpdates = parsed.cssUpdates;
      if (Array.isArray(parsed.simplifiedText)) result.simplifiedText = parsed.simplifiedText.filter((t) => typeof t === 'string');
    }
  } catch (e) {
    console.warn('[AdaptAI] AI unavailable, using local fallback:', e.message);
  }

  // The user's saved profile always wins over what the model suggested.
  const visual = profile.visual || {}, cognitive = profile.cognitive || {}, motor = profile.motor || {};
  const css = { ...FALLBACK_RESULT.cssUpdates, ...sanitizeCssUpdates(result.cssUpdates) };
  if (visual.highContrast) { css['--adapt-bg-color'] = '#09090b'; css['--adapt-text-color'] = '#f4f4f5'; }
  if (visual.fontScale > 1.0) css['--adapt-font-scale'] = String(visual.fontScale);
  if (visual.lineHeight) css['--adapt-line-height'] = String(visual.lineHeight);
  result.cssUpdates = sanitizeCssUpdates(css);
  result.dyslexicFont = Boolean(cognitive.dyslexicFont);
  result.motorAssist = Boolean(motor.targetExpansion);

  if (!cognitive.simplifyText) {
    result.simplifiedText = [];
  } else if (result.simplifiedText.length === 0) {
    // Offline: restructure the real scraped paragraphs locally.
    try {
      const parsed = JSON.parse(pageText);
      if (Array.isArray(parsed.paragraphs)) result.simplifiedText = parsed.paragraphs.map(localRewrite);
    } catch { /* pageText was not scraper JSON: leave text unchanged */ }
  }

  if (tabId) chrome.tabs.sendMessage(tabId, { action: 'apply_transformations', data: result }, () => void chrome.runtime.lastError);
  return result;
}

async function answerAssistantQuery({ question, selectedText, pageText }) {
  if (typeof question !== 'string' || !question.trim()) throw new Error('Empty question');
  return (await callBackendAi('text', buildAssistantPrompt(question, selectedText, pageText))).trim();
}
