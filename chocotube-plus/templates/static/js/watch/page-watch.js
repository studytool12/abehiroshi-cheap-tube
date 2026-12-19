;// ── Watch page global state (shared across watch-*.js modules) ──
let hqActive = false;
let hqSyncRemovers = [];
let lastStreamSrc = '';
// ── iframe 再生位置トラッキング ──
// YouTube IFrame API の postMessage で実際の currentTime を取得する
let _iframeCurrentTime = 0;   // IFrame API から取得した実際の再生位置
let _iframeStartSec    = 0;   // iframe 起動時の開始秒（フォールバック用）
let _iframeStartWall   = 0;   // iframe 起動時のタイムスタンプ（フォールバック用）
let _iframeEl          = null; // 現在アクティブな iframe 要素
let _iframePolling     = null; // setInterval の ID
let _iframeDuration    = 0;   // iframe 動画の尺（onStateChange duration補完用）
let _iframePlayerState = -1;  // -1=未知, 1=再生中, 2=一時停止, 0=終了
let _iframeVolume      = 100; // iframe 音量 (0-100)
let _iframeMuted       = false; // iframe ミュート状態
let _iframeRate        = 1;   // iframe 再生速度
let _clipStartSec      = -1;  // 再生区間: 開始秒 (-1 = 未設定)
let _clipEndSec        = -1;  // 再生区間: 終了秒 (-1 = 未設定)

let volState = (() => {
  const s = getSettings();
  const vol = Math.max(0, Math.min(1, (s.defaultVolume ?? 100) / 100));
  return { vol, muted: false };
})();
let currentStreamData = null;
let currentVideoMeta = null;
let currentVideoId = '';
let _relatedVideos = [];
let streamOnlyMode = 'normal'; // 'normal' | 'audio' | 'video'
let streamBestAudioUrl = '';
let streamAudioFormats = [];
let streamVideoFormats = [];
let lastNormalStreamSrc = '';
let cachedInvInstance = null;
let playerErrorHandler = null;
let streamSourcePref = getSettings().streamSource || 'companion'; // 'companion'(標準) | 'auto' | 'invidious' | 'acethinker' | 'freemake' | 'cobalt' | 'prince' | 'davidcyril' | 'prexzy' | 'piped' | 'zernio' | 'sia'
if (streamSourcePref === 'rapidapi') streamSourcePref = 'acethinker'; // v2.61 旧設定移行

// ── Transcript state ──
let transcriptTracks = [];
let currentLang = null;
let activeTranscriptLine = null;

// ── URL params ──
const params = new URLSearchParams(location.search);
const videoId = params.get('v');
const listParam = params.get('list');
const indexParam = parseInt(params.get('index') || '-1', 10);

// ── Entry point ──
document.addEventListener('DOMContentLoaded', () => {
  if (!document.body.classList.contains('page-watch')) return;
  initHeaderSearch();
  if (!videoId) {
    showWatchError('動画IDが指定されていません。', true);
  } else {
    const dlBtn = document.getElementById('dlPageBtn');
    if (dlBtn) dlBtn.href = `/dl?v=${encodeURIComponent(videoId)}`;
    initWatch(videoId);
  }
});

// ── Utilities (also used by watch-*.js modules) ──
/* v2.22 URLの t=（秒、または 1m30s / 1h2m3s 形式）で開始位置を指定できる。
   明示指定なので保存済み再生位置より優先する。不正・0以下は 0。 */
