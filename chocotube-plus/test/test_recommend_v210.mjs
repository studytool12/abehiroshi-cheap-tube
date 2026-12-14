/** v2.10 ローカル推薦＋透明性＋先読み */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/recommend.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };
const cut = src.indexOf("if (typeof document");
const { abeBuildAffinity, abeRankRelated, abeAffinitySummary, abeRecTokens } =
  eval(src.slice(0, cut) + '; ({abeBuildAffinity, abeRankRelated, abeAffinitySummary, abeRecTokens})');
const hist = [
  { videoId: 'watched0001', authorId: 'UCa', author: 'A' },
  { videoId: 'watched0002', authorId: 'UCa', author: 'A' },
  { videoId: 'watched0003', authorId: 'UCb', author: 'B' },
];
const aff = abeBuildAffinity(hist, [{ authorId: 'UCc', author: 'C' }],
  [{ authorId: 'UCd', author: 'D' }], ['マイクラ 実況', 'マイクラ']);
const ranked = abeRankRelated([
  { videoId: 'plain000001', authorId: 'UCz', author: 'Z', title: 'ふつう' },
  { videoId: 'sub00000001', authorId: 'UCc', author: 'C', title: '新着' },
  { videoId: 'watched0001', authorId: 'UCa', author: 'A', title: '見たやつ' },
  { videoId: 'kw000000001', authorId: 'UCz', author: 'Z', title: 'マイクラ建築' },
  { videoId: 'fav00000001', authorId: 'UCd', author: 'D', title: 'お気に入り先' },
], aff);
ok(ranked[0].videoId === 'sub00000001' && ranked[0]._recReason === '登録チャンネル', 'sub first + reason');
ok(ranked[ranked.length - 1].videoId === 'watched0001' && ranked[ranked.length - 1]._recReason === '', 'watched demoted');
ok(ranked.find(v => v.videoId === 'kw000000001')._recReason.includes('マイクラ'), 'keyword reason');
ok(ranked.find(v => v.videoId === 'fav00000001')._recReason === 'お気に入りのチャンネル', 'fav reason');
ok(ranked.find(v => v.videoId === 'plain000001')._recScore === 0, 'plain zero');
// stable order for equal scores / empty affinity = original order
const plain = [{ videoId: 'a0000000001', title: 'x' }, { videoId: 'b0000000001', title: 'y' }];
ok(abeRankRelated(plain, abeBuildAffinity([], [], [], [])).map(v => v.videoId).join() === 'a0000000001,b0000000001', 'empty affinity stable');
ok(abeRankRelated(null, aff).length === 0, 'null safe');
const sum = abeAffinitySummary(aff);
ok(sum.channels[0].name === 'C' && sum.channels[0].kind === '登録', 'summary channels');
ok(sum.keywords[0] === 'マイクラ' && sum.watchedCount === 3, 'summary keywords');
ok(abeRecTokens('a マイクラ、実況!').join() === 'マイクラ,実況', 'tokens');
ok(src.includes('saveData') && src.includes('(pointer: fine)') && src.includes(', 500)'), 'prefetch guards');
ok(src.includes('isSecretMode') && src.includes('localRecommend'), 'secret + toggle');
console.log(`test_recommend_v210.mjs: ${passed} passed`);
