let _hlsInstance = null;
let _currentVideoSrc = '';

function _isHlsUrl(url) {
  return typeof url === 'string' && url.includes('.m3u8');
}

function applyVideoSrc(player, url) {
  if (_hlsInstance) {
    _hlsInstance.destroy();
    _hlsInstance = null;
  }
  _currentVideoSrc = url || '';
  if (!url) {
    player.src = '';
    return;
  }
  if (_isHlsUrl(url) && typeof Hls !== 'undefined' && Hls.isSupported()) {
    _hlsInstance = new Hls({ enableWorker: true });
    const hls = _hlsInstance;
    // v1.47: HLS の致命的エラー監視。hls.js の内蔵リトライで直らない
    // エラーは video の error イベントに出ないことがあるため、ここで
    // 拾う。まず hls.js 自身の回復手段（startLoad / recoverMediaError）
    // を種別ごとに1回だけ試し、それでも致命的エラーが来たら全体の
    // 自動リカバリ（watch-recovery.js）へ渡す。
    hls._recoverTried = { network: 0, media: 0 };
    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (!data || !data.fatal) return;
      if (_hlsInstance !== hls) return; // 既に別の src へ張り直し済み
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && hls._recoverTried.network < 1) {
        hls._recoverTried.network++;
        try { hls.startLoad(); } catch (_) {}
        return;
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && hls._recoverTried.media < 1) {
        hls._recoverTried.media++;
        try { hls.recoverMediaError(); } catch (_) {}
        return;
      }
      if (typeof handlePlaybackFailure === 'function') {
        handlePlaybackFailure('hls-' + (data.details || 'fatal'));
      }
    });
    hls.loadSource(url);
    hls.attachMedia(player);
  } else {
    player.src = url;
  }
}

function getVideoSrc() {
  return _currentVideoSrc || '';
}

function setupPlayer(streamData, videoId, instanceUrl) {
  currentStreamData = streamData;
  currentVideoId = videoId;
  const player = document.getElementById('videoPlayer');
  const skeleton = document.getElementById('playerSkeleton');
  const errorEl = document.getElementById('playerError');
  const errorMsg = document.getElementById('playerErrorMsg');
  const reloadBtn = document.getElementById('reloadBtn');

  player.poster = getThumbnailUrl(videoId);

  const formats = streamData.formatStreams || [];

  if (formats.length === 0) {
    const adaptive = streamData.adaptiveFormats || [];
    const hasAdaptive = adaptive.some(f => f.url && f.type && f.type.startsWith('video/'))
                     && adaptive.some(f => f.url && f.type && f.type.startsWith('audio/'));
    // v1.48: ストリームが取れなかったときは終端エラーで止めず、
    // 自動リカバリ（別取得元 → 全体リロード）へ進める。次の取得を
    // 試している間は読み込み表示にし、エラー表示はリカバリが上限に
    // 達したときに watch-recovery.js が出す。リカバリが使えない
    // 状況（対象モードでない等）では従来通りエラー表示で止める。
    const _noStreamsFallback = () => {
      const recoveryUsable = typeof handlePlaybackFailure === 'function'
        && (typeof isStreamModeActive !== 'function' || isStreamModeActive()
          || (typeof hqActive !== 'undefined' && hqActive));
      if (recoveryUsable) {
        skeleton.hidden = false;
        errorEl.hidden = true;
        handlePlaybackFailure('no-streams');
      } else {
        skeleton.hidden = true;
        errorEl.hidden = false;
        errorMsg.textContent = 'ストリームURLが取得できませんでした。しばらく経ってから再試行してください。';
      }
    };
    if (hasAdaptive) {
      // v1.49: muxed(統合)ストリームは無いが adaptive(映像/音声分離)が
      // ある場合。以前は HQ モードへ自動で切り替えていたが、「勝手に
      // HQ になる」という不満を受けて廃止した。モード表示は通常
      // モードのまま、adaptive ペアで再生する（開始は initHQMode() の
      // 末尾。setupPlayer の後段で呼ばれる）。
      window._pendingPairPlayback = true;
    } else {
      // ストリームが1本も無い場合は、別取得元での再取得へ進める。
      _noStreamsFallback();
    }
    const qualityLoading = document.getElementById('qualityLoading');
    if (qualityLoading) qualityLoading.hidden = true;
  } else {
    const bestFormat = setupQualities(formats);
    if (!bestFormat) return;

    lastNormalStreamSrc = bestFormat.url;
    applyVideoSrc(player, bestFormat.url);
    skeleton.hidden = true;
    errorEl.hidden = true; // v1.48: 成功したら前の失敗表示を確実に消す

    const vcQualBtn = document.getElementById('vcQualBtn');
    if (vcQualBtn) {
      vcQualBtn.textContent = bestFormat.qualityLabel || bestFormat.quality || '画質';
      // active は setupQualities が実際に選んだ画質に付けている。
      // ここで先頭（最高画質）を上書きしない。
    }
    // Mark "通常" as active (no individual quality buttons in panel anymore)
    document.querySelectorAll('#qualityBtns .quality-btn-track[data-track-mode="normal"]').forEach(b => b.classList.add('active'));

    const setOvMode = document.getElementById('vcQualWrap');
    if (setOvMode) setOvMode.removeAttribute('hidden');

    player.removeAttribute('hidden');
    if (getSettings().autoplay) {
      tryAutoplay(player, null);
    }
  }

  // v1.47: メディアエラーの受け口を自動リカバリ（watch-recovery.js）に
  // 統一する。従来は「error → 即 doStreamAlt → reloadAll」で上限が
  // なかったため、死んだ URL が返り続けると再取得を繰り返しうえた。
  // 登録は形式の有無にかかわらず共通で行う（adaptive のみの初期ロード
  // ＝ HQ 自動切替の経路でも、映像側のエラーを拾えるようにする）。
  if (playerErrorHandler) {
    player.removeEventListener('error', playerErrorHandler);
  }
  playerErrorHandler = () => {
    if (reloadAllInProgress) return;
    if (!getVideoSrc()) return; // src 未設定・クリア直後の error は無視
    if (typeof handlePlaybackFailure === 'function') {
      handlePlaybackFailure('media-error');
    } else {
      // watch-recovery.js が読めていない場合の保険（従来動作）。
      const savedTime = player.currentTime;
      player.setAttribute('hidden', '');
      doStreamAlt(videoId, savedTime).catch(() => reloadAll(videoId));
    }
  };
  player.addEventListener('error', playerErrorHandler);

  if (typeof initPlaybackRecovery === 'function') {
    initPlaybackRecovery(player, videoId);
  }

  if (instanceUrl === 'zernio') {
    // Zernio は adaptiveFormats を持たない。HQ状態は watch-controls.js の
    // setPendingHQMode() + バックグラウンドフェッチ側で管理するため、ここでは触れない。
  } else {
    initHQMode(streamData);
  }
  setupStreamOnlyBtns();
  initBackgroundPlayback(player, streamData);
}

