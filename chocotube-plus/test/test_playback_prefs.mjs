/**
 * 自由度設定（abe_pref_quality）と再生まわりのバグ修正の単体テスト。
 *
 * 検証すること:
 * - abePrefQuality: "720" / "720p" を読み、壊れた値は無視する
 * - abeFormatHeight: 720p60 / hd720 / size / medium を読める
 * - abePickByPrefQuality: 好み以下で一番高い画質、無ければ一番低い画質
 * - setupQualities: URL無し形式を除外し、2160pを最高として選び、
 *   abe_pref_quality があればそれ以下で一番高い画質を初期選択する
 * - HQ音声リカバリ: 死んだ形式同士を行き来せず、候補が尽きたら
 *   全体リカバリへ進む
 *
 * 実行: node test/test_playback_prefs.mjs
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const watchDir = path.join(here, '..', 'templates', 'static', 'js', 'watch');
let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; }

// ── page-watch.js の画質ヘルパー ──
function makePageWatchCtx(prefValue) {
  const opts = [];
  const vcQualOpts = {
    set innerHTML(_v) { opts.length = 0; },
    appendChild(el) { opts.push(el); },
    querySelectorAll() { return opts; },
  };
  const els = {
    qualityBtns: {},
    qualityLoading: { hidden: false },
    vcQualOpts,
    vcQualBtn: { textContent: '' },
    videoPlayer: { currentTime: 0, paused: true },
  };
  const store = new Map();
  if (prefValue !== undefined) store.set('abe_pref_quality', prefValue);
  const sandbox = {
    console, URLSearchParams,
    location: { search: '?v=dQw4w9WgXcQ' },
    navigator: {},
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem() {} },
    getSettings: () => ({}),
    document: {
      addEventListener() {},
      getElementById: id => els[id] || null,
      createElement: () => ({
        className: '', textContent: '', title: '', dataset: {},
        classList: { _s: new Set(), add(c) { this._s.add(c); },
          toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); },
          contains(c) { return this._s.has(c); } },
        addEventListener() {},
      }),
      querySelectorAll: () => [],
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(watchDir, 'page-watch.js'), 'utf8'), ctx);
  return { ctx, opts };
}

{
  const { ctx } = makePageWatchCtx('720');
  ok(vm.runInContext('abePrefQuality()', ctx) === 720, 'pref "720" を読める');
  const { ctx: ctx2 } = makePageWatchCtx('720p');
  ok(vm.runInContext('abePrefQuality()', ctx2) === 720, 'pref "720p" を読める');
  const { ctx: ctx3 } = makePageWatchCtx('abc');
  ok(vm.runInContext('abePrefQuality()', ctx3) === null, '壊れた pref は無視');
  const { ctx: ctx4 } = makePageWatchCtx('99999');
  ok(vm.runInContext('abePrefQuality()', ctx4) === null, '範囲外 pref は無視');
  const { ctx: ctx5 } = makePageWatchCtx(undefined);
  ok(vm.runInContext('abePrefQuality()', ctx5) === null, 'pref 無しは null（現行挙動）');

  const h = vm.runInContext('abeFormatHeight', ctx);
  ok(h({ qualityLabel: '720p60' }) === 720, '720p60 → 720');
  ok(h({ quality: 'hd1080' }) === 1080, 'hd1080 → 1080');
  ok(h({ size: '1280x720' }) === 720, 'size → 720');
  ok(h({ quality: 'medium' }) === 360, 'medium → 360');
  ok(h({ qualityLabel: '4K' }) === 0, '4K は高さ不明（4 と誤読しない）');

  const pick = vm.runInContext('abePickByPrefQuality', ctx);
  const fmts = [
    { url: 'u2160', qualityLabel: '2160p' },
    { url: 'u720', qualityLabel: '720p' },
    { url: 'u360', qualityLabel: '360p' },
    { url: 'u144', qualityLabel: '144p' },
  ];
  ok(pick(fmts, 720).url === 'u720', '好み720 → 720');
  ok(pick(fmts, 480).url === 'u360', '好み480 → 以下で一番高い360');
  ok(pick(fmts, 1080).url === 'u720', '好み1080で上限720までしか無ければ720');
  ok(pick(fmts, 100).url === 'u144', '全て好み超えなら一番低い144');
  ok(pick(fmts, null).url === 'u2160', '好み無しは最高画質');
}

{
  // setupQualities: pref あり / なし / URL無し除外
  const formats = [
    { url: '', qualityLabel: '2160p' },              // URL無し（cipherのみ）
    { url: 'u2160', qualityLabel: '2160p', container: 'webm' },
    { url: 'u720', qualityLabel: '720p', container: 'mp4' },
    { url: 'u144', qualityLabel: '144p', container: 'mp4' },
  ];
  const noPref = makePageWatchCtx(undefined);
  const chosen1 = vm.runInContext('setupQualities', noPref.ctx)(formats);
  ok(chosen1.url === 'u2160', 'pref無し: URL有りの最高画質2160pを選ぶ');
  ok(noPref.opts.length === 3, 'URL無し形式は選択肢に出ない');
  ok(noPref.opts.find(o => o.dataset.url === 'u2160').classList.contains('active'),
     '選んだ画質のボタンが active');

  const withPref = makePageWatchCtx('720');
  const chosen2 = vm.runInContext('setupQualities', withPref.ctx)(formats);
  ok(chosen2.url === 'u720', 'pref720: 初期画質は720p');
  ok(withPref.opts.find(o => o.dataset.url === 'u720').classList.contains('active'),
     'prefで選んだ画質のボタンが active');
  ok(!withPref.opts.find(o => o.dataset.url === 'u2160').classList.contains('active'),
     '最高画質ボタンは active にならない');

  const empty = makePageWatchCtx(undefined);
  ok(vm.runInContext('setupQualities', empty.ctx)([{ url: '', qualityLabel: '720p' }]) === null,
     'URL有り形式が無ければ null');
}

// ── HQ音声リカバリが行き来しないこと ──
{
  const src = fs.readFileSync(path.join(watchDir, 'watch-recovery.js'), 'utf8');
  function makeEl(extra = {}) {
    const listeners = new Map();
    return {
      dataset: {}, hidden: false, textContent: '', className: '', src: '', value: '',
      paused: false, ended: false, readyState: 4, currentTime: 10,
      classList: { contains: () => true, add() {}, remove() {} },
      setAttribute() {}, removeAttribute() {},
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      dispatch(t) { (listeners.get(t) || []).forEach(fn => fn({ type: t })); },
      play() { return Promise.resolve(); }, pause() {},
      ...extra,
    };
  }
  const player = makeEl();
  const audio = makeEl({ src: 'https://example.invalid/a1' });
  const audioSelect = makeEl({ value: 'https://example.invalid/a1' });
  const els = {
    videoPlayer: player, hqAudio: audio, hqAudioSelect: audioSelect,
    hqStatus: makeEl(), modeStream: makeEl(), playerError: makeEl(),
    playerErrorMsg: makeEl(), playerSkeleton: makeEl(), reloadBtn: makeEl(),
    streamAltStatus: makeEl(),
  };
  const applied = [];
  const sandbox = {
    setTimeout, clearTimeout, console,
    document: { getElementById: id => els[id] || null },
    localStorage: { getItem: () => null, setItem() {} },
    reloadAllInProgress: false, _reloadGen: 0, currentVideoId: 'dQw4w9WgXcQ',
    hqActive: true, currentStreamData: null,
    lastStreamSrc: '', lastNormalStreamSrc: '',
    streamAudioFormats: [1, 2, 3].map(i => ({ url: `https://example.invalid/a${i}` })),
    streamVideoFormats: [],
    isStreamModeActive: () => false,
    getVideoSrc: () => 'https://example.invalid/v1',
    applyVideoSrc: (_p, url) => applied.push(url),
    doStreamAlt: () => Promise.resolve(),
    reloadAll: () => {},
    _gestureToast: () => {},
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');

  audio.dispatch('error');
  ok(audio.src.endsWith('/a2'), '音声エラー1回目: a2 へ切替');
  ok(audioSelect.value.endsWith('/a2'), 'select の表示も a2 に同期');
  audio.dispatch('error');
  ok(audio.src.endsWith('/a3'), '音声エラー2回目: a3 へ切替（a1 に戻らない）');
  audio.dispatch('error');
  ok(audio.src.endsWith('/a3'), '候補が尽きたら音声はそのまま');
  ok(applied.length === 1, '候補が尽きたら全体リカバリ（張り直し）へ進む');
}

console.log(`test_playback_prefs: ${passed} passed`);
