/* v2.02 チャプター（FreeTube/Invidiousのアイデアを自前実装）。
   説明文の行頭・行末タイムスタンプから抽出する。誤検出を避けるため
   3件以上・昇順・尺以内（尺が分かる場合）のものだけ採用する。 */
function extractChapters(description, durationSec) {
  const text = String(description || '');
  if (!text) return [];
  const found = [];
  const tsRe = /(?:^|[\s(\[【\-–—])(\d{1,2}):([0-5]\d)(?::([0-5]\d))?(?=$|[\s)\]】\-–—:：])/;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.length > 200) continue;
    const m = line.match(tsRe);
    if (!m) continue;
    const secs = m[3] !== undefined
      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      : Number(m[1]) * 60 + Number(m[2]);
    // タイトルはタイムスタンプを除いた残り（区切り記号も落とす）
    let title = (line.slice(0, m.index) + ' ' + line.slice(m.index + m[0].length))
      .replace(/^[\s\-–—:：|｜・/]+|[\s\-–—:：|｜・/]+$/g, '')
      .replace(/\s+/g, ' ').trim();
    if (!title) title = formatTs(secs);
    found.push({ secs, title });
  }
  const sorted = found
    .filter((c, i, a) => a.findIndex(x => x.secs === c.secs) === i)
    .sort((a, b) => a.secs - b.secs)
    .filter(c => !durationSec || c.secs < durationSec);
  return sorted.length >= 3 ? sorted : [];
}

/* v2.31 チャプターパック: 現在チャプター追従・前/次・一覧コピー。
   判定は純粋関数に切り出し、DOM更新は現在チャプター（と前/次の
   有効・無効）が変わった時だけ行う。通信は増やさない。 */
