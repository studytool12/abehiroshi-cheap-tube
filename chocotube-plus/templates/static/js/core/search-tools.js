/* v2.47 検索強化パック（純粋関数）
   取得済みの検索結果を端末内だけで並び替え・絞り込みし、一括追加の計画と
   端末内サジェスト（検索履歴・保存した検索・登録チャンネル名）を作る。
   通信・保存・DOM操作はしない。再取得はせず、元の結果配列も変えない。 */

var ABE_SEARCH_SORTS = ['relevance', 'views', 'newest', 'shortest', 'longest'];
var ABE_SEARCH_LENGTHS = ['all', 'short', 'medium', 'long'];
var ABE_SEARCH_BULK_MAX = 10;
var ABE_SEARCH_PREFS_KEY = 'abe_search_view_prefs_v1';
var ABE_SEARCH_SUGGEST_MAX = 8;

/* 全角・大小・カタカナ/ひらがなの違いを吸収する正規化 */
function abeSearchNormalizeText(s) {
  var t = String(s == null ? '' : s);
  try { t = t.normalize('NFKC'); } catch (e) {}
  return t.toLowerCase().replace(/[ァ-ヶ]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0x60);
  }).replace(/\s+/g, ' ').trim();
}

function abeSearchNormalizePrefs(raw) {
  var p = (raw && typeof raw === 'object') ? raw : {};
  return {
    sort: ABE_SEARCH_SORTS.indexOf(p.sort) >= 0 ? p.sort : 'relevance',
    length: ABE_SEARCH_LENGTHS.indexOf(p.length) >= 0 ? p.length : 'all',
    hideWatched: !!p.hideWatched,
    subsOnly: !!p.subsOnly,
  };
}

/* 長さ（秒）。数値・数値文字列だけ受け付け、不正・0以下・24時間超は
   「不明」として 0。ライブ配信中も長さ不明として扱う。 */
function abeSearchLengthSec(video) {
  if (!video || typeof video !== 'object') return 0;
  if (video.liveNow || video.isLive) return 0;
  var raw = video.lengthSeconds;
  var n = (typeof raw === 'number'
    || (typeof raw === 'string' && raw.trim() !== '')) ? Number(raw) : NaN;
  return (Number.isFinite(n) && n > 0 && n <= 24 * 3600) ? Math.floor(n) : 0;
}

/* 長さ区分は既存の動画長フィルターと同じ境界:
   短い=4分未満 / 普通=4〜20分未満 / 長い=20分以上 / 不明=unknown */
function abeSearchLengthBucket(video) {
  var len = abeSearchLengthSec(video);
  if (!len) return 'unknown';
  if (len < 240) return 'short';
  if (len < 1200) return 'medium';
  return 'long';
}

/* 再生回数。数値・数値文字列・「1.2万」「3億」「1.5M」等の表記を読む。
   読めなければ -1（並び替えでは末尾）。 */
function abeSearchViewCount(video) {
  if (!video || typeof video !== 'object') return -1;
  var raw = video.viewCount;
  if (raw == null || raw === '') raw = video.views;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : -1;
  }
  var text = String(raw == null ? '' : raw).trim().replace(/,/g, '');
  if (!text) return -1;
  var m = text.match(/^(\d+(?:\.\d+)?)\s*(億|万|千|[KMBkmb])?/);
  if (!m) return -1;
  var mult = { '億': 1e8, '万': 1e4, '千': 1e3,
               k: 1e3, m: 1e6, b: 1e9 }[String(m[2] || '').toLowerCase()] || 1;
  var n = Number(m[1]) * mult;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : -1;
}

/* 投稿時刻（ms）。published（秒/ミリ秒）→ publishedText（英/日/日付）の
   順に読む。読めなければ 0（新しい順では末尾）。 */