function parseStartTimeParam(search) {
  try {
    const raw = new URLSearchParams(search || '').get('t');
    if (!raw) return 0;
    if (/^\d+$/.test(raw)) return parseInt(raw, 10);
    const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    if (!m || (!m[1] && !m[2] && !m[3])) return 0;
    return (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  } catch { return 0; }
}
function getSavedPosition(videoId) {
  try {
    const raw = localStorage.getItem('chocotube_positions');
    if (!raw) return 0;
    const positions = JSON.parse(raw);
    const entry = positions[videoId];
    if (!entry) return 0;
    if (Date.now() - entry.ts > 30 * 24 * 60 * 60 * 1000) return 0;
    return entry.t || 0;
  } catch { return 0; }
}
function savePosition(videoId, time) {
  try {
    const raw = localStorage.getItem('chocotube_positions');
    const positions = raw ? JSON.parse(raw) : {};
    const now = Date.now();
    Object.keys(positions).forEach(k => {
      if (now - (positions[k].ts || 0) > 30 * 24 * 60 * 60 * 1000) delete positions[k];
    });
    if (time > 5) {
      positions[videoId] = { t: Math.floor(time), ts: now };
    } else {
      delete positions[videoId];
    }
    localStorage.setItem('chocotube_positions', JSON.stringify(positions));
  } catch {}
}
function clearSavedPosition(videoId) {
  try {
    const raw = localStorage.getItem('chocotube_positions');
    if (!raw) return;
    const positions = JSON.parse(raw);
    delete positions[videoId];
    localStorage.setItem('chocotube_positions', JSON.stringify(positions));
  } catch {}
}

function showWatchError(msg, isHome) {
  const main = document.getElementById('watchMain');
  main.innerHTML = `
    <div class="watch-error">
      <div class="watch-error-icon">⚠️</div>
      <h2>${escapeHtml(msg)}</h2>
      ${isHome ? '<p><a href="/">トップページへ戻る</a></p>' : ''}
    </div>
  `;
}

function createRelatedSkeleton() {
  const div = document.createElement('div');
  div.className = 'related-skeleton';
  div.innerHTML = `
    <div class="related-sk-thumb"></div>
    <div class="related-sk-info">
      <div class="related-sk-line rsk-t1"></div>
      <div class="related-sk-line rsk-t2"></div>
      <div class="related-sk-line rsk-ch"></div>
      <div class="related-sk-line rsk-vw"></div>
    </div>
  `;
  return div;
}

function createRelatedCard(video) {
  const a = document.createElement('a');
  a.className = 'related-card';
  a.href = `/watch?v=${video.videoId}`;
  const thumb = getThumbnailUrl(video.videoId);
  const dur = formatDuration(video.lengthSeconds);
  const views = formatViews(video.viewCount);
  const channelHref = video.authorId ? `/channel?id=${encodeURIComponent(video.authorId)}` : null;

  a.innerHTML = `
    <div class="related-thumb-wrap">
      <img class="related-thumb" src="${thumb}" alt="${escapeHtml(video.title)}" loading="lazy" onload="this.classList.add('loaded')" />
      ${dur ? `<span class="related-duration">${dur}</span>` : ''}
    </div>
    <div class="related-info">
      <div class="related-title-text">${escapeHtml(video.title)}</div>
      <div class="related-channel-row">
        ${channelHref
          ? `<a class="related-ch-channel-link" href="${channelHref}">
               <div class="related-ch-icon-wrap"><div class="related-ch-placeholder"></div></div>
               <span class="related-channel">${escapeHtml(video.author || '')}</span>
             </a>`
          : `<div class="related-ch-icon-wrap"><div class="related-ch-placeholder"></div></div>
             <span class="related-channel">${escapeHtml(video.author || '')}</span>`
        }
      </div>
      ${views ? `<div class="related-views">${views}</div>` : ''}
      ${video._recReason ? `<div class="related-reason">${escapeHtml(video._recReason)}</div>` : ''}
    </div>
    <div class="related-queue-btns">
      <button type="button" class="related-queue-btn" data-qnext title="次に再生" aria-label="次に再生">⏭</button>
      <button type="button" class="related-queue-btn" data-qadd title="キューに追加" aria-label="キューに追加">＋</button>
    </div>
  `;

  // v2.25: 次に再生 / キューに追加
  a.querySelectorAll('[data-qnext],[data-qadd]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof addToPlayQueue !== 'function') return;
      const n = addToPlayQueue(
        { videoId: video.videoId, title: video.title || '',
          author: video.author || '', lengthSeconds: video.lengthSeconds || 0 },
        { next: btn.hasAttribute('data-qnext') });
      if (n > 0) {
        btn.classList.add('added');
        btn.title = `キューに入れた（${n}件）`;
        setTimeout(() => btn.classList.remove('added'), 1200);
      }
    });
  });

  if (channelHref) {
    const chLink = a.querySelector('.related-ch-channel-link');
    chLink.addEventListener('click', e => e.stopPropagation());
  }

  return a;
}

