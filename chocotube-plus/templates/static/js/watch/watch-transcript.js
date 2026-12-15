function tsToSeconds(val) {
  if (!val && val !== 0) return 0;
  if (typeof val === 'number') {
    return val > 10000 ? val / 1000 : val;
  }
  return parseFloat(val) || 0;
}

function formatTs(secs) {
  secs = Math.floor(secs);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  return `${m}:${String(s).padStart(2,'0')}`;
}

/* ===== v2.02 字幕オーバーレイ（siatubeのアイデアを自前実装） =====
   既存トランスクリプト基盤（/api/transcript-data）をそのまま使い、
   映像上に現在行だけを表示する。ON/OFFと言語は端末に記憶する。
   トランスクリプト欄で言語を選ぶと字幕側も同じ言語に切り替わる。 */
const CAPTION_ON_KEY = 'chocotube_caption_on';
const CAPTION_LANG_KEY = 'chocotube_caption_lang';
let _captionLines = [];
let _captionVideoId = null;
let _captionTracks = [];
let _captionOn = (() => { try { return localStorage.getItem(CAPTION_ON_KEY) === '1'; } catch (_e) { return false; } })();

function setCaptionLines(lines) {
  _captionLines = (lines || []).map((line, i) => {
    const start = tsToSeconds(line.start);
    const next = lines[i + 1];
    const end = next ? tsToSeconds(next.start) : start + tsToSeconds(line.duration || 5);
    return { start, end: Math.max(end, start + 0.1), text: String(line.text || '').trim() };
  }).filter(l => l.text);
  const player = document.getElementById('videoPlayer');
  if (player) {
    // トランスクリプト欄を開かなくても字幕が進むよう、ここでも束ねる
    if (!player.dataset.transcriptBound) {
      player.dataset.transcriptBound = '1';
      player.addEventListener('timeupdate', () => { highlightTranscriptLine(player); updateCaptionOverlay(player); });
    }
    updateCaptionOverlay(player);
  }
}

function updateCaptionOverlay(player) {
  const overlay = document.getElementById('captionOverlay');
  const textEl = document.getElementById('captionText');
  if (!overlay || !textEl) return;
  if (!_captionOn || !_captionLines.length) { overlay.hidden = true; return; }
  const t = player.currentTime || 0;
  // 二分探索で現在行を引く（行数が多くても timeupdate で重くならない）
  let lo = 0, hi = _captionLines.length - 1, cur = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < _captionLines[mid].start) hi = mid - 1;
    else if (t >= _captionLines[mid].end) lo = mid + 1;
    else { cur = _captionLines[mid]; break; }
  }
  if (!cur) { overlay.hidden = true; return; }
  if (textEl.textContent !== cur.text) textEl.textContent = cur.text;
  overlay.hidden = false;
}

function _captionSyncBtn() {
  const btn = document.getElementById('vcCc');
  if (!btn) return;
  btn.classList.toggle('vc-cc-on', _captionOn);
  btn.setAttribute('aria-pressed', _captionOn ? 'true' : 'false');
}

function _captionPreferredTrack() {
  if (!_captionTracks.length) return null;
  let saved = '';
  try { saved = localStorage.getItem(CAPTION_LANG_KEY) || ''; } catch (_e) {}
  return _captionTracks.find(t => (t.language_code || t.languageCode) === saved)
    || _captionTracks.find(t => String(t.language_code || t.languageCode || '').startsWith('ja'))
    || _captionTracks[0];
}

async function loadCaptionLines(videoId, track) {
  if (!track) return;
  const lang = track.language_code || track.languageCode || '';
  const source = track.source || 'auto';
  try {
    const res = await fetch(`/api/transcript-data/${encodeURIComponent(videoId)}?lang=${encodeURIComponent(lang)}&source=${encodeURIComponent(source)}`);
    const data = await res.json();
    if (_captionVideoId !== videoId) return; // 動画が切り替わっていたら捨てる
    const lines = Array.isArray(data) ? data : (data.transcript || data.captions || []);
    if (lines.length) {
      try { localStorage.setItem(CAPTION_LANG_KEY, lang); } catch (_e) {}
      setCaptionLines(lines);
    }
  } catch (_e) { /* 字幕が取れなくても再生は止めない */ }
}

