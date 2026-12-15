/** v2.35 再生統計オーバーレイ＋ライブラリ整理 ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };
const ctx = { console, setTimeout, clearTimeout, setInterval, clearInterval };
ctx.window = ctx; ctx.globalThis = ctx;
ctx.document = {
  body: { classList: { contains: () => false } },
  getElementById: () => null,
  addEventListener: () => {},
};
ctx.navigator = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/watch/watch-stats.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/pages/page-library.js'), 'utf8'), ctx);
const L = ctx;

/* ── バッファ先読み ── */
ok(L.abeStatsBufferedAhead([[0, 30]], 10) === 20, 'buffered basic');
ok(L.abeStatsBufferedAhead([[0, 30]], 0) === 30, 'buffered at start');
ok(L.abeStatsBufferedAhead([[0, 30]], 30) === 0, 'buffered at end');
ok(L.abeStatsBufferedAhead([[0, 10], [20, 40]], 25) === 15, 'buffered second range');
ok(L.abeStatsBufferedAhead([[0, 10], [20, 40]], 15) === 0, 'buffered in gap');
ok(L.abeStatsBufferedAhead([[0, 10]], 99) === 0, 'buffered past end');
ok(L.abeStatsBufferedAhead([], 5) === null, 'buffered empty');
ok(L.abeStatsBufferedAhead(null, 5) === null, 'buffered null');
ok(L.abeStatsBufferedAhead([[10, 5]], 7) === null, 'buffered invalid range');
ok(L.abeStatsBufferedAhead([[0, 10]], -1) === null, 'buffered negative time');
ok(L.abeStatsBufferedAhead([{ start: 5, end: 12 }], 5) === 7, 'buffered object range');

/* ── 整形 ── */
ok(L.abeStatsFormatSeconds(12.34) === '12.3秒', 'fmt sec');
ok(L.abeStatsFormatSeconds(0) === '0.0秒', 'fmt sec zero');
ok(L.abeStatsFormatSeconds(null) === '—', 'fmt sec null');
ok(L.abeStatsFormatSeconds(NaN) === '—', 'fmt sec nan');
ok(L.abeStatsFormatResolution(1280, 720) === '1280×720', 'fmt res');
ok(L.abeStatsFormatResolution(0, 0) === '—', 'fmt res zero');
ok(L.abeStatsFormatSpeed(1) === '1x', 'fmt speed 1');
ok(L.abeStatsFormatSpeed(1.25) === '1.25x', 'fmt speed 1.25');
ok(L.abeStatsFormatSpeed(0) === '—', 'fmt speed 0');
ok(L.abeStatsStateLabel({ paused: false, readyState: 4 }) === '再生中', 'state playing');
ok(L.abeStatsStateLabel({ paused: true, readyState: 4 }) === '一時停止', 'state paused');
ok(L.abeStatsStateLabel({ paused: false, readyState: 2 }) === '読み込み中', 'state loading');
ok(L.abeStatsStateLabel({ paused: false, readyState: 4, seeking: true }) === '読み込み中', 'state seeking');
ok(L.abeStatsStateLabel({ paused: true, ended: true }) === '終了', 'state ended');
ok(L.abeStatsFormatNetwork(null) === null, 'net none');
ok(L.abeStatsFormatNetwork({ effectiveType: '4g', downlink: 10 }) === '4g · 10 Mbps', 'net full');
ok(L.abeStatsFormatNetwork({ effectiveType: '3g' }) === '3g', 'net type only');
ok(L.abeStatsFormatNetwork({}) === null, 'net empty');
ok(L.abeStatsFormatDrift(10, 10.12) === '+0.12秒', 'drift ahead');
ok(L.abeStatsFormatDrift(10, 9.9) === '-0.10秒', 'drift behind');
ok(L.abeStatsFormatDrift(10, NaN) === '—', 'drift nan');

