function createVideoCard(video, { forceShorts = false } = {}) {
  if (window.AbeBlocker && AbeBlocker.isBlocked(video)) return AbeBlocker.hiddenCard();
  const hasVideoId = !!video.videoId;
  const thumb = hasVideoId ? getThumbnailUrl(video.videoId) : null;
  const duration = formatDuration(video.lengthSeconds);
  const views = formatViews(video.viewCount);
  const channelIcon = getChannelIconUrl(video.authorThumbnails);
  // v1.62: 検索結果に含まれるアイコンを記憶しておく（後で使い回すため）。
  if (video.authorId && video.authorThumbnails) rememberChannelIcon(video.authorId, video.authorThumbnails);

  const isShort = forceShorts || isShortVideo(video);

  const el = hasVideoId ? document.createElement('a') : document.createElement('div');
  el.className = 'video-card' + (hasVideoId ? '' : ' video-card--no-id');
  if (hasVideoId) {
    el.href = isShort ? `/shorts/${video.videoId}` : `/watch?v=${video.videoId}`;
  }

  const badges = [];
  const isLive = video.liveNow || video.publishedText === '0 seconds ago';
  if (isLive) badges.push('<span class="badge-live">LIVE</span>');
  if (isShort && !isLive) badges.push('<span class="badge-shorts">Shorts</span>');
  if (video.is4k) badges.push('<span class="badge-tag">4K</span>');
  if (video.isVr360) badges.push('<span class="badge-tag">360°</span>');
  if (video.hasCaptions) badges.push('<span class="badge-tag">CC</span>');

  const channelUrl = video.authorId ? `/channel?id=${encodeURIComponent(video.authorId)}` : null;

  el.innerHTML = `
    <div class="thumb-wrap">
      ${thumb
        ? `<img class="thumb-img" src="${thumb}" alt="${escapeHtml(video.title)}" loading="lazy" decoding="async" onload="this.classList.add('loaded')" onerror="this.onerror=null;this.src='https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg'" />`
        : `<div class="thumb-img thumb-placeholder"><span class="thumb-placeholder-icon">▶</span></div>`
      }
      ${duration ? `<span class="duration-badge">${duration}</span>` : ''}
      ${badges.length ? `<div class="thumb-badges">${badges.join('')}</div>` : ''}
      ${hasVideoId && !isShort ? '<button type="button" class="card-wl-btn card-queue-btn" aria-label="キューに追加" title="キューに追加"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="16" height="16"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg></button>' : ''}
      ${hasVideoId && !isShort ? '<button type="button" class="card-wl-btn" aria-label="あとで見る" title="あとで見る"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="16" height="16"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg></button>' : ''}
    </div>
    <div class="card-info">
      <div class="card-title">${escapeHtml(video.title)}</div>
      <div class="card-meta">
        <div class="card-channel-row">
          ${channelIcon
            ? `<img class="channel-icon" src="${channelIcon}" alt="${escapeHtml(video.author)}" loading="lazy" />`
            : `<div class="channel-icon-placeholder"></div>`
          }
          ${channelUrl
            ? `<a class="card-channel card-channel-link" href="${channelUrl}" onclick="event.stopPropagation()">${escapeHtml(video.author || '')}</a>`
            : `<span class="card-channel">${escapeHtml(video.author || '')}</span>`
          }
        </div>
        <div class="card-stats">
          ${views ? `<span>${views}</span>` : ''}
          ${video.publishedText ? `<span>${escapeHtml(formatPublishedText(video.publishedText))}</span>` : ''}
        </div>
      </div>
    </div>
  `;

  // v2.24: あとで見る（時計ボタン）と視聴進捗バー
  /* キューボタンも card-wl-btn を持つため、時計ボタンだけを指す（v2.44修正） */
  const wlBtn = el.querySelector('.card-wl-btn:not(.card-queue-btn)');
  if (wlBtn && typeof toggleWatchLater === 'function') {
    const paintWl = () => {
      const on = isWatchLater(video.videoId);
      wlBtn.classList.toggle('active', on);
      wlBtn.title = on ? 'あとで見るから削除' : 'あとで見る';
      wlBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    paintWl();
    wlBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleWatchLater({
        videoId: video.videoId, title: video.title || '',
        author: video.author || '', authorId: video.authorId || '',
        authorThumbnails: video.authorThumbnails || null,
        lengthSeconds: video.lengthSeconds || 0,
        videoThumbnails: video.videoThumbnails || null,
        viewCount: video.viewCount || 0,
        publishedText: video.publishedText || '',
      });
      paintWl();
      document.dispatchEvent(new CustomEvent('abe:watchlater-changed',
        { detail: { videoId: video.videoId } }));
    });
  }
  // v2.25: 再生キュー（カードのリストボタン。もう一度押すと外す）
  const qBtn = el.querySelector('.card-queue-btn');
  if (qBtn && typeof addToPlayQueue === 'function') {
    const paintQ = () => {
      const on = isInPlayQueue(video.videoId);
      qBtn.classList.toggle('active', on);
      qBtn.title = on ? 'キューから外す' : 'キューに追加';
      qBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    paintQ();
    qBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isInPlayQueue(video.videoId)) removeFromPlayQueue(video.videoId);
      else addToPlayQueue({ videoId: video.videoId, title: video.title || '',
        author: video.author || '', lengthSeconds: video.lengthSeconds || 0 });
      paintQ();
    });
  }
  if (hasVideoId && !isShort && typeof getSavedPosition === 'function'
      && Number(video.lengthSeconds) > 0) {
    const pos = getSavedPosition(video.videoId);
    const len = Number(video.lengthSeconds);
    if (pos > 5 && pos < len - 10) {
      const bar = document.createElement('div');
      bar.className = 'card-progress';
      bar.innerHTML = `<span style="width:${Math.min(100, Math.round(pos / len * 100))}%"></span>`;
      const tw = el.querySelector('.thumb-wrap');
      if (tw) tw.appendChild(bar);
    }
  }

  if (channelUrl) {
    const iconEl = el.querySelector('.channel-icon, .channel-icon-placeholder');
    if (iconEl) {
      iconEl.style.cursor = 'pointer';
      iconEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.location.href = channelUrl;
      });
    }
  }

  return el;
}

