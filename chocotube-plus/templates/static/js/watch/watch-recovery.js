// ── 再生失敗時の自動リカバリ（v1.47）──
// 再生開始後（メディアエラー / HLS の致命的エラー / バッファ詰まり /
// HQ 音声のエラー）に、ユーザーが何もしなくても復帰する確率を上げる
// ための段階的エスカレーション。
//
// 段階（1サイクル内）:
//   1. retry-same    : 同じ URL を位置保持で張り直す（HLS の自己回復で
//                      直らなかった場合の受け皿。一時的な回線断に効く）
//   2. switch-source : 別取得元で取り直す（既存の doStreamAlt。
//                      exclude リストで試行済みインスタンスを外す）
//   3. reload-all    : 全体を読み直す（既存の reloadAll）
//   上限到達          : 諦めてエラー表示（playerError＋再読み込みボタン）
//
// 上限仕様（暴走防止）:
//   - 試行は1サイクル最大 RECOVERY_MAX_ATTEMPTS 回まで
//   - サイクル開始から RECOVERY_WINDOW_MS を超えたら打ち切る
//   - 試行間隔は最低 RECOVERY_MIN_INTERVAL_MS 空ける（連打防止）
//   - 'playing' に到達したらサイクルをリセットする
// 経路の単一選択やレベル制には触れない（再取得は全て既存の
// fetchBestStream / doStreamAlt の範囲内で、サーバー側の制限が効く）。

const RECOVERY_MAX_ATTEMPTS = 3;
const RECOVERY_WINDOW_MS = 90 * 1000;
const RECOVERY_MIN_INTERVAL_MS = 2500;
const RECOVERY_STALL_MS = 15 * 1000; // waiting がこの時間続いたら詰まりとみなす
const RECOVERY_ACTIONS = ['retry-same', 'switch-source', 'reload-all'];

// DOM 非依存の状態機械（単体テスト対象）。
// now はテストで差し替えられるよう注入可能にしている。
class PlaybackRecovery {
  constructor(opts = {}) {
    this.maxAttempts = opts.maxAttempts ?? RECOVERY_MAX_ATTEMPTS;
    this.windowMs = opts.windowMs ?? RECOVERY_WINDOW_MS;
    this.minIntervalMs = opts.minIntervalMs ?? RECOVERY_MIN_INTERVAL_MS;
    this._now = opts.now || (() => Date.now());
    this.reset();
  }

  reset() {
    this.attempts = 0;
    this.startedAt = 0;
    this.lastAttemptAt = 0;
    this.notified = false;
  }

  // 失敗を記録し、次に取るべき行動を返す。
  // 'retry-same' | 'switch-source' | 'reload-all' | 'wait' | 'give-up'
  // 'wait' の間は attempts を増やさない（waitMs() 後に再評価すること）。
  onFailure() {
    const t = this._now();
    if (this.attempts === 0 && this.startedAt === 0) this.startedAt = t;
    if (this.attempts >= this.maxAttempts) return 'give-up';
    if (this.startedAt && t - this.startedAt > this.windowMs) return 'give-up';
    if (this.attempts > 0 && t - this.lastAttemptAt < this.minIntervalMs) return 'wait';
    this.attempts++;
    this.lastAttemptAt = t;
    return RECOVERY_ACTIONS[this.attempts - 1] || 'give-up';
  }

  // 'wait' が返ったとき、あと何 ms 待てば再評価できるか。
  waitMs() {
    if (!this.lastAttemptAt) return 0;
    return Math.max(0, this.minIntervalMs - (this._now() - this.lastAttemptAt));
  }

  onSuccess() {
    this.reset();
  }
}

// テストから上限値を差し替えられるよう、インスタンスは公開しておく。
const _playbackRecovery = new PlaybackRecovery();
let _recoveryGen = -1;
let _recoveryWaitTimer = null;
let _recoveryStallTimer = null;

function _recoveryToast() {
  if (_playbackRecovery.notified) return;
  _playbackRecovery.notified = true;
  if (typeof _gestureToast === 'function') _gestureToast('再接続しています…');
}

function showPlaybackFatalError() {
  const skeleton = document.getElementById('playerSkeleton');
  if (skeleton) skeleton.hidden = true;
  const player = document.getElementById('videoPlayer');
  if (player) player.setAttribute('hidden', '');
  const errorEl = document.getElementById('playerError');
  const errorMsg = document.getElementById('playerErrorMsg');
  const reloadBtn = document.getElementById('reloadBtn');
  if (errorEl) errorEl.hidden = false;
  if (errorMsg) errorMsg.textContent = '再生を復旧できませんでした。しばらく経ってから再試行してください。';
  if (reloadBtn) reloadBtn.hidden = false;
  if (typeof recordFallbackHistory === 'function') {
    recordFallbackHistory('recovery', false, (typeof currentVideoId !== 'undefined' ? currentVideoId : ''));
  }
}

// 段1: 同じ URL を位置保持で張り直す。
function _recoveryRetrySame(player, savedTime) {
  const url = (typeof getVideoSrc === 'function') ? getVideoSrc() : '';
  if (!url) { handlePlaybackFailure('retry-same-unavailable'); return; }
  const wasPlaying = !player.paused;
  applyVideoSrc(player, url);
  player.removeAttribute('hidden');
  player.addEventListener('loadedmetadata', () => {
    if (savedTime > 0) { try { player.currentTime = savedTime; } catch (_) {} }
    if (wasPlaying) player.play().catch(() => {});
  }, { once: true });
}