/* ── 表示行の組み立て（取れない項目は出さない） ── */
const full = L.abeStatsBuildLines({
  videoWidth: 1920, videoHeight: 1080, bufferedAhead: 8.5,
  quality: { droppedVideoFrames: 3, totalVideoFrames: 1000 },
  playbackRate: 1.5, paused: false, readyState: 4,
  connection: { effectiveType: '4g', downlink: 5 }, hqDrift: '+0.05秒',
});
ok(full.length === 7, 'lines full count');
ok(full[0] === '解像度: 1920×1080', 'lines res');
ok(full[2] === 'ドロップフレーム: 3 / 1000', 'lines dropped');
ok(full[6] === 'HQ音声との差: +0.05秒', 'lines hq');
const bare = L.abeStatsBuildLines({ videoWidth: 0, videoHeight: 0, bufferedAhead: null, playbackRate: 1, paused: true, readyState: 0 });
ok(bare.length === 4, 'lines bare count');
ok(bare[0] === '解像度: —' && bare[1] === 'バッファ先読み: —', 'lines bare dashes');
ok(!bare.some(s => s.includes('ネットワーク') || s.includes('ドロップ') || s.includes('HQ')), 'lines bare omits');

/* ── プレイリスト並び替え ── */
const pls = [
  { id: 'a', name: 'べー', videos: [1, 2] },
  { id: 'b', name: 'あー', videos: [1] },
  { id: 'c', name: 'あー', videos: [1, 2, 3] },
  { id: 'd', name: 'しー', videos: [1, 2] },
];
ok(L.abeLibNormalizePlSort('name') === 'name', 'sort normalize name');
ok(L.abeLibNormalizePlSort('bogus') === 'updated', 'sort normalize bogus');
ok(L.abeLibNormalizePlSort(null) === 'updated', 'sort normalize null');
ok(L.abeLibSortPlaylists(pls, 'updated').map(p => p.id).join() === 'a,b,c,d', 'sort updated = current order');
ok(L.abeLibSortPlaylists(pls, undefined).map(p => p.id).join() === 'a,b,c,d', 'sort default = current order');
ok(L.abeLibSortPlaylists(pls, 'name').map(p => p.id).join() === 'b,c,d,a', 'sort name stable');
ok(L.abeLibSortPlaylists(pls, 'count').map(p => p.id).join() === 'c,a,d,b', 'sort count stable');
ok(pls.map(p => p.id).join() === 'a,b,c,d', 'sort does not mutate');
ok(L.abeLibSortPlaylists(null, 'name').length === 0, 'sort null list');
ok(L.abeLibSortPlaylists([{ id: 'x' }, { id: 'y', name: 'あ', videos: null }], 'count')
  .map(p => p.id).join() === 'x,y', 'sort count missing videos');

/* ── 履歴の日付グループ ── */
const now = new Date(2026, 11, 15, 15, 0, 0).getTime(); // 2026-12-15 15:00 local
const at = (d, h = 12) => new Date(2026, 11, d, h, 0, 0).getTime();
ok(L.abeLibHistoryGroup(at(15, 0), now) === 'today', 'group today midnight');
ok(L.abeLibHistoryGroup(at(15, 23), now) === 'today', 'group today later');
ok(L.abeLibHistoryGroup(at(14, 23), now) === 'yesterday', 'group yesterday late');
ok(L.abeLibHistoryGroup(at(14, 0), now) === 'yesterday', 'group yesterday midnight');
ok(L.abeLibHistoryGroup(at(13), now) === 'week', 'group week 2d ago');
ok(L.abeLibHistoryGroup(at(9, 0), now) === 'week', 'group week boundary 6d ago midnight');
ok(L.abeLibHistoryGroup(at(8, 23), now) === 'older', 'group older before week');
ok(L.abeLibHistoryGroup(at(1), now) === 'older', 'group older');
ok(L.abeLibHistoryGroup(null, now) === 'older', 'group null ts');
ok(L.abeLibHistoryGroup('bogus', now) === 'older', 'group bogus ts');
ok(L.abeLibHistoryGroup(0, now) === 'older', 'group zero ts');
ok(L.abeLibHistoryGroup(now + 3600000, now) === 'today', 'group future is today');

const grouped = L.abeLibGroupHistory([
  { videoId: '1', watchedAt: at(15) },
  { videoId: '2', watchedAt: at(14) },
  { videoId: '3', watchedAt: at(15, 9) },
  { videoId: '4', watchedAt: null },
  { videoId: '5', watchedAt: at(10) },
], now);
ok(grouped.map(g => g.key).join() === 'today,yesterday,week,older', 'group order');
ok(grouped.map(g => g.label).join() === '今日,昨日,今週,それ以前', 'group labels');
ok(grouped[0].items.map(v => v.videoId).join() === '1,3', 'group keeps item order');
ok(L.abeLibGroupHistory([], now).length === 0, 'group empty');
ok(L.abeLibGroupHistory(null, now).length === 0, 'group null');

console.log(`${passed} passed`);
