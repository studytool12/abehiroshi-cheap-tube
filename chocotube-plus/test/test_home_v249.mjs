/** v2.49 ホーム・発見棚強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = { console };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['search-tools.js', 'home-tools.js']) {
  vm.runInContext(fs.readFileSync(
    path.join(root, 'templates/static/js/core', f), 'utf8'), ctx);
}
const A = ctx;

/* 棚設定: 既定OFF・ホワイトリスト・順序補完 */
const def = A.abeHomeShelfPrefs(null);
ok(def.enabled.recentFresh === false && def.enabled.watchLater === false
   && def.enabled.savedSearches === false, 'default all off');
ok(def.order.join(',') === 'recentFresh,watchLater,savedSearches', 'default order');
const p1 = A.abeHomeShelfPrefs({
  homeShelves: { watchLater: true, recentFresh: 'yes', evil: true },
  homeShelfOrder: ['savedSearches', 'evil', 'savedSearches'],
});
ok(p1.enabled.watchLater === true && p1.enabled.recentFresh === false
   && !('evil' in p1.enabled), 'enabled whitelist strict true');
ok(p1.order.join(',') === 'savedSearches,recentFresh,watchLater', 'order fill');
ok(A.abeHomeVisibleShelves(p1, false).join(',') === 'watchLater', 'visible');
ok(A.abeHomeVisibleShelves(
  A.abeHomeShelfPrefs({ homeShelves: { recentFresh: true } }), true).length === 0,
  'secret hides shelves');

/* 並び替え: 表示中の隣と入替・端は不変・非表示を飛び越えない */
const order = ['recentFresh', 'watchLater', 'savedSearches'];
ok(A.abeHomeMoveShelf(order, 'watchLater', -1, order).join(',')
   === 'watchLater,recentFresh,savedSearches', 'move up');
ok(A.abeHomeMoveShelf(order, 'watchLater', 1, order).join(',')
   === 'recentFresh,savedSearches,watchLater', 'move down');
ok(A.abeHomeMoveShelf(order, 'recentFresh', -1, order).join(',') === order.join(','),
   'move top noop');
ok(A.abeHomeMoveShelf(order, 'savedSearches', 1, order).join(',') === order.join(','),
   'move bottom noop');
ok(A.abeHomeMoveShelf(order, 'savedSearches', -1,
     ['recentFresh', 'savedSearches']).join(',')
   === 'savedSearches,watchLater,recentFresh', 'move swaps visible neighbor');
ok(A.abeHomeMoveShelf(order, 'evil', 1, order).join(',') === order.join(','),
   'move unknown noop');
ok(A.abeHomeMoveShelf(order, 'watchLater', 2, order).join(',') === order.join(','),
   'move bad dir noop');
ok(order.join(',') === 'recentFresh,watchLater,savedSearches', 'order not mutated');

/* 最近見たチャンネル */
const hist = [
  { videoId: 'hist0000001', author: '甲', authorId: 'UCaaa', watchedAt: 300 },
  { videoId: 'hist0000002', author: '乙', authorId: 'UCbbb', watchedAt: 200 },
  { videoId: 'hist0000003', author: '甲', authorId: 'UCaaa', watchedAt: 100 },
  { videoId: 'hist0000004', author: '丙チャンネル', watchedAt: 400 },
  { videoId: 'hist0000005', watchedAt: 500 },
];
const recent = A.abeHomeRecentChannels(hist, 10);
ok(recent.map(c => c.author).join(',') === '丙チャンネル,甲,乙', 'recent channels');
ok(A.abeHomeRecentChannels(hist, 1).length === 1, 'recent limit');
ok(A.abeHomeRecentChannels(null).length === 0, 'recent empty');

/* 新着棚: 最近見たチャンネルのみ・視聴済み除外・新しい順・偏り抑制 */
const feed = [
  { videoId: 'feed0000001', author: '甲', authorId: 'UCaaa', published: 1000 },
  { videoId: 'feed0000002', author: '甲', authorId: 'UCaaa', published: 3000 },
  { videoId: 'feed0000003', author: '甲', authorId: 'UCaaa', published: 2000 },
  { videoId: 'feed0000004', author: '甲', authorId: 'UCaaa', published: 4000 },
  { videoId: 'feed0000005', author: '無関係', authorId: 'UCzzz', published: 9000 },
  { videoId: 'hist0000001', author: '甲', authorId: 'UCaaa', published: 8000 },
  { videoId: 'feed0000006', author: '丙チャンネル', published: 5000 },
  { videoId: 'feed0000002', author: '甲', authorId: 'UCaaa', published: 3000 },
  { videoId: 'bad id!', author: '甲', authorId: 'UCaaa', published: 7000 },
  { videoId: 'feed0000007', author: '乙', authorId: 'UCbbb', liveNow: true, published: 10 },
];
const fresh = A.abeHomeFreshShelf(feed, hist, {});
ok(fresh.map(v => v.videoId).join(',')
   === 'feed0000007,feed0000006,feed0000004,feed0000002,feed0000003',
   'fresh filter/sort/per-channel: ' + fresh.map(v => v.videoId).join(','));
