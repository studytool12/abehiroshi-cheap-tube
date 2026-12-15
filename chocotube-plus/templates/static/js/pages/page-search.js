;(() => {
  if (!document.body.classList.contains('page-search')) return;
const params = new URLSearchParams(location.search);
function _parsePageParam() {
  const n = parseInt(params.get('page') || '1', 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}
let currentPage = _parsePageParam();
let isLoading = false;
let seenVideoIds = new Set();
let seenIdsByPage = {};
let currentSource = 'invidious';
let ytapiNextpages = {};
let workerNextpages = {};
let selfNextpages = {};

let allShortsFound = [];
let shortsSeenIds = new Set();
let shortsShelfEl = null;
let shortsAutoGen = 0;
let currentSearchQuery = '';
let shortsSourcesUsed = [];
let shortsAnyError = false;

function getFilters() {
  return {
    q: document.getElementById('searchInput').value.trim(),
    page: currentPage,
    sort_by: document.getElementById('sortSelect').value,
    date: document.getElementById('dateSelect').value,
    duration: document.getElementById('durationSelect').value,
    type: document.getElementById('typeSelect').value,
    features: getCheckedFeatures(),
    region: document.getElementById('regionSelect').value,
  };
}

function buildYtApiPath(filters) {
  const p = new URLSearchParams();
  if (filters.q) p.set('q', filters.q);
  if (filters.nextpage) p.set('nextpage', filters.nextpage);
  return `/api/ytapi-search?${p.toString()}`;
}

function buildWorkerApiPath(filters) {
  const p = new URLSearchParams();
  if (filters.q) p.set('q', filters.q);
  if (filters.nextpage) p.set('nextpage', filters.nextpage);
  return `/api/worker-search?${p.toString()}`;
}

function buildSelfApiPath(filters) {
  const p = new URLSearchParams();
  if (filters.q) p.set('q', filters.q);
  if (filters.nextpage) p.set('nextpage', filters.nextpage);
  // v1.56 検索絞り込み：sort_by の値を Worker の sort に変換する
  // （upload_date→date・view_count→views・rating→rating）。
  // type の show は Worker 側に対応値がないため付けない。
  if (filters.sort_by === 'upload_date') p.set('sort', 'date');
  else if (filters.sort_by === 'view_count') p.set('sort', 'views');
  else if (filters.sort_by === 'rating') p.set('sort', 'rating');
  if (filters.date) p.set('date', filters.date);
  if (filters.duration) p.set('duration', filters.duration);
  if (filters.type && filters.type !== 'all' && filters.type !== 'show') p.set('type', filters.type);
  return `/api/selfsearch?${p.toString()}`;
}

// v1.4 (#5): ytapi / Worker API が未設定なら最初から試さない。
// /api/search-config をセッション中1回だけ確認し、結果を sessionStorage に
// 1時間キャッシュする。取得に失敗した場合は従来通り試す（安全側に倒す）。
let _searchConfigPromise = null;
function getSearchConfig() {
  if (_searchConfigPromise) return _searchConfigPromise;
  _searchConfigPromise = (async () => {
    try {
      const raw = sessionStorage.getItem('choco_search_config');
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && Date.now() - cached.ts < 3600 * 1000) return cached.cfg;
      }
    } catch (_) {}
    try {
      const r = await fetch('/api/search-config', { signal: AbortSignal.timeout(5000) });
      if (r.ok) {
        const cfg = await r.json();
        try { sessionStorage.setItem('choco_search_config', JSON.stringify({ cfg, ts: Date.now() })); } catch (_) {}
        return cfg;
      }
    } catch (_) {}
    return { ytapi: true, worker: true, search_priority: ['self', 'worker'] };
  })();
  return _searchConfigPromise;
}

function switchSourceUI(source) {
  if (currentSource === source) return;
  currentSource = source;
  const filterBar = document.getElementById('filterBar');
  // v2.36: フィルター表示は invidious系 / youtubei系 の2系統だけ。
  // self（自作API）・worker・ytapi 等をそのまま属性に入れると
  // CSSの非表示ルールが当たらず「種別」が2つ出ていたため正規化する。
  if (filterBar) filterBar.setAttribute('data-search-source',
    source === 'youtubei' ? 'youtubei' : 'invidious');
}

function setSourceBadge(source) {
  let badge = document.getElementById('searchSourceBadge');
  if (!badge) return;
  badge.textContent = source === 'ytapi' ? 'YouTube API' : (source === 'worker' ? 'Worker API' : (source === 'self' ? '自作API' : 'Invidious'));
  badge.className = `search-source-badge source-${source}`;
  badge.hidden = false;
}

function getCheckedFeatures() {
  const checked = [...document.querySelectorAll('#featuresDropdown input:checked')];
  return checked.map(c => c.value).join(',');
}

function buildApiPath(filters) {
  const p = new URLSearchParams();
  if (filters.q) p.set('q', filters.q);
  if (filters.page > 1) p.set('page', filters.page);
  if (filters.sort_by && filters.sort_by !== 'relevance') p.set('sort_by', filters.sort_by);
  if (filters.date) p.set('date', filters.date);
  if (filters.duration) p.set('duration', filters.duration);
  if (filters.type && filters.type !== 'all') p.set('type', filters.type);
  if (filters.features) p.set('features', filters.features);
  if (filters.region) p.set('region', filters.region);
  return `/api/search?${p.toString()}`;
}

function pushState(filters) {
  const p = new URLSearchParams();
  if (filters.q) p.set('q', filters.q);
  if (filters.page > 1) p.set('page', filters.page);
  if (filters.sort_by && filters.sort_by !== 'relevance') p.set('sort_by', filters.sort_by);
  if (filters.date) p.set('date', filters.date);
  if (filters.duration) p.set('duration', filters.duration);
  if (filters.type && filters.type !== 'all') p.set('type', filters.type);
  if (filters.features) p.set('features', filters.features);
  if (filters.region && filters.region !== 'JP') p.set('region', filters.region);
  history.pushState(null, '', `/search?${p.toString()}`);
  document.title = filters.q ? `${filters.q} — ${window.__SITE_NAME__ || 'abehiroshi-cheap'}` : `検索 — ${window.__SITE_NAME__ || 'abehiroshi-cheap'}`;
}

function showResultLoading() {
  const grid = document.getElementById('resultGrid');
  grid.innerHTML = '';
  for (let i = 0; i < 20; i++) grid.appendChild(createSkeletonCard());
  document.getElementById('resultHeader').hidden = true;
  document.getElementById('pagination').hidden = true;
  const viewBar = document.getElementById('searchViewBar');
  if (viewBar) viewBar.hidden = true;
}

function updateFeaturesLabel() {
  const checked = [...document.querySelectorAll('#featuresDropdown input:checked')];
  const label = document.getElementById('featuresLabel');
  label.textContent = checked.length ? checked.map(c => c.value.toUpperCase()).join(', ') : 'すべて';
}

const CACHE_TTL = 5 * 60 * 1000;

function cacheKey(filters) {
  return 'search:' + buildApiPath(filters);
}

function saveCache(filters, results) {
  try {
    sessionStorage.setItem(cacheKey(filters), JSON.stringify({ ts: Date.now(), results, page: filters.page }));
  } catch {}
}

function loadCache(filters) {
  try {
    const raw = sessionStorage.getItem(cacheKey(filters));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (Date.now() - data.ts > CACHE_TTL) { sessionStorage.removeItem(cacheKey(filters)); return null; }
    return data;
  } catch { return null; }
}

function initShortsSection(q) {
  const section = document.getElementById('shortsSection');
  section.innerHTML = '';
  const shelf = createShortsShelf([], { searchQuery: q, loading: true });
  const scroll = shelf.querySelector('.shorts-shelf-scroll');
  const spinner = document.createElement('div');
  spinner.className = 'shorts-shelf-spinner';
  spinner.innerHTML = '<span class="shorts-loading-text">ショートを検索中...</span>';
  scroll.appendChild(spinner);
  section.appendChild(shelf);
  section.hidden = false;
  shortsShelfEl = shelf;
}


async function startShortsAutoFetch(q, region, gen) {
  const maxPages = 6;
  const q1 = q + ' ショート';
  const q2 = q + ' #shorts';

  function _addShorts(items) {
    if (gen !== shortsAutoGen) return 0;
    const newShorts = items.filter(item =>
      item.videoId && isShortVideo(item) && !shortsSeenIds.has(item.videoId)
    );
    newShorts.forEach(item => {
      shortsSeenIds.add(item.videoId);
      allShortsFound.push(item);
    });
    if (newShorts.length > 0 && shortsShelfEl) {
      appendShortsToShelf(shortsShelfEl, newShorts, allShortsFound, q);
      const section = document.getElementById('shortsSection');
      if (section) section.hidden = false;
    }
    return newShorts.length;
  }

  async function fetchOnePage(searchQ, page) {
    if (gen !== shortsAutoGen) return 0;
    try {
      const pageParam = page > 1 ? `&page=${page}` : '';
      const url = `/api/search?q=${encodeURIComponent(searchQ)}&region=${encodeURIComponent(region || 'JP')}${pageParam}`;
      const raw = await fetchMain(url);
      if (gen !== shortsAutoGen) return 0;
      const items = Array.isArray(raw) ? raw : (raw.results || []);
      return _addShorts(items);
    } catch (e) {
      shortsAnyError = true;
      console.warn('Shorts fetch error (' + searchQ + ' p' + page + '):', e);
      return 0;
    }
  }

  function _makeSignal(ms) {
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
      return AbortSignal.timeout(ms);
    }
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), ms);
    return ctrl.signal;
  }

  // ---- Source runners (each returns count of new shorts added) ----

  async function runXeroxyt() {
    let added = 0;
    await new Promise((resolve) => {
      let es;
      try {
        es = new EventSource(`/api/xeroxyt-shorts-search-stream?q=${encodeURIComponent(q)}`);
      } catch (e) {
        console.warn('[Xeroxyt] EventSource init error:', e);
        resolve(); return;
      }
      const cleanup = () => { try { es.close(); } catch (_) {} resolve(); };
      es.onmessage = (event) => {
        if (gen !== shortsAutoGen) { cleanup(); return; }
        try {
          const data = JSON.parse(event.data);
          if (data.done) { cleanup(); return; }
          if (Array.isArray(data.items) && data.items.length > 0) {
            added += _addShorts(data.items);
          }
        } catch (_) {}
      };
      es.onerror = () => cleanup();
      setTimeout(cleanup, 25000);
    });
    return added;
  }

  async function runCse() {
    const before = allShortsFound.length;
    await startCseShortsSearch(q, gen);
    return allShortsFound.length - before;
  }

  async function runInvidious() {
    let total = 0;
    const q2p = (async () => {
      for (let p = 1; p <= maxPages; p++) {
        if (gen !== shortsAutoGen) return;
        const c = await fetchOnePage(q2, p);
        total += c;
        if (c < 5) break;
        await new Promise(r => setTimeout(r, 400));
      }
    })();
    for (let page = 1; page <= maxPages; page++) {
      if (gen !== shortsAutoGen) break;
      const c = await fetchOnePage(q1, page);
      total += c;
      if (c < 5) break;
      await new Promise(r => setTimeout(r, 350));
    }
    await q2p;
    return total;
  }

  async function runInnertube() {
    let added = 0;
    const maxContPages = 4;
    try {
      const res = await fetch(
        `/api/innertube-shorts-search?q=${encodeURIComponent(q)}`,
        { signal: _makeSignal(15000) }
      );
      if (!res.ok) return 0;
      const data = await res.json();
      if (data.error) return 0;
      if (Array.isArray(data.items)) added += _addShorts(data.items);
      let contKey = data.contKey || null;
      for (let i = 0; i < maxContPages && contKey && gen === shortsAutoGen; i++) {
        await new Promise(r => setTimeout(r, 300));
        if (gen !== shortsAutoGen) break;
        try {
          const cr = await fetch(
            `/api/innertube-shorts-search-cont?contKey=${encodeURIComponent(contKey)}`,
            { signal: _makeSignal(15000) }
          );
          if (!cr.ok) break;
          const cd = await cr.json();
          if (cd.error) break;
          if (Array.isArray(cd.items)) added += _addShorts(cd.items);
          contKey = cd.contKey || null;
        } catch (e) {
          console.warn('[InnerTube] shorts cont error:', e);
          break;
        }
      }
    } catch (e) {
      console.warn('[InnerTube] shorts search error:', e);
    }
    return added;
  }

  async function runChocoApi() {
    let added = 0;
    const MAX_PAGES = 10;

    for (let page = 1; page <= MAX_PAGES; page++) {
      if (gen !== shortsAutoGen) break;
      try {
        const url = `/api/choco-shorts-search?q=${encodeURIComponent(q)}&page=${page}`;
        const res = await fetch(url, { signal: _makeSignal(20000) });
        if (!res.ok) break;
        const data = await res.json();
        if (gen !== shortsAutoGen) break;
        if (data.error) { console.warn('[ChocoAPI]', data.error); break; }
        const items = data.items || [];
        if (!items.length) break;
        const c = _addShorts(items);
        added += c;
        if (c === 0 && items.length > 0) break;
        await new Promise(r => setTimeout(r, 300));
      } catch (e) {
        console.warn(`[ChocoAPI] page ${page} error:`, e);
        break;
      }
    }
    return added;
  }

  const runners = { choco: runChocoApi, xeroxyt: runXeroxyt, cse: runCse, invidious: runInvidious, innertube: runInnertube };

  // ---- Read source order + enabled from settings ----
  const DEFAULT_ORDER   = ['choco', 'xeroxyt', 'cse', 'invidious', 'innertube'];
  const DEFAULT_ENABLED = { choco: true, xeroxyt: true, cse: true, invidious: true, innertube: true };
  let sourceOrder, sourceEnabled;
  try {
    const _s = (typeof getSettings === 'function') ? getSettings() : {};
    sourceOrder   = Array.isArray(_s.shortsSourceOrder)   ? _s.shortsSourceOrder   : DEFAULT_ORDER;
    sourceEnabled = (typeof _s.shortsSourceEnabled === 'object' && _s.shortsSourceEnabled)
                    ? { ...DEFAULT_ENABLED, ..._s.shortsSourceEnabled }
                    : DEFAULT_ENABLED;
  } catch (_) {
    sourceOrder = DEFAULT_ORDER;
    sourceEnabled = DEFAULT_ENABLED;
  }

  // ---- Run sources in priority order with fallback threshold ----
  const FALLBACK_THRESHOLD = 5;
  for (const srcId of sourceOrder) {
    if (gen !== shortsAutoGen) break;
    if (!sourceEnabled[srcId] || !runners[srcId]) continue;
    console.log(`[Shorts] trying source: ${srcId}`);
    const added = await runners[srcId]();
    console.log(`[Shorts] ${srcId} → ${added} new shorts (total: ${allShortsFound.length})`);
    if (added > 0 && gen === shortsAutoGen) {
      shortsSourcesUsed.push(srcId);
      if (shortsShelfEl) updateShortsShelfSources(shortsShelfEl, shortsSourcesUsed);
    }
    if (allShortsFound.length >= FALLBACK_THRESHOLD) break;
  }

  if (gen === shortsAutoGen && allShortsFound.length === 0 && shortsShelfEl) {
    // v2.36: 状態分離。読み込み中は件数を出さず、完了0件は
    // 「見つかりませんでした」、全ソース失敗は再試行付きで別表示。
    const scroll = shortsShelfEl.querySelector('.shorts-shelf-scroll');
    if (scroll) {
      const spinner = scroll.querySelector('.shorts-shelf-spinner');
      if (spinner) spinner.remove();
      shortsShelfEl.classList.add('shorts-shelf--empty');
      const empty = document.createElement('span');
      empty.className = 'shorts-empty-text';
      if (shortsSourcesUsed.length === 0 && shortsAnyError) {
        empty.textContent = 'ショートを取得できませんでした ';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'shorts-retry-btn';
        retry.textContent = '再試行';
        retry.addEventListener('click', () => doSearch(true));
        empty.appendChild(retry);
      } else {
        empty.textContent = 'ショートは見つかりませんでした';
      }
      scroll.appendChild(empty);
    }
  }
}

