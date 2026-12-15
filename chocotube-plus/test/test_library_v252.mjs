/** v2.52 ライブラリ仕上げパック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = { console };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['templates/static/js/core/playlist-tools.js',
                 'templates/static/js/core/library-tools.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx);
}
const A = ctx;

const V = [
  { videoId: 'aaaaaaaaaaa', title: 'ゲーム実況 テスト', author: 'チャンネル甲', authorId: 'UCaaaaaaaa', lengthSeconds: 600 },
  { videoId: 'bbbbbbbbbbb', title: '料理の基本', author: 'キッチン乙', authorId: 'UCbbbbbbbb', lengthSeconds: 1800 },
  { videoId: 'ccccccccccc', title: 'ＡＢＣ入門', author: 'チャンネル甲', authorId: 'UCaaaaaaaa', lengthSeconds: '120' },
  { videoId: 'ddddddddddd', title: '長さ不明の動画', author: '', lengthSeconds: 0 },
  { videoId: 'eeeeeeeeeee', title: 'ゲーム攻略', author: 'キッチン乙', authorId: 'UCbbbbbbbb', lengthSeconds: 600 },
];
const idx = l => l.map(e => e.index).join(',');

/* 並び替え・絞り込み表示（追加順既定・元配列不変） */
ok(A.abeLibNormalizeViewSort('title') === 'title'
   && A.abeLibNormalizeViewSort('evil') === 'added', 'sort whitelist');
ok(A.abeLibNormalizeHistView('channel') === 'channel'
   && A.abeLibNormalizeHistView('x') === 'date', 'hist view whitelist');
ok(idx(A.abeLibViewVideos(V, '', 'added')) === '0,1,2,3,4', 'added = original');
ok(idx(A.abeLibViewVideos(V, '', 'bogus')) === '0,1,2,3,4', 'bogus = added');
ok(idx(A.abeLibViewVideos(V, '', 'length')) === '1,0,4,2,3',
   'length desc, ties stable, unknown last');
ok(A.abeLibViewVideos(V, '', 'title')[0].video.videoId === 'ccccccccccc',
   'title sort first (abc)');
ok(idx(A.abeLibViewVideos(V, '', 'channel')) === '3,4,1,2,0',
   'channel sort, then title');
ok(idx(A.abeLibViewVideos(V, 'げーむ', 'added')) === '0,4', 'kana-insensitive filter');
ok(idx(A.abeLibViewVideos(V, 'ゲーム チャンネル甲', 'added')) === '0',
   'AND title+channel');
ok(A.abeLibViewVideos(V, '存在しない', 'added').length === 0, 'no match');
ok(A.abeLibViewVideos(null, '', 'added').length === 0, 'null safe');
ok(V.map(v => v.videoId).join(',')
   === 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,ddddddddddd,eeeeeeeeeee',
   'source order unchanged');

/* チャンネル別まとめ（件数・合計時間・順序） */
const hist = [V[0], V[1], V[2], V[4], V[3], V[0]];
const groups = A.abeLibGroupHistoryByChannel(hist);
ok(groups.length === 3, 'group count');
ok(groups[0].author === 'チャンネル甲' && groups[0].count === 3,
   'most watched first');
ok(groups[0].totalSec === 600 + 120 + 600 && groups[0].knownCount === 3,
   'total seconds');
ok(groups[0].items.map(v => v.videoId).join(',')
   === 'aaaaaaaaaaa,ccccccccccc,aaaaaaaaaaa', 'group keeps history order');
ok(groups[1].author === 'キッチン乙' && groups[1].count === 2
   && groups[1].totalSec === 2400, 'second group');
ok(groups[2].author === 'チャンネル不明' && groups[2].knownCount === 0
   && groups[2].totalSec === 0, 'unknown channel');
ok(A.abeLibGroupHistoryByChannel(null).length === 0, 'groups null safe');
ok(A.abeLibGroupHistoryByChannel([null, 'x', V[0]]).length === 1,
   'broken entries skipped');
/* authorId が無くても名前でまとまる */
const byName = A.abeLibGroupHistoryByChannel([
  { videoId: 'aaaaaaaaaaa', author: '甲', lengthSeconds: 60 },
  { videoId: 'bbbbbbbbbbb', author: '甲', lengthSeconds: 30 },
]);
ok(byName.length === 1 && byName[0].count === 2 && byName[0].totalSec === 90,
   'group by name');
ok(hist.length === 6 && hist[0] === V[0], 'history unchanged');

