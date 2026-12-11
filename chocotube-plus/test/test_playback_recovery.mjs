/**
 * v1.47 再生失敗時の自動リカバリの単体テスト。
 *
 * 検証すること:
 * - 状態機械 PlaybackRecovery の段階遷移
 *   （retry-same → switch-source → reload-all → give-up）
 * - 最小間隔（'wait'）と時間窓による打ち切り、成功時のリセット
 * - アダプタ handlePlaybackFailure の分岐（DOM スタブ使用）:
 *   失敗→同URL張り直し→別取得元→全体リロード→上限でエラー表示
 * - doStreamAlt の失敗が次段（reload-all）へ自動で進むこと
 * - reloadAllInProgress 中は何もしないこと
 * - HQ 音声エラーで別の音声形式へ切り替わり、候補が尽きたら
 *   全体のリカバリへ進むこと
 * - v1.49: HQ 映像の失敗で (1) 映像の別形式への切替、(2) 統合形式
 *   （通常モード）への格下げ、が働き、格下げ時は表示が出ること
 *
 * 実行: node test/test_playback_recovery.mjs
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(here, '..', 'templates', 'static', 'js', 'watch', 'watch-recovery.js'),
  'utf8'
);

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed++;
}

// ── Part 1: 状態機械（now を注入して時刻を制御）──
{
  const sandbox = { setTimeout, clearTimeout, console };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx);
  const PlaybackRecovery = vm.runInContext('PlaybackRecovery', ctx);

  let now = 100000;
  const r = new PlaybackRecovery({ now: () => now, maxAttempts: 3, windowMs: 90000, minIntervalMs: 2500 });

  ok(r.onFailure() === 'retry-same', '1回目の失敗は retry-same');
  ok(r.onFailure() === 'wait', '最小間隔内の連続失敗は wait');
  ok(r.waitMs() > 0, 'wait 中は残り時間が返る');
  now += 2500;
  ok(r.onFailure() === 'switch-source', '間隔後は switch-source');
  now += 2500;
  ok(r.onFailure() === 'reload-all', '次は reload-all');
  now += 2500;
  ok(r.onFailure() === 'give-up', '上限到達で give-up');

  r.onSuccess();
  ok(r.onFailure() === 'retry-same', '成功でリセットされ retry-same から再開');

  // 時間窓を超えたら打ち切る
  const r2 = new PlaybackRecovery({ now: () => now, maxAttempts: 3, windowMs: 10000, minIntervalMs: 0 });
  ok(r2.onFailure() === 'retry-same', '窓テスト: 1回目は retry-same');
  now += 20000;
  ok(r2.onFailure() === 'give-up', '窓テスト: 窓超過で give-up');
}

// ── Part 2: アダプタ（最小 DOM スタブ）──
function makeEl(extra = {}) {
  const listeners = new Map();
  return {
    dataset: {},
    hidden: false,
    textContent: '',
    className: '',
    src: '',
    value: '',
    paused: false,
    ended: false,
    readyState: 4,
    currentTime: 42,
    setAttribute() {},
    removeAttribute() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatch(type) {
      (listeners.get(type) || []).slice().forEach(fn => fn({ type }));
    },
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    load() {},
    ...extra,
  };
}

async function makeAdapterCtx({ doStreamAltImpl } = {}) {
  const player = makeEl();
  const audio = makeEl();
  const modeState = { stream: true };
  const modeStreamEl = makeEl();
  modeStreamEl.classList = {
    _set: new Set(),
    contains(c) { return this._set.has(c); },
    add(c) { this._set.add(c); },
    remove(c) { this._set.delete(c); },
  };
  const els = {
    videoPlayer: player,
    hqAudio: audio,
    hqAudioSelect: makeEl(),
    hqVideoSelect: makeEl(),
    hqStatus: makeEl(),
    playerSkeleton: makeEl(),
    playerError: makeEl({ hidden: true }),
    playerErrorMsg: makeEl(),
    reloadBtn: makeEl({ hidden: true }),
    modeStream: modeStreamEl,
    streamAltStatus: makeEl(),
  };
  const calls = { applyVideoSrc: [], doStreamAlt: 0, reloadAll: 0, toast: 0, toastMsgs: [], modeStreamClicks: 0 };
  let currentSrc = 'https://example.invalid/stream1';
  const sandbox = {
    setTimeout, clearTimeout, console,
    document: { getElementById: id => els[id] || null },
    reloadAllInProgress: false,
    _reloadGen: 0,
    currentVideoId: 'dQw4w9WgXcQ',
    hqActive: false,
    streamAudioFormats: [],
    streamVideoFormats: [],
    currentStreamData: null,
    lastStreamSrc: '',
    lastNormalStreamSrc: '',
    isStreamModeActive: () => modeState.stream,
    getVideoSrc: () => currentSrc,
    applyVideoSrc: (p, url) => { calls.applyVideoSrc.push(url); currentSrc = url; },
    doStreamAlt: () => { calls.doStreamAlt++; return doStreamAltImpl ? doStreamAltImpl() : Promise.resolve(); },
    reloadAll: () => { calls.reloadAll++; },
    _gestureToast: (m) => { calls.toast++; calls.toastMsgs.push(m); },
    recordFallbackHistory: () => {},
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx);
  vm.runInContext('_playbackRecovery.minIntervalMs = 0', ctx);
  // modeStream ボタンのクリックは、本物（watch-modebar.js）の要点だけを
  // 模す: HQ を畳んでストリームモードにし、lastStreamSrc を再生する。
  modeStreamEl.click = () => {
    calls.modeStreamClicks++;
    modeState.stream = true;
    modeStreamEl.classList.add('active');
    vm.runInContext('hqActive = false', ctx);
    if (sandbox.lastStreamSrc) sandbox.applyVideoSrc(player, sandbox.lastStreamSrc);
  };
  return { ctx, els, player, audio, calls, modeState };
}

const tick = () => new Promise(r => setTimeout(r, 0));

// シナリオA: 失敗→同URL張り直し→'playing' でリセット→再び最初から
{
  const { ctx, player, calls } = await makeAdapterCtx();
  const handle = vm.runInContext('handlePlaybackFailure', ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');

  handle('media-error');
  ok(calls.applyVideoSrc.length === 1 && calls.applyVideoSrc[0].includes('stream1'),
     'A: 1段目は同じ URL の張り直し');
  ok(calls.toast === 1, 'A: リカバリ開始時にトーストを1回出す');

  player.dispatch('playing'); // 復帰したことにする
  handle('media-error');
  ok(calls.applyVideoSrc.length === 2 && calls.doStreamAlt === 0,
     'A: playing 到達でサイクルがリセットされ、再び retry-same から');
}

// シナリオB: 連続失敗で段階を進み、上限でエラー表示になる
{
  const { ctx, player, els, calls } = await makeAdapterCtx();
  const handle = vm.runInContext('handlePlaybackFailure', ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');

  handle('media-error');            // retry-same
  handle('media-error');            // switch-source（doStreamAlt は成功）
  await tick();
  ok(calls.doStreamAlt === 1, 'B: 2段目は doStreamAlt');
  handle('media-error');            // reload-all
  ok(calls.reloadAll === 1, 'B: 3段目は reloadAll');
  handle('media-error');            // give-up
  ok(els.playerError.hidden === false, 'B: 上限到達でエラー表示が出る');
  ok(els.reloadBtn.hidden === false, 'B: 再読み込みボタンが出る');
  ok(els.playerSkeleton.hidden === true, 'B: スケルトンは消える');
}

// シナリオC: doStreamAlt の失敗が自動で次段（reload-all）へ進む
{
  const { ctx, player, calls } = await makeAdapterCtx({
    doStreamAltImpl: () => Promise.reject(new Error('all sources dead')),
  });
  const handle = vm.runInContext('handlePlaybackFailure', ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');

  handle('media-error');            // retry-same
  handle('media-error');            // switch-source → reject → 自動で次段へ
  await tick(); await tick();
  ok(calls.doStreamAlt === 1 && calls.reloadAll === 1,
     'C: doStreamAlt 失敗で reload-all へ進む');
}

// シナリオD: reloadAllInProgress 中は割り込まない
{
  const { ctx, player, calls } = await makeAdapterCtx();
  const handle = vm.runInContext('handlePlaybackFailure', ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');
  vm.runInContext('reloadAllInProgress = true', ctx);
  handle('media-error');
  ok(calls.applyVideoSrc.length === 0 && calls.doStreamAlt === 0 && calls.reloadAll === 0,
     'D: reloadAll 中はリカバリしない');
}

// シナリオE: HQ 音声エラー → 別形式へ切替 → 候補が尽きたら全体リカバリ
{
  const { ctx, player, audio, els, calls } = await makeAdapterCtx();
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');
  vm.runInContext('hqActive = true', ctx);
  vm.runInContext(`streamAudioFormats = [
    { url: 'https://example.invalid/audio-a' },
    { url: 'https://example.invalid/audio-b' },
  ]`, ctx);
  els.hqAudioSelect.value = 'https://example.invalid/audio-a';
  audio.src = 'https://example.invalid/audio-a';

  audio.dispatch('error');
  ok(audio.src === 'https://example.invalid/audio-b', 'E: 音声が別形式へ切り替わる');
  ok(calls.applyVideoSrc.length === 0, 'E: 音声切替だけなら映像は触らない');

  audio.dispatch('error'); // 候補が尽きた
  ok(calls.applyVideoSrc.length === 1, 'E: 候補が尽きたら全体のリカバリへ進む');
}

// シナリオF: HQ モード中で、映像の別形式も統合形式も手元に無い
// 場合は、従来通り張り直しで代替し、doStreamAlt / reloadAll
// （ストリームモード専用）は呼ばない
{
  const { ctx, player, els, calls } = await makeAdapterCtx();
  const handle = vm.runInContext('handlePlaybackFailure', ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');
  vm.runInContext('hqActive = true', ctx);
  vm.runInContext('isStreamModeActive = () => false', ctx);

  handle('media-error');
  handle('media-error');
  handle('media-error');
  ok(calls.applyVideoSrc.length === 3, 'F: HQ 中は張り直しを上限まで試す');
  ok(calls.doStreamAlt === 0 && calls.reloadAll === 0, 'F: HQ 中は取得元切替を使わない');
  handle('media-error');
  ok(els.playerError.hidden === false, 'F: HQ 中でも上限でエラー表示になる');
}

// シナリオG（v1.49）: HQ 映像の失敗 → 統合形式へ格下げ → 通常
// モードで再生開始 → 格下げの表示が出る。格下げは1回だけで、
// その後はリセットされたサイクルで通常モードの段階が使える。
{
  const { ctx, player, els, calls, modeState } = await makeAdapterCtx();
  const handle = vm.runInContext('handlePlaybackFailure', ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');
  vm.runInContext('hqActive = true', ctx);
  modeState.stream = false;
  vm.runInContext(`currentStreamData = {
    formatStreams: [
      { url: 'https://example.invalid/muxed360', qualityLabel: '360p' },
      { url: 'https://example.invalid/muxed720', qualityLabel: '720p' },
    ],
    adaptiveFormats: [],
  }`, ctx);

  handle('media-error');
  ok(calls.modeStreamClicks === 1, 'G: HQ の失敗で通常モードへ切り替わる');
  ok(calls.applyVideoSrc[calls.applyVideoSrc.length - 1] === 'https://example.invalid/muxed720',
     'G: 統合形式（最良画質）で再生が始まる');
  ok(calls.toastMsgs.some(m => m.includes('通常画質に切り替えました')), 'G: 格下げの表示（トースト）が出る');
  ok(els.streamAltStatus.textContent.includes('通常画質に切り替えました'), 'G: 状態欄にも格下げが表示される');
  ok(vm.runInContext('hqActive', ctx) === false, 'G: HQ が解除される');

  handle('media-error');
  ok(calls.applyVideoSrc.filter(u => u === 'https://example.invalid/muxed720').length === 2,
     'G: 格下げ後の失敗はリセットされたサイクルの retry-same で立て直す');
  ok(calls.modeStreamClicks === 1, 'G: 格下げは1回だけ');
}

// シナリオH（v1.49）: HQ 映像の失敗 → 別形式（webm→mp4）へ切替。
// 候補が尽き、統合形式も無ければ張り直しになる。
{
  const { ctx, player, els, calls, modeState } = await makeAdapterCtx();
  const handle = vm.runInContext('handlePlaybackFailure', ctx);
  vm.runInContext('initPlaybackRecovery', ctx)(player, 'dQw4w9WgXcQ');
  vm.runInContext('hqActive = true', ctx);
  modeState.stream = false;
  vm.runInContext(`streamVideoFormats = [
    { url: 'https://example.invalid/v720-webm', container: 'webm', qualityLabel: '720p' },
    { url: 'https://example.invalid/v720-mp4', container: 'mp4', qualityLabel: '720p' },
  ]`, ctx);
  vm.runInContext(`applyVideoSrc(document.getElementById('videoPlayer'), 'https://example.invalid/v720-webm')`, ctx);
  calls.applyVideoSrc.length = 0;

  handle('media-error');
  ok(calls.applyVideoSrc.length === 1 && calls.applyVideoSrc[0] === 'https://example.invalid/v720-mp4',
     'H: 映像が別形式（webm→mp4）へ切り替わる');
  ok(els.hqStatus.textContent.includes('映像を別の形式で再接続'), 'H: 映像切替の表示が出る');
  ok(calls.modeStreamClicks === 0, 'H: 別形式で粘れるうちは格下げしない');

  handle('media-error');
  ok(calls.applyVideoSrc.length === 2 && calls.applyVideoSrc[1] === 'https://example.invalid/v720-mp4',
     'H: 候補が尽きたら張り直しになる');
}

console.log(`test_playback_recovery: ${passed} passed`);
