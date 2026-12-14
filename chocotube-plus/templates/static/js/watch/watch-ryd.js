/* v2.11 Return YouTube Dislike 低評価数表示。
   推定値。取得失敗・OFF時は何も表示しない（fail-open）。 */
(function () {
  'use strict';
  let currentId = null;
  let seq = 0;

  function enabled() {
    try {
      const s = typeof getSettings === 'function' ? getSettings() : {};
      return s.showDislikes !== false;
    } catch { return true; }
  }

  function fmt(n) {
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '億';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return n.toLocaleString();
  }

  function render(data) {
    const meta = document.getElementById('watchMeta');
    if (!meta || !data || !data.available) return;
    meta.querySelectorAll('.ryd-part').forEach(el => el.remove());
    const likes = data.likes || 0, dislikes = data.dislikes || 0;
    const total = likes + dislikes;
    const pct = total > 0 ? Math.round(likes / total * 1000) / 10 : null;
    const span = document.createElement('span');
    span.className = 'ryd-part';
    span.title = '推定低評価数（Return YouTube Dislike）'
      + (pct != null ? ` / 高評価率 ${pct}%` : '');
    span.textContent = '👎 ' + fmt(dislikes)
      + (pct != null ? `（高評価率 ${pct}%）` : '');
    const sep = document.createElement('span');
    sep.className = 'meta-sep ryd-part';
    sep.textContent = '·';
    meta.appendChild(sep);
    meta.appendChild(span);
  }

  window.abeRydAttach = function (videoId) {
    currentId = videoId;
    const my = ++seq;
    if (!videoId || !enabled()) return;
    fetch('/api/ryd/' + encodeURIComponent(videoId))
      .then(r => (r.ok ? r.json() : null))
      .then(data => { if (my === seq && currentId === videoId) render(data); })
      .catch(() => {});
  };

  function syncToggle() {
    const btn = document.getElementById('rydToggle');
    if (!btn) return;
    const on = enabled();
    btn.setAttribute('aria-checked', String(on));
    btn.dataset.state = on ? 'checked' : 'unchecked';
    const thumb = btn.querySelector('.switch-thumb');
    if (thumb) thumb.dataset.state = btn.dataset.state;
  }

  document.addEventListener('DOMContentLoaded', () => {
    syncToggle();
    const btn = document.getElementById('rydToggle');
    if (btn) btn.addEventListener('click', () => {
      try {
        const s = getSettings();
        saveSettings({ ...s, showDislikes: s.showDislikes === false });
      } catch {}
      syncToggle();
      if (enabled() && currentId) window.abeRydAttach(currentId);
      else document.querySelectorAll('.ryd-part').forEach(el => el.remove());
    });
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { fmt };
  }
})();
