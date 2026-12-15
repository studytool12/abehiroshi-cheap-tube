/* ===== LIBRARY: Subscriptions & History ===== */

const LIB_SUBS_KEY = 'chocotube_subs';
const LIB_HIST_KEY = 'chocotube_history';
const LIB_HIST_MAX = 1000;

const SEARCH_HIST_KEY = 'chocotube_search_history';
const SEARCH_HIST_MAX = 20;

function getSearchHistory() {
  try { const v = JSON.parse(localStorage.getItem(SEARCH_HIST_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()) : []; } catch { return []; }
}

function addSearchHistory(q) {
  if (isSecretMode()) return;
  if (!q || !q.trim()) return;
  const term = q.trim();
  let hist = getSearchHistory().filter(h => h !== term);
  hist.unshift(term);
  if (hist.length > SEARCH_HIST_MAX) hist.length = SEARCH_HIST_MAX;
  localStorage.setItem(SEARCH_HIST_KEY, JSON.stringify(hist));
  _libSyncDirty();
}

function clearSearchHistory() {
  localStorage.removeItem(SEARCH_HIST_KEY);
  _libTombstoneClear('search');
}

function removeSearchHistoryTerm(term) {
  const t = String(term || '').trim();
  if (!t) return false;
  const hist = getSearchHistory();
  const next = hist.filter(h => h !== t);
  if (next.length === hist.length) return false;
  localStorage.setItem(SEARCH_HIST_KEY, JSON.stringify(next));
  _libSyncDirty();
  return true;
}

/* ===== SAVED SEARCHES (v2.28) =====
   検索語＋絞り込みを名前付きで保存し、ワンタップで再実行できる。
   端末内のみ（完全バックアップには含める）。値はホワイトリストで正規化し、
   壊れた保存値・取り込みデータで画面が壊れないようにする。 */
const SAVED_SEARCH_KEY = 'abe_saved_searches_v1';
const SAVED_SEARCH_MAX = 30;
const _SAVED_SEARCH_FILTERS = {
  sort_by: ['relevance', 'rating', 'upload_date', 'view_count'],
  date: ['', 'hour', 'today', 'week', 'month', 'year'],
  duration: ['', 'short', 'medium', 'long'],
  type: ['all', 'video', 'channel', 'playlist', 'movie', 'show'],
};
const _SAVED_SEARCH_FEATURES = ['hd', '4k', 'live', 'subtitles', 'hdr', '360', 'vr180', '3d', 'creative_commons'];

function normalizeSavedSearch(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const q = String(entry.q || '').trim().slice(0, 200);
  if (!q) return null;
  const raw = (entry.filters && typeof entry.filters === 'object') ? entry.filters : entry;
  const filters = {};
  for (const [key, allowed] of Object.entries(_SAVED_SEARCH_FILTERS)) {
    const v = String(raw[key] || '');
    filters[key] = allowed.includes(v) ? v : allowed[0];
  }
  const feats = String(raw.features || '').split(',')
    .map(s => s.trim()).filter(s => _SAVED_SEARCH_FEATURES.includes(s));
  filters.features = [...new Set(feats)].join(',');
  const region = String(raw.region || '').trim().toUpperCase();
  filters.region = /^[A-Z]{2}$/.test(region) ? region : 'JP';
  const savedAt = Number(entry.savedAt);
  return { q, filters, savedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : 0 };
}

function savedSearchSignature(entry) {
  const e = normalizeSavedSearch(entry);
  if (!e) return '';
  const f = e.filters;
  return [e.q, f.sort_by, f.date, f.duration, f.type, f.features, f.region].join('\u0001');
}

function getSavedSearches() {
  let list = [];
  try {
    const v = JSON.parse(localStorage.getItem(SAVED_SEARCH_KEY) || '[]');
    if (Array.isArray(v)) list = v;
  } catch { list = []; }
  const seen = new Set(); const out = [];
  for (const item of list) {
    const e = normalizeSavedSearch(item);
    if (!e) continue;
    const sig = savedSearchSignature(e);
    if (seen.has(sig)) continue;
    seen.add(sig); out.push(e);
    if (out.length >= SAVED_SEARCH_MAX) break;
  }
  return out;
}

function _storeSavedSearches(list) {
  localStorage.setItem(SAVED_SEARCH_KEY, JSON.stringify(list.slice(0, SAVED_SEARCH_MAX)));
}

function saveSearch(q, filters) {
  if (isSecretMode()) return null;
  const entry = normalizeSavedSearch({ q, filters, savedAt: Date.now() });
  if (!entry) return null;
  const sig = savedSearchSignature(entry);
  const list = getSavedSearches().filter(e => savedSearchSignature(e) !== sig);
  list.unshift(entry);
  _storeSavedSearches(list);
  return entry;
}

function removeSavedSearch(entry) {
  const sig = savedSearchSignature(entry);
  if (!sig) return false;
  const list = getSavedSearches();
  const next = list.filter(e => savedSearchSignature(e) !== sig);
  if (next.length === list.length) return false;
  _storeSavedSearches(next);
  return true;
}

function isSavedSearch(q, filters) {
  const sig = savedSearchSignature({ q, filters });
  return !!sig && getSavedSearches().some(e => savedSearchSignature(e) === sig);
}

function mergeSavedSearches(incoming) {
  if (!Array.isArray(incoming)) return 0;
  const bySig = new Map();
  for (const e of [...getSavedSearches(), ...incoming]) {
    const n = normalizeSavedSearch(e);
    if (!n) continue;
    const sig = savedSearchSignature(n);
    const cur = bySig.get(sig);
    if (!cur || n.savedAt > cur.savedAt) bySig.set(sig, n);
  }
  const merged = [...bySig.values()].sort((a, b) => b.savedAt - a.savedAt);
  _storeSavedSearches(merged);
  return merged.length;
}

function savedSearchUrl(entry) {
  const e = normalizeSavedSearch(entry);
  if (!e) return '/search';
  const p = new URLSearchParams();
  p.set('q', e.q);
  const f = e.filters;
  if (f.sort_by !== 'relevance') p.set('sort_by', f.sort_by);
  if (f.date) p.set('date', f.date);
  if (f.duration) p.set('duration', f.duration);
  if (f.type !== 'all') p.set('type', f.type);
  if (f.features) p.set('features', f.features);
  if (f.region !== 'JP') p.set('region', f.region);
  return '/search?' + p.toString();
}

function savedSearchFilterLabel(entry) {
  const e = normalizeSavedSearch(entry);
  if (!e) return '';
  const f = e.filters; const parts = [];
  const sort = { rating: '評価順', upload_date: '投稿日順', view_count: '再生回数順' }[f.sort_by];
  if (sort) parts.push(sort);
  const date = { hour: '1時間以内', today: '今日', week: '今週', month: '今月', year: '今年' }[f.date];
  if (date) parts.push(date);
  const dur = { short: '短い', medium: '普通の長さ', long: '長い' }[f.duration];
  if (dur) parts.push(dur);
  const type = { video: '動画', channel: 'チャンネル', playlist: '再生リスト', movie: '映画', show: '番組' }[f.type];
  if (type) parts.push(type);
  if (f.features) parts.push(f.features.split(',').join('・'));
  if (f.region !== 'JP') parts.push(f.region);
  return parts.join(' / ');
}

/* ===== VIDEO NOTES (v2.29) =====
   動画ごとの時刻付きメモ。端末内だけに保存しサーバーへ送らない。 */
const VIDEO_NOTES_KEY = 'abe_video_notes_v1';
const VIDEO_NOTES_PER_VIDEO_MAX = 200;
const VIDEO_NOTE_TEXT_MAX = 500;

function normalizeVideoNote(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const t = Number(entry.t);
  const text = String(entry.text || '').trim().slice(0, VIDEO_NOTE_TEXT_MAX);
  if (!Number.isFinite(t) || t < 0 || t > 24 * 3600 || !text) return null;
  const id = String(entry.id || '').slice(0, 40) ||
    (Math.floor(t * 1000) + '-' + text.length);
  return { id, t: Math.floor(t), text, ts: Number(entry.ts) || 0 };
}

function getAllVideoNotes() {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(VIDEO_NOTES_KEY) || '{}') || {}; } catch {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [vid, list] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid) || !Array.isArray(list)) continue;
    const notes = list.map(normalizeVideoNote).filter(Boolean)
      .sort((a, b) => a.t - b.t || a.ts - b.ts)
      .slice(0, VIDEO_NOTES_PER_VIDEO_MAX);
    if (notes.length) out[vid] = notes;
  }
  return out;
}