let _bgPlaybackInit = false;
function initBackgroundPlayback(player, streamData) {
  // v1.53: バックグラウンド再生。MediaSession でロック画面・通知領域からの
  // 操作に対応し、タブが隠れても音声を止めない（video と HQ音声の両方）。
  // iOS は画面オフでの音声継続が制限されるため、PiP ボタンが iOS での
  // 継続手段になる（画面オフの完全な継続は iOS の制約で「保留」）。
  if ('mediaSession' in navigator) {
    try {
      const title = (streamData && streamData.title) || document.title || (window.__SITE_NAME__ || 'abehiroshi-cheap');
      navigator.mediaSession.metadata = new MediaMetadata({ title: title, artist: (window.__SITE_NAME__ || 'abehiroshi-cheap'), album: (window.__SITE_NAME__ || 'abehiroshi-cheap') });
      navigator.mediaSession.setActionHandler('play', () => player.play().catch(() => {}));
      navigator.mediaSession.setActionHandler('pause', () => player.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => { player.currentTime = Math.max(0, player.currentTime - 10); });
      navigator.mediaSession.setActionHandler('nexttrack', () => { player.currentTime = Math.min(player.duration || 0, player.currentTime + 10); });
    } catch (e) {}
  }
  if (_bgPlaybackInit) return;
  _bgPlaybackInit = true;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    // タブが隠れたときに再生中なら、そのまま音声を続ける。ブラウザが
    // 勝手に止めた場合は再生し直す（video・HQ音声の両方）。
    const els = [player, document.getElementById('hqAudio')];
    let playing = false;
    for (const el of els) {
      if (el && !el.paused && !el.ended) {
        playing = true;
        el.play().catch(() => {});
      }
    }
    if (playing && typeof _gestureToast === 'function') _gestureToast('バックグラウンド再生中');
  });
}

/* v2.31 説明文の時刻シーク＋YouTubeリンクの開始時刻保持。
   時刻は 1:23 / 1:02:03 形式のみ（分・秒は00-59）。URLや長い数字列の
   中、12:345 のような続きがあるものは対象にしない。判定は純粋関数。 */
function findDescTimestamps(text) {
  const s = String(text || '');
  const out = [];
  const re = /\d{1,3}:[0-5]\d(?::[0-5]\d)?/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const prev = start > 0 ? s[start - 1] : '';
    const next = end < s.length ? s[end] : '';
    // 直前が英数字・_・:・/・. ならURLや長い数字列・時刻の続きの一部
    if (/[\w:\/.]/.test(prev)) continue;
    // 直後が英数字・_・: なら 12:345 / 1:23:45:67 等の続き
    if (/[\w:]/.test(next)) continue;
    // 1:23.5 のような小数の続きも除外
    if (next === '.' && /\d/.test(s[end + 1] || '')) continue;
    const parts = m[0].split(':').map(Number);
    const secs = parts.length === 3
      ? parts[0] * 3600 + parts[1] * 60 + parts[2]
      : parts[0] * 60 + parts[1];
    out.push({ start, end, text: m[0], secs });
  }
  return out;
}

/* t= の値（90 / 90s / 1m30s / 1h2m3s）を秒へ。不正・0以下は null。
   URLの t= 解釈（page-watch.js parseStartTimeParam）と文法を揃える。 */
