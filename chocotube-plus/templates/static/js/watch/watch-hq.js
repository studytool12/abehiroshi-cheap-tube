function setPendingHQMode() {
  const btn = document.getElementById('modeHQ');
  if (!btn) return;
  btn.disabled = true;
  btn.dataset.hqPending = 'true';
  btn.title = 'HQストリーム取得中...';
}

function setHQModeError(msg) {
  const btn = document.getElementById('modeHQ');
  if (!btn) return;
  btn.dataset.hqPending = 'false';
  btn.disabled = true;
  btn.title = msg || '高画質ストリームが取得できませんでした';
}

function teardownHQ() {
  const audio = document.getElementById('hqAudio');
  const player = document.getElementById('videoPlayer');
  hqSyncRemovers.forEach(fn => fn());
  hqSyncRemovers = [];
  if (audio) { audio.pause(); audio.src = ''; }
  if (player) player.muted = false;
  hqActive = false;
  window._pairPlayback = false;
  const hqBar = document.getElementById('hqBar');
  if (hqBar) hqBar.setAttribute('hidden', '');
}

// v1.49: 統合形式が無い動画を、通常モードのまま adaptive ペア
// （映像＋音声の分離形式）で再生する。以前は HQ モードへ自動で
// 切り替えていたが、「勝手に HQ になる」という不満を受けて廃止
// した。HQ モードはユーザーがボタンを押したときだけ入る。
// 再生機構（映像・音声の同期、形式切替のリカバリ）は HQ と共通の
// ため hqActive は立てるが、モードボタンの active 状態・バーの
// 表示は通常モードのままにし、モードが勝手に変わらないようにする。
function startAdaptivePairPlayback(restoreTime) {
  const videoSelect = document.getElementById('hqVideoSelect');
  const audioSelect = document.getElementById('hqAudioSelect');
  const player = document.getElementById('videoPlayer');
  if (!videoSelect || !audioSelect || !player || !videoSelect.value || !audioSelect.value) {
    // 使えるペアが無ければ、別取得元での再取得（自動リカバリ）へ。
    if (typeof handlePlaybackFailure === 'function') handlePlaybackFailure('no-streams');
    return;
  }
  hqActive = true;
  window._pairPlayback = true;
  // ユーザーが後から HQ ボタンを押して通常モードへ戻るとき用に、
  // 統合形式の戻り先を覚えておく（ペア再生中は getVideoSrc() が
  // 映像のみの URL を指し、戻り先に使えないため）。
  window._pairReturnSrc = (typeof lastNormalStreamSrc !== 'undefined' ? lastNormalStreamSrc : '') || '';
  const skeleton = document.getElementById('playerSkeleton');
  if (skeleton) skeleton.hidden = true;
  const errorEl = document.getElementById('playerError');
  if (errorEl) errorEl.hidden = true;
  player.removeAttribute('hidden');
  applyHQStream(restoreTime ?? null, true);
}

function setupHQSync(player, audio) {
  hqSyncRemovers.forEach(fn => fn());
  hqSyncRemovers = [];

  function onPlay() { audio.currentTime = player.currentTime; audio.play().catch(() => {}); }
  function onPause() { audio.pause(); }
  function onSeeked() { audio.currentTime = player.currentTime; }
  function onRateChange() { audio.playbackRate = player.playbackRate; }
  function onTimeUpdate() {
    if (Math.abs(audio.currentTime - player.currentTime) > 0.5) {
      audio.currentTime = player.currentTime;
    }
  }

  player.addEventListener('play', onPlay);
  player.addEventListener('pause', onPause);
  player.addEventListener('seeked', onSeeked);
  player.addEventListener('ratechange', onRateChange);
  player.addEventListener('timeupdate', onTimeUpdate);

  hqSyncRemovers = [
    () => player.removeEventListener('play', onPlay),
    () => player.removeEventListener('pause', onPause),
    () => player.removeEventListener('seeked', onSeeked),
    () => player.removeEventListener('ratechange', onRateChange),
    () => player.removeEventListener('timeupdate', onTimeUpdate),
  ];
}

