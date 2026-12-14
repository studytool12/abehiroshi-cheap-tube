/* v2.05 アンビエントライト＋コーデック適応選択（自前実装）。
   アンビエントライト: 再生中の映像を小さな canvas に写して大きくぼかし、
   プレイヤーの周囲に光らせる（Poke / siatube のアイデア）。描画は端末内
   だけで完結し、追加の通信はゼロ。既定OFF、視差効果低減（reduced
   motion）設定の端末では自動で有効化しない。
   コーデック適応選択: 同じ画質なら、端末が確実に再生できる範囲で
   圧縮効率の良い順（AV1 → VP9 → H.264）に優先する（SmartTube /
   yt-dlp のアイデア）。対応が怪しい端末（iPad 等）は従来通り H.264
   優先のまま。設定で固定もできる。 */

/* ── 純粋関数（テスト対象） ── */

/* コーデック優先設定を正規化する */
function abeResolveCodecPref(pref) {
  return ['auto', 'h264', 'vp9', 'av1'].includes(pref) ? pref : 'auto';
}

/* 優先順位マップを返す（小さいほど優先）。
   support: { av1: bool, vp9: bool }（canPlayType が 'probably' のときだけ true）。
   auto: 対応できる範囲で AV1 → VP9 → H.264。未対応コーデックは最下位。
   固定指定でも未対応コーデックは最下位に落とす（再生不能を避ける）。 */
function abeCodecOrder(pref, support) {
  const s = support || {};
  const wanted = {
    auto: ['AV1', 'VP9', 'H.264'],
    av1: ['AV1', 'VP9', 'H.264'],
    vp9: ['VP9', 'H.264', 'AV1'],
    h264: ['H.264', 'VP9', 'AV1'],
  }[abeResolveCodecPref(pref)];
  const playable = c =>
    c === 'H.264' || (c === 'AV1' && !!s.av1) || (c === 'VP9' && !!s.vp9);
  const order = {};
  let rank = 0;
  for (const c of wanted) if (playable(c)) order[c] = rank++;
  for (const c of wanted) if (!(c in order)) order[c] = 90 + rank++;
  return order;
}

/* アンビエントライトを有効にしてよいか（設定ON かつ reduced motion でない） */
function abeAmbientAllowed(settings, reducedMotion) {
  return !!(settings && settings.ambientLight) && !reducedMotion;
}

/* ── ランタイム ── */

/* 端末のコーデック対応（'probably' のときだけ対応とみなす。
   Safari の 'maybe' を信じると再生できない形式を掴むため） */
function abeCodecSupport() {
  try {
    const v = document.createElement('video');
    return {
      av1: v.canPlayType('video/mp4; codecs="av01.0.08M.08"') === 'probably',
      vp9: v.canPlayType('video/webm; codecs="vp9"') === 'probably',
    };
  } catch (_) {
    return { av1: false, vp9: false };
  }
}

(function initAmbient() {
  if (typeof document === 'undefined') return;
  const player = document.getElementById('videoPlayer');
  const wrap = document.getElementById('playerWrap');
  if (!player || !wrap) return;

  const reducedMotion = typeof window !== 'undefined' && window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function currentSettings() {
    return (typeof getSettings === 'function') ? getSettings() : {};
  }

  /* プレイヤーを相対配置のラッパーで包み、ぼかし canvas を背後に置く。
     フルスクリーン時は canvas が見えないだけで再生には影響しない。 */
  let canvas = null;
  let timer = null;
  let visible = true;

  function ensureCanvas() {
    if (canvas) return canvas;
    const holder = document.createElement('div');
    holder.className = 'ambient-holder';
    wrap.parentNode.insertBefore(holder, wrap);
    holder.appendChild(wrap);
    canvas = document.createElement('canvas');
    canvas.className = 'ambient-canvas';
    canvas.width = 48;
    canvas.height = 27;
    canvas.setAttribute('aria-hidden', 'true');
    holder.insertBefore(canvas, wrap);
    return canvas;
  }

  function draw() {
    if (!canvas || player.paused || player.ended || document.hidden || !visible) return;
    if (player.readyState < 2 || !player.videoWidth) return;
    try {
      canvas.getContext('2d').drawImage(player, 0, 0, canvas.width, canvas.height);
    } catch (_) { /* 描画できない映像では何もしない（再生優先） */ }
  }

  function apply() {
    const on = abeAmbientAllowed(currentSettings(), reducedMotion);
    if (on) {
      ensureCanvas();
      canvas.classList.add('ambient-on');
      if (!timer) timer = setInterval(draw, 100); /* 10fps 上限で負荷を抑える */
      draw();
    } else {
      if (canvas) canvas.classList.remove('ambient-on');
      if (timer) { clearInterval(timer); timer = null; }
    }
  }

  if (typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver(entries => {
      visible = entries.some(e => e.isIntersecting);
    }).observe(wrap);
  }
  player.addEventListener('playing', draw);
  /* ラッパー化は再生前に済ませる（再生中の DOM 移動で止めないため）。
     canvas 自体は設定ONのときだけ表示する。 */
  ensureCanvas();
  apply();

  /* 再生設定パネルのトグル・セレクト配線 */
  const toggle = document.getElementById('ambientToggle');
  const codecSelect = document.getElementById('codecPrefSelect');
  function syncUI() {
    const s = currentSettings();
    if (toggle) {
      const on = !!s.ambientLight;
      toggle.setAttribute('aria-checked', String(on));
      toggle.dataset.state = on ? 'checked' : 'unchecked';
      const thumb = toggle.querySelector('.switch-thumb');
      if (thumb) thumb.dataset.state = on ? 'checked' : 'unchecked';
    }
    if (codecSelect) codecSelect.value = abeResolveCodecPref(s.codecPref);
  }
  if (toggle) {
    toggle.addEventListener('click', () => {
      if (typeof saveSettings === 'function') {
        saveSettings({ ...currentSettings(), ambientLight: !currentSettings().ambientLight });
      }
      syncUI();
      apply();
    });
  }
  if (codecSelect) {
    codecSelect.addEventListener('change', () => {
      if (typeof saveSettings === 'function') {
        saveSettings({ ...currentSettings(), codecPref: abeResolveCodecPref(codecSelect.value) });
      }
      syncUI();
    });
  }
  syncUI();
})();