function abeSearchPublishedTs(video, now) {
  if (!video || typeof video !== 'object') return 0;
  var base = Number(now) > 0 ? Number(now) : Date.now();
  var pub = Number(video.published);
  if (Number.isFinite(pub) && pub > 0) {
    var ts = pub < 1e12 ? pub * 1000 : pub;
    return ts <= base + 86400000 ? ts : 0;
  }
  var text = String(video.publishedText || '').trim();
  if (!text) return 0;
  if (/^(live|streamed live|ライブ配信中)/i.test(text)) return base;
  var units = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5,
                week: 6048e5, month: 2592e6, year: 31536e6 };
  var m = text.match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/i);
  if (m) return base - Number(m[1]) * units[m[2].toLowerCase()];
  var junits = { '秒': 1e3, '分': 6e4, '時間': 36e5, '日': 864e5,
                 '週間': 6048e5, '週': 6048e5, 'か月': 2592e6, 'ヶ月': 2592e6,
                 'ヵ月': 2592e6, 'カ月': 2592e6, '年': 31536e6 };
  m = text.match(/(\d+)\s*(秒|分|時間|日|週間|週|か月|ヶ月|ヵ月|カ月|年)前/);
  if (m) return base - Number(m[1]) * junits[m[2]];
  m = text.match(/(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})/);
  if (m) {
    var d = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d > 0 && d <= base + 86400000 ? d : 0;
  }
  return 0;
}

function _abeSearchSet(v) {
  if (v instanceof Set) return v;
  return new Set(Array.isArray(v) ? v : []);
}
function _abeSearchNameSet(v) {
  var out = new Set();
  _abeSearchSet(v).forEach(function (n) {
    var t = abeSearchNormalizeText(n);
    if (t) out.add(t);
  });
  return out;
}
function _abeSearchChannelIn(video, ids, names) {
  if (video.authorId && ids.has(video.authorId)) return true;
  var name = abeSearchNormalizeText(video.author || video.title);
  return !!name && names.has(name);
}

/* 追加絞り込み。opts: {length, hideWatched, subsOnly, watchedIds,
   subIds, subNames, secretMode}
   シークレットモードでは視聴履歴と照合しない（視聴済み除外は無効）。
   長さチップ選択時は長さ不明（チャンネル・再生リスト等）も除く。 */
function abeSearchFilter(results, opts) {
  var list = Array.isArray(results) ? results : [];
  var o = opts || {};
  var length = ABE_SEARCH_LENGTHS.indexOf(o.length) >= 0 ? o.length : 'all';
  var secret = !!o.secretMode;
  var watched = _abeSearchSet(o.watchedIds);
  var subIds = _abeSearchSet(o.subIds);
  var subNames = _abeSearchNameSet(o.subNames);
  return list.filter(function (video) {
    if (!video || typeof video !== 'object') return false;
    if (length !== 'all' && abeSearchLengthBucket(video) !== length) return false;
    if (!secret && o.hideWatched && video.videoId
        && watched.has(video.videoId)) return false;
    if (o.subsOnly && !_abeSearchChannelIn(video, subIds, subNames)) return false;
    return true;
  });
}

/* 並び替え。元データは変えず、同順位は元の並びを保つ（安定）。
   再生回数・投稿時刻・長さが不明なものはどの順でも末尾。 */