function lazyLoadRelatedIcons(videos, cards) {
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const wrap = entry.target;
      const authorId = wrap.dataset.authorId;
      if (!authorId) return;
      observer.unobserve(wrap);
      delete wrap.dataset.authorId;

      fetchChannelAvatar(authorId).then(thumbs => {
        if (!thumbs || !wrap.isConnected) return;
        const iconUrl = getChannelIconUrl(thumbs);
        if (!iconUrl) return;
        const placeholder = wrap.querySelector('.related-ch-placeholder');
        if (!placeholder) return;
        const img = document.createElement('img');
        img.className = 'related-ch-icon';
        img.src = iconUrl;
        img.alt = '';
        img.loading = 'lazy';
        img.onload = () => img.classList.add('loaded');
        placeholder.replaceWith(img);
      });
    });
  }, { rootMargin: '120px' });

  cards.forEach((card, i) => {
    const video = videos[i];
    if (!video || !video.authorId) return;
    const wrap = card.querySelector('.related-ch-icon-wrap');
    if (!wrap) return;
    wrap.dataset.authorId = video.authorId;
    observer.observe(wrap);
  });
}

function renderRelated(videos) {
  const list = document.getElementById('relatedList');
  list.innerHTML = '';
  if (!videos || videos.length === 0) {
    list.innerHTML = '<p style="color:var(--muted);font-size:.85rem;">関連動画がありません</p>';
    return;
  }
  let ranked = videos;
  try {
    if (typeof abeRecommendEnabled === 'function' && abeRecommendEnabled()
        && typeof abeRankRelated === 'function') {
      ranked = abeRankRelated(videos, abeLocalAffinity());
    }
  } catch (_e) { ranked = videos; }
  const slice = ranked.slice(0, 20);
  const cards = slice.map(v => {
    const card = createRelatedCard(v);
    list.appendChild(card);
    return card;
  });
  lazyLoadRelatedIcons(slice, cards);
}

// ── 画質の好み（自由度設定 abe_pref_quality、例 "720" / "720p"）──
// 設定UIは別担当。ここでは再生開始時の既定としてだけ使う。
// レベル制限はサーバー側で形式リスト自体が絞られているため、
// リスト内から選ぶ限り制限を超えることはない（好みが上限より
// 高ければ、許される中で一番高い画質になる）。
function abePrefQuality() {
  try {
    const raw = localStorage.getItem('abe_pref_quality');
    if (!raw) return null;
    const n = parseInt(String(raw).trim(), 10);
    if (!Number.isFinite(n) || n < 144 || n > 4320) return null;
    return n;
  } catch (_) { return null; }
}

// 形式の高さ（px）。qualityLabel "720p60" / quality "hd720" /
// size "1280x720" のどれからでも読めるようにする。読めなければ 0。
function abeFormatHeight(fmt) {
  if (!fmt) return 0;
  const label = String(fmt.qualityLabel || fmt.quality || '');
  const m = label.match(/(\d{3,4})\s*p/i) || label.match(/hd(\d{3,4})/i);
  if (m) return parseInt(m[1], 10);
  const size = String(fmt.size || '').match(/x(\d{3,4})/);
  if (size) return parseInt(size[1], 10);
  // "large"(480) / "medium"(360) / "small"(240) / "tiny"(144) 形式
  const named = { large: 480, medium: 360, small: 240, tiny: 144 };
  return named[label.toLowerCase()] || 0;
}

