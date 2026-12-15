/* ===== v2.44 トレンド・発見強化（純粋関数） =====
   取得済みトレンドを端末内だけで絞り込み・並び替えする。再取得なし。
   ここは通信・保存・DOMに触らない（Nodeテストでそのまま読める）。 */
var ABE_TREND_SORTS = ['recommended', 'views', 'newest', 'shortest'];
var ABE_TREND_LENGTHS = ['all', 'short', 'normal', 'long'];
var ABE_TREND_BULK_MAX = 10;
var ABE_TREND_PREFS_KEY = 'abe_trend_prefs_v1';

/* 全角・半角、大小文字、カタカナ・ひらがなの違いをそろえる */
function abeTrendNormalizeText(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase()
    .replace(/[ァ-ヶ]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0x60);
    })
    .replace(/\s+/g, ' ').trim();
}

function abeTrendTokens(query) {
  var q = abeTrendNormalizeText(query);
  return q ? q.split(' ').filter(Boolean) : [];
}

/* 長さ区分: ショート=90秒以内（isShortVideo と同じ基準）、
   長尺=20分以上、通常=その間、長さ不明（ライブ等）=unknown */
function abeTrendLengthBucket(video) {
  if (!video || typeof video !== 'object') return 'unknown';
  if (video.isShort || video.type === 'shortVideo' || video.type === 'short') return 'short';
  var len = Number(video.lengthSeconds);
  if (!Number.isFinite(len) || len <= 0) return 'unknown';
  if (len <= 90) return 'short';
  if (len >= 1200) return 'long';
  return 'normal';
}

/* 投稿時刻（ms）。published（秒/ミリ秒）→ publishedText（英/日）の順に読む。
   読めなければ 0（新しい順では末尾）。 */
function abeTrendPublishedTs(video, now) {
  if (!video || typeof video !== 'object') return 0;
  var base = Number(now) > 0 ? Number(now) : Date.now();
  var pub = Number(video.published);
  if (Number.isFinite(pub) && pub > 0) {
    var ts = pub < 1e12 ? pub * 1000 : pub;
    return ts <= base + 86400000 ? ts : 0;
  }
  var text = String(video.publishedText || '').trim();
  if (!text) return 0;
  var m = text.match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/i);
  var units = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5,
                week: 6048e5, month: 2592e6, year: 31536e6 };
  if (m) return base - Number(m[1]) * units[m[2].toLowerCase()];
  m = text.match(/(\d+)\s*(秒|分|時間|日|週間|か月|ヶ月|ヵ月|カ月|年)前/);
  var junits = { '秒': 1e3, '分': 6e4, '時間': 36e5, '日': 864e5,
                 '週間': 6048e5, 'か月': 2592e6, 'ヶ月': 2592e6,
                 'ヵ月': 2592e6, 'カ月': 2592e6, '年': 31536e6 };
  if (m) return base - Number(m[1]) * junits[m[2]];
  return 0;
}

function abeTrendNormalizePrefs(raw) {
  var p = (raw && typeof raw === 'object') ? raw : {};
  return {
    sort: ABE_TREND_SORTS.indexOf(p.sort) >= 0 ? p.sort : 'recommended',
    length: ABE_TREND_LENGTHS.indexOf(p.length) >= 0 ? p.length : 'all',
    hideWatched: !!p.hideWatched,
    hideSeenChannels: !!p.hideSeenChannels,
    subsOnly: !!p.subsOnly,
  };
}

function _abeTrendSet(v) {
  if (v instanceof Set) return v;
  return new Set(Array.isArray(v) ? v : []);
}
function _abeTrendNameSet(v) {
  var out = new Set();
  _abeTrendSet(v).forEach(function (n) {
    var t = abeTrendNormalizeText(n);
    if (t) out.add(t);
  });
  return out;
}
function _abeTrendChannelIn(video, ids, names) {
  if (video.authorId && ids.has(video.authorId)) return true;
  var name = abeTrendNormalizeText(video.author);
  return !!name && names.has(name);
}

