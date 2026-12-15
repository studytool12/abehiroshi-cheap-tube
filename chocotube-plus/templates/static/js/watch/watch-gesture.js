// ── Mobile gestures (v1.34) ──
// 視聴ページのモバイルジェスチャー（タッチ端末だけ）。
// ・左右スワイプ：±10秒シーク（1回のスワイプで10秒）
// ・左右ダブルタップ：設定秒数（5/10/15/30、既定10）シーク（v2.50）
// ・右側（幅の右40%）の上下スワイプ：音量 ±10%（上＝上げる、下＝下げる）
// タップ・ボタン操作・それ以外の場所の上下スワイプ（ページスクロール）は邪魔しない。
// 動画（video要素）と埋め込み（iframe）の両方に対応する。

let _gesture = null;
let _lastTap = null; // {at, side} ダブルタップ判定（v2.50） // { startX, startY, mode: null | 'seek' | 'volume', lastX, lastY }

const _GESTURE_LOCK_PX = 12;   // 方向を決める移動量（ここを超えたらスクロールを止める）
const _GESTURE_FIRE_PX = 40;   // 動作を発火させる合計の移動量
const _GESTURE_SEEK_SEC = 10;  // 1回のスワイプで動く秒数
const _GESTURE_VOL_STEP = 10;  // 1回のスワイプで動く音量（%）

function initMobileGestures() {
  if (!('ontouchstart' in window)) return; // タッチ端末だけ
  const wrap = document.getElementById('playerWrap');
  if (!wrap) return;
  wrap.addEventListener('touchstart', _gestureStart, { passive: true });
  wrap.addEventListener('touchmove', _gestureMove, { passive: false });
  wrap.addEventListener('touchend', _gestureEnd, { passive: true });
  wrap.addEventListener('touchcancel', _gestureEnd, { passive: true });
}

function _gestureStart(e) {
  // 2本指以上（ピンチなど）はジェスチャーにしない
  if (!e.touches || e.touches.length !== 1) { _gesture = null; return; }
  // ボタン・スライダー・リンク・操作バーから始まったタッチはそのままにする
  const t = e.target;
  if (t && t.closest && t.closest('button, input, select, textarea, a, .vctrls')) return;
  const touch = e.touches[0];
  _gesture = {
    startX: touch.clientX,
    startY: touch.clientY,
    mode: null,
  };
}

function _gestureMove(e) {
  if (!_gesture || !e.touches || e.touches.length !== 1) return;
  const touch = e.touches[0];
  const dx = touch.clientX - _gesture.startX;
  const dy = touch.clientY - _gesture.startY;
  if (!_gesture.mode) {
    // まだ方向が決まっていない：少し動いたら方向を決める
    if (Math.abs(dx) < _GESTURE_LOCK_PX && Math.abs(dy) < _GESTURE_LOCK_PX) return;
    if (Math.abs(dx) >= Math.abs(dy)) {
      _gesture.mode = 'seek'; // 横方向
    } else {
      // 縦方向：始めた場所がプレイヤーの右側のときだけ音量にする
      const wrap = document.getElementById('playerWrap');
      const rect = wrap ? wrap.getBoundingClientRect() : null;
      const rightZone = rect ? rect.left + rect.width * 0.6 : 0;
      if (_gesture.startX >= rightZone) {
        _gesture.mode = 'volume';
      } else {
        // 左・中央の縦スワイプはページスクロールに任せる
        _gesture = null;
        return;
      }
    }
  }
  // 方向が決まったジェスチャーはページスクロールを止める
  e.preventDefault();
}

function _gestureEnd(e) {
  if (!_gesture) return;
  const touch = (e.changedTouches && e.changedTouches[0]) || null;
  if (!touch) { _gesture = null; return; }
  const dx = touch.clientX - _gesture.startX;
  const dy = touch.clientY - _gesture.startY;
  const mode = _gesture.mode;
  _gesture = null;
  if (mode === 'seek' && Math.abs(dx) >= _GESTURE_FIRE_PX) {
    _lastTap = null;
    _gestureSeek(dx > 0 ? _GESTURE_SEEK_SEC : -_GESTURE_SEEK_SEC);
  } else if (mode === 'volume' && Math.abs(dy) >= _GESTURE_FIRE_PX) {
    _lastTap = null;
    _gestureVolume(dy < 0 ? _GESTURE_VOL_STEP : -_GESTURE_VOL_STEP);
  } else if (!mode && Math.abs(dx) < _GESTURE_LOCK_PX && Math.abs(dy) < _GESTURE_LOCK_PX) {
    // v2.50 ダブルタップ: 350ms以内に同じ側（左1/3・右1/3）を2回
    const wrap = document.getElementById('playerWrap');
    const rect = wrap ? wrap.getBoundingClientRect() : null;
    const side = (rect && typeof abeDoubleTapSide === 'function')
      ? abeDoubleTapSide(touch.clientX - rect.left, rect.width) : null;
    const now = Date.now();
    if (side && _lastTap && _lastTap.side === side && now - _lastTap.at <= 350) {
      _lastTap = null;
      const sec = (typeof abeDoubleTapSeekSeconds === 'function'
          && typeof getSettings === 'function')
        ? abeDoubleTapSeekSeconds(getSettings().doubleTapSeekSec) : 10;
      _gestureSeek(side === 'left' ? -sec : sec);
    } else {
      _lastTap = side ? { at: now, side } : null;
    }
  }
}

// ── シーク ±10秒 ──
function _gestureSeek(sec) {
  const player = document.getElementById('videoPlayer');
  if (!player || !player.duration) return;
  player.currentTime = Math.max(0, Math.min(player.duration, player.currentTime + sec));
  const audio = document.getElementById('hqAudio');
  if (typeof hqActive !== 'undefined' && hqActive && audio) audio.currentTime = player.currentTime;
  _gestureToast((sec > 0 ? '＋' : '−') + Math.abs(sec) + '秒');
}

// ── 音量 ±10% ──
function _gestureVolume(stepPct) {
  // 既存の音量スライダーと同じ経路を通す（HQ音声・ミュート表示も連動する）
  const vcVol = document.getElementById('vcVol');
  if (vcVol) {
    vcVol.value = Math.max(0, Math.min(1, parseFloat(vcVol.value || '0') + stepPct / 100)).toFixed(2);
    vcVol.dispatchEvent(new Event('input'));
    _gestureToast('音量 ' + Math.round(parseFloat(vcVol.value) * 100) + '%');
    return;
  }
  const player = document.getElementById('videoPlayer');
  if (!player) return;
  player.volume = Math.max(0, Math.min(1, player.volume + stepPct / 100));
  _gestureToast('音量 ' + Math.round(player.volume * 100) + '%');
}

// ── 画面中央に短く出すフィードバック ──
let _gestureToastTimer = null;
function _gestureToast(text) {
  const wrap = document.getElementById('playerWrap');
  if (!wrap) return;
  let el = wrap.querySelector('.gesture-toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'gesture-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    wrap.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  if (_gestureToastTimer) clearTimeout(_gestureToastTimer);
  _gestureToastTimer = setTimeout(() => el.classList.remove('show'), 900);
}