// 高さ降順に並んだ形式から、好み以下で一番高いものを選ぶ。
// 好みより低い形式しか無ければ一番低いもの（好みに一番近い下側が
// 無い＝全て好み超えのときは、帯域を一番使わない一番低いもの）。
function abePickByPrefQuality(sortedDesc, pref) {
  if (!sortedDesc.length) return null;
  if (!pref) return sortedDesc[0];
  const under = sortedDesc.find(f => {
    const h = abeFormatHeight(f);
    return h > 0 && h <= pref;
  });
  return under || sortedDesc[sortedDesc.length - 1];
}

function setupQualities(formatStreams) {
  const qualityBtns = document.getElementById('qualityBtns');
  const qualityLoading = document.getElementById('qualityLoading');
  const vcQualOpts = document.getElementById('vcQualOpts');
  const vcQualBtn  = document.getElementById('vcQualBtn');
  const player = document.getElementById('videoPlayer');

  if (qualityLoading) qualityLoading.hidden = true;
  if (vcQualOpts) vcQualOpts.innerHTML = '';

  // URL の無い形式（cipher のみ等）は選べないので最初に外す。
  // 従来はそのまま並べて先頭を再生しようとし、空 src で止まる
  // ことがあった。
  const usable = (formatStreams || []).filter(f => f && f.url);
  if (usable.length === 0) return null;

  // 高さ→fps の降順。従来の固定リスト方式では 1440p / 2160p 等が
  // リスト外で最下位になり、最高画質が初期選択されなかった。
  const sorted = [...usable].sort((a, b) => {
    const hDiff = abeFormatHeight(b) - abeFormatHeight(a);
    if (hDiff !== 0) return hDiff;
    return (parseInt(b.fps) || 0) - (parseInt(a.fps) || 0);
  });

  function setQuality(fmt) {
    const currentTime = player.currentTime;
    const wasPlaying = !player.paused;
    const prevMode = streamOnlyMode;

    if (prevMode === 'audio') {
      // Switching quality while in audio mode → exit audio mode, go normal
      streamOnlyMode = 'normal';
      const _pw = document.getElementById('playerWrap');
      if (_pw) _pw.classList.remove('stream-audio-only');
      const _atb = document.getElementById('audioTrackBar');
      if (_atb) _atb.setAttribute('hidden', '');
      player.muted = volState.muted;
    }
    // If video-only mode: keep mode, keep muted — just change quality
    lastNormalStreamSrc = fmt.url;
    applyVideoSrc(player, fmt.url);
    player.currentTime = currentTime;
    if (prevMode === 'video') player.muted = true;
    if (wasPlaying) player.play().catch(() => {});
    const label = fmt.qualityLabel || fmt.quality || '?';
    const container = (fmt.container || '').toLowerCase();
    // v1.41: サマリー行用に現在のストリーム（画質＋形式）を覚えておく。
    window._currentStreamLabel = container ? `${label} [${container}]` : label;
    if (vcQualOpts) vcQualOpts.querySelectorAll('.vctrls-dd-opt').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.url === fmt.url);
    });
    // In video-only mode keep the "映像のみ" label in the overlay btn and keep track btn active
    if (prevMode === 'video') {
      document.querySelectorAll('#qualityBtns .quality-btn-track[data-track-mode="video"]').forEach(b => b.classList.add('active'));
      document.querySelectorAll('#vcQualOpts .vctrls-dd-opt-track[data-track-mode="video"]').forEach(b => b.classList.add('active'));
      if (vcQualBtn) vcQualBtn.textContent = '映像のみ';
      // Deactivate all videoTrackBtns since quality changed back to muxed stream
      const vtb = document.getElementById('videoTrackBtns');
      if (vtb) vtb.querySelectorAll('.quality-btn').forEach(b => b.classList.remove('active'));
    } else {
      if (vcQualBtn) vcQualBtn.textContent = label;
    }
    document.querySelectorAll('.vctrls-dd-wrap.dd-open').forEach(w => w.classList.remove('dd-open'));
    if (typeof updateStreamSummary === 'function') updateStreamSummary();
  }

  sorted.forEach(fmt => {
    const label = fmt.qualityLabel || fmt.quality || '?';
    // v1.41: 画質だけでなく形式（コンテナ）も表示して見やすくする。
    const container = (fmt.container || '').toLowerCase();
    const dispLabel = container ? `${label} [${container}]` : label;

    // Quality buttons only go in the overlay dropdown, not the panel
    // (the panel shows mode buttons: 通常 / 音声のみ / 映像のみ)
    if (vcQualOpts) {
      const opt = document.createElement('button');
      opt.className = 'vctrls-dd-opt';
      opt.textContent = dispLabel;
      opt.title = dispLabel;
      opt.dataset.url = fmt.url;
      opt.addEventListener('click', () => setQuality(fmt));
      vcQualOpts.appendChild(opt);
    }
  });

  // 初期画質の決定。優先順位:
  //   1. 自由度設定 abe_pref_quality（明示的な好み。レベル制限内の
  //      形式リストから選ぶので上限は超えない）
  //   2. 低速回線・データセーバーでは一番低くして帯域を節約する
  //   3. 一番高い画質
  // （いずれも画質ボタンから手動で変えられる）
  let chosen = null;
  const pref = abePrefQuality();
  if (pref) {
    chosen = abePickByPrefQuality(sorted, pref);
  } else {
    try {
      const conn = navigator.connection;
      if (conn && (conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g')) {
        chosen = sorted[sorted.length - 1];
      }
    } catch {}
  }
  if (!chosen) chosen = sorted[0];
  // 実際に選んだ画質のボタンに active を付ける（従来は呼び出し側が
  // 常に先頭＝最高画質を active にしていたため、データセーバー等で
  // 低画質を選んでも表示が食い違っていた）。
  if (vcQualOpts) {
    vcQualOpts.querySelectorAll('.vctrls-dd-opt').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.url === chosen.url);
    });
  }
  return chosen;
}

