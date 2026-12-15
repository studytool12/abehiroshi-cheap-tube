/** v2.39 登録・新着まわり強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/pages/page-subscriptions.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = {
  console, clearTimeout: () => {}, setTimeout: () => 0,
  document: { body: { classList: { contains: () => false } }, addEventListener: () => {} },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const L = ctx;

const subs = [
  { authorId: 'UCb', author: 'ベータ' },
  { authorId: 'UCa', author: 'Alpha' },
  { authorId: 'UCc', author: 'アルファ' },
  { authorId: '', author: 'IDなし' },
  null,
];

/* 正規化 */
ok(L.abeSubsNormalize('  Ａｌｐｈａ ') === 'alpha', 'normalize fullwidth+case+trim');
ok(L.abeSubsNormalize(null) === '' && L.abeSubsNormalize(undefined) === '', 'normalize null safe');

/* 絞り込み */
ok(L.abeSubsFilterChannels(subs, '').length === 3, 'filter empty keeps valid only');
ok(L.abeSubsFilterChannels(subs, 'alpha').map(c => c.authorId).join() === 'UCa', 'filter by name');
ok(L.abeSubsFilterChannels(subs, 'アル').map(c => c.authorId).join() === 'UCc', 'filter jp substring');
ok(L.abeSubsFilterChannels(subs, 'zzz').length === 0, 'filter no match');
ok(L.abeSubsFilterChannels(null, 'a').length === 0, 'filter null safe');
ok(L.abeSubsFilterChannels(subs, '') !== subs, 'filter returns copy');

/* 件数 */
const items = [
  { videoId: 'v1', title: '猫の動画', author: 'Alpha', authorId: 'UCa' },
  { videoId: 'v2', title: '犬の動画', author: 'Alpha', authorId: 'UCa' },
  { videoId: 'v3', title: '鳥の動画', author: 'ベータ', authorId: 'UCb' },
  { videoId: 'v4', title: 'IDなし', author: 'x' },
  null,
];
const counts = L.abeSubsCountByChannel(items);
ok(counts.UCa === 2 && counts.UCb === 1 && !counts.UCc, 'count by channel');
ok(Object.keys(L.abeSubsCountByChannel(null)).length === 0, 'count null safe');

/* 並び替え */
const valid = L.abeSubsFilterChannels(subs, '');
ok(L.abeSubsSortChannels(valid, 'added', counts).map(c => c.authorId).join() === 'UCb,UCa,UCc', 'sort added keeps order');
ok(L.abeSubsSortChannels(valid, 'unknown', counts).map(c => c.authorId).join() === 'UCb,UCa,UCc', 'sort unknown keeps order');
ok(L.abeSubsSortChannels(valid, 'fresh', counts).map(c => c.authorId).join() === 'UCa,UCb,UCc', 'sort fresh desc');
const byName = L.abeSubsSortChannels(valid, 'name', counts).map(c => c.authorId);
ok(byName[0] === 'UCa' && byName.length === 3, 'sort name alpha first');
ok(valid[0].authorId === 'UCb', 'sort does not mutate input');
ok(L.abeSubsSortChannels(null, 'name', null).length === 0, 'sort null safe');

/* フィード絞り込み */
const watched = new Set(['v2']);
ok(L.abeSubsFilterFeed(items, {}).length === 4, 'feed no filter');
ok(L.abeSubsFilterFeed(items, { query: '猫' }).map(v => v.videoId).join() === 'v1', 'feed filter title');
ok(L.abeSubsFilterFeed(items, { query: 'ALPHA' }).length === 2, 'feed filter author case-insensitive');
ok(L.abeSubsFilterFeed(items, { unwatchedOnly: true, watchedIds: watched }).length === 3, 'feed unwatched only');
ok(L.abeSubsFilterFeed(items, { query: '動画', unwatchedOnly: true, watchedIds: watched })
  .map(v => v.videoId).join() === 'v1,v3', 'feed query+unwatched');
ok(L.abeSubsFilterFeed(items, { unwatchedOnly: true }).length === 4, 'feed unwatched without set keeps all');
ok(L.abeSubsFilterFeed(null, { query: 'x' }).length === 0, 'feed null safe');
ok(L.abeSubsFilterFeed([{ title: 'no id' }], {}).length === 0, 'feed drops id-less');

console.log(`test_subs_v239.mjs: ${passed} passed`);
