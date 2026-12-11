// v1.46 経路再設計：nocookie / edu の埋め込み（iframe）モードを削除した
// ため、IFrame API の postMessage 制御・トラッキングは不要になった。
// このファイルには、他の watch スクリプトが使う小さなヘルパーだけを残す。

function parseTimeSec(s) {
  const t = (s || '').trim();
  if (!t) return -1;
  if (/^\d+(\.\d+)?$/.test(t)) return parseFloat(t);
  const parts = t.split(':').map(p => parseInt(p, 10));
  if (parts.some(isNaN) || parts.length < 2 || parts.length > 3) return -1;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

// 旧 iframe トラッキングの停止フック。埋め込みモード削除に伴い実処理は
// 無くなったが、モード切替ハンドラからの呼び出し互換のため残す。
function stopIframeTracking() {
  if (typeof _iframePolling !== 'undefined' && _iframePolling) {
    clearInterval(_iframePolling);
    _iframePolling = null;
  }
}

function getEstimatedCurrentTime() {
  const player = document.getElementById('videoPlayer');
  return player ? player.currentTime : 0;
}

function isPlaybackModeActive(modeId) {
  const mode = document.getElementById(modeId);
  return !!mode && mode.classList.contains('active');
}

function isStreamModeActive() {
  return isPlaybackModeActive('modeStream');
}
