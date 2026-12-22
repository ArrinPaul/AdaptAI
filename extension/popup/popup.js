document.addEventListener('DOMContentLoaded', () => {
  const masterToggle = document.getElementById('master-toggle');
  const triggerBtn = document.getElementById('trigger-adapt');
  const statusBadge = document.getElementById('status-badge');
  const statusText = document.getElementById('status-text');
  const toggleDesc = document.getElementById('toggle-desc');
  const personaNameEl = document.getElementById('persona-name');

  // Load initial extension state & profile
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(['extensionEnabled', 'onboardingCompleted', 'userProfile'], (res) => {
      const isEnabled = res.extensionEnabled !== false;
      const isCompleted = res.onboardingCompleted === true;
      const profile = res.userProfile;

      // Update UI toggle state
      if (masterToggle) masterToggle.checked = isEnabled;
      updateUIState(isEnabled);

      // Display active persona
      if (profile && profile.personaName) {
        if (personaNameEl) personaNameEl.innerText = profile.personaName;
      } else {
        if (personaNameEl) personaNameEl.innerText = "Default Assist Persona";
      }

      // If onboarding is incomplete, show CTA notice
      if (!isCompleted) {
        if (toggleDesc) toggleDesc.innerText = "Onboarding incomplete. Click to setup.";
      }
    });
  }

  // Handle Master ON/OFF Switch
  if (masterToggle) {
    masterToggle.addEventListener('change', (e) => {
      const isEnabled = e.target.checked;
      updateUIState(isEnabled);

      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ extensionEnabled: isEnabled }, () => {
          console.log("[AdaptAI Popup] Extension enabled status updated:", isEnabled);
        });
      }
    });
  }

  function updateUIState(isEnabled) {
    if (isEnabled) {
      if (statusBadge) statusBadge.className = 'status-badge';
      if (statusText) statusText.innerText = 'ON';
      if (toggleDesc) toggleDesc.innerText = 'DOM transformations active';
      if (triggerBtn) triggerBtn.disabled = false;
    } else {
      if (statusBadge) statusBadge.className = 'status-badge disabled';
      if (statusText) statusText.innerText = 'OFF';
      if (toggleDesc) toggleDesc.innerText = 'Extension paused';
      if (triggerBtn) triggerBtn.disabled = true;
    }
  }

  // Handle Adapt Page Trigger
  if (triggerBtn) {
    triggerBtn.addEventListener('click', () => {
      if (typeof chrome !== 'undefined' && chrome.tabs) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (tabs && tabs[0] && tabs[0].id) {
            const tabId = tabs[0].id;
            const tabUrl = tabs[0].url || '';

            // Guard against restricted chrome:// and edge:// URLs
            if (tabUrl.startsWith('chrome://') || tabUrl.startsWith('edge://') || tabUrl.startsWith('chrome-extension://')) {
              alert("AdaptAI cannot modify browser internal pages. Try opening an external site (e.g. Wikipedia).");
              return;
            }

            chrome.tabs.sendMessage(tabId, { action: "scrape_page" }, (res) => {
              if (chrome.runtime.lastError) {
                console.warn("[AdaptAI Popup] Content script missing on target tab. Dynamically injecting content script...");
                chrome.scripting.executeScript({
                  target: { tabId: tabId },
                  files: ['content.js']
                }, () => {
                  if (chrome.runtime.lastError) {
                    console.error("[AdaptAI Popup] Script injection error:", chrome.runtime.lastError.message);
                  } else {
                    setTimeout(() => {
                      chrome.tabs.sendMessage(tabId, { action: "scrape_page" }, () => {
                        if (chrome.runtime.lastError) {
                          console.warn("[AdaptAI Popup] Retry error:", chrome.runtime.lastError.message);
                        }
                      });
                    }, 100);
                  }
                });
              }
            });
            window.close();
          }
        });
      }
    });
  }


  // Bind Navigation Routing for all Popup Links to http://localhost:8080
  const linkMappings = [
    { id: 'link-landing', url: 'http://localhost:8080/index.html' },
    { id: 'link-onboarding', url: chrome.runtime.getURL('onboarding/onboarding.html') },
    { id: 'link-profile', url: chrome.runtime.getURL('profile/profile.html') },
    { id: 'link-demo', url: 'http://localhost:8080/demo/index.html' }
  ];

  linkMappings.forEach(item => {
    const el = document.getElementById(item.id);
    if (el) {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
          chrome.tabs.create({ url: item.url });
        } else {
          window.open(item.url, '_blank');
        }
      });
    }
  });

  // Handle Long Click / Double Click interaction menu gesture
  let clickTimer = null;
  let clickCount = 0;
  const headerEl = document.querySelector('.header');

  if (headerEl) {
    headerEl.addEventListener('click', () => {
      clickCount++;
      if (clickCount === 1) {
        clickTimer = setTimeout(() => { clickCount = 0; }, 400);
      } else if (clickCount === 2) {
        clearTimeout(clickTimer);
        clickCount = 0;
        console.log("[AdaptAI Gesture] Double click detected. Launching profile center...");
        if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
          chrome.tabs.create({ url: chrome.runtime.getURL('profile/profile.html') });
        } else {
          window.open('../profile/profile.html', '_blank');
        }
      }
    });
  }

  // ---- Account (sign in / sign up through the background worker) ----
  const $ = (id) => document.getElementById(id);
  function renderAuth() {
    chrome.storage.local.get(['authToken', 'authEmail'], (res) => {
      const signedIn = Boolean(res.authToken);
      $('auth-signed-in').hidden = !signedIn;
      $('auth-signed-out').hidden = signedIn;
      $('auth-who').textContent = signedIn ? 'Signed in as ' + (res.authEmail || '') : '';
    });
  }
  function authMsg(text, isError) {
    $('auth-msg').textContent = text;
    $('auth-msg').classList.toggle('error', Boolean(isError));
  }
  function submitAuth(action) {
    const email = $('auth-email').value.trim();
    const password = $('auth-password').value;
    if (!email || password.length < 8) { authMsg('Enter an email and a password of 8+ characters.', true); return; }
    authMsg('Working...');
    chrome.runtime.sendMessage({ action, email, password }, (r) => {
      if (chrome.runtime.lastError || !r) { authMsg('Could not reach the extension. Try again.', true); return; }
      if (r.status === 'success') { $('auth-password').value = ''; authMsg(''); renderAuth(); }
      else authMsg(r.message || 'Something went wrong.', true);
    });
  }
  $('auth-login').addEventListener('click', () => submitAuth('auth_login'));
  $('auth-signup').addEventListener('click', () => submitAuth('auth_signup'));
  $('auth-logout').addEventListener('click', () => chrome.runtime.sendMessage({ action: 'auth_logout' }, renderAuth));
  renderAuth();
});



