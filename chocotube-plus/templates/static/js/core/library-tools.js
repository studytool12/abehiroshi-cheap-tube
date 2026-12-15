/* v2.52 ライブラリ仕上げパック（純粋関数）
   お気に入り／あとで見るの並び替え・絞り込み表示、視聴履歴の
   チャンネル別まとめ、履歴の一括キュー追加の材料、ピン留めの判定。
   すべて端末内の保存データだけを扱い、通信・保存・DOM操作はしない。
   表示の並び替えは元の追加順（保存順）を変えない。 */

var ABE_LIB_VIEW_SORTS = ['added', 'title', 'length', 'channel'];
var ABE_LIB_FAV_SORT_KEY = 'abe_lib_fav_sort';
var ABE_LIB_WL_SORT_KEY = 'abe_lib_wl_sort';
var ABE_LIB_HIST_VIEW_KEY = 'abe_lib_hist_view';
var ABE_LIB_PINS_KEY = 'abe_lib_pins_v1';
var ABE_LIB_PIN_MAX = 10;
var ABE_LIB_QUEUE_BULK_MAX = 10;
var ABE_LIB_PIN_KINDS = ['fav-video', 'playlist'];

function abeLibNormalizeViewSort(mode) {
  return ABE_LIB_VIEW_SORTS.indexOf(mode) !== -1 ? mode : 'added';
}

/* 履歴の表示方法（既定は従来の日付別） */
function abeLibNormalizeHistView(mode) {
  return mode === 'channel' ? 'channel' : 'date';
}

/* 絞り込み＋並び替え表示。v2.46 のプレイリスト用純粋関数を再利用し、
   戻り値は {video, index}（indexは元の追加順の位置）。元配列は不変。 */
function abeLibViewVideos(videos, query, mode) {
  var m = abeLibNormalizeViewSort(mode);
  if (typeof abePlViewVideos === 'function') {
    return abePlViewVideos(videos, query, m);
  }
  var list = Array.isArray(videos) ? videos : [];
  var out = [];
  list.forEach(function (v, index) {
    if (v && typeof v === 'object') out.push({ video: v, index: index });
  });
  return out;
}

/* 動画の長さ（秒）。不正・不明は 0。 */
function abeLibVideoLength(v) {
  if (typeof abePlVideoLength === 'function') return abePlVideoLength(v);
  if (!v || typeof v !== 'object') return 0;
  var n = Number(v.lengthSeconds);
  return (Number.isFinite(n) && n > 0 && n <= 24 * 3600) ? Math.floor(n) : 0;
}

/* 合計時間の表示（例: 3661→「1時間1分」、600→「10分」、45→「45秒」） */
function abeLibFormatTotalDuration(sec) {
  var s = Math.max(0, Math.floor(Number(sec) || 0));
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  if (h) return h + '時間' + (m ? m + '分' : '');
  if (m) return m + '分' + (r ? r + '秒' : '');
  return r + '秒';
}

function _abeLibChannelKey(v) {
  var authorId = v && typeof v.authorId === 'string' ? v.authorId.trim() : '';
  if (/^[A-Za-z0-9_@.\-]{2,64}$/.test(authorId)) return 'id:' + authorId;
  var author = v && typeof v.author === 'string' ? v.author.trim() : '';
  if (author) {
    var norm = author;
    try { norm = norm.normalize('NFKC'); } catch (e) {}
    return 'name:' + norm.toLowerCase();
  }
  return 'unknown';
}

/* 視聴履歴をチャンネルごとにまとめる。
   戻り値: [{key, author, authorId, count, totalSec, knownCount, items}]
   件数の多い順（同数は合計時間の長い順→チャンネル名順→初出順）。
   グループ内の順序は元の履歴順のまま。元配列は不変。 */
function abeLibGroupHistoryByChannel(items) {
  var list = Array.isArray(items) ? items : [];
  var groups = [];
  var byKey = {};
  list.forEach(function (v) {
    if (!v || typeof v !== 'object') return;
    var key = _abeLibChannelKey(v);
    var g = byKey[key];
    if (!g) {
      g = {
        key: key,
        author: (typeof v.author === 'string' && v.author.trim())
          ? v.author.trim() : 'チャンネル不明',
        authorId: (typeof v.authorId === 'string'
          && /^[A-Za-z0-9_@.\-]{2,64}$/.test(v.authorId.trim()))
          ? v.authorId.trim() : '',
        count: 0, totalSec: 0, knownCount: 0, items: [],
        _first: groups.length,
      };
      byKey[key] = g;
      groups.push(g);
    }
    if (g.author === 'チャンネル不明'
        && typeof v.author === 'string' && v.author.trim()) {
      g.author = v.author.trim();
    }
    var len = abeLibVideoLength(v);
    g.count++;
    g.totalSec += len;
    if (len) g.knownCount++;
    g.items.push(v);
  });
  groups.sort(function (a, b) {
    return (b.count - a.count)
      || (b.totalSec - a.totalSec)
      || String(a.author).localeCompare(String(b.author), 'ja')
      || (a._first - b._first);
  });
  groups.forEach(function (g) { delete g._first; });
  return groups;
}

/* 一括キュー追加の対象: 表示中の先頭から、有効な動画IDだけを
   重複なしで最大 limit 件（既定10件）取り出す。 */
