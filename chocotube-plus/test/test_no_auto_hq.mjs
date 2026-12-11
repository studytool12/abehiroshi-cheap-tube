/**
 * v1.49 「HQ モードへ勝手に切り替わらない」ことの単体テスト。
 *
 * 検証すること:
 * - initHQMode はデータを用意するだけで、HQ ボタンを自動で
 *   クリックしない（旧 _pendingHQMode の自動入場が廃止されたこと）
 * - 統合形式が無い動画は _pendingPairPlayback 経由で「通常モードの
 *   まま adaptive ペア再生」が始まり、モードボタンには触れない
 * - teardownHQ でペア再生状態が解けること
 * - 使えるペアが無い場合は自動リカバリ（no-streams）へ回ること
 *
 * 実行: node test/test_no_auto_hq.mjs
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(here, '..', 'templates', 'static', 'js', 'watch', 'watch-hq.js'),
  'utf8'
);

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed++;
}

function makeEl(extra = {}) {
  const listeners = new Map();
  return {
    dataset: {},
    hidden: false,
    textContent: '',
    className: '',
    src: '',
    value: '',
    disabled: false,
    title: '',
    paused: true,
    ended: false,
    readyState: 0,
    currentTime: 0,
    muted: false,
    volume: 1,
    setAttribute() {},
    removeAttribute() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    ...extra,
  };
}

function makeSelect() {
  const sel = makeEl();
  sel.children = [];
  sel.options = [];
  sel.selectedIndex = 0;
  Object.defineProperty(sel, 'innerHTML', {
    set() { sel.children = []; sel.options = []; sel.value = ''; },
    get() { return ''; },
  });
  sel.appendChild = (opt) => {
    sel.children.push(opt);
    sel.options.push(opt);
    if (opt.selected) sel.value = opt.value;
    else if (sel.options.length === 1 && !sel.value) sel.value = opt.value;
  };
  sel.dispatchEvent = () => {};
  return sel;
}

const STREAM_DATA = {
  formatStreams: [],
  adaptiveFormats: [
    { url: 'https://example.invalid/v720-webm', type: 'video/webm', qualityLabel: '720p', fps: 30, size: '1280x720', bitrate: '2000000', container: 'webm', encoding: 'VP9' },
    { url: 'https://example.invalid/v360-mp4', type: 'video/mp4', qualityLabel: '360p', fps: 30, size: '640x360', bitrate: '800000', container: 'mp4', encoding: 'H.264' },
    { url: 'https://example.invalid/a-opus', type: 'audio/webm', bitrate: '132000', container: 'webm', encoding: 'Opus' },
    { url: 'https://example.invalid/a-aac', type: 'audio/mp4', bitrate: '128000', container: 'm4a', encoding: 'AAC' },
  ],
};

function makeCtx() {
  const player = makeEl();
  const audio = makeEl();
  const modeHQ = makeEl();
  const els = {
    videoPlayer: player,
    hqAudio: audio,
    hqVideoSelect: makeSelect(),
    hqAudioSelect: makeSelect(),
    hqStatus: makeEl(),
    modeHQ,
    playerSkeleton: makeEl(),
    playerError: makeEl({ hidden: true }),
    hqBar: makeEl(),
  };
  const calls = { applyVideoSrc: [], modeHQClicks: 0, failures: [] };
  modeHQ.click = () => { calls.modeHQClicks++; };
  const sandbox = {
    setTimeout, clearTimeout, console,
    document: {
      getElementById: id => els[id] || null,
      createElement: () => makeEl(),
      querySelectorAll: () => [],
    },
    hqActive: false,
    hqSyncRemovers: [],
    streamAudioFormats: [],
    streamVideoFormats: [],
    streamBestAudioUrl: '',
    lastNormalStreamSrc: '',
    volState: { vol: 0.8, muted: false },
    applyVideoSrc: (p, url) => { calls.applyVideoSrc.push(url); },
    tryAutoplay: () => Promise.resolve(),
    handlePlaybackFailure: (reason) => { calls.failures.push(reason); },
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx);
  return { ctx, els, player, audio, modeHQ, calls, sandbox };
}

// Part 1: 旧フラグが立っていても HQ へ自動で入らない
{
  const { ctx, els, modeHQ, calls } = makeCtx();
  vm.runInContext('window._pendingHQMode = true', ctx); // 旧仕様の残存フラグ
  vm.runInContext('initHQMode', ctx)(STREAM_DATA);
  ok(calls.modeHQClicks === 0, 'P1: HQ ボタンが自動で押されない');
  ok(vm.runInContext('hqActive', ctx) === false, 'P1: hqActive は立たない');
  ok(modeHQ.disabled === false, 'P1: HQ ボタン自体は有効（手動では入れる）');
  ok(els.hqVideoSelect.options.length === 2, 'P1: 映像形式の選択肢は用意される');
  ok(calls.applyVideoSrc.length === 0, 'P1: 再生は始まらない');
}

// Part 2: _pendingPairPlayback で通常モードのままペア再生が始まる
{
  const { ctx, els, player, audio, calls } = makeCtx();
  vm.runInContext('window._pendingPairPlayback = true', ctx);
  vm.runInContext('initHQMode', ctx)(STREAM_DATA);
  ok(vm.runInContext('hqActive', ctx) === true, 'P2: 再生機構（同期）は有効になる');
  ok(vm.runInContext('window._pairPlayback', ctx) === true, 'P2: ペア再生中フラグが立つ');
  ok(calls.modeHQClicks === 0, 'P2: モードボタンには触れない');
  ok(calls.applyVideoSrc.length === 1 && calls.applyVideoSrc[0] === 'https://example.invalid/v720-webm',
     'P2: 最良の映像形式で再生が始まる');
  ok(audio.src === 'https://example.invalid/a-opus', 'P2: 音声も最良形式で始まる');
  ok(player.muted === true, 'P2: 映像側はミュートされ音声は音声要素から出る');
  ok(els.playerSkeleton.hidden === true, 'P2: スケルトンが消える');

  // Part 3: teardownHQ でペア再生状態が解ける
  vm.runInContext('teardownHQ', ctx)();
  ok(vm.runInContext('hqActive', ctx) === false, 'P3: hqActive が下りる');
  ok(vm.runInContext('window._pairPlayback', ctx) === false, 'P3: ペア再生フラグが下りる');
  ok(audio.src === '', 'P3: 音声が止まる');
}

// Part 4: 使えるペアが無い場合は自動リカバリへ回す
{
  const { ctx, calls } = makeCtx();
  vm.runInContext('startAdaptivePairPlayback', ctx)();
  ok(calls.failures.length === 1 && calls.failures[0] === 'no-streams',
     'P4: ペアが無ければ no-streams としてリカバリへ');
  ok(vm.runInContext('hqActive', ctx) === false, 'P4: hqActive は立たない');
}

console.log(`test_no_auto_hq: ${passed} passed`);
