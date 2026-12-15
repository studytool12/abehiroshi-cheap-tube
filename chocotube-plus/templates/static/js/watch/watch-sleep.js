// ── Sleep timer (v1.31 / v2.50 動画終了時＋フェードアウト) ──
// 視聴ページのスリープタイマー。15分 / 30分 / 60分 / 動画終了時 / オフ。
// 時間が来たら音量を約3秒かけてフェードアウトしてから再生を止め、
// プレイヤーに「おやすみ」表示を出す。フェード前の音量は停止後に戻す
// （次に再生を再開したとき元の音量で鳴る）。
// 「動画終了時」はこの動画が終わったら止める一回限りで、自動送り・
// プレイリストの次へ進む動きも止める（__abeSleepEndArmed を各所で確認）。
// 端末には記憶しない（ページを離れるとタイマーは消える）。

let _sleepTimerId = null;   // setInterval の ID
let _sleepEndAt = 0;        // 終了時刻（Date.now() ミリ秒）
let _sleepMinutes = 0;      // 設定中の分数（0 = オフ、'end' = 動画終了時）
let _sleepFadeId = null;    // フェードアウト用 interval の ID
let _sleepFadeRestore = null; // フェード前の音量 [{el, volume}]

function _sleepNormalize(v) {
  if (typeof abeSleepNormalizeMode === 'function') return abeSleepNormalizeMode(v);
  if (v === 'end') return 'end';
  const n = Number(v);
  return [15, 30, 60].includes(n) ? n : 0;
}

function initSleepTimer() {
  const btns = document.querySelectorAll('#sleepBtns .sleep-btn');
  if (!btns.length) return;
  btns.forEach(btn => {
    btn.addEventListener('click', () => {
      setSleepTimer(_sleepNormalize(btn.dataset.min));
    });
  });
  const player = document.getElementById('videoPlayer');
  if (player && !player.dataset.sleepBound) {
    player.dataset.sleepBound = '1';
    player.addEventListener('ended', () => {
      if (_sleepMinutes === 'end') _sleepFire();
    });
  }
  _renderSleepUI();
}

function setSleepTimer(mode) {
  _clearSleepTimer();
  _cancelSleepFade(true);
  _sleepMinutes = _sleepNormalize(mode);
  window.__abeSleepEndArmed = _sleepMinutes === 'end';
  if (typeof _sleepMinutes === 'number' && _sleepMinutes > 0) {
    _sleepEndAt = Date.now() + _sleepMinutes * 60 * 1000;
    _sleepTimerId = setInterval(_sleepTick, 1000);
    _sleepTick();
  } else if (_sleepMinutes === 'end') {
    // 残り時間表示を動画の残りに追従させる
    _sleepTimerId = setInterval(_sleepTick, 1000);
    _sleepTick();
  }
  _renderSleepUI();
}

function _clearSleepTimer() {
  if (_sleepTimerId !== null) {
    clearInterval(_sleepTimerId);
    _sleepTimerId = null;
  }
  _sleepEndAt = 0;
  window.__abeSleepEndArmed = false;
}

function _sleepTick() {
  if (_sleepMinutes === 'end') {
    const player = document.getElementById('videoPlayer');
    const label = document.getElementById('sleepRemaining');
    if (label) {
      label.hidden = false;
      if (player && player.duration && isFinite(player.duration)) {
        const remainSec = Math.max(0, player.duration - (player.currentTime || 0));
        label.textContent = '動画終了時（残り '
          + (typeof abeSleepRemainingText === 'function'
              ? abeSleepRemainingText(remainSec * 1000)
              : Math.ceil(remainSec) + '秒') + '）';
      } else {
        label.textContent = '動画終了時';
      }
    }
    return;
  }
  const remainMs = _sleepEndAt - Date.now();
  if (remainMs <= 0) {
    _sleepFire();
    return;
  }
  _updateSleepRemaining(remainMs);
}

function _sleepFire() {
  _clearSleepTimer();
  _sleepMinutes = 0;
  _renderSleepUI();
  _sleepFadeOutThenStop();
}

/* 音量をフェードアウトしてから止める。すでに止まっている・音量0・
   iframe再生のときはフェードせず即停止（iframeは音量を触れない）。 */