function createChannelCard(item) {
  if (window.AbeBlocker && AbeBlocker.isBlocked(item)) return AbeBlocker.hiddenCard();
  const icon = getChannelIconUrl(item.authorThumbnails);
  // v1.62: チャンネル検索結果のアイコンも記憶しておく。
  if (item.authorId && item.authorThumbnails) rememberChannelIcon(item.authorId, item.authorThumbnails);
  const subs = formatSubs(item.subCount);

  const a = document.createElement('a');
  a.className = 'channel-card';
  a.href = item.authorId ? `/channel?id=${encodeURIComponent(item.authorId)}` : `https://www.youtube.com/channel/${item.authorId}`;

  a.innerHTML = `
    <div class="channel-card-inner">
      ${icon
        ? `<img class="channel-card-icon" src="${icon}" alt="${escapeHtml(item.author)}" loading="lazy" onload="this.classList.add('loaded')" />`
        : `<div class="channel-card-icon-placeholder"></div>`
      }
      <div class="channel-card-info">
        <div class="channel-card-name">
          ${escapeHtml(item.author || '')}
          ${item.authorVerified ? '<span class="verified-badge" title="認証済み">✓</span>' : ''}
        </div>
        ${subs ? `<div class="channel-card-subs">登録者 ${subs}</div>` : ''}
        ${item.description ? `<div class="channel-card-desc">${escapeHtml(item.description)}</div>` : ''}
      </div>
    </div>
  `;
  return a;
}

function createPlaylistCard(item) {
  const thumb = item.playlistThumbnail
    ? wsrv(item.playlistThumbnail, 480)
    : (item.videos && item.videos[0]?.videoId ? getThumbnailUrl(item.videos[0].videoId) : '');
  // v1.68: サムネイル取得に失敗したときの予備（先頭動画の直接URL）。
  const firstVid = (item.videos && item.videos[0]?.videoId) || '';
  const thumbFallback = firstVid
    ? ` onerror="this.onerror=null;this.src='https://i.ytimg.com/vi/${firstVid}/hqdefault.jpg'"`
    : '';

  const isMix = item.playlistId && item.playlistId.startsWith('RD');
  const a = document.createElement('a');
  a.className = 'video-card';
  a.href = isMix
    ? `/mix?id=${encodeURIComponent(item.playlistId)}`
    : `/playlist?list=${encodeURIComponent(item.playlistId)}`;

  a.innerHTML = `
    <div class="thumb-wrap playlist-thumb-wrap">
      ${thumb ? `<img class="thumb-img" src="${thumb}" alt="${escapeHtml(item.title)}" loading="lazy" decoding="async" onload="this.classList.add('loaded')"${thumbFallback} />` : ''}
      <div class="playlist-count-badge">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
        ${item.videoCount != null ? item.videoCount + '本' : '再生リスト'}
      </div>
    </div>
    <div class="card-info">
      <div class="card-title">${escapeHtml(item.title)}</div>
      <div class="card-meta">
        <div class="card-channel-row">
          <div class="channel-icon-placeholder"></div>
          <span class="card-channel">${escapeHtml(item.author || '')}</span>
        </div>
      </div>
    </div>
  `;
  return a;
}

