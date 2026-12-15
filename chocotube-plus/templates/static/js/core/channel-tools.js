/* v2.48 チャンネルページ強化パック（純粋関数）
   取得済みのチャンネル動画を端末内だけで絞り込み・並び替えし、一括追加の
   計画とチャンネルのメモの整形を作る。通信・保存・DOM操作はしない。
   再取得はせず、元の動画配列も変えない。
   長さ・再生回数・投稿時刻の解釈と一括計画は search-tools.js
   （v2.47、こちらより先に読み込む）の純粋関数を再利用する。 */

var ABE_CHANNEL_SORTS = ['newest', 'views', 'shortest', 'longest', 'fetched'];
var ABE_CHANNEL_LENGTHS = ['all', 'short', 'medium', 'long'];
var ABE_CHANNEL_BULK_MAX = 10;
var ABE_CHANNEL_PREFS_KEY = 'abe_channel_view_prefs_v1';
var ABE_CHANNEL_NOTES_KEY = 'abe_channel_notes_v1';
var ABE_CHANNEL_NOTE_MAX = 200;
var ABE_CHANNEL_NOTES_MAX = 500;

/* 既定は新着順（取得時の並びも既定は新しい順なので既定表示は不変）。
   'fetched' は取得順そのまま（サーバー側で人気順・古い順に
   切り替えたとき、その並びを壊さないための受け皿）。 */
function abeChannelNormalizePrefs(raw) {
  var p = (raw && typeof raw === 'object') ? raw : {};
  return {
    sort: ABE_CHANNEL_SORTS.indexOf(p.sort) >= 0 ? p.sort : 'newest',
    length: ABE_CHANNEL_LENGTHS.indexOf(p.length) >= 0 ? p.length : 'all',
    hideWatched: !!p.hideWatched,
  };
}

function _abeChannelSet(v) {
  if (v instanceof Set) return v;
  return new Set(Array.isArray(v) ? v : []);
}

/* 絞り込み。opts: {query, length, hideWatched, watchedIds, secretMode}
   タイトル検索は空白AND・全角/カナ正規化。長さチップは検索画面と
   同じ境界（4分未満/4〜20分/20分以上）で、長さ不明は「すべて」のみ。
   シークレットモードでは視聴履歴と照合しない（視聴済み除外は無効）。 */
function abeChannelFilter(videos, opts) {
  var list = Array.isArray(videos) ? videos : [];
  var o = opts || {};
  var length = ABE_CHANNEL_LENGTHS.indexOf(o.length) >= 0 ? o.length : 'all';
  var secret = !!o.secretMode;
  var watched = _abeChannelSet(o.watchedIds);
  var terms = abeSearchNormalizeText(o.query).split(' ').filter(Boolean);
  return list.filter(function (video) {
    if (!video || typeof video !== 'object') return false;
    if (terms.length) {
      var title = abeSearchNormalizeText(video.title);
      for (var i = 0; i < terms.length; i++) {
        if (title.indexOf(terms[i]) < 0) return false;
      }
    }
    if (length !== 'all' && abeSearchLengthBucket(video) !== length) return false;
    if (!secret && o.hideWatched && video.videoId
        && watched.has(video.videoId)) return false;
    return true;
  });
}

/* 並び替え表示。元データは変えず、同順位は元の並びを保つ（安定）。
   再生回数・投稿時刻・長さが不明なものはどの順でも末尾。
   未知の値と 'fetched' は取得順のまま。 */
function abeChannelSort(videos, sort, now) {
  var list = (Array.isArray(videos) ? videos : []).slice();
  if (ABE_CHANNEL_SORTS.indexOf(sort) < 0 || sort === 'fetched') return list;
  var decorated = list.map(function (video, i) { return { video: video, i: i }; });
  function key(d) {
    var v = d.video || {};
    if (sort === 'views') return abeSearchViewCount(v);
    if (sort === 'newest') return abeSearchPublishedTs(v, now);
    var len = abeSearchLengthSec(v);
    if (!len) return sort === 'shortest' ? Infinity : -1;
    return len;
  }
  decorated.sort(function (a, b) {
    var ka = key(a), kb = key(b);
    var diff = sort === 'shortest' ? ka - kb : kb - ka;
    return diff !== 0 && Number.isFinite(diff) ? diff : a.i - b.i;
  });
  return decorated.map(function (d) { return d.video; });
}

function abeChannelApply(videos, opts) {
  var o = opts || {};
  return abeChannelSort(abeChannelFilter(videos, o), o.sort, o.now);
}

/* 一括追加の計画（検索画面と同じ規則）: 表示順に走査して新規最大
   limit 件、既存・表示内重複と上限超過は数えて返す。 */
function abeChannelBulkPlan(videos, existingIds, opts) {
  var o = opts || {};
  return abeSearchBulkPlan(videos, existingIds, {
    limit: o.limit || ABE_CHANNEL_BULK_MAX,
    maxTotal: o.maxTotal,
    currentCount: o.currentCount,
  });
}

/* ===== チャンネルのメモ =====
   { チャンネルID: {text, ts} } の形。IDは安全な文字だけ、本文は
   前後空白を除いて最大200文字、件数は最大500（新しい順に残す）。 */
function abeChannelNoteIdOk(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(id);
}
function abeChannelNotesSanitize(raw) {
  var out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  var entries = [];
  Object.keys(raw).forEach(function (id) {
    if (!abeChannelNoteIdOk(id)) return;
    var v = raw[id];
    var text = '';
    var ts = 0;
    if (typeof v === 'string') {
      text = v;
    } else if (v && typeof v === 'object') {
      text = String(v.text || '');
      ts = Number(v.ts) || 0;
    }
    text = text.trim().slice(0, ABE_CHANNEL_NOTE_MAX);
    if (!text) return;
    entries.push({ id: id, text: text,
                   ts: Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : 0 });
  });
  entries.sort(function (a, b) { return b.ts - a.ts; });
  entries.slice(0, ABE_CHANNEL_NOTES_MAX).forEach(function (e) {
    out[e.id] = { text: e.text, ts: e.ts };
  });
  return out;
}
function abeChannelNoteGet(notes, id) {
  var clean = abeChannelNotesSanitize(notes);
  return (abeChannelNoteIdOk(id) && clean[id]) ? clean[id].text : '';
}
/* メモの設定・削除（空文字で削除）。元のオブジェクトは変えず新しい
   ものを返す。シークレットモードでは記録しない（そのまま返す）。
   戻り値が null のときはID不正で保存不可。 */
function abeChannelNoteSet(notes, id, text, ts, secretMode) {
  if (!abeChannelNoteIdOk(id)) return null;
  var out = abeChannelNotesSanitize(notes);
  if (secretMode) return out;
  var clean = String(text == null ? '' : text).trim()
    .slice(0, ABE_CHANNEL_NOTE_MAX);
  if (!clean) {
    delete out[id];
    return out;
  }
  var at = Number(ts);
  out[id] = { text: clean,
              ts: Number.isFinite(at) && at > 0 ? Math.floor(at) : 0 };
  return abeChannelNotesSanitize(out);
}
/* バックアップ取り込み用: 同じチャンネルは新しい方（ts大）を残す。
   追加・更新された件数を返す。 */
function abeChannelNotesMerge(current, incoming) {
  var out = abeChannelNotesSanitize(current);
  var inc = abeChannelNotesSanitize(incoming);
  var changed = 0;
  Object.keys(inc).forEach(function (id) {
    if (!out[id] || inc[id].ts > out[id].ts) {
      out[id] = inc[id];
      changed++;
    }
  });
  return { notes: abeChannelNotesSanitize(out), changed: changed };
}