function parseYtStartSeconds(raw) {
  if (raw === null || raw === undefined) return null;
  let v = String(raw).trim();
  try { v = decodeURIComponent(v); } catch (_e) { return null; }
  let secs = null;
  if (/^\d+$/.test(v)) {
    secs = parseInt(v, 10);
  } else {
    const m = v.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    if (!m || (!m[1] && !m[2] && !m[3])) return null;
    secs = (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  }
  if (!Number.isSafeInteger(secs) || secs <= 0 || secs > 9999999) return null;
  return secs;
}

/* YouTube動画リンクなら自サイトの /watch?v=ID（t= が正しければ &t=秒）。
   動画リンクでなければ null。不正な t= は捨てる。 */
function ytWatchHref(href) {
  const s = String(href || '').replace(/&amp;/g, '&');
  // Invidious由来の相対リンク /watch?v=... も対象にする
  const m = s.match(/(?:youtube\.com\/watch\?[^#\s"']*[?&]v=|youtube\.com\/watch\?v=|youtu\.be\/|^\/watch\?[^#\s"']*[?&]v=|^\/watch\?v=)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/);
  if (!m) return null;
  const tMatch = s.match(/[?&#]t=([^&#\s"']+)/);
  const secs = tMatch ? parseYtStartSeconds(tMatch[1]) : null;
  return `/watch?v=${m[1]}` + (secs ? `&t=${secs}` : '');
}

/* プレーンテキスト説明文: escape済み文字列に対して、URL・ハッシュタグ・
   時刻を1パスで置換する。URLを先に消費するのでURL内の時刻は触らない。
   時刻ボタンの中身は数字とコロンだけなのでHTML注入にならない。 */
function linkifyDescriptionText(rawText) {
  const escaped = escapeHtml(String(rawText || ''));
  const re = /(https?:\/\/[^\s<>"]+)|((?:www\.|m\.)?youtube\.com\/watch\?[^\s<>"]+|youtu\.be\/[^\s<>"]+)|#(\w+)/g;
  let out = '';
  let last = 0;
  const pushPlain = (chunk) => {
    // chunk は escape 済み。時刻ボタン化だけを行う（改行は後で一括）
    let pos = 0;
    for (const ts of findDescTimestamps(chunk)) {
      out += chunk.slice(pos, ts.start);
      out += `<button type="button" class="desc-ts-link" data-secs="${ts.secs}">${ts.text}</button>`;
      pos = ts.end;
    }
    out += chunk.slice(pos);
  };
  let m;
  while ((m = re.exec(escaped)) !== null) {
    pushPlain(escaped.slice(last, m.index));
    if (m[3] !== undefined) {
      out += `<a href="/hashtag?tag=${m[3]}">#${m[3]}</a>`;
    } else {
      const url = m[1] || m[2];
      const internal = ytWatchHref(url);
      if (internal) {
        out += `<a href="${internal}">${url}</a>`;
      } else if (m[1]) {
        out += `<a href="${url}">${url}</a>`;
      } else {
        pushPlain(url); // 動画リンクでない裸ドメインは素のテキストのまま
      }
    }
    last = m.index + m[0].length;
  }
  pushPlain(escaped.slice(last));
  return out.replace(/\n/g, '<br>');
}

function formatDescription(rawHtml, rawText) {
  let html = rawHtml.trim();

  if (!html) {
    if (!rawText.trim()) return '';
    return linkifyDescriptionText(rawText);
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString('<div>' + html + '</div>', 'text/html');

  doc.querySelectorAll('a').forEach(a => {
    const href = a.getAttribute('href') || '';
    const text = a.textContent.trim();

    const isHashtag = text.startsWith('#') ||
      /youtube\.com\/hashtag\//i.test(href) ||
      /\/hashtag\//i.test(href);

    if (isHashtag) {
      const tag = text.startsWith('#')
        ? text.slice(1)
        : (href.match(/\/hashtag\/([^/?&]+)/) || [])[1] || text.replace(/^#/, '');
      a.href = `/hashtag?tag=${encodeURIComponent(tag)}`;
      a.removeAttribute('target');
      a.removeAttribute('rel');
      return;
    }

    // v2.31: t=（開始時刻）も保持して変換する
    const ytHref = ytWatchHref(href);
    if (ytHref) {
      a.href = ytHref;
      a.removeAttribute('target');
      a.removeAttribute('rel');
      return;
    }

    // Channel ID: /channel/UCxxxx or youtube.com/channel/UCxxxx
    const channelIdMatch = href.match(/(?:youtube\.com)?\/channel\/([A-Za-z0-9_-]+)/);
    if (channelIdMatch) {
      a.href = `/channel?id=${channelIdMatch[1]}`;
      a.removeAttribute('target');
      a.removeAttribute('rel');
      return;
    }

    // Handle: /@handle or youtube.com/@handle[?...]
    const handleMatch = href.match(/(?:youtube\.com)?\/(@[^/?&\s]+)/);
    if (handleMatch) {
      a.href = `/channel?id=${encodeURIComponent(handleMatch[1])}`;
      a.removeAttribute('target');
      a.removeAttribute('rel');
      return;
    }

    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });

  // v2.31: リンクの中ではないテキスト中の時刻をシークボタンにする。
  // 文字列置換ではなくDOM生成のみ（XSSを入れない）。
  const root = doc.querySelector('div');
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  for (const node of textNodes) {
    const parent = node.parentElement;
    if (!parent || parent.closest('a, button, script, style')) continue;
    const stamps = findDescTimestamps(node.nodeValue || '');
    if (!stamps.length) continue;
    const frag = doc.createDocumentFragment();
    let pos = 0;
    for (const ts of stamps) {
      if (ts.start > pos) frag.appendChild(doc.createTextNode(node.nodeValue.slice(pos, ts.start)));
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'desc-ts-link';
      btn.dataset.secs = String(ts.secs);
      btn.textContent = ts.text;
      frag.appendChild(btn);
      pos = ts.end;
    }
    if (pos < node.nodeValue.length) {
      frag.appendChild(doc.createTextNode(node.nodeValue.slice(pos)));
    }
    parent.replaceChild(frag, node);
  }

  return root.innerHTML;
}

function updateWatchSubBtn(btn, authorId, subscribedOverride) {
  const subscribed = subscribedOverride !== undefined ? subscribedOverride : isSubscribed(authorId);
  btn.className = subscribed ? 'sub-btn subscribed' : 'sub-btn';
  btn.innerHTML = subscribed
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><polyline points="20 6 9 17 4 12"/></svg> 登録済み`
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg> 登録`;
}

function initWatchPlaylistBtn(videoId, meta) {
  const wrap = document.getElementById('watchPlWrap');
  const btn = document.getElementById('watchPlBtn');
  const popup = document.getElementById('watchPlPopup');
  if (!wrap || !btn || !popup) return;

  wrap.hidden = false;

  const videoData = {
    videoId,
    title: meta.title || '',
    author: meta.author || '',
    authorId: meta.authorId || '',
    lengthSeconds: meta.lengthSeconds || 0
  };

  const ICON_ADD = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="19" height="19">
    <line x1="3" y1="5" x2="15" y2="5"/><line x1="3" y1="10" x2="15" y2="10"/><line x1="3" y1="15" x2="11" y2="15"/>
    <line x1="18" y1="12" x2="18" y2="20"/><line x1="14" y1="16" x2="22" y2="16"/>
  </svg>`;
  const ICON_ADDED = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="19" height="19">
    <line x1="3" y1="5" x2="15" y2="5"/><line x1="3" y1="10" x2="15" y2="10"/><line x1="3" y1="15" x2="11" y2="15"/>
    <polyline points="14 18 17 21 22 14" stroke-width="2.3"/>
  </svg>`;

  function updateBtn() {
    const inAny = getPlaylistsContaining(videoId).length > 0;
    btn.innerHTML = inAny ? ICON_ADDED : ICON_ADD;
    btn.title = inAny ? '追加済み（クリックで変更）' : 'プレイリストに追加';
    btn.classList.toggle('watch-pl-btn--saved', inAny);
  }

  updateBtn();

  function renderPopup() {
    const pls = getPlaylists();
    const inPls = getPlaylistsContaining(videoId);
    popup.innerHTML = '';

    if (!pls.length) {
      const hint = document.createElement('div');
      hint.className = 'watch-pl-hint';
      hint.textContent = 'プレイリストがありません';
      popup.appendChild(hint);
    } else {
      pls.forEach(pl => {
        const row = document.createElement('label');
        row.className = 'watch-pl-row';
        const checked = inPls.includes(pl.id);
        row.innerHTML = `
          <input type="checkbox" class="watch-pl-check" data-id="${escapeHtml(pl.id)}" ${checked ? 'checked' : ''} />
          <span class="watch-pl-name">${escapeHtml(pl.name)}</span>
          <span class="watch-pl-cnt">${pl.videos.length}本</span>
        `;
        row.querySelector('input').addEventListener('change', (e) => {
          if (e.target.checked) {
            addVideoToPlaylist(pl.id, videoData);
          } else {
            removeVideoFromPlaylist(pl.id, videoId);
          }
          updateBtn();
        });
        popup.appendChild(row);
      });
    }

    const divider = document.createElement('div');
    divider.className = 'watch-pl-divider';
    popup.appendChild(divider);

    const newRow = document.createElement('button');
    newRow.className = 'watch-pl-new-btn';
    newRow.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> 新しいプレイリストを作成`;
    newRow.addEventListener('click', () => {
      const name = prompt('プレイリスト名を入力してください');
      if (name && name.trim()) {
        const pl = createPlaylist(name.trim());
        addVideoToPlaylist(pl.id, videoData);
        updateBtn();
        renderPopup();
      }
    });
    popup.appendChild(newRow);
  }

  let popupOpen = false;

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    popupOpen = !popupOpen;
    popup.hidden = !popupOpen;
    if (popupOpen) renderPopup();
  });

  document.addEventListener('click', (e) => {
    if (popupOpen && !wrap.contains(e.target)) {
      popupOpen = false;
      popup.hidden = true;
    }
  }, true);
}

function getStreamExt(fmt) {
  if (fmt.container) return fmt.container.replace(/^m4a$/, 'mp4');
  if (fmt.type) {
    const m = fmt.type.match(/^(video|audio)\/(\w+)/);
    if (m) return m[2] === 'webm' ? 'webm' : 'mp4';
  }
  return 'mp4';
}

function getStreamCodecLabel(fmt) {
  const enc = (fmt.encoding || '').toLowerCase();
  if (enc.startsWith('av01') || enc.startsWith('av1')) return 'AV1';
  if (enc === 'vp9') return 'VP9';
  if (enc === 'h264' || enc === 'avc1') return 'H.264';
  if (enc === 'aac' || enc === 'mp4a') return 'AAC';
  if (enc === 'mp3') return 'MP3';
  if (enc === 'opus') return 'Opus';
  if (fmt.type) {
    const t = fmt.type.toLowerCase();
    if (t.includes('vp9')) return 'VP9';
    if (t.includes('av01') || t.includes('av1')) return 'AV1';
    if (t.includes('avc') || t.includes('h264')) return 'H.264';
    if (t.includes('opus')) return 'Opus';
    if (t.includes('aac') || t.includes('mp4a')) return 'AAC';
  }
  if (fmt.container === 'webm') return 'VP9';
  if (fmt.container === 'm4a' || fmt.container === 'mp4') return 'AAC';
  return enc || fmt.container || '';
}

function buildDownloadUrl(streamUrl, filename) {
  const vid = (typeof currentVideoId !== 'undefined' && currentVideoId)
    ? `&vid=${encodeURIComponent(currentVideoId)}` : '';
  return `/download?url=${encodeURIComponent(streamUrl)}&filename=${encodeURIComponent(filename)}${vid}`;
}

function makeDlRow(label, sublabel, href) {
  const row = document.createElement('div');
  row.className = 'dl-item';
  row.innerHTML = `
    <div class="dl-item-info">
      <span class="dl-item-label">${escapeHtml(label)}</span>
      ${sublabel ? `<span class="dl-item-sub">${escapeHtml(sublabel)}</span>` : ''}
    </div>
    <a class="dl-btn" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="ダウンロード">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="14" height="14"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
      リンクを開く
    </a>
  `;
  return row;
}

function initFavBtn(videoId, meta) {
  const btn = document.getElementById('watchFavBtn');
  if (!btn) return;

  const iconOutline = btn.querySelector('.fav-icon-outline');
  const iconFilled  = btn.querySelector('.fav-icon-filled');

  function updateFavBtn(faved) {
    if (faved) {
      btn.title = 'お気に入りから削除';
      btn.classList.add('faved');
      if (iconOutline) iconOutline.hidden = true;
      if (iconFilled)  iconFilled.hidden  = false;
    } else {
      btn.title = 'お気に入りに追加';
      btn.classList.remove('faved');
      if (iconOutline) iconOutline.hidden = false;
      if (iconFilled)  iconFilled.hidden  = true;
    }
  }

  updateFavBtn(isFavorite(videoId));
  btn.hidden = false;

  btn.onclick = () => {
    const faved = toggleFavorite({
      videoId,
      title: meta.title || '',
      author: meta.author || '',
      authorId: meta.authorId || '',
      authorThumbnails: meta.authorThumbnails || null,
      lengthSeconds: meta.lengthSeconds || 0,
      videoThumbnails: meta.videoThumbnails || null,
      viewCount: meta.viewCount || 0,
      publishedText: meta.publishedText || ''
    });
    updateFavBtn(faved);
  };
}

function initWlBtn(videoId, meta) {
  const btn = document.getElementById('watchWlBtn');
  if (!btn || typeof toggleWatchLater !== 'function') return;
  const paint = () => {
    const on = isWatchLater(videoId);
    btn.classList.toggle('active', on);
    btn.title = on ? 'あとで見るから削除' : 'あとで見る';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  paint();
  btn.hidden = false;
  btn.onclick = () => {
    toggleWatchLater({
      videoId, title: meta.title || '', author: meta.author || '',
      authorId: meta.authorId || '',
      authorThumbnails: meta.authorThumbnails || null,
      lengthSeconds: meta.lengthSeconds || 0,
      videoThumbnails: meta.videoThumbnails || null,
      viewCount: meta.viewCount || 0,
      publishedText: meta.publishedText || '',
    });
    paint();
  };
}

function initShareBtn(videoId) {
  const btn = document.getElementById('watchShareBtn');
  const panel = document.getElementById('watchSharePanel');
  if (!btn || !panel) return;
  btn.removeAttribute('hidden');
  if (btn.dataset.shareInit) return;
  btn.dataset.shareInit = '1';
  setupSharePanel(btn, panel, () => {
    const vid = (new URLSearchParams(location.search)).get('v') || videoId;
    const _p = document.getElementById('videoPlayer');
    const _t = _p && isFinite(_p.currentTime) ? Math.floor(_p.currentTime) : 0;
    const _u = new URL(location.href);
    if (_t > 0) _u.searchParams.set('t', String(_t)); else _u.searchParams.delete('t');
    return {
      videoId: vid,
      ytUrl: `https://www.youtube.com/watch?v=${vid}`,
      appUrl: location.href,
      appUrlT: _u.toString(),
      title: document.title,
    };
  });

  // v1.33: QRコード表示（共有パネルの「QRコードを表示」からモーダルを開く）
  const qrItem = panel.querySelector('[data-action="qr"]');
  if (qrItem && !qrItem.dataset.qrInit) {
    qrItem.dataset.qrInit = '1';
    qrItem.addEventListener('click', () => {
      const vid = (new URLSearchParams(location.search)).get('v') || videoId;
      const ytUrl = `https://www.youtube.com/watch?v=${vid}`;
      const backdrop = document.getElementById('qrModalBackdrop');
      const img = document.getElementById('qrModalImg');
      const urlEl = document.getElementById('qrModalUrl');
      const copyBtn = document.getElementById('qrModalCopyBtn');
      const closeBtn = document.getElementById('qrModalClose');
      if (!backdrop || !img) return;
      img.src = `/api/qr?v=${encodeURIComponent(vid)}`;
      img.alt = '動画URLのQRコード';
      if (urlEl) urlEl.textContent = ytUrl;
      if (copyBtn && !copyBtn.dataset.qrCopyInit) {
        copyBtn.dataset.qrCopyInit = '1';
        copyBtn.addEventListener('click', () => {
          copyText(ytUrl);
          showCopyToast('YouTube URLをコピーしました');
        });
      }
      const closeQr = () => {
        if (typeof window.abeCloseDialog === 'function') window.abeCloseDialog(backdrop);
        else backdrop.setAttribute('hidden', '');
      };
      if (closeBtn && !closeBtn.dataset.qrCloseInit) {
        closeBtn.dataset.qrCloseInit = '1';
        closeBtn.addEventListener('click', closeQr);
      }
      if (!backdrop.dataset.qrBackdropInit) {
        backdrop.dataset.qrBackdropInit = '1';
        backdrop.addEventListener('click', (e) => {
          if (e.target === backdrop) closeQr();
        });
      }
      panel.hidden = true;
      if (typeof window.abeOpenDialog === 'function') window.abeOpenDialog(backdrop);
      else backdrop.removeAttribute('hidden');
    });
  }
}

function initDownloadBtn(videoId, meta) {
  const btn = document.getElementById('watchDlBtn');
  const backdrop = document.getElementById('dlModalBackdrop');
  const closeBtn = document.getElementById('dlModalClose');
  const body = document.getElementById('dlModalBody');
  if (!btn || !backdrop || !body) return;

  btn.removeAttribute('hidden');
  if (btn.dataset.dlInit) return;
  btn.dataset.dlInit = '1';

  function buildModalContent(dlStatus, variations, dlSource) {
    body.innerHTML = '';
    const latestMeta = currentVideoMeta || meta;
    const latestVideoId = (new URLSearchParams(location.search)).get('v') || videoId;
    const safeTitle = (latestMeta.title || latestVideoId).replace(/[/\\?%*:|"<>]/g, '_').substring(0, 80);
    // v2.70: 取得元を個別指定したときはその取得元の形式だけを出す。
    const sd = (dlSource && dlSource !== 'auto')
      ? { formatStreams: [], adaptiveFormats: [] }
      : { ...(currentStreamData || {}) };
    // v2.69: 再生データが映像のみ／360pのみでも、音声+動画セットの
    // 画質バリエーション（144p〜1080p）とMP3をマージして出す。
    if (variations && dlSource && dlSource !== 'auto') {
      sd.formatStreams = (variations.formatStreams || []).filter(f => f && f.url);
      sd.adaptiveFormats = (variations.adaptiveFormats || []).filter(f => f && f.url);
    } else if (variations) {
      const varFs = (variations.formatStreams || []).filter(f => f && f.url);
      if (varFs.length > 0) {
        const heights = new Set(varFs.map(f => parseInt(f.qualityLabel) || 0));
        const kept = (sd.formatStreams || []).filter(f => f && f.url && !heights.has(parseInt(f.qualityLabel) || 0));
        sd.formatStreams = [...varFs, ...kept]
          .sort((a, b) => (parseInt(b.qualityLabel) || 0) - (parseInt(a.qualityLabel) || 0));
      }
      const varMp3 = (variations.adaptiveFormats || []).filter(f => f && f.url && f.container === 'mp3');
      if (varMp3.length > 0) {
        const have = new Set((sd.adaptiveFormats || []).filter(f => f.container === 'mp3').map(f => String(f.bitrate)));
        sd.adaptiveFormats = [...varMp3.filter(f => !have.has(String(f.bitrate))), ...(sd.adaptiveFormats || [])];
      }
    }

    // v1.18 VIP 区別化：Free はダウンロード禁止。ボタンは表示するが、
    // 押したときはアップグレード案内を出す（形式一覧は出さない）。
    // v1.29: 緊急帯域保護モードのときは free のダウンロードは止まる旨を伝える。
    if (dlStatus && dlStatus.role === 'free') {
      const box = document.createElement('div');
      box.className = 'dl-upgrade-box';
      if (dlStatus.emergency === true) {
        box.innerHTML = `
          <div class="dl-upgrade-title">今はダウンロードできません</div>
          <div class="dl-upgrade-text">緊急帯域保護モード中のため、今はダウンロードできません。しばらく経ってからもう一度お試しください。</div>`;
      } else {
        box.innerHTML = `
          <div class="dl-upgrade-title">ダウンロードはVIP専用です</div>
          <div class="dl-upgrade-text">一般プランではダウンロードできません。画質は144pまでで、視聴は1日5回までです。VIPになると1日10回まで、SVIPなら1日30回までダウンロードできます。</div>
          <a class="dl-upgrade-link" href="/settings">設定のVIPタブからアップグレードする</a>`;
      }
      body.appendChild(box);
      return;
    }
    if (dlStatus && dlStatus.role === 'vip') {
      const banner = document.createElement('div');
      banner.className = 'dl-limit-banner';
      banner.textContent = `今日のダウンロード：あと${dlStatus.remaining ?? '?'}回（1日${dlStatus.limit ?? 10}回まで）`;
      body.appendChild(banner);
    } else if (dlStatus && dlStatus.role === 'owner') {
      const banner = document.createElement('div');
      banner.className = 'dl-limit-banner';
      banner.textContent = 'ダウンロード無制限（owner）';
      body.appendChild(banner);
    }

    // v2.70: 取得元選択。選び直すとその取得元で取り直して描き直す。
    {
      const row = document.createElement('div');
      row.className = 'dl-source-row';
      const label = document.createElement('label');
      label.textContent = '取得元';
      const sel = document.createElement('select');
      sel.className = 'dl-tool-select';
      sel.setAttribute('aria-label', 'ダウンロードの取得元');
      [['auto', '自動（おすすめ）'], ['cobalt', 'Cobalt'],
       ['instance', 'インスタンス'], ['freemake', 'Freemake'],
       ['prince', 'Prince'], ['acethinker', 'Acethinker'],
       ['davidcyril', 'DavidCyril'], ['prexzy', 'Prexzy'],
       ['typetype', 'TypeType'],
       ['piped', 'Piped']].forEach(([value, text]) => {
        const opt = document.createElement('option');
        opt.value = value; opt.textContent = text;
        sel.appendChild(opt);
      });
      sel.value = dlSource || 'auto';
      sel.addEventListener('change', async () => {
        try { localStorage.setItem('abe_dl_source', sel.value); } catch (_e) {}
        sel.disabled = true;
        const vid = (new URLSearchParams(location.search)).get('v') || videoId;
        let vars = null;
        try {
          const res = await fetch(`/api/dl-variations/${encodeURIComponent(vid)}?source=${encodeURIComponent(sel.value)}`, { signal: AbortSignal.timeout(20000) });
          vars = res.ok ? await res.json() : null;
          if (!res.ok && vars && vars.error) {
            body.innerHTML = '';
            const box = document.createElement('div');
            box.className = 'dl-upgrade-box';
            box.textContent = vars.error + ' 別の取得元か自動をお試しください。';
            body.appendChild(box);
            row.querySelector('select').disabled = false;
            body.prepend(row);
            return;
          }
        } catch (_e) { vars = null; }
        buildModalContent(dlStatus, vars, sel.value);
      });
      label.appendChild(sel);
      row.appendChild(label);
      body.appendChild(row);
    }

    const formatStreams = sd.formatStreams || [];
    const adaptiveFormats = sd.adaptiveFormats || [];
    const videoFormats = adaptiveFormats.filter(f => f.type && f.type.startsWith('video/'));
    const audioFormats = adaptiveFormats.filter(f => f.type && f.type.startsWith('audio/'));

    // v1.39 VIP特典：ダイレクト抽出（ワンクリック）。一番いい映像のみ・
    // 音声のみを先頭に1行ずつ出す（VIP/owner だけ。Free は上で案内を出して return 済み）。
    if ((dlStatus && dlStatus.role !== 'free') || !dlStatus) {
      function videoHeightOf(f) {
        const n = parseInt(f.qualityLabel); if (n) return n;
        const m = (f.size || '').match(/x(\d+)/); return m ? parseInt(m[1]) : 0;
      }
      const bestVideo = [...videoFormats].sort((a, b) => {
        const hd = videoHeightOf(b) - videoHeightOf(a); if (hd !== 0) return hd;
        const pref = { 'H.264': 0, 'VP9': 1, 'AV1': 2 };
        return (pref[getStreamCodecLabel(a)] ?? 9) - (pref[getStreamCodecLabel(b)] ?? 9);
      })[0];
      const bestAudio = [...audioFormats].sort((a, b) => (parseInt(b.bitrate) || 0) - (parseInt(a.bitrate) || 0))[0];
      if (bestVideo || bestAudio) {
        const DIRECT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><rect x="2" y="4" width="15" height="16" rx="2"/><path d="M17 8l5 4-5 4V8z"/></svg>`;
        const sec = makeSection('ダイレクト抽出（ワンクリック）', DIRECT_ICON);
        if (bestVideo) {
          const ext = getStreamExt(bestVideo);
          sec.appendChild(makeDlRow(
            `映像のみ・最高画質 ${bestVideo.qualityLabel || ''}`.trim(),
            `${getStreamCodecLabel(bestVideo)} · ${ext.toUpperCase()}（音声なし）`,
            buildDownloadUrl(bestVideo.url, `${safeTitle}_video_${bestVideo.qualityLabel || 'best'}.${ext}`)
          ));
        }
        if (bestAudio) {
          const kbps = bestAudio.bitrate ? `${Math.round(parseInt(bestAudio.bitrate) / 1000)}kbps` : '';
          const ext = getStreamExt(bestAudio);
          sec.appendChild(makeDlRow(
            `音声のみ・最高音質 ${kbps}`.trim(),
            `${getStreamCodecLabel(bestAudio)} · ${ext.toUpperCase()}`,
            buildDownloadUrl(bestAudio.url, `${safeTitle}_audio.${ext}`)
          ));
        }
        body.appendChild(sec);
      }
    }

    function makeSection(title, svgIcon) {
      const sec = document.createElement('div');
      sec.className = 'dl-section';
      sec.innerHTML = `<div class="dl-section-title">${svgIcon}${escapeHtml(title)}</div>`;
      return sec;
    }

    const COMBINED_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><rect x="2" y="3" width="20" height="14" rx="2"/><polygon points="10 8 16 11 10 14 10 8" fill="currentColor" stroke="none"/><path d="M8 21h8M12 17v4"/></svg>`;
    const VIDEO_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><rect x="2" y="4" width="15" height="16" rx="2"/><path d="M17 8l5 4-5 4V8z"/></svg>`;
    const AUDIO_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
    const THUMB_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;

    {
      // v2.69: 統合欄は常に出す（無いときは理由を書く）。
      const sec = makeSection('音声+動画セット（そのまま再生できる）', COMBINED_ICON);
      const sorted = [...formatStreams].filter(f => f && f.url)
        .sort((a, b) => (parseInt(b.qualityLabel) || 0) - (parseInt(a.qualityLabel) || 0));
      if (sorted.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'dl-item';
        empty.innerHTML = '<div class="dl-item-info"><span class="dl-item-sub">音声+動画セットは取得できませんでした。下の映像のみ・音声のみをご利用ください。</span></div>';
        sec.appendChild(empty);
      }
      sorted.forEach(fmt => {
        const quality = fmt.qualityLabel || fmt.quality || '?';
        const codec = getStreamCodecLabel(fmt);
        const ext = getStreamExt(fmt);
        const src = fmt.dlSource ? ` · ${fmt.dlSource}` : '';
        const sub = (codec ? `${codec} · ${ext.toUpperCase()}` : ext.toUpperCase()) + src;
        sec.appendChild(makeDlRow(quality, sub, buildDownloadUrl(fmt.url, `${safeTitle}_${quality}.${ext}`)));
      });
      body.appendChild(sec);
    }

    if (videoFormats.length > 0) {
      function videoHeight(f) {
        const n = parseInt(f.qualityLabel); if (n) return n;
        const m = (f.size || '').match(/x(\d+)/); return m ? parseInt(m[1]) : 0;
      }
      const CODEC_PREF = { 'H.264': 0, 'VP9': 1, 'AV1': 2 };
      const sortedV = [...videoFormats].sort((a, b) => {
        const hd = videoHeight(b) - videoHeight(a); if (hd !== 0) return hd;
        return (CODEC_PREF[getStreamCodecLabel(a)] ?? 9) - (CODEC_PREF[getStreamCodecLabel(b)] ?? 9);
      });
      const sec = makeSection('映像のみ（音声なし）', VIDEO_ICON);
      sortedV.forEach(fmt => {
        const fps = fmt.fps ? ` ${fmt.fps}fps` : '';
        const quality = `${fmt.qualityLabel || '?'}${fps}`;
        const codec = getStreamCodecLabel(fmt);
        const ext = getStreamExt(fmt);
        const sub = codec ? `${codec} · ${ext.toUpperCase()}` : ext.toUpperCase();
        sec.appendChild(makeDlRow(quality, sub, buildDownloadUrl(fmt.url, `${safeTitle}_${fmt.qualityLabel || 'video'}.${ext}`)));
      });
      body.appendChild(sec);
    }

    if (audioFormats.length > 0) {
      const sortedA = [...audioFormats].sort((a, b) => (parseInt(b.bitrate) || 0) - (parseInt(a.bitrate) || 0));
      const sec = makeSection('音声のみ', AUDIO_ICON);
      sortedA.forEach(fmt => {
        const kbps = fmt.bitrate ? `${Math.round(parseInt(fmt.bitrate) / 1000)}kbps` : '?';
        const codec = getStreamCodecLabel(fmt);
        const ext = getStreamExt(fmt);
        const src = fmt.dlSource ? ` · ${fmt.dlSource}` : '';
        const sub = (codec ? `${codec} · ${ext.toUpperCase()}` : ext.toUpperCase()) + src;
        sec.appendChild(makeDlRow(kbps, sub, buildDownloadUrl(fmt.url, `${safeTitle}_${kbps}.${ext}`)));
      });
      body.appendChild(sec);
    }

    // v2.69: サムネイルのダウンロード欄は廃止（owner要望）。

    if (body.children.length === 0) {
      body.innerHTML = '<div class="dl-empty">ダウンロード可能なストリームがありません。</div>';
    }
  }

  btn.addEventListener('click', async () => {
    const latestVid0 = (new URLSearchParams(location.search)).get('v') || videoId;
    const [dlStatus, variations] = await Promise.all([
      (async () => {
        try {
          const res = await fetch('/api/dl/status', { signal: AbortSignal.timeout(5000) });
          return res.ok ? await res.json() : null;
        } catch (_e) {
          return null; // 取れなければ従来どおり形式一覧を出す
        }
      })(),
      (async () => {
        try {
          let src = 'auto';
          try { src = localStorage.getItem('abe_dl_source') || 'auto'; } catch (_e) {}
          const res = await fetch(`/api/dl-variations/${encodeURIComponent(latestVid0)}?source=${encodeURIComponent(src)}`, { signal: AbortSignal.timeout(20000) });
          const data = res.ok ? await res.json() : null;
          return { data, src: res.ok ? src : 'auto' };
        } catch (_e) {
          return { data: null, src: 'auto' }; // バリエーションが無くても再生データ分は出す
        }
      })(),
    ]);
    buildModalContent(dlStatus, variations ? variations.data : null, variations ? variations.src : 'auto');
    const latestVid = (new URLSearchParams(location.search)).get('v') || videoId;
    const existingPageLink = document.getElementById('dlModalPageLink');
    if (existingPageLink) existingPageLink.href = `/dl?v=${latestVid}`;
    document.body.style.overflow = 'hidden';
    if (typeof window.abeOpenDialog === 'function') {
      window.abeOpenDialog(backdrop, {
        onClose: () => { document.body.style.overflow = ''; }
      });
    } else backdrop.removeAttribute('hidden');
  });

  const closeDlModal = () => {
    if (typeof window.abeCloseDialog === 'function') window.abeCloseDialog(backdrop);
    else backdrop.setAttribute('hidden', '');
    document.body.style.overflow = '';
  };
  closeBtn.addEventListener('click', closeDlModal);

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeDlModal();
  });
}

