/* v2.35 再生統計オーバーレイ（自前実装）。
   プレイヤー左上に、解像度・バッファ先読み・ドロップフレーム等の
   再生状態を半透明で表示する。読み取りは端末内の video 要素と
   navigator.connection だけで完結し、追加の通信はゼロ。
   既定OFF。ONにした端末だけ localStorage に覚える。 */

/* ── 純粋関数（テスト対象） ── */

/* buffered 範囲（[開始, 終了] の配列）から、現在位置より先に
   読み込めている秒数を返す。現在位置を含む範囲が無ければ 0、
   範囲自体が取れなければ null（表示側で「—」にする）。 */
function abeStatsBufferedAhead(ranges, currentTime) {
  if (!Array.isArray(ranges) || !ranges.length) return null;
  const t = Number(currentTime);
  if (!Number.isFinite(t) || t < 0) return null;
  let sawValid = false;
  for (const r of ranges) {
    if (!r) continue;
    const start = Number(Array.isArray(r) ? r[0] : r.start);
    const end = Number(Array.isArray(r) ? r[1] : r.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    sawValid = true;
    if (t >= start && t <= end) return Math.max(0, end - t);
  }
  return sawValid ? 0 : null;
}

/* 秒数の表示。取れない値は「—」。 */
function abeStatsFormatSeconds(sec) {
  const n = Number(sec);
  if (sec == null || !Number.isFinite(n) || n < 0) return '—';
  return n.toFixed(1) + '秒';
}

/* 解像度の表示。まだ読み込めていない（0）場合は「—」。 */
function abeStatsFormatResolution(width, height) {
  const w = Number(width), h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return '—';
  return Math.round(w) + '×' + Math.round(h);
}

/* 再生速度の表示（1 → 1x、1.25 → 1.25x）。 */
function abeStatsFormatSpeed(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return String(Math.round(n * 100) / 100) + 'x';
}

/* 状態ラベル。終了 > 一時停止 > 読み込み中（シーク中・データ不足）> 再生中。 */
function abeStatsStateLabel(state) {
  const s = state || {};
  if (s.ended) return '終了';
  if (s.paused) return '一時停止';
  if (s.seeking || (Number.isFinite(Number(s.readyState)) && Number(s.readyState) < 3)) {
    return '読み込み中';
  }
  return '再生中';
}

/* ネットワーク表示。navigator.connection が無い端末では null（行を出さない）。 */
function abeStatsFormatNetwork(conn) {
  if (!conn || typeof conn !== 'object') return null;
  const parts = [];
  if (conn.effectiveType) parts.push(String(conn.effectiveType));
  const down = Number(conn.downlink);
  if (Number.isFinite(down) && down > 0) parts.push(down + ' Mbps');
  return parts.length ? parts.join(' · ') : null;
}

/* HQ音声と映像の時刻差（音声 − 映像）。正なら音声が進んでいる。 */
function abeStatsFormatDrift(videoTime, audioTime) {
  const v = Number(videoTime), a = Number(audioTime);
  if (!Number.isFinite(v) || !Number.isFinite(a)) return '—';
  const d = a - v;
  return (d > 0 ? '+' : '') + d.toFixed(2) + '秒';
}

/* スナップショットから表示行の配列を作る。取れない項目は行ごと出さない
   （解像度・バッファだけは「—」で常に出し、読み込み前だと分かるようにする）。 */
function abeStatsBuildLines(snap) {
  const s = snap || {};
  const lines = [];
  lines.push('解像度: ' + abeStatsFormatResolution(s.videoWidth, s.videoHeight));
  lines.push('バッファ先読み: ' + abeStatsFormatSeconds(s.bufferedAhead));
  if (s.quality && Number.isFinite(Number(s.quality.totalVideoFrames))) {
    const dropped = Number(s.quality.droppedVideoFrames);
    lines.push('ドロップフレーム: ' + (Number.isFinite(dropped) ? dropped : '—')
      + ' / ' + Number(s.quality.totalVideoFrames));
  }
  lines.push('再生速度: ' + abeStatsFormatSpeed(s.playbackRate));
  lines.push('状態: ' + abeStatsStateLabel(s));
  const net = abeStatsFormatNetwork(s.connection);
  if (net) lines.push('ネットワーク: ' + net);
  if (s.hqDrift != null) lines.push('HQ音声との差: ' + s.hqDrift);
  return lines;
}

/* ── ランタイム ── */

(function initWatchStats() {
  if (typeof document === 'undefined') return;
  const wrap = document.getElementById('playerWrap');
  const player = document.getElementById('videoPlayer');
  const overlay = document.getElementById('statsOverlay');
  const toggle = document.getElementById('statsOverlayToggle');
  if (!wrap || !player || !overlay || !toggle) return;
  const textEl = document.getElementById('statsOverlayText');
  const copyBtn = document.getElementById('statsOverlayCopy');
  const msgEl = document.getElementById('statsOverlayMsg');
  const KEY = 'abe_stats_overlay';
  let timer = null;
  let lastText = '';

  function isOn() {
    try { return localStorage.getItem(KEY) === '1'; } catch (_) { return false; }
  }

  function snapshot() {
    let ranges = null;
    try {
      if (player.buffered && player.buffered.length) {
        ranges = [];
        for (let i = 0; i < player.buffered.length; i++) {
          ranges.push([player.buffered.start(i), player.buffered.end(i)]);
        }
      }
    } catch (_) { ranges = null; }
    let quality = null;
    try {
      if (typeof player.getVideoPlaybackQuality === 'function') {
        quality = player.getVideoPlaybackQuality();
      }
    } catch (_) { quality = null; }
    let hqDrift = null;
    const hq = document.getElementById('hqAudio');
    if (hq && (hq.currentSrc || hq.getAttribute('src'))) {
      hqDrift = abeStatsFormatDrift(player.currentTime, hq.currentTime);
    }
    return {
      videoWidth: player.videoWidth,
      videoHeight: player.videoHeight,
      bufferedAhead: abeStatsBufferedAhead(ranges, player.currentTime),
      quality,
      playbackRate: player.playbackRate,
      paused: player.paused,
      ended: player.ended,
      seeking: player.seeking,
      readyState: player.readyState,
      connection: (typeof navigator !== 'undefined' && navigator.connection) || null,
      hqDrift,
    };
  }

  function render() {
    lastText = abeStatsBuildLines(snapshot()).join('\n');
    if (textEl) textEl.textContent = lastText;
  }

  function stopTimer() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function apply() {
    const on = isOn();
    toggle.setAttribute('aria-checked', String(on));
    toggle.dataset.state = on ? 'checked' : 'unchecked';
    const thumb = toggle.querySelector('.switch-thumb');
    if (thumb) thumb.dataset.state = on ? 'checked' : 'unchecked';
    overlay.hidden = !on;
    if (on) {
      render();
      if (!timer) timer = setInterval(render, 500);
    } else {
      stopTimer();
    }
  }

  toggle.addEventListener('click', () => {
    try { localStorage.setItem(KEY, isOn() ? '0' : '1'); } catch (_) {}
    if (msgEl) msgEl.textContent = '';
    apply();
  });

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      render();
      let ok = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(lastText);
          ok = true;
        }
      } catch (_) { ok = false; }
      if (msgEl) msgEl.textContent = ok ? 'コピーしました' : 'コピーできませんでした';
    });
  }

  /* ページを離れたらタイマーを止める（戻る/進むのキャッシュ復帰では再開） */
  window.addEventListener('pagehide', stopTimer);
  window.addEventListener('pageshow', () => { if (isOn()) apply(); });

  apply();
})();