function createResultCard(item) {
  switch (item.type) {
    case 'channel': return createChannelCard(item);
    case 'playlist': return createPlaylistCard(item);
    default: {
      if (isShortVideo(item)) return createShortsCard(item);
      return createVideoCard(item);
    }
  }
}

function createShortsCard(video, { channelId = null, searchQuery = null, shortsList = null } = {}) {
  if (window.AbeBlocker && AbeBlocker.isBlocked(video)) return AbeBlocker.hiddenCard();
  const a = document.createElement('a');
  a.className = 'short-card';
  const base = `/shorts/${video.videoId}`;
  let href = base;
  if (channelId) {
    href = `${base}?channel=${encodeURIComponent(channelId)}`;
  } else if (searchQuery) {
    const p = new URLSearchParams({ q: searchQuery });
    if (shortsList) p.set('list', shortsList);
    href = `${base}?${p}`;
  }
  a.href = href;
  const oarThumb = wsrv(`https://i.ytimg.com/vi/${video.videoId}/oar2.jpg`, 480);
  // Worker 経由のサムネイルが取れないときの予備は、元画像（ytimg）へ直接行く。
  const hqDirect = `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`;
  const duration = formatDuration(video.lengthSeconds);
  const views = formatViews(video.viewCount);
  a.innerHTML = `
    <div class="short-card-thumb">
      <img src="${oarThumb}" alt="${escapeHtml(video.title || '')}" loading="lazy" decoding="async"
        onload="this.classList.add('loaded')"
        onerror="this.onerror=null;this.src='${hqDirect}'" />
      ${duration ? `<span class="short-card-dur">${duration}</span>` : ''}
    </div>
    <div class="short-card-title">${escapeHtml(video.title || '')}</div>
    ${views ? `<div class="short-card-views">${views} 回視聴</div>` : ''}
  `;
  return a;
}

function updateShortsShelfSources(shelfEl, sources) {
  const sourcesEl = shelfEl.querySelector('.shorts-shelf-sources');
  if (!sourcesEl) return;
  const SOURCE_LABELS = {
    choco: '自前API',
    xeroxyt: 'Xeroxyt',
    cse: 'CSE',
    invidious: 'Invidious',
    innertube: 'InnerTube',
  };
  sourcesEl.innerHTML = sources.map(s =>
    `<span class="shorts-source-badge shorts-source-${s}">${SOURCE_LABELS[s] || s}</span>`
  ).join('');
}