function abeSearchSort(results, sort, now) {
  var list = (Array.isArray(results) ? results : []).slice();
  if (ABE_SEARCH_SORTS.indexOf(sort) < 0 || sort === 'relevance') return list;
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

function abeSearchApply(results, opts) {
  var o = opts || {};
  return abeSearchSort(abeSearchFilter(results, o), o.sort, o.now);
}

/* 一括追加の計画。表示順に走査し、新規を最大 limit 件まで拾う。
   既存・表示内の重複と、上限（maxTotal - currentCount）超過は数えて返す。
   動画IDの形が不正なもの（チャンネル・再生リスト等）は対象外。 */
function abeSearchBulkPlan(results, existingIds, opts) {
  var o = opts || {};
  var limit = Math.max(0, Math.floor(Number(o.limit)) || ABE_SEARCH_BULK_MAX);
  var room = Infinity;
  if (Number.isFinite(Number(o.maxTotal))) {
    room = Math.max(0, Math.floor(Number(o.maxTotal))
      - Math.max(0, Math.floor(Number(o.currentCount)) || 0));
  }
  var cap = Math.min(limit, room);
  var seen = _abeSearchSet(existingIds);
  var add = [], skippedDup = 0, skippedCap = 0, newSeen = 0;
  var list = Array.isArray(results) ? results : [];
  for (var i = 0; i < list.length; i++) {
    var video = list[i];
    if (!video || typeof video.videoId !== 'string'
        || !/^[A-Za-z0-9_-]{6,20}$/.test(video.videoId)) continue;
    if (seen.has(video.videoId)) { skippedDup++; continue; }
    if (newSeen >= limit) break;
    newSeen++;
    seen.add(video.videoId);
    if (add.length < cap) add.push(video);
    else skippedCap++;
  }
  return { add: add, skippedDup: skippedDup, skippedCap: skippedCap,
           cappedByTotal: room < limit };
}

/* 端末内サジェスト。sources: {history:[文字列], saved:[文字列 or {q}],
   channels:[文字列 or {author/name/title}], secretMode}
   入力に含まれるものを前方一致優先で返し、種類は history/saved/channel。
   シークレットモードでは履歴由来を出さない。空入力は履歴→保存→登録の順。
   同じ言葉は1つにまとめ（先に出た種類を残す）、入力そのものと完全一致
   する候補は除く。 */
function abeSearchLocalSuggestions(query, sources, limit) {
  var s = sources || {};
  var max = Math.max(0, Math.floor(Number(limit)) || ABE_SEARCH_SUGGEST_MAX);
  if (!max) return [];
  var q = abeSearchNormalizeText(query);
  var groups = [];
  if (!s.secretMode) {
    groups.push(['history', Array.isArray(s.history) ? s.history : []]);
  }
  groups.push(['saved', Array.isArray(s.saved) ? s.saved : []]);
  groups.push(['channel', Array.isArray(s.channels) ? s.channels : []]);
  var seen = new Set();
  var prefix = [], contains = [];
  groups.forEach(function (group) {
    var kind = group[0];
    group[1].forEach(function (entry) {
      var text = '';
      if (typeof entry === 'string') text = entry;
      else if (entry && typeof entry === 'object') {
        text = String(entry.q || entry.author || entry.name || entry.title || '');
      }
      text = text.trim().slice(0, 200);
      if (!text) return;
      var norm = abeSearchNormalizeText(text);
      if (!norm || seen.has(norm) || norm === q) return;
      if (q && norm.indexOf(q) < 0) return;
      seen.add(norm);
      var item = { text: text, kind: kind };
      if (!q || norm.indexOf(q) === 0) prefix.push(item);
      else contains.push(item);
    });
  });
  return prefix.concat(contains).slice(0, max);
}

/* サジェストのキーボード移動。-1 は「入力そのもの」の位置で、
   下キーで候補→入力へ、上キーで逆向きに循環する。 */
function abeSearchNextSuggestIndex(current, count, dir) {
  var n = Math.floor(Number(count)) || 0;
  if (n <= 0) return -1;
  var cur = Math.floor(Number(current));
  if (!Number.isFinite(cur) || cur < -1 || cur >= n) cur = -1;
  if (dir < 0) return cur <= -1 ? n - 1 : cur - 1;
  return cur >= n - 1 ? -1 : cur + 1;
}

/* 端末内候補（local）とサーバー候補（文字列）のマージ。
   ヘッダー検索とホーム検索で共通。端末内候補を先に置き、サーバー候補は
   正規化した言葉の重複を除いて kind:'search' で後ろに足す。 */
function abeSearchMergeSuggestions(local, serverTexts, limit) {
  var max = Math.max(0, Math.floor(Number(limit)) || ABE_SEARCH_SUGGEST_MAX);
  var items = [];
  var seen = new Set();
  (Array.isArray(local) ? local : []).forEach(function (it) {
    if (items.length >= max || !it || typeof it.text !== 'string') return;
    var text = it.text.trim();
    if (!text) return;
    var key = abeSearchNormalizeText(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    items.push({ text: text, kind: it.kind || 'search' });
  });
  (Array.isArray(serverTexts) ? serverTexts : []).forEach(function (raw) {
    if (items.length >= max || typeof raw !== 'string') return;
    var text = raw.trim();
    if (!text) return;
    var key = abeSearchNormalizeText(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    items.push({ text: text, kind: 'search' });
  });
  return items;
}
