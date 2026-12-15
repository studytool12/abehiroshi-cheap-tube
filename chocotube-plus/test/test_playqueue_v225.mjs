/** v2.25 再生キュー / コメント内検索 ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const store = new Map();
const ctx = {
  console, setTimeout, clearTimeout, CustomEvent: class {},
  localStorage: {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/core/play-queue.js'), 'utf8'), ctx);
const Q = ctx;

// add append / next prepend / dedupe move
ok(Q.addToPlayQueue({ videoId: 'aaaaaaaaaaa', title: 'A' }) === 1, 'add first');
ok(Q.addToPlayQueue({ videoId: 'bbbbbbbbbbb', title: 'B' }) === 2, 'add append');
ok(Q.addToPlayQueue({ videoId: 'ccccccccccc', title: 'C' }, { next: true }) === 3, 'add next');
ok(Q.getPlayQueue().map(v => v.videoId).join() === 'ccccccccccc,aaaaaaaaaaa,bbbbbbbbbbb', 'order');
ok(Q.addToPlayQueue({ videoId: 'bbbbbbbbbbb', title: 'B2' }, { next: true }) === 3, 'dedupe move count');
ok(Q.getPlayQueue()[0].videoId === 'bbbbbbbbbbb' && Q.getPlayQueue()[0].title === 'B2', 'dedupe moved to head');
ok(Q.isInPlayQueue('aaaaaaaaaaa') && !Q.isInPlayQueue('zzzzzzzzzzz'), 'isIn');

// invalid input
ok(Q.addToPlayQueue(null) === -1 && Q.addToPlayQueue({}) === -1
   && Q.addToPlayQueue({ videoId: 'bad id!' }) === -1, 'invalid rejected');
ok(Q.getPlayQueue().length === 3, 'invalid not stored');

// takeNext: skips current, consumes head
ok(Q.takeNextFromPlayQueue('bbbbbbbbbbb').videoId === 'ccccccccccc', 'takeNext skips current');
ok(Q.getPlayQueue().map(v => v.videoId).join() === 'aaaaaaaaaaa', 'takeNext consumed');
ok(Q.takeNextFromPlayQueue('aaaaaaaaaaa') === null, 'takeNext only-current null');
ok(Q.getPlayQueue().length === 0, 'queue drained');
ok(Q.takeNextFromPlayQueue('x') === null, 'takeNext empty null');

// remove / consume / clear
Q.addToPlayQueue({ videoId: 'ddddddddddd' });
Q.addToPlayQueue({ videoId: 'eeeeeeeeeee' });
ok(Q.removeFromPlayQueue('ddddddddddd') === true, 'remove');
ok(Q.removeFromPlayQueue('ddddddddddd') === false, 'remove missing');
ok(Q.consumePlayQueueItem('eeeeeeeeeee') === true && Q.getPlayQueue().length === 0, 'consume');
Q.addToPlayQueue({ videoId: 'fffffffffff' });
Q.clearPlayQueue();
ok(Q.getPlayQueue().length === 0, 'clear');

// corrupt storage / cap
store.set('abe_play_queue_v1', '{broken');
ok(Q.getPlayQueue().length === 0, 'corrupt safe');
store.set('abe_play_queue_v1', JSON.stringify(
  Array.from({ length: 80 }, (_, i) => ({ videoId: 'v' + String(i).padStart(10, '0') }))));
ok(Q.getPlayQueue().length === 50, 'cap 50');
store.set('abe_play_queue_v1', JSON.stringify([
  { videoId: 'ggggggggggg' }, { videoId: 'ggggggggggg' }, { videoId: 'bad!' }, null, {}]));
ok(Q.getPlayQueue().length === 1, 'normalize dedupe+validate');

// comment matcher extracted from watch-info.js
const info = fs.readFileSync(path.join(root, 'templates/static/js/watch/watch-info.js'), 'utf8');
const m = info.match(/function commentMatchesQuery[\s\S]*?\n}/);
ok(!!m, 'matcher exists');
vm.runInContext(m[0], ctx);
ok(Q.commentMatchesQuery('taro 神回だった', '神回') === true, 'match substring');
ok(Q.commentMatchesQuery('Taro Hello World', 'hello world') === true, 'match AND case-insensitive');
ok(Q.commentMatchesQuery('taro hello', 'hello world') === false, 'match AND missing');
ok(Q.commentMatchesQuery('anything', '') === true, 'empty query matches all');
ok(Q.commentMatchesQuery('', 'x') === false, 'empty text no match');

console.log(`test_playqueue_v225.mjs: ${passed} passed`);