function createShortsShelf(shorts, { searchQuery = null, loading = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'shorts-shelf';
  const header = document.createElement('div');
  header.className = 'shorts-shelf-header';
  header.innerHTML = `
    <div class="shorts-shelf-icon">
      <svg viewBox="0 0 24 24"><path d="M9 8l6 4-6 4V8z"/></svg>
    </div>
    <span class="shorts-shelf-title">ショート</span>
    <span class="shorts-shelf-count"${loading || !shorts.length ? ' hidden' : ''}>${shorts.length ? shorts.length + '件' : ''}</span>
    <span class="shorts-shelf-sources"></span>
  `;
  const scroll = document.createElement('div');
  scroll.className = 'shorts-shelf-scroll';
  const shortsList = searchQuery ? shorts.map(v => v.videoId).join(',') : null;
  shorts.forEach(v => scroll.appendChild(createShortsCard(v, { searchQuery, shortsList })));
  wrap.appendChild(header);
  wrap.appendChild(scroll);
  return wrap;
}

function appendShortsToShelf(shelfEl, newShorts, allShorts, searchQuery) {
  if (!shelfEl) return;
  const scroll = shelfEl.querySelector('.shorts-shelf-scroll');
  const countEl = shelfEl.querySelector('.shorts-shelf-count');
  if (!scroll) return;
  const spinner = shelfEl.querySelector('.shorts-shelf-spinner');
  if (spinner) spinner.remove();
  const shortsList = searchQuery ? allShorts.map(v => v.videoId).join(',') : null;
  newShorts.forEach(v => scroll.appendChild(createShortsCard(v, { searchQuery, shortsList })));
  if (countEl) { countEl.textContent = `${allShorts.length}件`; countEl.hidden = false; }
}

function createSkeletonCard() {
  const div = document.createElement('div');
  div.className = 'skeleton-card';
  div.innerHTML = `
    <div class="skeleton-thumb"></div>
    <div class="skeleton-info">
      <div class="skeleton-line skeleton-title"></div>
      <div class="skeleton-line skeleton-title-short"></div>
      <div class="skeleton-channel-row">
        <div class="skeleton-avatar"></div>
        <div class="skeleton-line skeleton-channel"></div>
      </div>
      <div class="skeleton-line skeleton-views"></div>
    </div>
  `;
  return div;
}

const channelAvatarCache = new Map();
const playlistAuthorCache = new Map();

// v1.62: 取得済みのチャンネルアイコンURLを端末に記憶し、ブロック時や
// 従来経路でも使い回す。生のURL（ggpht等）をそのまま覚え、Worker 経由の
// wsrv URLにはしない（Worker がブロックされても表示できるように）。
// 上限200件・古いものから消す・30日で失効。
const CH_ICON_MEM_KEY = 'chocotube_channel_icons';
const CH_ICON_MEM_MAX = 200;
const CH_ICON_MEM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function _loadChannelIconMemory() {
  try {
    const raw = JSON.parse(localStorage.getItem(CH_ICON_MEM_KEY) || '{}');
    return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  } catch { return {}; }
}

function rememberChannelIcon(channelId, thumbs) {
  if (!channelId || !thumbs || !thumbs.length) return;
  const small = thumbs.find(t => t.width <= 48) || thumbs[0];
  const url = small && small.url;
  if (!url) return;
  try {
    const mem = _loadChannelIconMemory();
    mem[channelId] = { url, t: Date.now() };
    const keys = Object.keys(mem);
    if (keys.length > CH_ICON_MEM_MAX) {
      keys.sort((a, b) => (mem[a].t || 0) - (mem[b].t || 0));
      for (const k of keys.slice(0, keys.length - CH_ICON_MEM_MAX)) delete mem[k];
    }
    localStorage.setItem(CH_ICON_MEM_KEY, JSON.stringify(mem));
  } catch {}
}

function getRememberedChannelIcon(channelId) {
  if (!channelId) return '';
  try {
    const mem = _loadChannelIconMemory();
    const e = mem[channelId];
    if (!e || !e.url) return '';
    if (Date.now() - (e.t || 0) > CH_ICON_MEM_TTL_MS) return '';
    return e.url;
  } catch { return ''; }
}

async function fetchChannelAvatar(channelId) {
  if (channelAvatarCache.has(channelId)) return channelAvatarCache.get(channelId);
  try {
    const data = await fetchMain(`/api/channels/${encodeURIComponent(channelId)}`);
    const thumbs = data.authorThumbnails || null;
    if (thumbs) {
      channelAvatarCache.set(channelId, thumbs);
      rememberChannelIcon(channelId, thumbs);
    }
    return thumbs;
  } catch {
    return null;
  }
}

async function fetchPlaylistAuthorThumbs(playlistId) {
  if (playlistAuthorCache.has(playlistId)) return playlistAuthorCache.get(playlistId);
  try {
    const data = await fetchMain(`/api/playlists/${encodeURIComponent(playlistId)}`);
    const result = { thumbs: data.authorThumbnails || null, authorId: data.authorId || null };
    if (result.thumbs || result.authorId) playlistAuthorCache.set(playlistId, result);
    return result;
  } catch {
    return null;
  }
}

function applyIconToPlaceholder(placeholder, thumbs, authorId, directUrl) {
  // v1.62: directUrl があれば生URLをそのまま使う（Worker 経由にしない）。
  const iconUrl = directUrl || getChannelIconUrl(thumbs);
  if (!iconUrl || !placeholder.isConnected) return;
  const img = document.createElement('img');
  img.className = 'channel-icon';
  img.src = iconUrl;
  img.alt = '';
  img.loading = 'lazy';
  img.onload = () => img.classList.add('loaded');
  if (authorId) {
    img.style.cursor = 'pointer';
    img.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.location.href = `/channel?id=${encodeURIComponent(authorId)}`;
    });
  }
  placeholder.replaceWith(img);
}