function applyHQStream(restoreTime, autoplay) {
  const videoSelect = document.getElementById('hqVideoSelect');
  const audioSelect = document.getElementById('hqAudioSelect');
  const player = document.getElementById('videoPlayer');
  const audio = document.getElementById('hqAudio');
  const status = document.getElementById('hqStatus');

  const videoUrl = videoSelect ? videoSelect.value : '';
  const audioUrl = audioSelect ? audioSelect.value : '';

  if (!videoUrl || !audioUrl) {
    if (status) {
      status.textContent = 'ストリームが見つかりません';
      status.className = 'hq-status hq-fail';
    }
    return;
  }

  const ct = restoreTime ?? player.currentTime;
  const shouldPlay = autoplay ?? !player.paused;

  player.muted = true;
  applyVideoSrc(player, videoUrl);
  audio.src = audioUrl;
  audio.volume = volState.vol;
  audio.muted = volState.muted;
  // 映像側の再生速度に音声も合わせる（src 張り直しで 1x に戻らない
  // よう defaultPlaybackRate も揃える）。
  audio.playbackRate = player.playbackRate;
  audio.defaultPlaybackRate = player.defaultPlaybackRate || player.playbackRate;

  setupHQSync(player, audio);

  if (ct > 0) {
    player.addEventListener('loadedmetadata', () => {
      player.currentTime = ct;
      audio.currentTime = ct;
      if (shouldPlay) tryAutoplay(player, audio);
    }, { once: true });
  } else if (shouldPlay) {
    tryAutoplay(player, audio);
  }

  if (status) {
    status.textContent = '';
    status.className = 'hq-status';
  }
  // v1.41: HQの映像・音声の選択をサマリー行に反映する。
  if (typeof updateStreamSummary === 'function') updateStreamSummary();
}

