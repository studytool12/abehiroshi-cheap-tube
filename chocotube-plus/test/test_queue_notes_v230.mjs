/** v2.30 キュー強化・メモ横断検索 ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const store = new Map();
const ctx = {
  console, setTimeout, clearTimeout, URLSearchParams, CustomEvent: class {},
  localStorage: {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/core/library.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/core/play-queue.js'), 'utf8'), ctx);
const L = ctx;

// キュー並び替え
L.addToPlayQueue({ videoId: 'aaaaaaaaaaa', title: 'A', lengthSeconds: 600 });
L.addToPlayQueue({ videoId: 'bbbbbbbbbbb', title: 'B', lengthSeconds: 3600 });
L.addToPlayQueue({ videoId: 'ccccccccccc', title: 'C', lengthSeconds: 61 });
const ids = () => L.getPlayQueue().map(v => v.videoId[0]).join('');
ok(ids() === 'abc', 'initial order');
ok(L.movePlayQueueItem('bbbbbbbbbbb', -1) === true && ids() === 'bac', 'move up');
ok(L.movePlayQueueItem('bbbbbbbbbbb', -1) === false && ids() === 'bac', 'move past head rejected');
ok(L.movePlayQueueItem('bbbbbbbbbbb', 1) === true && ids() === 'abc', 'move down');
ok(L.movePlayQueueItem('ccccccccccc', 1) === false, 'move past tail rejected');
ok(L.movePlayQueueItem('zzzzzzzzzzz', -1) === false, 'move missing rejected');

// 合計時間
ok(L.playQueueTotalSeconds() === 4261, 'total seconds');
ok(L.playQueueTotalSeconds([{ lengthSeconds: -5 }, { lengthSeconds: 'x' }, null]) === 0, 'total ignores bad');
ok(L.formatQueueTotal(0) === '', 'format empty');
ok(L.formatQueueTotal(30) === '合計約1分', 'format under minute');
ok(L.formatQueueTotal(4261) === '合計約1時間11分', 'format h+m');
ok(L.formatQueueTotal(3570) === '合計約1時間0分', 'format rounding carry');

// シャッフル（決定的rand: 常に0 → 先頭と交換し続ける）
const shuffled = L.shufflePlayQueue(() => 0).map(v => v.videoId[0]).join('');
ok(shuffled === 'bca', 'shuffle deterministic: ' + shuffled);
ok(L.getPlayQueue().length === 3, 'shuffle keeps all');

// プレイリスト化（キューは残る）
const pl = L.savePlayQueueAsPlaylist('  テスト一覧  ');
ok(pl && pl.name === 'テスト一覧', 'playlist name trimmed');
ok(pl.videos.map(v => v.videoId[0]).join('') === 'bca', 'playlist keeps queue order');
ok(pl.videos[0].title === 'B' && pl.videos[0].lengthSeconds === 3600, 'playlist video fields');
ok(L.getPlayQueue().length === 3, 'queue remains after save');
ok(L.getPlaylists().some(p => p.id === pl.id), 'playlist persisted');
const pl2 = L.savePlayQueueAsPlaylist('');
ok(pl2 && /^キュー \d+\/\d+$/.test(pl2.name), 'default playlist name');
L.clearPlayQueue();
ok(L.savePlayQueueAsPlaylist('x') === null, 'empty queue null');

// メモ横断検索
L.addVideoNote('aaaaaaaaaaa', 83, 'ここ大事な説明');
L.addVideoNote('bbbbbbbbbbb', 5, '大事な場面 ABC');
L.addVideoNote('bbbbbbbbbbb', 9, '関係ないメモ');
ok(L.countAllVideoNotes() === 3, 'count all notes');
ok(L.searchAllVideoNotes('').length === 3, 'empty query all');
ok(L.searchAllVideoNotes('大事').length === 2, 'substring match across videos');
ok(L.searchAllVideoNotes('大事 abc').length === 1, 'AND terms case-insensitive');
ok(L.searchAllVideoNotes('存在しない').length === 0, 'no match');
const hit = L.searchAllVideoNotes('説明')[0];
ok(hit.videoId === 'aaaaaaaaaaa' && hit.t === 83 && hit.text.includes('説明'), 'hit fields');
ok(L.searchAllVideoNotes(null).length === 3, 'null query all');

console.log(passed + ' passed');