// v1.41: 現在のストリーム選択（モード・取得元・画質・形式）を
// プレイヤー下のサマリー行にひと目で分かる形で出す。
// 各モードの表示は DOM の今の状態から読むだけ（新しい状態は持たない）。
function updateStreamSummary() {
  const el = document.getElementById('streamSummary');
  if (!el) return;
  const modeBtn = document.querySelector('.pc-mode-btn.active');
  const mode = modeBtn ? modeBtn.textContent.trim() : '';
  const srcLabel = document.getElementById('streamSrcLabel');
  const src = srcLabel ? srcLabel.textContent.trim() : '';
  let detail = '';
  if (modeBtn && modeBtn.id === 'modeHQ') {
    const vs = document.getElementById('hqVideoSelect');
    const as = document.getElementById('hqAudioSelect');
    const v = vs && vs.selectedOptions.length ? vs.selectedOptions[0].textContent.trim() : '';
    const a = as && as.selectedOptions.length ? as.selectedOptions[0].textContent.trim() : '';
    detail = [v ? `映像 ${v}` : '', a ? `音声 ${a}` : ''].filter(Boolean).join(' / ') || '読み込み中...';
  } else {
    // ストリームモード：形式（通常／音声のみ／映像のみ）＋画質［形式］
    const trackBtn = document.querySelector('#qualityBtns .quality-btn-track.active');
    const track = trackBtn ? trackBtn.textContent.trim() : '通常';
    let qual = window._currentStreamLabel || '';
    if (!qual) {
      const qb = document.getElementById('vcQualBtn');
      qual = qb ? qb.textContent.trim() : '';
    }
    if (track === '音声のみ') {
      const ab = document.querySelector('#audioTrackBtns .quality-btn.active');
      detail = `音声のみ${ab ? ` ・ ${ab.textContent.trim()}` : ''}`;
    } else if (track === '映像のみ') {
      const vb = document.querySelector('#videoTrackBtns .quality-btn.active');
      detail = `映像のみ${vb ? ` ・ ${vb.textContent.trim()}` : ''}`;
    } else {
      detail = qual && qual !== '画質' ? qual : '読み込み中...';
    }
  }
  const parts = [mode, src, detail].filter(Boolean);
  el.textContent = parts.join(' ・ ');
}