async function fillMissingIcons(items) {
  const channelItems = items.filter(i => i.authorId);
  const playlistItems = items.filter(i => !i.authorId && i.playlistId);

  // authorId がある場合は並列で即フェッチ（プレイリストページの動画アイコン等）
  if (channelItems.length > 0) {
    const uniqueIds = [...new Set(channelItems.map(i => i.authorId))];
    const results = await Promise.all(uniqueIds.map(id => fetchChannelAvatar(id).then(t => [id, t])));
    const thumbMap = new Map(results);
    channelItems.forEach(({ card, authorId }) => {
      const placeholder = card.querySelector('.channel-icon-placeholder');
      if (!placeholder) return;
      const thumbs = thumbMap.get(authorId);
      if (thumbs) {
        applyIconToPlaceholder(placeholder, thumbs, authorId);
      } else {
        // v1.62: 取得に失敗したら記憶しておいたアイコンを使い回す。
        const remembered = getRememberedChannelIcon(authorId);
        if (remembered) applyIconToPlaceholder(placeholder, null, authorId, remembered);
      }
    });
  }

  // playlistId しかない場合は IntersectionObserver で表示時にだけフェッチ
  if (playlistItems.length > 0) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const placeholder = entry.target;
        const playlistId = placeholder.dataset.fillPlaylistId;
        if (!playlistId) return;
        observer.unobserve(placeholder);
        delete placeholder.dataset.fillPlaylistId;
        fetchPlaylistAuthorThumbs(playlistId).then(r => {
          if (r && r.thumbs) applyIconToPlaceholder(placeholder, r.thumbs, r.authorId);
        });
      });
    }, { rootMargin: '100px' });

    playlistItems.forEach(({ card, playlistId }) => {
      const placeholder = card.querySelector('.channel-icon-placeholder');
      if (!placeholder) return;
      placeholder.dataset.fillPlaylistId = playlistId;
      observer.observe(placeholder);
    });
  }
}

