/** v2.45 コメント・チャット強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/comment-tools.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = { console };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const A = ctx;

/* 正規化・AND検索 */
ok(A.abeCommentNormalizeText('ＡＢＣ　テスト') === 'abc てすと', 'normalize width/kana');
ok(A.abeCommentNormalizeText(null) === '', 'normalize null');
ok(A.abeTextMatchesQuery('ゲーム実況 テスト', 'げーむ 実況') === true, 'AND kana');
ok(A.abeTextMatchesQuery('ゲーム実況', 'ゲーム 料理') === false, 'AND miss');
ok(A.abeTextMatchesQuery('何でも', '') === true, 'empty query matches');
ok(A.abeTextMatchesQuery(null, 'x') === false, 'null text');

/* 並び替え */
const now = 1700000000000;
const C = [
  { id: 'a', likeCount: 10, replyCount: 2, publishedText: '3 hours ago' },
  { id: 'b', likeCount: 100, replies: { replyCount: 1 }, publishedText: '1 day ago' },
  { id: 'c', likeCount: 10, replyCount: 9, publishedText: '30分前' },
  { id: 'd', publishedText: 'garbage' },
  { id: 'pin', likeCount: 0, replyCount: 0, isPinned: true, publishedText: '2 years ago' },
];
const ids = l => l.map(x => x.id).join(',');
ok(ids(A.abeCommentSort(C, 'default', now)) === 'a,b,c,d,pin', 'default = original');
ok(ids(A.abeCommentSort(C, 'bogus', now)) === 'a,b,c,d,pin', 'bogus = original');
ok(ids(A.abeCommentSort(C, 'likes', now)) === 'pin,b,a,c,d', 'likes desc, pinned first, stable ties');
ok(ids(A.abeCommentSort(C, 'replies', now)) === 'pin,c,a,b,d', 'replies desc');
ok(ids(A.abeCommentSort(C, 'newest', now)) === 'pin,c,a,b,d', 'newest, unknown last');
ok(ids(C) === 'a,b,c,d,pin', 'source not mutated');
ok(A.abeCommentSort(null, 'likes').length === 0, 'null safe');
ok(A.abeCommentNormalizeSort('likes') === 'likes'
   && A.abeCommentNormalizeSort('evil') === 'default', 'sort whitelist');

/* 投稿時刻 */
ok(A.abeCommentPublishedTs({ published: 1699990000 }, now) === 1699990000000, 'published sec');
ok(A.abeCommentPublishedTs({ publishedText: '2日前' }, now) === now - 2 * 864e5, 'ja day');
ok(A.abeCommentPublishedTs({ publishedText: 'streamed 3 weeks ago' }, now) === now - 3 * 6048e5, 'en week');
ok(A.abeCommentPublishedTs({ publishedText: 'garbage' }, now) === 0
   && A.abeCommentPublishedTs(null, now) === 0, 'unknown ts');

/* ミュートワード */
ok(A.abeCommentMuteNormalize(['  spam ', '', 'SPAM', 'テスト', 'てすと', null]).join('|')
   === 'spam|テスト', 'mute normalize dedupe');
let r = A.abeCommentMuteAdd(['spam'], '荒らし', false);
ok(r.added && r.recorded && r.list.join('|') === 'spam|荒らし', 'mute add recorded');
r = A.abeCommentMuteAdd(['spam'], '荒らし', true);
ok(r.added && !r.recorded && r.list.length === 2, 'mute add secret not recorded');
r = A.abeCommentMuteAdd(['spam'], 'ＳＰＡＭ', false);
ok(!r.added && r.reason === 'duplicate', 'mute add duplicate normalized');
r = A.abeCommentMuteAdd([], '   ', false);
ok(!r.added && r.reason === 'empty', 'mute add empty');
const full = Array.from({ length: A.ABE_COMMENT_MUTE_MAX }, (_, i) => 'w' + i);
r = A.abeCommentMuteAdd(full, 'extra', false);
ok(!r.added && r.reason === 'full', 'mute add full');
let rm = A.abeCommentMuteRemove(['spam', '荒らし'], 'SPAM', false);
ok(rm.removed && rm.recorded && rm.list.join('|') === '荒らし', 'mute remove');
rm = A.abeCommentMuteRemove(['spam'], 'spam', true);
ok(rm.removed && !rm.recorded && rm.list.length === 0, 'mute remove secret not recorded');
ok(A.abeCommentMuteMatch('これはテストです', ['てすと']) === 'てすと', 'mute match kana');
ok(A.abeCommentMuteMatch('普通のコメント', ['spam']) === null, 'mute no match');
ok(A.abeCommentMuteMatch('', ['spam']) === null, 'mute empty text');