// 再生の失敗（メディアエラー / HLS 致命的エラー / ストール / HQ 音声）を
// 受け取り、段階に応じて自動リカバリする。setupPlayer の
// playerErrorHandler と HLS リスナー、ストール監視から呼ばれる。
function handlePlaybackFailure(reason) {
  const player = document.getElementById('videoPlayer');
  if (!player) return;
  if (typeof reloadAllInProgress !== 'undefined' && reloadAllInProgress) return;
  const inHQ = (typeof hqActive !== 'undefined' && hqActive);
  if (typeof isStreamModeActive === 'function' && !isStreamModeActive() && !inHQ) return;
  const gen = (typeof _reloadGen !== 'undefined') ? _reloadGen : 0;
  if (gen !== _recoveryGen) { _playbackRecovery.reset(); _recoveryGen = gen; }

  const action = _playbackRecovery.onFailure();
  if (action === 'wait') {
    if (!_recoveryWaitTimer) {
      _recoveryWaitTimer = setTimeout(() => {
        _recoveryWaitTimer = null;
        handlePlaybackFailure(reason);
      }, _playbackRecovery.waitMs());
    }
    return;
  }
  if (action === 'give-up') {
    showPlaybackFatalError();
    return;
  }

  _recoveryToast();
  const videoId = (typeof currentVideoId !== 'undefined' && currentVideoId)
    || (typeof params !== 'undefined' ? params.get('v') : '')
    || '';
  const savedTime = player.currentTime || 0;
  const myGen = gen;

  if (action === 'retry-same' || inHQ) {
    // HQ モードでは取得元の切替（doStreamAlt / reloadAll）がストリーム
    // モード専用の仕組みのため、上限までは映像 URL の張り直しで代替
    // する（試行回数は通常通り消費し、上限でエラー表示に進む）。
    _recoveryRetrySame(player, savedTime);
  } else if (action === 'switch-source') {
    // 既存の別取得元フォールバック（位置保持・exclude 付き）。
    // 失敗したら次段（reload-all）へ進める。
    player.setAttribute('hidden', '');
    doStreamAlt(videoId, savedTime).catch(() => {
      if (myGen === ((typeof _reloadGen !== 'undefined') ? _reloadGen : 0)) {
        handlePlaybackFailure('switch-source-failed');
      }
    });
  } else if (action === 'reload-all') {
    // reloadAll は内部で失敗を握る（失敗時は playerError を表示する
    // ようにしてある）。成功してもメディアが死んでいれば、再度の
    // error で次段（give-up）へ進む。
    reloadAll(videoId);
  }
}

// ストール監視: 'waiting' が長く続いたら失敗として扱う。
// ポーズ中・終了後は監視しない。'playing' 到達でサイクルをリセットする。
function _initStallWatchdog(player) {
  const clear = () => {
    if (_recoveryStallTimer) { clearTimeout(_recoveryStallTimer); _recoveryStallTimer = null; }
  };
  player.addEventListener('waiting', () => {
    clear();
    if (player.paused || player.ended) return;
    _recoveryStallTimer = setTimeout(() => {
      _recoveryStallTimer = null;
      if (!player.paused && !player.ended && player.readyState < 3) {
        handlePlaybackFailure('stall');
      }
    }, RECOVERY_STALL_MS);
  });
  player.addEventListener('playing', () => {
    clear();
    _playbackRecovery.onSuccess();
  });
  player.addEventListener('canplay', clear);
  player.addEventListener('pause', clear);
  player.addEventListener('ended', clear);
}

// HQ 音声のエラー監視: 別の音声形式があれば自動で切り替え、
// 候補が尽きたら全体のリカバリ（別取得元）に進める。
function _initHQAudioRecovery(player) {
  const audio = document.getElementById('hqAudio');
  if (!audio || audio.dataset.recoveryInit) return;
  audio.dataset.recoveryInit = '1';
  audio.addEventListener('error', () => {
    if (typeof hqActive === 'undefined' || !hqActive) return;
    const select = document.getElementById('hqAudioSelect');
    const currentUrl = select ? select.value : (audio.src || '');
    if (!currentUrl) return;
    const next = (typeof streamAudioFormats !== 'undefined' ? streamAudioFormats : [])
      .map(f => f && f.url)
      .find(u => u && u !== currentUrl && u !== audio.src);
    if (next) {
      // 映像はそのまま、音声だけ差し替える（再取得はしない）。
      // select の表示とは一時的にずれるが、選び直せば同期する。
      audio.src = next;
      try { audio.currentTime = player.currentTime; } catch (_) {}
      if (!player.paused) audio.play().catch(() => {});
      const st = document.getElementById('hqStatus');
      if (st) { st.textContent = '音声を別の形式で再接続しました'; st.className = 'hq-status'; }
    } else {
      handlePlaybackFailure('hq-audio');
    }
  });
}

// setupPlayer から呼ばれる初期化（冪等）。
function initPlaybackRecovery(player, videoId) {
  if (!player || player.dataset.recoveryInit) return;
  player.dataset.recoveryInit = '1';
  _initStallWatchdog(player);
  _initHQAudioRecovery(player);
}