function toggleCaption() {
  _captionOn = !_captionOn;
  try { localStorage.setItem(CAPTION_ON_KEY, _captionOn ? '1' : '0'); } catch (_e) {}
  _captionSyncBtn();
  const player = document.getElementById('videoPlayer');
  if (_captionOn && !_captionLines.length && _captionVideoId) {
    loadCaptionLines(_captionVideoId, _captionPreferredTrack());
  } else if (player) {
    updateCaptionOverlay(player);
  }
}

function highlightTranscriptLine(player) {
  if (!transcriptTracks.length) return;
  const time = player.currentTime;
  const lines = document.querySelectorAll('.transcript-line[data-start]');
  let best = null;
  lines.forEach(line => {
    const start = parseFloat(line.dataset.start);
    const end = parseFloat(line.dataset.end);
    if (time >= start && time < end) best = line;
  });
  if (best && best !== activeTranscriptLine) {
    if (activeTranscriptLine) activeTranscriptLine.classList.remove('active');
    best.classList.add('active');
    activeTranscriptLine = best;
    const container = document.getElementById('transcriptContent');
    if (container) {
      const containerRect = container.getBoundingClientRect();
      const lineRect = best.getBoundingClientRect();
      const relativeTop = lineRect.top - containerRect.top + container.scrollTop;
      container.scrollTo({ top: relativeTop - container.clientHeight / 2, behavior: 'smooth' });
    }
  }
}