/* 本文整形: リンク・時刻・メンション・エスケープ */
let h = A.abeCommentFormatHtml('見て https://example.com/a?x=1&y=2 。次');
ok(h.includes('<a class="comment-ext-link" href="https://example.com/a?x=1&amp;y=2"'), 'link href escaped');
ok(h.includes('target="_blank" rel="noopener noreferrer nofollow"'), 'link safe attrs');
ok(h.includes('↗</span></a> 。次'), 'trailing punctuation outside link');
h = A.abeCommentFormatHtml('(https://example.com/a_(b))');
ok(h.includes('href="https://example.com/a_(b)"') && h.endsWith(')'), 'balanced paren kept, extra outside');
h = A.abeCommentFormatHtml('javascript:alert(1) と <script>x</script>');
ok(!h.includes('<a ') && !h.includes('<script>') && h.includes('&lt;script&gt;'), 'no js link, escaped');
h = A.abeCommentFormatHtml('3:45 から 1:02:03 まで、9:99 は時刻じゃない');
ok(h.includes('<button type="button" class="comment-ts-link" data-ts="3:45"'), 'ts button');
ok(h.includes('data-ts="1:02:03"'), 'ts h:mm:ss');
ok(!h.includes('data-ts="9:99"'), 'invalid ts not button');
h = A.abeCommentFormatHtml('https://example.com/?t=3:45');
ok(!h.includes('comment-ts-link'), 'ts inside url not button');
h = A.abeCommentFormatHtml('@taro-san こんにちは @花子');
ok(h.includes('<span class="comment-mention">@taro-san</span>'), 'mention span');
ok(h.includes('<span class="comment-mention">@花子</span>'), 'mention ja');
h = A.abeCommentFormatHtml('1行目\n2行目');
ok(h === '1行目<br>2行目', 'newline br');
h = A.abeCommentFormatHtml('1行目\n2行目', { br: false });
ok(h === '1行目\n2行目', 'br false keeps newline');
h = A.abeCommentFormatHtml('3:45', { timestamps: false });
ok(h === '3:45', 'timestamps off plain');
ok(A.abeCommentFormatHtml(null) === '' && A.abeCommentFormatHtml('') === '', 'format empty');

/* チャット: メンション・検索 */
ok(A.abeChatMentionMatch('@たろう 見てる？', 'たろう', 'じろう') === true, 'mention hit');
ok(A.abeChatMentionMatch('タロウさんへ', 'たろう', 'じろう') === true, 'mention kana');
ok(A.abeChatMentionMatch('たろうです', 'たろう', 'たろう') === false, 'own message not mention');
ok(A.abeChatMentionMatch('あいうえお', 'あ', 'じろう') === false, '1-char name ignored');
ok(A.abeChatMentionMatch('関係ない話', 'たろう', 'じろう') === false, 'mention miss');
ok(A.abeChatMentionMatch('たろう', '', 'じろう') === false, 'no name');
ok(A.abeChatMatchesQuery({ name: 'たろう', text: 'ゲームの話' }, 'たろう げーむ') === true, 'chat search AND name+text');
ok(A.abeChatMatchesQuery({ name: 'たろう', text: 'ゲーム' }, '料理') === false, 'chat search miss');
ok(A.abeChatMatchesQuery(null, 'x') === false, 'chat search null');

console.log('test_comment_chat_v245.mjs: ' + passed + ' passed');
