/* v2.25 再生キュー: 「次に再生」「キューに追加」で積んだ動画を順に再生する。
   localStorage のみに保存（端末内）。明示的に積んだものなので、自動再生
   設定が OFF でも再生終了時に次へ進む（ループ中・プレイリスト文脈は除く）。 */
'use strict';

var PLAY_QUEUE_KEY = 'abe_play_queue_v1';
var PLAY_QUEUE_MAX = 50;

function _queueValidId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(id);
}

function _queueNormalize(list) {
  if (!Array.isArray(list)) return [];
  var seen = {};
  var out = [];
  for (var i = 0; i < list.length && out.length < PLAY_QUEUE_MAX; i++) {
    var v = list[i];
    if (!v || !_queueValidId(v.videoId) || seen[v.videoId]) continue;
    seen[v.videoId] = 1;
    out.push({
      videoId: v.videoId,
      title: String(v.title || ''),
      author: String(v.author || ''),
      lengthSeconds: Number(v.lengthSeconds) || 0,
      addedAt: Number(v.addedAt) || 0,
    });
  }
  return out;
}

function getPlayQueue() {
  try {
    return _queueNormalize(JSON.parse(localStorage.getItem(PLAY_QUEUE_KEY) || '[]'));
  } catch (e) { return []; }
}

function _savePlayQueue(list) {
  var q = _queueNormalize(list);
  try { localStorage.setItem(PLAY_QUEUE_KEY, JSON.stringify(q)); } catch (e) {}
  if (typeof document !== 'undefined' && document.dispatchEvent
      && typeof CustomEvent !== 'undefined') {
    document.dispatchEvent(new CustomEvent('abe:queue-changed',
      { detail: { length: q.length } }));
  }
  return q;
}

function isInPlayQueue(videoId) {
  return getPlayQueue().some(function (v) { return v.videoId === videoId; });
}

/* next=true で先頭（次に再生）、false で末尾（キューに追加）。
   既に積まれていれば位置を移すだけ（二重に積まない）。戻り値は積んだ後の件数、
   不正な動画は -1。 */
function addToPlayQueue(video, opts) {
  if (!video || !_queueValidId(video.videoId)) return -1;
  var next = !!(opts && opts.next);
  var q = getPlayQueue().filter(function (v) { return v.videoId !== video.videoId; });
  var item = {
    videoId: video.videoId,
    title: String(video.title || ''),
    author: String(video.author || ''),
    lengthSeconds: Number(video.lengthSeconds) || 0,
    addedAt: Date.now(),
  };
  if (next) q.unshift(item); else q.push(item);
  return _savePlayQueue(q).length;
}

function removeFromPlayQueue(videoId) {
  var q = getPlayQueue();
  var out = q.filter(function (v) { return v.videoId !== videoId; });
  if (out.length === q.length) return false;
  _savePlayQueue(out);
  return true;
}

function clearPlayQueue() { _savePlayQueue([]); }

/* 再生終了時に次へ進む動画を取り出す。現在動画と同じものは捨てて次を探す。
   取り出した分はキューから消える。無ければ null。 */
function takeNextFromPlayQueue(currentVideoId) {
  var q = getPlayQueue();
  while (q.length && q[0].videoId === currentVideoId) q.shift();
  if (!q.length) { if (getPlayQueue().length) _savePlayQueue(q); return null; }
  var item = q.shift();
  _savePlayQueue(q);
  return item;
}

/* キュー内の動画を開いたら、その項目は消費済みとして外す。 */
function consumePlayQueueItem(videoId) {
  return removeFromPlayQueue(videoId);
}

/* ===== watch 画面のキューパネル ===== */
function _queueEsc(s) {
  if (typeof escapeHtml === 'function') return escapeHtml(s);
  return String(s || '').replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function renderPlayQueuePanel() {
  if (typeof document === 'undefined') return;
  var panel = document.getElementById('queuePanel');
  if (!panel) return;
  var q = getPlayQueue();
  if (!q.length) { panel.hidden = true; panel.innerHTML = ''; return; }
  panel.hidden = false;
  var items = q.map(function (v, i) {
    var dur = (typeof formatDuration === 'function' && v.lengthSeconds)
      ? formatDuration(v.lengthSeconds) : '';
    return '<div class="queue-item" data-qid="' + _queueEsc(v.videoId) + '">'
      + '<span class="queue-pos">' + (i + 1) + '</span>'
      + '<a class="queue-item-main" href="/watch?v=' + encodeURIComponent(v.videoId) + '">'
      + '<span class="queue-item-title">' + _queueEsc(v.title || v.videoId) + '</span>'
      + '<span class="queue-item-meta">' + _queueEsc(v.author)
      + (dur ? (v.author ? ' ・ ' : '') + _queueEsc(dur) : '') + '</span></a>'
      + '<button type="button" class="queue-remove-btn" data-qremove="'
      + _queueEsc(v.videoId) + '" title="キューから外す" aria-label="キューから外す">×</button>'
      + '</div>';
  }).join('');
  panel.innerHTML =
    '<div class="queue-panel-head"><span class="queue-panel-title">再生キュー（'
    + q.length + '件）</span>'
    + '<button type="button" class="queue-clear-btn" id="queueClearBtn">全て消す</button></div>'
    + '<div class="queue-list">' + items + '</div>';
  var clearBtn = panel.querySelector('#queueClearBtn');
  if (clearBtn) clearBtn.addEventListener('click', function () { clearPlayQueue(); });
  panel.querySelectorAll('[data-qremove]').forEach(function (btn) {
    btn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      removeFromPlayQueue(btn.dataset.qremove);
    });
  });
}

if (typeof document !== 'undefined' && typeof location !== 'undefined') {
  var _initPlayQueue = function () {
    if (location.pathname === '/watch') {
      var v = new URLSearchParams(location.search).get('v');
      if (v && _queueValidId(v)) consumePlayQueueItem(v);
    }
    renderPlayQueuePanel();
    document.addEventListener('abe:queue-changed', renderPlayQueuePanel);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _initPlayQueue);
  } else { _initPlayQueue(); }
}
