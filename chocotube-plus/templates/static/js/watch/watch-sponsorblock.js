/* v2.03 SponsorBlock 連携（自前実装）。
   区間データは SponsorBlock (https://sponsor.ajay.app) の公開APIから
   サーバー経由で取得する（データは CC BY-NC-SA 4.0）。
   有効なカテゴリの区間に入ったら自動でスキップ（mute 区間はミュート）し、
   シークバーに色付きマーカーを表示する。スキップ直後は「元に戻す」で
   その区間だけ無効化して見直せる。取得失敗時は何もしない（再生優先）。 */

/* カテゴリ定義（色は SponsorBlock の標準色） */
const SB_CATEGORY_META = {
  sponsor:       { label: 'スポンサー',       color: '#00d400' },
  selfpromo:     { label: '自己宣伝',         color: '#ffff00' },
  interaction:   { label: '登録のお願い等',   color: '#cc00ff' },
  intro:         { label: 'イントロ',         color: '#00ffff' },
  outro:         { label: 'アウトロ',         color: '#0202ed' },
  preview:       { label: 'プレビュー',       color: '#008fd6' },
  music_offtopic:{ label: '音楽以外の部分',   color: '#ff9900' },
  filler:        { label: '本題と無関係',     color: '#7300ff' },
  poi_highlight: { label: 'ハイライト地点',   color: '#ff1684' },
};

/* 既定はスポンサーと自己宣伝だけ自動スキップ（他は設定で選べる） */
function sbDefaultCats() {
  return {
    sponsor: true, selfpromo: true, interaction: false, intro: false,
    outro: false, preview: false, music_offtopic: false, filler: false,
    poi_highlight: false,
  };
}

/* 設定を正規化する（保存値が欠けていても既定で補う） */
function sbResolveSettings(settings) {
  const s = settings || {};
  const cats = { ...sbDefaultCats(), ...(s.sponsorBlockCats || {}) };
  return { enabled: s.sponsorBlock !== false, cats };
}

/* 有効カテゴリの区間だけに絞る（マスターOFFなら空） */
function sbEnabledSegments(segments, settings) {
  const { enabled, cats } = sbResolveSettings(settings);
  if (!enabled) return [];
  return (segments || []).filter(seg =>
    seg && SB_CATEGORY_META[seg.category] && cats[seg.category]);
}

/* 時刻 t を含む skip/mute 区間を探す。無効化済み（元に戻した）区間は除く。
   区間の末尾直前（残り0.05秒未満）はスキップしても意味がないので除く。 */
function sbFindActiveSegment(segments, t, dismissed) {
  for (const seg of segments || []) {
    if (seg.actionType !== 'skip' && seg.actionType !== 'mute') continue;
    if (dismissed && seg.uuid && dismissed.has(seg.uuid)) continue;
    if (t >= seg.start && t < seg.end - 0.05) return seg;
  }
  return null;
}

function sbCategoryLabel(category) {
  const meta = SB_CATEGORY_META[category];
  return meta ? meta.label : category;
}