function saveAllVideoNotes(all) {
  try { localStorage.setItem(VIDEO_NOTES_KEY, JSON.stringify(all || {})); } catch {}
}

function getVideoNotes(videoId) {
  return getAllVideoNotes()[videoId] || [];
}

function addVideoNote(videoId, t, text) {
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(String(videoId || ''))) return null;
  const note = normalizeVideoNote({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    t, text, ts: Date.now(),
  });
  if (!note) return null;
  const all = getAllVideoNotes();
  const list = all[videoId] || [];
  if (list.length >= VIDEO_NOTES_PER_VIDEO_MAX) return null;
  list.push(note);
  all[videoId] = list.sort((a, b) => a.t - b.t || a.ts - b.ts);
  saveAllVideoNotes(all);
  return note;
}

function removeVideoNote(videoId, noteId) {
  const all = getAllVideoNotes();
  if (!all[videoId]) return false;
  const before = all[videoId].length;
  all[videoId] = all[videoId].filter(n => n.id !== noteId);
  if (!all[videoId].length) delete all[videoId];
  saveAllVideoNotes(all);
  return all[videoId] === undefined || before !== (all[videoId] || []).length;
}

/* バックアップ取り込み用: 既存と統合し、追加件数を返す。 */
function mergeVideoNotes(incoming) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return 0;
  const all = getAllVideoNotes();
  let added = 0;
  for (const [vid, list] of Object.entries(incoming)) {
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid) || !Array.isArray(list)) continue;
    const cur = all[vid] || [];
    const seen = new Set(cur.map(n => n.id));
    for (const raw of list) {
      const note = normalizeVideoNote(raw);
      if (!note || seen.has(note.id) || cur.length >= VIDEO_NOTES_PER_VIDEO_MAX) continue;
      cur.push(note); seen.add(note.id); added++;
    }
    if (cur.length) all[vid] = cur.sort((a, b) => a.t - b.t || a.ts - b.ts);
  }
  if (added) saveAllVideoNotes(all);
  return added;
}

/* v2.30: 全動画の時刻付きメモを横断検索（空白区切りAND・大小文字無視）。
   空クエリは新しい順に全件（上限200）。端末内のみ。 */
function searchAllVideoNotes(query) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const [videoId, list] of Object.entries(getAllVideoNotes())) {
    for (const n of list) {
      const hay = n.text.toLowerCase();
      if (terms.every(t => hay.includes(t))) {
        out.push({ videoId, id: n.id, t: n.t, text: n.text, ts: n.ts });
      }
    }
  }
  out.sort((a, b) => (b.ts - a.ts) || (a.t - b.t));
  return out.slice(0, 200);
}

function countAllVideoNotes() {
  return Object.values(getAllVideoNotes()).reduce((s, l) => s + l.length, 0);
}

/* ===== CHANNEL NOTES (v2.48) =====
   チャンネルごとのメモ。端末内だけに保存しサーバーへ送らない
   （完全バックアップには含める）。整形は channel-tools.js の
   純粋関数に寄せ、シークレットモードでは記録しない。 */
function getChannelNotes() {
  try {
    return abeChannelNotesSanitize(
      JSON.parse(localStorage.getItem(ABE_CHANNEL_NOTES_KEY) || '{}'));
  } catch { return {}; }
}
function getChannelNote(authorId) {
  return abeChannelNoteGet(getChannelNotes(), authorId);
}
/* 保存できたら true。空文字は削除。シークレットモード・ID不正は false */
function setChannelNote(authorId, text) {
  if (isSecretMode()) return false;
  const next = abeChannelNoteSet(
    getChannelNotes(), authorId, text, Date.now(), false);
  if (!next) return false;
  try {
    localStorage.setItem(ABE_CHANNEL_NOTES_KEY, JSON.stringify(next));
  } catch { return false; }
  return true;
}
/* バックアップ取り込み用: 統合して追加・更新件数を返す */
function mergeChannelNotes(incoming) {
  const merged = abeChannelNotesMerge(getChannelNotes(), incoming);
  if (merged.changed) {
    try {
      localStorage.setItem(ABE_CHANNEL_NOTES_KEY, JSON.stringify(merged.notes));
    } catch { return 0; }
  }
  return merged.changed;
}

/* ===== LIBRARY STATS (v2.28) =====
   端末内の履歴だけから集計する（サーバー送信なし）。 */
function computeLibraryStats(now) {
  const ts = Number(now) || Date.now();
  const hist = getHistory(); const shorts = getShortsHistory();
  const day = 24 * 60 * 60 * 1000;
  let last7d = 0; let last30d = 0; let totalLengthSec = 0;
  const byAuthor = new Map();
  for (const h of hist) {
    const at = Number(h.watchedAt) || 0;
    if (at && ts - at <= 7 * day && at <= ts) last7d++;
    if (at && ts - at <= 30 * day && at <= ts) last30d++;
    const len = Number(h.lengthSeconds);
    if (Number.isFinite(len) && len > 0 && len <= 24 * 3600) totalLengthSec += len;
    const author = String(h.author || '').trim();
    if (author) byAuthor.set(author, (byAuthor.get(author) || 0) + 1);
  }
  const topChannels = [...byAuthor.entries()]
    .map(([author, count]) => ({ author, count }))
    .sort((a, b) => b.count - a.count || a.author.localeCompare(b.author))
    .slice(0, 5);
  return {
    history: hist.length, shorts: shorts.length,
    favorites: getFavorites().length, watchLater: getWatchLater().length,
    subscriptions: getSubscriptions().length, playlists: getPlaylists().length,
    savedSearches: getSavedSearches().length,
    searchHistory: getSearchHistory().length,
    last7d, last30d, totalLengthSec, topChannels,
  };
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
    _libTombstone('subs', channel.authorId);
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
  _libSyncDirty();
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
  _libSyncDirty();
}

function clearHistory() {
  localStorage.removeItem(LIB_HIST_KEY);
  _libTombstoneClear('history');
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
  _libSyncDirty();
}

function clearShortsHistory() {
  localStorage.removeItem(LIB_SHORTS_HIST_KEY);
  try { localStorage.removeItem('abe_shorts_resume_v1'); } catch {}
  _libTombstoneClear('shorts');
}


/* ===== BACKUP v3 / OPML / 他アプリ取り込み (v2.09) =====
   完全バックアップ: 設定・検索履歴・再生位置・ブロッカー・表示の好みも含める。
   取り込みは既存データを消さず統合し、未知キー・型違い・巨大値は捨てる。
   OPML（YouTube / FreeTube 等）と FreeTube / NewPipe の登録JSONも読める。 */
const BACKUP_PREF_KEYS = ['ui-theme', 'abe_pref_density', 'abe_pref_accent', 'abe_pref_font_size',
  'abe_pref_quality', 'abe_pref_speed', 'abeCommentSort', 'abeCommentLocalSort'];
const BACKUP_THEMES = ['pro', 'midnight', 'graphite', 'ember'];

