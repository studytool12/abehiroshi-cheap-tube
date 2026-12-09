;(() => {
  if (!document.body.classList.contains('page-library')) return;
document.addEventListener('DOMContentLoaded', () => {
  initHeaderSearch();
  initLibSearch();
  renderTabs();
  renderSubs();
  renderSubsFresh();
  renderHistory();
  renderShortsHistory();
  renderPlaylistList();
  renderFavorites();
  initImportExport();
  initNewPlaylistModal();
});

/* ===== SEARCH & FILTER (v1.44) ===== */
let libSearchQuery = '';

const LIB_SEARCH_PANELS = [
  { grid: 'subsGrid', empty: 'subsEmpty' },
  { grid: 'subsFreshGrid', empty: 'subsFreshEmpty' },
  { grid: 'histGrid', empty: 'histEmpty' },
  { grid: 'shortsHistGrid', empty: 'shortsHistEmpty' },
  { grid: 'plGrid', empty: 'plEmpty' },
  { grid: 'favGrid', empty: 'favEmpty' },
  { grid: 'favPlGrid', empty: 'favPlEmpty' },
  { grid: 'favMixGrid', empty: 'favMixEmpty' },
];

function initLibSearch() {
  const input = document.getElementById('libSearchInput');
  const kind = document.getElementById('libKindFilter');
  if (!input || !kind) return;
  input.addEventListener('input', () => {
    libSearchQuery = input.value.trim().toLowerCase();
    applyLibSearch();
  });
  kind.addEventListener('change', () => {
    if (kind.value === 'all') return;
    const btn = document.querySelector(`.lib-tab[data-tab="${kind.value}"]`);
    if (btn) btn.click();
  });
}

// 表示中の全パネルを検索語で絞り込む（localStorage のデータをその場で絞るだけ）。
// 各 render のあとにも呼ぶこと（描き直しで非表示が消えるため）。
function applyLibSearch() {
  const q = libSearchQuery;
  LIB_SEARCH_PANELS.forEach(({ grid, empty }) => {
    const gridEl = document.getElementById(grid);
    const emptyEl = document.getElementById(empty);
    if (!gridEl || !emptyEl) return;
    const cards = [...gridEl.children];
    if (!cards.length) return; // 元々空の場合は render 側の空表示のまま
    let visible = 0;
    cards.forEach(card => {
      const match = !q || (card.textContent || '').toLowerCase().includes(q);
      card.style.display = match ? '' : 'none';
      if (match) visible++;
    });
    if (visible === 0) {
      if (q) setLibEmptyNoMatch(emptyEl);
      else restoreLibEmptyText(emptyEl);
      emptyEl.hidden = false;
    } else {
      restoreLibEmptyText(emptyEl);
      emptyEl.hidden = true;
    }
  });
}

function setLibEmptyNoMatch(emptyEl) {
  const firstP = emptyEl.querySelector('p');
  if (!firstP) return;
  if (firstP.dataset.origText === undefined) firstP.dataset.origText = firstP.textContent;
  firstP.textContent = '検索に一致するものがありません';
  const hint = emptyEl.querySelector('.lib-empty-hint');
  if (hint) {
    if (hint.dataset.origDisplay === undefined) hint.dataset.origDisplay = hint.style.display;
    hint.style.display = 'none';
  }
}

function restoreLibEmptyText(emptyEl) {
  const firstP = emptyEl.querySelector('p');
  if (firstP && firstP.dataset.origText !== undefined) {
    firstP.textContent = firstP.dataset.origText;
    delete firstP.dataset.origText;
  }
  const hint = emptyEl.querySelector('.lib-empty-hint');
  if (hint && hint.dataset.origDisplay !== undefined) {
    hint.style.display = hint.dataset.origDisplay;
    delete hint.dataset.origDisplay;
  }
}

/* ===== SUBSCRIPTIONS: NEW VIDEOS (v1.45) ===== */
const SUBS_FRESH_CACHE_KEY = 'chocotube_subs_fresh';
const SUBS_FRESH_TTL_MS = 3600 * 1000; // 1時間キャッシュ
const SUBS_FRESH_MAX_CHANNELS = 15;
const SUBS_FRESH_PER_CHANNEL = 3;
const SUBS_FRESH_MAX_ITEMS = 20;

function renderSubsFresh(force) {
  const grid = document.getElementById('subsFreshGrid');
  const empty = document.getElementById('subsFreshEmpty');
  const status = document.getElementById('subsFreshStatus');
  if (!grid || !empty || !status) return;
  const subs = getSubscriptions();
  if (!subs.length) {
    grid.innerHTML = '';
    const p = empty.querySelector('p');
    if (p) p.textContent = '登録しているチャンネルはありません';
    empty.hidden = false;
    status.textContent = '';
    return;
  }
  empty.hidden = true;
  if (!force) {
    try {
      const cached = JSON.parse(localStorage.getItem(SUBS_FRESH_CACHE_KEY) || 'null');
      if (cached && Array.isArray(cached.items) && Date.now() - cached.fetchedAt < SUBS_FRESH_TTL_MS) {
        renderSubsFreshItems(cached.items);
        status.textContent = `最終更新 ${formatLibDate(cached.fetchedAt)}（1時間キャッシュ）`;
        return;
      }
    } catch (_e) { /* キャッシュが壊れていれば取り直す */ }
  }
  status.textContent = '新着動画を取得中...';
  grid.innerHTML = '';
  const targets = subs.slice(0, SUBS_FRESH_MAX_CHANNELS);
  Promise.allSettled(targets.map(ch =>
    fetchMain(`/api/channels/${encodeURIComponent(ch.authorId)}/latest`)
      .then(raw => ({ ch, items: Array.isArray(raw) ? raw : (raw.videos || []) }))
  )).then(results => {
    const merged = [];
    let failed = 0;
    results.forEach(r => {
      if (r.status !== 'fulfilled') { failed++; return; }
      const { ch, items } = r.value;
      (items || [])
        .filter(v => v && v.videoId && !v.errorMessage)
        .slice(0, SUBS_FRESH_PER_CHANNEL)
        .forEach(v => {
          merged.push({
            videoId: v.videoId,
            title: v.title || '',
            author: v.author || ch.author || '',
            authorId: v.authorId || ch.authorId,
            authorThumbnails: v.authorThumbnails || ch.authorThumbnails || [],
            lengthSeconds: v.lengthSeconds,
            viewCount: v.viewCount,
            published: v.published || 0,
            publishedText: v.publishedText || '',
          });
        });
    });
    merged.sort((a, b) => (b.published || 0) - (a.published || 0));
    const items = merged.slice(0, SUBS_FRESH_MAX_ITEMS);
    try {
      localStorage.setItem(SUBS_FRESH_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), items }));
    } catch (_e) { /* 保存できなくても表示はする */ }
    renderSubsFreshItems(items);
    const now = new Date();
    const timeText = `${now.getHours()}時${String(now.getMinutes()).padStart(2, '0')}分`;
    status.textContent = failed > 0
      ? `一部チャンネルの取得に失敗しました（${items.length}件表示・${timeText}更新）`
      : `最終更新 ${formatLibDate(Date.now())}`;
  });
}

