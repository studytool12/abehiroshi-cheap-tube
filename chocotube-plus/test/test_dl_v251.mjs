/** v2.51 ダウンロード・オフライン整理パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };
const ctx = { console }; ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(
  path.join(root, 'templates/static/js/core/dl-tools.js'), 'utf8'), ctx);
const A = ctx;
const DAY = 86400000, NOW = 1800000000000;
const hist = [
  { videoId: 'aaaaaaaaaaa', title: '猫の動画', author: 'ねこch', label: '720p', kind: 'combined', quality: '720p', url: '/download?x=1', downloadedAt: NOW - DAY },
  { videoId: 'bbbbbbbbbbb', title: '犬の動画', author: 'いぬch', label: '128kbps', url: '/download?x=2', downloadedAt: NOW - 2 * DAY },
  { videoId: 'ccccccccccc', title: '鳥の動画', author: 'ねこch', label: '360p', kind: 'video', quality: '360p', url: '/download?x=3', downloadedAt: NOW - 100 * DAY },
  { videoId: 'ddddddddddd', title: '魚サムネ', author: 'さかなch', label: 'maxres', url: '/download?x=4', downloadedAt: NOW - 3 * DAY },
];

/* 種類判定（旧履歴はラベル推定） */
ok(A.abeDlKindOf(hist[0]) === 'combined', 'kind combined');
ok(A.abeDlKindOf(hist[1]) === 'audio', 'kind audio infer');
ok(A.abeDlKindOf(hist[3]) === 'thumb', 'kind thumb infer');
ok(A.abeDlKindOf({ label: '1080p60' }) === 'video', 'kind video infer');
ok(A.abeDlKindOf(null) === 'unknown' && A.abeDlKindOf({}) === 'unknown', 'kind unknown');

/* 絞り込み・並び替え */
ok(A.abeDlFilterHistory(hist, {}).length === 4, 'filter all');
ok(A.abeDlFilterHistory(hist, {})[0].videoId === 'aaaaaaaaaaa', 'sort new default');
ok(A.abeDlFilterHistory(hist, { query: 'ねこ' }).length === 2, 'query author kana');
ok(A.abeDlFilterHistory(hist, { query: '猫 720p' }).length === 1, 'query AND');
ok(A.abeDlFilterHistory(hist, { query: '存在しない' }).length === 0, 'query none');
ok(A.abeDlFilterHistory(hist, { kind: 'video' }).length === 2, 'kind video incl combined');
ok(A.abeDlFilterHistory(hist, { kind: 'audio' }).length === 1, 'kind audio');
ok(A.abeDlFilterHistory(hist, { kind: 'thumb' }).length === 1, 'kind thumb');
ok(A.abeDlFilterHistory(hist, { quality: '720p' }).length === 1, 'quality filter');
ok(A.abeDlFilterHistory(hist, { quality: 'all' }).length === 4, 'quality all');
const byTitle = A.abeDlFilterHistory(hist, { sort: 'title' }).map(h => h.title);
ok(JSON.stringify(byTitle) === JSON.stringify([...byTitle].sort((a, b) => a.localeCompare(b, 'ja'))), 'sort title');
const byKind = A.abeDlFilterHistory(hist, { sort: 'kind' }).map(h => A.abeDlKindOf(h));
ok(byKind[0] === 'combined' && byKind[3] === 'thumb', 'sort kind');
ok(hist[0].videoId === 'aaaaaaaaaaa' && hist.length === 4, 'input untouched');
ok(A.abeDlFilterHistory(null, {}).length === 0, 'filter null safe');
ok(JSON.stringify(A.abeDlQualities(hist)) === JSON.stringify(['720p', '360p', '128kbps', 'maxres']), 'qualities list');

/* 書き出し */
const txt = A.abeDlExportText(hist);
ok(txt.includes('ダウンロード履歴（4件）') && txt.includes('猫の動画'), 'export txt head');
ok(txt.includes('https://www.youtube.com/watch?v=aaaaaaaaaaa'), 'export txt url');
ok(txt.includes('形式: 音声+動画 720p') && txt.includes('日時: '), 'export txt format/date');
const csv = A.abeDlExportCsv([{ videoId: 'aaaaaaaaaaa', title: 'a,"b"', label: '720p', downloadedAt: NOW }]);
ok(csv.startsWith('タイトル,URL,形式,日時\r\n'), 'csv header');
ok(csv.includes('"a,""b"""'), 'csv escape');
ok(A.abeDlExportCsv([]).trim() === 'タイトル,URL,形式,日時', 'csv empty');