function _xmlEscape(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function _xmlUnescape(s) {
  return String(s == null ? '' : s).replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g,
      (m, n) => { const c = parseInt(n, 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; })
    .replace(/&amp;/g, '&');
}
function _channelIdFromUrl(url) {
  const m = String(url || '').match(/(?:channel_id=|\/channel\/)(UC[A-Za-z0-9_-]{10,})/);
  return m ? m[1] : '';
}
function buildOpmlSubscriptions(subs) {
  const lines = (Array.isArray(subs) ? subs : [])
    .filter(s => s && /^UC[A-Za-z0-9_-]{10,}$/.test(String(s.authorId || '')))
    .map(s => {
      const name = _xmlEscape(s.author || s.authorId);
      const feed = 'https://www.youtube.com/feeds/videos.xml?channel_id=' + s.authorId;
      return '    <outline text="' + name + '" title="' + name + '" type="rss" xmlUrl="'
        + feed + '" htmlUrl="https://www.youtube.com/channel/' + s.authorId + '"/>';
    });
  return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="1.0">\n  <head>\n'
    + '    <title>abehiroshi-cheap subscriptions</title>\n  </head>\n  <body>\n'
    + '    <outline text="YouTube Subscriptions" title="YouTube Subscriptions">\n'
    + lines.join('\n') + '\n    </outline>\n  </body>\n</opml>\n';
}
function parseOpmlSubscriptions(text) {
  const out = []; const seen = new Set();
  const tags = String(text || '').match(/<outline\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const attr = (name) => {
      const m = tag.match(new RegExp(name + '\\s*=\\s*"([^"]*)"', 'i'))
        || tag.match(new RegExp(name + "\\s*=\\s*'([^']*)'", 'i'));
      return m ? _xmlUnescape(m[1]) : '';
    };
    const id = _channelIdFromUrl(attr('xmlUrl')) || _channelIdFromUrl(attr('htmlUrl'));
    if (!id || seen.has(id) || out.length >= 2000) continue;
    seen.add(id);
    out.push({ authorId: id, author: (attr('title') || attr('text') || id).slice(0, 120) });
  }
  return out;
}
/* 自前形式 / FreeTube {subscriptions:[{id,name}]} / NewPipe
   {subscriptions:[{url,name}]} / 素の配列 を共通形へ。 */
function normalizeImportedSubscriptions(data) {
  const raw = Array.isArray(data) ? data
    : (data && Array.isArray(data.subscriptions) ? data.subscriptions : []);
  const out = []; const seen = new Set();
  for (const x of raw) {
    if (!x || typeof x !== 'object' || out.length >= 2000) continue;
    const id = String(x.authorId || x.id || _channelIdFromUrl(x.url) || '').trim();
    if (!/^UC[A-Za-z0-9_-]{10,}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ ...x, authorId: id,
      author: String(x.author || x.name || id).slice(0, 120) });
  }
  return out;
}
function sanitizeImportedSettings(raw, defaults) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const k of Object.keys(defaults || {})) {
    if (!(k in raw)) continue;
    const v = raw[k]; const d = defaults[k];
    if (typeof d === 'boolean' && typeof v === 'boolean') out[k] = v;
    else if (typeof d === 'number' && typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof d === 'string' && typeof v === 'string') out[k] = v.slice(0, 200);
    else if (d && typeof d === 'object' && v && typeof v === 'object' && !Array.isArray(v)) {
      const sub = {};
      for (const sk of Object.keys(d)) {
        if (typeof d[sk] === 'boolean' && typeof v[sk] === 'boolean') sub[sk] = v[sk];
      }
      out[k] = { ...d, ...sub };
    }
  }
  return out;
}
function sanitizeImportedPrefs(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const k of BACKUP_PREF_KEYS) {
    const v = raw[k];
    if (typeof v !== 'string' || !v || v.length > 32 || !/^[A-Za-z0-9_.-]+$/.test(v)) continue;
    if (k === 'ui-theme' && !BACKUP_THEMES.includes(v)) continue;
    out[k] = v;
  }
  return out;
}
function _mergeSubscriptions(incoming) {
  const existing = getSubscriptions();
  const have = new Set(existing.map(s => s.authorId));
  const added = incoming.filter(s => !have.has(s.authorId));
  if (added.length) {
    localStorage.setItem(LIB_SUBS_KEY, JSON.stringify([...added, ...existing]));
    try { localStorage.removeItem('chocotube_subs_feed'); } catch {}
    try { localStorage.removeItem('chocotube_subs_fresh'); } catch {}
  }
  return added.length;
}
function exportOpml() {
  const blob = new Blob([buildOpmlSubscriptions(getSubscriptions())],
    { type: 'text/x-opml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `abehiroshi-cheap-subscriptions-${new Date().toISOString().slice(0,10)}.opml`;
  a.click();
  URL.revokeObjectURL(url);
}

/* ===== 書き出し・整理パック (v2.37) =====
   履歴CSV／保存一覧テキストの書き出しと、重複整理・古い履歴の削除。
   すべて端末内処理のみ（サーバー・Workerへの変更なし）。 */

/* 動画IDとして安全な文字だけか（URLに埋め込んでよいか） */
function _isSafeVideoId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id);
}
function _videoWatchUrl(videoId) {
  return _isSafeVideoId(videoId)
    ? 'https://www.youtube.com/watch?v=' + videoId : '';
}
/* watchedAt（ms数値・数値文字列・日付文字列）をISO文字列へ。不正・欠落は空 */
function _watchedAtIso(value) {
  let ms = NaN;
  if (typeof value === 'number') ms = value;
  else if (typeof value === 'string' && value.trim()) {
    ms = /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : Date.parse(value);
  }
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}
/* CSVセル: 数式インジェクション対策（先頭が = + - @ タブ CR なら ' を付ける）
   ＋ カンマ・引用符・改行を含む場合は引用符で囲む */