function renderSubsFreshItems(items) {
  const grid = document.getElementById('subsFreshGrid');
  const empty = document.getElementById('subsFreshEmpty');
  if (!grid || !empty) return;
  grid.innerHTML = '';
  if (!items.length) {
    const p = empty.querySelector('p');
    if (p) p.textContent = '新着動画はまだありません';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  const missingIcons = [];
  items.forEach(v => {
    const card = createVideoCard(v);
    if (!card) return;
    const dateEl = document.createElement('div');
    dateEl.className = 'lib-hist-date';
    dateEl.textContent = v.published ? formatLibDate(v.published * 1000) : (v.publishedText || '');
    card.appendChild(dateEl);
    grid.appendChild(card);
    if (!v.authorThumbnails && v.authorId) missingIcons.push({ card, authorId: v.authorId });
  });
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);
  applyLibSearch();
}

/* ===== TABS ===== */
function renderTabs() {
  document.querySelectorAll('.lib-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.lib-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('subsPanel').hidden = tab !== 'subs';
      document.getElementById('histPanel').hidden = tab !== 'history';
      document.getElementById('shortsHistPanel').hidden = tab !== 'shorts-history';
      document.getElementById('plPanel').hidden = tab !== 'playlists';
      document.getElementById('favPanel').hidden = tab !== 'favorites';
      const kind = document.getElementById('libKindFilter');
      if (kind) kind.value = tab;
    });
  });
  const refreshBtn = document.getElementById('subsFreshRefreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => renderSubsFresh(true));
}