async function withRetry(fn, maxRetries = Infinity, baseDelay = 1500, maxDelay = 15000) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (e) {
      attempt++;
      if (maxRetries !== Infinity && attempt >= maxRetries) throw e;
      const delay = Math.min(baseDelay * Math.pow(1.5, attempt - 1), maxDelay);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

// ストリーム取得が同じ動画で何度も連続失敗する場合（502等でバックエンドが不安定な時）は、
// 一定回数リトライしたところでタブを強制的に再読み込みする。再読み込み後も失敗し続ける
// 無限ループを避けるため、同一動画での自動リロード回数には上限を設ける。
async function withRetryOrReload(videoId, fn, {
  maxAttemptsBeforeReload = 5,
  maxAutoReloads = 3,
  baseDelay = 1500,
  maxDelay = 15000,
} = {}) {
  const reloadKey = 'chocoStreamReloadCount:' + videoId;
  let attempt = 0;
  while (true) {
    try {
      const result = await fn();
      sessionStorage.removeItem(reloadKey);
      return result;
    } catch (e) {
      attempt++;
      if (attempt >= maxAttemptsBeforeReload) {
        const reloadCount = parseInt(sessionStorage.getItem(reloadKey) || '0', 10);
        if (reloadCount < maxAutoReloads) {
          sessionStorage.setItem(reloadKey, String(reloadCount + 1));
          console.error(`[watch] ストリーム取得が${attempt}回連続で失敗したためタブを再読み込みします (${reloadCount + 1}/${maxAutoReloads})`, e);
          location.reload();
          await new Promise(() => {}); // リロードされるまで以降の処理を止める
        }
        throw e; // 自動リロードの上限に達した場合は諦めて呼び出し元にエラーを渡す
      }
      const delay = Math.min(baseDelay * Math.pow(1.5, attempt - 1), maxDelay);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

async function fetchMain(apiPath) {
  const url = '/proxy/main' + apiPath;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (attempt < 1 && (e.name === 'TimeoutError' || e.name === 'TypeError')) continue;
      throw e;
    }
  }
  throw lastErr;
}

// v2.06: コメント返信展開＋長文折りたたみ（watch/shorts共通）
function commentReplyInfo(c) {
  const r = (c && c.replies && typeof c.replies === 'object') ? c.replies : null;
  const count = Number((r && r.replyCount) ?? (c && c.replyCount) ?? 0) || 0;
  const continuation = (r && r.continuation) || (c && c.replyContinuation) || null;
  return { count, continuation };
}
function isLongComment(text) {
  const t = String(text || '');
  return t.length > 500 || t.split('\n').length > 8;
}
function attachCommentExtras(div, c, videoId) {
  const body = div.querySelector('.comment-body');
  if (!body) return;
  const textEl = body.querySelector('.comment-text');
  if (textEl && isLongComment(c && c.content)) {
    textEl.classList.add('comment-collapsed');
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'comment-more-btn'; btn.textContent = '続きを読む';
    btn.addEventListener('click', () => {
      const collapsed = textEl.classList.toggle('comment-collapsed');
      btn.textContent = collapsed ? '続きを読む' : '折りたたむ';
    });
    textEl.after(btn);
  }
  const info = commentReplyInfo(c);
  const span = body.querySelector('.comment-replies');
  if (!info.count || !info.continuation || !videoId || !span) return;
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.className = 'comment-replies-btn';
  toggle.textContent = `返信 ${info.count.toLocaleString()}件を表示`;
  span.replaceWith(toggle);
  const box = document.createElement('div');
  box.className = 'comment-replies-box'; box.hidden = true;
  body.appendChild(box);
  let loaded = false, loading = false, nextCont = info.continuation;
  async function loadReplies() {
    if (loading || !nextCont) return;
    loading = true; toggle.disabled = true;
    const prev = toggle.textContent; toggle.textContent = '返信を読み込み中…';
    try {
      const url = `/api/comments/${encodeURIComponent(videoId)}?continuation=${encodeURIComponent(nextCont)}`;
      const data = await withRetry(() => fetchMain(url), 2);
      (Array.isArray(data.comments) ? data.comments : []).forEach(r => {
        const item = createCommentItem(r, null);
        item.classList.add('is-reply');
        box.appendChild(item);
      });
      nextCont = data.continuation || null;
      loaded = true; box.hidden = false;
      toggle.textContent = nextCont ? '返信をさらに表示' : '返信を隠す';
      if (!box.children.length) toggle.textContent = '返信はありませんでした';
    } catch (e) {
      toggle.textContent = '返信の取得に失敗しました（タップで再試行）';
      console.error('replies error:', e);
    }
    loading = false; toggle.disabled = false;
  }
  toggle.addEventListener('click', () => {
    if (loaded && !nextCont) {
      box.hidden = !box.hidden;
      toggle.textContent = box.hidden ? `返信 ${info.count.toLocaleString()}件を表示` : '返信を隠す';
      return;
    }
    if (loaded && nextCont && !box.hidden && toggle.dataset.more !== '1') {
      // 「さらに表示」1回目はそのまま追加取得する
    }
    loadReplies();
  });
}
function createCommentItem(c, videoId) {
  const div = document.createElement('div');
  div.className = 'comment-item';
  div.dataset.searchText = `${c.author || ''} ${c.content || ''}`.toLowerCase();

  const authorHref = c.authorId ? `/channel?id=${encodeURIComponent(c.authorId)}` : null;
  const thumbs = c.authorThumbnails;
  const iconUrl = thumbs && thumbs.length
    ? wsrv(thumbs[thumbs.length - 1].url || thumbs[0].url, 72)
    : '';

  const likesHtml = c.likeCount
    ? `<span class="comment-likes">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14z"/><path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>
        ${c.likeCount.toLocaleString()}
       </span>`
    : '';

  const _ri = commentReplyInfo(c);
  const repliesHtml = _ri.count
    ? `<span class="comment-replies">返信 ${_ri.count.toLocaleString()}</span>`
    : '';

  div.innerHTML = `
    <div class="comment-avatar-wrap">
      ${iconUrl
        ? `<img class="comment-avatar" src="${iconUrl}" alt="${escapeHtml(c.author || '')}" loading="lazy" onload="this.classList.add('loaded')" />`
        : `<div class="comment-avatar-placeholder"></div>`
      }
    </div>
    <div class="comment-body">
      <div class="comment-header">
        ${authorHref
          ? `<a class="comment-author${c.authorVerified ? ' verified' : ''}" href="${authorHref}">${escapeHtml(c.author || '')}</a>`
          : `<span class="comment-author${c.authorVerified ? ' verified' : ''}">${escapeHtml(c.author || '')}</span>`
        }
        ${c.publishedText ? `<span class="comment-date">${escapeHtml(formatPublishedText(c.publishedText))}</span>` : ''}
        ${c.isPinned ? `<span class="comment-pinned">📌 固定</span>` : ''}
      </div>
      <div class="comment-text">${typeof abeCommentFormatHtml === 'function'
        ? abeCommentFormatHtml(c.content || '', { timestamps: false, br: false })
        : escapeHtml(c.content || '')}</div>
      <div class="comment-footer">${likesHtml}${repliesHtml}</div>
    </div>
  `;
  attachCommentExtras(div, c, videoId);
  return div;
}

function combineAbortSignals(extraSignal, timeoutMs) {
  // v1.59: 外部の中断信号（レースの負け経路中断用）と自前のタイムアウトを
  // 合わせる。AbortSignal.any がない古いブラウザではタイムアウトのみ。
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!extraSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([extraSignal, timeoutSignal]);
  return timeoutSignal;
}

// ストリームデータが実際に再生できる形かどうか（v1.48）。
// 統合形式（formatStreams）に URL があるか、映像/音声の adaptive が
// 両方 URL 付きで揃っていれば再生可能（後者は HQ モードで再生する）。
// URL の無い形式だけのデータをレースの「勝者」にすると、プレイヤーが
// 『ストリームURLなし』の終端エラーを出して止まってしまうため、
// 取得元の成功判定はこの関数で統一する。
function isPlayableStreamData(data) {
  if (!data) return false;
  const fs = data.formatStreams || [];
  if (fs.some(f => f && f.url)) return true;
  const af = data.adaptiveFormats || [];
  const hasVideo = af.some(f => f && f.url && f.type && f.type.startsWith('video/'));
  const hasAudio = af.some(f => f && f.url && f.type && f.type.startsWith('audio/'));
  return hasVideo && hasAudio;
}

async function fetchStream(apiPath, extraSignal) {
  const url = '/proxy/stream' + apiPath;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: combineAbortSignals(extraSignal, 20000) });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      const instanceUrl = res.headers.get('X-Instance-Used') || null;
      return { data, instanceUrl };
    } catch (e) {
      lastErr = e;
      if (attempt < 1 && (e.name === 'TimeoutError' || e.name === 'TypeError')) continue;
      throw e;
    }
  }
  throw lastErr;
}