function abeLibTopForQueue(items, limit) {
  var raw = Number(limit);
  var max = Number.isFinite(raw)
    ? Math.min(50, Math.max(1, Math.floor(raw))) : ABE_LIB_QUEUE_BULK_MAX;
  var seen = {};
  var out = [];
  var list = Array.isArray(items) ? items : [];
  for (var i = 0; i < list.length && out.length < max; i++) {
    var v = list[i];
    /* {video, index} 形式も受け付ける */
    if (v && typeof v === 'object' && v.video && typeof v.video === 'object'
        && !v.videoId) v = v.video;
    if (!v || typeof v !== 'object') continue;
    var id = typeof v.videoId === 'string' ? v.videoId : '';
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id) || seen[id]) continue;
    seen[id] = 1;
    out.push(v);
  }
  return out;
}

/* ===== ピン留め（お気に入りの動画／マイプレイリスト、最大10件） =====
   保存形式: [{kind:'fav-video'|'playlist', id, pinnedAt}]（新しい順）。
   本体データは複製せず、IDだけを持つ。 */
function _abeLibPinIdOk(kind, id) {
  if (ABE_LIB_PIN_KINDS.indexOf(kind) === -1) return false;
  if (typeof id !== 'string' || !id) return false;
  if (kind === 'fav-video') return /^[A-Za-z0-9_-]{6,20}$/.test(id);
  return /^[A-Za-z0-9_.\-]{1,80}$/.test(id);
}

function abeLibNormalizePins(raw) {
  var list = Array.isArray(raw) ? raw : [];
  var seen = {};
  var out = [];
  for (var i = 0; i < list.length && out.length < ABE_LIB_PIN_MAX; i++) {
    var p = list[i];
    if (!p || typeof p !== 'object') continue;
    var kind = p.kind;
    var id = typeof p.id === 'string' ? p.id.trim() : '';
    if (!_abeLibPinIdOk(kind, id)) continue;
    var key = kind + ':' + id;
    if (seen[key]) continue;
    seen[key] = 1;
    var at = Number(p.pinnedAt);
    out.push({ kind: kind, id: id,
      pinnedAt: (Number.isFinite(at) && at > 0) ? Math.floor(at) : 0 });
  }
  return out;
}

function abeLibIsPinned(pins, kind, id) {
  return abeLibNormalizePins(pins).some(function (p) {
    return p.kind === kind && p.id === id;
  });
}

/* ピン留めの付け外し。戻り値 {pins, pinned, error}。
   上限（10件）に達しているときの新規追加は pins を変えず error:'full'。
   不正な kind/id は error:'invalid'。元配列は不変。 */
function abeLibTogglePin(pins, kind, id, nowMs) {
  var cur = abeLibNormalizePins(pins);
  var cleanId = typeof id === 'string' ? id.trim() : '';
  if (!_abeLibPinIdOk(kind, cleanId)) {
    return { pins: cur, pinned: false, error: 'invalid' };
  }
  var exists = cur.some(function (p) {
    return p.kind === kind && p.id === cleanId;
  });
  if (exists) {
    return {
      pins: cur.filter(function (p) {
        return !(p.kind === kind && p.id === cleanId);
      }),
      pinned: false, error: null,
    };
  }
  if (cur.length >= ABE_LIB_PIN_MAX) {
    return { pins: cur, pinned: false, error: 'full' };
  }
  var at = Number(nowMs);
  var pin = { kind: kind, id: cleanId,
    pinnedAt: (Number.isFinite(at) && at > 0) ? Math.floor(at) : 0 };
  return { pins: [pin].concat(cur), pinned: true, error: null };
}

/* ピン留めを本体データに解決する。消えた対象は除き、ピンの順序を保つ。
   戻り値: [{kind, id, pinnedAt, video?|playlist?}] */
function abeLibResolvePins(pins, favorites, playlists) {
  var favById = {};
  (Array.isArray(favorites) ? favorites : []).forEach(function (v) {
    if (v && typeof v === 'object' && typeof v.videoId === 'string'
        && !favById[v.videoId]) favById[v.videoId] = v;
  });
  var plById = {};
  (Array.isArray(playlists) ? playlists : []).forEach(function (pl) {
    if (pl && typeof pl === 'object' && typeof pl.id === 'string'
        && !plById[pl.id]) plById[pl.id] = pl;
  });
  var out = [];
  abeLibNormalizePins(pins).forEach(function (p) {
    if (p.kind === 'fav-video' && favById[p.id]) {
      out.push({ kind: p.kind, id: p.id, pinnedAt: p.pinnedAt,
        video: favById[p.id] });
    } else if (p.kind === 'playlist' && plById[p.id]) {
      out.push({ kind: p.kind, id: p.id, pinnedAt: p.pinnedAt,
        playlist: plById[p.id] });
    }
  });
  return out;
}

/* 本体が消えたピンを取り除いた保存用配列（上限の空きを戻す） */
function abeLibPrunePins(pins, favorites, playlists) {
  return abeLibResolvePins(pins, favorites, playlists).map(function (r) {
    return { kind: r.kind, id: r.id, pinnedAt: r.pinnedAt };
  });
}
