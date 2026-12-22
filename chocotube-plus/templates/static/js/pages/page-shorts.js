/* ===== v2.42 ショート視聴強化（純粋関数） =====
   保存ペイロード・速度・続きから・興味なし判定。通信・保存・DOMなしで、
   Nodeテストからそのまま読み込める。 */
var ABE_SHORTS_SPEEDS = [1, 1.5, 2];
var ABE_SHORTS_SPEED_KEY = 'abe_shorts_speed';
var ABE_SHORTS_RESUME_KEY = 'abe_shorts_resume_v1';
var ABE_SHORTS_RESUME_TTL = 30 * 24 * 60 * 60 * 1000;

function abeShortsNormalizeSpeed(v) {
  var n = Number(v);
  return ABE_SHORTS_SPEEDS.indexOf(n) >= 0 ? n : 1;
}
function abeShortsNextSpeed(v) {
  var i = ABE_SHORTS_SPEEDS.indexOf(abeShortsNormalizeSpeed(v));
  return ABE_SHORTS_SPEEDS[(i + 1) % ABE_SHORTS_SPEEDS.length];
}
function abeShortsSpeedLabel(v) {
  return abeShortsNormalizeSpeed(v) + 'x';
}
function abeShortsValidId(id) {
  return /^[A-Za-z0-9_-]{6,20}$/.test(String(id || ''));
}
/* お気に入り／あとで見るへ渡す共通形（既存ライブラリのカード表示に合わせる） */
function abeShortsSavePayload(meta, videoId) {
  if (!abeShortsValidId(videoId)) return null;
  var m = (meta && typeof meta === 'object') ? meta : {};
  return {
    videoId: String(videoId),
    title: String(m.title || '').slice(0, 300),
    author: String(m.author || '').slice(0, 120),
    authorId: String(m.authorId || '').slice(0, 64),
    authorThumbnails: Array.isArray(m.authorThumbnails) ? m.authorThumbnails.slice(0, 4) : [],
    videoThumbnails: Array.isArray(m.videoThumbnails) ? m.videoThumbnails.slice(0, 4) : [],
    lengthSeconds: Number(m.lengthSeconds) || 0,
    viewCount: m.viewCount || 0,
    publishedText: String(m.publishedText || '').slice(0, 60),
  };
}
function abeShortsShareUrl(origin, videoId) {
  if (!abeShortsValidId(videoId)) return '';
  return String(origin || '').replace(/\/+$/, '') + '/shorts/' + encodeURIComponent(videoId);
}
/* 続きから: 最後に見たショートと、そのときのキュー位置を覚える */
function abeShortsMakeResume(meta, videoId, queueIds, idx, ts) {
  var base = abeShortsSavePayload(meta, videoId);
  if (!base) return null;
  var seen = {};
  var ids = [];
  (Array.isArray(queueIds) ? queueIds : []).forEach(function (id) {
    if (abeShortsValidId(id) && !seen[id] && ids.length < 50) {
      seen[id] = 1; ids.push(String(id));
    }
  });
  if (ids.indexOf(base.videoId) < 0) {
    ids.unshift(base.videoId);
    if (ids.length > 50) ids.length = 50;
  }
  var at = ids.indexOf(base.videoId);
  base.queueIds = ids;
  base.idx = at >= 0 ? at : Math.max(0, Math.min(Number(idx) || 0, ids.length - 1));
  base.ts = Number(ts) || 0;
  return base;
}
function abeShortsParseResume(raw, now) {
  var data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch (e) { return null; }
  }
  if (!data || typeof data !== 'object') return null;
  var ts = Number(data.ts) || 0;
  var at = Number(now) || 0;
  if (!ts || (at && (ts > at + 60 * 1000 || at - ts > ABE_SHORTS_RESUME_TTL))) return null;
  return abeShortsMakeResume(data, data.videoId, data.queueIds, data.idx, ts);
}
/* 興味なし判定: 既存チャンネルブロッカー（abe_blocker_v1）の channels と同じ形 */
function abeShortsIsBlockedChannel(meta, channels) {
  if (!meta || typeof meta !== 'object' || !Array.isArray(channels)) return false;
  var authorId = String(meta.authorId || '').trim();
  var author = String(meta.author || '').trim().toLowerCase();
  if (!authorId && !author) return false;
  return channels.some(function (c) {
    if (!c || typeof c !== 'object') return false;
    if (c.id && authorId && String(c.id).trim() === authorId) return true;
    return !!(c.name && author && String(c.name).trim().toLowerCase() === author);
  });
}
/* キューからブロック済みチャンネルを除く。meta未取得は不明として残し、
   keepVideoId（明示的に開いた1本）は残す。 */
function abeShortsFilterQueue(items, channels, keepVideoId) {
  if (!Array.isArray(items)) return [];
  if (!Array.isArray(channels) || !channels.length) return items.slice();
  return items.filter(function (it) {
    if (!it || !it.videoId) return false;
    if (keepVideoId && it.videoId === keepVideoId) return true;
    return !abeShortsIsBlockedChannel(it.meta || it, channels);
  });
}

