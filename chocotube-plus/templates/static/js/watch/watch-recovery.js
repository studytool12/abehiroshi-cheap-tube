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
// HQ モード中は取得元の切替が使えないため、別の段階で代替する（v1.49）:
//   1. 映像の別形式への切替（手元の adaptive 形式から未試行のものへ。
//      音声版と同じ考え方。再取得はしない）
//   2. 統合形式（通常モード）への格下げ（再生の成立を優先する。
//      格下げしたら通常モード側の段階を最初から使う）
//   どちらもできない場合のみ、従来通り同じ URL の張り直しで粘る。
//   実測では、取得元（Cloudflare Worker）が返した adaptive の webm
//   形式（VP9/Opus）の URL がブラウザ側で 403 になる一方、mp4 系や
//   統合形式は通るケースがあり、同じ URL の張り直しでは直らなかった。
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
// v1.49: HQ 格下げまわりの状態。どちらも世代（_reloadGen）ごとに
// リセットされ、格下げは1つの動画読み込みにつき1回だけ。
let _hqDowngradedGen = -1;
let _hqVideoTriedUrls = new Set();
let _hqAudioTriedUrls = new Set();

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

// HQ 映像の別形式への切替（v1.49、音声版 _initHQAudioRecovery と
// 同じ考え方）。取得し直さず、手元の adaptive 映像形式から未試行の
// ものを選ぶ。実測で webm（VP9）が 403 で死に mp4（H.264）が通る
// ケースがあったため、現在とコンテナが違う形式を優先する。
function _recoverySwitchHQVideoFormat(player, savedTime) {
  const currentUrl = (typeof getVideoSrc === 'function') ? getVideoSrc() : '';
  if (!currentUrl) return false;
  const formats = (typeof streamVideoFormats !== 'undefined' ? streamVideoFormats : []) || [];
  const candidates = formats.filter(f => f && f.url && f.url !== currentUrl && !_hqVideoTriedUrls.has(f.url));
  if (!candidates.length) return false;
  const cur = formats.find(f => f && f.url === currentUrl);
  const curContainer = cur ? (cur.container || '') : '';
  const next = candidates.find(f => (f.container || '') !== '' && (f.container || '') !== curContainer) || candidates[0];
  _hqVideoTriedUrls.add(currentUrl);
  _hqVideoTriedUrls.add(next.url);
  const select = document.getElementById('hqVideoSelect');
  if (select) { try { select.value = next.url; } catch (_) {} }
  const wasPlaying = !player.paused;
  applyVideoSrc(player, next.url);
  player.removeAttribute('hidden');
  player.addEventListener('loadedmetadata', () => {
    if (savedTime > 0) { try { player.currentTime = savedTime; } catch (_) {} }
    if (wasPlaying) player.play().catch(() => {});
  }, { once: true });
  const st = document.getElementById('hqStatus');
  if (st) { st.textContent = '映像を別の形式で再接続しました'; st.className = 'hq-status'; }
  return true;
}

// 格下げ先の統合形式 URL を、手元のデータから選ぶ（v1.49）。
// 候補はサーバーから既に届いている formatStreams のみ。レベル制限
// （画質上限など）はサーバー側で適用済みのリストなので、ここで
// 選んでも制限の迂回にはならない。画質の優先順は setupQualities と
// 同じ（高い方から）。再生の成立が目的なので、データセーバー時の
// 最低画質への寄せはここでは行わない。
function _muxedCandidateUrl() {
  const sd = (typeof currentStreamData !== 'undefined') ? currentStreamData : null;
  const formats = (sd && sd.formatStreams) || [];
  const usable = formats.filter(f => f && f.url);
  if (usable.length) {
    // 元リストの並びを壊さないようコピーしてから並べ替える。
    // 画質の好み（abe_pref_quality）があればそれ以下で一番高いもの、
    // 無ければ一番高いもの（1440p / 2160p も正しく最上位になる）。
    const sorted = [...usable].sort((a, b) => {
      const ha = (typeof abeFormatHeight === 'function') ? abeFormatHeight(a) : (parseInt(a.qualityLabel) || 0);
      const hb = (typeof abeFormatHeight === 'function') ? abeFormatHeight(b) : (parseInt(b.qualityLabel) || 0);
      if (hb !== ha) return hb - ha;
      return (parseInt(b.fps) || 0) - (parseInt(a.fps) || 0);
    });
    const pref = (typeof abePrefQuality === 'function') ? abePrefQuality() : null;
    if (pref && typeof abePickByPrefQuality === 'function') {
      const picked = abePickByPrefQuality(sorted, pref);
      if (picked) return picked.url;
    }
    return sorted[0].url;
  }
  if (typeof lastNormalStreamSrc !== 'undefined' && lastNormalStreamSrc) return lastNormalStreamSrc;
  return '';
}