/* ===== SUBSCRIPTIONS ===== */
function renderSubs() {
  const subs = getSubscriptions();
  const grid = document.getElementById('subsGrid');
  const empty = document.getElementById('subsEmpty');
  const count = document.getElementById('subsCount');

  count.textContent = subs.length > 0 ? subs.length : '';

  if (!subs.length) {
    empty.hidden = false;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  grid.innerHTML = '';

  subs.forEach(ch => {
    const card = document.createElement('div');
    card.className = 'lib-channel-card';

    const iconUrl = ch.authorThumbnails
      ? wsrv((ch.authorThumbnails.find(t => (t.width || 0) >= 88) || ch.authorThumbnails[0])?.url, 88)
      : '';

    const subsText = ch.subCountText
      ? `登録者 ${ch.subCountText}`
      : ch.subCount
        ? `登録者 ${formatSubs(ch.subCount)}`
        : '';

    card.innerHTML = `
      <a class="lib-channel-link" href="/channel?id=${encodeURIComponent(ch.authorId)}">
        ${iconUrl
          ? `<img class="lib-channel-avatar" src="${iconUrl}" alt="${escapeHtml(ch.author || '')}" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-channel-avatar-ph">${escapeHtml((ch.author || '?')[0])}</div>`
        }
        <div class="lib-channel-info">
          <div class="lib-channel-name">${escapeHtml(ch.author || '')}</div>
          ${subsText ? `<div class="lib-channel-subs">${escapeHtml(subsText)}</div>` : ''}
          <div class="lib-channel-date">登録日 ${formatLibDate(ch.subscribedAt)}</div>
        </div>
      </a>
      <button class="lib-unsub-btn" data-id="${escapeHtml(ch.authorId)}">登録解除</button>
    `;

    card.querySelector('.lib-unsub-btn').addEventListener('click', () => {
      toggleSubscription({ authorId: ch.authorId });
      renderSubs();
      // 登録解除したら新着のキャッシュも捨てて取り直す
      try { localStorage.removeItem(SUBS_FRESH_CACHE_KEY); } catch (_e) {}
      renderSubsFresh();
    });

    grid.appendChild(card);
  });
  applyLibSearch();
}

/* ===== HISTORY ===== */
function renderHistory() {
  const hist = getHistory();
  const grid = document.getElementById('histGrid');
  const empty = document.getElementById('histEmpty');
  const count = document.getElementById('histCount');
  const toolbar = document.getElementById('histToolbar');
  const clearBtn = document.getElementById('clearHistBtn');

  count.textContent = hist.length > 0 ? hist.length : '';

  if (!hist.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  const missingIcons = [];
  hist.forEach(v => {
    const card = createVideoCard(v);
    if (card) {
      const dateEl = document.createElement('div');
      dateEl.className = 'lib-hist-date';
      dateEl.textContent = formatLibDate(v.watchedAt);
      card.appendChild(dateEl);
      // v1.4: 途中で止めた動画には「続きから」バッジを出す
      if (typeof getSavedPosition === 'function') {
        const pos = getSavedPosition(v.videoId);
        if (pos > 5) {
          const resumeEl = document.createElement('div');
          resumeEl.className = 'lib-hist-resume';
          resumeEl.textContent = '▶ 続きから ' + formatDuration(pos);
          card.appendChild(resumeEl);
        }
      }
      grid.appendChild(card);
      if (!v.authorThumbnails && v.authorId) {
        missingIcons.push({ card, authorId: v.authorId });
      }
    }
  });
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);

  clearBtn.onclick = () => {
    if (confirm('視聴履歴をすべて削除しますか？')) {
      clearHistory();
      renderHistory();
    }
  };
  applyLibSearch();
}

/* ===== SHORTS HISTORY ===== */
function renderShortsHistory() {
  const hist = getShortsHistory();
  const grid = document.getElementById('shortsHistGrid');
  const empty = document.getElementById('shortsHistEmpty');
  const count = document.getElementById('shortsHistCount');
  const toolbar = document.getElementById('shortsHistToolbar');
  const clearBtn = document.getElementById('clearShortsHistBtn');

  count.textContent = hist.length > 0 ? hist.length : '';

  if (!hist.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  hist.forEach(v => {
    const thumb = (v.videoThumbnails || []).find(t => t.quality === 'medium' || t.quality === 'default') || (v.videoThumbnails || [])[0];
    const thumbUrl = thumb ? wsrv(thumb.url, 320) : '';
    const authorThumb = (v.authorThumbnails || []).find(t => (t.width || 0) >= 36) || (v.authorThumbnails || [])[0];
    const authorThumbUrl = authorThumb ? wsrv(authorThumb.url, 36) : '';

    const card = document.createElement('div');
    card.className = 'lib-shorts-hist-card';
    card.innerHTML = `
      <a class="lib-shorts-hist-link" href="/shorts/${encodeURIComponent(v.videoId)}">
        <div class="lib-shorts-hist-thumb">
          ${thumbUrl ? `<img src="${escapeHtml(thumbUrl)}" alt="" loading="lazy" />` : '<div class="lib-shorts-hist-thumb-ph"></div>'}
          <span class="lib-shorts-badge">Shorts</span>
        </div>
        <div class="lib-shorts-hist-info">
          <div class="lib-shorts-hist-title">${escapeHtml(v.title || '')}</div>
          <div class="lib-shorts-hist-meta">
            ${authorThumbUrl ? `<img class="lib-shorts-hist-avatar" src="${escapeHtml(authorThumbUrl)}" alt="" loading="lazy" />` : ''}
            <span>${escapeHtml(v.author || '')}</span>
          </div>
          <div class="lib-shorts-hist-date">${formatLibDate(v.watchedAt)}</div>
        </div>
      </a>
    `;
    grid.appendChild(card);
  });

  clearBtn.onclick = () => {
    if (confirm('ショートの視聴履歴をすべて削除しますか？')) {
      clearShortsHistory();
      renderShortsHistory();
    }
  };
  applyLibSearch();
}

/* ===== PLAYLISTS ===== */
let currentPlId = null;

function renderPlaylistList() {
  const pls = getPlaylists();
  const grid = document.getElementById('plGrid');
  const empty = document.getElementById('plEmpty');
  const count = document.getElementById('plCount');

  count.textContent = pls.length > 0 ? pls.length : '';

  document.getElementById('plListView').hidden = false;
  document.getElementById('plDetailView').hidden = true;

  if (!pls.length) {
    empty.hidden = false;
    grid.innerHTML = '';
    applyLibSearch();
    return;
  }
  empty.hidden = true;
  grid.innerHTML = '';

  pls.forEach(pl => {
    const thumb = pl.videos.length > 0 ? getThumbnailUrl(pl.videos[0].videoId) : null;
    const card = document.createElement('div');
    card.className = 'lib-pl-card';
    card.innerHTML = `
      <div class="lib-pl-card-thumb">
        ${thumb
          ? `<img src="${thumb}" alt="" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-pl-card-thumb-empty"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg></div>`
        }
        <div class="lib-pl-card-count">${pl.videos.length}本</div>
      </div>
      <div class="lib-pl-card-info">
        <div class="lib-pl-card-name">${escapeHtml(pl.name)}</div>
        <div class="lib-pl-card-date">作成日 ${formatLibDate(pl.createdAt)}</div>
      </div>
    `;
    card.addEventListener('click', () => openPlaylistDetail(pl.id));
    grid.appendChild(card);
  });
  applyLibSearch();
}

function openPlaylistDetail(id) {
  currentPlId = id;
  const pl = getPlaylist(id);
  if (!pl) return;

  document.getElementById('plListView').hidden = true;
  document.getElementById('plDetailView').hidden = false;
  document.getElementById('plDetailName').textContent = pl.name;
  document.getElementById('plDetailCount').textContent = `${pl.videos.length}本の動画`;

  document.getElementById('plBackBtn').onclick = () => {
    currentPlId = null;
    renderPlaylistList();
  };

  document.getElementById('plRenameBtn').onclick = () => {
    const newName = prompt('新しいプレイリスト名を入力してください', pl.name);
    if (newName && newName.trim()) {
      renamePlaylist(id, newName.trim());
      document.getElementById('plDetailName').textContent = newName.trim();
      renderPlaylistList();
    }
  };

  document.getElementById('plDeleteBtn').onclick = () => {
    if (confirm(`「${pl.name}」を削除しますか？`)) {
      deletePlaylist(id);
      currentPlId = null;
      renderPlaylistList();
    }
  };

  renderPlaylistDetail(id);
}

function renderPlaylistDetail(id) {
  const pl = getPlaylist(id);
  const listEl = document.getElementById('plDetailList');
  listEl.innerHTML = '';

  if (!pl || !pl.videos.length) {
    listEl.innerHTML = `<div class="lib-empty" style="padding:3rem 0">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="40" height="40"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
      <p>動画がありません</p>
      <p class="lib-empty-hint">動画ページの「＋ プレイリスト」から追加できます</p>
    </div>`;
    document.getElementById('plDetailCount').textContent = '0本の動画';
    return;
  }

  document.getElementById('plDetailCount').textContent = `${pl.videos.length}本の動画`;

  pl.videos.forEach((v, idx) => {
    const thumb = getThumbnailUrl(v.videoId);
    const dur = formatDuration(v.lengthSeconds);
    const item = document.createElement('div');
    item.className = 'lib-pl-item';
    item.innerHTML = `
      <span class="lib-pl-item-num">${idx + 1}</span>
      <a class="lib-pl-item-link" href="/watch?v=${v.videoId}&list=${encodeURIComponent(id)}&index=${idx}">
        <div class="lib-pl-item-thumb-wrap">
          <img class="lib-pl-item-thumb" src="${thumb}" alt="" loading="lazy" onload="this.classList.add('loaded')" />
          ${dur ? `<span class="lib-pl-item-dur">${dur}</span>` : ''}
        </div>
        <div class="lib-pl-item-info">
          <div class="lib-pl-item-title">${escapeHtml(v.title || '')}</div>
          <div class="lib-pl-item-ch">${escapeHtml(v.author || '')}</div>
        </div>
      </a>
      <button class="lib-pl-item-remove" data-vid="${escapeHtml(v.videoId)}" title="プレイリストから削除">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    `;
    item.querySelector('.lib-pl-item-remove').addEventListener('click', () => {
      removeVideoFromPlaylist(id, v.videoId);
      renderPlaylistDetail(id);
    });
    listEl.appendChild(item);
  });
}

/* ===== NEW PLAYLIST MODAL ===== */
function initNewPlaylistModal() {
  const modal = document.getElementById('newPlModal');
  const input = document.getElementById('newPlInput');
  const okBtn = document.getElementById('newPlOk');
  const cancelBtn = document.getElementById('newPlCancel');

  document.getElementById('newPlBtn').addEventListener('click', () => {
    input.value = '';
    modal.hidden = false;
    setTimeout(() => input.focus(), 50);
  });

  function closeModal() { modal.hidden = true; }

  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

  okBtn.addEventListener('click', () => {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    createPlaylist(name);
    closeModal();
    renderPlaylistList();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') okBtn.click();
    if (e.key === 'Escape') closeModal();
  });
}

/* ===== IMPORT / EXPORT ===== */
function initImportExport() {
  document.getElementById('exportBtn').addEventListener('click', () => {
    exportLibrary();
  });

  const input = document.getElementById('importInput');
  const msg = document.getElementById('importMsg');

  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    msg.textContent = '読み込み中...';
    msg.className = 'lib-import-msg';
    try {
      await importLibrary(file);
      msg.textContent = '読み込み完了！';
      msg.className = 'lib-import-msg lib-import-ok';
      renderSubs();
      renderHistory();
      renderShortsHistory();
      renderPlaylistList();
      renderFavorites();
    } catch {
      msg.textContent = '読み込みに失敗しました';
      msg.className = 'lib-import-msg lib-import-err';
    }
    input.value = '';
    setTimeout(() => { msg.textContent = ''; msg.className = 'lib-import-msg'; }, 3000);
  });
}

/* ===== FAVORITES ===== */
let currentFavTab = 'videos';

function initFavSubtabs() {
  document.querySelectorAll('.lib-fav-subtab').forEach(btn => {
    btn.addEventListener('click', () => {
      currentFavTab = btn.dataset.favtab;
      document.querySelectorAll('.lib-fav-subtab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('favVideosPanel').hidden = currentFavTab !== 'videos';
      document.getElementById('favPlPanel').hidden = currentFavTab !== 'playlists';
      document.getElementById('favMixPanel').hidden = currentFavTab !== 'mixes';
    });
  });
}

function renderFavorites() {
  initFavSubtabs();
  renderFavVideos();
  renderFavPlaylists();
  renderFavMixes();

  const total = getFavorites().length + getFavoritePlaylists().length + getFavoriteMixes().length;
  document.getElementById('favCount').textContent = total > 0 ? total : '';
  applyLibSearch();
}

function renderFavVideos() {
  const favs = getFavorites();
  const grid = document.getElementById('favGrid');
  const empty = document.getElementById('favEmpty');
  const toolbar = document.getElementById('favToolbar');
  const clearBtn = document.getElementById('clearFavBtn');

  if (!favs.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  const missingIcons = [];
  favs.forEach(v => {
    const card = createVideoCard(v);
    if (card) {
      const wrap = document.createElement('div');
      wrap.className = 'fav-card-wrap';
      const delBtn = document.createElement('button');
      delBtn.className = 'fav-del-btn';
      delBtn.title = 'お気に入りから削除';
      delBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      delBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeFavorite(v.videoId);
        renderFavVideos();
        updateFavCount();
      });
      wrap.appendChild(card);
      wrap.appendChild(delBtn);
      grid.appendChild(wrap);
      if (!v.authorThumbnails && v.authorId) {
        missingIcons.push({ card, authorId: v.authorId });
      }
    }
  });
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);

  clearBtn.onclick = () => {
    if (confirm('お気に入りの動画をすべて削除しますか？')) {
      localStorage.removeItem('chocotube_favorites');
      renderFavVideos();
      updateFavCount();
    }
  };
}

function renderFavPlaylists() {
  const favs = getFavoritePlaylists();
  const grid = document.getElementById('favPlGrid');
  const empty = document.getElementById('favPlEmpty');
  const toolbar = document.getElementById('favPlToolbar');
  const clearBtn = document.getElementById('clearFavPlBtn');

  if (!favs.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  favs.forEach(pl => {
    const card = document.createElement('a');
    card.className = 'lib-pl-card fav-pl-card';
    card.href = `/playlist?list=${encodeURIComponent(pl.playlistId)}`;
    const thumb = pl.thumbnail || '';
    card.innerHTML = `
      <div class="lib-pl-card-thumb">
        ${thumb
          ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-pl-card-thumb-empty"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg></div>`
        }
        ${pl.videoCount != null ? `<div class="lib-pl-card-count">${pl.videoCount}本</div>` : ''}
      </div>
      <div class="lib-pl-card-info">
        <div class="lib-pl-card-name">${escapeHtml(pl.title || '')}</div>
        ${pl.author ? `<div class="lib-pl-card-date">${escapeHtml(pl.author)}</div>` : ''}
        <div class="lib-pl-card-date">追加日 ${formatLibDate(pl.favoritedAt)}</div>
      </div>
    `;
    const wrap = document.createElement('div');
    wrap.className = 'fav-card-wrap';
    const delBtn = document.createElement('button');
    delBtn.className = 'fav-del-btn';
    delBtn.title = 'お気に入りから削除';
    delBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeFavoritePlaylist(pl.playlistId);
      renderFavPlaylists();
      updateFavCount();
    });
    wrap.appendChild(card);
    wrap.appendChild(delBtn);
    grid.appendChild(wrap);
  });

  clearBtn.onclick = () => {
    if (confirm('お気に入りのプレイリストをすべて削除しますか？')) {
      localStorage.removeItem('chocotube_fav_playlists');
      renderFavPlaylists();
      updateFavCount();
    }
  };
}

function renderFavMixes() {
  const favs = getFavoriteMixes();
  const grid = document.getElementById('favMixGrid');
  const empty = document.getElementById('favMixEmpty');
  const toolbar = document.getElementById('favMixToolbar');
  const clearBtn = document.getElementById('clearFavMixBtn');

  if (!favs.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  favs.forEach(mix => {
    const card = document.createElement('a');
    card.className = 'lib-pl-card fav-pl-card';
    card.href = `/mix?id=${encodeURIComponent(mix.mixId)}`;
    const thumb = mix.thumbnail || '';
    card.innerHTML = `
      <div class="lib-pl-card-thumb">
        ${thumb
          ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-pl-card-thumb-empty"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/></svg></div>`
        }
        ${mix.videoCount != null ? `<div class="lib-pl-card-count">${mix.videoCount}本</div>` : ''}
      </div>
      <div class="lib-pl-card-info">
        <div class="lib-pl-card-name">${escapeHtml(mix.title || '')}</div>
        <div class="lib-pl-card-date">追加日 ${formatLibDate(mix.favoritedAt)}</div>
      </div>
    `;
    const wrap = document.createElement('div');
    wrap.className = 'fav-card-wrap';
    const delBtn = document.createElement('button');
    delBtn.className = 'fav-del-btn';
    delBtn.title = 'お気に入りから削除';
    delBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeFavoriteMix(mix.mixId);
      renderFavMixes();
      updateFavCount();
    });
    wrap.appendChild(card);
    wrap.appendChild(delBtn);
    grid.appendChild(wrap);
  });

  clearBtn.onclick = () => {
    if (confirm('お気に入りのミックスをすべて削除しますか？')) {
      localStorage.removeItem('chocotube_fav_mixes');
      renderFavMixes();
      updateFavCount();
    }
  };
}

function updateFavCount() {
  const total = getFavorites().length + getFavoritePlaylists().length + getFavoriteMixes().length;
  document.getElementById('favCount').textContent = total > 0 ? total : '';
}

/* ===== HELPERS ===== */
function formatLibDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return 'たった今';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}時間前`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}日前`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}
})();
