/* v2.46 プレイリスト強化パック（純粋関数）
   マイプレイリスト内の絞り込み・並び替え表示・複製/統合の材料・
   テキスト/M3U書き出し・URL一覧の読み込み・統計集計。
   すべて端末内の保存データだけを扱い、通信・保存・DOM操作はしない。
   表示の並び替えは元の登録順を変えない（元indexを保持して返す）。 */

var ABE_PL_VIDEO_SORTS = ['added', 'title', 'length', 'channel'];
var ABE_PL_VIDEO_SORT_KEY = 'abePlVideoSort';
var ABE_PL_IMPORT_MAX = 1000;
var ABE_PL_NAME_MAX = 100;

/* 全角・大小・カタカナ/ひらがなの違いを吸収する正規化 */
function abePlNormalizeText(s) {
  var t = String(s == null ? '' : s);
  try { t = t.normalize('NFKC'); } catch (e) {}
  return t.toLowerCase().replace(/[\u30a1-\u30f6]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0x60);
  }).replace(/\s+/g, ' ').trim();
}

function abePlNormalizeVideoSort(mode) {
  return ABE_PL_VIDEO_SORTS.indexOf(mode) !== -1 ? mode : 'added';
}

/* 動画の長さ（秒）。数値・数値文字列だけ受け付け、不正・0以下・
   24時間超は「不明」として 0 を返す。 */
function abePlVideoLength(v) {
  if (!v || typeof v !== 'object') return 0;
  var raw = v.lengthSeconds;
  var n = (typeof raw === 'number'
    || (typeof raw === 'string' && raw.trim() !== '')) ? Number(raw) : NaN;
  return (Number.isFinite(n) && n > 0 && n <= 24 * 3600) ? Math.floor(n) : 0;
}

function _abePlSafeId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id) ? id : '';
}

function abePlWatchUrl(videoId) {
  var id = _abePlSafeId(videoId);
  return id ? 'https://www.youtube.com/watch?v=' + id : '';
}

/* 絞り込み: タイトル・チャンネル名への空白AND検索。
   戻り値は {video, index} の配列（indexは元の登録順の位置）。 */
function abePlFilterVideos(videos, query) {
  var list = Array.isArray(videos) ? videos : [];
  var q = abePlNormalizeText(query);
  var tokens = q ? q.split(' ').filter(Boolean) : [];
  var out = [];
  list.forEach(function (v, index) {
    if (!v || typeof v !== 'object') return;
    if (tokens.length) {
      var hay = abePlNormalizeText(
        String(v.title || '') + ' ' + String(v.author || ''));
      if (!tokens.every(function (w) { return hay.indexOf(w) !== -1; })) return;
    }
    out.push({ video: v, index: index });
  });
  return out;
}

/* 表示だけの並び替え（安定ソート・元配列は不変）。
   added=登録順 / title=タイトル順 / length=長い順（不明は最後） /
   channel=チャンネル順（同チャンネル内はタイトル順）。 */
function abePlSortEntries(entries, mode) {
  var list = (Array.isArray(entries) ? entries : []).slice();
  var m = abePlNormalizeVideoSort(mode);
  if (m === 'added') {
    list.sort(function (a, b) { return a.index - b.index; });
    return list;
  }
  var titleOf = function (e) { return abePlNormalizeText(e.video && e.video.title); };
  var authorOf = function (e) { return abePlNormalizeText(e.video && e.video.author); };
  list.sort(function (a, b) {
    var cmp = 0;
    if (m === 'title') {
      cmp = titleOf(a).localeCompare(titleOf(b), 'ja');
    } else if (m === 'channel') {
      cmp = authorOf(a).localeCompare(authorOf(b), 'ja')
        || titleOf(a).localeCompare(titleOf(b), 'ja');
    } else { /* length: 長い順、不明（0）は最後 */
      var la = abePlVideoLength(a.video);
      var lb = abePlVideoLength(b.video);
      if (!la && !lb) cmp = 0;
      else if (!la) cmp = 1;
      else if (!lb) cmp = -1;
      else cmp = lb - la;
    }
    return cmp !== 0 ? cmp : a.index - b.index;
  });
  return list;
}

