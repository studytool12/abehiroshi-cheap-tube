/** v2.24 あとで見る / 続きから見る棚 ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/library.js'), 'utf8');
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
vm.runInContext(src, ctx);
const L = ctx;

// toggle add/remove + tombstone
ok(L.toggleWatchLater({ videoId: 'v1', title: 'A' }) === true, 'wl add');
ok(L.isWatchLater('v1') && L.getWatchLater().length === 1, 'wl stored');
ok(L.toggleWatchLater({ videoId: 'v1' }) === false, 'wl remove');
ok(!L.isWatchLater('v1'), 'wl gone');
const tomb = JSON.parse(store.get('abe_lib_tombstones_v1'));
ok(tomb.watchLater && tomb.watchLater.v1 > 0, 'wl tombstone');
ok(L.toggleWatchLater(null) === false && L.toggleWatchLater({}) === false, 'wl invalid safe');

// prune watched: added before watch removed, added after watch kept
const now = Date.now();
store.set('chocotube_watch_later', JSON.stringify([
  { videoId: 'seen', addedAt: now - 10000 },
  { videoId: 'unseen', addedAt: now - 10000 },
  { videoId: 'readded', addedAt: now },
]));
store.set('chocotube_history', JSON.stringify([
  { videoId: 'seen', watchedAt: now - 5000, title: 'S', lengthSeconds: 600 },
  { videoId: 'readded', watchedAt: now - 5000, title: 'R', lengthSeconds: 600 },
]));
ok(L.pruneWatchedWatchLater() === 1, 'prune count');
ok(L.getWatchLater().map(v => v.videoId).join() === 'unseen,readded', 'prune keeps');

// resume list: joins positions+history, drops finished/tiny/unknown/expired
store.set('chocotube_positions', JSON.stringify({
  seen: { t: 300, ts: now - 1000 },
  readded: { t: 595, ts: now - 500 },          // ほぼ見終わり
  ghost: { t: 100, ts: now - 100 },            // 履歴なし
  tiny: { t: 3, ts: now - 100 },               // 5秒以下
}));
store.set('chocotube_history', JSON.stringify([
  { videoId: 'seen', watchedAt: now, title: 'S', lengthSeconds: 600 },
  { videoId: 'readded', watchedAt: now, title: 'R', lengthSeconds: 600 },
  { videoId: 'tiny', watchedAt: now, title: 'T', lengthSeconds: 600 },
]));
const resume = L.getResumeList(12);
ok(resume.length === 1 && resume[0].videoId === 'seen', 'resume filter');
ok(resume[0].resumeAt === 300 && resume[0].resumePct === 50, 'resume pct');

// merge: remote wl + tombstone wins over old copy, newer re-add lives
const merged = L.mergeLibraryData(
  { watchLater: [{ videoId: 'a', addedAt: now - 1000 }], tombstones: {} },
  { watchLater: [{ videoId: 'a', addedAt: now - 5000 }, { videoId: 'b', addedAt: now - 5000 }],
    tombstones: { watchLater: { b: now - 2000 } } });
ok(merged.watchLater.map(v => v.videoId).join() === 'a', 'merge tombstone');
ok(merged.watchLater[0].addedAt === now - 1000, 'merge newer wins');

// wiring
const comp = fs.readFileSync(path.join(root, 'templates/static/js/core/components.js'), 'utf8');
ok(comp.includes('card-wl-btn') && comp.includes('card-progress'), 'card wl+progress');
ok(comp.includes('abe:watchlater-changed'), 'card event');
const lib = fs.readFileSync(path.join(root, 'templates/library.html'), 'utf8');
ok(lib.includes('data-tab="watchlater"') && lib.includes('id="resumeShelf"')
  && lib.includes('id="wlPruneBtn"'), 'library ui');
const page = fs.readFileSync(path.join(root, 'templates/static/js/pages/page-library.js'), 'utf8');
ok(page.includes('renderWatchLater') && page.includes('renderResumeShelf'), 'library renderers');
const watch = fs.readFileSync(path.join(root, 'templates/watch.html'), 'utf8');
ok(watch.includes('id="watchWlBtn"'), 'watch wl btn');
ok(src.includes('watchLater: getWatchLater()'), 'backup+sync snapshot');
console.log(`test_watchlater_v224.mjs: ${passed} passed`);