/* ── ランタイム（視聴ページのみ） ── */
(function initSponsorBlock() {
  if (typeof document === 'undefined') return;
  const player = document.getElementById('videoPlayer');
  const markersEl = document.getElementById('sbMarkers');
  const noticeEl = document.getElementById('sbNotice');
  if (!player || !markersEl) return;
  if (typeof videoId === 'undefined' || !videoId) return;

  let segments = [];            // サーバーから取得した全区間
  const dismissed = new Set();  // 「元に戻す」した区間の uuid
  let mutedBySb = false;        // mute 区間で自分がミュートしたか
  let noticeTimer = null;

  function currentSettings() {
    return (typeof getSettings === 'function') ? getSettings() : {};
  }
  function activeSegments() {
    return sbEnabledSegments(segments, currentSettings());
  }

  /* シークバー上のマーカー描画（尺が分かってから） */
  function renderMarkers() {
    markersEl.textContent = '';
    const duration = player.duration;
    if (!duration || !isFinite(duration) || duration <= 0) return;
    for (const seg of activeSegments()) {
      const meta = SB_CATEGORY_META[seg.category];
      const el = document.createElement('div');
      el.className = 'sb-marker';
      const left = Math.max(0, Math.min(100, (seg.start / duration) * 100));
      const width = Math.max(0.35, ((seg.end - seg.start) / duration) * 100);
      el.style.left = left + '%';
      el.style.width = Math.min(width, 100 - left) + '%';
      el.style.background = meta.color;
      el.title = sbCategoryLabel(seg.category);
      markersEl.appendChild(el);
    }
  }

  function hideNotice() {
    if (noticeEl) noticeEl.hidden = true;
    if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = null; }
  }

  function showSkipNotice(seg) {
    if (!noticeEl) return;
    const textEl = noticeEl.querySelector('.sb-notice-text');
    const undoBtn = noticeEl.querySelector('.sb-notice-undo');
    if (textEl) {
      textEl.textContent = sbCategoryLabel(seg.category) + '区間をスキップしました';
    }
    if (undoBtn) {
      undoBtn.onclick = () => {
        if (seg.uuid) dismissed.add(seg.uuid);
        hideNotice();
        try { player.currentTime = seg.start; } catch (e) { /* 再生前など */ }
      };
    }
    noticeEl.hidden = false;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(hideNotice, 5000);
  }

  function onTimeUpdate() {
    if (player.seeking) return;
    const t = player.currentTime;
    const seg = sbFindActiveSegment(activeSegments(), t, dismissed);
    if (!seg) {
      if (mutedBySb) { player.muted = false; mutedBySb = false; }
      return;
    }
    if (seg.actionType === 'mute') {
      if (!player.muted) { player.muted = true; mutedBySb = true; }
      return;
    }
    /* skip: 区間末尾へ飛ぶ。シーク反映前に timeupdate が再度来ても
       同じ位置へ飛ぶだけなのでループしない */
    try { player.currentTime = seg.end; } catch (e) { return; }
    showSkipNotice(seg);
  }

  /* 区間取得（失敗しても再生には影響させない） */
  function fetchSegments() {
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
    fetch('/api/sponsorblock/' + encodeURIComponent(videoId),
          ctrl ? { signal: ctrl.signal } : undefined)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (timer) clearTimeout(timer);
        if (data && Array.isArray(data.segments)) {
          segments = data.segments;
          renderMarkers();
        }
      })
      .catch(() => { if (timer) clearTimeout(timer); });
  }

  /* 再生設定パネルのトグル・チェックボックス配線 */
  function wireSettingsUI() {
    const master = document.getElementById('sbMasterToggle');
    const checks = document.querySelectorAll('.sb-cat-check');
    if (!master && !checks.length) return;

    function syncUI() {
      const { enabled, cats } = sbResolveSettings(currentSettings());
      if (master) {
        master.setAttribute('aria-checked', enabled ? 'true' : 'false');
        master.setAttribute('data-state', enabled ? 'checked' : 'unchecked');
        const thumb = master.querySelector('.switch-thumb');
        if (thumb) thumb.setAttribute('data-state', enabled ? 'checked' : 'unchecked');
      }
      checks.forEach(c => { c.checked = !!cats[c.dataset.cat]; });
    }
    function persist(updates) {
      if (typeof saveSettings === 'function' && typeof getSettings === 'function') {
        saveSettings({ ...getSettings(), ...updates });
      }
      syncUI();
      renderMarkers();
    }
    if (master) {
      master.addEventListener('click', () => {
        const { enabled } = sbResolveSettings(currentSettings());
        persist({ sponsorBlock: !enabled });
      });
    }
    checks.forEach(c => {
      c.addEventListener('change', () => {
        const { cats } = sbResolveSettings(currentSettings());
        cats[c.dataset.cat] = c.checked;
        persist({ sponsorBlockCats: cats });
      });
    });
    syncUI();
  }

  player.addEventListener('timeupdate', onTimeUpdate);
  player.addEventListener('loadedmetadata', renderMarkers);
  player.addEventListener('durationchange', renderMarkers);
  wireSettingsUI();
  fetchSegments();
})();