/* 90日整理（境界は残す・日時不明は消さない） */
const pruned = A.abeDlPruneOld(hist, NOW, 90);
ok(pruned.removed.length === 1 && pruned.keep.length === 3, 'prune 100d');
ok(A.abeDlPruneOld([{ downloadedAt: NOW - 90 * DAY }], NOW, 90).removed.length === 0, 'prune boundary keep');
ok(A.abeDlPruneOld([{ downloadedAt: 0 }, {}], NOW, 90).keep.length === 2, 'prune unknown keep');

/* プリセット */
ok(A.abeDlPresetNormalizeOne({ name: ' x ', kind: 'audio', quality: '128kbps' }).name === 'x', 'preset trim');
ok(A.abeDlPresetNormalizeOne({ name: '' }) === null, 'preset name required');
ok(A.abeDlPresetNormalizeOne({ name: 'a', kind: 'thumb' }).kind === 'combined', 'preset kind fallback');
let presets = A.abeDlPresetUpsert([], { name: 'いつもの', kind: 'combined', quality: '720p' });
presets = A.abeDlPresetUpsert(presets, { name: 'いつもの', kind: 'audio', quality: '128kbps' });
ok(presets.length === 1 && presets[0].kind === 'audio', 'preset upsert overwrite');
for (let i = 0; i < 15; i++) presets = A.abeDlPresetUpsert(presets, { name: 'p' + i, kind: 'video', quality: '' });
ok(presets.length === 10, 'preset max 10');
const rows = [{ kind: 'combined', quality: '360p' }, { kind: 'combined', quality: '720p' }, { kind: 'audio', quality: '128kbps' }];
ok(A.abeDlPresetMatchIndex(rows, { name: 'a', kind: 'combined', quality: '720p' }) === 1, 'match quality');
ok(A.abeDlPresetMatchIndex(rows, { name: 'a', kind: 'combined', quality: '' }) === 0, 'match first kind');
ok(A.abeDlPresetMatchIndex(rows, { name: 'a', kind: 'video', quality: '' }) === -1, 'match none');
ok(A.abeDlPresetMatchIndex(rows, { name: 'a', kind: 'combined', quality: '1080p' }) === -1, 'match quality miss');

/* 推定サイズ */
ok(A.abeDlEstimateBytes({ contentLength: '1048576' }, 60) === 1048576, 'size contentLength');
ok(A.abeDlEstimateBytes({ bitrate: '128000' }, 60) === 960000, 'size bps');
ok(A.abeDlEstimateBytes({ bitrate: '128' }, 60) === 960000, 'size kbps');
ok(A.abeDlEstimateBytes({}, 60) === null && A.abeDlEstimateBytes({ bitrate: 128000 }, 0) === null, 'size unknown null');
ok(A.abeDlFormatBytes(1048576) === '1MB' && A.abeDlFormatBytes(1536) === '1.5KB', 'format bytes');
ok(A.abeDlSizeText({ contentLength: 5242880 }, 0) === '約5MB', 'size text');
ok(A.abeDlSizeText({}, 60) === '', 'size text empty');

/* 残り回数の補強文 */
ok(A.abeDlRemainingNote({ role: 'owner' }).includes('心配なく'), 'note owner');
ok(A.abeDlRemainingNote({ tier: 'vip', remaining: 3 }).includes('あと2回'), 'note vip after');
ok(A.abeDlRemainingNote({ tier: 'premium', remaining: 1 }).includes('あと0回'), 'note svip last');
ok(A.abeDlRemainingNote({ tier: 'vip', remaining: 0 }).includes('使い切って'), 'note exhausted');
ok(A.abeDlRemainingNote({ role: 'free', remaining: 0 }) === '', 'note free empty');
ok(A.abeDlRemainingNote(null) === '', 'note null empty');

console.log(`test_dl_v251.mjs: ${passed} passed`);