function _csvCell(value) {
  let s = String(value == null ? '' : value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function buildHistoryCsv(history) {
  const rows = [['見た日時', 'タイトル', 'チャンネル', '動画ID', 'URL', '長さ(秒)']];
  for (const h of (Array.isArray(history) ? history : [])) {
    if (!h || typeof h !== 'object') continue;
    const len = (typeof h.lengthSeconds === 'number'
      || (typeof h.lengthSeconds === 'string' && h.lengthSeconds.trim()))
      ? Number(h.lengthSeconds) : NaN;
    rows.push([
      _watchedAtIso(h.watchedAt),
      h.title == null ? '' : String(h.title),
      h.author == null ? '' : String(h.author),
      h.videoId == null ? '' : String(h.videoId),
      _videoWatchUrl(h.videoId),
      Number.isFinite(len) && len >= 0 ? String(len) : '',
    ]);
  }
  return rows.map(r => r.map(_csvCell).join(',')).join('\r\n') + '\r\n';
}
/* テキスト一覧用に改行・タブを空白へ寄せる（1動画=タイトル行+URL行） */
function _textLine(value) {
  return String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').trim();
}
function buildVideoListText(title, videos) {
  const lines = ['# ' + (_textLine(title) || '一覧'), ''];
  for (const v of (Array.isArray(videos) ? videos : [])) {
    if (!v || typeof v !== 'object') continue;
    const label = _textLine(v.title) || _textLine(v.videoId);
    if (!label) continue;
    lines.push(label);
    const url = _videoWatchUrl(v.videoId);
    if (url) lines.push(url);
    lines.push('');
  }
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}
function buildPlaylistsText(playlists) {
  const sections = [];
  for (const pl of (Array.isArray(playlists) ? playlists : [])) {
    if (!pl || typeof pl !== 'object') continue;
    const name = _textLine(pl.name) || '名前のないプレイリスト';
    sections.push(buildVideoListText('マイプレイリスト: ' + name,
      Array.isArray(pl.videos) ? pl.videos : []));
  }
  return sections.join('\n');
}
function _downloadTextFile(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}
/* 視聴履歴をCSVで書き出す。空なら何もせず false（呼び出し側で案内） */
function exportHistoryCsv() {
  const history = getHistory();
  if (!history.length) return false;
  // BOM付きでExcelの文字化けを防ぐ
  return _downloadTextFile('\uFEFF' + buildHistoryCsv(history),
    `abehiroshi-cheap-history-${new Date().toISOString().slice(0, 10)}.csv`,
    'text/csv;charset=utf-8');
}
/* お気に入り・あとで見る・マイプレイリストをテキストで書き出す */
function exportSavedListsText() {
  const favorites = getFavorites();
  const watchLater = getWatchLater();
  const playlists = getPlaylists();
  const playlistVideos = playlists.reduce((n, pl) =>
    n + (pl && Array.isArray(pl.videos) ? pl.videos.length : 0), 0);
  if (!favorites.length && !watchLater.length && !playlistVideos) return false;
  const sections = [];
  if (favorites.length) sections.push(buildVideoListText('お気に入り', favorites));
  if (watchLater.length) sections.push(buildVideoListText('あとで見る', watchLater));
  if (playlistVideos) sections.push(buildPlaylistsText(playlists));
  return _downloadTextFile(sections.join('\n'),
    `abehiroshi-cheap-saved-lists-${new Date().toISOString().slice(0, 10)}.txt`,
    'text/plain;charset=utf-8');
}
/* 先頭（新しい方）を残して重複を除く。キー欠落の項目は消さない */
function _dedupeByKey(list, key) {
  const seen = new Set();
  const out = [];
  let removed = 0;
  for (const item of (Array.isArray(list) ? list : [])) {
    const id = item && typeof item === 'object' ? item[key] : null;
    if (id) {
      if (seen.has(id)) { removed++; continue; }
      seen.add(id);
    }
    out.push(item);
  }
  return { list: out, removed };
}
/* ライブラリ全体の重複を整理し、除去件数の内訳を返す。
   同じIDが1件残るため墓標は付けない。変更があったものだけ保存する */
function dedupeLibrary() {
  const counts = { history: 0, shorts: 0, favorites: 0, watchLater: 0,
    subscriptions: 0, playlistVideos: 0, total: 0 };
  const targets = [
    ['history', LIB_HIST_KEY, getHistory(), 'videoId'],
    ['shorts', LIB_SHORTS_HIST_KEY, getShortsHistory(), 'videoId'],
    ['favorites', LIB_FAV_KEY, getFavorites(), 'videoId'],
    ['watchLater', LIB_WL_KEY, getWatchLater(), 'videoId'],
    ['subscriptions', LIB_SUBS_KEY, getSubscriptions(), 'authorId'],
  ];
  let changed = false;
  for (const [name, storageKey, list, idKey] of targets) {
    const { list: deduped, removed } = _dedupeByKey(list, idKey);
    counts[name] = removed;
    if (removed) {
      localStorage.setItem(storageKey, JSON.stringify(deduped));
      changed = true;
    }
  }
  const playlists = getPlaylists();
  let playlistsChanged = false;
  const nextPlaylists = playlists.map(pl => {
    if (!pl || !Array.isArray(pl.videos)) return pl;
    const { list: videos, removed } = _dedupeByKey(pl.videos, 'videoId');
    if (!removed) return pl;
    counts.playlistVideos += removed;
    playlistsChanged = true;
    // updatedAtを進めて、同期先の古いコピーで重複が戻らないようにする
    return { ...pl, videos, updatedAt: Date.now() };
  });
  if (playlistsChanged) {
    localStorage.setItem(LIB_PL_KEY, JSON.stringify(nextPlaylists));
    changed = true;
  }
  counts.total = counts.history + counts.shorts + counts.favorites
    + counts.watchLater + counts.subscriptions + counts.playlistVideos;
  if (changed) _libSyncDirty();
  return counts;
}
/* days日より古い履歴・ショート履歴を削除し、件数の内訳を返す。
   watchedAt が不正・未来のものは消さない。削除分は墓標を付け、
   同期先の古いコピーで復活させない */
function pruneOldHistory(days, now) {
  const counts = { history: 0, shorts: 0, total: 0 };
  const d = Number(days);
  const nowMs = Number(now) || Date.now();
  if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(nowMs)) return counts;
  const cutoff = nowMs - d * 24 * 60 * 60 * 1000;
  const targets = [
    ['history', LIB_HIST_KEY, getHistory()],
    ['shorts', LIB_SHORTS_HIST_KEY, getShortsHistory()],
  ];
  for (const [name, storageKey, list] of targets) {
    const keep = [];
    const removed = [];
    for (const item of list) {
      const raw = item && item.watchedAt;
      const at = (typeof raw === 'number'
        || (typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw.trim())))
        ? Number(raw) : NaN;
      if (Number.isFinite(at) && at > 0 && at < cutoff && at <= nowMs) {
        removed.push(item);
      } else {
        keep.push(item);
      }
    }
    if (removed.length) {
      localStorage.setItem(storageKey, JSON.stringify(keep));
      removed.forEach(item => { if (item.videoId) _libTombstone(name, item.videoId); });
      counts[name] = removed.length;
    }
  }
  counts.total = counts.history + counts.shorts;
  return counts;
}