function initHQMode(streamData) {
  // 新しい形式リストが来たら、リカバリの試行済み記録は捨てる
  // （前の動画で死んだ形式を新しい動画でも避け続けないため）。
  try { _hqAudioTriedUrls = new Set(); } catch (_) {}
  try { _hqVideoTriedUrls = new Set(); } catch (_) {}
  const adaptiveFormats = (streamData && streamData.adaptiveFormats) || [];

  function videoHeight(f) {
    const fromLabel = parseInt(f.qualityLabel);
    if (fromLabel) return fromLabel;
    const sizeMatch = (f.size || '').match(/x(\d+)/);
    return sizeMatch ? parseInt(sizeMatch[1]) : 0;
  }

  function encLabel(f) {
    const enc = (f.encoding || '').toLowerCase();
    if (enc.startsWith('av01') || enc.startsWith('av1')) return 'AV1';
    if (enc === 'vp9') return 'VP9';
    if (enc === 'h264' || enc === 'avc1') return 'H.264';
    if (enc === 'aac' || enc === 'mp4a') return 'AAC';
    if (enc === 'opus') return 'Opus';
    if (f.container === 'webm') return 'VP9';
    if (f.container === 'm4a' || f.container === 'mp4') return 'AAC';
    return enc || f.container || '?';
  }

  /* v2.05 コーデック適応選択: 端末が確実に再生できる範囲で圧縮効率の
     良い順に優先する（設定で固定も可）。判定が使えない環境は従来順。 */
  const CODEC_PREF = (typeof abeCodecOrder === 'function')
    ? abeCodecOrder(
        (typeof getSettings === 'function') ? getSettings().codecPref : 'auto',
        (typeof abeCodecSupport === 'function') ? abeCodecSupport() : {})
    : { 'H.264': 0, 'VP9': 1, 'AV1': 2 };

  const videoFormats = adaptiveFormats
    .filter(f => f && f.url && f.type && f.type.startsWith('video/'))
    .sort((a, b) => {
      const hDiff = videoHeight(b) - videoHeight(a);
      if (hDiff !== 0) return hDiff;
      return (CODEC_PREF[encLabel(a)] ?? 9) - (CODEC_PREF[encLabel(b)] ?? 9);
    });

  const audioFormats = adaptiveFormats
    .filter(f => f && f.url && f.type && f.type.startsWith('audio/'))
    .sort((a, b) => (parseInt(b.bitrate) || 0) - (parseInt(a.bitrate) || 0));

  if (audioFormats.length > 0) {
    streamBestAudioUrl = audioFormats[0].url;
    streamAudioFormats = audioFormats;
  }

  streamVideoFormats = videoFormats;

  const modeHQBtn = document.getElementById('modeHQ');
  if (videoFormats.length === 0 || audioFormats.length === 0) {
    if (modeHQBtn) {
      modeHQBtn.disabled = true;
      modeHQBtn.title = '高画質ストリームが取得できませんでした';
      modeHQBtn.dataset.hqPending = 'false';
    }
    return;
  }

  if (modeHQBtn) {
    modeHQBtn.disabled = false;
    modeHQBtn.title = '';
    modeHQBtn.dataset.hqPending = 'false';
  }

  const videoSelect = document.getElementById('hqVideoSelect');
  const audioSelect = document.getElementById('hqAudioSelect');
  const vcHQVidOpts = document.getElementById('vcHQVidOpts');
  const vcHQAudOpts = document.getElementById('vcHQAudOpts');
  const vcHQVidBtn  = document.getElementById('vcHQVidBtn');
  const vcHQAudBtn  = document.getElementById('vcHQAudBtn');

  function shortQualityLabel(select, fallback) {
    const opt = select.options[select.selectedIndex];
    if (!opt) return fallback;
    return opt.textContent.split(' [')[0] || fallback;
  }

  function syncHQOverlayFromSelects() {
    if (vcHQVidBtn) vcHQVidBtn.textContent = shortQualityLabel(videoSelect, '映像');
    if (vcHQAudBtn) vcHQAudBtn.textContent = shortQualityLabel(audioSelect, '音声');
    if (vcHQVidOpts) {
      vcHQVidOpts.querySelectorAll('.vctrls-dd-opt').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.url === videoSelect.value);
      });
    }
    if (vcHQAudOpts) {
      vcHQAudOpts.querySelectorAll('.vctrls-dd-opt').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.url === audioSelect.value);
      });
    }
  }

  function closeHQOverlayDropdowns() {
    document.querySelectorAll('.vctrls-dd-wrap.dd-open').forEach(w => w.classList.remove('dd-open'));
  }

  // 自由度設定 abe_pref_quality があれば、HQ／ペア再生の初期映像も
  // 好み以下で一番高い画質にする（形式リストはレベル制限済みなので
  // 上限は超えない）。無ければ従来通り最高画質。
  const _prefQ = (typeof abePrefQuality === 'function') ? abePrefQuality() : null;
  const _prefFmt = (_prefQ && typeof abePickByPrefQuality === 'function')
    ? abePickByPrefQuality(videoFormats, _prefQ) : null;
  const _defaultVideoUrl = _prefFmt ? _prefFmt.url : (videoFormats[0] && videoFormats[0].url);

  videoSelect.innerHTML = '';
  if (vcHQVidOpts) vcHQVidOpts.innerHTML = '';
  videoFormats.forEach((f, i) => {
    const fps = f.fps ? ` ${f.fps}fps` : '';
    const label = `${f.qualityLabel || '?'}${fps} [${encLabel(f)}]`;

    const opt = document.createElement('option');
    opt.value = f.url;
    opt.textContent = label;
    if (f.url === _defaultVideoUrl) opt.selected = true;
    videoSelect.appendChild(opt);

    if (vcHQVidOpts) {
      const btn = document.createElement('button');
      btn.className = 'vctrls-dd-opt';
      btn.textContent = label;
      btn.dataset.url = f.url;
      btn.addEventListener('click', () => {
        videoSelect.value = f.url;
        videoSelect.dispatchEvent(new Event('change'));
        closeHQOverlayDropdowns();
      });
      vcHQVidOpts.appendChild(btn);
    }
  });

  audioSelect.innerHTML = '';
  if (vcHQAudOpts) vcHQAudOpts.innerHTML = '';
  audioFormats.forEach((f, i) => {
    const kbps = f.bitrate ? `${Math.round(parseInt(f.bitrate) / 1000)}kbps` : '?';
    const label = `${kbps} [${encLabel(f)}]`;

    const opt = document.createElement('option');
    opt.value = f.url;
    opt.textContent = label;
    audioSelect.appendChild(opt);

    if (vcHQAudOpts) {
      const btn = document.createElement('button');
      btn.className = 'vctrls-dd-opt';
      btn.textContent = label;
      btn.dataset.url = f.url;
      btn.addEventListener('click', () => {
        audioSelect.value = f.url;
        audioSelect.dispatchEvent(new Event('change'));
        closeHQOverlayDropdowns();
      });
      vcHQAudOpts.appendChild(btn);
    }
  });

  videoSelect.onchange = () => {
    syncHQOverlayFromSelects();
    if (hqActive) applyHQStream();
  };
  audioSelect.onchange = () => {
    syncHQOverlayFromSelects();
    if (hqActive) applyHQStream();
  };
  syncHQOverlayFromSelects();

  if (hqActive) {
    const hqStatusEl = document.getElementById('hqStatus');
    if (hqStatusEl) { hqStatusEl.textContent = ''; hqStatusEl.className = 'hq-status'; }
    applyHQStream(null, true);
  } else if (window._pendingPairPlayback) {
    // v1.49: 統合形式が無い動画は、HQ モードへ自動で切り替えず、
    // 通常モードのまま adaptive ペアで再生する。
    window._pendingPairPlayback = false;
    startAdaptivePairPlayback();
  }
}

