/* v2.51 ダウンロード・オフライン整理パック（純粋関数）
   ダウンロード履歴の絞り込み・並び替え・書き出し・古い履歴の整理、
   よく使う設定プリセットの整形、推定サイズと残り回数の表示判定だけを行う。
   通信・保存・DOM操作はしない。元のオブジェクトも変えない。
   ダウンロード経路・回数制限・レベル仕様には一切触れない。 */

var ABE_DL_PRESET_MAX = 10;
var ABE_DL_PRUNE_DAYS = 90;
var ABE_DL_KINDS = ['combined', 'video', 'audio', 'thumb'];

/* 履歴1件の種類。記録済みの kind を優先し、旧履歴はラベルから推定する。 */
function abeDlKindOf(entry) {
  if (!entry || typeof entry !== 'object') return 'unknown';
  if (ABE_DL_KINDS.indexOf(entry.kind) >= 0) return entry.kind;
  var label = String(entry.label || '').trim().toLowerCase();
  if (!label) return 'unknown';
  if (/kbps$/.test(label)) return 'audio';
  if (/^(maxres|sd|hq|mq|default|thumb)/.test(label)) return 'thumb';
  if (/^\d{3,4}p/.test(label)) return 'video';
  return 'unknown';
}
function abeDlKindLabel(kind) {
  return { combined: '音声+動画', video: '動画', audio: '音声', thumb: 'サムネイル' }[kind] || 'その他';
}
function abeDlQualityOf(entry) {
  if (!entry || typeof entry !== 'object') return '';
  return String(entry.quality || entry.label || '').trim();
}

function abeDlNormalizeText(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase()
    .replace(/[ァ-ヶ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0x60); });
}

/* 絞り込み＋並び替え。sort: new（既定）/ title / kind。
   kind: all / video（音声+動画セットも含む）/ audio / thumb。
   quality は完全一致（空・all はすべて）。元配列は変えない。 */
function abeDlFilterHistory(hist, opts) {
  var list = Array.isArray(hist) ? hist.filter(function (h) { return h && typeof h === 'object'; }) : [];
  var o = opts || {};
  var tokens = abeDlNormalizeText(o.query || '').split(/\s+/).filter(Boolean);
  var kind = o.kind || 'all';
  var quality = String(o.quality || '').trim();
  var out = list.filter(function (h) {
    if (kind !== 'all') {
      var k = abeDlKindOf(h);
      if (kind === 'video') { if (k !== 'video' && k !== 'combined') return false; }
      else if (k !== kind) return false;
    }
    if (quality && quality !== 'all' && abeDlQualityOf(h) !== quality) return false;
    if (tokens.length) {
      var hay = abeDlNormalizeText([h.title, h.author, h.label, h.videoId].filter(Boolean).join(' '));
      for (var i = 0; i < tokens.length; i++) if (hay.indexOf(tokens[i]) < 0) return false;
    }
    return true;
  });
  var sort = o.sort || 'new';
  var decorated = out.map(function (h, i) { return { h: h, i: i }; });
  decorated.sort(function (a, b) {
    if (sort === 'title') {
      var t = String(a.h.title || a.h.videoId || '').localeCompare(String(b.h.title || b.h.videoId || ''), 'ja');
      if (t !== 0) return t;
    } else if (sort === 'kind') {
      var order = { combined: 0, video: 1, audio: 2, thumb: 3, unknown: 4 };
      var oa = order[abeDlKindOf(a.h)]; var ob = order[abeDlKindOf(b.h)];
      var d = (oa == null ? 4 : oa) - (ob == null ? 4 : ob);
      if (d !== 0) return d;
    }
    var dt = (Number(b.h.downloadedAt) || 0) - (Number(a.h.downloadedAt) || 0);
    return dt !== 0 ? dt : a.i - b.i;
  });
  return decorated.map(function (x) { return x.h; });
}

/* 履歴に実際にある画質・形式ラベルの一覧（フィルタ候補用）。 */
function abeDlQualities(hist) {
  var seen = {};
  var out = [];
  (Array.isArray(hist) ? hist : []).forEach(function (h) {
    var q = abeDlQualityOf(h);
    if (q && !seen[q]) { seen[q] = true; out.push(q); }
  });
  return out.sort(function (a, b) {
    var na = parseInt(a, 10), nb = parseInt(b, 10);
    if (na && nb && na !== nb) return nb - na;
    return a.localeCompare(b, 'ja');
  });
}