function exportLibrary() {
  let positions = {}; let blocker = null; const prefs = {};
  try { positions = JSON.parse(localStorage.getItem(LIB_POSITIONS_KEY) || '{}') || {}; } catch {}
  try { blocker = JSON.parse(localStorage.getItem('abe_blocker_v1') || 'null'); } catch {}
  for (const k of BACKUP_PREF_KEYS) {
    try { const v = localStorage.getItem(k); if (v != null) prefs[k] = v; } catch {}
  }
  const payload = {
    version: 3,
    exportedAt: new Date().toISOString(),
    subscriptions: getSubscriptions(),
    history: getHistory(),
    shortsHistory: getShortsHistory(),
    playlists: getPlaylists(),
    favorites: getFavorites(),
    favPlaylists: getFavoritePlaylists(),
    favMixes: getFavoriteMixes(),
    watchLater: getWatchLater(),
    settings: getSettings(),
    searchHistory: getSearchHistory(),
    savedSearches: getSavedSearches(),
    videoNotes: getAllVideoNotes(),
    channelNotes: getChannelNotes(),
    positions: (positions && typeof positions === 'object' && !Array.isArray(positions)) ? positions : {},
    blocker,
    prefs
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
        const text = String(e.target.result || '');
        if (text.trimStart().startsWith('<')) {
          const subs = parseOpmlSubscriptions(text);
          if (!subs.length) throw new Error('no subscriptions in OPML');
          resolve({ subscriptions: _mergeSubscriptions(subs) });
          return;
        }
        const data = JSON.parse(text);
        const summary = { subscriptions: _mergeSubscriptions(normalizeImportedSubscriptions(data)) };
        if (data && !Array.isArray(data)) {
          const settings = sanitizeImportedSettings(data.settings, getSettings());
          if (Object.keys(settings).length) {
            saveSettings({ ...getSettings(), ...settings });
            summary.settings = Object.keys(settings).length;
          }
          const prefs = sanitizeImportedPrefs(data.prefs);
          for (const k of Object.keys(prefs)) {
            try { localStorage.setItem(k, prefs[k]); } catch {}
          }
          if (Object.keys(prefs).length) summary.prefs = Object.keys(prefs).length;
          if (Array.isArray(data.searchHistory)) {
            const merged = [...data.searchHistory.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 200)),
              ...getSearchHistory()];
            const dedup = [...new Set(merged)].slice(0, SEARCH_HIST_MAX);
            localStorage.setItem(SEARCH_HIST_KEY, JSON.stringify(dedup));
            summary.searchHistory = dedup.length;
          }
          if (Array.isArray(data.savedSearches)) {
            summary.savedSearches = mergeSavedSearches(data.savedSearches);
          }
          if (data.videoNotes && typeof data.videoNotes === 'object') {
            summary.videoNotes = mergeVideoNotes(data.videoNotes);
          }
          if (data.channelNotes && typeof data.channelNotes === 'object'
              && !Array.isArray(data.channelNotes)) {
            summary.channelNotes = mergeChannelNotes(data.channelNotes);
          }
          if (data.positions && typeof data.positions === 'object' && !Array.isArray(data.positions)) {
            let cur = {};
            try { cur = JSON.parse(localStorage.getItem(LIB_POSITIONS_KEY) || '{}') || {}; } catch {}
            if (!cur || typeof cur !== 'object' || Array.isArray(cur)) cur = {};
            let n = 0;
            for (const [vid, ent] of Object.entries(data.positions)) {
              if (n >= 2000 || !/^[A-Za-z0-9_-]{6,20}$/.test(vid)) continue;
              if (!ent || typeof ent !== 'object') continue;
              const t = Number(ent.t); const ts = Number(ent.ts);
              if (!Number.isFinite(t) || t <= 5 || !Number.isFinite(ts)) continue;
              if (Date.now() - ts > POSITIONS_TTL) continue;
              if (!cur[vid] || ts > (Number(cur[vid].ts) || 0)) { cur[vid] = { t: Math.floor(t), ts }; n++; }
            }
            if (n) localStorage.setItem(LIB_POSITIONS_KEY, JSON.stringify(cur));
            summary.positions = n;
          }
          if (data.blocker && typeof data.blocker === 'object') {
            let cur = { channels: [], keywords: [] };
            try { cur = JSON.parse(localStorage.getItem('abe_blocker_v1') || 'null') || cur; } catch {}
            const chans = Array.isArray(cur.channels) ? cur.channels : [];
            const kws = Array.isArray(cur.keywords) ? cur.keywords : [];
            for (const c of (Array.isArray(data.blocker.channels) ? data.blocker.channels : [])) {
              if (!c || typeof c !== 'object' || chans.length >= 200) continue;
              const id = String(c.id || '').trim().slice(0, 64);
              const name = String(c.name || '').trim().slice(0, 120);
              if ((!id && !name) || chans.some(x => (id && x.id === id)
                  || (name && String(x.name || '').toLowerCase() === name.toLowerCase()))) continue;
              chans.push({ id, name });
            }
            for (const k of (Array.isArray(data.blocker.keywords) ? data.blocker.keywords : [])) {
              const kw = String(k || '').trim().slice(0, 80);
              if (!kw || kws.length >= 200
                  || kws.some(x => String(x).toLowerCase() === kw.toLowerCase())) continue;
              kws.push(kw);
            }
            localStorage.setItem('abe_blocker_v1', JSON.stringify({ channels: chans, keywords: kws }));
            summary.blocker = chans.length + kws.length;
          }
        }
        if (data && !Array.isArray(data) && data.history && Array.isArray(data.history)) {
          const existing = getHistory();
          const ids = new Set(data.history.filter(x => x && typeof x === 'object').map(h => h.videoId));
          const merged = [...data.history.filter(x => x && typeof x === 'object'), ...existing.filter(h => !ids.has(h.videoId))];
          merged.sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
          if (merged.length > LIB_HIST_MAX) merged.length = LIB_HIST_MAX;
          localStorage.setItem(LIB_HIST_KEY, JSON.stringify(merged));
        }
        if (data && !Array.isArray(data) && data.playlists && Array.isArray(data.playlists)) {
          const existing = getPlaylists();
          const ids = new Set(existing.map(p => p.id));
          const merged = [...existing, ...data.playlists.filter(x => x && typeof x === 'object').filter(p => !ids.has(p.id))];
          localStorage.setItem(LIB_PL_KEY, JSON.stringify(merged));
        }
        if (data && !Array.isArray(data) && data.favorites && Array.isArray(data.favorites)) {
          const existing = getFavorites();
          const ids = new Set(existing.map(v => v.videoId));
          const merged = [...existing, ...data.favorites.filter(x => x && typeof x === 'object').filter(v => !ids.has(v.videoId))];
          localStorage.setItem(LIB_FAV_KEY, JSON.stringify(merged));
        }
        if (data && !Array.isArray(data) && data.favPlaylists && Array.isArray(data.favPlaylists)) {
          const existing = getFavoritePlaylists();
          const ids = new Set(existing.map(p => p.playlistId));
          const merged = [...existing, ...data.favPlaylists.filter(x => x && typeof x === 'object').filter(p => !ids.has(p.playlistId))];
          localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(merged));
        }
        if (data && !Array.isArray(data) && data.favMixes && Array.isArray(data.favMixes)) {
          const existing = getFavoriteMixes();
          const ids = new Set(existing.map(m => m.mixId));
          const merged = [...existing, ...data.favMixes.filter(x => x && typeof x === 'object').filter(m => !ids.has(m.mixId))];
          localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(merged));
        }
        if (data && !Array.isArray(data) && Array.isArray(data.watchLater)) {
          const existing = getWatchLater();
          const ids = new Set(existing.map(v => v.videoId));
          const added = data.watchLater.filter(x => x && typeof x === 'object' && x.videoId)
            .filter(v => !ids.has(v.videoId));
          const merged = [...existing, ...added].slice(0, LIB_WL_MAX);
          localStorage.setItem(LIB_WL_KEY, JSON.stringify(merged));
          summary.watchLater = added.length;
        }
        if (data && !Array.isArray(data) && data.shortsHistory && Array.isArray(data.shortsHistory)) {
          const existing = getShortsHistory();
          const ids = new Set(data.shortsHistory.filter(x => x && typeof x === 'object').map(h => h.videoId));
          const merged = [...data.shortsHistory.filter(x => x && typeof x === 'object'), ...existing.filter(h => !ids.has(h.videoId))];
          merged.sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
          if (merged.length > LIB_SHORTS_HIST_MAX) merged.length = LIB_SHORTS_HIST_MAX;
          localStorage.setItem(LIB_SHORTS_HIST_KEY, JSON.stringify(merged));
        }
        resolve(summary);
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
    _libTombstone('favorites', video.videoId);
    return false;
  } else {
    favs.unshift({ ...video, favoritedAt: Date.now() });
    localStorage.setItem(LIB_FAV_KEY, JSON.stringify(favs));
    _libSyncDirty();
    return true;
  }
}

function removeFavorite(videoId) {
  const favs = getFavorites().filter(v => v.videoId !== videoId);
  localStorage.setItem(LIB_FAV_KEY, JSON.stringify(favs));
  _libTombstone('favorites', videoId);
}

/* ===== WATCH LATER (v2.24) =====
   「あとで見る」。お気に入り（好き）と違い、後で見る用の一時置き。
   アカウント同期・完全バックアップにも含める。削除は墓標で伝播。 */
const LIB_WL_KEY = 'chocotube_watch_later';
const LIB_WL_MAX = 500;

