function initModeBar(videoId) {
  const player = document.getElementById('videoPlayer');
  const errorEl = document.getElementById('playerError');
  const errorMsg = document.getElementById('playerErrorMsg');
  const reloadBtn = document.getElementById('reloadBtn');
  const modeStream = document.getElementById('modeStream');
  const modeHQ = document.getElementById('modeHQ');

  // Custom stream source dropdown
  const streamSrcBtn   = document.getElementById('streamSrcBtn');
  const streamSrcPanel = document.getElementById('streamSrcPanel');
  const streamSrcLabel = document.getElementById('streamSrcLabel');
  const _srcLabels = { companion: 'Bot認証', auto: '並列', invidious: 'Inv', acethinker: 'Acethinker', freemake: 'Freemake', cobalt: 'Cobalt', prince: 'Prince', davidcyril: 'DavidCyril', prexzy: 'Prexzy', piped: 'Piped', typetype: 'TypeType', zernio: 'Zernio', sia: 'Sia' };

  function _isZernioSrc() {
    return ((typeof streamSourcePref !== 'undefined') ? streamSourcePref : (getSettings().streamSource || 'companion')) === 'zernio';
  }

  function _applyZernioVisibility(val) {
    if (!modeStream.classList.contains('active')) return;
    const _zb  = document.getElementById('zernioBar');
    const _zqb = document.getElementById('zernioQualBar');
    const _qb  = document.getElementById('qualityBar');
    if (val === 'zernio') {
      if (_qb) _qb.setAttribute('hidden', '');
      if (_zb) _zb.removeAttribute('hidden');
      if (typeof setInstanceLabel === 'function') setInstanceLabel('zernio');
    } else {
      if (_zb) _zb.setAttribute('hidden', '');
      if (_zqb) _zqb.setAttribute('hidden', '');
      if (_qb) _qb.removeAttribute('hidden');
    }
  }

  function syncStreamSrcUI(val) {
    if (streamSrcLabel) streamSrcLabel.textContent = _srcLabels[val] || val;
    document.querySelectorAll('.pc-stream-src-item').forEach(item => {
      item.classList.toggle('selected', item.dataset.src === val);
    });
    _applyZernioVisibility(val);
  }
  window._syncStreamSrcUI = syncStreamSrcUI;

  if (streamSrcBtn && streamSrcPanel) {
    const initVal = (typeof streamSourcePref !== 'undefined')
      ? streamSourcePref
      : (getSettings().streamSource || 'companion');
    syncStreamSrcUI(initVal);

    streamSrcBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      streamSrcPanel.hidden = !streamSrcPanel.hidden;
    });

    streamSrcPanel.addEventListener('click', (e) => { e.stopPropagation(); });

    document.querySelectorAll('.pc-stream-src-item').forEach(item => {
      item.addEventListener('click', () => {
        const val = item.dataset.src;
        if (typeof streamSourcePref !== 'undefined') streamSourcePref = val;
        saveSettings({ ...getSettings(), streamSource: val });
        syncStreamSrcUI(val);
        streamSrcPanel.hidden = true;
        if (typeof updateStreamSummary === 'function') setTimeout(updateStreamSummary, 900);
        if (typeof _renderSettingsTab === 'function') _renderSettingsTab();
        if (val === 'zernio') {
          // 旧フェッチを無効化してからZernioを起動
          if (typeof _reloadGen !== 'undefined') _reloadGen++;
          if (typeof window._zernioActivate === 'function') window._zernioActivate();
        } else if (typeof reloadAll === 'function') {
          reloadAll(videoId);
        }
      });
    });

    document.addEventListener('click', () => { streamSrcPanel.hidden = true; });
  }

  reloadBtn.addEventListener('click', () => {
    errorEl.hidden = true;
    reloadBtn.hidden = true;
    if (typeof getVideoSrc === 'function' && getVideoSrc()) {
      // src がある場合はそのまま読み直す（従来動作）。
      player.removeAttribute('hidden');
      player.load();
      player.play().catch(() => {});
    } else if (typeof reloadAll === 'function') {
      // v1.47: src が無い（取得自体が失敗した）場合は全体を読み直す。
      reloadAll(videoId);
    }
  });

  function setOverlayQualMode(mode) {
    const qw = document.getElementById('vcQualWrap');
    const vw = document.getElementById('vcHQVidWrap');
    const aw = document.getElementById('vcHQAudWrap');
    if (mode === 'stream') {
      if (qw) qw.removeAttribute('hidden');
      if (vw) vw.setAttribute('hidden', '');
      if (aw) aw.setAttribute('hidden', '');
    } else if (mode === 'hq') {
      if (qw) qw.setAttribute('hidden', '');
      if (vw) vw.removeAttribute('hidden');
      if (aw) aw.removeAttribute('hidden');
    } else {
      if (qw) qw.setAttribute('hidden', '');
      if (vw) vw.setAttribute('hidden', '');
      if (aw) aw.setAttribute('hidden', '');
    }
    if (typeof updateStreamSummary === 'function') setTimeout(updateStreamSummary, 500);
  }

  function savePreferredMode(mode) {
    try { localStorage.setItem('chocotube_preferred_mode', mode); } catch {}
  }

  modeStream.addEventListener('click', () => {
    if (modeStream.classList.contains('active')) return;
    savePreferredMode('stream');
    const ct = getEstimatedCurrentTime();
    stopIframeTracking();
    if (hqActive) teardownHQ();
    modeStream.classList.add('active');
    modeHQ.classList.remove('active');
    errorEl.hidden = true;
    reloadBtn.hidden = true;
    document.getElementById('vctrls').classList.add('vctrls-show');
    setOverlayQualMode('stream');
    _applyZernioVisibility((typeof streamSourcePref !== 'undefined') ? streamSourcePref : (getSettings().streamSource || 'companion'));
    if (streamAltBarReady) {
      document.getElementById('streamAltBtn').removeAttribute('hidden');
      setInstanceLabel(cachedInvInstance);
    }
    if (lastStreamSrc) {
      applyVideoSrc(player, lastStreamSrc);
      player.removeAttribute('hidden');
      if (ct > 1) {
        player.addEventListener('loadedmetadata', () => {
          player.currentTime = ct;
          player.play().catch(() => {});
        }, { once: true });
      } else {
        player.play().catch(() => {});
      }
    } else if (player.src) {
      player.removeAttribute('hidden');
      player.play().catch(() => {});
    } else {
      // v1.48: ストリーム未取得のままこのモードへ入った場合は、
      // 終端エラーを出さず、別取得元での取得を開始する。取得を
      // 試みても駄目だったときだけ従来のエラーを出す。
      const _vid = (typeof currentVideoId !== 'undefined' && currentVideoId)
        || (typeof params !== 'undefined' ? params.get('v') : '')
        || '';
      const _skel = document.getElementById('playerSkeleton');
      if (_vid && typeof doStreamAlt === 'function') {
        if (_skel) _skel.hidden = false;
        doStreamAlt(_vid).catch(() => {
          if (_skel) _skel.hidden = true;
          errorEl.hidden = false;
          errorMsg.textContent = 'ストリームURLが取得できませんでした。しばらく経ってから再試行してください。';
        });
      } else {
        errorEl.hidden = false;
        errorMsg.textContent = 'ストリームURLが取得できませんでした。しばらく経ってから再試行してください。';
      }
    }
  });

  modeHQ.addEventListener('click', () => {
    if (modeHQ.classList.contains('active')) return;
    savePreferredMode('hq');
    const ct = getEstimatedCurrentTime();
    stopIframeTracking();
    // v1.49: adaptive ペア再生中（通常モードのまま分離形式を再生中）
    // は getVideoSrc() が映像のみの URL を指し、通常モードへの
    // 戻り先に使えない。その場合はペア開始時点の統合形式を戻り先
    // にする。ユーザーが明示的に HQ へ入ったのでペア再生扱いは解く。
    lastStreamSrc = window._pairPlayback
      ? (window._pairReturnSrc || lastStreamSrc)
      : ((streamOnlyMode === 'audio' && lastNormalStreamSrc) ? lastNormalStreamSrc : (getVideoSrc() || player.src));
    window._pairPlayback = false;
    if (streamOnlyMode !== 'normal') {
      streamOnlyMode = 'normal';
      const _pw = document.getElementById('playerWrap');
      if (_pw) _pw.classList.remove('stream-audio-only');
      const _atb = document.getElementById('audioTrackBar');
      if (_atb) _atb.setAttribute('hidden', '');
      const _vtb = document.getElementById('videoTrackBar');
      if (_vtb) _vtb.setAttribute('hidden', '');
    }
    modeHQ.classList.add('active');
    modeStream.classList.remove('active');
    errorEl.hidden = true;
    reloadBtn.hidden = true;
    document.getElementById('streamAltBtn').setAttribute('hidden', '');
    document.getElementById('qualityBar').setAttribute('hidden', '');
    document.getElementById('hqBar').removeAttribute('hidden');
    document.getElementById('vctrls').classList.add('vctrls-show');
    setOverlayQualMode('hq');
    const _zbHQ = document.getElementById('zernioBar');
    if (_zbHQ) _zbHQ.setAttribute('hidden', '');
    const _zqbHQ = document.getElementById('zernioQualBar');
    if (_zqbHQ) _zqbHQ.setAttribute('hidden', '');
    hqActive = true;
    player.removeAttribute('hidden');
    const _hqVidSel = document.getElementById('hqVideoSelect');
    if (_hqVidSel && _hqVidSel.options.length > 0) {
      applyHQStream(ct, true);
    } else {
      const _hqSt = document.getElementById('hqStatus');
      if (_hqSt) { _hqSt.textContent = '読み込み中...'; _hqSt.className = 'hq-status'; }
    }
  });

  // v1.49: HQ（高画質・高音質）モードへは自動で入らない。以前は
  // 保存済みの優先モード（localStorage の chocotube_preferred_mode）
  // や URL の mode 指定が残っていると、開いただけで HQ に入って
  // しまい、「勝手に HQ になる」という不満があったため廃止した。
  // 開始時は常に通常（ストリーム）モードで、HQ はユーザーが
  // ボタンを押したときだけ有効になる。
  // v1.46 経路再設計：nocookie / edu / piped モードも削除済みで、
  // 旧モード指定は無視する。

  initZernioBar(videoId);
}

