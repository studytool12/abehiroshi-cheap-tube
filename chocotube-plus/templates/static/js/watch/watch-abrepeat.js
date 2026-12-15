/* v2.26 A-Bリピート（学習・練習用、自前実装）。
   Aキー／ボタンで開始点、Bキー／ボタンで終了点を設定すると、
   その区間を繰り返す。もう一度押すと解除。動画が変わると自動解除。
   区間は端末内だけの状態で、サーバー送信なし。 */

/* 状態遷移（純粋関数）: state={a,b}（秒 or null）、t=現在位置。
   action='a'|'b'|'clear'。BはAより後ろでなければ設定しない
   （その場合はAを置き直す）。設定済みで同じキーを押すと解除。 */
function abeAbNext(state, action, t) {
  const a = state && typeof state.a === 'number' ? state.a : null;
  const b = state && typeof state.b === 'number' ? state.b : null;
  const now = Math.max(0, Number(t) || 0);
  if (action === 'clear') return { a: null, b: null };
  if (action === 'a') {
    if (a !== null && b !== null) return { a: null, b: null };
    return { a: now, b: (b !== null && b > now) ? b : null };
  }
  if (action === 'b') {
    if (a === null) return { a: now, b: null };
    if (b !== null) return { a: null, b: null };
    if (now <= a + 0.3) return { a: now, b: null };
    return { a, b: now };
  }
  return { a, b };
}

/* 区間末尾に達したら戻り先（A）を返す。それ以外は null。 */
function abeAbLoopTarget(state, t) {
  if (!state || typeof state.a !== 'number' || typeof state.b !== 'number') return null;
  return (Number(t) || 0) >= state.b ? state.a : null;
}

(function () {
  if (typeof document === 'undefined') return;
  const player = document.getElementById('videoPlayer');
  const btn = document.getElementById('abRepeatBtn');
  const status = document.getElementById('abRepeatStatus');
  if (!player) return;

  let state = { a: null, b: null };
  let videoKey = '';
  const fmt = (s) => {
    s = Math.max(0, Math.floor(s));
    const m = Math.floor(s / 60);
    return m + ':' + String(s % 60).padStart(2, '0');
  };
  function currentVideoKey() {
    try { return new URLSearchParams(location.search).get('v') || ''; } catch (_e) { return ''; }
  }
  function syncUI() {
    let label = 'A-Bリピート：開始点を設定';
    let text = '区間を繰り返します（キー A → B）';
    if (state.a !== null && state.b === null) {
      label = 'A-Bリピート：終了点を設定';
      text = '開始 ' + fmt(state.a) + ' — 終了点で B';
    } else if (state.a !== null && state.b !== null) {
      label = 'A-Bリピート：解除';
      text = fmt(state.a) + ' 〜 ' + fmt(state.b) + ' を繰り返し中';
    }
    if (btn) {
      btn.textContent = label;
      btn.classList.toggle('on', state.a !== null && state.b !== null);
      btn.setAttribute('aria-pressed', state.b !== null ? 'true' : 'false');
    }
    if (status) status.textContent = text;
  }
  function press(action) {
    state = abeAbNext(state, action, player.currentTime || 0);
    syncUI();
  }
  if (btn) btn.addEventListener('click', () => press(state.a === null ? 'a' : 'b'));

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.target && e.target.isContentEditable) return;
    if (player.hidden) return;
    if (e.key === 'a' || e.key === 'A') { e.preventDefault(); press('a'); }
    else if (e.key === 'b' || e.key === 'B') { e.preventDefault(); press('b'); }
  });

  player.addEventListener('timeupdate', () => {
    const key = currentVideoKey();
    if (key !== videoKey) {
      videoKey = key;
      if (state.a !== null) { state = { a: null, b: null }; syncUI(); }
      return;
    }
    const target = abeAbLoopTarget(state, player.currentTime || 0);
    if (target !== null) {
      player.currentTime = target;
      const audio = document.getElementById('hqAudio');
      if (audio && !audio.paused) audio.currentTime = target;
    }
  });
  videoKey = currentVideoKey();
  syncUI();
})();
