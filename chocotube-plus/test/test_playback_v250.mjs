/** v2.50 再生まわり総仕上げパック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };
const ctx = { console }; ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(
  path.join(root, 'templates/static/js/core/playback-tools.js'), 'utf8'), ctx);
const A = ctx;

/* スリープ: モード正規化・残り表示・フェード */
ok(A.abeSleepNormalizeMode(15) === 15 && A.abeSleepNormalizeMode('30') === 30, 'sleep min');
ok(A.abeSleepNormalizeMode('end') === 'end' && A.abeSleepIsEndMode('end'), 'sleep end');
ok(A.abeSleepNormalizeMode(0) === 0 && A.abeSleepNormalizeMode(45) === 0
   && A.abeSleepNormalizeMode('x') === 0 && A.abeSleepNormalizeMode(null) === 0, 'sleep off fallback');
ok(A.abeSleepRemainingText(15 * 60 * 1000) === '15:00', 'remain 15');
ok(A.abeSleepRemainingText(61 * 1000) === '1:01', 'remain ceil');
ok(A.abeSleepRemainingText(3600 * 1000) === '1:00:00', 'remain hour');
ok(A.abeSleepRemainingText(-5) === '0:00' && A.abeSleepRemainingText(NaN) === '0:00', 'remain clamp');
ok(A.abeSleepFadeVolume(0.8, 0, 3000) === 0.8, 'fade start');
ok(A.abeSleepFadeVolume(0.8, 1500, 3000) === 0.4, 'fade mid');
ok(A.abeSleepFadeVolume(0.8, 3000, 3000) === 0 && A.abeSleepFadeVolume(0.8, 9999, 3000) === 0, 'fade end');
ok(A.abeSleepFadeVolume(2, -1, 3000) === 1 && A.abeSleepFadeVolume(NaN, 100, 0) === 0, 'fade clamp');

/* ダブルタップ */
ok([5, 10, 15, 30].every(s => A.abeDoubleTapSeekSeconds(s) === s), 'dt secs');
ok(A.abeDoubleTapSeekSeconds(7) === 10 && A.abeDoubleTapSeekSeconds('15') === 15
   && A.abeDoubleTapSeekSeconds(null) === 10, 'dt fallback');
ok(A.abeDoubleTapSide(10, 300) === 'left' && A.abeDoubleTapSide(290, 300) === 'right'
   && A.abeDoubleTapSide(150, 300) === null && A.abeDoubleTapSide(100, 300) === null
   && A.abeDoubleTapSide(200, 300) === null, 'dt side thirds');
ok(A.abeDoubleTapSide(10, 0) === null && A.abeDoubleTapSide(NaN, 300) === null, 'dt side invalid');

/* 速度記憶: 動画優先・チャンネル・不正値・上限・非破壊 */
let store = A.abeSpeedMemorySet(null, 'video000001', 'UCchannel01', 1.5, 1000);
ok(A.abeSpeedMemoryGet(store, 'video000001', 'UCchannel01') === 1.5, 'speed video');
ok(A.abeSpeedMemoryGet(store, 'video000002', 'UCchannel01') === 1.5, 'speed channel');
store = A.abeSpeedMemorySet(store, 'video000002', 'UCchannel01', 2, 2000);
ok(A.abeSpeedMemoryGet(store, 'video000001', 'UCchannel01') === 1.5, 'speed video wins');
ok(A.abeSpeedMemoryGet(store, 'video000003', 'UCchannel01') === 2, 'speed channel updated');
ok(A.abeSpeedMemoryGet(store, 'video000003', 'UCother0001') === null, 'speed none');
ok(A.abeNormalizeSpeedValue(0.1) === null && A.abeNormalizeSpeedValue(9) === null
   && A.abeNormalizeSpeedValue(1.27) === 1.25 && A.abeNormalizeSpeedValue('x') === null, 'speed clamp');
const before = JSON.stringify(store);
const store2 = A.abeSpeedMemorySet(store, 'bad id!', '', 1.25, 3000);
ok(JSON.stringify(store) === before, 'speed store not mutated');
ok(A.abeSpeedMemoryGet(store2, 'bad id!', '') === null, 'speed bad id not stored');
ok(A.abeSpeedMemoryGet({ videos: { video000001: { value: 99, ts: 1 } } },
   'video000001', '') === null, 'speed broken stored ignored');
let big = null;
for (let i = 0; i < 210; i++) {
  big = A.abeSpeedMemorySet(big, 'vid' + String(i).padStart(8, '0'), '', 1.5, i + 1);
}
ok(Object.keys(big.videos).length === 200, 'speed cap 200');
ok(A.abeSpeedMemoryGet(big, 'vid00000000', '') === null
   && A.abeSpeedMemoryGet(big, 'vid00000209', '') === 1.5, 'speed cap drops oldest');

/* 音量記憶＋ミュート復元 */
let vstore = A.abeVolumeMemorySet(null, 'video000001', 'UCchannel01',
  { vol: 0.4, muted: true }, 1000);
const got = A.abeVolumeMemoryGet(vstore, 'video000009', 'UCchannel01');
ok(got.vol === 0.4 && got.muted === true, 'volume channel');
ok(A.abeNormalizeVolumeValue({ vol: 2 }).vol === 1
   && A.abeNormalizeVolumeValue({ vol: 0 }).muted === true
   && A.abeNormalizeVolumeValue(null) === null
   && A.abeNormalizeVolumeValue({ vol: 'x' }) === null, 'volume normalize');
let plan = A.abeMuteRestorePlan({ vol: 0.4, muted: true }, 1);
ok(plan.vol === 0.4 && plan.muted === true && plan.displayVol === 0, 'mute keep vol');
plan = A.abeMuteRestorePlan({ vol: 0, muted: true }, 0.8);
ok(plan.vol === 0.8 && plan.muted === true, 'mute zero falls back to default on unmute');
plan = A.abeMuteRestorePlan(null, 0.6);
ok(plan.vol === 0.6 && plan.muted === false, 'no saved uses default');
plan = A.abeMuteRestorePlan({ vol: 0.3, muted: false }, 1);
ok(plan.vol === 0.3 && plan.muted === false && plan.displayVol === 0.3, 'saved unmuted');

/* シークプレビュー＋チャプター */
const chapters = [
  { secs: 120, title: '本題' }, { secs: 0, title: '導入' },
  { secs: 'x', title: '壊れ' }, { secs: 300, title: '' },
];
ok(A.abeChapterAt(chapters, 130).title === '本題', 'chapter at');
ok(A.abeChapterAt(chapters, 10).title === '導入', 'chapter first');
ok(A.abeChapterAt([{ secs: 60, title: '後' }], 10) === null, 'chapter before');
ok(A.abeChapterAt(null, 10) === null && A.abeChapterAt(chapters, -1) === null, 'chapter invalid');
ok(A.abeSeekPreviewText(0.5, 600, chapters) === '5:00 · 残り -5:00 · 本題', 'preview full');
ok(A.abeSeekPreviewText(0, 600, []) === '0:00 · 残り -10:00', 'preview no chapter');
ok(A.abeSeekPreviewText(1, 3661, []) === '1:01:01 · 残り -0:00', 'preview hour');
ok(A.abeSeekPreviewText(0.25, 0, chapters) === '25%', 'preview unknown dur');
ok(A.abeSeekPreviewText(2, 600, []) === '10:00 · 残り -0:00', 'preview clamp');

console.log(`test_playback_v250.mjs: ${passed} passed`);