function getWatchLater() {
  try { const v = JSON.parse(localStorage.getItem(LIB_WL_KEY) || '[]'); return Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && x.videoId) : []; } catch { return []; }
}
function isWatchLater(videoId) {
  return getWatchLater().some(v => v.videoId === videoId);
}
function toggleWatchLater(video) {
  if (!video || !video.videoId) return false;
  const list = getWatchLater();
  const idx = list.findIndex(v => v.videoId === video.videoId);
  if (idx >= 0) {
    list.splice(idx, 1);
    localStorage.setItem(LIB_WL_KEY, JSON.stringify(list));
    _libTombstone('watchLater', video.videoId);
    return false;
  }
  list.unshift({ ...video, addedAt: Date.now() });
  if (list.length > LIB_WL_MAX) list.length = LIB_WL_MAX;
  localStorage.setItem(LIB_WL_KEY, JSON.stringify(list));
  _libSyncDirty();
  return true;
}
function removeWatchLater(videoId) {
  localStorage.setItem(LIB_WL_KEY,
    JSON.stringify(getWatchLater().filter(v => v.videoId !== videoId)));
  _libTombstone('watchLater', videoId);
}
function clearWatchLater() {
  getWatchLater().forEach(v => _libTombstone('watchLater', v.videoId));
  localStorage.removeItem(LIB_WL_KEY);
  _libSyncDirty();
}
/* 追加したあとに見た動画だけを取り除く（見た回数 n を返す）。 */
function pruneWatchedWatchLater() {
  const hist = new Map(getHistory().map(h => [h.videoId, Number(h.watchedAt) || 0]));
  const list = getWatchLater();
  const keep = list.filter(v => !((hist.get(v.videoId) || 0) > (Number(v.addedAt) || 0)));
  const removed = list.filter(v => !keep.includes(v));
  if (removed.length) {
    localStorage.setItem(LIB_WL_KEY, JSON.stringify(keep));
    removed.forEach(v => _libTombstone('watchLater', v.videoId));
  }
  return removed.length;
}
/* 続きから見る候補: 保存位置（5秒超・期限内）と履歴を突き合わせ、
   最後に見た順に返す。進捗率は長さが分かる場合だけ付ける。 */
function getResumeList(limit) {
  if (isSecretMode()) return [];
  let positions = {};
  try { positions = JSON.parse(localStorage.getItem(LIB_POSITIONS_KEY) || '{}') || {}; } catch {}
  if (!positions || typeof positions !== 'object' || Array.isArray(positions)) return [];
  const hist = new Map(getHistory().map(h => [h.videoId, h]));
  const out = [];
  for (const [videoId, ent] of Object.entries(positions)) {
    if (!ent || typeof ent !== 'object') continue;
    const t = Number(ent.t) || 0; const ts = Number(ent.ts) || 0;
    if (t <= 5 || Date.now() - ts > POSITIONS_TTL) continue;
    const meta = hist.get(videoId);
    if (!meta) continue; // タイトル不明の位置だけでは棚に出さない
    const len = Number(meta.lengthSeconds) || 0;
    if (len > 0 && t >= len - 10) continue; // ほぼ見終わりは出さない
    out.push({ ...meta, resumeAt: Math.floor(t), resumeTs: ts,
               resumePct: len > 0 ? Math.min(100, Math.round(t / len * 100)) : null });
  }
  out.sort((a, b) => b.resumeTs - a.resumeTs);
  return out.slice(0, limit || 12);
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
    _libTombstone('favPlaylists', pl.playlistId);
    return false;
  } else {
    favs.unshift({ ...pl, favoritedAt: Date.now() });
    localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(favs));
    _libSyncDirty();
    return true;
  }
}

function removeFavoritePlaylist(playlistId) {
  const favs = getFavoritePlaylists().filter(p => p.playlistId !== playlistId);
  localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(favs));
  _libTombstone('favPlaylists', playlistId);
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
    _libTombstone('favMixes', mix.mixId);
    return false;
  } else {
    favs.unshift({ ...mix, favoritedAt: Date.now() });
    localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(favs));
    _libSyncDirty();
    return true;
  }
}

function removeFavoriteMix(mixId) {
  const favs = getFavoriteMixes().filter(m => m.mixId !== mixId);
  localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(favs));
  _libTombstone('favMixes', mixId);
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
    /* v2.10 ローカル推薦（既定ON・端末内のみ）／ホバー先読み（既定ON） */
    localRecommend: true, hoverPrefetch: true,
    /* v2.11 低評価数表示（既定ON、Return YouTube Dislike） */
    showDislikes: true,
    /* v2.12 DeArrow（既定ON）／テレビモード（既定OFF） */
    dearrow: true, tvMode: false,
    /* v2.22 ミニプレイヤー（既定ON）／プレイリストのシャッフル・リピート */
    miniPlayer: true, playlistShuffle: false, playlistRepeat: 'off',
    /* v2.26 字幕サイズ（s/m/l、既定ふつう） */
    captionSize: 'm',
    searchRegion: 'JP', searchSort: 'relevance', searchDate: '', searchDuration: '',
    searchType: 'all', searchFeatures: '',
    searchIncludeShorts: true, searchSuggestions: true,
    thumbnailMode: 'proxy',
    /* v2.49 ホームの発見棚（既定すべてOFF＝検索専用の従来表示）。
       並び順はホームの上下ボタンで変え、ここに覚える */
    homeShelves: { recentFresh: false, watchLater: false, savedSearches: false },
    homeShelfOrder: ['recentFresh', 'watchLater', 'savedSearches'],
    /* v2.50 再生速度・音量の動画別／チャンネル別記憶（既定OFF）／
       ダブルタップ左右シークの秒数（既定10秒） */
    channelSpeedMemory: false, channelVolumeMemory: false,
    doubleTapSeekSec: 10,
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
    _libSyncDirty();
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
  _libSyncDirty();
}

function createPlaylist(name) {
  const pl = { id: 'pl_' + Date.now(), name: name.trim(), createdAt: Date.now(), updatedAt: Date.now(), videos: [] };
  const pls = getPlaylists();
  pls.unshift(pl);
  savePlaylists(pls);
  return pl;
}

function deletePlaylist(id) {
  savePlaylists(getPlaylists().filter(p => p.id !== id));
  _libTombstone('playlists', id);
}

function renamePlaylist(id, name) {
  const pls = getPlaylists();
  const pl = pls.find(p => p.id === id);
  if (pl) { pl.name = name.trim(); pl.updatedAt = Date.now(); savePlaylists(pls); }
}

function addVideoToPlaylist(id, video) {
  const pls = getPlaylists();
  const pl = pls.find(p => p.id === id);
  if (!pl) return;
  if (pl.videos.some(v => v.videoId === video.videoId)) return;
  pl.videos.push({ ...video, addedAt: Date.now() }); pl.updatedAt = Date.now();
  savePlaylists(pls);
}

function removeVideoFromPlaylist(playlistId, videoId) {
  const pls = getPlaylists();
  const pl = pls.find(p => p.id === playlistId);
  if (!pl) return;
  pl.videos = pl.videos.filter(v => v.videoId !== videoId);
  pl.updatedAt = Date.now();
  savePlaylists(pls);
}

function isVideoInPlaylist(playlistId, videoId) {
  const pl = getPlaylist(playlistId);
  return pl ? pl.videos.some(v => v.videoId === videoId) : false;
}

function getPlaylistsContaining(videoId) {
  return getPlaylists().filter(p => p.videos.some(v => v.videoId === videoId)).map(p => p.id);
}

/* ===== プレイリスト強化パック (v2.46) =====
   複製・統合・書き出し・URL一覧の読み込み。すべて端末内処理のみで、
   新規プレイリストとして保存する（元のプレイリストは変えない）。
   純粋な整形・集計は playlist-tools.js 側。 */
