// Finds what the page itself painted and how large its text is, and marks it for styles.css.
// Everything is measured with our own styles off, so sizes and colours are always the site's own.
self.AdaptMarks = (() => {
  const HOST_ID = 'adaptai-widget-host';
  const CONTROLS = 'input, textarea, select, button';
  const MEDIA = 'img, picture, video, canvas, iframe, object, embed, audio';
  const ICON_FONT = /icon|symbol|awesome|glyph|fontello|icomoon/i;
  const BODY_TEXT = 'p, li, dt, dd, blockquote, td, th';

  const hasOwnText = (el) => { for (const n of el.childNodes) if (n.nodeType === 3 && /\S/.test(n.data)) return true; return false; };
  const alphaOf = (color) => (color === 'transparent' ? 0 : /^rgba|\//.test(color) ? parseFloat(color.match(/([\d.e-]+%?)\)$/)?.[1] ?? 1) : 1);
  const fades = (image) => /rgba\([^)]*,\s*0?(\.\d+)?\)|transparent/.test(image);

  // Styles for the inside of web components, which styles.css cannot reach.
  const INNER_CSS = [
    [':host-context(html[data-adaptai~="themed"]) [data-adaptai-bg~="solid"]', 'background-color: var(--adaptai-bg) !important; background-image: none !important'],
    [':host-context(html[data-adaptai~="themed"]) [data-adaptai-bg~="icon"]', 'background-color: var(--adaptai-text) !important'],
    [':host-context(html[data-adaptai~="themed"]) :not(svg, svg *)', 'color: var(--adaptai-text) !important; -webkit-text-fill-color: currentcolor !important; border-color: color-mix(in srgb, var(--adaptai-text) 45%, transparent) !important; text-shadow: none !important'],
    [':host-context(html[data-adaptai~="themed"]) :is(a[href], a[href] :not(svg, svg *))', 'color: var(--adaptai-link) !important'],
    [':host-context(html[data-adaptai~="scale"]) [data-adaptai-text]', 'font-size: calc(var(--adaptai-size) * var(--adaptai-scale)) !important; line-height: var(--adaptai-height) !important'],
    [':host-context(html[data-adaptai~="lines"]) [data-adaptai-text="body"]', 'line-height: var(--adaptai-lines) !important'],
    [':host-context(html[data-adaptai~="font"]) [data-adaptai-text]:not([data-adaptai-text="icon"])', "font-family: 'OpenDyslexic', sans-serif !important"],
    [':host-context(html[data-adaptai~="targets"]) :is(button, [role="button"])', 'min-height: 44px !important; min-width: 44px !important'],
  ].map(([where, what]) => `${where} { ${what}; }`).join('\n');
  let innerSheet = null;
  const known = new WeakSet(); // web components already prepared
  let onComponent = () => {};
  function enter(root) {
    if (known.has(root)) return;
    known.add(root);
    try {
      if (!innerSheet) { innerSheet = new CSSStyleSheet(); innerSheet.replaceSync(INNER_CSS); }
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, innerSheet];
    } catch { /* an older browser: the component keeps its own look */ }
    onComponent(root);
  }
  function elementsIn(top, list = []) {
    for (const el of [...(top.nodeType === 1 ? [top] : []), ...top.querySelectorAll('*')]) {
      if (el.id === HOST_ID) continue;
      list.push(el);
      if (el.shadowRoot) { enter(el.shadowRoot); elementsIn(el.shadowRoot, list); }
    }
    return list;
  }

  // ---- Backgrounds ----
  // solid: becomes the theme colour. icon: a drawing made with a mask. shape: a bar or a switch that keeps its colour.
  // picture and veil stay as they are, and text on top of them gets a background of its own.
  function surfaceOf(el, pseudo) {
    const s = getComputedStyle(el, pseudo);
    if (pseudo && (s.content === 'none' || s.content === 'normal' || s.display === 'none')) return '';
    const alpha = alphaOf(s.backgroundColor), image = s.backgroundImage;
    if (!alpha && image === 'none') return '';
    const control = !pseudo && el.matches(CONTROLS);
    const empty = pseudo ? /^["']{2}$/.test(s.content) : !control && !el.isContentEditable && !el.childElementCount && !el.textContent.trim();
    if (empty && s.maskImage && s.maskImage !== 'none') return 'icon';
    const gradient = image.includes('gradient'), picture = image.includes('url(');
    const seeThrough = !picture && alpha < 1 && (!gradient || fades(image));
    if (seeThrough && (s.position === 'absolute' || s.position === 'fixed')) return 'veil';
    if (picture) return !pseudo && hasOwnText(el) ? 'solid' : 'picture';
    if (empty && !gradient) {
      if (pseudo) return Math.min(parseFloat(s.width) || 99, parseFloat(s.height) || 99) <= 12 ? 'shape' : 'solid';
      const { width, height } = el.getBoundingClientRect();
      if (width * height < innerWidth * innerHeight / 4) return 'shape';
    }
    return 'solid';
  }
  const isSolid = (el, marks) => (marks.get(el) || el.getAttribute('data-adaptai-bg') || '').split(' ').includes('solid');
  // Text lying on a picture gets a background, unless something solid is already between the two.
  function coverText(top, marks) {
    for (const el of top.querySelectorAll('*')) {
      if (!hasOwnText(el) || el instanceof SVGElement) continue;
      let p = el;
      while (p && p !== top && !isSolid(p, marks)) p = p.parentElement;
      if (p === top) marks.set(el, 'solid');
    }
  }
  const luminance = (color) => {
    const [r, g, b] = (color.match(/[\d.]+/g) || []).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return /^rgb/.test(color) ? 0.2126 * r + 0.7152 * g + 0.0722 * b : null;
  };
  const contrast = (a, b) => (a === null || b === null ? 21 : (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));

  function markBackgrounds(top, background) {
    const marks = new Map(); // read everything first, then write: mixing the two makes big pages crawl
    const all = elementsIn(top), over = [];
    const page = luminance(background);
    for (const el of all) {
      if (el instanceof SVGElement) {
        if (typeof SVGGeometryElement !== 'undefined' && el instanceof SVGGeometryElement) {
          const s = getComputedStyle(el);
          const ink = [['fill', s.fill], ['stroke', s.stroke]].filter(([, c]) => c !== 'none' && alphaOf(c) && contrast(luminance(c), page) < 2).map(([name]) => name);
          if (ink.length) { const box = el.ownerSVGElement?.getBoundingClientRect(); if (box && box.width <= 64 && box.height <= 64) marks.set(el, ink.join(' ')); }
        }
        continue;
      }
      if (el.matches(MEDIA)) {
        if (el.matches('img, video, canvas')) { const r = el.getBoundingClientRect(); if (r.width > 100 && r.height > 40) over.push([el, r]); }
        continue;
      }
      const kind = el === document.body ? 'solid' : surfaceOf(el);
      const parts = [kind, ...['before', 'after'].filter((name) => surfaceOf(el, `::${name}`) === 'solid')];
      const text = hasOwnText(el);
      if (text && !alphaOf(getComputedStyle(el).color)) parts.push('clear'); // text the site hides on purpose
      const value = parts.filter(Boolean).join(' ');
      if (value) marks.set(el, value);
    }
    for (const [el, value] of [...marks]) if (/picture|veil/.test(value)) coverText(el, marks);
    for (const [img, r] of over.slice(0, 200)) {
      let box = img.parentElement;
      for (let i = 0; i < 2 && box?.parentElement && !box.textContent.trim(); i++) box = box.parentElement;
      if (!box || box === document.body || box.childElementCount > 60) continue;
      for (const el of [...box.querySelectorAll('*')].slice(0, 120)) {
        if (!hasOwnText(el) || el instanceof SVGElement) continue;
        const t = el.getBoundingClientRect();
        if (Math.min(r.right, t.right) - Math.max(r.left, t.left) > 4 && Math.min(r.bottom, t.bottom) - Math.max(r.top, t.top) > 4) marks.set(el, 'solid');
      }
    }
    return () => { for (const [el, value] of marks) el.setAttribute('data-adaptai-bg', value); };
  }

  // ---- Text size and font ----
  function markText(top) {
    // A marked parent is already enlarged, and its size must not be counted twice.
    const parents = [];
    for (let p = top.parentElement || top.getRootNode?.().host; p; p = p.parentElement || p.getRootNode().host) {
      if (p.hasAttribute('data-adaptai-text')) { parents.push([p, p.getAttribute('data-adaptai-text')]); p.removeAttribute('data-adaptai-text'); }
    }
    const marks = [], boxes = new Set();
    for (const el of elementsIn(top)) {
      if (el instanceof SVGElement || el.hasAttribute('data-adaptai-text') || el.matches('script, style, noscript, title, option')) continue;
      if (!hasOwnText(el) && !el.matches(CONTROLS)) continue;
      const s = getComputedStyle(el), size = parseFloat(s.fontSize);
      if (!size) continue;
      const own = parseFloat(s.lineHeight) / size; // NaN for "normal"
      const body = el.matches(BODY_TEXT) || (el.matches('div, section, article, main, span') && !el.closest('button, nav, a, label, h1, h2, h3, h4, h5, h6'));
      const least = el.matches(BODY_TEXT) ? 1.5 : 1.15;
      const letters = el.textContent.trim();
      const kind = ICON_FONT.test(s.fontFamily) || /^[\ue000-\uf8ff]+$/.test(letters) ? 'icon' : body ? 'body' : 'other';
      marks.push([el, kind, `${size}px`, Number.isNaN(own) ? (el.matches(BODY_TEXT) ? '1.5' : 'normal') : String(+Math.max(own, least).toFixed(3))]);
      for (let box = el, i = 0; box && i < 3 && box !== document.body; box = box.parentElement, i++) {
        if (!boxes.has(box) && box.clientHeight >= 16 && box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1 && /hidden|clip/.test(getComputedStyle(box).overflow)) boxes.add(box);
      }
    }
    return {
      write() {
        for (const [el, kind, size, height] of marks) {
          el.style.setProperty('--adaptai-size', size);
          el.style.setProperty('--adaptai-height', height);
          el.setAttribute('data-adaptai-text', kind);
        }
        for (const [p, kind] of parents) p.setAttribute('data-adaptai-text', kind);
      },
      // Boxes of a fixed size that held their text before, and no longer do.
      fit() {
        const tight = [...boxes].filter((b) => b.isConnected && (b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1));
        for (const b of tight) b.setAttribute('data-adaptai-grow', '');
      },
    };
  }
  // Rows of small buttons with no room to grow keep their own size, so none is pushed out of reach.
  function markTightRows(top) {
    const rows = new Set([...top.querySelectorAll('button, [role="button"]')].map((b) => b.parentElement));
    const tight = [...rows].filter((r) => r && r !== document.body && r.childElementCount > 1 && (r.scrollWidth > r.clientWidth + 1 || r.scrollHeight > r.clientHeight + 1) && /hidden|clip/.test(getComputedStyle(r).overflow));
    for (const r of tight) r.setAttribute('data-adaptai-tight', '');
  }

  const NAMES = ['bg', 'text', 'grow', 'tight'].map((n) => `data-adaptai-${n}`);
  function clear(top, names = NAMES) {
    for (const el of elementsIn(top)) {
      for (const name of names) if (el.hasAttribute(name)) el.removeAttribute(name);
      if (names.includes('data-adaptai-text') && el.style?.getPropertyValue('--adaptai-size')) {
        el.style.removeProperty('--adaptai-size');
        el.style.removeProperty('--adaptai-height');
        if (!el.getAttribute('style')) el.removeAttribute('style');
      }
    }
  }
  return { markBackgrounds, markText, markTightRows, clear, whenComponent: (f) => { onComponent = f; } };
})();