/* 合計時間の表示 */
ok(A.abeLibFormatTotalDuration(3661) === '1時間1分', 'fmt h+m');
ok(A.abeLibFormatTotalDuration(3600) === '1時間', 'fmt h');
ok(A.abeLibFormatTotalDuration(600) === '10分', 'fmt m');
ok(A.abeLibFormatTotalDuration(90) === '1分30秒', 'fmt m+s');
ok(A.abeLibFormatTotalDuration(45) === '45秒', 'fmt s');
ok(A.abeLibFormatTotalDuration(-5) === '0秒', 'fmt negative');

/* 一括キュー追加の対象（上位10件・重複なし・不正除外） */
const many = Array.from({ length: 15 }, (_, i) => ({
  videoId: 'vid' + String(i).padStart(8, '0'), title: 't' + i,
}));
const top = A.abeLibTopForQueue(many);
ok(top.length === 10 && top[0].videoId === many[0].videoId
   && top[9].videoId === many[9].videoId, 'top 10');
ok(A.abeLibTopForQueue([V[0], V[0], V[1]]).length === 2, 'dedupe');
ok(A.abeLibTopForQueue([{ videoId: 'bad id!' }, null, V[1]]).length === 1,
   'invalid skipped');
ok(A.abeLibTopForQueue(V, 2).length === 2, 'custom limit');
ok(A.abeLibTopForQueue(null).length === 0, 'queue null safe');
ok(A.abeLibTopForQueue([{ video: V[0], index: 0 }])[0] === V[0],
   'entry form accepted');

/* ピン留め（正規化・付け外し・上限10件） */
ok(A.ABE_LIB_PIN_MAX === 10, 'pin max 10');
const norm = A.abeLibNormalizePins([
  { kind: 'fav-video', id: 'aaaaaaaaaaa', pinnedAt: 100 },
  { kind: 'fav-video', id: 'aaaaaaaaaaa', pinnedAt: 200 },
  { kind: 'playlist', id: 'pl-1', pinnedAt: 'x' },
  { kind: 'evil', id: 'aaaaaaaaaaa' },
  { kind: 'fav-video', id: 'bad id!' },
  null, 'x',
]);
ok(norm.length === 2 && norm[0].pinnedAt === 100 && norm[1].pinnedAt === 0,
   'normalize pins');
ok(A.abeLibNormalizePins(null).length === 0, 'pins null safe');
let r = A.abeLibTogglePin([], 'fav-video', 'aaaaaaaaaaa', 1000);
ok(r.pinned && !r.error && r.pins.length === 1 && r.pins[0].pinnedAt === 1000,
   'pin add');
r = A.abeLibTogglePin(r.pins, 'playlist', 'pl-1', 2000);
ok(r.pins.length === 2 && r.pins[0].kind === 'playlist', 'new pin first');
ok(A.abeLibIsPinned(r.pins, 'fav-video', 'aaaaaaaaaaa'), 'is pinned');
r = A.abeLibTogglePin(r.pins, 'fav-video', 'aaaaaaaaaaa', 3000);
ok(!r.pinned && r.pins.length === 1, 'pin remove');
r = A.abeLibTogglePin(r.pins, 'evil', 'aaaaaaaaaaa', 3000);
ok(r.error === 'invalid' && r.pins.length === 1, 'invalid kind');
const full = Array.from({ length: 10 }, (_, i) => ({
  kind: 'playlist', id: 'pl-' + i, pinnedAt: i,
}));
r = A.abeLibTogglePin(full, 'fav-video', 'aaaaaaaaaaa', 4000);
ok(r.error === 'full' && r.pins.length === 10 && !r.pinned, 'pin full');
r = A.abeLibTogglePin(full, 'playlist', 'pl-0', 4000);
ok(!r.error && r.pins.length === 9, 'unpin when full ok');
const over = A.abeLibNormalizePins(
  [...full, { kind: 'playlist', id: 'pl-extra', pinnedAt: 99 }]);
ok(over.length === 10, 'normalize caps at 10');

/* ピンの解決・掃除（消えた本体は除く・順序保持） */
const favs = [V[0], V[1]];
const pls = [{ id: 'pl-1', name: '甲リスト', videos: [V[2]] }];
const pins = [
  { kind: 'playlist', id: 'pl-1', pinnedAt: 3 },
  { kind: 'fav-video', id: 'zzzzzzzzzzz', pinnedAt: 2 },
  { kind: 'fav-video', id: 'aaaaaaaaaaa', pinnedAt: 1 },
];
const resolved = A.abeLibResolvePins(pins, favs, pls);
ok(resolved.length === 2 && resolved[0].playlist === pls[0]
   && resolved[1].video === V[0], 'resolve pins');
const pruned = A.abeLibPrunePins(pins, favs, pls);
ok(pruned.length === 2 && pruned[0].id === 'pl-1'
   && pruned[1].id === 'aaaaaaaaaaa', 'prune pins');
ok(pins.length === 3, 'pins source unchanged');

console.log(`test_library_v252.mjs: ${passed} passed`);