/* 絞り込み。opts: {query,length,hideWatched,hideSeenChannels,subsOnly,
   watchedIds,seenChannelIds,seenChannelNames,subIds,subNames,secretMode}
   シークレットモードでは履歴照合（視聴済み・見たチャンネル）をしない。 */
function abeTrendFilter(videos, opts) {
  var list = Array.isArray(videos) ? videos : [];
  var o = opts || {};
  var tokens = abeTrendTokens(o.query);
  var length = ABE_TREND_LENGTHS.indexOf(o.length) >= 0 ? o.length : 'all';
  var secret = !!o.secretMode;
  var watched = _abeTrendSet(o.watchedIds);
  var seenIds = _abeTrendSet(o.seenChannelIds);
  var seenNames = _abeTrendNameSet(o.seenChannelNames);
  var subIds = _abeTrendSet(o.subIds);
  var subNames = _abeTrendNameSet(o.subNames);
  return list.filter(function (video) {
    if (!video || typeof video !== 'object') return false;
    if (tokens.length) {
      var hay = abeTrendNormalizeText(
        String(video.title || '') + ' ' + String(video.author || ''));
      for (var i = 0; i < tokens.length; i++) {
        if (hay.indexOf(tokens[i]) < 0) return false;
      }
    }
    if (length !== 'all' && abeTrendLengthBucket(video) !== length) return false;
    if (!secret && o.hideWatched && video.videoId && watched.has(video.videoId)) return false;
    if (!secret && o.hideSeenChannels
        && _abeTrendChannelIn(video, seenIds, seenNames)) return false;
    if (o.subsOnly && !_abeTrendChannelIn(video, subIds, subNames)) return false;
    return true;
  });
}

/* 並び替え。元データは変えず、同順位は元の並びを保つ（安定）。
   再生回数・投稿時刻・長さが不明なものは末尾。 */
function abeTrendSort(videos, sort, now) {
  var list = (Array.isArray(videos) ? videos : []).slice();
  if (ABE_TREND_SORTS.indexOf(sort) < 0 || sort === 'recommended') return list;
  var decorated = list.map(function (video, i) { return { video: video, i: i }; });
  function key(d) {
    var v = d.video || {};
    if (sort === 'views') {
      var n = Number(v.viewCount);
      return Number.isFinite(n) && n >= 0 ? n : -1;
    }
    if (sort === 'newest') return abeTrendPublishedTs(v, now);
    var len = Number(v.lengthSeconds);
    return Number.isFinite(len) && len > 0 ? len : Infinity;
  }
  decorated.sort(function (a, b) {
    var ka = key(a), kb = key(b);
    var diff = sort === 'shortest' ? ka - kb : kb - ka;
    return diff !== 0 && Number.isFinite(diff) ? diff : a.i - b.i;
  });
  return decorated.map(function (d) { return d.video; });
}

function abeTrendApply(videos, opts) {
  var o = opts || {};
  return abeTrendSort(abeTrendFilter(videos, o), o.sort, o.now);
}

/* 一括追加の計画。表示順に走査し、新規を最大 limit 件まで拾う。
   既存・表示内の重複と、上限（maxTotal - currentCount）超過は数えて返す。 */
function abeTrendBulkPlan(videos, existingIds, opts) {
  var o = opts || {};
  var limit = Math.max(0, Math.floor(Number(o.limit)) || ABE_TREND_BULK_MAX);
  var room = Infinity;
  if (Number.isFinite(Number(o.maxTotal))) {
    room = Math.max(0, Math.floor(Number(o.maxTotal))
      - Math.max(0, Math.floor(Number(o.currentCount)) || 0));
  }
  var cap = Math.min(limit, room);
  var seen = _abeTrendSet(existingIds);
  var add = [], skippedDup = 0, skippedCap = 0;
  var list = Array.isArray(videos) ? videos : [];
  for (var i = 0; i < list.length; i++) {
    var video = list[i];
    if (!video || !video.videoId) continue;
    if (add.length >= cap) {
      if (room < limit && !seen.has(video.videoId)) skippedCap++;
      if (add.length >= limit) break;
      continue;
    }
    if (seen.has(video.videoId)) { skippedDup++; continue; }
    seen.add(video.videoId);
    add.push(video);
  }
  return { add: add, skippedDup: skippedDup, skippedCap: skippedCap,
           cappedByTotal: room < limit };
}

