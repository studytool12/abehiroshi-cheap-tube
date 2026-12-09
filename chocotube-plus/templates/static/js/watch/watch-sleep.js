// ── Sleep timer (v1.31) ──
// 視聴ページのスリープタイマー。15分 / 30分 / 60分 / オフ。
// 時間が来たら再生を止めて、プレイヤーに「おやすみ」表示を出す。
// ページを離れるとタイマーは消える（このページだけのタイマー）。

let _sleepTimerId = null;   // setInterval の ID
let _sleepEndAt = 0;        // 終了時刻（Date.now() ミリ秒）
let _sleepMinutes = 0;      // 設定中の分数（0 = オフ）

function initSleepTimer() {
  const btns = document.querySelectorAll('#sleepBtns .sleep-btn');
  if (!btns.length) return;
  btns.forEach(btn => {
    btn.addEventListener('click', () => {
      const min = parseInt(btn.dataset.min || '0', 10) || 0;
      setSleepTimer(min);
    });
  });
  _renderSleepUI();
}

function setSleepTimer(minutes) {
  _clearSleepTimer();
  _sleepMinutes = minutes;
  if (minutes > 0) {
    _sleepEndAt = Date.now() + minutes * 60 * 1000;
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
}

function _sleepTick() {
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
  _pauseAllPlayback();
  const overlay = document.getElementById('sleepOverlay');
  if (overlay) overlay.hidden = false;
  _renderSleepUI();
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
  const totalSec = Math.ceil(remainMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  label.textContent = '残り ' + m + ':' + String(s).padStart(2, '0');
}

function _renderSleepUI() {
  const label = document.getElementById('sleepRemaining');
  if (label) {
    const active = _sleepMinutes > 0 && _sleepEndAt > 0;
    label.hidden = !active;
    if (active) _updateSleepRemaining(_sleepEndAt - Date.now());
  }
  document.querySelectorAll('#sleepBtns .sleep-btn').forEach(btn => {
    const min = parseInt(btn.dataset.min || '0', 10) || 0;
    btn.classList.toggle('active', min === _sleepMinutes);
  });
}

// 「再生を再開する」ボタン（オーバーレイ内）
document.addEventListener('DOMContentLoaded', () => {
  const resumeBtn = document.getElementById('sleepResumeBtn');
  if (resumeBtn) resumeBtn.addEventListener('click', _resumeFromSleep);
});
