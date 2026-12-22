// Profile summary page logic. Kept in a file because extension pages block inline scripts.
document.addEventListener('DOMContentLoaded', () => {
  let profile = null;
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(['userProfile'], (res) => {
      if (res.userProfile) renderProfile(res.userProfile);
    });
  } else {
    const stored = localStorage.getItem('userProfile');
    if (stored) renderProfile(JSON.parse(stored));
  }

  function setMeters() {
    for (const k of ['visual', 'cognitive', 'motor']) {
      const n = parseInt(document.getElementById('score-' + k).textContent, 10);
      document.getElementById('meter-' + k).style.width = (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0) + '%';
    }
  }

  function renderProfile(p) {
    if (p.personaName) document.getElementById('persona-name').textContent = p.personaName;
    if (p.summary) document.getElementById('persona-summary').textContent = p.summary;
    if (p.diagnosticScores) {
      if (p.diagnosticScores.visualScore) document.getElementById('score-visual').textContent = p.diagnosticScores.visualScore;
      if (p.diagnosticScores.cognitiveScore) document.getElementById('score-cognitive').textContent = p.diagnosticScores.cognitiveScore;
      if (p.diagnosticScores.motorScore) document.getElementById('score-motor').textContent = p.diagnosticScores.motorScore;
    }

    if (Array.isArray(p.personalizationRecommendations) && p.personalizationRecommendations.length > 0) {
      const listEl = document.getElementById('recommendations-list');
      if (listEl) {
        listEl.replaceChildren(...p.personalizationRecommendations.map(rec => {
          const li = document.createElement('li');
          li.style.cssText = 'font-size: 13px; color: var(--text-muted); line-height: 1.5; background: rgba(255,255,255,0.03); padding: 10px 14px; border-radius: 6px; border: 1px solid var(--card-border);';
          const strong = document.createElement('strong');
          strong.textContent = String(rec.type).toUpperCase();
          li.append('\u2022 ', strong, ': ' + String(rec.instruction));
          return li;
        }));
      }
    }
    setMeters();
  }
  setMeters();
});
