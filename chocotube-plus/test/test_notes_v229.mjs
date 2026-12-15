/** v2.29 時刻付きメモ ロジック */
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
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/watch/watch-notes.js'), 'utf8'), ctx);
const L = ctx;

// 追加・並び順・動画ごと分離
const n1 = L.addVideoNote('dQw4w9WgXcQ', 83.7, ' ここ大事 ');
ok(n1 && n1.t === 83 && n1.text === 'ここ大事', 'add trims and floors');
L.addVideoNote('dQw4w9WgXcQ', 5, '最初');
L.addVideoNote('9bZkp7q19f0', 10, '別動画');
ok(L.getVideoNotes('dQw4w9WgXcQ').map(n => n.t).join(',') === '5,83', 'sorted by time');
ok(L.getVideoNotes('9bZkp7q19f0').length === 1, 'per-video separation');
ok(L.addVideoNote('bad id!', 1, 'x') === null, 'invalid video id rejected');
ok(L.addVideoNote('dQw4w9WgXcQ', 1, '   ') === null, 'empty text rejected');
ok(L.addVideoNote('dQw4w9WgXcQ', -3, 'x') === null, 'negative time rejected');
ok(L.addVideoNote('dQw4w9WgXcQ', 1, 'あ'.repeat(600)).text.length === 500, 'text capped');

// 削除
ok(L.removeVideoNote('dQw4w9WgXcQ', n1.id) === true, 'remove');
ok(L.getVideoNotes('dQw4w9WgXcQ').length === 2, 'removed one');
ok(L.removeVideoNote('dQw4w9WgXcQ', 'nope') === false, 'remove missing false');

// 壊れた保存値に耐える
store.set('abe_video_notes_v1', '{"dQw4w9WgXcQ":[{"t":"x","text":"y"},{"t":3,"text":"ok"}],"bad!":[{"t":1,"text":"z"}]}');
ok(L.getVideoNotes('dQw4w9WgXcQ').length === 1, 'broken entries dropped');
ok(Object.keys(L.getAllVideoNotes()).length === 1, 'invalid vid dropped');
store.set('abe_video_notes_v1', 'not json');
ok(L.getVideoNotes('dQw4w9WgXcQ').length === 0, 'broken json empty');

// バックアップ統合（重複idは増えない）
store.delete('abe_video_notes_v1');
L.addVideoNote('dQw4w9WgXcQ', 10, '既存');
const existing = L.getAllVideoNotes();
ok(L.mergeVideoNotes(existing) === 0, 'merge same adds 0');
ok(L.mergeVideoNotes({ dQw4w9WgXcQ: [{ id: 'new1', t: 20, text: '新規' }, { id: 'bad', t: -1, text: 'x' }] }) === 1, 'merge adds valid only');
ok(L.getVideoNotes('dQw4w9WgXcQ').length === 2, 'merged count');
ok(L.mergeVideoNotes(null) === 0 && L.mergeVideoNotes([1]) === 0, 'merge invalid 0');

// 時刻整形・書き出し
ok(L.abeNoteFmtTime(0) === '0:00', 'fmt 0');
ok(L.abeNoteFmtTime(83) === '1:23', 'fmt m:ss');
ok(L.abeNoteFmtTime(3723) === '1:02:03', 'fmt h:mm:ss');
ok(L.abeNotesToText('題名', [{ t: 83, text: 'メモ' }]) === '題名\n1:23 メモ', 'export text');
ok(L.abeNotesToText('', []) === '', 'export empty');

console.log(passed + ' passed');
