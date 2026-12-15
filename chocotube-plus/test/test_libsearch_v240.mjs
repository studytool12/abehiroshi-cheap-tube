/** v2.40 ライブラリ横断検索パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/pages/page-library.js'), 'utf8');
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

/* 正規化・語分割 */
ok(L.abeLibNormalize('  Ａｌｐｈａ　ＢＥＴＡ ') === 'alpha beta', 'normalize fullwidth+case+space');
ok(L.abeLibNormalize(null) === '' && L.abeLibNormalize(undefined) === '', 'normalize null safe');
ok(L.abeLibSearchTerms('猫　動画  猫').join() === '猫,動画,猫', 'terms fullwidth space');
ok(L.abeLibSearchTerms('   ').length === 0, 'terms empty');
ok(L.abeLibMatchAll(['猫の動画', 'Alpha'], ['猫', 'alpha']), 'match AND across fields');
ok(!L.abeLibMatchAll(['猫の動画'], ['猫', '犬']), 'match AND fails');
ok(!L.abeLibMatchAll(['猫'], []), 'match empty terms false');
ok(L.abeLibFormatNoteTime(65) === '1:05' && L.abeLibFormatNoteTime(3661) === '1:01:01'
  && L.abeLibFormatNoteTime(-5) === '0:00', 'note time format');
ok(L.abeLibValidVideoId('abcDEF123_-') && !L.abeLibValidVideoId('x')
  && !L.abeLibValidVideoId('a b c d e f'), 'video id validation');

const data = {
  favorites: [
    { videoId: 'favVideo01', title: '猫の動画', author: 'Alpha' },
    { videoId: 'bad id!', title: '猫の不正ID', author: 'Alpha' },
    null,
  ],
  favoritePlaylists: [{ playlistId: 'PLcat123', title: '猫プレイリスト', author: 'Beta' }],
  favoriteMixes: [{ mixId: 'RDcat123', title: '猫ミックス' }],
  watchLater: [{ videoId: 'wlVideo001', title: '犬と猫', author: 'Gamma' }],
  history: [{ videoId: 'histVideo1', title: '猫の歴史', author: 'Alpha' }],
  shortsHistory: [{ videoId: 'shortVid01', title: '猫ショート', author: 'Delta' }],
  subscriptions: [
    { authorId: 'UCcat123456789', author: '猫チャンネル' },
    { authorId: '', author: '猫IDなし' },
  ],
  playlists: [
    { id: 'pl_1', name: '勉強リスト', videos: [
      { videoId: 'plVideo001', title: '猫の勉強', author: 'Alpha' },
      { videoId: 'plVideo002', title: '数学', author: 'Beta' },
    ] },
    { id: 'pl_2', name: '猫コレクション', videos: [] },
    { id: 'pl_3', name: '無関係', videos: [{ videoId: 'plVideo003', title: '鳥', author: 'x' }] },
  ],
  notes: [
    { videoId: 'noteVideo1', t: 65, text: '猫がかわいい場面', ts: 2, title: '猫の動画' },
    { videoId: 'noteVideo2', t: 5, text: '無関係メモ', ts: 1, title: '犬' },
  ],
};

const r = L.abeLibCrossSearch(data, '猫');
const byKey = Object.fromEntries(r.groups.map(g => [g.key, g]));
ok(r.total === 11, 'total counts all groups: ' + r.total);
ok(byKey.favorites.total === 3, 'favorites incl fav playlist+mix, bad id dropped');
ok(byKey.watchLater.total === 1 && byKey.history.total === 1
  && byKey.shortsHistory.total === 1, 'watchlater/history/shorts');
ok(byKey.subscriptions.total === 1, 'subscriptions, id-less dropped');
ok(byKey.playlists.total === 3, 'playlists: content hit + matched video + name hit');
ok(byKey.notes.total === 1, 'notes');
ok(r.groups.map(g => g.key).join()
  === 'favorites,watchLater,playlists,subscriptions,history,shortsHistory,notes',
  'group order');
