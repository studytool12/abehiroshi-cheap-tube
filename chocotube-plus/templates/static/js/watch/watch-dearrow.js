/* v2.12 DeArrow タイトル差し替え。
   コミュニティ案がある動画だけタイトルを差し替え、印から元に戻せる。
   取得失敗・OFF時は何もしない（fail-open）。 */
(function () {
  'use strict';
  let currentId = null;
  let seq = 0;
  let originalTitle = '';
  let appliedTitle = null;

  function enabled() {
    try {
      const s = typeof getSettings === 'function' ? getSettings() : {};
      return s.dearrow !== false;
    } catch { return true; }
  }

  function clearBadge() {
    document.querySelectorAll('.dearrow-badge').forEach(el => el.remove());
  }

  function restore() {
    const el = document.getElementById('watchTitle');
    if (el && originalTitle) el.textContent = originalTitle;
    appliedTitle = null;
    clearBadge();
  }

  function apply(data) {
    const el = document.getElementById('watchTitle');
    if (!el || !data || !data.available || !data.title) return;
    if (data.title === originalTitle) return;
    appliedTitle = data.title;
    el.textContent = data.title;
    clearBadge();
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'dearrow-badge';
    badge.textContent = 'DeArrow';
    badge.title = 'DeArrow のタイトル案を表示中。押すと元のタイトルに戻ります\n元: ' + originalTitle;
    badge.style.cssText = 'margin-left:8px;font-size:11px;padding:2px 8px;'
      + 'border-radius:999px;border:1px solid var(--border,#888);'
      + 'background:transparent;color:inherit;cursor:pointer;vertical-align:middle;';
    badge.addEventListener('click', restore);
    el.appendChild(badge);
  }

  window.abeDearrowAttach = function (videoId, title) {
    currentId = videoId;
    originalTitle = title || '';
    appliedTitle = null;
    clearBadge();
    const my = ++seq;
    if (!videoId || !enabled()) return;
    fetch('/api/dearrow/' + encodeURIComponent(videoId))
      .then(r => (r.ok ? r.json() : null))
      .then(data => { if (my === seq && currentId === videoId) apply(data); })
      .catch(() => {});
  };

  function syncToggle() {
    const btn = document.getElementById('dearrowToggle');
    if (!btn) return;
    const on = enabled();
    btn.setAttribute('aria-checked', String(on));
    btn.dataset.state = on ? 'checked' : 'unchecked';
    const thumb = btn.querySelector('.switch-thumb');
    if (thumb) thumb.dataset.state = btn.dataset.state;
  }

  document.addEventListener('DOMContentLoaded', () => {
    syncToggle();
    const btn = document.getElementById('dearrowToggle');
    if (btn) btn.addEventListener('click', () => {
      try {
        const s = getSettings();
        saveSettings({ ...s, dearrow: s.dearrow === false });
      } catch {}
      syncToggle();
      if (enabled() && currentId) window.abeDearrowAttach(currentId, originalTitle);
      else restore();
    });
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { enabled };
  }
})();