function _newPlaylistId() {
  return 'pl_' + Date.now() + '_'
    + Math.random().toString(36).slice(2, 8);
}
function _clonePlaylistVideos(videos) {
  return (Array.isArray(videos) ? videos : [])
    .filter(v => v && typeof v === 'object')
    .map(v => ({ ...v }));
}
function _insertPlaylist(name, videos) {
  const now = Date.now();
  const pl = { id: _newPlaylistId(),
    name: String(name || '').trim().slice(0, ABE_PL_NAME_MAX)
      || '名前のないプレイリスト',
    createdAt: now, updatedAt: now, videos };
  const pls = getPlaylists();
  pls.unshift(pl);
  savePlaylists(pls);
  return pl;
}
/* 複製: 同じ動画一覧の新しいプレイリストを作る（元はそのまま） */
function duplicatePlaylist(id) {
  const src = getPlaylist(id);
  if (!src) return null;
  const name = abePlDuplicateName(src.name,
    getPlaylists().map(p => p.name));
  return _insertPlaylist(name, _clonePlaylistVideos(src.videos));
}
/* 統合: 2つを重複排除して新しいプレイリストとして保存（元は両方残す）。
   戻り値 {playlist, added, duplicates}（added=2つ目から増えた本数） */
function mergePlaylists(idA, idB, name) {
  const a = getPlaylist(idA);
  const b = getPlaylist(idB);
  if (!a || !b || idA === idB) return null;
  const merged = abePlMergeVideos(_clonePlaylistVideos(a.videos),
    _clonePlaylistVideos(b.videos));
  const plName = String(name || '').trim()
    || `${a.name} + ${b.name}`;
  const playlist = _insertPlaylist(plName, merged.videos);
  return { playlist, added: merged.added, duplicates: merged.duplicates };
}
/* URL一覧テキストから新しいプレイリストを作る。
   有効な動画が1本も無ければ保存せず null（件数は呼び出し側で案内）。
   戻り値 {playlist, added, invalid, duplicates, truncated} */
function importPlaylistFromText(name, text) {
  const parsed = abePlParseUrlList(text);
  if (!parsed.videos.length) return null;
  const now = Date.now();
  const videos = parsed.videos.map(v => ({
    videoId: v.videoId, title: v.title || v.videoId, author: '',
    addedAt: now,
  }));
  const playlist = _insertPlaylist(
    String(name || '').trim() || '読み込んだプレイリスト', videos);
  return { playlist, added: videos.length, invalid: parsed.invalid,
           duplicates: parsed.duplicates, truncated: parsed.truncated };
}
function _playlistFileName(name, ext) {
  const safe = String(name || '').replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim().slice(0, 60) || 'playlist';
  return `abehiroshi-cheap-${safe}.${ext}`;
}
/* 1つのプレイリストをテキスト／M3Uで書き出す。空なら false */
function exportPlaylistText(id) {
  const pl = getPlaylist(id);
  if (!pl || !Array.isArray(pl.videos) || !pl.videos.length) return false;
  return _downloadTextFile(abePlBuildText(pl.name, pl.videos),
    _playlistFileName(pl.name, 'txt'), 'text/plain;charset=utf-8');
}
function exportPlaylistM3u(id) {
  const pl = getPlaylist(id);
  if (!pl || !Array.isArray(pl.videos) || !pl.videos.length) return false;
  return _downloadTextFile(abePlBuildM3u(pl.name, pl.videos),
    _playlistFileName(pl.name, 'm3u'), 'audio/x-mpegurl;charset=utf-8');
}



/* v2.19: 全削除も墓標を残して同期先で復活させない */
function clearFavorites() {
  getFavorites().forEach(v => _libTombstone('favorites', v.videoId));
  localStorage.removeItem(LIB_FAV_KEY);
  _libSyncDirty();
}
function clearFavoritePlaylists() {
  getFavoritePlaylists().forEach(pl => _libTombstone('favPlaylists', pl.playlistId));
  localStorage.removeItem(LIB_FAV_PL_KEY);
  _libSyncDirty();
}
function clearFavoriteMixes() {
  getFavoriteMixes().forEach(m => _libTombstone('favMixes', m.mixId));
  localStorage.removeItem(LIB_FAV_MIX_KEY);
  _libSyncDirty();
}
function clearPlaylists() {
  getPlaylists().forEach(pl => _libTombstone('playlists', pl.id));
  localStorage.removeItem(LIB_PL_KEY);
  _libSyncDirty();
}
function clearSubscriptions() {
  getSubscriptions().forEach(c => _libTombstone('subs', c.authorId));
  localStorage.removeItem(LIB_SUBS_KEY);
  try { localStorage.removeItem('chocotube_subs_feed'); } catch {}
  try { localStorage.removeItem('chocotube_subs_fresh'); } catch {}
  _libSyncDirty();
}

/* ===== LIBRARY SYNC (v2.19) =====
   履歴・お気に入り・登録・プレイリスト・再生位置・検索履歴を
   個人アカウント／owner の棚（Worker KV）と同期する。
   - 共有VIP・一般は対象外（サーバーが 403 を返したらこのセッションでは止める）
   - シークレットモード中は同期しない（履歴を外に出さない）
   - 削除は墓標（tombstone）で伝播し、別端末の古いコピーで復活しない
   - push は楽観ロック（baseUpdatedAt）。競合したらマージし直して1回再送 */
const LIB_SYNC_TOMB_KEY = 'abe_lib_tombstones_v1';
const LIB_SYNC_BASE_KEY = 'abe_lib_sync_base';
const LIB_SYNC_AT_KEY = 'abe_lib_sync_at';
let _libSyncDisabled = false;
let _libSyncTimer = null;
let _libSyncRunning = false;

function _libTombstones() {
  try {
    const v = JSON.parse(localStorage.getItem(LIB_SYNC_TOMB_KEY) || '{}');
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  } catch { return {}; }
}
function _libSaveTombstones(t) {
  try { localStorage.setItem(LIB_SYNC_TOMB_KEY, JSON.stringify(t)); } catch {}
}
function _libTombstone(kind, id) {
  if (!id) return;
  const t = _libTombstones();
  if (!t[kind] || typeof t[kind] !== 'object') t[kind] = {};
  t[kind][id] = Date.now();
  _libSaveTombstones(t);
  _libSyncDirty();
}
function _libTombstoneClear(kind) {
  const t = _libTombstones();
  t[kind + 'ClearedAt'] = Date.now();
  _libSaveTombstones(t);
  _libSyncDirty();
}
function _libSyncDirty() {
  if (_libSyncDisabled) return;
  try { if (isSecretMode()) return; } catch {}
  if (_libSyncTimer) clearTimeout(_libSyncTimer);
  _libSyncTimer = setTimeout(() => { _libSyncTimer = null; syncLibraryNow(); }, 8000);
}

function _libSnapshot() {
  let positions = {};
  try { positions = JSON.parse(localStorage.getItem(LIB_POSITIONS_KEY) || '{}') || {}; } catch {}
  return {
    subs: getSubscriptions(),
    history: getHistory().slice(0, 300),
    shortsHistory: getShortsHistory().slice(0, 200),
    favorites: getFavorites(),
    favPlaylists: getFavoritePlaylists(),
    favMixes: getFavoriteMixes(),
    watchLater: getWatchLater(),
    playlists: getPlaylists(),
    positions,
    searchHistory: getSearchHistory(),
    tombstones: _libTombstones(),
  };
}

function _mergeTombstones(a, b) {
  const out = {};
  const cutoff = Date.now() - 180 * 24 * 60 * 60 * 1000;
  for (const src of [a || {}, b || {}]) {
    for (const [kind, val] of Object.entries(src)) {
      if (kind.endsWith('ClearedAt')) {
        const ts = Number(val) || 0;
        if (ts > cutoff) out[kind] = Math.max(out[kind] || 0, ts);
      } else if (val && typeof val === 'object') {
        if (!out[kind]) out[kind] = {};
        for (const [id, tsRaw] of Object.entries(val)) {
          const ts = Number(tsRaw) || 0;
          if (ts > cutoff) out[kind][id] = Math.max(out[kind][id] || 0, ts);
        }
      }
    }
  }
  return out;
}

/* idKey で統合し、tsKey の新しい方を残す。墓標より古い（=削除前に
   追加された）項目は落とす。並びは ts 降順。 */