function abeDlWatchUrl(entry) {
  var id = entry && String(entry.videoId || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(id)) return 'https://www.youtube.com/watch?v=' + id;
  return String((entry && entry.url) || '');
}
function abeDlDateText(ts) {
  var n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  var d = new Date(n);
  function p(x) { return String(x).padStart(2, '0'); }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function abeDlFormatText(entry) {
  var q = abeDlQualityOf(entry);
  var k = abeDlKindLabel(abeDlKindOf(entry));
  return q ? k + ' ' + q : k;
}

/* 一括書き出し（テキスト）。表示中の絞り込み結果をそのまま渡す想定。 */
function abeDlExportText(hist) {
  var list = Array.isArray(hist) ? hist : [];
  var lines = ['ダウンロード履歴（' + list.length + '件）', ''];
  list.forEach(function (h, i) {
    lines.push((i + 1) + '. ' + String(h.title || h.videoId || '(無題)'));
    lines.push('   URL: ' + abeDlWatchUrl(h));
    lines.push('   形式: ' + abeDlFormatText(h));
    var dt = abeDlDateText(h.downloadedAt);
    if (dt) lines.push('   日時: ' + dt);
  });
  return lines.join('\n') + '\n';
}
function abeDlCsvCell(v) {
  var s = String(v == null ? '' : v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function abeDlExportCsv(hist) {
  var list = Array.isArray(hist) ? hist : [];
  var rows = [['タイトル', 'URL', '形式', '日時'].join(',')];
  list.forEach(function (h) {
    rows.push([h.title || h.videoId || '', abeDlWatchUrl(h),
      abeDlFormatText(h), abeDlDateText(h.downloadedAt)].map(abeDlCsvCell).join(','));
  });
  return rows.join('\r\n') + '\r\n';
}

/* 90日超の整理。境界ちょうどは残す。日時不明は消さない（安全側）。 */
function abeDlPruneOld(hist, nowMs, days) {
  var list = Array.isArray(hist) ? hist : [];
  var now = Number(nowMs);
  if (!Number.isFinite(now)) now = Date.now();
  var limit = (Number(days) > 0 ? Number(days) : ABE_DL_PRUNE_DAYS) * 86400000;
  var keep = [], removed = [];
  list.forEach(function (h) {
    var ts = Number(h && h.downloadedAt);
    if (Number.isFinite(ts) && ts > 0 && now - ts > limit) removed.push(h);
    else keep.push(h);
  });
  return { keep: keep, removed: removed };
}

/* プリセット整形: {name, kind, quality}。名前必須・最大30文字、
   kind は combined/video/audio のみ（thumb は対象外）、最大10件・同名は上書き。 */
function abeDlPresetNormalizeOne(p) {
  if (!p || typeof p !== 'object') return null;
  var name = String(p.name || '').trim().slice(0, 30);
  var kind = ['combined', 'video', 'audio'].indexOf(p.kind) >= 0 ? p.kind : 'combined';
  var quality = String(p.quality || '').trim().slice(0, 20);
  if (!name) return null;
  return { name: name, kind: kind, quality: quality };
}
function abeDlPresetNormalize(list) {
  var out = [], seen = {};
  (Array.isArray(list) ? list : []).forEach(function (p) {
    var n = abeDlPresetNormalizeOne(p);
    if (n && !seen[n.name] && out.length < ABE_DL_PRESET_MAX) { seen[n.name] = true; out.push(n); }
  });
  return out;
}
function abeDlPresetUpsert(list, preset) {
  var n = abeDlPresetNormalizeOne(preset);
  var cur = abeDlPresetNormalize(list);
  if (!n) return cur;
  var rest = cur.filter(function (p) { return p.name !== n.name; });
  return [n].concat(rest).slice(0, ABE_DL_PRESET_MAX);
}
/* 形式一覧の行（{kind, quality}）からプリセットに合う先頭の位置。無ければ -1。
   画質指定があれば完全一致を優先し、無ければ同種の先頭。 */
function abeDlPresetMatchIndex(rows, preset) {
  var p = abeDlPresetNormalizeOne(preset);
  if (!p || !Array.isArray(rows)) return -1;
  var firstKind = -1;
  for (var i = 0; i < rows.length; i++) {
    if (!rows[i] || rows[i].kind !== p.kind) continue;
    if (firstKind < 0) firstKind = i;
    if (p.quality && String(rows[i].quality || '').trim() === p.quality) return i;
  }
  return p.quality ? -1 : firstKind;
}

/* 推定サイズ（バイト）。contentLength があればそれ、無ければ
   ビットレート×長さ。ビットレートは経路により kbps / bps 混在のため、
   10000未満は kbps とみなす。不明なら null（表示しない）。 */
function abeDlEstimateBytes(fmt, durationSec) {
  if (!fmt || typeof fmt !== 'object') return null;
  var cl = Number(fmt.contentLength || fmt.clen || fmt.sizeBytes);
  if (Number.isFinite(cl) && cl > 0) return Math.round(cl);
  var br = Number(fmt.bitrate);
  var dur = Number(durationSec);
  if (!Number.isFinite(br) || br <= 0 || !Number.isFinite(dur) || dur <= 0) return null;
  if (br < 10000) br = br * 1000;
  return Math.round(br * dur / 8);
}
function abeDlFormatBytes(n) {
  var v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  var units = ['B', 'KB', 'MB', 'GB'];
  var i = 0;
  while (v >= 1024 && i < units.length - 1) { v = v / 1024; i++; }
  var text = i === 0 ? String(Math.round(v)) : (v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, ''));
  return text + units[i];
}
function abeDlSizeText(fmt, durationSec) {
  var bytes = abeDlEstimateBytes(fmt, durationSec);
  return bytes ? '約' + abeDlFormatBytes(bytes) : '';
}

/* ダウンロード前の確認補強文。既存バナーの後ろに足すだけの文で、
   回数の数え方自体は変えない。表示不要なら空文字。 */
function abeDlRemainingNote(status) {
  if (!status || typeof status !== 'object') return '';
  var tier = status.tier || status.role;
  if (tier === 'owner' || status.role === 'owner') return '回数の心配なくダウンロードできます。';
  if (tier !== 'vip' && tier !== 'premium') return '';
  var remain = Number(status.remaining);
  if (!Number.isFinite(remain)) return '';
  if (remain <= 0) return '今日の分は使い切っています。';
  return '1回ダウンロードすると、今日の残りはあと' + (remain - 1) + '回になります。';
}
