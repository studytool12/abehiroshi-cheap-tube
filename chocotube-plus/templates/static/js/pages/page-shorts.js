;(() => {
  if (!document.body.classList.contains('page-shorts')) return;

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
            appUrl: `${location.origin}/shorts/${vid}`,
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
        : (['instance', 'gas', 'self'].includes(savedRoute) ? savedRoute : 'auto'); // v2.01 既定は自動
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
      // 自動再生ポリシー対策：ミュートで開始し、初回のタップで解除する
      video.muted = true;
      await video.play().catch(() => {});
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
    document.title = (data.title ? data.title + ' - ' : '') + 'abehiroshi-cheap Shorts';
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

        const newItems = vids.filter(v => {
          if (!v.videoId || existing.has(v.videoId)) return false;
          existing.add(v.videoId);
          return true;
        }).map(v => ({ videoId: v.videoId, meta: v }));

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
      const newItems = recs.filter(v => !existing.has(v.videoId)).slice(0, 12)
        .map(v => ({ videoId: v.videoId, meta: v }));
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
      const newItems = vids.filter(v => v.videoId && !existing.has(v.videoId))
        .map(v => ({ videoId: v.videoId, meta: v }));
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
      const items = vids.filter(v => {
        if (!v.videoId || existing.has(v.videoId)) return false;
        existing.add(v.videoId);
        return true;
      }).map(v => ({ videoId: v.videoId, meta: v }));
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
          const newItems = vids.filter(v => v.videoId && !existing.has(v.videoId))
            .map(v => { existing.add(v.videoId); return { videoId: v.videoId, meta: v }; });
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

    try {
      const homeQueueRaw = sessionStorage.getItem('chHomeShortQueue');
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

    // 初回のタップ／クリックでミュートを解除する（自動再生ポリシー対策）
    document.addEventListener('pointerdown', () => {
      const v = document.getElementById('sfVideo');
      if (v) v.muted = false;
    });
    document.getElementById('sfPrevBtn')?.addEventListener('click', () => navigateTo(queueIdx - 1));
    document.getElementById('sfNextBtn')?.addEventListener('click', () => navigateTo(queueIdx + 1));
    document.addEventListener('keydown', e => {
      if (e.key === 'ArrowUp')   { e.preventDefault(); navigateTo(queueIdx - 1); }
      if (e.key === 'ArrowDown') { e.preventDefault(); navigateTo(queueIdx + 1); }
    });

    initSfComments();
    initScrollNav();

    loadPlayer(startId);
    updateNavBtns();

    (async () => {
      let metaResult = null;
      try {
        metaResult = await withRetry(() => fetchMain(`/api/videos/${startId}`));
      } catch (_) {}

      if (metaResult) {
        queue[0].meta = metaResult;
        renderOverlay(metaResult, startId);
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