function initZernioBar(videoId) {
  const zernioBar      = document.getElementById('zernioBar');
  const zernioQualBar  = document.getElementById('zernioQualBar');
  const zernioNormalBtn = document.getElementById('zernioNormalBtn');
  const zernioVideoBtn  = document.getElementById('zernioVideoBtn');
  const zernioStatus    = document.getElementById('zernioStatus');
  const zernioQualBtns  = document.getElementById('zernioQualBtns');
  if (!zernioBar || !zernioNormalBtn || !zernioVideoBtn) return;

  const player = document.getElementById('videoPlayer');
  let _zernioLoading = false;

  async function _fetchZernio(formatId) {
    if (_zernioLoading) return null;
    _zernioLoading = true;
    if (zernioStatus) {
      zernioStatus.textContent = '取得中...';
      zernioStatus.className = 'pc-alt-status';
    }
    try {
      const res = await fetch(`/api/zerniostream/${encodeURIComponent(videoId)}?formatId=${formatId}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const url = (await res.text()).trim();
      if (!url || !url.startsWith('http')) throw new Error('無効なURL');
      if (zernioStatus) zernioStatus.textContent = '';
      return url;
    } catch (e) {
      if (zernioStatus) {
        zernioStatus.textContent = '取得失敗: ' + e.message;
        zernioStatus.className = 'pc-alt-status stream-alt-fail';
      }
      return null;
    } finally {
      _zernioLoading = false;
    }
  }

  // 通常ボタン（format 2: 360p 映像＋音声）
  zernioNormalBtn.addEventListener('click', async () => {
    if (zernioNormalBtn.classList.contains('active')) return;
    zernioNormalBtn.classList.add('active');
    zernioVideoBtn.classList.remove('active');
    if (zernioQualBar) zernioQualBar.setAttribute('hidden', '');
    if (zernioQualBtns) zernioQualBtns.querySelectorAll('.quality-btn').forEach(b => b.classList.remove('active'));

    const ct = player.currentTime;
    const wasPlaying = !player.paused;
    const url = await _fetchZernio(2);
    if (!url) { zernioNormalBtn.classList.remove('active'); return; }
    if (typeof setInstanceLabel === 'function') setInstanceLabel('zernio');
    player.muted = (typeof volState !== 'undefined') ? volState.muted : false;
    player.src = url;
    player.currentTime = ct;
    if (wasPlaying) player.play().catch(() => {});
  });

  // 映像のみボタン
  zernioVideoBtn.addEventListener('click', () => {
    if (zernioVideoBtn.classList.contains('active')) return;
    zernioVideoBtn.classList.add('active');
    zernioNormalBtn.classList.remove('active');
    if (zernioQualBar) zernioQualBar.removeAttribute('hidden');
    // 最高画質（最後のボタン = 1440p AV1）を自動選択
    if (zernioQualBtns) {
      const bestBtn = zernioQualBtns.querySelector('.quality-btn:last-child');
      if (bestBtn && !bestBtn.classList.contains('active')) bestBtn.click();
    }
  });

  // 外部から通常ストリームを強制取得するための関数（ソース切替時など）
  window._zernioActivate = async () => {
    zernioNormalBtn.classList.remove('active');
    zernioVideoBtn.classList.remove('active');
    if (zernioQualBar) zernioQualBar.setAttribute('hidden', '');
    if (zernioQualBtns) zernioQualBtns.querySelectorAll('.quality-btn').forEach(b => b.classList.remove('active'));
    zernioNormalBtn.click();
  };

  // Zernioソースが初期選択済みなら通常を自動アクティブ
  {
    const _curSrc = (typeof streamSourcePref !== 'undefined') ? streamSourcePref : (getSettings().streamSource || 'companion');
    if (_curSrc === 'zernio' && !zernioNormalBtn.classList.contains('active') && !zernioVideoBtn.classList.contains('active')) {
      zernioNormalBtn.click();
    }
  }

  // 映像のみ画質ボタン
  if (zernioQualBtns) {
    zernioQualBtns.querySelectorAll('.quality-btn').forEach(btn => {
      const fid = parseInt(btn.dataset.fid, 10);
      btn.addEventListener('click', async () => {
        if (btn.classList.contains('active')) return;
        zernioQualBtns.querySelectorAll('.quality-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const ct = player.currentTime;
        const wasPlaying = !player.paused;
        const url = await _fetchZernio(fid);
        if (!url) { btn.classList.remove('active'); return; }
        if (typeof setInstanceLabel === 'function') setInstanceLabel('zernio');
        player.muted = true;
        player.src = url;
        player.currentTime = ct;
        if (wasPlaying) player.play().catch(() => {});
      });
    });
  }
}

async function tryAutoplay(videoEl, audioEl) {
  async function _doPlay() {
    if (audioEl) {
      return Promise.all([videoEl.play(), audioEl.play()]);
    }
    return videoEl.play();
  }
  try {
    await _doPlay();
    return;
  } catch (e) {
    if (e.name === 'AbortError') {
      await new Promise(r => setTimeout(r, 120));
      try {
        await _doPlay();
        return;
      } catch (e2) {
        if (e2.name !== 'NotAllowedError') return;
      }
    } else if (e.name !== 'NotAllowedError') {
      return;
    }
  }
  videoEl.muted = true;
  if (audioEl) audioEl.muted = true;
  try {
    await _doPlay();
    videoEl.dispatchEvent(new CustomEvent('autoplay-muted', { detail: { hasAudio: !!audioEl } }));
  } catch (_) {}
}

function setupStreamOnlyBtns() {
  const qualityBtns  = document.getElementById('qualityBtns');
  const vcQualOpts   = document.getElementById('vcQualOpts');
  const audioTrackBtns = document.getElementById('audioTrackBtns');
  if (!qualityBtns) return;

  // Remove previous track buttons
  qualityBtns.querySelectorAll('.quality-btn-track').forEach(b => b.remove());
  if (vcQualOpts) vcQualOpts.querySelectorAll('.vctrls-dd-opt-track').forEach(b => b.remove());

  function addPanelBtn(label, mode) {
    const btn = document.createElement('button');
    btn.className = 'quality-btn quality-btn-track';
    btn.textContent = label;
    btn.dataset.trackMode = mode;
    btn.addEventListener('click', () => switchStreamOnlyMode(mode));
    qualityBtns.appendChild(btn);
  }

  // v1.41: 画質の選択肢と形式の選択肢の境目に区切りラベルを入れる。
  let overlayTrackSepAdded = false;
  function addOverlayOpt(label, mode) {
    if (!vcQualOpts) return;
    if (!overlayTrackSepAdded) {
      overlayTrackSepAdded = true;
      const sep = document.createElement('div');
      sep.className = 'vctrls-dd-label';
      sep.textContent = '形式';
      vcQualOpts.appendChild(sep);
    }
    const opt = document.createElement('button');
    opt.className = 'vctrls-dd-opt vctrls-dd-opt-track';
    opt.textContent = label;
    opt.dataset.trackMode = mode;
    opt.addEventListener('click', () => {
      switchStreamOnlyMode(mode);
      document.querySelectorAll('.vctrls-dd-wrap.dd-open').forEach(w => w.classList.remove('dd-open'));
    });
    vcQualOpts.appendChild(opt);
  }

  // "通常" button — always first, active when in normal mode
  addPanelBtn('通常', 'normal');
  addOverlayOpt('通常', 'normal');
  if (streamOnlyMode === 'normal') {
    document.querySelectorAll('#qualityBtns .quality-btn-track[data-track-mode="normal"]').forEach(b => b.classList.add('active'));
  }

  if (streamBestAudioUrl) {
    addPanelBtn('音声のみ', 'audio');
    addOverlayOpt('音声のみ', 'audio');
  }
  addPanelBtn('映像のみ', 'video');
  addOverlayOpt('映像のみ', 'video');

  // Populate audio track quality buttons
  if (audioTrackBtns) {
    audioTrackBtns.innerHTML = '';
    streamAudioFormats.forEach((f, i) => {
      const kbps = f.bitrate ? `${Math.round(parseInt(f.bitrate) / 1000)}kbps` : '?';
      const enc  = (f.encoding || f.container || '').toLowerCase();
      const codec = enc.startsWith('opus') ? 'Opus' : enc.startsWith('mp4a') || enc === 'aac' ? 'AAC' : enc || '?';
      const label = `${kbps} [${codec}]`;
      const btn = document.createElement('button');
      btn.className = 'quality-btn' + (i === 0 ? ' active' : '');
      btn.textContent = label;
      btn.dataset.audioUrl = f.url;
      btn.addEventListener('click', () => switchAudioTrack(f.url, audioTrackBtns));
      audioTrackBtns.appendChild(btn);
    });
  }

  // Populate video track quality buttons (adaptive video-only streams only)
  const videoTrackBtns = document.getElementById('videoTrackBtns');
  if (videoTrackBtns) {
    videoTrackBtns.innerHTML = '';

    // Adaptive video-only streams
    streamVideoFormats.forEach(f => {
      const height = (() => {
        const fromLabel = parseInt(f.qualityLabel);
        if (fromLabel) return fromLabel;
        const m = (f.size || '').match(/x(\d+)/);
        return m ? parseInt(m[1]) : 0;
      })();
      const enc = (f.encoding || '').toLowerCase();
      let codec = enc.startsWith('av01') || enc.startsWith('av1') ? 'AV1'
        : enc === 'vp9' ? 'VP9'
        : enc === 'h264' || enc === 'avc1' ? 'H.264'
        : f.container === 'webm' ? 'VP9'
        : enc || f.container || '?';
      const label = height ? `${height}p [${codec}]` : (f.qualityLabel || codec || '?');
      const btn = document.createElement('button');
      btn.className = 'quality-btn';
      btn.textContent = label;
      btn.dataset.videoUrl = f.url;
      btn.addEventListener('click', () => switchVideoTrack(f.url, videoTrackBtns));
      videoTrackBtns.appendChild(btn);
    });
  }
}

function switchStreamOnlyMode(mode) {
  const player        = document.getElementById('videoPlayer');
  const playerWrap    = document.getElementById('playerWrap');
  const vcQualBtn     = document.getElementById('vcQualBtn');
  const audioTrackBar = document.getElementById('audioTrackBar');
  const videoTrackBar = document.getElementById('videoTrackBar');
  if (!player || !playerWrap) return;

  const ct         = player.currentTime;
  const wasPlaying = !player.paused;
  const prevMode   = streamOnlyMode;
  streamOnlyMode   = mode;

  document.querySelectorAll('#qualityBtns .quality-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('#vcQualOpts .vctrls-dd-opt').forEach(b => b.classList.remove('active'));

  if (mode === 'normal') {
    playerWrap.classList.remove('stream-audio-only');
    if (audioTrackBar) audioTrackBar.setAttribute('hidden', '');
    if (videoTrackBar) videoTrackBar.setAttribute('hidden', '');
    const restoreSrc = lastNormalStreamSrc || player.src;
    if (prevMode === 'audio' || prevMode === 'video') {
      applyVideoSrc(player, restoreSrc);
      player.currentTime = ct;
    }
    player.muted = volState.muted;
    if (wasPlaying) player.play().catch(() => {});
    // Mark the matching quality button active
    const curSrc = getVideoSrc() || player.src;
    document.querySelectorAll('#qualityBtns .quality-btn:not(.quality-btn-track)').forEach(b => {
      b.classList.toggle('active', b.dataset.url === curSrc);
    });
    document.querySelectorAll('#qualityBtns .quality-btn-track[data-track-mode="normal"]').forEach(b => b.classList.add('active'));
    document.querySelectorAll('#vcQualOpts .vctrls-dd-opt-track[data-track-mode="normal"]').forEach(b => b.classList.add('active'));
    const _vcQb = document.getElementById('vcQualBtn');
    if (_vcQb) {
      const activeQBtn = document.querySelector('#qualityBtns .quality-btn:not(.quality-btn-track).active');
      _vcQb.textContent = activeQBtn ? activeQBtn.textContent : '画質';
    }
    if (typeof updateStreamSummary === 'function') updateStreamSummary();
    return;

  } else if (mode === 'audio') {
    if (!streamBestAudioUrl) return;
    if (prevMode !== 'audio') lastNormalStreamSrc = getVideoSrc() || player.src;
    // Set audio poster: try maxresdefault → hqdefault → player poster fallback
    playerWrap.style.setProperty('--audio-poster', `url(${player.poster})`);
    if (currentVideoId) {
      const tryUrls = [
        `https://i.ytimg.com/vi/${currentVideoId}/maxresdefault.jpg`,
        `https://i.ytimg.com/vi/${currentVideoId}/hqdefault.jpg`,
      ];
      (function tryNext(i) {
        if (i >= tryUrls.length) return;
        const img = new Image();
        img.onload = () => playerWrap.style.setProperty('--audio-poster', `url(${tryUrls[i]})`);
        img.onerror = () => tryNext(i + 1);
        img.src = tryUrls[i];
      })(0);
    }
    playerWrap.classList.add('stream-audio-only');
    if (audioTrackBar) audioTrackBar.removeAttribute('hidden');
    if (videoTrackBar) videoTrackBar.setAttribute('hidden', '');
    player.muted = false;
    player.volume = volState.vol;
    player.src = streamBestAudioUrl;
    player.currentTime = ct;
    if (wasPlaying) player.play().catch(() => {});
    document.querySelectorAll('#qualityBtns .quality-btn-track[data-track-mode="audio"]').forEach(b => b.classList.add('active'));
    document.querySelectorAll('#vcQualOpts .vctrls-dd-opt-track[data-track-mode="audio"]').forEach(b => b.classList.add('active'));
    if (vcQualBtn) vcQualBtn.textContent = '音声のみ';
    if (typeof updateStreamSummary === 'function') updateStreamSummary();

  } else if (mode === 'video') {
    playerWrap.classList.remove('stream-audio-only');
    if (audioTrackBar) audioTrackBar.setAttribute('hidden', '');
    if (videoTrackBar) videoTrackBar.removeAttribute('hidden');
    if (prevMode === 'audio' && lastNormalStreamSrc) {
      applyVideoSrc(player, lastNormalStreamSrc);
    }
    player.muted = true;

    // Auto-select the highest quality adaptive video stream
    const vtb = document.getElementById('videoTrackBtns');
    if (streamVideoFormats.length > 0) {
      const best = streamVideoFormats[0];
      player.src = best.url;
      if (vtb) {
        vtb.querySelectorAll('.quality-btn').forEach(b => {
          b.classList.toggle('active', b.dataset.videoUrl === best.url);
        });
      }
    } else {
      if (vtb) vtb.querySelectorAll('.quality-btn').forEach(b => b.classList.remove('active'));
    }

    player.currentTime = ct;
    if (wasPlaying) player.play().catch(() => {});
    document.querySelectorAll('#qualityBtns .quality-btn-track[data-track-mode="video"]').forEach(b => b.classList.add('active'));
    document.querySelectorAll('#vcQualOpts .vctrls-dd-opt-track[data-track-mode="video"]').forEach(b => b.classList.add('active'));
    if (vcQualBtn) vcQualBtn.textContent = '映像のみ';
    if (typeof updateStreamSummary === 'function') updateStreamSummary();
  }
}

function switchAudioTrack(url, container) {
  if (!url || streamOnlyMode !== 'audio') return;
  const player = document.getElementById('videoPlayer');
  if (!player) return;
  streamBestAudioUrl = url;
  const ct = player.currentTime;
  const wasPlaying = !player.paused;
  player.src = url;
  player.currentTime = ct;
  if (wasPlaying) player.play().catch(() => {});
  if (container) {
    container.querySelectorAll('.quality-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.audioUrl === url);
    });
  }
  if (typeof updateStreamSummary === 'function') updateStreamSummary();
}

function switchVideoTrack(url, container) {
  if (streamOnlyMode !== 'video') return;
  const player = document.getElementById('videoPlayer');
  if (!player) return;
  const ct = player.currentTime;
  const wasPlaying = !player.paused;
  if (!url) return;
  player.src = url;
  player.muted = true;
  player.currentTime = ct;
  if (wasPlaying) player.play().catch(() => {});
  if (container) {
    container.querySelectorAll('.quality-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.videoUrl === url);
    });
  }
  if (typeof updateStreamSummary === 'function') updateStreamSummary();
}