ok(byKey.favorites.items[0].href === '/watch?v=favVideo01', 'video href');
ok(byKey.shortsHistory.items[0].href === '/shorts/shortVid01', 'shorts href');
ok(byKey.subscriptions.items[0].href === '/channel?id=UCcat123456789', 'channel href');
const plVideo = byKey.playlists.items.find(i => i.kind === 'playlist-video');
ok(plVideo && plVideo.href === '/watch?v=plVideo001&list=pl_1&index=0', 'playlist video href');
const plItem = byKey.playlists.items.find(i => i.playlistId === 'pl_1');
ok(plItem && plItem.sub.includes('一致する動画 1本'), 'playlist sub shows matched count');
ok(byKey.notes.items[0].href === '/watch?v=noteVideo1&t=65'
  && byKey.notes.items[0].sub.startsWith('1:05'), 'note href+time');

/* 空白AND・全角・大小 */
ok(L.abeLibCrossSearch(data, '猫 alpha').groups
  .find(g => g.key === 'favorites').total === 1, 'AND narrows favorites');
ok(L.abeLibCrossSearch(data, 'ＣＡＴ').total === 0, 'fullwidth latin no false hit');
const alphaData = { favorites: [{ videoId: 'alphaVid01', title: 'ＡＬＰＨＡ入門', author: 'x' }] };
ok(L.abeLibCrossSearch(alphaData, 'alpha').total === 1, 'fullwidth title matches halfwidth query');
ok(L.abeLibCrossSearch(data, '').total === 0
  && L.abeLibCrossSearch(data, '  ').groups.length === 0, 'empty query no results');
ok(L.abeLibCrossSearch(data, '存在しない語').total === 0, 'no match');
ok(L.abeLibCrossSearch(null, '猫').total === 0, 'null data safe');
ok(L.abeLibCrossSearch({ favorites: 'x', playlists: [null], notes: 42 }, '猫').total === 0,
  'broken data safe');

/* シークレットモードでは履歴系を出さない */
const secret = L.abeLibCrossSearch(data, '猫', { secretMode: true });
ok(!secret.groups.some(g => g.key === 'history' || g.key === 'shortsHistory'),
  'secret hides history+shorts');
ok(secret.total === r.total - 2, 'secret total excludes history');
ok(secret.groups.some(g => g.key === 'favorites'), 'secret keeps favorites');

/* 上限と真の総件数 */
const many = { history: Array.from({ length: 60 }, (_, i) => (
  { videoId: 'histVid' + String(i).padStart(4, '0'), title: '猫 ' + i, author: 'a' })) };
const capped = L.abeLibCrossSearch(many, '猫');
ok(capped.groups[0].total === 60 && capped.groups[0].items.length === 50, 'default cap 50');
ok(L.abeLibCrossSearch(many, '猫', { limitPerGroup: 3 }).groups[0].items.length === 3,
  'custom cap');

/* notes をオブジェクト形式でも受ける */
const objNotes = L.abeLibCrossSearch(
  { notes: { noteVideo9: [{ t: 10, text: '猫メモ', ts: 1 }] } }, '猫');
ok(objNotes.total === 1 && objNotes.groups[0].items[0].href === '/watch?v=noteVideo9&t=10',
  'notes object form');

/* 先頭一致が上に来る（同点は元の順序） */
const rank = L.abeLibCrossSearch({ favorites: [
  { videoId: 'rankVideo1', title: 'あとで猫', author: 'x' },
  { videoId: 'rankVideo2', title: '猫が先頭', author: 'x' },
] }, '猫');
ok(rank.groups[0].items[0].title === '猫が先頭', 'prefix match ranked first');

/* 元データを書き換えない */
const before = JSON.stringify(data);
L.abeLibCrossSearch(data, '猫');
ok(JSON.stringify(data) === before, 'input not mutated');

console.log(`test_libsearch_v240.mjs: ${passed} passed`);
