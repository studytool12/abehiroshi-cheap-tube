;(() => {
  if (!document.body.classList.contains('page-dl')) return;

/* ===== URL parsing ===== */
function parseVideoId(raw) {
  raw = String(raw || '').trim();
  // 11文字の直後にID文字が続く場合は別物なので切り取らない
  // （長い文字列の先頭11文字を動画IDと誤認しない）。
  const patterns = [
    /[?&]v=([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/,
    /youtu\.be\/([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/,
    /shorts\/([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/,
    /live\/([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/,
    /embed\/([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/,
    /\/watch\/([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m) return m[1];
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  return null;
}

/* ===== Stream format helpers ===== */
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
  if (enc === 'opus') return 'Opus';
  if (fmt.type) {
    const t = fmt.type.toLowerCase();
    if (t.includes('vp9')) return 'VP9';
    if (t.includes('av01') || t.includes('av1')) return 'AV1';
    if (t.includes('avc') || t.includes('h264')) return 'H.264';
    if (t.includes('opus')) return 'Opus';
    if (t.includes('aac') || t.includes('mp4a')) return 'AAC';
  }
  if (fmt.container === 'webm') return (fmt.type || '').startsWith('audio/') ? 'Opus' : 'VP9';
  if (fmt.container === 'm4a') return 'AAC';
  // mp4 は映像なら H.264、音声なら AAC（以前は映像も AAC と誤表示）
  if (fmt.container === 'mp4') return (fmt.type || '').startsWith('audio/') ? 'AAC' : 'H.264';
  return enc || fmt.container || '';
}

/* ===== Thumbnail quality → ytimg key ===== */
const QUALITY_TO_YTIMG = {
  maxres: 'maxresdefault', maxresdefault: 'maxresdefault',
  sddefault: 'sddefault', sd: 'sddefault',
  high: 'hqdefault', hqdefault: 'hqdefault', hq: 'hqdefault',
  medium: 'mqdefault', mqdefault: 'mqdefault', mq: 'mqdefault',
  default: 'default',
  start: '1', middle: '2', end: '3',
};
function thumbDisplayUrl(videoId, qualityLabel) {
  const key = QUALITY_TO_YTIMG[qualityLabel] || qualityLabel || 'mqdefault';
  const ytUrl = `https://i.ytimg.com/vi/${videoId}/${key}.jpg`;
  return wsrv(ytUrl, 480);
}

/* ===== SVG icons ===== */
const COMBINED_ICON   = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><rect x="2" y="3" width="20" height="14" rx="2"/><polygon points="10 8 16 11 10 14 10 8" fill="currentColor" stroke="none"/><path d="M8 21h8M12 17v4"/></svg>`;
const VIDEO_ICON      = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><rect x="2" y="4" width="15" height="16" rx="2"/><path d="M17 8l5 4-5 4V8z"/></svg>`;
const AUDIO_ICON      = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
const THUMB_ICON      = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;
const STORYBOARD_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><rect x="2" y="2" width="9" height="9" rx="1"/><rect x="13" y="2" width="9" height="9" rx="1"/><rect x="2" y="13" width="9" height="9" rx="1"/><rect x="13" y="13" width="9" height="9" rx="1"/></svg>`;
const DL_SVG          = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="14" height="14"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
const EXT_SVG         = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;

/* ===== Section builder ===== */
function makeSection(iconSvg, title, count) {
  const sec = document.createElement('div');
  sec.className = 'dls-section';
  const hdr = document.createElement('div');
  hdr.className = 'dls-section-header';
  hdr.innerHTML = `${iconSvg}<span class="dls-section-title">${escapeHtml(title)}</span><span class="dls-section-count">${count}件</span>`;
  const list = document.createElement('div');
  list.className = 'dls-list';
  sec.appendChild(hdr);
  sec.appendChild(list);
  return { sec, list };
}

function makeStreamRow(label, sublabel, url, meta) {
  const row = document.createElement('div');
  row.className = 'dls-item';
  // v2.51: プリセット適用・履歴の形式/画質記録のため行に種類を持たせる
  if (meta && meta.kind) row.dataset.dlKind = meta.kind;
  if (meta && meta.quality) row.dataset.dlQuality = meta.quality;
  row.innerHTML = `
    <div class="dls-item-info">
      <span class="dls-item-label">${escapeHtml(label)}</span>
      ${sublabel ? `<span class="dls-item-sub">${escapeHtml(sublabel)}</span>` : ''}
    </div>
    <a class="dls-btn" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
      ${DL_SVG} ダウンロード
    </a>
  `;
  return row;
}

/* ===== Main renderer ===== */
function renderSections(videoId, streamData, meta, dlStatus) {
  const container = document.getElementById('dlSections');
  container.innerHTML = '';
  const safeTitle = (meta.title || videoId).replace(/[/\\?%*:|"<>]/g, '_').substring(0, 80);

  // v1.18 VIP 区別化：一般プランはダウンロード不可。形式一覧は出さずに
  // アップグレード案内を出す（サムネイルは画像のため対象外で残す）。
  // プラン体系は 一般（DL不可）／VIP（1日10回）／SVIP（1日30回）。
  const canDownload = !dlStatus || dlStatus.role !== 'free';
  // role は互換のためSVIPでも "vip"。区別は tier で見る。
  const dlTier = dlStatus ? (dlStatus.tier || dlStatus.role) : null;
  const dlExhausted = !!(dlStatus && dlTier !== 'owner' && dlStatus.remaining === 0);
  if (dlStatus && dlStatus.role === 'free') {
    const box = document.createElement('div');
    box.className = 'dl-upgrade-box';
    if (dlStatus.emergency === true) {
      box.innerHTML = `
        <div class="dl-upgrade-title">今はダウンロードできません</div>
        <div class="dl-upgrade-text">緊急帯域保護モード中のため、今はダウンロードできません。しばらく経ってからもう一度お試しください。</div>`;
    } else {
      box.innerHTML = `
        <div class="dl-upgrade-title">ダウンロードはVIP・SVIP専用です</div>
        <div class="dl-upgrade-text">一般プランではダウンロードできません。画質は144pまでで、視聴は1日5回までです。VIPになると1日10回まで、SVIPなら1日30回までダウンロードできます。</div>
        <a class="dl-upgrade-link" href="/settings">設定のVIPタブからアップグレードする</a>`;
    }
    container.appendChild(box);
  } else if (dlStatus && (dlTier === 'vip' || dlTier === 'premium')) {
    const banner = document.createElement('div');
    banner.className = 'dl-limit-banner';
    banner.textContent = dlExhausted
      ? `今日のダウンロード回数を使い切りました（1日${dlStatus.limit ?? 10}回まで）。明日またお試しください。`
      : `今日のダウンロード：あと${dlStatus.remaining ?? '?'}回（1日${dlStatus.limit ?? 10}回まで）`;
    // v2.51: 既存表示はそのまま、ダウンロード後の残りを補強表示する
    const note = (typeof abeDlRemainingNote === 'function') ? abeDlRemainingNote(dlStatus) : '';
    if (note && !dlExhausted) banner.textContent += ` ${note}`;
    container.appendChild(banner);
  } else if (dlStatus && dlStatus.role === 'owner') {
    const banner = document.createElement('div');
    banner.className = 'dl-limit-banner';
    banner.textContent = 'ダウンロード無制限（owner）';
    container.appendChild(banner);
  }

  // v1.45: companion 以外（サーバー側フォールバック）で取得したときは
  // 取得元を表示する。dlProxyBase が無いのでリンクは googlevideo 直接。
  if (streamData._source && streamData._source !== 'companion') {
    const SRC_LABELS = {
      'innertube-self-worker': 'Cloudflare',
      'innertube-self-vercel': 'Vercel',
      'innertube-self': '自前Innertube',
      'gas-innertube': 'GAS中継',
      'worker-videoinfo': 'Workerキャッシュ',
      'invidious-alt': 'Invidious',
    };
    const banner = document.createElement('div');
    banner.className = 'dl-limit-banner';
    banner.textContent = `PC中継がオフのため、サーバー経由（${SRC_LABELS[streamData._source] || streamData._source}）で取得しました`;
    container.appendChild(banner);
  }

  // v1.50: URL の無い形式（cipher のみ等）は押しても取得できないため
  // 一覧に出さない。統合形式（音声+動画セット）もここで確実に拾う。
  const formatStreams   = (streamData.formatStreams   || []).filter(f => f && f.url);
  const adaptiveFormats = (streamData.adaptiveFormats || []).filter(f => f && f.url);
  const dlProxy = (fmt, q) => streamData.dlProxyBase
    ? `/download?url=${encodeURIComponent(fmt.url)}&filename=${encodeURIComponent(safeTitle + '_' + q + '.' + getStreamExt(fmt))}&via=pc`
    : `/download?url=${encodeURIComponent(fmt.url)}&filename=${encodeURIComponent(safeTitle + '_' + q + '.' + getStreamExt(fmt))}`;
  const videoFormats    = adaptiveFormats.filter(f => f.type && f.type.startsWith('video/'));
  const audioFormats    = adaptiveFormats.filter(f => f.type && f.type.startsWith('audio/'));
  // v2.51: 推定サイズ表示（分かる場合だけ。追加通信なし）
  const durationSec = Number(meta.lengthSeconds || streamData.lengthSeconds) || 0;
  const sizeOf = (fmt) => (typeof abeDlSizeText === 'function') ? abeDlSizeText(fmt, durationSec) : '';

  /* ── 通常ストリーム ── */
  if (canDownload && formatStreams.length > 0) {
    /* 帯域削減: 中継バイト数を抑えるため最小の muxed（360p）を先頭＝初期選択にする */
    const preferred = ['360p','240p','144p','480p','720p','720p60','1080p','1080p60'];
    const sorted = [...formatStreams].sort((a, b) => {
      const ai = preferred.indexOf(a.qualityLabel), bi = preferred.indexOf(b.qualityLabel);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    });
    const { sec, list } = makeSection(COMBINED_ICON, '音声+動画セット（そのまま再生できる）', sorted.length);
    sorted.forEach(fmt => {
      const quality = fmt.qualityLabel || fmt.quality || '?';
      const codec   = getStreamCodecLabel(fmt);
      const ext     = getStreamExt(fmt);
      const sz = sizeOf(fmt);
      list.appendChild(makeStreamRow(quality, `${codec ? codec + ' · ' : ''}${ext.toUpperCase()}${sz ? ' · ' + sz : ''}`, dlProxy(fmt, quality), { kind: 'combined', quality }));
    });
    container.appendChild(sec);
  }

  /* ── 映像のみ ── */
  if (canDownload && videoFormats.length > 0) {
    function videoHeight(f) {
      const n = parseInt(f.qualityLabel); if (n) return n;
      const m = (f.size || '').match(/x(\d+)/); return m ? parseInt(m[1]) : 0;
    }
    const CODEC_PREF = { 'H.264': 0, 'VP9': 1, 'AV1': 2 };
    const sortedV = [...videoFormats].sort((a, b) => {
      const hd = videoHeight(b) - videoHeight(a); if (hd !== 0) return hd;
      return (CODEC_PREF[getStreamCodecLabel(a)] ?? 9) - (CODEC_PREF[getStreamCodecLabel(b)] ?? 9);
    });
    const { sec, list } = makeSection(VIDEO_ICON, '映像のみ（音声なし）', sortedV.length);
    sortedV.forEach(fmt => {
      const fps     = fmt.fps ? ` ${fmt.fps}fps` : '';
      const quality = `${fmt.qualityLabel || '?'}${fps}`;
      const codec   = getStreamCodecLabel(fmt);
      const ext     = getStreamExt(fmt);
      const sz = sizeOf(fmt);
      list.appendChild(makeStreamRow(quality, `${codec ? codec + ' · ' : ''}${ext.toUpperCase()}${sz ? ' · ' + sz : ''}`, dlProxy(fmt, fmt.qualityLabel || 'video'), { kind: 'video', quality: fmt.qualityLabel || quality }));
    });
    container.appendChild(sec);
  }

  /* ── 音声のみ ── */
  if (canDownload && audioFormats.length > 0) {
    const sortedA = [...audioFormats].sort((a, b) => (parseInt(b.bitrate) || 0) - (parseInt(a.bitrate) || 0));
    const { sec, list } = makeSection(AUDIO_ICON, '音声のみ', sortedA.length);
    sortedA.forEach(fmt => {
      const kbps  = fmt.bitrate ? `${Math.round(parseInt(fmt.bitrate) / 1000)}kbps` : '?';
      const codec = getStreamCodecLabel(fmt);
      const ext   = getStreamExt(fmt);
      const sz = sizeOf(fmt);
      list.appendChild(makeStreamRow(kbps, `${codec ? codec + ' · ' : ''}${ext.toUpperCase()}${sz ? ' · ' + sz : ''}`, dlProxy(fmt, kbps), { kind: 'audio', quality: kbps }));
    });
    container.appendChild(sec);
  }

  /* ── サムネイル ── */
  const thumbDefaults = [
    { label: 'maxres', size: '1280×720', displayUrl: thumbDisplayUrl(videoId, 'maxres'), url: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`, key: 'maxresdefault' },
    { label: 'sd',     size: '640×480',  displayUrl: thumbDisplayUrl(videoId, 'sd'),     url: `https://i.ytimg.com/vi/${videoId}/sddefault.jpg`,     key: 'sddefault' },
    { label: 'hq',     size: '480×360',  displayUrl: thumbDisplayUrl(videoId, 'hq'),     url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,     key: 'hqdefault' },
    { label: 'mq',     size: '320×180',  displayUrl: thumbDisplayUrl(videoId, 'mq'),     url: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,     key: 'mqdefault' },
  ];

  let thumbList = thumbDefaults.map(t => ({
    ...t,
    proxyUrl: `/download?url=${encodeURIComponent(t.url)}&filename=${encodeURIComponent(safeTitle + '_thumb_' + t.key + '.jpg')}`
  }));

  if (meta.videoThumbnails && meta.videoThumbnails.length > 0) {
    const sorted = [...meta.videoThumbnails].sort((a, b) => (b.width || 0) - (a.width || 0));
    const seen = new Set();
    thumbList = [];
    sorted.forEach(t => {
      if (!t.url || seen.has(t.url)) return;
      seen.add(t.url);
      const w = t.width || '?'; const h = t.height || '?';
      const ql = (t.quality || '').toLowerCase();
      // /download は ytimg / googlevideo しか受け付けない。
      // それ以外のホスト（インスタンス経由のサムネイル等）は
      // そのまま開くリンクにしないと 400 になってしまう。
      let isYtimg = false;
      try {
        const h = new URL(t.url).hostname.toLowerCase();
        isYtimg = h === 'ytimg.com' || h.endsWith('.ytimg.com');
      } catch (_e) { /* 不正なURLは直接リンク扱い */ }
      thumbList.push({
        label: t.quality || 'thumb',
        size: `${w}×${h}`,
        displayUrl: thumbDisplayUrl(videoId, ql),
        url: t.url,
        proxyUrl: isYtimg
          ? `/download?url=${encodeURIComponent(t.url)}&filename=${encodeURIComponent(safeTitle + '_thumb_' + ql + '.jpg')}`
          : t.url
      });
    });
  }

  if (thumbList.length > 0) {
    const thumbSec = document.createElement('div');
    thumbSec.className = 'dls-section';
    thumbSec.innerHTML = `
      <div class="dls-section-header">
        ${THUMB_ICON}
        <span class="dls-section-title">サムネイル</span>
        <span class="dls-section-count">${thumbList.length}件</span>
      </div>
    `;
    const grid = document.createElement('div');
    grid.className = 'dls-thumb-grid';

    thumbList.forEach(t => {
      const card = document.createElement('div');
      card.className = 'dls-thumb-card';
      card.dataset.dlKind = 'thumb';
      card.dataset.dlQuality = t.label;
      card.innerHTML = `
        <div class="dls-thumb-card-img">
          <div class="thumb-sk"></div>
          <img src="${escapeHtml(t.displayUrl)}" alt="${escapeHtml(t.label)}" loading="lazy"
            onload="this.classList.add('loaded');this.previousElementSibling.style.display='none'"
            onerror="this.previousElementSibling.style.display='none'" />
        </div>
        <div class="dls-thumb-card-body">
          <span class="dls-thumb-card-label">${escapeHtml(t.label)}</span>
          <span class="dls-thumb-card-sub">${escapeHtml(t.size)} · JPG</span>
          <a class="dls-thumb-card-btn" href="${escapeHtml(t.proxyUrl)}" target="_blank" rel="noopener noreferrer">
            ${DL_SVG} ダウンロード
          </a>
        </div>
      `;
      grid.appendChild(card);
    });

    thumbSec.appendChild(grid);
    container.appendChild(thumbSec);
  }

  /* ── ストーリーボード ── */
  const storyboards = meta.storyboards || streamData.storyboards || [];
  {
    const { sec, list } = makeSection(STORYBOARD_ICON, 'ストーリーボード', storyboards.length);
    if (storyboards.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dls-item';
      empty.innerHTML = '<div class="dls-item-info"><span class="dls-item-sub">ストーリーボード情報はありません</span></div>';
      list.appendChild(empty);
    } else {
      storyboards.forEach((sb, i) => {
        const thumbW   = sb.width  || '?';
        const thumbH   = sb.height || '?';
        const cnt      = sb.count  || '?';
        const cols     = sb.storyboardWidth  || '';
        const rows     = sb.storyboardHeight || '';
        const sheetCnt = sb.storyboardCount  || 1;
        const interval = sb.interval ? `${(sb.interval / 1000).toFixed(1)}秒ごと` : '';
        const grid     = (cols && rows) ? `${cols}×${rows}グリッド` : '';
        const sub      = [
          `サムネ ${thumbW}×${thumbH}px`,
          cnt !== '?' ? `計${cnt}枚` : '',
          grid,
          interval,
        ].filter(Boolean).join(' · ');

        const templateUrl = sb.templateUrl || '';
        const isMultiSheet = templateUrl.includes('M$M');

        /* build per-sheet URLs */
        const sheetUrls = [];
        if (templateUrl) {
          if (isMultiSheet) {
            for (let s = 0; s < sheetCnt; s++) {
              sheetUrls.push(templateUrl.replace('M$M', `M${s}`));
            }
          } else {
            sheetUrls.push(templateUrl);
          }
        }

        /* header row */
        const header = document.createElement('div');
        header.className = 'dls-item';
        const sheetLabel = sheetCnt > 1 ? ` (${sheetCnt}枚のスプライトシート)` : '';
        header.innerHTML = `
          <div class="dls-item-info">
            <span class="dls-item-label">ストーリーボード ${i + 1}${escapeHtml(sheetLabel)}</span>
            ${sub ? `<span class="dls-item-sub">${escapeHtml(sub)}</span>` : ''}
          </div>
        `;
        list.appendChild(header);

        /* one download link per sheet */
        sheetUrls.forEach((sheetUrl, s) => {
          const sheetRow = document.createElement('div');
          sheetRow.className = 'dls-item dls-item-sheet';
          const label = sheetCnt > 1 ? `シート ${s + 1} / ${sheetCnt}` : 'スプライトシート';
          sheetRow.innerHTML = `
            <div class="dls-item-info">
              <span class="dls-item-sub">${escapeHtml(label)}</span>
            </div>
            <a class="dls-btn" href="${escapeHtml(sheetUrl)}" target="_blank" rel="noopener noreferrer"
               download>${EXT_SVG} 表示</a>
          `;
          list.appendChild(sheetRow);
        });

        if (sheetUrls.length === 0) {
          const noUrl = document.createElement('div');
          noUrl.className = 'dls-item dls-item-sheet';
          noUrl.innerHTML = '<div class="dls-item-info"><span class="dls-item-sub">URLが取得できませんでした</span></div>';
          list.appendChild(noUrl);
        }
      });
    }
    container.appendChild(sec);
  }

  // 回数を使い切っていたら、メディアのダウンロードリンクは押せない
  // ようにする（押すと別タブに生のJSONエラーが出るだけだった）。
  // サムネイルは回数対象外なのでそのまま使える。
  if (dlExhausted) {
    container.querySelectorAll('.dls-item a[href^="/download?"]').forEach(a => {
      a.setAttribute('aria-disabled', 'true');
      a.title = '今日のダウンロード回数を使い切りました';
      a.style.opacity = '0.45';
      a.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const errBox = document.getElementById('dlFetchError');
        const errMsg = document.getElementById('dlFetchErrorMsg');
        if (errBox && errMsg) {
          errMsg.textContent = '今日のダウンロード回数を使い切りました。明日またお試しください。';
          errBox.removeAttribute('hidden');
          errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, true);
    });
  }

  // B9修正: サムネイル・ストーリーボード節は常に表示されるため
  // container.children.length では0件を判定できない。ストリーム件数で判定する。
  if (canDownload && formatStreams.length + videoFormats.length + audioFormats.length === 0) {
    const noStreams = document.createElement('p');
    noStreams.className = 'dl-no-streams';
    noStreams.textContent = 'ダウンロード可能なストリームが見つかりませんでした。';
    container.prepend(noStreams);
  }
}

/* ===== Inline player =====
   v1.46 経路再設計：edu 埋め込みを廃止し、通常のストリーム再生に統一。
   形式一覧（currentStreamData）があればその音付き形式を使い、無ければ
   /api/altstream で取得する。 */
let currentVideoId    = null;
let currentStreamData = null;

async function playStreamInline(videoId) {
  const thumbEl  = document.getElementById('dlThumb');
  const overlay  = document.getElementById('dlPlayOverlay');
  const videoEl  = document.getElementById('dlInlineVideo');

  let data = currentStreamData;
  if (!data) {
    try {
      const r = await fetch(`/api/altstream/${encodeURIComponent(videoId)}`, { signal: AbortSignal.timeout(15000) });
      if (r.ok) data = await r.json();
    } catch (_e) { /* 失敗時はサムネイル表示のまま */ }
  }
  if (currentVideoId !== videoId) return; // 別の動画に切り替わっていたら捨てる
  const fs = (data && data.formatStreams) || [];
  const muxed = fs.find(f => f.url && (f.container || '').toLowerCase() !== 'm3u8')
    || fs.find(f => f.url);
  if (!muxed) return;
  thumbEl.setAttribute('hidden', '');
  overlay.style.display = 'none';
  // googlevideo 直リンクはIP紐付けで403になることがある。
  // 失敗したら黒い画面のまま固まらず、サムネイル表示に戻す。
  videoEl.onerror = () => {
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.setAttribute('hidden', '');
    thumbEl.removeAttribute('hidden');
    overlay.style.display = '';
  };
  videoEl.src = muxed.url;
  videoEl.removeAttribute('hidden');
  videoEl.play().catch(() => {});
}

function initThumbPlay(videoId) {
  currentVideoId = videoId;
  const overlay = document.getElementById('dlPlayOverlay');
  const thumbEl = document.getElementById('dlThumb');

  const handler = (e) => {
    e.stopPropagation();
    playStreamInline(videoId);
  };

  overlay.onclick = handler;
  thumbEl.onclick = handler;
  thumbEl.style.cursor = 'pointer';
}

/* ===== DOWNLOAD HISTORY (v1.46) ===== */
const DL_HIST_KEY = 'chocotube_dl_history';
const DL_HIST_MAX = 50;
let currentDlMeta = null; // { videoId, title, author }（解析中の動画）

function getDlHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(DL_HIST_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch (_e) { return []; }
}

function saveDlHistory(hist) {
  try {
    localStorage.setItem(DL_HIST_KEY, JSON.stringify(hist.slice(0, DL_HIST_MAX)));
  } catch (_e) { /* 保存できなくても表示は続ける */ }
}

// ダウンロードのリンクを押したときに記録する（完了の検知はできないため押した時点で記録）。
function recordDlHistory(entry) {
  const hist = getDlHistory().filter(h => h.url !== entry.url);
  hist.unshift(entry);
  saveDlHistory(hist);
  renderDlHistory();
}

function formatDlHistDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return 'たった今';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}時間前`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}日前`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

// v2.51: 絞り込み・並び替えの状態（既定は従来通り新しい順・全件）
const dlHistView = { query: '', kind: 'all', quality: 'all', sort: 'new' };
function dlHistFiltered(hist) {
  return (typeof abeDlFilterHistory === 'function')
    ? abeDlFilterHistory(hist, dlHistView) : hist;
}

function renderDlHistory() {
  const list = document.getElementById('dlHistList');
  const empty = document.getElementById('dlHistEmpty');
  const clearBtn = document.getElementById('dlHistClearBtn');
  if (!list || !empty) return;
  const hist = getDlHistory();
  const shown = dlHistFiltered(hist);
  list.innerHTML = '';
  empty.hidden = hist.length > 0;
  if (clearBtn) clearBtn.hidden = hist.length === 0;
  const tools = document.getElementById('dlHistTools');
  if (tools) tools.hidden = hist.length === 0;
  const count = document.getElementById('dlHistCount');
  if (count) {
    count.textContent = hist.length === 0 ? ''
      : (shown.length === hist.length ? `${hist.length}件` : `${shown.length}件表示（全${hist.length}件）`);
  }
  const noMatch = document.getElementById('dlHistNoMatch');
  if (noMatch) noMatch.hidden = !(hist.length > 0 && shown.length === 0);
  // 画質フィルタの候補を実際の履歴に合わせて更新（選択は保持）
  const qSel = document.getElementById('dlHistQuality');
  if (qSel && typeof abeDlQualities === 'function') {
    const cur = dlHistView.quality;
    qSel.innerHTML = '<option value="all">画質: すべて</option>';
    abeDlQualities(hist).forEach(q => {
      const opt = document.createElement('option');
      opt.value = q; opt.textContent = q;
      qSel.appendChild(opt);
    });
    qSel.value = [...qSel.options].some(o => o.value === cur) ? cur : 'all';
    dlHistView.quality = qSel.value;
  }
  shown.forEach(h => {
    const item = document.createElement('div');
    item.className = 'dl-history-item';
    const kindText = (typeof abeDlFormatText === 'function') ? abeDlFormatText(h) : (h.label || '');
    const meta = [h.author, kindText, formatDlHistDate(h.downloadedAt)].filter(Boolean).join(' · ');
    item.innerHTML = `
      <a class="dl-history-link" href="/watch?v=${encodeURIComponent(h.videoId)}">
        <div class="dl-history-item-title">${escapeHtml(h.title || h.videoId)}</div>
        ${meta ? `<div class="dl-history-meta">${escapeHtml(meta)}</div>` : ''}
      </a>
      <a class="dls-btn" href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer">
        ${DL_SVG} 再ダウンロード
      </a>
      <button class="dl-history-del" title="履歴から削除">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    `;
    item.querySelector('.dl-history-del').addEventListener('click', () => {
      saveDlHistory(getDlHistory().filter(x => x.url !== h.url));
      renderDlHistory();
    });
    list.appendChild(item);
  });
}

function downloadTextFile(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function initDlHistory() {
  renderDlHistory();
  // v2.51: 絞り込み・並び替え・書き出し・古い履歴の整理
  const search = document.getElementById('dlHistSearch');
  if (search) search.addEventListener('input', () => { dlHistView.query = search.value; renderDlHistory(); });
  const kindSel = document.getElementById('dlHistKind');
  if (kindSel) kindSel.addEventListener('change', () => { dlHistView.kind = kindSel.value; renderDlHistory(); });
  const qSel = document.getElementById('dlHistQuality');
  if (qSel) qSel.addEventListener('change', () => { dlHistView.quality = qSel.value; renderDlHistory(); });
  const sortSel = document.getElementById('dlHistSort');
  if (sortSel) sortSel.addEventListener('change', () => { dlHistView.sort = sortSel.value; renderDlHistory(); });
  const expTxt = document.getElementById('dlHistExportTxtBtn');
  if (expTxt) expTxt.addEventListener('click', () => {
    if (typeof abeDlExportText === 'function') {
      downloadTextFile('download-history.txt', abeDlExportText(dlHistFiltered(getDlHistory())), 'text/plain;charset=utf-8');
    }
  });
  const expCsv = document.getElementById('dlHistExportCsvBtn');
  if (expCsv) expCsv.addEventListener('click', () => {
    if (typeof abeDlExportCsv === 'function') {
      // Excelで文字化けしないようBOMを付ける
      downloadTextFile('download-history.csv', '\uFEFF' + abeDlExportCsv(dlHistFiltered(getDlHistory())), 'text/csv;charset=utf-8');
    }
  });
  const pruneBtn = document.getElementById('dlHistPruneBtn');
  if (pruneBtn) pruneBtn.addEventListener('click', () => {
    if (typeof abeDlPruneOld !== 'function') return;
    const result = abeDlPruneOld(getDlHistory(), Date.now(), 90);
    if (result.removed.length === 0) {
      alert('90日より古い履歴はありません。');
      return;
    }
    if (confirm(`90日より古い履歴 ${result.removed.length}件を削除しますか？この操作は取り消せません。`)) {
      saveDlHistory(result.keep);
      renderDlHistory();
    }
  });
  const clearBtn = document.getElementById('dlHistClearBtn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (confirm('ダウンロード履歴をすべて削除しますか？')) {
        saveDlHistory([]);
        renderDlHistory();
      }
    });
  }
  // 形式一覧のダウンロードリンクを押したら履歴に記録する
  const sections = document.getElementById('dlSections');
  if (sections) {
    sections.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="/download?"]');
      if (!a || !currentDlMeta) return;
      // 二重クリックで回数を二重消費しないよう、同じリンクの
      // 連続クリックは数秒だけ無効にする（サーバー側でも防止する）。
      const now = Date.now();
      if (a.dataset.dlClickedAt && now - Number(a.dataset.dlClickedAt) < 3000) {
        e.preventDefault();
        return;
      }
      a.dataset.dlClickedAt = String(now);
      const row = a.closest('.dls-item, .dls-thumb-card');
      let label = '';
      if (row) {
        const labelEl = row.querySelector('.dls-item-label, .dls-thumb-card-label');
        if (labelEl) label = labelEl.textContent.trim();
      }
      recordDlHistory({
        videoId: currentDlMeta.videoId,
        title: currentDlMeta.title,
        author: currentDlMeta.author,
        label,
        kind: row ? (row.dataset.dlKind || '') : '',
        quality: row ? (row.dataset.dlQuality || label) : label,
        url: a.getAttribute('href'),
        downloadedAt: Date.now(),
      });
    });
  }
}

/* ===== ダウンロード設定プリセット (v2.51、端末内のみ) ===== */
const DL_PRESET_KEY = 'abe_dl_presets_v1';
function getDlPresets() {
  try {
    const raw = JSON.parse(localStorage.getItem(DL_PRESET_KEY) || '[]');
    return (typeof abeDlPresetNormalize === 'function') ? abeDlPresetNormalize(raw) : [];
  } catch (_e) { return []; }
}
function saveDlPresets(list) {
  try { localStorage.setItem(DL_PRESET_KEY, JSON.stringify(list)); } catch (_e) { /* 保存できなくても続ける */ }
}
function presetStatus(msg) {
  const el = document.getElementById('dlPresetStatus');
  if (el) el.textContent = msg || '';
}
function applyDlPreset(preset) {
  const rows = [...document.querySelectorAll('#dlSections .dls-item[data-dl-kind]')];
  if (rows.length === 0) {
    presetStatus('先にURLを解析すると、この設定に合う形式へ移動できます。');
    return;
  }
  const meta = rows.map(r => ({ kind: r.dataset.dlKind, quality: r.dataset.dlQuality || '' }));
  const idx = (typeof abeDlPresetMatchIndex === 'function') ? abeDlPresetMatchIndex(meta, preset) : -1;
  rows.forEach(r => r.classList.remove('dl-preset-hit'));
  if (idx < 0) {
    presetStatus(`「${preset.name}」に合う形式がこの動画にはありませんでした。`);
    return;
  }
  rows[idx].classList.add('dl-preset-hit');
  rows[idx].scrollIntoView({ behavior: 'smooth', block: 'center' });
  presetStatus(`「${preset.name}」に合う形式を表示しました。ダウンロードボタンで保存できます。`);
}
function renderDlPresets() {
  const list = document.getElementById('dlPresetList');
  if (!list) return;
  list.innerHTML = '';
  getDlPresets().forEach(p => {
    const chip = document.createElement('span');
    chip.className = 'dl-preset-chip';
    const sub = [abeDlKindLabel(p.kind), p.quality].filter(Boolean).join(' ');
    chip.innerHTML = `
      <button type="button" class="dl-preset-apply">${escapeHtml(p.name)}</button>
      <span class="dl-preset-chip-sub">${escapeHtml(sub)}</span>
      <button type="button" class="dl-preset-del" title="プリセットを削除" aria-label="プリセットを削除">×</button>`;
    chip.querySelector('.dl-preset-apply').addEventListener('click', () => applyDlPreset(p));
    chip.querySelector('.dl-preset-del').addEventListener('click', () => {
      saveDlPresets(getDlPresets().filter(x => x.name !== p.name));
      renderDlPresets();
      presetStatus(`「${p.name}」を削除しました。`);
    });
    list.appendChild(chip);
  });
}
function initDlPresets() {
  renderDlPresets();
  const saveBtn = document.getElementById('dlPresetSaveBtn');
  if (!saveBtn) return;
  saveBtn.addEventListener('click', () => {
    const nameEl = document.getElementById('dlPresetName');
    const kindEl = document.getElementById('dlPresetKind');
    const qualityEl = document.getElementById('dlPresetQuality');
    const preset = {
      name: nameEl ? nameEl.value : '',
      kind: kindEl ? kindEl.value : 'combined',
      quality: qualityEl ? qualityEl.value : '',
    };
    if (!preset.name.trim()) { presetStatus('プリセットの名前を入力してください。'); return; }
    if (typeof abeDlPresetUpsert === 'function') {
      saveDlPresets(abeDlPresetUpsert(getDlPresets(), preset));
    }
    renderDlPresets();
    presetStatus(`「${preset.name.trim()}」を保存しました。`);
    if (nameEl) nameEl.value = '';
  });
}

/* ===== Section skeletons (v1.79) =====
   形式一覧の取得中にセクションの骨組みを先に出し、体感速度と
   レイアウトの安定（CLS）を改善する。renderSections が
   container.innerHTML = '' で置き換えるため、消し忘れは起きない。 */
function showDlSkeletons(container) {
  container.innerHTML = '';
  for (let s = 0; s < 2; s++) {
    const sec = document.createElement('div');
    sec.className = 'dls-section dl-sk-section';
    sec.setAttribute('aria-hidden', 'true');
    let rows = '';
    for (let r = 0; r < 3; r++) {
      rows += '<div class="dl-sk-row"><div class="dl-sk-line" style="width:26%"></div><div class="dl-sk-line dl-sk-pill"></div></div>';
    }
    sec.innerHTML = `
      <div class="dls-section-header"><div class="dl-sk-line" style="width:38%"></div></div>
      <div class="dls-list">${rows}</div>`;
    container.appendChild(sec);
  }
}

/* ===== Main fetch ===== */
let currentFetch = null;

async function fetchAndRender(videoId) {
  if (currentFetch) currentFetch.cancelled = true;
  const ctx = { cancelled: false };
  currentFetch = ctx;

  const result   = document.getElementById('dlResult');
  const loading  = document.getElementById('dlLoading');
  const fetchErr = document.getElementById('dlFetchError');
  const sections = document.getElementById('dlSections');
  const infoSk   = document.getElementById('dlInfoSkeleton');
  const infoIn   = document.getElementById('dlInfoInner');
  const thumbEl  = document.getElementById('dlThumb');
  const thumbSk  = document.getElementById('dlThumbSkeleton');
  const btn      = document.getElementById('dlUrlBtn');

  btn.disabled = true;
  result.removeAttribute('hidden');
  loading.removeAttribute('hidden');
  fetchErr.setAttribute('hidden', '');
  showDlSkeletons(sections);
  infoIn.setAttribute('hidden', '');
  infoSk.removeAttribute('hidden');
  thumbEl.setAttribute('hidden', '');
  thumbSk.style.display = '';

  document.getElementById('dlThumbActions').setAttribute('hidden', '');
  document.getElementById('dlWatchBtn').href = `/watch?v=${videoId}`;
  document.getElementById('dlYtLink').href   = `https://www.youtube.com/watch?v=${videoId}`;
  currentStreamData = null;
  currentDlMeta = null;

  const videoEl  = document.getElementById('dlInlineVideo');
  const overlay  = document.getElementById('dlPlayOverlay');
  videoEl.pause();
  videoEl.onerror = null;
  videoEl.removeAttribute('src');
  videoEl.setAttribute('hidden', '');
  overlay.style.display = '';

  const thumbUrl = getThumbnailUrl(videoId);
  thumbEl.src = thumbUrl;
  thumbEl.style.cursor = '';
  thumbEl.removeAttribute('hidden');
  thumbEl.onload  = () => { thumbEl.classList.add('loaded'); thumbSk.style.display = 'none'; };
  thumbEl.onerror = () => { thumbSk.style.display = 'none'; };

  initThumbPlay(videoId);

  // v1.79: ダウンロード権限（/api/dl/status）は動画IDに依存しないため、
  // dlstream の取得と並行して先に投げる。以前はストリーム取得の完了後に
  // 直列で待っていたため、その往復（Render→Worker）ぶん描画が遅れていた。
  // 失敗しても null で進む（従来通りバナー無しで描画する）。
  const statusPromise = (async () => {
    try {
      const sres = await fetch('/api/dl/status', { signal: AbortSignal.timeout(5000) });
      return sres.ok ? await sres.json() : null;
    } catch (_e) {
      return null;
    }
  })();

  // dlstream が失敗した理由を覚えておき、フォールバックも失敗した
  // ときの最終表示で原因と対処を噛み合わせる。以前は !r.ok の時点で
  // 本文を読まずに捨てていたため、理由が一切画面に出なかった。
  let dlFailMsg = '';
  try {
    let streamData, meta;
    try {
      const r = await fetch(`/api/dlstream/${encodeURIComponent(videoId)}`);
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || d.error) {
        throw new Error((d && (d.message || d.error)) || `dlstream ${r.status}`);
      }
      streamData = d;
      meta = d;
    } catch (dlErr) {
      const rawMsg = String((dlErr && dlErr.message) || '');
      if (rawMsg.includes('PC中継')) {
        dlFailMsg = rawMsg;
      } else if (rawMsg.startsWith('not playable')) {
        dlFailMsg = 'この動画は再生できないため、ダウンロード情報も取得できませんでした（非公開・削除済み・年齢制限などの可能性があります）。';
      } else if (rawMsg === 'no streams') {
        dlFailMsg = 'ダウンロード可能なストリームが見つかりませんでした。しばらく経ってからもう一度お試しください。';
      } else if (rawMsg.includes('companion')) {
        dlFailMsg = 'PC中継とサーバー経由の両方で取得に失敗しました。自宅PCが起動しているか確認するか、しばらく経ってからもう一度お試しください。';
      }
      const [streamResult, videoResult] = await Promise.all([
        withRetry(() => fetchStream(`/api/stream/${videoId}`), 2),
        withRetry(() => fetchStream(`/api/videos/${videoId}`), 2)
      ]);
      streamData = streamResult.data;
      meta = videoResult.data;
    }

    if (ctx.cancelled) return;
    currentStreamData = streamData;

    // v1.18：ダウンロード権限と残り回数を取ってから一覧を描く。
    // v1.79：取得自体は冒頭で並行開始済み。ここでは結果を待つだけ。
    const dlStatus = await statusPromise;
    document.title = `${meta.title || '動画'} のダウンロード - ${window.__SITE_NAME__ || 'abehiroshi-cheap'}`;
    currentDlMeta = { videoId, title: meta.title || '', author: meta.author || '' };

    infoSk.setAttribute('hidden', '');
    infoIn.removeAttribute('hidden');
    document.getElementById('dlTitle').textContent   = meta.title  || '';
    document.getElementById('dlChannel').textContent = meta.author || '';

    const views = formatViews(meta.viewCount);
    const date  = formatPublishedText(meta.publishedText || '');
    document.getElementById('dlMeta').innerHTML = [views, date]
      .filter(Boolean)
      .map(p => `<span>${escapeHtml(p)}</span>`)
      .join('<span class="dl-meta-sep">·</span>');

    document.getElementById('dlThumbActions').removeAttribute('hidden');

    loading.setAttribute('hidden', '');
    renderSections(videoId, streamData, meta, dlStatus);

  } catch (e) {
    if (ctx.cancelled) return;
    loading.setAttribute('hidden', '');
    sections.innerHTML = '';
    infoSk.setAttribute('hidden', '');
    // dlstream 側で分かった理由があればそれを表示する
    document.getElementById('dlFetchErrorMsg').textContent = dlFailMsg
      || '情報の取得に失敗しました。URLが正しいか確認して、しばらく経ってからもう一度お試しください。';
    fetchErr.removeAttribute('hidden');
    console.error(e);
  } finally {
    if (!ctx.cancelled) btn.disabled = false;
  }
}

/* ===== Boot ===== */
document.addEventListener('DOMContentLoaded', () => {
  initHeaderSearch();
  initDlHistory();
  initDlPresets();

  const form  = document.getElementById('dlUrlForm');
  const input = document.getElementById('dlUrlInput');

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = input.value.trim();
    if (!raw) return;
    const videoId = parseVideoId(raw);
    if (!videoId) {
      showInputError('有効なYouTube URLまたは動画IDを入力してください。');
      return;
    }
    hideInputError();
    fetchAndRender(videoId);
  });

  input.addEventListener('input', () => {
    if (input.value.trim()) hideInputError();
  });

  const params = new URLSearchParams(location.search);
  const initId = parseVideoId(params.get('v') || '');
  if (initId) {
    input.value = `https://www.youtube.com/watch?v=${initId}`;
    fetchAndRender(initId);
  }
});

function showInputError(msg) {
  const el = document.getElementById('dlUrlError');
  el.textContent = msg;
  el.removeAttribute('hidden');
}
function hideInputError() {
  document.getElementById('dlUrlError').setAttribute('hidden', '');
}
})();