function renderTranscriptLines(content, lines) {
  setCaptionLines(lines); // v2.02: 字幕オーバーレイにも同じ行を渡す
  _transcriptRenderedLines = abeTranscriptNormalize(lines); // v2.26 検索・書き出し用
  content.innerHTML = '';
  lines.forEach((line, i) => {
    const startSec = tsToSeconds(line.start);
    const nextLine = lines[i + 1];
    const endSec = nextLine ? tsToSeconds(nextLine.start) : startSec + tsToSeconds(line.duration || 5);

    const div = document.createElement('div');
    div.className = 'transcript-line';
    div.dataset.start = startSec;
    div.dataset.end = endSec;
    div.innerHTML = `
      <span class="transcript-ts">${formatTs(startSec)}</span>
      <span class="transcript-text">${escapeHtml(line.text || '')}</span>
    `;
    div.addEventListener('click', () => {
      const player = document.getElementById('videoPlayer');
      if (player) {
        player.currentTime = startSec;
        player.play().catch(() => {});
        player.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    content.appendChild(div);
  });

  const player = document.getElementById('videoPlayer');
  if (player && !player.dataset.transcriptBound) {
    player.dataset.transcriptBound = '1';
    player.addEventListener('timeupdate', () => { highlightTranscriptLine(player); updateCaptionOverlay(player); });
  }
  _tsHitPos = -1;
  _applyTranscriptSearch(false); // v2.26 言語切替・翻訳後も検索を再適用
}

async function loadTranscript(videoId, lang, langBtns) {
  const content = document.getElementById('transcriptContent');
  content.innerHTML = '<div class="transcript-loading"><div class="transcript-spinner"></div>読み込み中...</div>';

  langBtns.forEach(btn => btn.classList.toggle('active', btn.dataset.lang === lang));
  currentLang = lang;
  try { localStorage.setItem(CAPTION_LANG_KEY, lang); } catch (_e) {} // v2.02 字幕言語の記憶
  activeTranscriptLine = null;

  const activeBtn = langBtns.find(b => b.dataset.lang === lang);
  const source = activeBtn ? (activeBtn.dataset.source || 'auto') : 'auto';

  try {
    const res = await fetch(`/api/transcript-data/${encodeURIComponent(videoId)}?lang=${encodeURIComponent(lang)}&source=${encodeURIComponent(source)}`);
    const data = await res.json();
    const lines = Array.isArray(data) ? data : (data.transcript || data.captions || []);

    if (!lines.length) {
      content.innerHTML = '<div class="transcript-empty">このトラックにはテキストがありません。</div>';
      return;
    }

    renderTranscriptLines(content, lines);

  } catch (e) {
    content.innerHTML = '<div class="transcript-empty">トランスクリプトの取得に失敗しました。</div>';
    console.error('transcript error:', e);
  }
}

let _transcriptAbort = null;

async function initTranscript(videoId) {
  const section = document.getElementById('transcriptSection');
  const body = document.getElementById('transcriptBody');
  const header = document.getElementById('transcriptHeader');
  const chevron = document.querySelector('.transcript-chevron');
  const langsEl = document.getElementById('transcriptLangs');
  const content = document.getElementById('transcriptContent');

  if (!section || !body) return;

  // 前回のリスナーをすべて解除し、UIをリセット
  if (_transcriptAbort) { _transcriptAbort.abort(); }
  _transcriptAbort = new AbortController();
  const signal = _transcriptAbort.signal;

  // v2.02: 前動画の字幕を残さない。CCボタンはトラック確認後に表示
  _captionLines = [];
  _captionTracks = [];
  _captionVideoId = videoId;
  const _ccBtn0 = document.getElementById('vcCc');
  if (_ccBtn0) _ccBtn0.hidden = true;
  const _ov0 = document.getElementById('captionOverlay');
  if (_ov0) _ov0.hidden = true;
  section.setAttribute('hidden', '');
  body.setAttribute('hidden', '');
  if (chevron) chevron.classList.remove('open');
  if (langsEl) langsEl.innerHTML = '';
  if (content) content.innerHTML = '';
  _transcriptRenderedLines = []; // v2.26 前動画の検索・書き出し対象を残さない
  _tsHits = []; _tsHitPos = -1;
  const _tsInput = document.getElementById('transcriptSearchInput');
  if (_tsInput) _tsInput.value = '';
  const _tsCount = document.getElementById('transcriptSearchCount');
  if (_tsCount) _tsCount.textContent = '';

  // 翻訳バーが残っていたら削除
  const oldBar = document.getElementById('transcriptTranslateBarWrap');
  if (oldBar) oldBar.remove();

  try {
    const res = await fetch(`/api/transcript-langs/${encodeURIComponent(videoId)}`, { signal });
    const data = await res.json();
    const tracks = Array.isArray(data) ? data : (data.tracks || []);

    if (!tracks.length) return;

    transcriptTracks = tracks;
    section.removeAttribute('hidden');
    // v2.02 字幕オーバーレイ: CCボタン表示＋前回ONなら記憶した言語で自動取得
    _captionTracks = tracks;
    const ccBtn = document.getElementById('vcCc');
    if (ccBtn) {
      ccBtn.hidden = false;
      _captionSyncBtn();
      ccBtn.addEventListener('click', toggleCaption, { signal });
    }
    if (_captionOn) loadCaptionLines(videoId, _captionPreferredTrack());

    const langBtns = [];
    const hasTranslatable = tracks.some(t => t.is_translatable);

    tracks.forEach(track => {
      const langCode = track.language_code || track.languageCode || '';
      const label = track.label || langCode || '?';
      const source = track.source || 'auto';
      const isGenerated = track.is_generated || false;

      const btn = document.createElement('button');
      btn.className = 'lang-btn';
      btn.dataset.lang = langCode;
      btn.dataset.source = source;
      btn.dataset.translatable = track.is_translatable ? '1' : '0';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = label;
      btn.appendChild(nameSpan);
      if (isGenerated) {
        const badge = document.createElement('span');
        badge.className = 'lang-badge lang-badge-auto';
        badge.textContent = '自動';
        btn.appendChild(badge);
      }
      if (source === 'yta') {
        const badge = document.createElement('span');
        badge.className = 'lang-badge lang-badge-yta';
        badge.textContent = 'YT';
        btn.appendChild(badge);
      }

      btn.addEventListener('click', () => {
        if (!body.hidden && btn.dataset.lang === currentLang) return;
        if (body.hidden) {
          body.removeAttribute('hidden');
          if (chevron) chevron.classList.add('open');
        }
        loadTranscript(videoId, btn.dataset.lang, langBtns);
        // 翻訳バーの表示切り替え
        if (translateBar) {
          if (btn.dataset.translatable === '1') {
            translateBar.removeAttribute('hidden');
          } else {
            translateBar.setAttribute('hidden', '');
          }
        }
      }, { signal });
      langBtns.push(btn);
      langsEl.appendChild(btn);
    });

    // 翻訳バー（yta で is_translatable なトラックがある場合のみ表示）
    let translateBar = null;
    if (hasTranslatable) {
      const barWrap = document.createElement('div');
      barWrap.id = 'transcriptTranslateBarWrap';
      translateBar = document.createElement('div');
      translateBar.className = 'transcript-translate-bar';
      translateBar.setAttribute('hidden', '');
      translateBar.innerHTML = `
        <span class="transcript-translate-label">翻訳</span>
        <select class="transcript-translate-select" id="transcriptTranslateLang">
          <option value="ja">日本語</option>
          <option value="en">English</option>
          <option value="zh-Hans">中文（簡体）</option>
          <option value="zh-Hant">中文（繁体）</option>
          <option value="ko">한국어</option>
          <option value="es">Español</option>
          <option value="fr">Français</option>
          <option value="de">Deutsch</option>
          <option value="pt">Português</option>
          <option value="ru">Русский</option>
          <option value="ar">العربية</option>
          <option value="hi">हिन्दी</option>
        </select>
        <button class="transcript-translate-btn" id="transcriptTranslateBtn">実行</button>
      `;
      barWrap.appendChild(translateBar);
      langsEl.after(barWrap);

      document.getElementById('transcriptTranslateBtn').addEventListener('click', async () => {
        const target = document.getElementById('transcriptTranslateLang').value;
        if (!currentLang) return;
        const content = document.getElementById('transcriptContent');
        content.innerHTML = '<div class="transcript-loading"><div class="transcript-spinner"></div>翻訳中...</div>';
        activeTranscriptLine = null;
        try {
          const res = await fetch(`/api/transcript-translate/${encodeURIComponent(videoId)}?lang=${encodeURIComponent(currentLang)}&target=${encodeURIComponent(target)}`);
          const data = await res.json();
          const lines = Array.isArray(data) ? data : [];
          if (!lines.length) {
            content.innerHTML = `<div class="transcript-empty">翻訳に失敗しました。${data.error ? '(' + escapeHtml(data.error) + ')' : ''}</div>`;
            return;
          }
          renderTranscriptLines(content, lines);
        } catch (e) {
          content.innerHTML = '<div class="transcript-empty">翻訳エラーが発生しました。</div>';
        }
      }, { signal });
    }

    header.addEventListener('click', (e) => {
      if (e.target.closest('.lang-btn')) return;
      const isOpen = !body.hidden;
      if (isOpen) {
        body.setAttribute('hidden', '');
        if (chevron) chevron.classList.remove('open');
      } else {
        body.removeAttribute('hidden');
        if (chevron) chevron.classList.add('open');
        if (!currentLang && langBtns.length > 0) {
          loadTranscript(videoId, langBtns[0].dataset.lang, langBtns);
          if (translateBar && langBtns[0].dataset.translatable === '1') {
            translateBar.removeAttribute('hidden');
          }
        }
      }
    }, { signal });

  } catch (e) {
    if (e.name !== 'AbortError') console.error('captions error:', e);
  }
}

/* ===== v2.26 文字起こし内検索・コピー・書き出し＋字幕サイズ（自前実装） =====
   検索・書き出しは読み込み済みの行だけを端末内で処理し、通信は増えない。 */
let _transcriptRenderedLines = [];

function abeTranscriptNormalize(lines) {
  const src = Array.isArray(lines) ? lines : [];
  return src.map((line, i) => {
    const start = tsToSeconds(line && line.start);
    const next = src[i + 1];
    const end = next ? tsToSeconds(next.start)
      : start + tsToSeconds((line && line.duration) || 5);
    return { start, end: Math.max(end, start + 0.1),
             text: String((line && line.text) || '').trim() };
  }).filter(l => l.text);
}

/* 空白区切りAND・大小文字無視。一致した行番号の一覧を返す。 */
function abeTranscriptSearch(lines, query) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const hits = [];
  (lines || []).forEach((line, i) => {
    const text = String((line && line.text) || '').toLowerCase();
    if (terms.every(t => text.includes(t))) hits.push(i);
  });
  return hits;
}

function abeSrtTime(sec) {
  const ms = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':'
    + String(s).padStart(2, '0') + ',' + String(ms % 1000).padStart(3, '0');
}

function abeTranscriptText(lines) {
  return abeTranscriptNormalize(lines)
    .map(l => '[' + formatTs(l.start) + '] ' + l.text).join('\n');
}

function abeTranscriptSrt(lines) {
  return abeTranscriptNormalize(lines).map((l, i) =>
    (i + 1) + '\n' + abeSrtTime(l.start) + ' --> ' + abeSrtTime(l.end)
    + '\n' + l.text).join('\n\n') + '\n';
}

function abeResolveCaptionSize(v) {
  return (v === 's' || v === 'l') ? v : 'm';
}

let _tsHits = [];
let _tsHitPos = -1;

function _applyTranscriptSearch(jump) {
  const input = document.getElementById('transcriptSearchInput');
  const count = document.getElementById('transcriptSearchCount');
  const query = input ? input.value : '';
  _tsHits = abeTranscriptSearch(_transcriptRenderedLines, query);
  const hitSet = new Set(_tsHits);
  document.querySelectorAll('.transcript-line[data-start]').forEach((el, i) => {
    el.classList.toggle('ts-match', hitSet.has(i));
    el.classList.remove('ts-current');
  });
  if (!String(query).trim()) {
    _tsHitPos = -1;
    if (count) count.textContent = '';
    return;
  }
  if (count) {
    count.textContent = _tsHits.length
      ? (_tsHitPos >= 0 ? (_tsHitPos + 1) + ' / ' : '') + _tsHits.length + '件'
      : '一致なし';
  }
  if (jump && _tsHits.length) _jumpTranscriptHit(0);
}

function _jumpTranscriptHit(delta) {
  if (!_tsHits.length) return;
  _tsHitPos = ((_tsHitPos + delta) % _tsHits.length + _tsHits.length) % _tsHits.length;
  const lineIdx = _tsHits[_tsHitPos];
  const els = document.querySelectorAll('.transcript-line[data-start]');
  els.forEach(el => el.classList.remove('ts-current'));
  const el = els[lineIdx];
  if (el) {
    el.classList.add('ts-current');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  const count = document.getElementById('transcriptSearchCount');
  if (count) count.textContent = (_tsHitPos + 1) + ' / ' + _tsHits.length + '件';
}

function _downloadTranscript(kind) {
  if (!_transcriptRenderedLines.length) return;
  const isSrt = kind === 'srt';
  const body = isSrt ? abeTranscriptSrt(_transcriptRenderedLines)
                     : abeTranscriptText(_transcriptRenderedLines);
  const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'transcript-' + (_captionVideoId || 'video') + (isSrt ? '.srt' : '.txt');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

(function () {
  if (typeof document === 'undefined') return;
  const input = document.getElementById('transcriptSearchInput');
  if (input) {
    input.addEventListener('input', () => { _tsHitPos = -1; _applyTranscriptSearch(false); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (_tsHitPos < 0) _applyTranscriptSearch(true);
        else _jumpTranscriptHit(e.shiftKey ? -1 : 1);
      }
    });
  }
  const prev = document.getElementById('transcriptSearchPrev');
  const next = document.getElementById('transcriptSearchNext');
  if (prev) prev.addEventListener('click', () => _jumpTranscriptHit(-1));
  if (next) next.addEventListener('click', () => _jumpTranscriptHit(1));
  const copyBtn = document.getElementById('transcriptCopyBtn');
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    if (!_transcriptRenderedLines.length) return;
    const text = abeTranscriptText(_transcriptRenderedLines);
    try {
      await navigator.clipboard.writeText(text);
    } catch (_e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_e2) {}
      ta.remove();
    }
    const old = copyBtn.textContent;
    copyBtn.textContent = 'コピーしました';
    setTimeout(() => { copyBtn.textContent = old; }, 1600);
  });
  const txtBtn = document.getElementById('transcriptTxtBtn');
  const srtBtn = document.getElementById('transcriptSrtBtn');
  if (txtBtn) txtBtn.addEventListener('click', () => _downloadTranscript('txt'));
  if (srtBtn) srtBtn.addEventListener('click', () => _downloadTranscript('srt'));

  /* 字幕サイズ（再生設定パネル、端末に記憶） */
  const sizeSelect = document.getElementById('captionSizeSelect');
  const overlay = document.getElementById('captionOverlay');
  function applyCaptionSize() {
    let size = 'm';
    try {
      if (typeof getSettings === 'function') size = abeResolveCaptionSize(getSettings().captionSize);
    } catch (_e) {}
    if (overlay) {
      overlay.classList.remove('caption-size-s', 'caption-size-m', 'caption-size-l');
      overlay.classList.add('caption-size-' + size);
    }
    if (sizeSelect) sizeSelect.value = size;
  }
  if (sizeSelect) {
    sizeSelect.addEventListener('change', () => {
      try {
        if (typeof getSettings === 'function' && typeof saveSettings === 'function') {
          saveSettings({ ...getSettings(), captionSize: abeResolveCaptionSize(sizeSelect.value) });
        }
      } catch (_e) {}
      applyCaptionSize();
    });
  }
  applyCaptionSize();
})();
