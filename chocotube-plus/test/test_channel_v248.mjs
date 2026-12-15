/** v2.48 チャンネルページ強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = { console };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
// channel-tools は search-tools の純粋関数を再利用する（読み込み順も本番通り）
for (const f of ['search-tools.js', 'channel-tools.js']) {
  vm.runInContext(fs.readFileSync(
    path.join(root, 'templates/static/js/core', f), 'utf8'), ctx);
}
const A = ctx;
const NOW = Date.UTC(2026, 11, 16);

const V = [
  { videoId: 'aaaaaaaaaaa', title: '古い人気 ゲーム実況', lengthSeconds: 1800,
    viewCount: 500000, publishedText: '2 years ago' },
  { videoId: 'bbbbbbbbbbb', title: '新しい短い げーむ', lengthSeconds: 180,
    viewCount: '1.2万', publishedText: '3時間前' },
  { videoId: 'ccccccccccc', title: '普通の長さ 料理', lengthSeconds: 600,
    viewCount: 3000, published: (NOW - 86400000) / 1000 },
  { videoId: 'ddddddddddd', title: '不明だらけ', lengthSeconds: 0,
    viewCount: null, publishedText: '' },
  { videoId: 'eeeeeeeeeee', title: '同点 ゲーム', lengthSeconds: 600,
    viewCount: 3000, publishedText: '1日前' },
];
const ids = l => l.map(v => v.videoId).join(',');

/* 設定の正規化（既定は新着順） */
ok(A.abeChannelNormalizePrefs(null).sort === 'newest', 'prefs default newest');
ok(A.abeChannelNormalizePrefs({ sort: 'evil', length: 'x' }).sort === 'newest',
   'prefs whitelist sort');
ok(A.abeChannelNormalizePrefs({ length: 'long', hideWatched: 1 }).length === 'long',
   'prefs length');
ok(A.abeChannelNormalizePrefs({ hideWatched: 1 }).hideWatched, 'prefs flag');
ok(A.ABE_CHANNEL_PREFS_KEY === 'abe_channel_view_prefs_v1', 'prefs key');
ok(A.ABE_CHANNEL_NOTES_KEY === 'abe_channel_notes_v1', 'notes key');

/* 絞り込み: タイトル検索（AND・カナ正規化） */
ok(ids(A.abeChannelFilter(V, { query: 'ゲーム' }))
   === 'aaaaaaaaaaa,bbbbbbbbbbb,eeeeeeeeeee', 'filter kana-insensitive');
ok(ids(A.abeChannelFilter(V, { query: 'ゲーム 実況' })) === 'aaaaaaaaaaa',
   'filter AND');
ok(A.abeChannelFilter(V, { query: '  ' }).length === 5, 'filter empty query');
ok(A.abeChannelFilter(V, { query: 'ない' }).length === 0, 'filter no match');
ok(A.abeChannelFilter(null, {}).length === 0, 'filter null safe');

/* 絞り込み: 長さチップ（境界は検索画面と同じ、不明は「すべて」のみ） */
ok(ids(A.abeChannelFilter(V, { length: 'short' })) === 'bbbbbbbbbbb',
   'length short');
ok(ids(A.abeChannelFilter(V, { length: 'medium' }))
   === 'ccccccccccc,eeeeeeeeeee', 'length medium');
ok(ids(A.abeChannelFilter(V, { length: 'long' })) === 'aaaaaaaaaaa',
   'length long');
ok(A.abeChannelFilter(V, { length: 'all' }).length === 5, 'length all');
ok(A.abeChannelFilter(V, { length: 'bogus' }).length === 5, 'length bogus=all');

/* 絞り込み: 視聴済み除外（シークレットでは照合しない） */
ok(ids(A.abeChannelFilter(V, { hideWatched: true,
     watchedIds: ['bbbbbbbbbbb', 'ddddddddddd'] }))
   === 'aaaaaaaaaaa,ccccccccccc,eeeeeeeeeee', 'hide watched');
ok(A.abeChannelFilter(V, { hideWatched: true, secretMode: true,
     watchedIds: ['bbbbbbbbbbb'] }).length === 5, 'secret ignores watched');
ok(A.abeChannelFilter(V, { hideWatched: false,
     watchedIds: ['bbbbbbbbbbb'] }).length === 5, 'hide off');

/* 並び替え表示（安定・不明は末尾・元配列不変） */
ok(ids(A.abeChannelSort(V, 'fetched', NOW)) === ids(V), 'fetched = original');
ok(ids(A.abeChannelSort(V, 'bogus', NOW)) === ids(V), 'bogus = fetched');
ok(ids(A.abeChannelSort(V, 'newest', NOW))
   === 'bbbbbbbbbbb,ccccccccccc,eeeeeeeeeee,aaaaaaaaaaa,ddddddddddd',
   'newest desc, unknown last');
