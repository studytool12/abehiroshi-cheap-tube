/* v2.12 テレビモード（SmartTube のアイデアを自前実装）。
   矢印キー（リモコン）でフォーカス移動、Enter で決定。
   文字とフォーカス枠を大きくする。既定OFF、T キーでも切替。 */
(function () {
  'use strict';

  /* 幾何学的な次の候補を選ぶ純関数（テスト対象）。
     rects: [{x,y,w,h}]、from: 現在 index（-1 は未選択）、dir: up/down/left/right。
     方向側にあり、主軸距離＋横ずれ×2 が最小の index を返す。無ければ -1。 */
  function pickNext(rects, from, dir) {
    if (!rects.length) return -1;
    if (from < 0 || from >= rects.length) return 0;
    const c = rects[from];
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    let best = -1, bestScore = Infinity;
    rects.forEach((r, i) => {
      if (i === from) return;
      const dx = (r.x + r.w / 2) - cx;
      const dy = (r.y + r.h / 2) - cy;
      let main, cross;
      if (dir === 'right') { main = dx; cross = Math.abs(dy); }
      else if (dir === 'left') { main = -dx; cross = Math.abs(dy); }
      else if (dir === 'down') { main = dy; cross = Math.abs(dx); }
      else if (dir === 'up') { main = -dy; cross = Math.abs(dx); }
      else return;
      if (main <= 4) return; /* 同じ行・列の重なりは方向先とみなさない */
      const score = main + cross * 2;
      if (score < bestScore) { bestScore = score; best = i; }
    });
    return best;
  }

  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined' && module.exports) module.exports = { pickNext };
    return;
  }

  function enabled() {
    try {
      const s = typeof getSettings === 'function' ? getSettings() : {};
      return s.tvMode === true;
    } catch { return false; }
  }

  function applyClass() {
    document.documentElement.classList.toggle('tv-mode', enabled());
    let style = document.getElementById('tvModeStyle');
    if (enabled() && !style) {
      style = document.createElement('style');
      style.id = 'tvModeStyle';
      style.textContent = 'html.tv-mode{font-size:125%}'
        + 'html.tv-mode :focus{outline:4px solid var(--accent,#2dd4bf)!important;'
        + 'outline-offset:3px;border-radius:8px}';
      document.head.appendChild(style);
    }
  }

  function focusables() {
    return Array.from(document.querySelectorAll(
      'a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])'))
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0
          && getComputedStyle(el).visibility !== 'hidden';
      });
  }

  function move(dir) {
    const els = focusables();
    if (!els.length) return;
    const rects = els.map(el => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    const idx = pickNext(rects, els.indexOf(document.activeElement), dir);
    if (idx >= 0) {
      els[idx].focus({ preventScroll: false });
      els[idx].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function isTyping(e) {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
      || t.tagName === 'SELECT' || t.isContentEditable);
  }

  function setEnabled(on) {
    try {
      const s = getSettings();
      saveSettings({ ...s, tvMode: on });
    } catch {}
    applyClass();
    syncToggle();
    if (on) move('down');
  }

  function syncToggle() {
    const btn = document.getElementById('tvModeToggle');
    if (!btn) return;
    const on = enabled();
    btn.setAttribute('aria-checked', String(on));
    btn.dataset.state = on ? 'checked' : 'unchecked';
    const thumb = btn.querySelector('.switch-thumb');
    if (thumb) thumb.dataset.state = btn.dataset.state;
  }

  document.addEventListener('keydown', (e) => {
    if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 't' || e.key === 'T') { setEnabled(!enabled()); return; }
    if (!enabled()) return;
    const dir = { ArrowUp: 'up', ArrowDown: 'down',
      ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
    if (dir) { e.preventDefault(); move(dir); }
  });

  document.addEventListener('DOMContentLoaded', () => {
    applyClass();
    syncToggle();
    const btn = document.getElementById('tvModeToggle');
    if (btn) btn.addEventListener('click', () => setEnabled(!enabled()));
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { pickNext };
  }
})();