;(() => {
  if (typeof document === 'undefined' || !document.body.classList.contains('page-shorts')) return;

  document.addEventListener('DOMContentLoaded', () => {
    initHeaderSearch();
    initShortsPage();
  });

  let queue = [];
  let queueIdx = 0;
  let isFetchingMore = false;
  let channelMode = false;
  let channelId = null;
  let channelContinuation = null;
  let searchMode = false;
  let searchQueryStr = null;
  let searchContinuation = null;
  let searchShortPage1 = 1;
  let searchShortPage2 = 0;
  let searchExhausted = false;
  let searchEmptyStreak = 0;
  let resumeRestored = false;

  /* ===== v2.42 保存・速度・ミュート・続きから・興味なし ===== */
  let sfSpeed = 1;
  try { sfSpeed = abeShortsNormalizeSpeed(localStorage.getItem(ABE_SHORTS_SPEED_KEY)); } catch (_) {}
  let sfUserMuted = null; // null=未操作（自動再生対策でミュート開始）

  function sfToast(msg) {
    if (typeof showCopyToast === 'function') showCopyToast(msg);
    if (typeof window.abeAnnounce === 'function') window.abeAnnounce(msg);
  }
  function sfBlockedChannels() {
    try { return (window.AbeBlocker ? AbeBlocker.load().channels : []) || []; }
    catch (_) { return []; }
  }
  function sfFilterNew(items, keepVideoId) {
    return abeShortsFilterQueue(items, sfBlockedChannels(), keepVideoId || null);
  }
  function sfCurrentMeta() {
    const item = queue[queueIdx];
    return item ? item.meta : null;
  }
  function sfApplySpeed() {
    const v = document.getElementById('sfVideo');
    const a = document.getElementById('sfAudio');
    if (v) v.playbackRate = sfSpeed;
    if (a) a.playbackRate = sfSpeed;
    const label = document.getElementById('sfSpeedLabel');
    if (label) label.textContent = abeShortsSpeedLabel(sfSpeed);
    const btn = document.getElementById('sfSpeedBtn');
    if (btn) {
      btn.classList.toggle('active', sfSpeed !== 1);
      btn.setAttribute('aria-label', '再生速度 ' + abeShortsSpeedLabel(sfSpeed) + '（押すと切り替え）');
      btn.title = '再生速度 ' + abeShortsSpeedLabel(sfSpeed);
    }
  }
  function sfApplyMute() {
    const muted = sfUserMuted === null ? true : sfUserMuted;
    const v = document.getElementById('sfVideo');
    const a = document.getElementById('sfAudio');
    if (v) v.muted = muted;
    if (a) a.muted = muted;
    const btn = document.getElementById('sfMuteBtn');
    if (btn) {
      btn.classList.toggle('active', muted);
      btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
      btn.setAttribute('aria-label', muted ? 'ミュート中（押すと音を出す）' : '音あり（押すとミュート）');
      btn.title = muted ? 'ミュート解除' : 'ミュート';
    }
    const on = document.getElementById('sfMuteIconOn');
    const off = document.getElementById('sfMuteIconOff');
    if (on) on.hidden = muted;
    if (off) off.hidden = !muted;
    const label = document.getElementById('sfMuteLabel');
    if (label) label.textContent = muted ? 'ミュート中' : '音あり';
  }
  function sfUpdateSaveBtns() {
    const item = queue[queueIdx];
    const vid = item ? item.videoId : null;
    const favBtn = document.getElementById('sfFavBtn');
    const wlBtn = document.getElementById('sfWatchLaterBtn');
    if (favBtn && vid && typeof isFavorite === 'function') {
      const on = isFavorite(vid);
      favBtn.classList.toggle('active', on);
      favBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      favBtn.title = on ? 'お気に入りから外す' : 'お気に入りに追加';
    }
    if (wlBtn && vid && typeof isWatchLater === 'function') {
      const on = isWatchLater(vid);
      wlBtn.classList.toggle('active', on);
      wlBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      wlBtn.title = on ? 'あとで見るから外す' : 'あとで見るに追加';
    }
  }
  /* 続きから位置の保存（シークレットモードでは一切記憶しない） */
  function sfSaveResume() {
    try {
      if (typeof isSecretMode === 'function' && isSecretMode()) return;
      const item = queue[queueIdx];
      if (!item || !item.videoId) return;
      let meta = item.meta;
      if (!meta || !meta.title) {
        const prev = abeShortsParseResume(localStorage.getItem(ABE_SHORTS_RESUME_KEY), Date.now());
        if (prev && prev.videoId === item.videoId && prev.title) meta = prev;
      }
      const entry = abeShortsMakeResume(meta, item.videoId,
        queue.map(q => q.videoId), queueIdx, Date.now());
      if (entry) localStorage.setItem(ABE_SHORTS_RESUME_KEY, JSON.stringify(entry));
    } catch (_) {}
  }
  function sfToggleSave(kind) {
    const item = queue[queueIdx];
    if (!item) return;
    const payload = abeShortsSavePayload(item.meta, item.videoId);
    if (!payload) return;
    if (kind === 'fav' && typeof toggleFavorite === 'function') {
      sfToast(toggleFavorite(payload) ? 'お気に入りに追加しました' : 'お気に入りから外しました');
    } else if (kind === 'wl' && typeof toggleWatchLater === 'function') {
      sfToast(toggleWatchLater(payload) ? 'あとで見るに追加しました' : 'あとで見るから外しました');
    }
    sfUpdateSaveBtns();
  }
  function sfNotInterested() {
    const item = queue[queueIdx];
    const meta = sfCurrentMeta();
    if (!item || !meta || (!meta.authorId && !meta.author)) {
      sfToast('チャンネル情報を読み込み中です');
      return;
    }
    const name = meta.author || 'このチャンネル';
    if (!confirm(name + ' のショートを今後表示しませんか？\n（設定のチャンネル／キーワードブロッカーで解除できます）')) return;
    if (window.AbeBlocker) AbeBlocker.addChannel(meta.authorId || '', meta.author || '');
    const channels = sfBlockedChannels();
    const oldIdx = queueIdx;
    const filtered = abeShortsFilterQueue(queue, channels, null);
    if (!filtered.length) {
      sfToast('今後このチャンネルのショートは表示しません');
      return;
    }
    // 今の位置より後ろの最初の1本へ進む（無ければ最後の1本）
    let nextIdx = filtered.findIndex(it => queue.indexOf(it) > oldIdx);
    if (nextIdx < 0) nextIdx = filtered.length - 1;
    queue = filtered;
    sfToast(name + ' のショートを今後表示しません');
    navigateTo(nextIdx);
  }
  function initSfActions() {
    document.getElementById('sfFavBtn')?.addEventListener('click', () => sfToggleSave('fav'));
    document.getElementById('sfWatchLaterBtn')?.addEventListener('click', () => sfToggleSave('wl'));
    document.getElementById('sfSpeedBtn')?.addEventListener('click', () => {
      sfSpeed = abeShortsNextSpeed(sfSpeed);
      try { localStorage.setItem(ABE_SHORTS_SPEED_KEY, String(sfSpeed)); } catch (_) {}
      sfApplySpeed();
      sfToast('再生速度 ' + abeShortsSpeedLabel(sfSpeed));
    });
    document.getElementById('sfMuteBtn')?.addEventListener('click', () => {
      const v = document.getElementById('sfVideo');
      sfUserMuted = !(v ? v.muted : true);
      sfApplyMute();
    });
    document.getElementById('sfNotInterestedBtn')?.addEventListener('click', sfNotInterested);
    const v = document.getElementById('sfVideo');
    if (v) v.addEventListener('loadedmetadata', () => { sfApplySpeed(); sfApplyMute(); });
    sfApplySpeed();
    sfApplyMute();
    sfUpdateSaveBtns();
  }

  // ===== PLAYER =====
  // v1.46 経路再設計：edu 埋め込みを廃止し、/api/altstream のストリームで
  // 再生する。muxed（音付き）形式があればそれを使い、無ければ映像のみ＋
  // 音声のみのペアを同期再生する（Invidious alt は adaptive のみ返す）。
  let _sfGen = 0;

  function _sfHeight(f) {
    if (f.height) return f.height;
    const fromLabel = parseInt(f.qualityLabel, 10);
    if (fromLabel) return fromLabel;
    const m = (f.size || '').match(/x(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function _sfPickMuxed(fs) {
    const list = (fs || []).filter(f => f.url);
    return list.find(f => (f.container || '').toLowerCase() !== 'm3u8' && _sfHeight(f) > 0 && _sfHeight(f) <= 720)
      || list.find(f => (f.container || '').toLowerCase() !== 'm3u8')
      || list[0] || null;
  }

  function _sfPickAdaptive(af, kind) {
    const list = (af || []).filter(f => f.url && (f.type || '').startsWith(kind));
    if (!list.length) return null;
    if (kind === 'video/') {
      const sorted = [...list].sort((a, b) => _sfHeight(b) - _sfHeight(a));
      return sorted.find(f => _sfHeight(f) > 0 && _sfHeight(f) <= 720) || sorted[sorted.length - 1];
    }
    return list.reduce((a, b) => ((parseInt(b.bitrate, 10) || 0) > (parseInt(a.bitrate, 10) || 0) ? b : a), list[0]);
  }

  function _sfSyncAudio(video, audio) {
    if (video.dataset.sfSyncInit) return;
    video.dataset.sfSyncInit = '1';
    video.addEventListener('play', () => { if (audio.getAttribute('src')) audio.play().catch(() => {}); });
    video.addEventListener('pause', () => audio.pause());
    video.addEventListener('seeked', () => { try { audio.currentTime = video.currentTime; } catch (_) {} });
    video.addEventListener('timeupdate', () => {
      if (audio.getAttribute('src') && Math.abs(audio.currentTime - video.currentTime) > 0.35) {
        try { audio.currentTime = video.currentTime; } catch (_) {}
      }
    });
  }

  async function loadPlayer(videoId) {
    const video = document.getElementById('sfVideo');
    const audio = document.getElementById('sfAudio');
    const skeleton = document.getElementById('sfSkeleton');
    if (!video) return;
    const gen = ++_sfGen;
    if (skeleton) skeleton.style.display = '';
    try { video.pause(); } catch (_) {}
    if (audio) { try { audio.pause(); } catch (_) {} audio.removeAttribute('src'); }
    video.removeAttribute('src');
    video.load();
    const watchBtn = document.getElementById('sfWatchBtn');
    const ytBtn = document.getElementById('sfYtBtn');
    if (watchBtn) watchBtn.href = `/watch?v=${videoId}`;
    if (ytBtn) ytBtn.href = `https://www.youtube.com/shorts/${videoId}`;
    const shareBtn = document.getElementById('sfShareBtn');
    const sharePanel = document.getElementById('sfSharePanel');
    if (shareBtn && sharePanel) {
      shareBtn.dataset.sfCurrentVideoId = videoId;
      if (!shareBtn.dataset.shareInit) {
        shareBtn.dataset.shareInit = '1';
        setupSharePanel(shareBtn, sharePanel, () => {
          const vid = shareBtn.dataset.sfCurrentVideoId || videoId;
          return {
            videoId: vid,
            ytUrl: `https://www.youtube.com/shorts/${vid}`,
            appUrl: abeShortsShareUrl(location.origin, vid),
            title: document.title,
          };
        });
      }
    }

    // ストリーム取得（再生設定の自前Innertube経路を引き継ぐ。
    // 経路の単一選択はSVIP限定機能で、それ以外は auto 固定）
    try {
      const savedRoute = (typeof getSettings === 'function') ? ((getSettings().selfRoute || '') === 'cloudflare' ? 'instance' : (getSettings().selfRoute || '')) : '';
      const routeAllowed = (typeof canSelectSelfRoute === 'function') && canSelectSelfRoute();
      const route = !routeAllowed
        ? 'auto'
        : (['instance', 'acethinker', 'freemake', 'cobalt', 'prince', 'davidcyril', 'prexzy', 'piped', 'typetype', 'gas', 'self', 'orangepi'].includes(savedRoute) ? savedRoute : 'auto'); // v2.01 既定は自動
      const res = await fetch(`/api/altstream/${encodeURIComponent(videoId)}?route=${encodeURIComponent(route)}`, { signal: AbortSignal.timeout(50000) });
      if (!res.ok) throw new Error('altstream HTTP ' + res.status);
      const data = await res.json();
      if (gen !== _sfGen) return;
      const muxed = _sfPickMuxed(data.formatStreams);
      if (muxed) {
        video.src = muxed.url;
      } else {
        const v = _sfPickAdaptive(data.adaptiveFormats, 'video/');
        const a = _sfPickAdaptive(data.adaptiveFormats, 'audio/');
        if (!v) throw new Error('no stream');
        video.src = v.url;
        if (audio && a) {
          audio.src = a.url;
          _sfSyncAudio(video, audio);
        }
      }
      // 速度・ミュートは切り替え状態を引き継ぐ（未操作時はミュート開始で
      // 自動再生ポリシー対策。音あり再生が拒否されたらミュートで再試行）
      sfApplySpeed();
      sfApplyMute();
      try {
        await video.play();
      } catch (_) {
        if (!video.muted) {
          video.muted = true;
          if (audio) audio.muted = true;
          await video.play().catch(() => {});
        }
      }
      if (audio && audio.getAttribute('src')) audio.play().catch(() => {});
    } catch (_e) {
      // 取得失敗時はスケルトンを消すだけ（メタ情報側の表示に任せる）
    } finally {
      if (gen === _sfGen && skeleton) skeleton.style.display = 'none';
    }
  }

  function renderOverlay(data, videoId) {
    const titleEl = document.getElementById('sfOverlayTitle');
    const metaEl = document.getElementById('sfOverlayMeta');
    const chLink = document.getElementById('sfChLink');
    const chAvatar = document.getElementById('sfChAvatar');
    const chName = document.getElementById('sfChName');
    if (titleEl) titleEl.textContent = data.title || '';
    document.title = (data.title ? data.title + ' - ' : '') + (window.__SITE_NAME__ || 'abehiroshi-cheap') + ' Shorts';
    const parts = [];
    if (data.viewCount) parts.push(formatViews(data.viewCount) + ' 回視聴');
    if (data.publishedText) parts.push(formatPublishedText(data.publishedText));
    if (metaEl) metaEl.textContent = parts.join(' · ');
    if (chLink && data.authorId) chLink.href = `/channel?id=${encodeURIComponent(data.authorId)}`;
    if (chName) chName.textContent = data.author || '';
    const thumb = getChannelIconUrl(data.authorThumbnails || []);
    if (thumb && chAvatar) { chAvatar.src = thumb; chAvatar.style.display = ''; }
    const watchBtn = document.getElementById('sfWatchBtn');
    const ytBtn = document.getElementById('sfYtBtn');
    if (watchBtn) watchBtn.href = `/watch?v=${videoId}`;
    if (ytBtn) ytBtn.href = `https://www.youtube.com/shorts/${videoId}`;
    sfUpdateSaveBtns();
    sfSaveResume();
    // ショート視聴履歴に保存
    if (typeof addShortsHistory === 'function') {
      addShortsHistory({
        videoId,
        title: data.title || '',
        author: data.author || '',
        authorId: data.authorId || '',
        authorThumbnails: data.authorThumbnails || [],
        videoThumbnails: data.videoThumbnails || [],
      });
    }
  }

  function updateNavBtns() {
    const prevBtn = document.getElementById('sfPrevBtn');
    const nextBtn = document.getElementById('sfNextBtn');
    if (prevBtn) prevBtn.disabled = queueIdx <= 0;
    const hasMoreFetchable = (channelMode && channelContinuation) ||
                             (searchMode && searchContinuation) ||
                             (searchMode && searchQueryStr && !searchExhausted);
    if (nextBtn) nextBtn.disabled = queueIdx >= queue.length - 1 && !hasMoreFetchable;
  }

  // ===== QUEUE / CHANNEL CONTEXT =====
  async function fetchChannelShortsPage(chId, continuation) {
    let url = `/api/channels/${encodeURIComponent(chId)}/shorts`;
    if (continuation) url += `?continuation=${encodeURIComponent(continuation)}`;
    return fetchMain(url);
  }

  async function buildChannelQueue(chId, startId) {
    try {
      const existing = new Set([startId]);
      let cont = null;
      let page = 0;
      const MAX_PAGES = 4;
      let foundStart = false;

      do {
        const data = await fetchChannelShortsPage(chId, cont);
        const vids = data.videos || data.shorts || [];
        cont = data.continuation || null;
        page++;

        const newItems = sfFilterNew(vids.filter(v => {
          if (!v.videoId || existing.has(v.videoId)) return false;
          existing.add(v.videoId);
          return true;
        }).map(v => ({ videoId: v.videoId, meta: v })), startId);

        if (newItems.length) {
          queue.push(...newItems);
          updateNavBtns();
        }

        if (!foundStart && vids.some(v => v.videoId === startId)) {
          foundStart = true;
          break;
        }
      } while (cont && page < MAX_PAGES);

      channelContinuation = cont;
      return queue.length > 1;
    } catch (_) {
      return false;
    }
  }

  async function fetchAndQueueMeta(idx) {
    const item = queue[idx];
    if (!item || item.meta) return;
    try {
      const data = await withRetry(() => fetchMain(`/api/videos/${item.videoId}`));
      queue[idx] = { ...item, meta: data };
      if (idx !== queueIdx && abeShortsIsBlockedChannel(data, sfBlockedChannels())) {
        queue.splice(idx, 1);
        if (idx < queueIdx) queueIdx--;
        updateNavBtns();
        return;
      }
      if (idx === queueIdx) renderOverlay(data, item.videoId);
    } catch (_) {}
  }

  async function prefetchMoreRecs(videoId, data) {
    if (isFetchingMore) return;
    isFetchingMore = true;
    try {
      const src = data || await fetchMain(`/api/videos/${videoId}`);
      const recs = (src.recommendedVideos || []).filter(v => isShortVideo(v));
      const existing = new Set(queue.map(q => q.videoId));
      const newItems = sfFilterNew(recs.filter(v => !existing.has(v.videoId)).slice(0, 12)
        .map(v => ({ videoId: v.videoId, meta: v })));
      if (newItems.length) { queue.push(...newItems); updateNavBtns(); }
    } catch (_) {}
    isFetchingMore = false;
  }

  async function prefetchMoreChannel() {
    if (!channelMode || !channelId || !channelContinuation || isFetchingMore) return;
    isFetchingMore = true;
    try {
      const data = await fetchChannelShortsPage(channelId, channelContinuation);
      const vids = data.videos || data.shorts || [];
      channelContinuation = data.continuation || null;
      const existing = new Set(queue.map(q => q.videoId));
      const newItems = sfFilterNew(vids.filter(v => v.videoId && !existing.has(v.videoId))
        .map(v => ({ videoId: v.videoId, meta: v })));
      if (newItems.length) { queue.push(...newItems); updateNavBtns(); }
    } catch (_) {}
    isFetchingMore = false;
  }

  async function fetchSearchShortsPage(q, continuation) {
    let url = `/api/search?q=${encodeURIComponent(q)}&type=video`;
    if (continuation) url += `&continuation=${encodeURIComponent(continuation)}`;
    return fetchMain(url);
  }

  async function fetchShortPage(searchQ, page) {
    try {
      const pageParam = page > 1 ? `&page=${page}` : '';
      const url = `/api/search?q=${encodeURIComponent(searchQ)}${pageParam}`;
      const raw = await fetchMain(url);
      const items = Array.isArray(raw) ? raw : (raw.results || []);
      return items.filter(v => v.type !== 'channel' && v.type !== 'playlist' && isShortVideo(v));
    } catch (_) {
      return [];
    }
  }

  async function buildSearchQueue(q, startId, preList) {
    try {
      searchQueryStr = q;
      searchShortPage1 = 1;
      searchShortPage2 = 0;
      if (preList && preList.length) {
        const existing = new Set();
        const items = preList.filter(id => {
          if (!id || existing.has(id)) return false;
          existing.add(id);
          return true;
        }).map(id => ({ videoId: id, meta: null }));
        const startIdx = items.findIndex(v => v.videoId === startId);
        if (startIdx >= 0) {
          queue = items;
          queueIdx = startIdx;
          updateNavBtns();
          return true;
        }
      }
      const data = await fetchSearchShortsPage(q, null);
      const results = data.results || [];
      const vids = results.filter(v => v.type !== 'channel' && v.type !== 'playlist' && isShortVideo(v));
      searchContinuation = data.continuation || null;
      const existing = new Set();
      const items = sfFilterNew(vids.filter(v => {
        if (!v.videoId || existing.has(v.videoId)) return false;
        existing.add(v.videoId);
        return true;
      }).map(v => ({ videoId: v.videoId, meta: v })), startId);
      if (!items.length) return false;
      const startIdx = items.findIndex(v => v.videoId === startId);
      if (startIdx >= 0) {
        queue = items;
        queueIdx = startIdx;
      } else {
        queue = [{ videoId: startId, meta: null }, ...items];
        queueIdx = 0;
      }
      updateNavBtns();
      return true;
    } catch (_) {
      return false;
    }
  }

  async function prefetchMoreSearch() {
    if (!searchMode || !searchQueryStr || isFetchingMore) return;
    isFetchingMore = true;
    try {
      const existing = new Set(queue.map(item => item.videoId));
      const tasks = [];

      searchShortPage1++;
      tasks.push(fetchShortPage(searchQueryStr + ' ショート', searchShortPage1));

      if (searchShortPage1 >= 3 || searchShortPage2 > 0) {
        searchShortPage2++;
        tasks.push(fetchShortPage(searchQueryStr + ' #shorts', searchShortPage2));
      }

      let anyNew = false;
      await Promise.all(tasks.map(p =>
        p.then(vids => {
          const newItems = sfFilterNew(vids.filter(v => v.videoId && !existing.has(v.videoId))
            .map(v => { existing.add(v.videoId); return { videoId: v.videoId, meta: v }; }));
          if (newItems.length) {
            anyNew = true;
            searchEmptyStreak = 0;
            queue.push(...newItems);
            updateNavBtns();
          }
        }).catch(() => {})
      ));

      if (!anyNew) {
        searchEmptyStreak++;
        if (searchEmptyStreak >= 2) searchExhausted = true;
        updateNavBtns();
      }
    } catch (_) {}
    isFetchingMore = false;
  }

  function navigateTo(idx) {
    if (idx < 0 || idx >= queue.length) return;
    queueIdx = idx;
    const item = queue[queueIdx];
    let url;
    if (channelMode && channelId) {
      url = `/shorts/${item.videoId}?channel=${encodeURIComponent(channelId)}`;
    } else if (searchMode && searchQueryStr) {
      url = `/shorts/${item.videoId}?q=${encodeURIComponent(searchQueryStr)}`;
    } else {
      url = `/shorts/${item.videoId}`;
    }
    history.pushState(null, '', url);
    loadPlayer(item.videoId);
    if (item.meta) {
      renderOverlay(item.meta, item.videoId);
    } else {
      const chName = document.getElementById('sfChName');
      if (chName) chName.textContent = '読み込み中...';
      const titleEl = document.getElementById('sfOverlayTitle');
      if (titleEl) titleEl.textContent = '';
      fetchAndQueueMeta(queueIdx);
    }
    updateNavBtns();
    sfUpdateSaveBtns();
    sfSaveResume();
    if (queueIdx >= queue.length - 3) {
      if (channelMode) prefetchMoreChannel();
      else if (searchMode) prefetchMoreSearch();
      else prefetchMoreRecs(item.videoId, item.meta);
    }
    closeSfComments();
  }

  // ===== SCROLL / SWIPE NAVIGATION =====
  function initScrollNav() {
    const root = document.getElementById('sfRoot');
    if (!root) return;

    // マウスホイール（デスクトップ）
    let wheelCooldown = false;
    root.addEventListener('wheel', e => {
      e.preventDefault();
      if (wheelCooldown) return;
      wheelCooldown = true;
      setTimeout(() => { wheelCooldown = false; }, 700);
      if (e.deltaY > 0) navigateTo(queueIdx + 1);
      else if (e.deltaY < 0) navigateTo(queueIdx - 1);
    }, { passive: false });

    // タッチスワイプ（モバイル）
    let touchStartY = null;
    root.addEventListener('touchstart', e => {
      touchStartY = e.touches[0].clientY;
    }, { passive: true });

    root.addEventListener('touchend', e => {
      if (touchStartY === null) return;
      const dy = touchStartY - e.changedTouches[0].clientY;
      touchStartY = null;
      if (Math.abs(dy) < 50) return;
      if (dy > 0) navigateTo(queueIdx + 1);
      else navigateTo(queueIdx - 1);
    }, { passive: true });
  }

  // ===== COMMENTS =====
  let sfCommentsContinuation = null;
  let sfCommentsLoading = false;
  let sfCommentsSortBy = 'top';
  let sfCommentsVideoId = null;

  function openSfComments(videoId) {
    const panel = document.getElementById('sfCommentsPanel');
    if (!panel) return;
    const btn = document.getElementById('sfCommentBtn');
    if (btn) btn.classList.add('active');
    panel.hidden = false;
    if (sfCommentsVideoId !== videoId) {
      sfCommentsVideoId = videoId;
      sfCommentsContinuation = null;
      loadSfComments(false);
    }
  }

  function closeSfComments() {
    const panel = document.getElementById('sfCommentsPanel');
    if (!panel) return;
    panel.hidden = true;
    const btn = document.getElementById('sfCommentBtn');
    if (btn) btn.classList.remove('active');
  }

  function toggleSfComments() {
    const panel = document.getElementById('sfCommentsPanel');
    if (!panel) return;
    if (panel.hidden) {
      const vid = queue[queueIdx]?.videoId;
      if (vid) openSfComments(vid);
    } else {
      closeSfComments();
    }
  }

  async function loadSfComments(append = false) {
    if (sfCommentsLoading) return;
    sfCommentsLoading = true;
    const list = document.getElementById('sfCpList');
    const moreWrap = document.getElementById('sfCpMore');
    const moreBtn = document.getElementById('sfCpMoreBtn');
    if (moreBtn) moreBtn.disabled = true;

    if (!append && list) {
      list.innerHTML = '<p style="color:#e2e8f0;font-size:.82rem;padding:0.75rem 0.25rem;opacity:0.7;">読み込み中...</p>';
    }

    try {
      let url = `/api/comments/${sfCommentsVideoId}?sort_by=${sfCommentsSortBy}`;
      if (append && sfCommentsContinuation) url += `&continuation=${encodeURIComponent(sfCommentsContinuation)}`;
      const data = await withRetry(() => fetchMain(url), 3);

      if (!append && list) list.innerHTML = '';

      const comments = Array.isArray(data.comments) ? data.comments : [];
      if (!append && !comments.length) {
        if (list) list.innerHTML = '<p style="color:#94a3b8;font-size:.82rem;padding:0.5rem 0.25rem;">コメントはありません。</p>';
      } else {
        if (list) {
          comments.forEach((c, idx) => {
            try {
              list.appendChild(createCommentItem(c, sfCommentsVideoId));
            } catch (itemErr) {
              console.error('createCommentItem[' + idx + '] error:', itemErr, c);
            }
          });
        }
      }
      sfCommentsContinuation = data.continuation || null;
      if (moreWrap) moreWrap.hidden = !sfCommentsContinuation;
      if (moreBtn) moreBtn.disabled = false;
    } catch (e) {
      console.error('sf comments error:', e);
      const msg = (e && (e.message || String(e))) || '不明なエラー';
      if (!append && list) list.innerHTML = '<p style="color:#f87171;font-size:.82rem;padding:0.5rem 0.25rem;">エラー: ' + escapeHtml(msg) + '</p>';
    }
    sfCommentsLoading = false;
  }

  function initSfComments() {
    try {
      const saved = localStorage.getItem('abeCommentSort');
      if (saved === 'top' || saved === 'new') {
        sfCommentsSortBy = saved;
        document.querySelectorAll('.sf-cp-sort-btn').forEach(b =>
          b.classList.toggle('active', b.dataset.sort === saved));
      }
    } catch (e) {}
    document.getElementById('sfCommentBtn')?.addEventListener('click', toggleSfComments);
    document.getElementById('sfCpClose')?.addEventListener('click', closeSfComments);
    document.getElementById('sfCpMoreBtn')?.addEventListener('click', () => loadSfComments(true));

    document.querySelectorAll('.sf-cp-sort-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.sf-cp-sort-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        sfCommentsSortBy = btn.dataset.sort || 'top';
        try { localStorage.setItem('abeCommentSort', sfCommentsSortBy); } catch (e) {}
        sfCommentsContinuation = null;
        loadSfComments(false);
      });
    });
  }

  // ===== INIT =====
  function initShortsPage() {
    const pathParts = window.location.pathname.split('/');
    const startId = pathParts[pathParts.length - 1];
    if (!startId) return;

    const urlParams = new URLSearchParams(window.location.search);
    channelId = urlParams.get('channel') || null;
    channelMode = !!channelId;
    const sqParam = urlParams.get('q') || null;
    const listParam = urlParams.get('list') || null;
    searchMode = !!sqParam;

    queue = [{ videoId: startId, meta: null }];
    queueIdx = 0;

    // v2.42 続きから: ライブラリの「続きから見る」から来たらキュー位置を復元
    if (urlParams.get('resume') === '1') {
      try {
        const entry = abeShortsParseResume(
          localStorage.getItem(ABE_SHORTS_RESUME_KEY), Date.now());
        if (entry && entry.videoId === startId && entry.queueIds.length > 1
            && !(typeof isSecretMode === 'function' && isSecretMode())) {
          queue = entry.queueIds.map(id => ({ videoId: id, meta: null }));
          queueIdx = entry.idx;
          channelMode = false;
          searchMode = false;
          resumeRestored = true;
        }
      } catch (_) {}
    }

    try {
      const homeQueueRaw = resumeRestored ? null : sessionStorage.getItem('chHomeShortQueue');
      if (homeQueueRaw) {
        sessionStorage.removeItem('chHomeShortQueue');
        const homeIds = JSON.parse(homeQueueRaw);
        if (Array.isArray(homeIds) && homeIds.length > 1) {
          const items = homeIds.map(id => ({ videoId: id, meta: null }));
          const startIdx = items.findIndex(v => v.videoId === startId);
          if (startIdx >= 0) {
            queue = items;
            queueIdx = startIdx;
            channelMode = false;
            searchMode = false;
          }
        }
      }
    } catch (_) {}

    // 初回のタップ／クリックでミュートを解除する（自動再生ポリシー対策）。
    // 明示的にミュートを選んだ後は勝手に解除しない。
    document.addEventListener('pointerdown', (e) => {
      if (sfUserMuted !== null) return;
      if (e.target && e.target.closest && e.target.closest('#sfMuteBtn')) return;
      sfUserMuted = false;
      sfApplyMute();
    });
    document.getElementById('sfPrevBtn')?.addEventListener('click', () => navigateTo(queueIdx - 1));
    document.getElementById('sfNextBtn')?.addEventListener('click', () => navigateTo(queueIdx + 1));
    document.addEventListener('keydown', e => {
      if (e.key === 'ArrowUp')   { e.preventDefault(); navigateTo(queueIdx - 1); }
      if (e.key === 'ArrowDown') { e.preventDefault(); navigateTo(queueIdx + 1); }
      if ((e.key === 'm' || e.key === 'M')
          && !(e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName || ''))) {
        const v = document.getElementById('sfVideo');
        sfUserMuted = !(v ? v.muted : true);
        sfApplyMute();
      }
    });

    initSfComments();
    initSfActions();
    initScrollNav();

    loadPlayer(startId);
    updateNavBtns();

    (async () => {
      let metaResult = null;
      try {
        metaResult = await withRetry(() => fetchMain(`/api/videos/${startId}`));
      } catch (_) {}

      if (metaResult) {
        const cur = queue.findIndex(q => q.videoId === startId);
        if (cur >= 0) queue[cur].meta = metaResult;
        renderOverlay(metaResult, startId);
      }

      if (resumeRestored) {
        if (queueIdx >= queue.length - 3 && metaResult) prefetchMoreRecs(startId, metaResult);
        updateNavBtns();
        return;
      }

      if (channelMode && channelId) {
        const ok = await buildChannelQueue(channelId, startId);
        if (!ok) {
          channelMode = false;
          if (metaResult) prefetchMoreRecs(startId, metaResult);
        }
      } else if (searchMode && sqParam) {
        const preList = listParam ? listParam.split(',').filter(Boolean) : null;
        const ok = await buildSearchQueue(sqParam, startId, preList);
        if (!ok) {
          searchMode = false;
          if (metaResult) prefetchMoreRecs(startId, metaResult);
        } else if (queueIdx >= queue.length - 3) {
          prefetchMoreSearch();
        }
      } else if (metaResult) {
        // リストも検索クエリもない場合 → タイトルで検索してショートリストを構築
        const titleQ = (metaResult.title || '').trim();
        if (titleQ) {
          searchMode = true;
          const ok = await buildSearchQueue(titleQ, startId, null);
          if (!ok) {
            searchMode = false;
            searchQueryStr = null;
            prefetchMoreRecs(startId, metaResult);
          } else if (queueIdx >= queue.length - 3) {
            prefetchMoreSearch();
          }
        } else {
          prefetchMoreRecs(startId, metaResult);
        }
      }

      updateNavBtns();
    })();
  }
})();