ok(A.abeHomeFreshShelf(feed, hist, { secretMode: true }).length === 0, 'fresh secret');
ok(A.abeHomeFreshShelf(feed, [], {}).length === 0, 'fresh no history');
ok(A.abeHomeFreshShelf(null, hist, {}).length === 0, 'fresh no feed');
ok(A.abeHomeFreshShelf(feed, hist, { limit: 2 }).length === 2, 'fresh limit');
ok(A.abeHomeFreshShelf(feed, hist,
  { watchedIds: new Set(['feed0000006']) })
  .every(v => v.videoId !== 'feed0000006'), 'fresh watchedIds');

/* あとで見るの続き: 続き優先・進捗・見終わり除外 */
const wl = [
  { videoId: 'wl000000001', title: '古い追加', addedAt: 100, lengthSeconds: 600 },
  { videoId: 'wl000000002', title: '続きあり', addedAt: 50, lengthSeconds: 600 },
  { videoId: 'wl000000003', title: '新しい追加', addedAt: 300, lengthSeconds: 600 },
  { videoId: 'wl000000004', title: 'ほぼ見終わり', addedAt: 200, lengthSeconds: 600 },
  { videoId: 'wl000000002', title: '重複', addedAt: 999, lengthSeconds: 600 },
  { videoId: 'bad', title: '不正ID', addedAt: 999 },
];
const positions = {
  wl000000002: { t: 300, ts: 1000 },
  wl000000004: { t: 595, ts: 2000 },
  wl000000001: { t: 3, ts: 3000 },
};
const shelf = A.abeHomeWatchLaterShelf(wl, positions, {});
ok(shelf.map(v => v.videoId).join(',')
   === 'wl000000002,wl000000003,wl000000004,wl000000001',
   'wl order: ' + shelf.map(v => v.videoId).join(','));
ok(shelf[0].resumeAt === 300 && shelf[0].resumePct === 50, 'wl resume pct');
ok(shelf[2].resumeAt === 0 && shelf[3].resumeAt === 0, 'wl near-end/short no resume');
ok(wl[1].resumeAt === undefined, 'wl original not mutated');
ok(A.abeHomeWatchLaterShelf(wl, positions, { secretMode: true }).length === 0,
   'wl secret');
ok(A.abeHomeWatchLaterShelf(null, null, {}).length === 0, 'wl empty');
ok(A.abeHomeWatchLaterShelf(wl, 'broken', {}).length === 4, 'wl broken positions');

/* 保存した検索棚: 重複除去（絞り込み違いは別）・上限 */
const saved = [
  { q: 'ゲーム実況', filters: { sort_by: 'relevance' } },
  { q: 'ゲーム実況', filters: { sort_by: 'relevance' } },
  { q: 'ゲーム実況', filters: { sort_by: 'view_count' } },
  { q: '  ', filters: {} },
  { q: '料理', filters: {} },
  null,
];
ok(A.abeHomeSavedSearchShelf(saved).length === 3, 'saved dedupe');
ok(A.abeHomeSavedSearchShelf(saved, 2).length === 2, 'saved limit');
ok(A.abeHomeSavedSearchShelf(null).length === 0, 'saved empty');

/* クイックアクション共通マージ（ヘッダー／ホーム） */
const merged = A.abeSearchMergeSuggestions(
  [{ text: 'ゲーム実況', kind: 'history' }, { text: '料理', kind: 'saved' }],
  ['ゲーム実況', 'ゲーム 攻略', '料理', '  '], 8);
ok(merged.map(i => i.text + ':' + i.kind).join(',')
   === 'ゲーム実況:history,料理:saved,ゲーム 攻略:search', 'merge dedupe/kind');
ok(A.abeSearchMergeSuggestions(
  [{ text: 'a', kind: 'history' }], ['b', 'c'], 2).length === 2, 'merge limit');
ok(A.abeSearchMergeSuggestions(null, null, 8).length === 0, 'merge empty');

console.log(`test_home_v249.mjs: ${passed} passed`);