/* 絞り込み＋並び替えをまとめて行う（詳細画面の表示用） */
function abePlViewVideos(videos, query, mode) {
  return abePlSortEntries(abePlFilterVideos(videos, query), mode);
}

/* videoIdで重複排除（先勝ち）。videoIdの無い壊れた項目も除く。 */
function abePlDedupeVideos(videos) {
  var seen = new Set();
  var out = [];
  var removed = 0;
  (Array.isArray(videos) ? videos : []).forEach(function (v) {
    var id = v && typeof v === 'object' ? _abePlSafeId(v.videoId) : '';
    if (!id || seen.has(id)) { removed++; return; }
    seen.add(id);
    out.push(v);
  });
  return { videos: out, removed: removed };
}

/* 2つの動画一覧を統合する（aの順序を保ち、bの新規だけ後ろに足す） */
function abePlMergeVideos(a, b) {
  var base = abePlDedupeVideos(a);
  var seen = new Set(base.videos.map(function (v) { return v.videoId; }));
  var out = base.videos.slice();
  var added = 0;
  var duplicates = base.removed;
  (Array.isArray(b) ? b : []).forEach(function (v) {
    var id = v && typeof v === 'object' ? _abePlSafeId(v.videoId) : '';
    if (!id || seen.has(id)) { duplicates++; return; }
    seen.add(id);
    out.push(v);
    added++;
  });
  return { videos: out, added: added, duplicates: duplicates };
}

/* 複製名: 「名前 のコピー」「名前 のコピー 2」… 既存名とぶつからないもの */
function abePlDuplicateName(name, existingNames) {
  var base = String(name || '').trim() || '名前のないプレイリスト';
  var taken = new Set((Array.isArray(existingNames) ? existingNames : [])
    .map(function (n) { return String(n || '').trim(); }));
  var candidate = (base + ' のコピー').slice(0, ABE_PL_NAME_MAX);
  if (!taken.has(candidate)) return candidate;
  for (var i = 2; i < 1000; i++) {
    candidate = (base + ' のコピー ' + i).slice(0, ABE_PL_NAME_MAX);
    if (!taken.has(candidate)) return candidate;
  }
  return candidate;
}

function _abePlTextLine(value) {
  return String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').trim();
}

/* テキスト書き出し: 見出し＋（タイトル行／URL行）の繰り返し。
   読み込み（abePlParseUrlList）でそのまま取り戻せる形式。 */
function abePlBuildText(name, videos) {
  var lines = ['# ' + (_abePlTextLine(name) || 'マイプレイリスト'), ''];
  (Array.isArray(videos) ? videos : []).forEach(function (v) {
    if (!v || typeof v !== 'object') return;
    var url = abePlWatchUrl(v.videoId);
    if (!url) return;
    lines.push(_abePlTextLine(v.title) || String(v.videoId));
    lines.push(url);
    lines.push('');
  });
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}

/* M3U書き出し: #EXTINF:秒数,チャンネル - タイトル ＋ URL */
function abePlBuildM3u(name, videos) {
  var lines = ['#EXTM3U'];
  var title = _abePlTextLine(name);
  if (title) lines.push('#PLAYLIST:' + title);
  (Array.isArray(videos) ? videos : []).forEach(function (v) {
    if (!v || typeof v !== 'object') return;
    var url = abePlWatchUrl(v.videoId);
    if (!url) return;
    var len = abePlVideoLength(v);
    var label = _abePlTextLine(v.title) || String(v.videoId);
    var author = _abePlTextLine(v.author);
    if (author) label = author + ' - ' + label;
    lines.push('#EXTINF:' + (len || -1) + ',' + label);
    lines.push(url);
  });
  return lines.join('\n') + '\n';
}

/* URL一覧テキストの読み込み。
   受け付ける形: youtube.com/watch?v= / youtu.be/ / shorts・live・embed /
   music・m・nocookie / このサイトの /watch?v= / 11文字の動画IDだけの行 /
   M3U（#EXTINFのタイトルを引き継ぐ）/ 自前のテキスト書き出し
   （URLの直前の行をタイトルとして引き継ぐ）。
   戻り値: {videos:[{videoId,title}], invalid, duplicates, truncated}
   invalid = URLらしいのに読めなかった行＋タイトルとして使われなかった行。 */
