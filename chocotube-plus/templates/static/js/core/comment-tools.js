/* v2.45 コメント・チャット強化（純粋関数）
   取得済みデータの端末内処理だけ。通信・保存・DOM操作はしない。
   watch（コメント）と chat（チャット）の両方から使う。 */

var ABE_COMMENT_LOCAL_SORTS = ['default', 'likes', 'newest', 'replies'];
var ABE_COMMENT_SORT_KEY = 'abeCommentLocalSort';
var ABE_COMMENT_MUTE_KEY = 'abeCommentMuteWords';
var ABE_COMMENT_MUTE_MAX = 50;
var ABE_COMMENT_MUTE_WORD_MAX = 40;

/* 全角・大小・カタカナ/ひらがなの違いを吸収する正規化 */
function abeCommentNormalizeText(s) {
  var t = String(s == null ? '' : s);
  try { t = t.normalize('NFKC'); } catch (e) {}
  return t.toLowerCase().replace(/[\u30a1-\u30f6]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0x60);
  }).replace(/\s+/g, ' ').trim();
}

function abeCommentTokens(query) {
  var q = abeCommentNormalizeText(query);
  return q ? q.split(' ').filter(Boolean) : [];
}

/* 空白AND検索（コメント内検索・チャット内検索共通） */
function abeTextMatchesQuery(searchText, query) {
  var tokens = abeCommentTokens(query);
  if (!tokens.length) return true;
  var text = abeCommentNormalizeText(searchText);
  return tokens.every(function (w) { return text.indexOf(w) !== -1; });
}

/* 投稿時刻（ms）。published（秒/ミリ秒）優先、無ければ publishedText の
   「3 hours ago」「2日前」等を相対換算。不明・未来は 0。 */
function abeCommentPublishedTs(c, now) {
  if (!c) return 0;
  var base = Number(now) || Date.now();
  var p = Number(c.published);
  if (Number.isFinite(p) && p > 0) {
    var ms = p < 1e12 ? p * 1000 : p;
    return ms <= base + 60000 ? ms : 0;
  }
  var text = String(c.publishedText || '').toLowerCase();
  var m = text.match(/(\d+(?:\.\d+)?)\s*(second|minute|hour|day|week|month|year)s?\s+ago/)
    || text.match(/(\d+(?:\.\d+)?)\s*(秒|分|時間|日|週間|週|か月|ヶ月|月|年)前/);
  if (!m) return 0;
  var unitMs = {
    second: 1e3, '秒': 1e3, minute: 6e4, '分': 6e4, hour: 36e5, '時間': 36e5,
    day: 864e5, '日': 864e5, week: 6048e5, '週間': 6048e5, '週': 6048e5,
    month: 2592e6, 'か月': 2592e6, 'ヶ月': 2592e6, '月': 2592e6,
    year: 31536e6, '年': 31536e6
  }[m[2]];
  if (!unitMs) return 0;
  return base - Number(m[1]) * unitMs;
}

