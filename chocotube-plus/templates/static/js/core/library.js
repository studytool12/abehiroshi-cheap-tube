/* ===== LIBRARY: Subscriptions & History ===== */

const LIB_SUBS_KEY = 'chocotube_subs';
const LIB_HIST_KEY = 'chocotube_history';
const LIB_HIST_MAX = 1000;

const SEARCH_HIST_KEY = 'chocotube_search_history';
const SEARCH_HIST_MAX = 20;

function getSearchHistory() {
  try { const v = JSON.parse(localStorage.getItem(SEARCH_HIST_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function addSearchHistory(q) {
  if (isSecretMode()) return;
  if (!q || !q.trim()) return;
  const term = q.trim();
  let hist = getSearchHistory().filter(h => h !== term);
  hist.unshift(term);
  if (hist.length > SEARCH_HIST_MAX) hist.length = SEARCH_HIST_MAX;
  localStorage.setItem(SEARCH_HIST_KEY, JSON.stringify(hist));
}

function clearSearchHistory() {
  localStorage.removeItem(SEARCH_HIST_KEY);
}

function getSubscriptions() {
  try { const v = JSON.parse(localStorage.getItem(LIB_SUBS_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function isSubscribed(authorId) {
  return getSubscriptions().some(s => s.authorId === authorId);
}

function toggleSubscription(channel) {
  const subs = getSubscriptions();
  const idx = subs.findIndex(s => s.authorId === channel.authorId);
  let nowSubscribed;
  if (idx >= 0) {
    subs.splice(idx, 1);
    nowSubscribed = false;
  } else {
    subs.unshift({ ...channel, subscribedAt: Date.now() });
    nowSubscribed = true;
  }
  localStorage.setItem(LIB_SUBS_KEY, JSON.stringify(subs));
  // 登録フィードのキャッシュは登録一覧でキー分けされていないため、
  // 追加・解除のどちらでも捨てる（以前は追加したチャンネルが最大1時間
  // フィードに出てこなかった）。
  try { localStorage.removeItem('chocotube_subs_feed'); } catch {}
  try { localStorage.removeItem('chocotube_subs_fresh'); } catch {}
  return nowSubscribed;
}

function getHistory() {
  try { const v = JSON.parse(localStorage.getItem(LIB_HIST_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function addHistory(video) {
  if (isSecretMode()) return;
  const hist = getHistory().filter(h => h.videoId !== video.videoId);
  hist.unshift({ ...video, watchedAt: Date.now() });
  if (hist.length > LIB_HIST_MAX) hist.length = LIB_HIST_MAX;
  localStorage.setItem(LIB_HIST_KEY, JSON.stringify(hist));
}

function clearHistory() {
  localStorage.removeItem(LIB_HIST_KEY);
}

/* ===== SHORTS HISTORY ===== */
const LIB_SHORTS_HIST_KEY = 'chocotube_shorts_history';
const LIB_SHORTS_HIST_MAX = 500;

function getShortsHistory() {
  try { const v = JSON.parse(localStorage.getItem(LIB_SHORTS_HIST_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function addShortsHistory(video) {
  if (isSecretMode()) return;
  const hist = getShortsHistory().filter(h => h.videoId !== video.videoId);
  hist.unshift({ ...video, watchedAt: Date.now() });
  if (hist.length > LIB_SHORTS_HIST_MAX) hist.length = LIB_SHORTS_HIST_MAX;
  localStorage.setItem(LIB_SHORTS_HIST_KEY, JSON.stringify(hist));
}

function clearShortsHistory() {
  localStorage.removeItem(LIB_SHORTS_HIST_KEY);
}

function exportLibrary() {
  const payload = {
    version: 2,
    exportedAt: new Date().toISOString(),
    subscriptions: getSubscriptions(),
    history: getHistory(),
    shortsHistory: getShortsHistory(),
    playlists: getPlaylists(),
    favorites: getFavorites(),
    favPlaylists: getFavoritePlaylists(),
    favMixes: getFavoriteMixes()
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `abehiroshi-cheap-library-${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function importLibrary(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (data.subscriptions && Array.isArray(data.subscriptions)) {
          const existing = getSubscriptions();
          const merged = data.subscriptions.filter(x => x && typeof x === 'object' && x.authorId);
          existing.forEach(s => { if (!merged.find(m => m.authorId === s.authorId)) merged.push(s); });
          localStorage.setItem(LIB_SUBS_KEY, JSON.stringify(merged));
          try { localStorage.removeItem('chocotube_subs_feed'); } catch {}
          try { localStorage.removeItem('chocotube_subs_fresh'); } catch {}
        }
        if (data.history && Array.isArray(data.history)) {
          const existing = getHistory();
          const ids = new Set(data.history.filter(x => x && typeof x === 'object').map(h => h.videoId));
          const merged = [...data.history.filter(x => x && typeof x === 'object'), ...existing.filter(h => !ids.has(h.videoId))];
          merged.sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
          if (merged.length > LIB_HIST_MAX) merged.length = LIB_HIST_MAX;
          localStorage.setItem(LIB_HIST_KEY, JSON.stringify(merged));
        }
        if (data.playlists && Array.isArray(data.playlists)) {
          const existing = getPlaylists();
          const ids = new Set(existing.map(p => p.id));
          const merged = [...existing, ...data.playlists.filter(x => x && typeof x === 'object').filter(p => !ids.has(p.id))];
          localStorage.setItem(LIB_PL_KEY, JSON.stringify(merged));
        }
        if (data.favorites && Array.isArray(data.favorites)) {
          const existing = getFavorites();
          const ids = new Set(existing.map(v => v.videoId));
          const merged = [...existing, ...data.favorites.filter(x => x && typeof x === 'object').filter(v => !ids.has(v.videoId))];
          localStorage.setItem(LIB_FAV_KEY, JSON.stringify(merged));
        }
        if (data.favPlaylists && Array.isArray(data.favPlaylists)) {
          const existing = getFavoritePlaylists();
          const ids = new Set(existing.map(p => p.playlistId));
          const merged = [...existing, ...data.favPlaylists.filter(x => x && typeof x === 'object').filter(p => !ids.has(p.playlistId))];
          localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(merged));
        }
        if (data.favMixes && Array.isArray(data.favMixes)) {
          const existing = getFavoriteMixes();
          const ids = new Set(existing.map(m => m.mixId));
          const merged = [...existing, ...data.favMixes.filter(x => x && typeof x === 'object').filter(m => !ids.has(m.mixId))];
          localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(merged));
        }
        if (data.shortsHistory && Array.isArray(data.shortsHistory)) {
          const existing = getShortsHistory();
          const ids = new Set(data.shortsHistory.filter(x => x && typeof x === 'object').map(h => h.videoId));
          const merged = [...data.shortsHistory.filter(x => x && typeof x === 'object'), ...existing.filter(h => !ids.has(h.videoId))];
          merged.sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
          if (merged.length > LIB_SHORTS_HIST_MAX) merged.length = LIB_SHORTS_HIST_MAX;
          localStorage.setItem(LIB_SHORTS_HIST_KEY, JSON.stringify(merged));
        }
        resolve();
      } catch (err) { reject(err); }
    };
    reader.onerror = reject;
    reader.readAsText(file);
  });
}

/* ===== FAVORITES ===== */

const LIB_FAV_KEY = 'chocotube_favorites';

function getFavorites() {
  try { const v = JSON.parse(localStorage.getItem(LIB_FAV_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function isFavorite(videoId) {
  return getFavorites().some(v => v.videoId === videoId);
}

function toggleFavorite(video) {
  const favs = getFavorites();
  const idx = favs.findIndex(v => v.videoId === video.videoId);
  if (idx >= 0) {
    favs.splice(idx, 1);
    localStorage.setItem(LIB_FAV_KEY, JSON.stringify(favs));
    return false;
  } else {
    favs.unshift({ ...video, favoritedAt: Date.now() });
    localStorage.setItem(LIB_FAV_KEY, JSON.stringify(favs));
    return true;
  }
}

function removeFavorite(videoId) {
  const favs = getFavorites().filter(v => v.videoId !== videoId);
  localStorage.setItem(LIB_FAV_KEY, JSON.stringify(favs));
}

/* ===== FAVORITES: PLAYLISTS ===== */

const LIB_FAV_PL_KEY = 'chocotube_fav_playlists';

function getFavoritePlaylists() {
  try { const v = JSON.parse(localStorage.getItem(LIB_FAV_PL_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function isFavoritePlaylist(playlistId) {
  return getFavoritePlaylists().some(p => p.playlistId === playlistId);
}

function toggleFavoritePlaylist(pl) {
  const favs = getFavoritePlaylists();
  const idx = favs.findIndex(p => p.playlistId === pl.playlistId);
  if (idx >= 0) {
    favs.splice(idx, 1);
    localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(favs));
    return false;
  } else {
    favs.unshift({ ...pl, favoritedAt: Date.now() });
    localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(favs));
    return true;
  }
}

function removeFavoritePlaylist(playlistId) {
  const favs = getFavoritePlaylists().filter(p => p.playlistId !== playlistId);
  localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(favs));
}

/* ===== FAVORITES: MIXES ===== */

const LIB_FAV_MIX_KEY = 'chocotube_fav_mixes';

function getFavoriteMixes() {
  try { const v = JSON.parse(localStorage.getItem(LIB_FAV_MIX_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function isFavoriteMix(mixId) {
  return getFavoriteMixes().some(m => m.mixId === mixId);
}

function toggleFavoriteMix(mix) {
  const favs = getFavoriteMixes();
  const idx = favs.findIndex(m => m.mixId === mix.mixId);
  if (idx >= 0) {
    favs.splice(idx, 1);
    localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(favs));
    return false;
  } else {
    favs.unshift({ ...mix, favoritedAt: Date.now() });
    localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(favs));
    return true;
  }
}

function removeFavoriteMix(mixId) {
  const favs = getFavoriteMixes().filter(m => m.mixId !== mixId);
  localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(favs));
}

/* ===== SETTINGS ===== */

const LIB_SETTINGS_KEY = 'chocotube_settings';

function getSettings() {
  const defaults = {
    defaultSpeed: 1, loop: false, autoplayNext: true, defaultVolume: 100, autoplay: true, savePosition: true,
    /* v2.02 自動送りフィルタ（既定は無効＝従来挙動） */
    autoNextMaxMin: 0, autoNextSkipRecent: false,
    /* v2.03 SponsorBlock（既定ON、スポンサーと自己宣伝のみ自動スキップ） */
    sponsorBlock: true,
    sponsorBlockCats: { sponsor: true, selfpromo: true, interaction: false,
      intro: false, outro: false, preview: false, music_offtopic: false,
      filler: false, poi_highlight: false },
    /* v2.05 アンビエントライト（既定OFF）／コーデック優先（auto=端末対応で判定） */
    ambientLight: false, codecPref: 'auto',
    searchRegion: 'JP', searchSort: 'relevance', searchDate: '', searchDuration: '',
    searchType: 'all', searchFeatures: '',
    searchIncludeShorts: true, searchSuggestions: true,
    thumbnailMode: 'proxy',
    /* プライバシー: シークレットモード / タイトル偽装（v1.5追加） */
    secretMode: false,
    titleDisguise: 'off',
    titleDisguiseCustom: '',
  };
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(LIB_SETTINGS_KEY) || '{}') }; }
  catch { return defaults; }
}

function saveSettings(s) {
  localStorage.setItem(LIB_SETTINGS_KEY, JSON.stringify(s));
}

/* ===== SECRET MODE =====
   オン中は視聴履歴・ショート履歴・検索履歴・再生位置を一切保存しない。
   判定は保存する側の関数（addHistory / addShortsHistory / addSearchHistory /
   savePosition）の入口で一括して行うため、呼び出し元の変更は不要。
   お気に入り・登録チャンネル・プレイリストはユーザーが明示的に行う操作の
  ため対象外。 */
function isSecretMode() {
  try { return !!getSettings().secretMode; } catch { return false; }
}

function clearAllPositions() {
  try { localStorage.removeItem(LIB_POSITIONS_KEY); } catch {}
}

/* ===== PLAYBACK POSITION ===== */

const LIB_POSITIONS_KEY = 'chocotube_positions';
const POSITIONS_TTL = 30 * 24 * 60 * 60 * 1000;

function getSavedPosition(videoId) {
  if (isSecretMode()) return 0;
  try {
    const raw = localStorage.getItem(LIB_POSITIONS_KEY);
    if (!raw) return 0;
    const positions = JSON.parse(raw);
    const entry = positions[videoId];
    if (!entry) return 0;
    if (Date.now() - entry.ts > POSITIONS_TTL) return 0;
    return entry.t || 0;
  } catch { return 0; }
}

function savePosition(videoId, time) {
  if (isSecretMode()) return;
  try {
    const raw = localStorage.getItem(LIB_POSITIONS_KEY);
    let positions = raw ? JSON.parse(raw) : {};
    // 壊れた値（null・配列等）が残っていると以後ずっと保存できなく
    // なるため、オブジェクトでなければ作り直す。
    if (!positions || typeof positions !== 'object' || Array.isArray(positions)) positions = {};
    const now = Date.now();
    Object.keys(positions).forEach(k => {
      if (now - ((positions[k] && positions[k].ts) || 0) > POSITIONS_TTL) delete positions[k];
    });
    if (time > 5) {
      positions[videoId] = { t: Math.floor(time), ts: now };
    } else {
      delete positions[videoId];
    }
    localStorage.setItem(LIB_POSITIONS_KEY, JSON.stringify(positions));
  } catch {}
}

function clearSavedPosition(videoId) {
  try {
    const raw = localStorage.getItem(LIB_POSITIONS_KEY);
    if (!raw) return;
    const positions = JSON.parse(raw);
    delete positions[videoId];
    localStorage.setItem(LIB_POSITIONS_KEY, JSON.stringify(positions));
  } catch {}
}

/* ===== PLAYLISTS ===== */

const LIB_PL_KEY = 'chocotube_playlists';

function getPlaylists() {
  try { const v = JSON.parse(localStorage.getItem(LIB_PL_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}

function getPlaylist(id) {
  return getPlaylists().find(p => p.id === id) || null;
}

function savePlaylists(pls) {
  localStorage.setItem(LIB_PL_KEY, JSON.stringify(pls));
}

function createPlaylist(name) {
  const pl = { id: 'pl_' + Date.now(), name: name.trim(), createdAt: Date.now(), videos: [] };
  const pls = getPlaylists();
  pls.unshift(pl);
  savePlaylists(pls);
  return pl;
}

function deletePlaylist(id) {
  savePlaylists(getPlaylists().filter(p => p.id !== id));
}

function renamePlaylist(id, name) {
  const pls = getPlaylists();
  const pl = pls.find(p => p.id === id);
  if (pl) { pl.name = name.trim(); savePlaylists(pls); }
}

function addVideoToPlaylist(id, video) {
  const pls = getPlaylists();
  const pl = pls.find(p => p.id === id);
  if (!pl) return;
  if (pl.videos.some(v => v.videoId === video.videoId)) return;
  pl.videos.push({ ...video, addedAt: Date.now() });
  savePlaylists(pls);
}

function removeVideoFromPlaylist(playlistId, videoId) {
  const pls = getPlaylists();
  const pl = pls.find(p => p.id === playlistId);
  if (!pl) return;
  pl.videos = pl.videos.filter(v => v.videoId !== videoId);
  savePlaylists(pls);
}

function isVideoInPlaylist(playlistId, videoId) {
  const pl = getPlaylist(playlistId);
  return pl ? pl.videos.some(v => v.videoId === videoId) : false;
}

function getPlaylistsContaining(videoId) {
  return getPlaylists().filter(p => p.videos.some(v => v.videoId === videoId)).map(p => p.id);
}

/**
 * header-search.js
 * 全ページ共通のヘッダー検索ボックス（サジェスト付き）を初期化する。
 *
 * 使い方:
 *   initHeaderSearch();                          // 選択時に /search?q=... へ遷移
 *   initHeaderSearch({ onSubmit: (q) => ... });  // コールバックでカスタム動作
 */