function currentChapterIndex(chapters, secs) {
  if (!Array.isArray(chapters) || !chapters.length) return -1;
  const t = Number(secs);
  if (!Number.isFinite(t) || t < chapters[0].secs) return -1;
  let lo = 0, hi = chapters.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (chapters[mid].secs <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/* 前ボタン: 現在チャプター開始から3秒超ならその開始へ、
   3秒以内なら1つ前へ。先頭（開始直後）や開始前は null（無効）。 */
function prevChapterTarget(chapters, secs) {
  const idx = currentChapterIndex(chapters, secs);
  if (idx < 0) return null;
  if (Number(secs) - chapters[idx].secs > 3) return chapters[idx].secs;
  return idx > 0 ? chapters[idx - 1].secs : null;
}

/* 次ボタン: 次の開始へ。開始前は先頭へ。末尾は null（無効）。 */
function nextChapterTarget(chapters, secs) {
  if (!Array.isArray(chapters) || !chapters.length) return null;
  const idx = currentChapterIndex(chapters, secs);
  if (idx < 0) return chapters[0].secs;
  return idx < chapters.length - 1 ? chapters[idx + 1].secs : null;
}

function chapterListText(chapters) {
  const fmt = (typeof formatTs === 'function') ? formatTs : (secs) => {
    secs = Math.max(0, Math.floor(Number(secs) || 0));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  };
  return (chapters || []).map(ch => `${fmt(ch.secs)} ${ch.title}`).join('\n');
}

let _chapters = [];
let _chapterBtns = [];
let _chapterIdx = -2; // -2=未確定（次回必ずDOM更新）、-1=開始前
let _chapterNavState = '';

function _updateChapterNow() {
  const player = document.getElementById('videoPlayer');
  if (!player || !_chapters.length) return;
  const t = player.currentTime || 0;
  const idx = currentChapterIndex(_chapters, t);
  if (idx !== _chapterIdx) {
    _chapterIdx = idx;
    _chapterBtns.forEach((btn, i) => {
      const on = i === idx;
      btn.classList.toggle('current', on);
      if (on) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
    const now = document.getElementById('chapterNow');
    if (now) {
      now.textContent = idx >= 0
        ? `いま: ${_chapters[idx].title}（${idx + 1}/${_chapters.length}）`
        : '';
    }
  }
  // 前/次の有効・無効も変わった時だけDOMを触る
  const prev = prevChapterTarget(_chapters, t);
  const next = nextChapterTarget(_chapters, t);
  const state = `${prev === null ? 0 : 1}${next === null ? 0 : 1}`;
  if (state !== _chapterNavState) {
    _chapterNavState = state;
    const prevBtn = document.getElementById('chapterPrevBtn');
    const nextBtn = document.getElementById('chapterNextBtn');
    if (prevBtn) prevBtn.disabled = prev === null;
    if (nextBtn) nextBtn.disabled = next === null;
  }
}

function _bindChapterTools() {
  const prevBtn = document.getElementById('chapterPrevBtn');
  const nextBtn = document.getElementById('chapterNextBtn');
  const copyBtn = document.getElementById('chapterCopyBtn');
  const player = document.getElementById('videoPlayer');
  if (player && !player.dataset.chapterBound) {
    player.dataset.chapterBound = '1';
    player.addEventListener('timeupdate', _updateChapterNow);
    player.addEventListener('seeked', _updateChapterNow);
  }
  const seekTo = (targetFn) => {
    const p = document.getElementById('videoPlayer');
    const target = targetFn(_chapters, p ? p.currentTime || 0 : 0);
    if (target !== null) seekPlayerToSeconds(target);
  };
  if (prevBtn && !prevBtn.dataset.bound) {
    prevBtn.dataset.bound = '1';
    prevBtn.addEventListener('click', () => seekTo(prevChapterTarget));
  }
  if (nextBtn && !nextBtn.dataset.bound) {
    nextBtn.dataset.bound = '1';
    nextBtn.addEventListener('click', () => seekTo(nextChapterTarget));
  }
  if (copyBtn && !copyBtn.dataset.bound) {
    copyBtn.dataset.bound = '1';
    copyBtn.addEventListener('click', async () => {
      const text = chapterListText(_chapters);
      const msg = document.getElementById('chapterCopyMsg');
      const fallback = document.getElementById('chapterCopyFallback');
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch (_e) {
        // クリップボードAPI不可時は旧来の選択コピーを試す
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          ok = document.execCommand('copy');
          ta.remove();
        } catch (_e2) { ok = false; }
      }
      if (fallback) {
        fallback.hidden = ok;
        if (!ok) { fallback.value = text; fallback.select(); }
      }
      if (msg) {
        msg.textContent = ok
          ? 'コピーしました'
          : 'コピーできませんでした。下の一覧を選択してコピーしてください';
        clearTimeout(msg._clearTimer);
        msg._clearTimer = setTimeout(() => { msg.textContent = ''; }, 4000);
      }
    });
  }
}

function renderChapters(meta) {
  const section = document.getElementById('chapterSection');
  const list = document.getElementById('chapterList');
  const markers = document.getElementById('chapterMarkers');
  // 動画切替で前動画の状態を持ち越さない
  _chapters = [];
  _chapterBtns = [];
  _chapterIdx = -2;
  _chapterNavState = '';
  const now = document.getElementById('chapterNow');
  if (now) now.textContent = '';
  const copyMsg = document.getElementById('chapterCopyMsg');
  if (copyMsg) copyMsg.textContent = '';
  const copyFallback = document.getElementById('chapterCopyFallback');
  if (copyFallback) { copyFallback.hidden = true; copyFallback.value = ''; }
  if (!section || !list) return;
  let desc = meta.description || '';
  if (!desc && meta.descriptionHtml) {
    const tmp = document.createElement('div');
    tmp.innerHTML = meta.descriptionHtml;
    desc = tmp.textContent || '';
  }
  const duration = Number(meta.lengthSeconds) || 0;
  const chapters = extractChapters(desc, duration);
  list.innerHTML = '';
  if (markers) markers.innerHTML = '';
  if (!chapters.length) { section.hidden = true; return; }
  section.hidden = false;
  _chapters = chapters;
  chapters.forEach(ch => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chapter-btn';
    const ts = document.createElement('span');
    ts.className = 'chapter-ts';
    ts.textContent = formatTs(ch.secs);
    btn.appendChild(ts);
    btn.appendChild(document.createTextNode(ch.title));
    btn.addEventListener('click', () => seekPlayerToSeconds(ch.secs));
    list.appendChild(btn);
    _chapterBtns.push(btn);
  });
  _bindChapterTools();
  _updateChapterNow();
  // シークバーへの目印（尺が分かる場合のみ。クリックは透過）
  const drawMarkers = (dur) => {
    if (!markers || !dur) return;
    markers.innerHTML = '';
    chapters.forEach(ch => {
      if (ch.secs <= 0) return;
      const dot = document.createElement('span');
      dot.className = 'chapter-marker';
      dot.style.left = Math.min(100, (ch.secs / dur) * 100) + '%';
      dot.title = ch.title;
      markers.appendChild(dot);
    });
  };
  if (duration) drawMarkers(duration);
  else {
    const player = document.getElementById('videoPlayer');
    if (player) player.addEventListener('loadedmetadata', () => drawMarkers(player.duration), { once: true });
  }
}

function renderVideoInfo(meta, videoId) {
  currentVideoMeta = meta;
  // v2.50 チャンネル判明後に速度・音量のチャンネル別記憶を適用
  if (typeof window.__abeApplyPlaybackMemory === 'function') {
    try { window.__abeApplyPlaybackMemory(); } catch (_) {}
  }
  document.title = `${meta.title || '動画'} - ${window.__SITE_NAME__ || 'abehiroshi-cheap'}`;

  document.getElementById('infoSkeleton').hidden = true;
  const infoEl = document.getElementById('videoInfo');
  infoEl.removeAttribute('hidden');

  document.getElementById('watchTitle').textContent = meta.title || '';

  const sourceTag = document.getElementById('infoSourceTag');
  if (sourceTag) {
    // v1.46: Piped を削除したため、動画情報の取得元表示は Invidious のみ。
    sourceTag.textContent = '🔵 Invidious';
    sourceTag.className = 'info-source-tag source-invidious';
    sourceTag.removeAttribute('hidden');
  }

  const views = formatViews(meta.viewCount);
  const date = formatPublishedText(meta.publishedText || '');
  const likes = meta.likeCount ? `👍 ${meta.likeCount.toLocaleString()}` : '';
  const metaParts = [views, date, likes].filter(Boolean);
  if (typeof abeRydAttach === 'function') abeRydAttach(videoId);
  if (typeof abeDearrowAttach === 'function') abeDearrowAttach(videoId, meta.title || '');
  document.getElementById('watchMeta').innerHTML = metaParts.map((p, i) =>
    i < metaParts.length - 1
      ? `<span>${escapeHtml(p)}</span><span class="meta-sep">·</span>`
      : `<span>${escapeHtml(p)}</span>`
  ).join('');

  const channelId = meta.authorId || '';
  const channelLinkEl = document.getElementById('channelLink');
  if (channelId) {
    channelLinkEl.href = `/channel?id=${encodeURIComponent(channelId)}`;
  }

  document.getElementById('channelName').textContent = meta.author || '';

  const subs = meta.subCountText || (meta.subCount ? formatSubs(meta.subCount) : '');
  if (subs) {
    document.getElementById('channelSubs').textContent = `登録者 ${subs}`;
  }

  const thumbs = meta.authorThumbnails;
  const avatarEl = document.getElementById('channelAvatar');
  const placeholderEl = document.getElementById('channelAvatarPlaceholder');

  function showAvatar(iconUrl) {
    avatarEl.src = iconUrl;
    avatarEl.alt = meta.author || '';
    avatarEl.onload = () => {
      avatarEl.classList.add('loaded');
      avatarEl.removeAttribute('hidden');
      placeholderEl.setAttribute('hidden', '');
    };
  }

  if (thumbs && thumbs.length > 0) {
    showAvatar(getChannelIconUrl(thumbs));
  } else if (channelId) {
    fetchChannelAvatar(channelId).then(fetchedThumbs => {
      if (!fetchedThumbs || !avatarEl.isConnected) return;
      showAvatar(getChannelIconUrl(fetchedThumbs));
    });
  }

  document.getElementById('ytLink').href = `https://www.youtube.com/watch?v=${videoId}`;

  const watchSubBtn = document.getElementById('watchSubBtn');
  if (watchSubBtn && channelId) {
    updateWatchSubBtn(watchSubBtn, channelId);
    watchSubBtn.hidden = false;
    watchSubBtn.onclick = () => {
      const subscribed = toggleSubscription({
        authorId: channelId,
        author: meta.author || '',
        authorThumbnails: meta.authorThumbnails || [],
        subCountText: meta.subCountText || null,
        subCount: meta.subCount || null
      });
      updateWatchSubBtn(watchSubBtn, channelId, subscribed);
    };
  }

  initWatchPlaylistBtn(videoId, meta);
  initShareBtn(videoId);
  initDownloadBtn(videoId, meta);
  initFavBtn(videoId, meta);
  if (typeof initWlBtn === 'function') initWlBtn(videoId, meta);

  addHistory({
    videoId,
    title: meta.title || '',
    author: meta.author || '',
    authorId: channelId,
    lengthSeconds: meta.lengthSeconds || 0,
    videoThumbnails: meta.videoThumbnails || null
  });

  const rawHtml = meta.descriptionHtml || '';
  const rawText = meta.description || '';
  const descEl = document.getElementById('descriptionText');
  const toggleEl = document.getElementById('descToggle');
  const descWrap = document.getElementById('descriptionWrap');
  const formattedDesc = formatDescription(rawHtml, rawText);

  if (!formattedDesc.trim()) {
    descWrap.hidden = true;
  } else {
    descEl.innerHTML = formattedDesc;
    // v2.31 説明文中の時刻ボタン（コメントの .comment-ts-link とは別系統）
    if (!descEl.dataset.tsBound) {
      descEl.dataset.tsBound = '1';
      descEl.addEventListener('click', e => {
        const btn = e.target.closest('.desc-ts-link');
        if (!btn) return;
        e.preventDefault();
        const secs = Number(btn.dataset.secs);
        if (Number.isFinite(secs) && secs >= 0) seekPlayerToSeconds(secs);
      });
    }
    toggleEl.hidden = true;
    requestAnimationFrame(() => {
      if (descEl.scrollHeight > descEl.clientHeight + 4) {
        toggleEl.hidden = false;
        let isExpanded = false;
        toggleEl.addEventListener('click', () => {
          isExpanded = !isExpanded;
          if (isExpanded) {
            descEl.style.maxHeight = descEl.scrollHeight + 'px';
            toggleEl.textContent = '折りたたむ';
          } else {
            descEl.style.maxHeight = '';
            toggleEl.textContent = 'もっと見る';
          }
        });
      }
    });
  }
  renderChapters(meta); // v2.02
}

/* ===== COMMENTS ===== */
let currentSortBy = 'top';
let currentContinuation = null;
let commentsLoading = false;
/* v2.45: 取得済みコメントの端末内並び替え・ミュートワード */
let currentLocalSort = 'default';
let _commentOrigSeq = 0;
let _commentMuteWords = null; // null=未読込

function formatCommentText(text) {
  if (!text) return '';
  if (typeof abeCommentFormatHtml === 'function') return abeCommentFormatHtml(text);
  const escaped = escapeHtml(text).replace(/\n/g, '<br>');
  return escaped.replace(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g, (_, ts) =>
    `<button class="comment-ts-link" data-ts="${ts}">${ts}</button>`
  );
}

function _commentSecret() {
  try { return typeof isSecretMode === 'function' && isSecretMode(); }
  catch (e) { return false; }
}

function loadCommentMuteWords() {
  if (_commentMuteWords !== null) return _commentMuteWords;
  try {
    _commentMuteWords = abeCommentMuteNormalize(
      JSON.parse(localStorage.getItem(ABE_COMMENT_MUTE_KEY) || '[]'));
  } catch (e) { _commentMuteWords = []; }
  return _commentMuteWords;
}

function _saveCommentMuteWords(recorded) {
  if (!recorded) return; // シークレットモード中は記録しない
  try {
    localStorage.setItem(ABE_COMMENT_MUTE_KEY, JSON.stringify(_commentMuteWords));
  } catch (e) {}
}

function renderCommentMuteChips() {
  const wrap = document.getElementById('commentMuteChips');
  const count = document.getElementById('commentMuteCount');
  const words = loadCommentMuteWords();
  if (count) count.textContent = words.length ? `(${words.length})` : '';
  if (!wrap) return;
  wrap.innerHTML = '';
  if (!words.length) {
    const p = document.createElement('p');
    p.className = 'comment-mute-empty';
    p.textContent = 'まだありません。';
    wrap.appendChild(p);
    return;
  }
  words.forEach(word => {
    const chip = document.createElement('span');
    chip.className = 'comment-mute-chip';
    chip.appendChild(document.createTextNode(word));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'comment-mute-chip-del';
    del.textContent = '×';
    del.setAttribute('aria-label', `ミュートワード「${word}」を削除`);
    del.addEventListener('click', () => {
      const r = abeCommentMuteRemove(loadCommentMuteWords(), word, _commentSecret());
      _commentMuteWords = r.list;
      _saveCommentMuteWords(r.recorded);
      document.querySelectorAll('#commentsList .comment-item')
        .forEach(el => { delete el.dataset.muteShown; });
      renderCommentMuteChips();
      applyCommentMute();
      _commentMuteMsg(_commentSecret()
        ? '削除しました（シークレットモード中のため記録しません）' : '削除しました');
    });
    chip.appendChild(del);
    wrap.appendChild(chip);
  });
}

function _commentMuteMsg(msg) {
  const el = document.getElementById('commentMuteMsg');
  if (!el) return;
  el.textContent = msg || '';
  clearTimeout(el._clearTimer);
  if (msg) el._clearTimer = setTimeout(() => { el.textContent = ''; }, 4000);
}

/* ミュート一致コメントを折りたたむ。「表示する」でその場だけ開ける。
   検索フィルタ（display）とは独立に効かせる。 */
function applyCommentMute() {
  const list = document.getElementById('commentsList');
  if (!list || typeof abeCommentMuteMatch !== 'function') return;
  const words = loadCommentMuteWords();
  list.querySelectorAll('.comment-item').forEach(el => {
    const hit = words.length
      ? abeCommentMuteMatch(el.dataset.searchText || '', words) : null;
    let note = el.querySelector(':scope > .comment-muted-note');
    if (!hit || el.dataset.muteShown === '1') {
      el.classList.remove('is-muted');
      if (note) note.remove();
      return;
    }
    el.classList.add('is-muted');
    if (!note) {
      note = document.createElement('div');
      note.className = 'comment-muted-note';
      const span = document.createElement('span');
      span.textContent = 'ミュートワードを含むため非表示';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'comment-muted-show-btn';
      btn.textContent = '表示する';
      btn.addEventListener('click', () => {
        el.dataset.muteShown = '1';
        applyCommentMute();
      });
      note.appendChild(span);
      note.appendChild(btn);
      el.appendChild(note);
    }
  });
}

/* 取得済み分だけを端末内で並び替える（再取得しない）。
   返信（入れ子）は対象外。スケルトン・検索の空表示は末尾に残す。 */
function applyCommentLocalSort() {
  const list = document.getElementById('commentsList');
  if (!list || typeof abeCommentSort !== 'function') return;
  const items = Array.from(list.querySelectorAll(':scope > .comment-item'));
  if (items.length < 2) return;
  const descriptors = items.map(el => ({
    el,
    likeCount: Number(el.dataset.likeCount) || 0,
    replyCount: Number(el.dataset.replyCount) || 0,
    published: Number(el.dataset.publishedTs) || 0,
    isPinned: el.dataset.pinned === '1',
    _orig: Number(el.dataset.origIndex) || 0,
  }));
  const ordered = currentLocalSort === 'default'
    ? descriptors.slice().sort((a, b) => a._orig - b._orig)
    : abeCommentSort(descriptors, currentLocalSort);
  const anchor = list.querySelector(':scope > .comment-skeleton, :scope > .comment-search-empty');
  ordered.forEach(d => list.insertBefore(d.el, anchor));
}

function tsStringToSeconds(ts) {
  const parts = ts.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function seekPlayerToSeconds(secs) {
  const player = document.getElementById('videoPlayer');
  if (player) {
    player.currentTime = secs;
    player.play().catch(() => {});
  }
  const playerWrap = document.getElementById('playerWrap');
  if (playerWrap) playerWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function createCommentSkeleton() {
  const div = document.createElement('div');
  div.className = 'comment-skeleton';
  div.innerHTML = `
    <div class="cs-avatar"></div>
    <div class="cs-body">
      <div class="cs-line cs-name"></div>
      <div class="cs-line cs-t1"></div>
      <div class="cs-line cs-t2"></div>
      <div class="cs-line cs-t3"></div>
    </div>
  `;
  return div;
}

/* v2.25 コメント内検索: 空白区切りの全語を含むものだけ残す（大文字小文字無視） */
function commentMatchesQuery(searchText, query) {
  if (typeof abeTextMatchesQuery === 'function') {
    return abeTextMatchesQuery(searchText, query);
  }
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const text = String(searchText || '').toLowerCase();
  return q.split(/\s+/).every(w => text.includes(w));
}

function applyCommentFilter() {
  const input = document.getElementById('commentSearchInput');
  const countEl = document.getElementById('commentSearchCount');
  const list = document.getElementById('commentsList');
  if (!input || !list) return;
  const q = input.value;
  let shown = 0, total = 0;
  list.querySelectorAll('.comment-item').forEach(el => {
    total++;
    const hit = commentMatchesQuery(el.dataset.searchText || '', q);
    el.style.display = hit ? '' : 'none';
    if (hit) shown++;
  });
  let empty = list.querySelector('.comment-search-empty');
  if (q.trim() && total > 0 && shown === 0) {
    if (!empty) {
      empty = document.createElement('p');
      empty.className = 'comment-search-empty';
      empty.textContent = '読み込み済みのコメントに一致するものはありません。「もっと読む」で増やしてから再検索できます。';
      list.appendChild(empty);
    }
  } else if (empty) { empty.remove(); }
  if (countEl) countEl.textContent = q.trim() ? `${shown} / ${total}件` : '';
}

function createCommentItem(c, videoId) {
  const div = document.createElement('div');
  div.className = 'comment-item';
  div.dataset.searchText = `${c.author || ''} ${c.content || ''}`.toLowerCase();
  div.dataset.likeCount = String(Number(c.likeCount) || 0);
  div.dataset.replyCount = String(commentReplyInfo(c).count || 0);
  div.dataset.publishedTs = String(
    typeof abeCommentPublishedTs === 'function' ? abeCommentPublishedTs(c) : 0);
  div.dataset.pinned = c.isPinned ? '1' : '';
  div.dataset.origIndex = String(_commentOrigSeq++);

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
      <div class="comment-text">${formatCommentText(c.content || '')}</div>
      <div class="comment-footer">${likesHtml}${repliesHtml}</div>
    </div>
  `;
  attachCommentExtras(div, c, videoId);
  return div;
}

function showCommentSkeletons(count = 6) {
  const list = document.getElementById('commentsList');
  for (let i = 0; i < count; i++) list.appendChild(createCommentSkeleton());
}

function removeCommentSkeletons() {
  document.querySelectorAll('.comment-skeleton').forEach(el => el.remove());
}

async function loadComments(videoId, sortBy, continuation = null, append = false) {
  if (commentsLoading) return;
  commentsLoading = true;

  const list = document.getElementById('commentsList');
  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const loadMoreBtn = document.getElementById('loadMoreBtn');

  loadMoreBtn.disabled = true;

  if (!append) {
    list.innerHTML = '';
    _commentOrigSeq = 0;
    showCommentSkeletons(6);
  } else {
    showCommentSkeletons(3);
  }

  try {
    let url = `/api/comments/${videoId}?sort_by=${sortBy}`;
    if (continuation) url += `&continuation=${encodeURIComponent(continuation)}`;

    const data = await withRetry(() => fetchMain(url), 3);
    removeCommentSkeletons();

    if (!append && data.commentCount) {
      const countEl = document.getElementById('commentCount');
      countEl.textContent = `(${Number(data.commentCount).toLocaleString()})`;
    }

    const comments = data.comments || [];
    if (comments.length === 0 && !append) {
      list.innerHTML = '<p style="color:var(--muted);font-size:.85rem;padding:0.5rem 0;">コメントはありません。</p>';
    } else {
      comments.forEach(c => list.appendChild(createCommentItem(c, videoId)));
    }

    currentContinuation = data.continuation || null;
    if (currentContinuation) {
      loadMoreWrap.hidden = false;
      loadMoreBtn.disabled = false;
    } else {
      loadMoreWrap.hidden = true;
    }
  } catch (e) {
    removeCommentSkeletons();
    if (!append) {
      list.innerHTML = '<p style="color:var(--muted);font-size:.85rem;padding:0.5rem 0;">コメントの取得に失敗しました。</p>';
    }
    loadMoreWrap.hidden = true;
    console.error('comments error:', e);
  }

  commentsLoading = false;
  applyCommentLocalSort(); // v2.45: 取得済み分の並び替え（再取得なし）
  applyCommentMute(); // v2.45: ミュートワードの折りたたみ
  applyCommentFilter(); // v2.25: 追加読み込み分にも検索を効かせる
}

function initComments(videoId) {
  // v2.25: コメント内検索の入力配線（1回だけ）
  const _searchInput = document.getElementById('commentSearchInput');
  if (_searchInput && !_searchInput.dataset.bound) {
    _searchInput.dataset.bound = '1';
    let _deb = null;
    _searchInput.addEventListener('input', () => {
      clearTimeout(_deb);
      _deb = setTimeout(applyCommentFilter, 120);
    });
  }
  // v2.45: 取得済みの並び替え（端末記憶）＋ミュートワード配線（1回だけ）
  const _localSortSel = document.getElementById('commentLocalSortSelect');
  if (_localSortSel && !_localSortSel.dataset.bound) {
    _localSortSel.dataset.bound = '1';
    try {
      currentLocalSort = abeCommentNormalizeSort(
        localStorage.getItem(ABE_COMMENT_SORT_KEY));
    } catch (e) { currentLocalSort = 'default'; }
    _localSortSel.value = currentLocalSort;
    _localSortSel.addEventListener('change', () => {
      currentLocalSort = abeCommentNormalizeSort(_localSortSel.value);
      try { localStorage.setItem(ABE_COMMENT_SORT_KEY, currentLocalSort); } catch (e) {}
      applyCommentLocalSort();
    });
  }
  const _muteAddBtn = document.getElementById('commentMuteAddBtn');
  const _muteInput = document.getElementById('commentMuteInput');
  if (_muteAddBtn && _muteInput && !_muteAddBtn.dataset.bound) {
    _muteAddBtn.dataset.bound = '1';
    const addMuteWord = () => {
      const r = abeCommentMuteAdd(loadCommentMuteWords(), _muteInput.value, _commentSecret());
      if (!r.added) {
        _commentMuteMsg(r.reason === 'duplicate' ? 'すでに登録されています'
          : r.reason === 'full' ? `上限（${ABE_COMMENT_MUTE_MAX}件）に達しています`
          : '言葉を入力してください');
        return;
      }
      _commentMuteWords = r.list;
      _saveCommentMuteWords(r.recorded);
      _muteInput.value = '';
      document.querySelectorAll('#commentsList .comment-item')
        .forEach(el => { delete el.dataset.muteShown; });
      renderCommentMuteChips();
      applyCommentMute();
      _commentMuteMsg(_commentSecret()
        ? '追加しました（シークレットモード中のため記録しません）' : '追加しました');
    };
    _muteAddBtn.addEventListener('click', addMuteWord);
    _muteInput.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        addMuteWord();
      }
    });
    renderCommentMuteChips();
  }
  const sortBtns = document.querySelectorAll('.sort-btn');
  try {
    const saved = localStorage.getItem('abeCommentSort');
    if (saved === 'top' || saved === 'new') {
      currentSortBy = saved;
      sortBtns.forEach(b => b.classList.toggle('active', b.dataset.sort === saved));
    }
  } catch (e) {}
  const loadMoreBtn = document.getElementById('loadMoreBtn');
  const commentsList = document.getElementById('commentsList');

  if (commentsList && !commentsList.dataset.tsBound) {
    commentsList.dataset.tsBound = '1';
    commentsList.addEventListener('click', e => {
      const btn = e.target.closest('.comment-ts-link');
      if (!btn) return;
      e.preventDefault();
      seekPlayerToSeconds(tsStringToSeconds(btn.dataset.ts));
    });
  }

  // v1.47: 初回コメント取得は再生開始のクリティカルパスから外す。
  // コメント取得は Render 経由で Invidious へ聞く重い往復（失敗時は
  // 最大10回リトライ）で、ページ表示直後にストリーム取得と同時に
  // 走ると、無料枠の小さいサーバーと回線を取り合う。コメント欄は
  // プレイヤーの下にあり即時表示の必要がないため、開始を遅らせる:
  // 「再生が始まる」「コメント欄が画面に近づく」「8秒経過」のうち
  // 最も早い時点で1回だけ開始する。ソート切替などの手動操作では
  // 従来通り即座に取得する。
  let _commentsStarted = false;
  const startComments = () => {
    if (_commentsStarted) return;
    _commentsStarted = true;
    loadComments(videoId, currentSortBy);
  };

  sortBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.sort === currentSortBy) return;
      sortBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentSortBy = btn.dataset.sort;
      try { localStorage.setItem('abeCommentSort', currentSortBy); } catch (e) {}
      currentContinuation = null;
      document.getElementById('commentCount').textContent = '';
      _commentsStarted = true;
      loadComments(videoId, currentSortBy);
    });
  });

  loadMoreBtn.addEventListener('click', () => {
    _commentsStarted = true;
    loadComments(videoId, currentSortBy, currentContinuation, true);
  });

  // 取得開始まではスケルトンだけ先に出しておく（見た目の従来互換）。
  showCommentSkeletons(6);

  const _player = document.getElementById('videoPlayer');
  if (_player) _player.addEventListener('playing', startComments, { once: true });
  const _section = document.getElementById('commentsSection');
  if (_section && 'IntersectionObserver' in window) {
    const _io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) {
        _io.disconnect();
        startComments();
      }
    }, { rootMargin: '300px' });
    _io.observe(_section);
  }
  setTimeout(startComments, 8000);
}
