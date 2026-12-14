/** v2.06 コメント返信展開・長文折りたたみ・並び順記憶 */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0; const ok = (c,m)=>{assert.ok(c,m);passed++;};
const src = read('templates/static/js/core/components.js');
const a = src.indexOf('function commentReplyInfo');
const b = src.indexOf('function attachCommentExtras');
assert.ok(a>=0 && b>a);
const { commentReplyInfo, isLongComment } = eval(src.slice(a,b)+'; ({commentReplyInfo,isLongComment})');
// Invidious形式
let i = commentReplyInfo({replies:{replyCount:12,continuation:'TOK'}});
ok(i.count===12 && i.continuation==='TOK','invidious replies shape');
// 旧フラット形式
i = commentReplyInfo({replyCount:3, replyContinuation:'X'});
ok(i.count===3 && i.continuation==='X','flat shape');
i = commentReplyInfo({}); ok(i.count===0 && i.continuation===null,'empty');
i = commentReplyInfo(null); ok(i.count===0,'null safe');
i = commentReplyInfo({replies:{replyCount:'junk'}}); ok(i.count===0,'junk count');
ok(isLongComment('a'.repeat(501))===true,'long by chars');
ok(isLongComment('a'.repeat(500))===false,'boundary 500');
ok(isLongComment(Array(9).fill('x').join('\n'))===true,'long by lines');
ok(isLongComment('short')===false && isLongComment('')===false,'short');
// 配線
const watch = read('templates/static/js/watch/watch-info.js');
ok(watch.includes('createCommentItem(c, videoId)'),'watch passes videoId');
ok(watch.includes("localStorage.getItem('abeCommentSort')"),'watch sort restore');
ok(watch.includes('withRetry(() => fetchMain(url), 3)'),'watch retry bounded');
const shorts = read('templates/static/js/pages/page-shorts.js');
ok(shorts.includes('createCommentItem(c, sfCommentsVideoId)'),'shorts passes videoId');
ok(shorts.includes("localStorage.setItem('abeCommentSort'"),'shorts sort save');
ok(src.includes('/api/comments/${encodeURIComponent(videoId)}?continuation='),'replies fetch url');
ok(read('templates/static/css/default/watch.css').includes('.comment-replies-box'),'watch css');
ok(read('templates/static/css/default/shorts.css').includes('.comment-replies-box'),'shorts css');
console.log(`test_comments_v206.mjs: ${passed} passed`);