function abeCommentReplyCount(c) {
  if (!c) return 0;
  var r = (c.replies && typeof c.replies === 'object') ? c.replies : null;
  var n = Number((r && r.replyCount) != null ? r.replyCount : c.replyCount);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/* 取得済みコメントの並び替え。元配列は変えず、安定ソート。
   default（既定順/取得順）・不正値は元の順序のまま。
   固定コメントはどの並びでも先頭に保つ（既存表示の互換）。
   newest は時刻不明を末尾に置く。 */
function abeCommentSort(comments, mode, now) {
  var list = Array.isArray(comments) ? comments.slice() : [];
  if (ABE_COMMENT_LOCAL_SORTS.indexOf(mode) === -1 || mode === 'default') return list;
  var decorated = list.map(function (c, i) { return { c: c, i: i }; });
  decorated.sort(function (a, b) {
    var pinA = a.c && a.c.isPinned ? 0 : 1;
    var pinB = b.c && b.c.isPinned ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;
    var diff = 0;
    if (mode === 'likes') {
      diff = (Number(b.c && b.c.likeCount) || 0) - (Number(a.c && a.c.likeCount) || 0);
    } else if (mode === 'replies') {
      diff = abeCommentReplyCount(b.c) - abeCommentReplyCount(a.c);
    } else if (mode === 'newest') {
      var ta = abeCommentPublishedTs(a.c, now);
      var tb = abeCommentPublishedTs(b.c, now);
      if (!ta && !tb) diff = 0;
      else if (!ta) diff = 1;
      else if (!tb) diff = -1;
      else diff = tb - ta;
    }
    return diff !== 0 ? diff : a.i - b.i;
  });
  return decorated.map(function (d) { return d.c; });
}

function abeCommentNormalizeSort(mode) {
  return ABE_COMMENT_LOCAL_SORTS.indexOf(mode) !== -1 ? mode : 'default';
}

/* ===== ミュートワード ===== */
/* 正規化: 空・長すぎる語を除き、正規化後の重複を落とし、上限で切る。
   表示用に元の表記を保つ。 */
function abeCommentMuteNormalize(words) {
  var out = [];
  var seen = {};
  (Array.isArray(words) ? words : []).forEach(function (w) {
    var word = String(w == null ? '' : w).trim().slice(0, ABE_COMMENT_MUTE_WORD_MAX);
    if (!word) return;
    var key = abeCommentNormalizeText(word);
    if (!key || seen[key]) return;
    seen[key] = true;
    if (out.length < ABE_COMMENT_MUTE_MAX) out.push(word);
  });
  return out;
}

/* 追加。secret のときはこの場のリストには入れるが recorded=false
   （呼び出し側は保存しない＝シークレットモードでは記録しない）。 */
function abeCommentMuteAdd(words, word, secret) {
  var cur = abeCommentMuteNormalize(words);
  var w = String(word == null ? '' : word).trim().slice(0, ABE_COMMENT_MUTE_WORD_MAX);
  if (!w) return { list: cur, added: false, recorded: false, reason: 'empty' };
  var key = abeCommentNormalizeText(w);
  var dup = cur.some(function (x) { return abeCommentNormalizeText(x) === key; });
  if (dup) return { list: cur, added: false, recorded: false, reason: 'duplicate' };
  if (cur.length >= ABE_COMMENT_MUTE_MAX) {
    return { list: cur, added: false, recorded: false, reason: 'full' };
  }
  return { list: cur.concat([w]), added: true, recorded: !secret, reason: '' };
}

function abeCommentMuteRemove(words, word, secret) {
  var key = abeCommentNormalizeText(word);
  var cur = abeCommentMuteNormalize(words);
  var next = cur.filter(function (x) { return abeCommentNormalizeText(x) !== key; });
  return {
    list: next,
    removed: next.length !== cur.length,
    recorded: !secret && next.length !== cur.length
  };
}

/* 一致したミュートワード（元の表記）を返す。無ければ null。 */
function abeCommentMuteMatch(text, words) {
  var norm = abeCommentNormalizeText(text);
  if (!norm) return null;
  var list = abeCommentMuteNormalize(words);
  for (var i = 0; i < list.length; i++) {
    if (norm.indexOf(abeCommentNormalizeText(list[i])) !== -1) return list[i];
  }
  return null;
}

/* ===== コメント本文の整形 ===== */
function abeCommentEscapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* URL・時刻・メンションを見やすくする。
   - URL は http/https のみリンク化し、安全属性付きで外部リンクと明示する。
     末尾の句読点・閉じ括弧はリンクに含めない。
   - 時刻は既存の .comment-ts-link ボタン（data-ts）のまま＝シーク配線不変。
     opts.timestamps=false のときは通常テキスト（ショート等）。
   - メンションはリンクにせず強調表示だけ（宛先URLを捏造しない）。
   それ以外はすべてエスケープする。 */
function abeCommentFormatHtml(text, opts) {
  var timestamps = !opts || opts.timestamps !== false;
  var src = String(text == null ? '' : text);
  var re = /(https?:\/\/[^\s<>"']+)|(\b\d{1,2}:[0-5]\d(?::[0-5]\d)?\b)|(@[\p{L}\p{N}_.\-]{2,30})/gu;
  var out = '';
  var last = 0;
  var m;
  while ((m = re.exec(src)) !== null) {
    out += abeCommentEscapeHtml(src.slice(last, m.index));
    if (m[1]) {
      var url = m[1];
      var trail = '';
      var tm = url.match(/[.,;:!?。、，．：；！？）」』】]+$/);
      if (tm) { trail = tm[0]; url = url.slice(0, url.length - trail.length); }
      /* 閉じ括弧が開き括弧より多い分だけ末尾から外す */
      while (url.endsWith(')') && (url.split(')').length > url.split('(').length)) {
        trail = ')' + trail;
        url = url.slice(0, -1);
      }
      if (/^https?:\/\/[^\s<>"']+$/.test(url) && url.length > 8) {
        out += '<a class="comment-ext-link" href="' + abeCommentEscapeHtml(url) + '"'
          + ' target="_blank" rel="noopener noreferrer nofollow"'
          + ' title="外部リンク（新しいタブで開きます）">'
          + abeCommentEscapeHtml(url) + '<span class="comment-ext-mark" aria-hidden="true">↗</span></a>';
      } else {
        out += abeCommentEscapeHtml(url);
      }
      out += abeCommentEscapeHtml(trail);
    } else if (m[2]) {
      if (timestamps) {
        out += '<button type="button" class="comment-ts-link" data-ts="'
          + abeCommentEscapeHtml(m[2]) + '" title="この時刻へ移動">'
          + abeCommentEscapeHtml(m[2]) + '</button>';
      } else {
        out += abeCommentEscapeHtml(m[2]);
      }
    } else if (m[3]) {
      out += '<span class="comment-mention">' + abeCommentEscapeHtml(m[3]) + '</span>';
    }
    last = m.index + m[0].length;
  }
  out += abeCommentEscapeHtml(src.slice(last));
  /* pre-wrap な表示先では opts.br=false で改行をそのまま残す（二重改行防止） */
  return opts && opts.br === false ? out : out.replace(/\n/g, '<br>');
}

/* ===== チャット ===== */
/* 自分宛てメンション判定（端末内のみ）。自分の投稿は対象外。
   1文字の表示名は誤判定が多いので対象にしない。 */
function abeChatMentionMatch(text, myName, authorName) {
  var name = abeCommentNormalizeText(myName);
  if (name.length < 2) return false;
  if (abeCommentNormalizeText(authorName) === name) return false;
  return abeCommentNormalizeText(text).indexOf(name) !== -1;
}

/* チャット内検索: 表示名＋本文への空白AND */
function abeChatMatchesQuery(message, query) {
  if (!message) return false;
  return abeTextMatchesQuery(
    String(message.name || '') + ' ' + String(message.text || ''), query);
}