var _ABE_PL_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var _ABE_PL_URL_RES = [
  /[?&]v=([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/g,
  /(?:youtu\.be\/|\/shorts\/|\/live\/|\/embed\/|\/v\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/g,
];

function _abePlIdsInLine(line) {
  var ids = [];
  var seenAt = [];
  _ABE_PL_URL_RES.forEach(function (re) {
    re.lastIndex = 0;
    var m;
    while ((m = re.exec(line)) !== null) {
      seenAt.push({ id: m[1], at: m.index });
    }
  });
  seenAt.sort(function (a, b) { return a.at - b.at; });
  seenAt.forEach(function (x) { ids.push(x.id); });
  return ids;
}

function abePlParseUrlList(text) {
  var videos = [];
  var seen = new Set();
  var invalid = 0;
  var duplicates = 0;
  var truncated = 0;
  var pendingTitle = '';

  function addVideo(id, title) {
    if (seen.has(id)) { duplicates++; return; }
    if (videos.length >= ABE_PL_IMPORT_MAX) { truncated++; return; }
    seen.add(id);
    videos.push({ videoId: id, title: _abePlTextLine(title).slice(0, 300) });
  }

  String(text == null ? '' : text).split(/\r\n|\r|\n/).forEach(function (raw) {
    var line = raw.trim();
    if (!line) return;
    if (line.charAt(0) === '#') {
      var ext = line.match(/^#EXTINF:[^,]*,(.*)$/i);
      if (ext) {
        if (pendingTitle) invalid++;
        pendingTitle = ext[1].trim();
      }
      return; /* 見出し・#EXTM3U等は数えない */
    }
    if (_ABE_PL_ID_RE.test(line)) {
      addVideo(line, pendingTitle);
      pendingTitle = '';
      return;
    }
    var ids = _abePlIdsInLine(line);
    if (ids.length) {
      ids.forEach(function (id, i) {
        addVideo(id, i === 0 ? pendingTitle : '');
      });
      pendingTitle = '';
      return;
    }
    if (/:\/\//.test(line) || /^www\./i.test(line)
        || /youtube|youtu\.be/i.test(line)) {
      invalid++; /* URLらしいのに動画IDが読めない */
      return;
    }
    /* それ以外はタイトル候補。次のURLに付かなければ不正行として数える */
    if (pendingTitle) invalid++;
    pendingTitle = line;
  });
  if (pendingTitle) invalid++;
  return { videos: videos, invalid: invalid,
           duplicates: duplicates, truncated: truncated };
}

/* 統計: 合計時間・平均（長さが分かるものだけ）・チャンネル内訳（上位5） */
function abePlStats(videos) {
  var list = (Array.isArray(videos) ? videos : [])
    .filter(function (v) { return v && typeof v === 'object'; });
  var totalSec = 0;
  var knownCount = 0;
  var byAuthor = new Map();
  list.forEach(function (v) {
    var len = abePlVideoLength(v);
    if (len) { totalSec += len; knownCount++; }
    var author = String(v.author || '').trim();
    if (author) {
      var cur = byAuthor.get(author) || { author: author, count: 0, sec: 0 };
      cur.count++;
      cur.sec += len;
      byAuthor.set(author, cur);
    }
  });
  var topChannels = Array.from(byAuthor.values()).sort(function (a, b) {
    return (b.count - a.count) || (b.sec - a.sec)
      || a.author.localeCompare(b.author, 'ja');
  }).slice(0, 5);
  return {
    count: list.length,
    totalSec: totalSec,
    knownCount: knownCount,
    avgSec: knownCount ? Math.round(totalSec / knownCount) : 0,
    channelCount: byAuthor.size,
    topChannels: topChannels,
  };
}

/* 秒 → 「1時間23分」「23分45秒」「45秒」 */
function abePlFormatDuration(sec) {
  var n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '0秒';
  n = Math.floor(n);
  var h = Math.floor(n / 3600);
  var m = Math.floor((n % 3600) / 60);
  var s = n % 60;
  if (h) return h + '時間' + m + '分';
  if (m) return m + '分' + s + '秒';
  return s + '秒';
}