function _mergeById(local, remote, idKey, tsKey, tomb, clearedAt, cap) {
  const map = new Map();
  for (const item of [...(remote || []), ...(local || [])]) {
    if (!item || typeof item !== 'object' || !item[idKey]) continue;
    const prev = map.get(item[idKey]);
    if (!prev || (Number(item[tsKey]) || 0) >= (Number(prev[tsKey]) || 0)) {
      map.set(item[idKey], item);
    }
  }
  let items = [...map.values()].filter(item => {
    const ts = Number(item[tsKey]) || 0;
    if (clearedAt && ts <= clearedAt) return false;
    const dead = tomb && tomb[item[idKey]];
    return !(dead && ts <= dead);
  });
  items.sort((x, y) => (Number(y[tsKey]) || 0) - (Number(x[tsKey]) || 0));
  if (cap) items = items.slice(0, cap);
  return items;
}

function mergeLibraryData(local, remote) {
  const tomb = _mergeTombstones(local.tombstones, remote && remote.tombstones);
  const r = remote || {};
  // プレイリストは updatedAt の新しい方を丸ごと採用（動画の出し入れ含む）
  const plMap = new Map();
  for (const pl of [...(r.playlists || []), ...(local.playlists || [])]) {
    if (!pl || typeof pl !== 'object' || !pl.id) continue;
    const prev = plMap.get(pl.id);
    const ts = Number(pl.updatedAt || pl.createdAt) || 0;
    if (!prev || ts >= (Number(prev.updatedAt || prev.createdAt) || 0)) plMap.set(pl.id, pl);
  }
  const playlists = [...plMap.values()].filter(pl => {
    const dead = tomb.playlists && tomb.playlists[pl.id];
    return !(dead && (Number(pl.updatedAt || pl.createdAt) || 0) <= dead);
  });
  // 再生位置は動画ごとに新しい ts を採用
  const positions = {};
  for (const src of [r.positions || {}, local.positions || {}]) {
    for (const [id, entry] of Object.entries(src)) {
      if (!entry || typeof entry !== 'object') continue;
      if (!positions[id] || (Number(entry.ts) || 0) >= (Number(positions[id].ts) || 0)) {
        positions[id] = entry;
      }
    }
  }
  // 検索履歴は統合（順序はローカル優先、クリア時刻より前のものは remote から戻さない）
  const searchCleared = tomb.searchClearedAt || 0;
  const seen = new Set();
  const searchHistory = [];
  for (const term of [...(local.searchHistory || []),
                      ...(searchCleared ? [] : (r.searchHistory || []))]) {
    if (typeof term !== 'string' || !term.trim() || seen.has(term)) continue;
    seen.add(term);
    searchHistory.push(term);
    if (searchHistory.length >= SEARCH_HIST_MAX) break;
  }
  return {
    subs: _mergeById(local.subs, r.subs, 'authorId', 'subscribedAt', tomb.subs, 0, 0),
    // v2.37: 古い履歴削除の個別墓標（tomb.history / tomb.shorts）も見る。
    // 再視聴して watchedAt が墓標より新しくなれば通常どおり残る
    history: _mergeById(local.history, r.history, 'videoId', 'watchedAt',
                        tomb.history, tomb.historyClearedAt || 0, LIB_HIST_MAX),
    shortsHistory: _mergeById(local.shortsHistory, r.shortsHistory, 'videoId',
                              'watchedAt', tomb.shorts,
                              tomb.shortsClearedAt || 0, LIB_SHORTS_HIST_MAX),
    favorites: _mergeById(local.favorites, r.favorites, 'videoId', 'favoritedAt',
                          tomb.favorites, 0, 0),
    favPlaylists: _mergeById(local.favPlaylists, r.favPlaylists, 'playlistId',
                             'favoritedAt', tomb.favPlaylists, 0, 0),
    favMixes: _mergeById(local.favMixes, r.favMixes, 'mixId', 'favoritedAt',
                         tomb.favMixes, 0, 0),
    watchLater: _mergeById(local.watchLater, r.watchLater, 'videoId', 'addedAt',
                           tomb.watchLater, 0, LIB_WL_MAX),
    playlists,
    positions,
    searchHistory,
    tombstones: tomb,
  };
}

function _libApply(data) {
  try {
    localStorage.setItem(LIB_SUBS_KEY, JSON.stringify(data.subs));
    localStorage.setItem(LIB_HIST_KEY, JSON.stringify(data.history));
    localStorage.setItem(LIB_SHORTS_HIST_KEY, JSON.stringify(data.shortsHistory));
    localStorage.setItem(LIB_FAV_KEY, JSON.stringify(data.favorites));
    localStorage.setItem(LIB_FAV_PL_KEY, JSON.stringify(data.favPlaylists));
    localStorage.setItem(LIB_FAV_MIX_KEY, JSON.stringify(data.favMixes));
    localStorage.setItem(LIB_WL_KEY, JSON.stringify(data.watchLater || []));
    localStorage.setItem(LIB_PL_KEY, JSON.stringify(data.playlists));
    localStorage.setItem(LIB_POSITIONS_KEY, JSON.stringify(data.positions));
    localStorage.setItem(SEARCH_HIST_KEY, JSON.stringify(data.searchHistory));
    _libSaveTombstones(data.tombstones || {});
  } catch {}
}

async function _libSyncPost(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  return { status: res.status, data };
}

async function syncLibraryNow() {
  if (_libSyncDisabled || _libSyncRunning) return false;
  try { if (isSecretMode()) return false; } catch {}
  _libSyncRunning = true;
  try {
    let base = Number(localStorage.getItem(LIB_SYNC_BASE_KEY)) || 0;
    const pull = await _libSyncPost('/api/library/pull', {});
    if (pull.status === 403) { _libSyncDisabled = true; return false; }
    if (pull.status !== 200 || !pull.data.ok) return false;
    let merged = mergeLibraryData(_libSnapshot(), pull.data.data);
    base = Number(pull.data.updatedAt) || 0;
    _libApply(merged);
    for (let attempt = 0; attempt < 2; attempt++) {
      const push = await _libSyncPost('/api/library/push', {
        data: { ...merged, history: merged.history.slice(0, 300),
                shortsHistory: merged.shortsHistory.slice(0, 200) },
        updatedAt: Date.now(),
        baseUpdatedAt: base,
      });
      if (push.status === 200 && push.data.ok) {
        try {
          localStorage.setItem(LIB_SYNC_BASE_KEY, String(push.data.updatedAt || Date.now()));
          localStorage.setItem(LIB_SYNC_AT_KEY, String(Date.now()));
        } catch {}
        return true;
      }
      if (push.status === 409 && push.data.data) {
        merged = mergeLibraryData(merged, push.data.data);
        _libApply(merged);
        base = Number(push.data.updatedAt) || 0;
        continue;
      }
      if (push.status === 403) _libSyncDisabled = true;
      return false;
    }
    return false;
  } catch {
    return false;
  } finally {
    _libSyncRunning = false;
  }
}

function librarySyncStatus() {
  const at = Number(localStorage.getItem(LIB_SYNC_AT_KEY)) || 0;
  return { disabled: _libSyncDisabled, lastSyncAt: at };
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => { syncLibraryNow(); }, 1500);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && _libSyncTimer) {
      clearTimeout(_libSyncTimer);
      _libSyncTimer = null;
      syncLibraryNow();
    }
  });
}

/**
 * header-search.js
 * 全ページ共通のヘッダー検索ボックス（サジェスト付き）を初期化する。
 *
 * 使い方:
 *   initHeaderSearch();                          // 選択時に /search?q=... へ遷移
 *   initHeaderSearch({ onSubmit: (q) => ... });  // コールバックでカスタム動作
 */