// v2.61: RapidAPI を削除し、Acethinker / Freemake を個別取得元にした。
async function fetchNamedStream(name, videoId, extraSignal) {
  const url = `/api/${name}stream/${encodeURIComponent(videoId)}`;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: combineAbortSignals(extraSignal, 18000) });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!data.formatStreams && !data.adaptiveFormats) throw new Error('no stream data');
      return { data, instanceUrl: name };
    } catch (e) {
      lastErr = e;
      if (attempt < 1 && (e.name === 'TimeoutError' || e.name === 'TypeError')) continue;
      throw e;
    }
  }
  throw lastErr;
}

async function fetchAcethinkerStream(videoId, extraSignal) {
  return fetchNamedStream('acethinker', videoId, extraSignal);
}

async function fetchFreemakeStream(videoId, extraSignal) {
  return fetchNamedStream('freemake', videoId, extraSignal);
}

// v2.62: 追加取得元（Cobalt / Prince / DavidCyril / Prexzy / Piped）
async function fetchCobaltStream(videoId, extraSignal) {
  return fetchNamedStream('cobalt', videoId, extraSignal);
}

async function fetchPrinceStream(videoId, extraSignal) {
  return fetchNamedStream('prince', videoId, extraSignal);
}

async function fetchDavidcyrilStream(videoId, extraSignal) {
  return fetchNamedStream('davidcyril', videoId, extraSignal);
}