/* ===== トレンド画面の配線 ===== */
;(() => {
  if (typeof document === 'undefined' || !document.body
      || !document.body.classList.contains('page-trending')) return;
let currentRegion = 'JP';
let currentCategory = '';
let rawData = [];
let displayed = [];
let loaded = false;
let prefs = loadPrefs();

function loadPrefs() {
  try {
    return abeTrendNormalizePrefs(
      JSON.parse(localStorage.getItem(ABE_TREND_PREFS_KEY) || 'null'));
  } catch (e) { return abeTrendNormalizePrefs(null); }
}
function savePrefs() {
  try { localStorage.setItem(ABE_TREND_PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
}
function secretMode() {
  try { return typeof isSecretMode === 'function' && isSecretMode(); }
  catch (e) { return false; }
}

function showLoading() {
  const grid = document.getElementById('trendingGrid');
  grid.innerHTML = '';
  for (let i = 0; i < 20; i++) grid.appendChild(createSkeletonCard());
}

function showError(msg) {
  const grid = document.getElementById('trendingGrid');
  grid.innerHTML = `<div class="error-state"><div class="error-icon">⚠️</div><p>${msg}</p></div>`;
  setCount('');
}

function setCount(text) {
  const el = document.getElementById('trendCount');
  if (el) el.textContent = text;
}

function filterOpts() {
  const secret = secretMode();
  const watchedIds = new Set(), seenIds = new Set(), seenNames = new Set();
  if (!secret && (prefs.hideWatched || prefs.hideSeenChannels)
      && typeof getHistory === 'function') {
    getHistory().forEach(h => {
      if (h.videoId) watchedIds.add(h.videoId);
      if (h.authorId) seenIds.add(h.authorId);
      if (h.author) seenNames.add(h.author);
    });
  }
  const subIds = new Set(), subNames = new Set();
  if (prefs.subsOnly && typeof getSubscriptions === 'function') {
    getSubscriptions().forEach(s => {
      if (s.authorId) subIds.add(s.authorId);
      if (s.author) subNames.add(s.author);
      if (s.name) subNames.add(s.name);
    });
  }
  const input = document.getElementById('trendFilterInput');
  return {
    query: input ? input.value : '',
    length: prefs.length, sort: prefs.sort,
    hideWatched: prefs.hideWatched,
    hideSeenChannels: prefs.hideSeenChannels,
    subsOnly: prefs.subsOnly, secretMode: secret,
    watchedIds, seenChannelIds: seenIds, seenChannelNames: seenNames,
    subIds, subNames,
  };
}

function hasActiveFilter() {
  const input = document.getElementById('trendFilterInput');
  return !!((input && input.value.trim()) || prefs.length !== 'all'
    || prefs.hideWatched || prefs.hideSeenChannels || prefs.subsOnly);
}

/* 取得済みデータの再描画だけ（再取得なし） */
function render() {
  if (!loaded) return;
  const grid = document.getElementById('trendingGrid');
  displayed = abeTrendApply(rawData, filterOpts());
  grid.innerHTML = '';
  const clearBtn = document.getElementById('trendClearBtn');
  if (clearBtn) clearBtn.hidden = !hasActiveFilter();
  const bulkDisabled = displayed.length === 0;
  ['trendQueueTopBtn', 'trendWlTopBtn'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.disabled = bulkDisabled;
  });
  if (!rawData.length) {
    setCount('0件');
    grid.innerHTML = `<div class="empty-state"><p>この地域のトレンド動画が見つかりませんでした。</p></div>`;
    return;
  }
  setCount(hasActiveFilter() || prefs.sort !== 'recommended'
    ? `${displayed.length}件（全${rawData.length}件）`
    : `${displayed.length}件`);
  if (!displayed.length) {
    grid.innerHTML = `<div class="empty-state"><p>条件に合う動画がありません。キーワードや絞り込みを変えてみてください。</p></div>`;
    return;
  }
  const missingIcons = [];
  displayed.forEach(video => {
    const card = createVideoCard(video);
    if (video.videoId && card.dataset) card.dataset.videoId = video.videoId;
    grid.appendChild(card);
    if (!video.authorThumbnails && video.authorId) {
      missingIcons.push({ card, authorId: video.authorId });
    }
  });
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);
}

async function loadTrending(region, category) {
  showLoading();
  setCount('');
  try {
    const endpoint = category
      ? `/api/trending/${category}?region=${region}`
      : `/api/trending?region=${region}`;
    const raw = await fetchMain(endpoint);
    rawData = Array.isArray(raw) ? raw : (raw.results || []);
    loaded = true;
    render();
  } catch (e) {
    loaded = false;
    rawData = [];
    displayed = [];
    showError('トレンド動画の取得に失敗しました。しばらく経ってから再試行してください。');
    console.error(e);
  }
}

function paintCardButtons(videoId, kind) {
  document.querySelectorAll('#trendingGrid .video-card').forEach(card => {
    if (!card.dataset || card.dataset.videoId !== videoId) return;
    const btn = kind === 'queue'
      ? card.querySelector('.card-queue-btn')
      : card.querySelector('.card-wl-btn:not(.card-queue-btn)');
    if (!btn) return;
    btn.classList.add('active');
    btn.setAttribute('aria-pressed', 'true');
    btn.title = kind === 'queue' ? 'キューから外す' : 'あとで見るから削除';
  });
}

function bulkAdd(kind) {
  if (!displayed.length) return;
  let plan;
  if (kind === 'queue') {
    if (typeof addToPlayQueue !== 'function') return;
    const queue = typeof getPlayQueue === 'function' ? getPlayQueue() : [];
    plan = abeTrendBulkPlan(displayed, queue.map(v => v.videoId), {
      limit: ABE_TREND_BULK_MAX,
      maxTotal: typeof PLAY_QUEUE_MAX === 'number' ? PLAY_QUEUE_MAX : 50,
      currentCount: queue.length,
    });
    plan.add.forEach(video => {
      addToPlayQueue({ videoId: video.videoId, title: video.title || '',
        author: video.author || '', lengthSeconds: video.lengthSeconds || 0 });
      paintCardButtons(video.videoId, 'queue');
    });
  } else {
    if (typeof toggleWatchLater !== 'function') return;
    const wl = typeof getWatchLater === 'function' ? getWatchLater() : [];
    plan = abeTrendBulkPlan(displayed, wl.map(v => v.videoId), {
      limit: ABE_TREND_BULK_MAX,
      maxTotal: typeof LIB_WL_MAX === 'number' ? LIB_WL_MAX : 500,
      currentCount: wl.length,
    });
    plan.add.forEach(video => {
      if (typeof isWatchLater === 'function' && isWatchLater(video.videoId)) return;
      toggleWatchLater({
        videoId: video.videoId, title: video.title || '',
        author: video.author || '', authorId: video.authorId || '',
        authorThumbnails: video.authorThumbnails || null,
        lengthSeconds: video.lengthSeconds || 0,
        videoThumbnails: video.videoThumbnails || null,
        viewCount: video.viewCount || 0,
        publishedText: video.publishedText || '',
      });
      paintCardButtons(video.videoId, 'wl');
    });
    document.dispatchEvent(new CustomEvent('abe:watchlater-changed', { detail: {} }));
  }
  const label = kind === 'queue' ? 'キュー' : 'あとで見る';
  let msg = plan.add.length
    ? `${label}に${plan.add.length}件追加しました`
    : `${label}に追加できる新しい動画がありませんでした`;
  const notes = [];
  if (plan.skippedDup) notes.push(`重複${plan.skippedDup}件をスキップ`);
  if (plan.skippedCap) notes.push(`上限のため${plan.skippedCap}件は未追加`);
  if (notes.length) msg += `（${notes.join('・')}）`;
  if (typeof showCopyToast === 'function') showCopyToast(msg);
}

function initToolbar() {
  const input = document.getElementById('trendFilterInput');
  const lengthSel = document.getElementById('trendLengthSelect');
  const sortSel = document.getElementById('trendSortSelect');
  const hideWatched = document.getElementById('trendHideWatched');
  const hideSeen = document.getElementById('trendHideSeenChannels');
  const subsOnly = document.getElementById('trendSubsOnly');
  if (lengthSel) lengthSel.value = prefs.length;
  if (sortSel) sortSel.value = prefs.sort;
  if (hideWatched) hideWatched.checked = prefs.hideWatched;
  if (hideSeen) hideSeen.checked = prefs.hideSeenChannels;
  if (subsOnly) subsOnly.checked = prefs.subsOnly;
  if (secretMode()) {
    [hideWatched, hideSeen].forEach(el => {
      if (!el) return;
      el.disabled = true;
      const label = el.closest('label');
      if (label) label.title = 'シークレットモード中は視聴履歴と照合しません';
    });
    const note = document.getElementById('trendSecretNote');
    if (note) note.hidden = false;
  }
  if (input) input.addEventListener('input', render);
  if (lengthSel) lengthSel.addEventListener('change', () => {
    prefs.length = lengthSel.value; savePrefs(); render();
  });
  if (sortSel) sortSel.addEventListener('change', () => {
    prefs.sort = sortSel.value; savePrefs(); render();
  });
  [[hideWatched, 'hideWatched'], [hideSeen, 'hideSeenChannels'],
   [subsOnly, 'subsOnly']].forEach(([el, key]) => {
    if (el) el.addEventListener('change', () => {
      prefs[key] = el.checked; savePrefs(); render();
    });
  });
  const clearBtn = document.getElementById('trendClearBtn');
  if (clearBtn) clearBtn.addEventListener('click', () => {
    if (input) input.value = '';
    prefs = { ...prefs, length: 'all', hideWatched: false,
              hideSeenChannels: false, subsOnly: false };
    if (lengthSel) lengthSel.value = 'all';
    [hideWatched, hideSeen, subsOnly].forEach(el => { if (el) el.checked = false; });
    savePrefs(); render();
  });
  const queueBtn = document.getElementById('trendQueueTopBtn');
  if (queueBtn) queueBtn.addEventListener('click', () => bulkAdd('queue'));
  const wlBtn = document.getElementById('trendWlTopBtn');
  if (wlBtn) wlBtn.addEventListener('click', () => bulkAdd('wl'));
}

function populateRegionSelect() {
  const sel = document.getElementById('regionSelect');
  [...COUNTRIES].sort((a, b) => a.name.localeCompare(b.name, 'ja')).forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.code;
    opt.textContent = `${c.name} (${c.code})`;
    if (c.code === 'JP') opt.selected = true;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => {
    currentRegion = sel.value;
    loadTrending(currentRegion, currentCategory);
  });
}

function initCategoryTabs() {
  const tabs = document.querySelectorAll('.category-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentCategory = tab.dataset.category;
      loadTrending(currentRegion, currentCategory);
    });
  });
}

function init() {
  populateRegionSelect();
  initCategoryTabs();
  initToolbar();
  loadTrending(currentRegion, currentCategory);
  initHeaderSearch();
}

init();
})();