function _waitCseReady(timeout) {
  return new Promise(function(resolve, reject) {
    if (window._cseReady) { resolve(); return; }
    var start = Date.now();
    var check = setInterval(function() {
      if (window._cseReady) { clearInterval(check); resolve(); return; }
      if (Date.now() - start > timeout) { clearInterval(check); reject(new Error('CSE timeout')); }
    }, 150);
  });
}

function _cseSearchOnce(query) {
  return new Promise(function(resolve) {
    window._cseResultCallback = resolve;

    clearTimeout(window._cseCaptchaTimer);
    window._cseCaptchaTimer = setTimeout(function() {
      if (window._cseResultCallback) {
        window._cseShowCaptchaOverlay();
      }
    }, 3000);

    try {
      var element = google.search.cse.element.getElement('chocoCse');
      element.execute(query);
    } catch (e) {
      clearTimeout(window._cseCaptchaTimer);
      window._cseResultCallback = null;
      window._cseHideCaptchaOverlay();
      resolve([]);
    }
  });
}

function _extractShortsVideoId(url) {
  var m = (url || '').match(/youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

async function startCseShortsSearch(q, gen) {
  if (!window._cseCx) return;

  try {
    await _waitCseReady(9000);
  } catch (e) {
    console.warn('[CSE] not ready:', e);
    return;
  }

  const queries = [
    q + ' ショート site:youtube.com',
    q + ' #shorts site:youtube.com'
  ];

  for (const searchQ of queries) {
    if (gen !== shortsAutoGen) return;
    try {
      const results = await _cseSearchOnce(searchQ);
      if (gen !== shortsAutoGen) return;

      const newShorts = [];
      (results || []).forEach(function(r) {
        const url = r.unescapedUrl || r.url || '';
        if (!url.includes('/shorts/')) return;
        const id = _extractShortsVideoId(url);
        if (!id || shortsSeenIds.has(id)) return;
        shortsSeenIds.add(id);
        const item = {
          videoId: id,
          title: r.titleNoFormatting || r.title || id,
          isShort: true,
          lengthSeconds: 30,
          authorId: '',
          author: '',
          authorThumbnails: null,
          viewCount: 0,
          published: 0
        };
        allShortsFound.push(item);
        newShorts.push(item);
      });

      if (newShorts.length > 0 && shortsShelfEl) {
        appendShortsToShelf(shortsShelfEl, newShorts, allShortsFound, q);
        const section = document.getElementById('shortsSection');
        if (section) section.hidden = false;
      }

      await new Promise(function(r) { setTimeout(r, 600); });
    } catch (e) {
      console.warn('[CSE] shorts search error:', e);
    }
  }
}

/* ===== v2.47 検索強化: 取得済みの並び替え・追加絞り込み・一括操作 =====
   再取得はせず、取得済みの結果だけを端末内で並び替え・絞り込む。
   元の結果（lastResults）の順序は変えない。条件は端末に覚える。 */
let lastResults = [];
let lastQuery = '';
let displayedResults = [];
let searchViewPrefs = loadSearchViewPrefs();

function loadSearchViewPrefs() {
  try {
    return abeSearchNormalizePrefs(
      JSON.parse(localStorage.getItem(ABE_SEARCH_PREFS_KEY) || 'null'));
  } catch (e) { return abeSearchNormalizePrefs(null); }
}
function saveSearchViewPrefs() {
  try {
    localStorage.setItem(ABE_SEARCH_PREFS_KEY, JSON.stringify(searchViewPrefs));
  } catch (e) {}
}
function searchSecretMode() {
  try { return typeof isSecretMode === 'function' && isSecretMode(); }
  catch (e) { return false; }
}

function syncSearchViewBar() {
  const bar = document.getElementById('searchViewBar');
  if (!bar) return;
  bar.hidden = !lastResults.length;
  const sel = document.getElementById('searchLocalSort');
  if (sel) sel.value = searchViewPrefs.sort;
  bar.querySelectorAll('[data-search-length]').forEach(btn => {
    btn.setAttribute('aria-pressed',
      btn.dataset.searchLength === searchViewPrefs.length ? 'true' : 'false');
  });
  const secret = searchSecretMode();
  const hideBtn = document.getElementById('searchHideWatched');
  if (hideBtn) {
    hideBtn.setAttribute('aria-pressed',
      searchViewPrefs.hideWatched && !secret ? 'true' : 'false');
    hideBtn.disabled = secret;
  }
  const note = document.getElementById('searchViewNote');
  if (note) note.hidden = !secret;
  const subsBtn = document.getElementById('searchSubsOnly');
  if (subsBtn) {
    subsBtn.setAttribute('aria-pressed',
      searchViewPrefs.subsOnly ? 'true' : 'false');
  }
  const count = document.getElementById('searchViewCount');
  if (count) {
    count.textContent = lastResults.length
      ? `${displayedResults.length}件表示（全${lastResults.length}件）` : '';
  }
  const hasVideo = displayedResults.some(v => v && v.videoId);
  ['searchBulkQueue', 'searchBulkWatchLater'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = !hasVideo;
  });
}

function renderDisplayedResults() {
  const grid = document.getElementById('resultGrid');
  const secret = searchSecretMode();
  const watchedIds = secret ? [] : [
    ...(typeof getHistory === 'function' ? getHistory() : []),
    ...(typeof getShortsHistory === 'function' ? getShortsHistory() : []),
  ].map(v => v && v.videoId).filter(Boolean);
  const subs = typeof getSubscriptions === 'function' ? getSubscriptions() : [];
  displayedResults = abeSearchApply(lastResults, {
    sort: searchViewPrefs.sort,
    length: searchViewPrefs.length,
    hideWatched: searchViewPrefs.hideWatched,
    subsOnly: searchViewPrefs.subsOnly,
    watchedIds,
    subIds: subs.map(s => s && s.authorId).filter(Boolean),
    subNames: subs.map(s => s && (s.author || s.name || s.title)).filter(Boolean),
    secretMode: secret,
  });

  grid.innerHTML = '';
  if (!displayedResults.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const p = document.createElement('p');
    p.textContent = '追加の絞り込みに合う結果はありません。';
    empty.appendChild(p);
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'search-view-chip';
    clear.textContent = '絞り込みを解除';
    clear.addEventListener('click', () => {
      searchViewPrefs.length = 'all';
      searchViewPrefs.hideWatched = false;
      searchViewPrefs.subsOnly = false;
      saveSearchViewPrefs();
      renderDisplayedResults();
    });
    empty.appendChild(clear);
    grid.appendChild(empty);
  } else {
    const missingIcons = [];
    displayedResults.forEach(item => {
      const card = createResultCard(item);
      grid.appendChild(card);
      if (!item.authorThumbnails) {
        if (item.authorId) missingIcons.push({ card, authorId: item.authorId });
        else if (item.playlistId) missingIcons.push({ card, playlistId: item.playlistId });
      }
    });
    if (missingIcons.length > 0) fillMissingIcons(missingIcons);

    // v1.47 体感速度改善：先頭の数件（最初の表示行）のサムネイルだけ
    // 遅延読み込みを外して優先度を上げる。残りは従来通り lazy のまま
    // （帯域と回線への配慮）。サムネイルは Worker 経由配信で Render の
    // 帯域には影響しない。
    grid.querySelectorAll('.thumb-img').forEach((img, i) => {
      if (i >= 4) return;
      img.loading = 'eager';
      try { img.fetchPriority = 'high'; } catch (_) {}
    });
  }

  const info = document.getElementById('resultInfo');
  info.textContent = displayedResults.length === lastResults.length
    ? `「${lastQuery}」の検索結果 — ${lastResults.length}件`
    : `「${lastQuery}」の検索結果 — ${displayedResults.length}件表示（全${lastResults.length}件）`;
  document.getElementById('resultHeader').hidden = false;
  updatePagination(lastResults.length);
  syncSearchViewBar();
}

function bulkAddSearchResults(kind) {
  const isQueue = kind === 'queue';
  const existing = isQueue
    ? (typeof getPlayQueue === 'function' ? getPlayQueue() : [])
    : (typeof getWatchLater === 'function' ? getWatchLater() : []);
  const maxTotal = isQueue
    ? (typeof PLAY_QUEUE_MAX !== 'undefined' ? PLAY_QUEUE_MAX : 50)
    : (typeof LIB_WL_MAX !== 'undefined' ? LIB_WL_MAX : 500);
  const plan = abeSearchBulkPlan(
    displayedResults, existing.map(v => v && v.videoId).filter(Boolean),
    { limit: ABE_SEARCH_BULK_MAX, maxTotal, currentCount: existing.length });
  if (isQueue) {
    plan.add.forEach(v => addToPlayQueue(v));
  } else {
    // あとで見るは先頭へ積む方式のため、表示順を保つよう逆順に追加する
    [...plan.add].reverse().forEach(v => {
      if (!isWatchLater(v.videoId)) toggleWatchLater(v);
    });
  }
  const label = isQueue ? 'キュー' : 'あとで見る';
  let msg = plan.add.length
    ? `${label}に${plan.add.length}件追加しました`
    : `${label}に追加できる新しい動画はありませんでした`;
  if (plan.skippedDup) msg += `（重複${plan.skippedDup}件を除く）`;
  if (plan.skippedCap) msg += `（上限のため${plan.skippedCap}件は追加せず）`;
  if (typeof showCopyToast === 'function') showCopyToast(msg);
  renderDisplayedResults();
}

function initSearchViewBar() {
  const bar = document.getElementById('searchViewBar');
  if (!bar) return;
  const sel = document.getElementById('searchLocalSort');
  if (sel) sel.addEventListener('change', () => {
    searchViewPrefs.sort = abeSearchNormalizePrefs(
      { ...searchViewPrefs, sort: sel.value }).sort;
    saveSearchViewPrefs();
    renderDisplayedResults();
  });
  bar.querySelectorAll('[data-search-length]').forEach(btn => {
    btn.addEventListener('click', () => {
      searchViewPrefs.length = btn.dataset.searchLength;
      saveSearchViewPrefs();
      renderDisplayedResults();
    });
  });
  const hideBtn = document.getElementById('searchHideWatched');
  if (hideBtn) hideBtn.addEventListener('click', () => {
    if (searchSecretMode()) return;
    searchViewPrefs.hideWatched = !searchViewPrefs.hideWatched;
    saveSearchViewPrefs();
    renderDisplayedResults();
  });
  const subsBtn = document.getElementById('searchSubsOnly');
  if (subsBtn) subsBtn.addEventListener('click', () => {
    searchViewPrefs.subsOnly = !searchViewPrefs.subsOnly;
    saveSearchViewPrefs();
    renderDisplayedResults();
  });
  const bulkQueue = document.getElementById('searchBulkQueue');
  if (bulkQueue) bulkQueue.addEventListener('click',
    () => bulkAddSearchResults('queue'));
  const bulkWl = document.getElementById('searchBulkWatchLater');
  if (bulkWl) bulkWl.addEventListener('click',
    () => bulkAddSearchResults('watchLater'));
  syncSearchViewBar();
}

function renderRegularResults(results, q) {
  const grid = document.getElementById('resultGrid');

  if (!results.length) {
    lastResults = [];
    lastQuery = q;
    displayedResults = [];
    syncSearchViewBar();
    const section = document.getElementById('shortsSection');
    if (!section || section.hidden) {
      grid.innerHTML = `<div class="empty-state"><p>「${escapeHtml(q)}」の検索結果が見つかりませんでした。</p></div>`;
      document.getElementById('resultHeader').hidden = true;
      document.getElementById('pagination').hidden = true;
    }
    return;
  }

  lastResults = results;
  lastQuery = q;
  renderDisplayedResults();
  maybePrefetchVideoInfo(results);
}

// 8.5 スマートプリフェッチ：VIP/owner かつ節約モードOFF のときだけ、
// 1ページ目の先頭の動画情報を Worker キャッシュ経由で先読みする
// （Render は通らない）。低速回線・データセーバーでは行わない。
// owner は最高速（5件先読み）、VIP はその廉価版（1件だけ）。free はなし。
let _prefetchDone = false;
async function maybePrefetchVideoInfo(results) {
  try {
    if (_prefetchDone) return;
    if (!results || !results.length) return;
    if (typeof currentPage !== 'undefined' && currentPage !== 1) return;
    const conn = navigator.connection;
    if (conn && (conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g')) return;
    let role = (typeof getCachedRole === 'function') ? getCachedRole() : null;
    if (!role) {
      const r = await fetch('/api/vip/status');
      const d = await r.json().catch(() => ({}));
      role = d && d.role;
    }
    if (role !== 'vip' && role !== 'owner') return;
    const cfgRes = await fetch('/api/site-settings', { cache: 'no-store' });
    const cfg = await cfgRes.json().catch(() => ({}));
    if (cfg && cfg.bandwidth_mode === 'limited') return;
    // v1.29 緊急帯域保護モードのときはプリフェッチも止まる。
    if (cfg && cfg.emergency === true) return;
    _prefetchDone = true;
    const ids = results.slice(0, role === 'owner' ? 5 : 1).map(r => r.videoId).filter(Boolean);
    ids.forEach(id => {
      fetch('https://abe.abehiroshi-cheap.workers.dev/api/cache/videoinfo/' + id, { mode: 'cors' }).catch(() => {});
    });
  } catch {}
}

async function doSearch(resetPage = false) {
  if (isLoading) return;
  const q = document.getElementById('searchInput').value.trim();
  if (!q) return;

  if (resetPage) {
    currentPage = 1;
    seenVideoIds = new Set();
    seenIdsByPage = {};
    allShortsFound = [];
    shortsSeenIds = new Set();
    shortsShelfEl = null;
    shortsAutoGen++;
    currentSearchQuery = q;
    ytapiNextpages = {};
    workerNextpages = {};
    selfNextpages = {};
    shortsSourcesUsed = [];
    shortsAnyError = false;
    const section = document.getElementById('shortsSection');
    if (section) { section.innerHTML = ''; section.hidden = true; }
  }

  isLoading = true;

  const filters = getFilters();
  pushState(filters);
  renderSavedSearches();

  const isNewQuery = !shortsShelfEl && (resetPage || currentSearchQuery !== q);

  if (!resetPage) {
    const cached = loadCache(filters);
    if (cached) {
      setSourceBadge(currentSource);
      renderRegularResults(cached.results, q);
      if (isNewQuery) {
        currentSearchQuery = q;
        allShortsFound = [];
        shortsSeenIds = new Set();
        shortsShelfEl = null;
        shortsAutoGen++;
        initShortsSection(q);
        startShortsAutoFetch(q, filters.region, shortsAutoGen);
      }
      isLoading = false;
      return;
    }
  }

  showResultLoading();

  const includeShorts = typeof getSettings === 'function' ? getSettings().searchIncludeShorts !== false : true;

  if (resetPage || isNewQuery) {
    currentSearchQuery = q;
    if (includeShorts) initShortsSection(q);
    else { const s = document.getElementById('shortsSection'); if (s) { s.innerHTML = ''; s.hidden = true; } }
  }

  try {
    let raw = null;
    let usedSource = 'invidious';

    // フィルター既定かどうかと検索バックエンドの有効・無効は、
    // 自作API・ytapi・Worker のどのブロックよりも先に決める。
    // （自作APIブロックがこれらを参照するため。const の後方参照は
    // ReferenceError になり検索全体が失敗する）
    const filtersAreDefault = (!filters.sort_by || filters.sort_by === 'relevance')
      && !filters.date && !filters.duration
      && (!filters.type || filters.type === 'all' || filters.type === 'video')
      && !filters.features;
    const searchCfg = await getSearchConfig();

    // v1.27: 検索で使う API の優先順位は owner が site_config で決める
    // （/api/search-config の search_priority。既定は自作API → ねむのWorker）。
    // その順に試し、ダメなら下の ytapi → Invidious へ落ちる。
    // v1.46: Piped は削除した。
    // フィルター既定のときだけ試す（フィルター付きは下の Invidious の
    // 既存の処理に任せる）。2ページ目以降は今の取得元に留まる。
    const searchPriority = (Array.isArray(searchCfg.search_priority)
      ? searchCfg.search_priority.filter((n) => ['self', 'worker'].includes(n))
      : []);
    const priorityOrder = searchPriority.length ? searchPriority : ['self', 'worker'];
    for (const backend of priorityOrder) {
      if (raw) break;
      // v1.56: 自作APIは features（Invidious専用）以外ならフィルター付きでも試す。
      // Worker・ytapi は従来通りフィルター既定のときだけ。
      if (backend !== 'self' && !filtersAreDefault) continue;
      if (backend === 'self') {
        // 自作検索 API（v1.16・Cloudflare 優先）: Worker から YouTube へ直結する
        // 自前ルート。search-config に self が無くても試す（古いキャッシュ対策で、
        // 明示的に false のときだけ止める）。features 付きは Invidious 専用のため試さない。
        if (filters.features) continue;
        if (searchCfg.self !== false && (currentPage === 1 || currentSource === 'self')) {
          try {
            const selfFilters = { q, nextpage: currentPage > 1 ? (selfNextpages[currentPage] || null) : null, sort_by: filters.sort_by, date: filters.date, duration: filters.duration, type: filters.type };
            const resp = await fetch(buildSelfApiPath(selfFilters), { signal: AbortSignal.timeout(12000) });
            if (!resp.ok) throw new Error(`Self HTTP ${resp.status}`);
            const selfData = await resp.json();
            if (selfData.error) throw new Error(selfData.error);
            if (selfData.results && selfData.results.length) { raw = selfData; usedSource = 'self'; }
          } catch (selfErr) {
            console.warn('[Search] Self API failed, falling back:', selfErr);
          }
        }
      } else if (backend === 'worker') {
        // Self-hosted Worker metadata API (Invidious-compatible): it needs no quota
        // and is immune to public-instance outages.
        // v1.4 (#5): 未設定の場合は試さない。
        if (searchCfg.worker && (currentPage === 1 || currentSource === 'worker')) {
          try {
            const workerFilters = { q, nextpage: currentPage > 1 ? (workerNextpages[currentPage] || null) : null };
            const resp = await fetch(buildWorkerApiPath(workerFilters), { signal: AbortSignal.timeout(12000) });
            if (!resp.ok) throw new Error(`Worker HTTP ${resp.status}`);
            const workerData = await resp.json();
            if (workerData.error) throw new Error(workerData.error);
            if (workerData.results && workerData.results.length) { raw = workerData; usedSource = 'worker'; }
          } catch (workerErr) {
            console.warn('[Search] Worker API failed, falling back:', workerErr);
          }
        }
      }
    }

    // YouTube Data API v3 is quota-based and immune to instance outages,
    // so try it after the owner-priority backends for plain keyword searches
    // (it ignores the Invidious-only filters, hence the defaults check). Any failure
    // (including "not configured") falls through to Invidious.
    // v1.4 (#5): 未設定の場合は /api/search-config で確認して試さない。
    if (!raw && searchCfg.ytapi && filtersAreDefault && (currentPage === 1 || currentSource === 'ytapi')) {
      try {
        const ytFilters = { q, nextpage: currentPage > 1 ? (ytapiNextpages[currentPage] || null) : null };
        const resp = await fetch(buildYtApiPath(ytFilters), { signal: AbortSignal.timeout(12000) });
        if (!resp.ok) throw new Error(`YTAPI HTTP ${resp.status}`);
        const ytData = await resp.json();
        if (ytData.error) throw new Error(ytData.error);
        if (ytData.results && ytData.results.length) { raw = ytData; usedSource = 'ytapi'; }
      } catch (ytErr) {
        console.warn('[Search] YouTube API failed, falling back:', ytErr);
      }
    }

    // v1.46: Piped を削除したため、最後のフォールバックは Invidious のみ。
    // 失敗したら例外が外側の catch に伝わり、エラー表示になる。
    if (!raw) {
      raw = await fetchMain(buildApiPath(filters));
      usedSource = 'invidious';
    }

    if (usedSource !== currentSource) switchSourceUI(usedSource);
    setSourceBadge(usedSource);

    if (usedSource === 'ytapi' && raw.nextpage) {
      ytapiNextpages[currentPage + 1] = raw.nextpage;
    }

    if (usedSource === 'worker' && raw.nextpage) {
      workerNextpages[currentPage + 1] = raw.nextpage;
    }

    if (usedSource === 'self' && raw.nextpage) {
      selfNextpages[currentPage + 1] = raw.nextpage;
    }

    const allResults = Array.isArray(raw) ? raw : (raw.results || []);
    // 前ページへ戻って再取得した場合、そのページ分は重複扱いにしない
    // （以前は seenVideoIds に残っていて全件消え、空表示になった）。
    (seenIdsByPage[currentPage] || []).forEach(id => seenVideoIds.delete(id));
    const pageIds = [];
    const results = allResults.filter(item => {
      const id = item.videoId || item.playlistId || item.authorId;
      if (!id || seenVideoIds.has(id)) return false;
      seenVideoIds.add(id);
      pageIds.push(id);
      return true;
    });
    seenIdsByPage[currentPage] = pageIds;

    const regularResults = results.filter(item =>
      item.type === 'channel' || item.type === 'playlist' || !isShortVideo(item)
    );

    if (includeShorts && (resetPage || isNewQuery)) {
      const mainShorts = results.filter(item =>
        item.type !== 'channel' && item.type !== 'playlist' && isShortVideo(item)
      );
      if (mainShorts.length > 0) {
        mainShorts.forEach(item => {
          if (!shortsSeenIds.has(item.videoId)) {
            shortsSeenIds.add(item.videoId);
            allShortsFound.push(item);
          }
        });
        if (shortsShelfEl) {
          appendShortsToShelf(shortsShelfEl, mainShorts, allShortsFound, q);
        }
      }
    }

    if (regularResults.length > 0) saveCache(filters, regularResults);
    renderRegularResults(regularResults, q);

    if (includeShorts && (resetPage || isNewQuery)) {
      const gen = shortsAutoGen;
      startShortsAutoFetch(q, filters.region, gen);
    }
  } catch (e) {
    // v1.68: 全部失敗したときは原因が分かる表示にする。ネットワーク系の
    // 失敗（接続できない・タイムアウト）は、学校等のフィルタによる
    // ブロックの可能性を明記する。0件（見つからない）とは別表示。
    const grid = document.getElementById('resultGrid');
    const isNetErr = e && (e.name === 'TypeError' || e.name === 'TimeoutError');
    const hint = isNetErr
      ? 'すべての取得元に接続できませんでした。学校や職場のネットワーク制限（プロキシ・フィルタによるブロック）が原因のことがあります。時間をおいて再試行するか、別のネットワークでお試しください。'
      : 'しばらく経ってから再試行してください。';
    grid.innerHTML = `<div class="error-state"><div class="error-icon">⚠️</div><p>検索に失敗しました。${hint}</p></div>`;
    document.getElementById('resultHeader').hidden = true;
    document.getElementById('pagination').hidden = true;
    console.error(e);
  } finally {
    isLoading = false;
  }
}

function updatePagination(count) {
  const pg = document.getElementById('pagination');
  const prevBtn = document.getElementById('prevBtn');
  const nextBtn = document.getElementById('nextBtn');
  const pageInfo = document.getElementById('pageInfo');

  prevBtn.disabled = currentPage <= 1;
  if (currentSource === 'worker') {
    nextBtn.disabled = !workerNextpages[currentPage + 1];
  } else if (currentSource === 'self') {
    nextBtn.disabled = !selfNextpages[currentPage + 1];
  } else {
    nextBtn.disabled = count < 10;
  }
  pageInfo.textContent = `${currentPage} ページ`;
  pg.hidden = false;
}


function populateRegionSelect() {
  const sel = document.getElementById('regionSelect');
  const savedRegion = (typeof getSettings === 'function') ? getSettings().searchRegion || 'JP' : 'JP';
  const region = params.get('region') || savedRegion;
  [...COUNTRIES].sort((a, b) => a.name.localeCompare(b.name, 'ja')).forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.code;
    opt.textContent = `${c.name} (${c.code})`;
    if (c.code === region) opt.selected = true;
    sel.appendChild(opt);
  });
}

function restoreFilters() {
  const saved = (typeof getSettings === 'function') ? getSettings() : {};
  const q = params.get('q') || '';
  const sort = params.get('sort_by') || saved.searchSort || 'relevance';
  const date = params.get('date') || saved.searchDate || '';
  const duration = params.get('duration') || saved.searchDuration || '';
  const type = params.get('type') || saved.searchType || 'all';
  const features = params.get('features') || saved.searchFeatures || '';
  currentPage = _parsePageParam();

  document.getElementById('searchInput').value = q;
  document.getElementById('sortSelect').value = sort;
  document.getElementById('dateSelect').value = date;
  document.getElementById('durationSelect').value = duration;
  document.getElementById('typeSelect').value = type;

  if (features) {
    features.split(',').forEach(f => {
      const cb = document.querySelector(`#featuresDropdown input[value="${f}"]`);
      if (cb) cb.checked = true;
    });
    updateFeaturesLabel();
  }

  if (q) document.title = `${q} — ${window.__SITE_NAME__ || 'abehiroshi-cheap'}`;
}

// v2.36: 選択中のフィルター条件チップ（個別解除＋すべて解除）
function renderFilterChips() {
  const wrap = document.getElementById('filterChips');
  if (!wrap) return;
  const defs = [
    ['sortSelect', 'relevance', '並び順'],
    ['dateSelect', '', '投稿日'],
    ['durationSelect', '', '動画長'],
    ['typeSelect', 'all', '種別'],
    ['regionSelect', 'JP', '地域'],
  ];
  const chips = [];
  defs.forEach(([id, def, label]) => {
    const sel = document.getElementById(id);
    if (!sel || sel.value === def) return;
    const text = sel.options[sel.selectedIndex]
      ? sel.options[sel.selectedIndex].textContent : sel.value;
    chips.push({ label: `${label}: ${text}`, clear: () => { sel.value = def; } });
  });
  document.querySelectorAll('#featuresDropdown input:checked').forEach(cb => {
    chips.push({ label: `機能: ${cb.value.toUpperCase()}`,
                 clear: () => { cb.checked = false; updateFeaturesLabel(); } });
  });
  wrap.innerHTML = '';
  wrap.hidden = chips.length === 0;
  chips.forEach(chip => {
    const el = document.createElement('span');
    el.className = 'filter-chip';
    el.textContent = chip.label;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'filter-chip-clear';
    btn.setAttribute('aria-label', `${chip.label} を解除`);
    btn.textContent = '×';
    btn.addEventListener('click', () => { chip.clear(); renderFilterChips(); doSearch(true); });
    el.appendChild(btn);
    wrap.appendChild(el);
  });
  if (chips.length > 1) {
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'filter-chip-all-clear';
    all.textContent = 'すべて解除';
    all.addEventListener('click', () => {
      chips.forEach(c => c.clear());
      renderFilterChips();
      doSearch(true);
    });
    wrap.appendChild(all);
  }
}

function bindEvents() {
  const featuresToggle = document.getElementById('featuresToggle');
  const featuresDropdown = document.getElementById('featuresDropdown');

  featuresToggle.addEventListener('click', () => {
    const hidden = featuresDropdown.hidden;
    featuresDropdown.hidden = !hidden;
    featuresToggle.classList.toggle('active', !hidden ? false : true);
  });

  document.addEventListener('click', (e) => {
    if (!featuresToggle.contains(e.target) && !featuresDropdown.contains(e.target)) {
      featuresDropdown.hidden = true;
      featuresToggle.classList.remove('active');
    }
  });

  // v2.36: 他のフィルターと同じく即時反映に統一（連続チェックは
  // 600msデバウンスで1回にまとめる）。
  let _featuresTimer = null;
  document.querySelectorAll('#featuresDropdown input').forEach(cb => {
    cb.addEventListener('change', () => {
      updateFeaturesLabel();
      renderFilterChips();
      clearTimeout(_featuresTimer);
      _featuresTimer = setTimeout(() => doSearch(true), 600);
    });
  });

  document.getElementById('typeSelect').addEventListener('change', () => {
    const type = document.getElementById('typeSelect').value;
    if (type !== 'video' && type !== 'all') {
      document.getElementById('durationSelect').value = '';
    }
    renderFilterChips();
    doSearch(true);
  });

  const filterSelects = ['sortSelect', 'dateSelect', 'durationSelect', 'regionSelect'];
  filterSelects.forEach(id => {
    document.getElementById(id).addEventListener('change', () => {
      renderFilterChips();
      doSearch(true);
    });
  });
  renderFilterChips();

  // v1.66: アニメプリセット。入力が空なら定型クエリで検索し、
  // 入力があれば「アニメ 公式」を付けて公式動画に絞る。
  // 海賊版サイトへの誘導はしない（YouTube 公式動画のみ）。
  const presetAnime = document.getElementById('presetAnime');
  if (presetAnime) {
    presetAnime.addEventListener('click', () => {
      const input = document.getElementById('searchInput');
      const q = (input.value || '').trim();
      input.value = q ? `${q} アニメ 公式` : 'アニメフル全話 公式無料';
      addSearchHistory(input.value);
      doSearch(true);
    });
  }

  document.getElementById('prevBtn').addEventListener('click', () => {
    if (currentPage > 1) { currentPage--; doSearch(false); window.scrollTo({ top: 0 }); }
  });

  document.getElementById('nextBtn').addEventListener('click', () => {
    currentPage++;
    doSearch(false);
    window.scrollTo({ top: 0 });
  });
}

// v2.28 保存した検索: チップ表示と現在の検索の保存/解除。
// q は textContent で入れる（HTMLとして解釈させない）。
function renderSavedSearches() {
  const bar = document.getElementById('savedSearchBar');
  const chips = document.getElementById('savedSearchChips');
  const btn = document.getElementById('saveSearchBtn');
  if (!bar || !chips || typeof getSavedSearches !== 'function') return;
  const list = getSavedSearches();
  chips.textContent = '';
  for (const entry of list) {
    const chip = document.createElement('span');
    chip.className = 'saved-search-chip';
    const a = document.createElement('a');
    a.href = savedSearchUrl(entry);
    a.textContent = entry.q;
    chip.appendChild(a);
    const label = savedSearchFilterLabel(entry);
    if (label) {
      const s = document.createElement('span');
      s.className = 'ss-filter';
      s.textContent = label;
      chip.appendChild(s);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'saved-search-del';
    del.textContent = '×';
    del.title = 'この保存を削除';
    del.setAttribute('aria-label', `保存した検索「${entry.q}」を削除`);
    del.addEventListener('click', () => { removeSavedSearch(entry); renderSavedSearches(); });
    chip.appendChild(del);
    chips.appendChild(chip);
  }
  const filters = getFilters();
  const hasQ = !!filters.q;
  bar.hidden = !hasQ && !list.length;
  if (btn) {
    btn.hidden = !hasQ;
    const saved = hasQ && isSavedSearch(filters.q, filters);
    btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
    btn.textContent = saved ? '保存済み（押すと解除）' : 'この検索を保存';
  }
}

function init() {
  populateRegionSelect();
  restoreFilters();
  bindEvents();
  const saveBtn = document.getElementById('saveSearchBtn');
  if (saveBtn) {
    saveBtn.addEventListener('click', () => {
      const filters = getFilters();
      if (!filters.q) return;
      if (isSavedSearch(filters.q, filters)) removeSavedSearch({ q: filters.q, filters });
      else saveSearch(filters.q, filters);
      renderSavedSearches();
    });
  }
  renderSavedSearches();
  initSearchViewBar();
  initHeaderSearch({ onSubmit: () => doSearch(true) });
  // v1.47 体感速度改善：検索バックエンドの設定（/api/search-config）を
  // ページ表示直後に先読みしておく。doSearch はこの設定の確定を待って
  // から最初の検索リクエストを出すため、セッション初回だけ設定取得の
  // 往復（Render 1往復分）が検索のクリティカルパスに乗っていた。
  // 先読みしても結果は sessionStorage に1時間キャッシュされる既存仕様の
  // 範囲で、余分なリクエストは増えない。
  getSearchConfig();

  const q = params.get('q');
  if (q) doSearch(false);
  else {
    document.getElementById('resultGrid').innerHTML =
      `<div class="empty-state"><p>キーワードを入力して検索してください。</p></div>`;
  }
}

init();
})();