function _sleepFadeOutThenStop() {
  const targets = [];
  try {
    const player = document.getElementById('videoPlayer');
    if (player && !player.hidden && !player.paused && !player.muted && player.volume > 0) {
      targets.push(player);
    }
  } catch (_) {}
  try {
    const hqAudio = document.getElementById('hqAudio');
    if (hqAudio && !hqAudio.paused && !hqAudio.muted && hqAudio.volume > 0
        && typeof hqActive !== 'undefined' && hqActive) {
      targets.push(hqAudio);
    }
  } catch (_) {}
  if (!targets.length) {
    _pauseAllPlayback();
    _showSleepOverlay();
    return;
  }
  _sleepFadeRestore = targets.map(el => ({ el, volume: el.volume }));
  const fadeMs = (typeof ABE_SLEEP_FADE_MS === 'number') ? ABE_SLEEP_FADE_MS : 3000;
  const startedAt = Date.now();
  _sleepFadeId = setInterval(() => {
    const elapsed = Date.now() - startedAt;
    let done = true;
    _sleepFadeRestore.forEach(({ el, volume }) => {
      const next = (typeof abeSleepFadeVolume === 'function')
        ? abeSleepFadeVolume(volume, elapsed, fadeMs)
        : Math.max(0, volume * (1 - elapsed / fadeMs));
      try { el.volume = next; } catch (_) {}
      if (next > 0) done = false;
    });
    if (done || elapsed >= fadeMs) {
      _cancelSleepFade(false);
      _pauseAllPlayback();
      _restoreSleepVolume();
      _showSleepOverlay();
    }
  }, 100);
}

function _cancelSleepFade(restoreVolume) {
  if (_sleepFadeId !== null) {
    clearInterval(_sleepFadeId);
    _sleepFadeId = null;
  }
  if (restoreVolume) _restoreSleepVolume();
}

function _restoreSleepVolume() {
  if (!_sleepFadeRestore) return;
  _sleepFadeRestore.forEach(({ el, volume }) => {
    try { el.volume = volume; } catch (_) {}
  });
  _sleepFadeRestore = null;
}

function _showSleepOverlay() {
  const overlay = document.getElementById('sleepOverlay');
  if (overlay) overlay.hidden = false;
}

// 再生中のものを全部止める（video / HQ音声 / iframe埋め込み）
function _pauseAllPlayback() {
  try {
    const player = document.getElementById('videoPlayer');
    if (player && !player.paused) player.pause();
  } catch (_) {}
  try {
    const hqAudio = document.getElementById('hqAudio');
    if (hqAudio && !hqAudio.paused) hqAudio.pause();
  } catch (_) {}
  try {
    if (typeof _sendIframeCmd === 'function') _sendIframeCmd('pauseVideo', []);
  } catch (_) {}
}

function _resumeFromSleep() {
  _cancelSleepFade(true);
  const overlay = document.getElementById('sleepOverlay');
  if (overlay) overlay.hidden = true;
  try {
    const player = document.getElementById('videoPlayer');
    if (player && player.src && player.paused) player.play().catch(() => {});
  } catch (_) {}
  try {
    const hqAudio = document.getElementById('hqAudio');
    if (hqAudio && hqAudio.src && hqAudio.paused && typeof hqActive !== 'undefined' && hqActive) hqAudio.play().catch(() => {});
  } catch (_) {}
  try {
    if (typeof _sendIframeCmd === 'function') _sendIframeCmd('playVideo', []);
  } catch (_) {}
}

function _updateSleepRemaining(remainMs) {
  const label = document.getElementById('sleepRemaining');
  if (!label) return;
  label.textContent = '残り ' + (typeof abeSleepRemainingText === 'function'
    ? abeSleepRemainingText(remainMs)
    : Math.ceil(remainMs / 1000) + '秒');
}

function _renderSleepUI() {
  const label = document.getElementById('sleepRemaining');
  if (label) {
    const active = _sleepMinutes === 'end'
      || (typeof _sleepMinutes === 'number' && _sleepMinutes > 0 && _sleepEndAt > 0);
    label.hidden = !active;
    if (active && _sleepMinutes !== 'end') _updateSleepRemaining(_sleepEndAt - Date.now());
  }
  document.querySelectorAll('#sleepBtns .sleep-btn').forEach(btn => {
    btn.classList.toggle('active', _sleepNormalize(btn.dataset.min) === _sleepMinutes);
  });
}

// 「再生を再開する」ボタン（オーバーレイ内）
document.addEventListener('DOMContentLoaded', () => {
  const resumeBtn = document.getElementById('sleepResumeBtn');
  if (resumeBtn) resumeBtn.addEventListener('click', _resumeFromSleep);
});