function _showHQDowngradeNotice() {
  const msg = '高画質で再生できなかったため、通常画質に切り替えました';
  if (typeof _gestureToast === 'function') _gestureToast(msg);
  const st = document.getElementById('streamAltStatus');
  if (st) {
    st.textContent = msg;
    st.className = 'pc-alt-status';
    setTimeout(() => {
      if (st.textContent === msg) { st.textContent = ''; st.className = 'pc-alt-status'; }
    }, 5000);
  }
}

// HQ → 統合形式（通常モード）への格下げ（v1.49）。再生モードの切替
// 自体は既存の modeStream ボタンのハンドラに任せ（HQ の後片付け・
// UI 同期を一括で行う）、こちらは「手元の統合形式を lastStreamSrc に
// 指してからクリックする」ことで再取得なしの即時格下げにする。
// 統合形式が手元に無い場合は格下げできない（false）。その場合は
// 従来の張り直しに任せる（モードだけ通常に倒すと、adaptive のみの
// データでは再び HQ へ戻され、無駄な往復になるため）。
function _recoveryDowngradeHQ(gen) {
  const modeStreamBtn = document.getElementById('modeStream');
  if (!modeStreamBtn) return false;
  if (modeStreamBtn.classList && modeStreamBtn.classList.contains('active')) return false;
  const muxedUrl = _muxedCandidateUrl();
  if (!muxedUrl) return false;
  _hqDowngradedGen = gen;
  lastStreamSrc = muxedUrl;
  // modeStream のハンドラは優先モードを 'stream' に保存するが、自動
  // 格下げでユーザーの HQ 選好まで変えないよう、元の値を復元する。
  let prevPref = null;
  try { prevPref = localStorage.getItem('chocotube_preferred_mode'); } catch (_) {}
  modeStreamBtn.click();
  if (prevPref && prevPref !== 'stream') {
    try { localStorage.setItem('chocotube_preferred_mode', prevPref); } catch (_) {}
  }
  _showHQDowngradeNotice();
  // 格下げ後は通常モード側のリカバリ段階（別取得元→全体リロード）を
  // 最初から使えるようサイクルをリセットする。格下げは世代ごとに
  // 1回だけなので、このリセットが無限ループにつながることはない。
  _playbackRecovery.reset();
  return true;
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
  if (gen !== _recoveryGen) {
    _playbackRecovery.reset();
    _recoveryGen = gen;
    _hqVideoTriedUrls = new Set();
    _hqAudioTriedUrls = new Set();
  }

  const action = _playbackRecovery.onFailure();
  if (action === 'wait') {
    if (!_recoveryWaitTimer) {
      const waitGen = gen;
      _recoveryWaitTimer = setTimeout(() => {
        _recoveryWaitTimer = null;
        // 待っている間に別の動画へ移っていたら、前の動画の失敗を
        // 新しい動画のリカバリとして数えない。
        if (waitGen !== ((typeof _reloadGen !== 'undefined') ? _reloadGen : 0)) return;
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

  if (inHQ) {
    // v1.49: HQ モードでは取得元の切替（doStreamAlt / reloadAll）が
    // ストリームモード専用のため、従来は上限まで同じ URL の張り直し
    // しかできず、URL 自体が死んでいる場合は復旧できなかった。
    // 再生の成立を優先し、早い段階で (1) 映像の別形式への切替、
    // (2) 統合形式への格下げ、を試す。それもできない場合のみ
    // 張り直しで粘る（試行回数は通常通り消費し、上限でエラー表示）。
    if (action === 'retry-same' && _recoverySwitchHQVideoFormat(player, savedTime)) {
      return;
    }
    if (_hqDowngradedGen !== gen && _recoveryDowngradeHQ(gen)) {
      return;
    }
    _recoveryRetrySame(player, savedTime);
  } else if (action === 'retry-same') {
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
    const currentUrl = audio.src || (select ? select.value : '');
    if (!currentUrl) return;
    // 試行済みを覚える。従来は「現在と違う最初の形式」を選び続け、
    // 3形式以上あると死んだ形式同士を行き来して全体リカバリへ
    // 進めなかった。
    _hqAudioTriedUrls.add(currentUrl);
    if (select && select.value) _hqAudioTriedUrls.add(select.value);
    const next = (typeof streamAudioFormats !== 'undefined' ? streamAudioFormats : [])
      .map(f => f && f.url)
      .find(u => u && !_hqAudioTriedUrls.has(u));
    if (next) {
      _hqAudioTriedUrls.add(next);
      // 映像はそのまま、音声だけ差し替える（再取得はしない）。
      // select の表示も合わせておく。
      if (select) { try { select.value = next; } catch (_) {} }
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