async function fetchPrexzyStream(videoId, extraSignal) {
  return fetchNamedStream('prexzy', videoId, extraSignal);
}

async function fetchPipedStream(videoId, extraSignal) {
  return fetchNamedStream('piped', videoId, extraSignal);
}

// TypeType（2026-12-20追加）: ジョブ生成方式で720pセットを返す。
async function fetchTypetypeStream(videoId, extraSignal) {
  return fetchNamedStream('typetype', videoId, extraSignal);
}

async function fetchSiaStream(videoId, extraSignal) {
  const url = `/api/siastream/${encodeURIComponent(videoId)}`;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: combineAbortSignals(extraSignal, 18000) });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!data.formatStreams && !data.adaptiveFormats) throw new Error('no stream data');
      return { data, instanceUrl: 'sia' };
    } catch (e) {
      lastErr = e;
      if (attempt < 1 && (e.name === 'TimeoutError' || e.name === 'TypeError')) continue;
      throw e;
    }
  }
  throw lastErr;
}

function copyText(text) {
  return navigator.clipboard.writeText(text).catch(() => {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); document.body.removeChild(ta);
  });
}

function setupSharePanel(btnEl, panelEl, getInfo) {
  if (!btnEl || !panelEl) return;
  const nativeItem = panelEl.querySelector('[data-action="native"]');
  if (nativeItem && !navigator.share) nativeItem.hidden = true;

  btnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = !panelEl.hidden;
    document.querySelectorAll('.share-panel').forEach(p => { p.hidden = true; });
    if (isOpen) return;
    const info = getInfo();

    panelEl.querySelector('[data-action="copy-id"]').onclick = () => {
      copyText(info.videoId);
      showCopyToast('動画IDをコピーしました');
      panelEl.hidden = true;
    };
    panelEl.querySelector('[data-action="copy-yt"]').onclick = () => {
      copyText(info.ytUrl);
      showCopyToast('YouTube URLをコピーしました');
      panelEl.hidden = true;
    };
    panelEl.querySelector('[data-action="copy-app"]').onclick = () => {
      copyText(info.appUrl);
      showCopyToast('URLをコピーしました');
      panelEl.hidden = true;
    };
    /* v2.22 現在時刻付きURL（対応していない画面では項目を隠す） */
    const appTItem = panelEl.querySelector('[data-action="copy-app-t"]');
    if (appTItem) {
      appTItem.hidden = !info.appUrlT;
      appTItem.onclick = () => {
        copyText(info.appUrlT);
        showCopyToast('現在の時刻から開くURLをコピーしました');
        panelEl.hidden = true;
      };
    }
    if (nativeItem && navigator.share) {
      nativeItem.onclick = () => {
        navigator.share({ title: info.title || '', url: info.appUrl }).catch(() => {});
        panelEl.hidden = true;
      };
    }
    panelEl.hidden = false;
  });

  document.addEventListener('click', (e) => {
    if (!btnEl.contains(e.target) && !panelEl.contains(e.target)) {
      panelEl.hidden = true;
    }
  });
}

function showCopyToast(msg = 'URLをコピーしました') {
  let toast = document.getElementById('_copyToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = '_copyToast';
    toast.className = 'copy-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');
    document.body.appendChild(toast);
  }
  toast.textContent = '';
  toast.classList.add('copy-toast-show');
  requestAnimationFrame(() => { toast.textContent = msg; });
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove('copy-toast-show'), 2000);
}

function buildSearchUrl(params) {
  const url = new URL('/search', location.origin);
  if (typeof getSettings === 'function') {
    const s = getSettings();
    if (s.searchSort && s.searchSort !== 'relevance') url.searchParams.set('sort_by', s.searchSort);
    if (s.searchDate)                                  url.searchParams.set('date', s.searchDate);
    if (s.searchDuration)                              url.searchParams.set('duration', s.searchDuration);
    if (s.searchType && s.searchType !== 'all')        url.searchParams.set('type', s.searchType);
    if (s.searchFeatures)                              url.searchParams.set('features', s.searchFeatures);
    if (s.searchRegion && s.searchRegion !== 'JP')     url.searchParams.set('region', s.searchRegion);
  }
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  });
  return url.toString();
}

