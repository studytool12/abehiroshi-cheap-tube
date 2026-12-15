/* v2.29 時刻付きメモ＋集中モード（自前実装）。
   メモは動画ごとに端末内（library.js の abe_video_notes_v1）だけに保存し、
   サーバーには送らない。時刻を押すとその位置へ飛ぶ。シークバーにも印が出る。
   集中モードは関連動画・コメント・説明を隠してプレイヤーだけに集中する表示。 */

function abeNoteFmtTime(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h > 0 ? h + ':' + String(m).padStart(2, '0') + ':' + s : m + ':' + s;
}

/* メモ一覧を書き出し用テキストにする（純粋関数）。 */
function abeNotesToText(title, notes) {
  const lines = [];
  if (title) lines.push(String(title));
  for (const n of (Array.isArray(notes) ? notes : [])) {
    lines.push(abeNoteFmtTime(n.t) + ' ' + String(n.text || ''));
  }
  return lines.join('\n');
}

(function () {
  if (typeof document === 'undefined') return;
  const player = document.getElementById('videoPlayer');
  const section = document.getElementById('notesSection');
  if (!player || !section) return;
  const listEl = document.getElementById('notesList');
  const input = document.getElementById('noteInput');
  const addBtn = document.getElementById('noteAddBtn');
  const timeLabel = document.getElementById('noteTimeLabel');
  const copyBtn = document.getElementById('notesCopyBtn');
  const txtBtn = document.getElementById('notesTxtBtn');
  const emptyEl = document.getElementById('notesEmpty');
  const focusToggle = document.getElementById('focusModeToggle');
  let videoKey = '';

  function currentVideoKey() {
    try { return new URLSearchParams(location.search).get('v') || ''; } catch (_e) { return ''; }
  }
  function notes() {
    return (typeof getVideoNotes === 'function') ? getVideoNotes(videoKey) : [];
  }
  function renderMarkers() {
    const track = document.querySelector('.vctrls-seek-track');
    if (!track) return;
    let wrap = document.getElementById('noteMarkers');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'noteMarkers';
      track.appendChild(wrap);
    }
    wrap.textContent = '';
    const dur = Number(player.duration) || 0;
    if (!dur) return;
    for (const n of notes()) {
      if (n.t > dur) continue;
      const dot = document.createElement('div');
      dot.className = 'note-marker';
      dot.style.left = (n.t / dur * 100) + '%';
      dot.title = abeNoteFmtTime(n.t) + ' ' + n.text;
      wrap.appendChild(dot);
    }
  }
  function render() {
    const items = notes();
    listEl.textContent = '';
    if (emptyEl) emptyEl.hidden = items.length > 0;
    for (const n of items) {
      const row = document.createElement('div');
      row.className = 'note-row';
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'note-jump';
      jump.textContent = abeNoteFmtTime(n.t);
      jump.title = 'この時刻へ移動';
      jump.addEventListener('click', () => {
        player.currentTime = n.t;
        const audio = document.getElementById('hqAudio');
        if (audio && !audio.paused) audio.currentTime = n.t;
        if (player.paused) player.play().catch(() => {});
      });
      const text = document.createElement('span');
      text.className = 'note-text';
      text.textContent = n.text;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'note-del';
      del.textContent = '×';
      del.title = 'このメモを削除';
      del.setAttribute('aria-label', 'このメモを削除');
      del.addEventListener('click', () => {
        if (typeof removeVideoNote === 'function') removeVideoNote(videoKey, n.id);
        render();
      });
      row.appendChild(jump);
      row.appendChild(text);
      row.appendChild(del);
      listEl.appendChild(row);
    }
    renderMarkers();
  }
  function addNote() {
    const text = (input.value || '').trim();
    if (!text || !videoKey) return;
    if (typeof addVideoNote === 'function') {
      addVideoNote(videoKey, player.currentTime || 0, text);
    }
    input.value = '';
    render();
  }
  if (addBtn) addBtn.addEventListener('click', addNote);
  if (input) input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addNote(); }
  });
  function titleText() {
    const el = document.querySelector('.watch-title');
    return el ? el.textContent.trim() : '';
  }
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    const text = abeNotesToText(titleText(), notes());
    try { await navigator.clipboard.writeText(text); copyBtn.textContent = 'コピーしました'; }
    catch (_e) { copyBtn.textContent = 'コピーできませんでした'; }
    setTimeout(() => { copyBtn.textContent = 'メモをコピー'; }, 1600);
  });
  if (txtBtn) txtBtn.addEventListener('click', () => {
    const blob = new Blob([abeNotesToText(titleText(), notes())], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'notes-' + (videoKey || 'video') + '.txt';
    a.click();
    URL.revokeObjectURL(url);
  });

  /* 集中モード: 関連・コメント・説明・チャプター・文字起こしを隠す。
     メモ欄は残す（集中しながらメモするため）。端末に記憶する。 */
  const FOCUS_KEY = 'abe_focus_mode_v1';
  function applyFocus(on) {
    document.body.classList.toggle('focus-mode', !!on);
    if (focusToggle) {
      focusToggle.setAttribute('aria-checked', on ? 'true' : 'false');
      focusToggle.dataset.state = on ? 'checked' : 'unchecked';
      const thumb = focusToggle.querySelector('.switch-thumb');
      if (thumb) thumb.dataset.state = on ? 'checked' : 'unchecked';
    }
    try { localStorage.setItem(FOCUS_KEY, on ? '1' : '0'); } catch (_e) {}
  }
  let focusOn = false;
  try { focusOn = localStorage.getItem(FOCUS_KEY) === '1'; } catch (_e) {}
  applyFocus(focusOn);
  if (focusToggle) focusToggle.addEventListener('click', () => {
    focusOn = !focusOn;
    applyFocus(focusOn);
  });

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.target && e.target.isContentEditable) return;
    if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      if (input) { input.focus(); }
    }
  });

  player.addEventListener('timeupdate', () => {
    const key = currentVideoKey();
    if (key !== videoKey) { videoKey = key; render(); }
    if (timeLabel) timeLabel.textContent = abeNoteFmtTime(player.currentTime || 0);
  });
  player.addEventListener('loadedmetadata', renderMarkers);
  videoKey = currentVideoKey();
  render();
})();