ok(ids(A.abeChannelSort(V, 'views', NOW))
   === 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,eeeeeeeeeee,ddddddddddd',
   'views desc, ties stable, unknown last');
ok(ids(A.abeChannelSort(V, 'shortest', NOW))
   === 'bbbbbbbbbbb,ccccccccccc,eeeeeeeeeee,aaaaaaaaaaa,ddddddddddd',
   'shortest asc, unknown last');
ok(ids(A.abeChannelSort(V, 'longest', NOW))
   === 'aaaaaaaaaaa,ccccccccccc,eeeeeeeeeee,bbbbbbbbbbb,ddddddddddd',
   'longest desc, unknown last');
ok(ids(V) === 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,ddddddddddd,eeeeeeeeeee',
   'original untouched');

/* 絞り込み＋並び替えの合成 */
ok(ids(A.abeChannelApply(V, { query: 'ゲーム', sort: 'views', now: NOW }))
   === 'aaaaaaaaaaa,bbbbbbbbbbb,eeeeeeeeeee', 'apply filter+sort');

/* 一括追加の計画 */
const plan = A.abeChannelBulkPlan(V, ['bbbbbbbbbbb'],
  { maxTotal: 50, currentCount: 49 });
ok(plan.add.length === 1 && plan.add[0].videoId === 'aaaaaaaaaaa',
   'bulk respects room');
ok(plan.skippedDup === 1, 'bulk dup counted');
ok(plan.skippedCap === 3, 'bulk cap counted');
const plan2 = A.abeChannelBulkPlan(
  [...V, V[0], { videoId: 'bad id!' }, { playlistId: 'PLx' }], [],
  { maxTotal: 500, currentCount: 0 });
ok(plan2.add.length === 5 && plan2.skippedDup === 1,
   'bulk dedupe + invalid skipped');
ok(A.ABE_CHANNEL_BULK_MAX === 10, 'bulk max 10');

/* チャンネルのメモ: 整形 */
const UC = 'UCabcdefghijklmnopqrstuv';
ok(A.abeChannelNoteIdOk(UC), 'note id ok');
ok(!A.abeChannelNoteIdOk('bad id!'), 'note id invalid');
ok(!A.abeChannelNoteIdOk(''), 'note id empty');
const clean = A.abeChannelNotesSanitize({
  [UC]: { text: '  作業用  ', ts: 100 },
  'bad id': { text: 'x', ts: 1 },
  UCzzzzzzzzzzzzzzzzzzzzzz: '文字列形式',
  UCyyyyyyyyyyyyyyyyyyyyyy: { text: '   ', ts: 5 },
});
ok(clean[UC].text === '作業用' && clean[UC].ts === 100, 'sanitize trims');
ok(!('bad id' in clean), 'sanitize drops bad id');
ok(clean.UCzzzzzzzzzzzzzzzzzzzzzz.text === '文字列形式', 'sanitize string form');
ok(!('UCyyyyyyyyyyyyyyyyyyyyyy' in clean), 'sanitize drops empty');
ok(Object.keys(A.abeChannelNotesSanitize(null)).length === 0
   && Object.keys(A.abeChannelNotesSanitize([1, 2])).length === 0,
   'sanitize null/array safe');
ok(A.abeChannelNoteGet(clean, UC) === '作業用', 'note get');
ok(A.abeChannelNoteGet(clean, 'UCnonexistent000000000') === '', 'note get miss');
const long = A.abeChannelNoteSet({}, UC, 'あ'.repeat(300), 200, false);
ok(long[UC].text.length === 200, 'note text capped 200');

/* メモ: 設定・削除・シークレット・元オブジェクト不変 */
const before = { [UC]: { text: '旧', ts: 1 } };
const after = A.abeChannelNoteSet(before, UC, '新', 300, false);
ok(after[UC].text === '新' && before[UC].text === '旧', 'note set immutable');
ok(!(UC in A.abeChannelNoteSet(after, UC, '  ', 400, false)),
   'note empty deletes');
ok(A.abeChannelNoteSet(before, UC, '書かない', 500, true)[UC].text === '旧',
   'secret mode does not record');
ok(A.abeChannelNoteSet(before, 'bad id', 'x', 1, false) === null,
   'note set bad id null');

/* メモ: バックアップ統合（新しい方を残す） */
const merged = A.abeChannelNotesMerge(
  { [UC]: { text: '古い', ts: 100 } },
  { [UC]: { text: '新しい', ts: 200 },
    UCzzzzzzzzzzzzzzzzzzzzzz: { text: '追加', ts: 50 } });
ok(merged.notes[UC].text === '新しい' && merged.changed === 2, 'merge newer wins');
const merged2 = A.abeChannelNotesMerge(merged.notes,
  { [UC]: { text: 'もっと古い', ts: 10 } });
ok(merged2.notes[UC].text === '新しい' && merged2.changed === 0,
   'merge older ignored');

console.log(`test_channel_v248.mjs: ${passed} passed, 0 failed`);
