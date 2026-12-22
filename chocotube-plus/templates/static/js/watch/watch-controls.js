/* v2.02 自動送りフィルタ（siatubeのアイデアを自前実装）。
   関連動画から次の1本を選ぶ。既定（上限0・直近除外OFF）では従来どおり
   先頭を選ぶ。フィルタで全滅した場合は自動送りしない（null）ことで、
   意図しない長尺・直近再生への移動を避ける。 */
function pickAutoNext(related, settings, recentIds, currentId) {
  const list = (related || []).filter(v => v && v.videoId && v.videoId !== currentId);
  if (!list.length) return null;
  const s = settings || {};
  const maxMin = Number(s.autoNextMaxMin) || 0;
  const recent = s.autoNextSkipRecent ? new Set((recentIds || []).slice(0, 3)) : new Set();
  const picked = list.find(v => {
    if (recent.has(v.videoId)) return false;
    if (maxMin > 0) {
      const len = Number(v.lengthSeconds) || 0;
      if (!len || len > maxMin * 60) return false; // 尺不明は上限判定できないので除外
    }
    return true;
  });
  return picked || null;
}

function instanceHostname(invInstance) {
  if (!invInstance) return '';
  if (invInstance === 'innertube-self-worker') return 'Cloudflare';
  if (invInstance === 'innertube-self-vercel') return 'Vercel';
  if (invInstance === 'innertube-self') return '自前Innertube';
  if (invInstance === 'gas-innertube') return 'GAS中継';
  if (invInstance === 'acethinker') return 'Acethinker';
  if (invInstance === 'freemake') return 'Freemake';
  if (invInstance === 'cobalt') return 'Cobalt';
  if (invInstance === 'prince') return 'Prince';
  if (invInstance === 'davidcyril') return 'DavidCyril';
  if (invInstance === 'prexzy') return 'Prexzy';
  if (invInstance === 'typetype') return 'TypeType';
  if (invInstance === 'piped') return 'Piped';
  if (invInstance === 'zernio') return 'Zernio';
  if (invInstance === 'sia') return 'Sia';
  if (invInstance === 'ytdlp') return 'yt-dlp';
  if (invInstance === 'companion') return 'Companion';
  if (invInstance === 'orangepi') return 'Orange Pi（自宅）';
  try { return new URL(invInstance).hostname; } catch { return invInstance; }
}

async function fetchZernioStreamData(videoId, extraSignal) {
  const res = await fetch(`/api/zerniostream/${encodeURIComponent(videoId)}?formatId=2`, {
    signal: combineAbortSignals(extraSignal, 15000)
  });
  if (!res.ok) throw new Error(`Zernio HTTP ${res.status}`);
  const url = (await res.text()).trim();
  if (!url || !url.startsWith('http')) throw new Error('無効なZernio URL');
  return {
    data: {
      formatStreams: [{ url, quality: '360p', qualityLabel: '360p', container: 'mp4' }],
      adaptiveFormats: []
    },
    instanceUrl: 'zernio'
  };
}

async function fetchAltStream(videoId, extraSignal) {
  // 代替ストリーム取得。v1.46 経路再設計：サーバー側は
  // 自前Innertube（選択した単一経路）→ Invidious の直列フェイルオーバー
  // で、最悪約45秒（各段のタイムアウト合計＋free の遅延）。前端の
  // 打ち切りは 50秒。auto レースでは勝者が決まり次第こちらは中断
  // されるため、通常再生の体感は変わらない。
  // 再生設定で選んだ自前Innertubeの経路（単一選択）をサーバーへ伝える。
  // 経路の単一選択はSVIP限定機能（v1.46）：一般・VIP は auto
  // （自前Innertube → Vercel → Cloudflare → GAS の自動フェイルオーバー。
  // v1.48 で順序変更）固定で、サーバー側でもそれ以外は auto に倒される。
  // v2.01: 既定は auto（自動フェイルオーバー）。従来は未設定・無効値の
  // SVIP／owner が cloudflare 単一経路に固定され、その経路が動画単位で
  // 落ちると再生できなかった（ユーザー報告「ずっとCloudflareになる」）。
  // 明示的に選んだ経路は従来どおり優先し、失敗時はサーバー側で auto へ逃がす。
  const _savedRoute = (typeof getSettings === 'function')
    ? ((getSettings().selfRoute || '') === 'cloudflare' ? 'instance' : (getSettings().selfRoute || '')) : '';
  const _routeAllowed = (typeof canSelectSelfRoute === 'function') && canSelectSelfRoute();
  const _selfRoute = !_routeAllowed
    ? 'auto'
    : (['instance', 'acethinker', 'freemake', 'cobalt', 'prince', 'davidcyril', 'prexzy', 'piped', 'typetype', 'gas', 'self', 'orangepi'].includes(_savedRoute) ? _savedRoute : 'auto');
  const _fresh = (typeof window !== 'undefined' && window._streamFreshOnce) ? '&fresh=1' : '';
  const res = await fetch(`/api/altstream/${encodeURIComponent(videoId)}?route=${encodeURIComponent(_selfRoute)}${_fresh}`, {
    signal: combineAbortSignals(extraSignal, 50000)
  });
  if (!res.ok) throw new Error(`AltStream HTTP ${res.status}`);
  const data = await res.json();
  // v1.48: 再生できる形（統合形式の URL、または adaptive の映像+音声
  // ペア）でなければ失敗として扱い、次の取得元へ進める。URL の無い
  // 形式だけの応答を成功にすると終端エラーで止まってしまう。
  if (!isPlayableStreamData(data)) throw new Error('AltStream: no playable formats');
  const inst = res.headers.get('X-Instance-Used') || data._invidious_instance || 'innertube-self';
  data._invidious_instance = inst;
  return { data, instanceUrl: inst };
}

async function fetchYtdlpStream(videoId, extraSignal) {
  const res = await fetch(`/api/ytdlpstream/${encodeURIComponent(videoId)}`, {
    // v1.4 (#6): サーバー側は最悪約15秒で切り上がるようになったため、
    // 前端の待ち時間も 60秒→25秒に短縮する
    signal: combineAbortSignals(extraSignal, 25000)
  });
  if (!res.ok) throw new Error(`yt-dlp HTTP ${res.status}`);
  const data = await res.json();
  if (!isPlayableStreamData(data)) throw new Error('yt-dlp: no playable formats');
  return { data, instanceUrl: 'ytdlp' };
}

async function fetchCompanionStream(videoId, extraSignal) {
  // v1.49: PCオフ時は即座にフォールバックするため 60秒→8秒に短縮する。
  // サーバー側も接続3秒・読み取り10秒で早く見切るため、8秒で十分に
  // 生きている companion からの応答が返る（PCオン時の再生は変わらない）。
  const res = await fetch(`/api/companionstream/${encodeURIComponent(videoId)}`, {
    signal: combineAbortSignals(extraSignal, 8000)
  });
  if (!res.ok) throw new Error(`Companion HTTP ${res.status}`);
  const data = await res.json();
  if (!isPlayableStreamData(data)) throw new Error('Companion: no playable formats');
  return { data, instanceUrl: 'companion' };
}

// 取得結果が再生できる形でなければ失敗として扱う（v1.48）。
// fetchStream 等、取得元側で中身を検証していない経路の受け口。
function _requirePlayable(result) {
  if (!result || !isPlayableStreamData(result.data)) throw new Error('no playable streams');
  return result;
}

async function fetchBestStream(videoId, excludeParam) {
  const invPath = `/api/stream/${videoId}${excludeParam || ''}`;
  const src = (typeof streamSourcePref !== 'undefined') ? streamSourcePref : 'companion';
  // 標準は Bot認証（Companion）: 自宅PCの companion が BotGuard 認証
  // （POトークン）を通したストリームを返す。PCが落ちている等で失敗
  // したら、並列レース（auto）に自動でフォールバックする。
  // v2.23 高速化＋安定化: companion（通常オフ）を先に直列で待つと
  // レース開始まで最大8秒遅れていた。companion はレース内にも
  // 入っているため、最初からレースを開始し自前API（altstream）や
  // インスタンスを早く当てる。companion が生きていればレースで勝てる。
  if (src === 'companion') return fetchAutoRace(videoId, invPath);
  // v1.92 緊急修理: 単一取得元（Sia / Acethinker / Freemake / Zernio / Invidious）を
  // 選んでいても、その取得元が死んでいたら自動経路（auto レース）へ
  // フォールバックする。従来は単一取得元の失敗がそのまま終端エラーに
  // なり、取得元設定が残っている端末では全動画が再生できなかった。
  if (src === 'invidious') return fetchStream(invPath).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  // 単一取得元でも「再生できる形」か検証する（レベル制限で形式が
  // 全て外れた場合などに、空のまま終端エラーで止まらず自動
  // リカバリの次段へ進めるため）。
  if (src === 'acethinker') return fetchAcethinkerStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'freemake')   return fetchFreemakeStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'cobalt')     return fetchCobaltStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'prince')     return fetchPrinceStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'davidcyril') return fetchDavidcyrilStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'prexzy')     return fetchPrexzyStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'piped')      return fetchPipedStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'typetype')   return fetchTypetypeStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'zernio')    return fetchZernioStreamData(videoId).catch(() => fetchAutoRace(videoId, invPath));
  if (src === 'sia')       return fetchSiaStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace(videoId, invPath));
  return fetchAutoRace(videoId, invPath);
}

// v1.59: ティア制並列レース＋負け経路中断＋成功結果キャッシュ＋single-flight。
// 成功結果は10分キャッシュ（ストリームURLの有効期限は約6時間のため安全）。
// キャッシュの鍵は videoId＋invPath（doStreamAlt の ?exclude= が変わると別鍵
// になり、「別の取得元で試す」が同じ勝者を返してしまうのを防ぐ）。
// 取得元ごと4秒・全体6秒の打ち切りは入れない。altstream はサーバー側で
// 最長約30秒かかる正規の経路で、4秒／6秒で切ると今まで再生できていた
// 遅い経路が死ぬため、安定感優先（安定感＞高速化＞帯域節約）の方針で見送る。
const _autoRaceCache = new Map(); // key -> { at, result }
const _autoRaceInflight = new Map(); // key -> Promise
const AUTO_RACE_CACHE_MS = 10 * 60 * 1000;
const AUTO_RACE_HEDGE_MS = 0; // v2.23: 自前API（altstream）は即時起動
const AUTO_RACE_SECONDARY_HEDGE_MS = 3300; // v2.73: 自前優先のため外部の二次取得元はさらに後ろへ

// v2.07: 取得元の失敗記憶（この端末のみ、サーバーへ送らない）。
// 失敗した取得元は90秒→倍々（上限10分）レースから外し、死んだ取得元を
// 毎回踏んで待たされるのを防ぐ。成功で即復帰。全取得元が休止中なら
// 全て試す（再生不能にはしない）。勝者決定による中断（AbortError）は
// 失敗に数えない。
const SOURCE_HEALTH_KEY = 'abe_source_health_v1';
function _sourceHealthLoad() {
  try {
    const o = JSON.parse(localStorage.getItem(SOURCE_HEALTH_KEY) || '{}');
    return (o && typeof o === 'object') ? o : {};
  } catch { return {}; }
}
function _sourceHealthSave(h) {
  try { localStorage.setItem(SOURCE_HEALTH_KEY, JSON.stringify(h)); } catch {}
}
function recordSourceFailure(name, now = Date.now()) {
  if (!name) return;
  const h = _sourceHealthLoad();
  const fails = Math.min(((h[name] || {}).fails || 0) + 1, 5);
  const cool = Math.min(90000 * Math.pow(2, fails - 1), 600000);
  h[name] = { fails, until: now + cool };
  _sourceHealthSave(h);
}
function recordSourceSuccess(name) {
  if (!name) return;
  const h = _sourceHealthLoad();
  if (h[name]) { delete h[name]; _sourceHealthSave(h); }
}
function pickRaceSources(names, now = Date.now()) {
  const h = _sourceHealthLoad();
  const active = names.filter(n => !(h[n] && h[n].until > now));
  return active.length ? active : names.slice();
}

async function fetchAutoRace(videoId, invPath) {
  const key = `${videoId}|${invPath || ''}`;
  const cached = _autoRaceCache.get(key);
  if (cached && Date.now() - cached.at < AUTO_RACE_CACHE_MS) return cached.result;
  if (Date.now() - (cached?.at || 0) >= AUTO_RACE_CACHE_MS) _autoRaceCache.delete(key);
  const inflight = _autoRaceInflight.get(key);
  if (inflight) return inflight;
  const p = _runAutoRace(videoId, invPath).then(result => {
    _autoRaceCache.set(key, { at: Date.now(), result });
    // 上限なしだと長時間視聴で際限なく増える。古いものから落とす。
    while (_autoRaceCache.size > 50) {
      _autoRaceCache.delete(_autoRaceCache.keys().next().value);
    }
    return result;
  }).finally(() => { _autoRaceInflight.delete(key); });
  _autoRaceInflight.set(key, p);
  return p;
}

async function _runAutoRace(videoId, invPath) {
  // auto: Invidious・Acethinker・Zernio・Sia・yt-dlp(自前)・Companion・
  // 代替経路（altstream＝サーバー側で自前Innertube→Invidious）も競争に加える。
  // 上位ティア（直接 googlevideo URL を返す取得元）は即時全スタート、
  // 下位ティア（altstream＝サーバー側で順に試す遅い経路）は600msヘッジで
  // 起動し、勝者が決まる前に600msが経たなければ起動しない。
  const controllers = new Map(); // name -> AbortController
  const start = (name, fn) => {
    const c = new AbortController();
    controllers.set(name, c);
    return fn(c.signal);
  };

  // v2.07: 失敗記憶で休止中の取得元はレースから外す（全滅時は全て試す）。
  // v2.23: 主力（inv/comp/alt）は即時開始。ace/zernio/sia/ydl は
  // v2.61: rapid（quota枯渇）を acethinker に置き換えた。
  // 実測で死活が悪く、毎回即時開始するとサーバー負荷だけ増えるため
  // 2.5秒ヘッジで後から加える（主力が速く勝てば開始しない）。
  // 失敗記憶で休止中の取得元は従来通りレースから外す。
  // v2.63: 速度順（2026-12-19実測）。最速の cobalt と主力 inv/comp は
  // 即時開始、freemake 0.8秒・prince 1.6秒・piped/david 2.0秒ヘッジ、
  // 失敗待ちの長い ace/prexzy 等は従来通り2.5秒ヘッジ。
  // v2.65: 同日夜の再実測で freemake が5/5・中央値0.47秒まで回復
  // していたため即時開始に格上げ、prince は1.0秒ヘッジに短縮
  // （サーバー側チェーンと揃える）。
  // v2.73: owner要望「自前を最優先にして外部は予備に残して」。
  // 自前を含む altstream と自宅 companion は即時開始、外部取得元は
  // 短いヘッジ遅延で予備として並行開始する。自前が速く取れれば
  // 外部は開始しない。自前が失敗・遅延しても外部が0.8秒後から
  // 走るため、再生開始を大きく遅らせない。
  const _entries = [
    ['comp',   sig => fetchCompanionStream(videoId, sig), 0],
    ['cobalt', sig => fetchCobaltStream(videoId, sig), 800],
    ['inv',    sig => fetchStream(invPath, sig), 800],
    ['free',   sig => fetchFreemakeStream(videoId, sig), 1000],
    ['prince', sig => fetchPrinceStream(videoId, sig), 1800],
    ['piped',  sig => fetchPipedStream(videoId, sig), 2800],
    ['david',  sig => fetchDavidcyrilStream(videoId, sig), 2800],
    ['ace',    sig => fetchAcethinkerStream(videoId, sig), AUTO_RACE_SECONDARY_HEDGE_MS],
    ['prexzy', sig => fetchPrexzyStream(videoId, sig), AUTO_RACE_SECONDARY_HEDGE_MS],
    ['typetype', sig => fetchTypetypeStream(videoId, sig), AUTO_RACE_SECONDARY_HEDGE_MS],
    ['zernio', sig => fetchZernioStreamData(videoId, sig), AUTO_RACE_SECONDARY_HEDGE_MS],
    ['sia',    sig => fetchSiaStream(videoId, sig), AUTO_RACE_SECONDARY_HEDGE_MS],
    ['ydl',    sig => fetchYtdlpStream(videoId, sig), 2500], // yt-dlpは自前経路のため従来の2500ms維持
  ];
  const _chosen = new Set(pickRaceSources([..._entries.map(e => e[0]), 'alt']));
  const _promises = {};
  let settled = false;
  for (const [name, fn, delay] of _entries) {
    if (!_chosen.has(name)) continue;
    if (!delay) { _promises[name] = start(name, fn); continue; }
    _promises[name] = new Promise((resolve, reject) => {
      setTimeout(() => {
        if (settled) { const e = new Error(name + ' hedge skipped'); e.name = 'AbortError'; reject(e); return; }
        start(name, fn).then(resolve, reject);
      }, delay);
    });
  }
  const invPromise = _promises.inv;
  const acePromise = _promises.ace;

  let altTimer = null;
  const altPromise = new Promise((resolve, reject) => {
    if (!_chosen.has('alt')) { reject(new Error('alt cooling')); return; }
    altTimer = setTimeout(() => {
      if (settled) return; // 勝者が決まっていたら起動しない
      start('alt', sig => fetchAltStream(videoId, sig)).then(resolve, reject);
    }, AUTO_RACE_HEDGE_MS);
  });

  // v1.48: レースの勝者は「再生できる形」の結果だけにする。URL の
  // 無い形式だけを返した取得元が先に解決しても勝者にはせず、残りの
  // 取得元（経路レベルのフェイルオーバーを含む altstream）を待つ。
  // v2.07: 成否を失敗記憶へ記録する（中断は失敗に数えない）。
  const playable = (name, p) => p.then(_requirePlayable).then(
    r => { recordSourceSuccess(name); return r; },
    e => { if (!e || e.name !== 'AbortError') recordSourceFailure(name); throw e; });
  const _race = Object.entries(_promises).map(([name, p]) => playable(name, p));
  _race.push(playable('alt', altPromise));
  const winner = await Promise.any(_race)
    .catch(() => fetchStream(invPath));

  // 勝者が決まったら負けた経路を即中断する（帯域節約）。
  // ただし Zernio が勝った場合は HQ・音声のみ用に Inv／Acethinker の結果を
  // バックグラウンドで待つため、その2つだけは中断しない。
  // 勝者自身のコントローラーも中断しない（既に解決済みで実害はないが、
  // 意味のない中断を避ける）。
  settled = true;
  if (altTimer) clearTimeout(altTimer);
  const WINNER_CTRL = { zernio: 'zernio', acethinker: 'ace', freemake: 'free', cobalt: 'cobalt', prince: 'prince', davidcyril: 'david', prexzy: 'prexzy', piped: 'piped', typetype: 'typetype', sia: 'sia', ytdlp: 'ydl', companion: 'comp' };
  const winnerCtrl = WINNER_CTRL[winner.instanceUrl];
  for (const [name, c] of controllers) {
    if (name === winnerCtrl) continue;
    if (winner.instanceUrl === 'zernio' && (name === 'inv' || name === 'ace')) continue;
    c.abort();
  }

  // Zernio が勝った場合：HQ・音声のみ用に Inv/Acethinker の結果をバックグラウンドで待つ
  // （HQ再生はZernioを一切使わない / 音声のみもZernioは使わない）
  if (winner.instanceUrl === 'zernio') {
    if (typeof setPendingHQMode === 'function') setPendingHQMode();
    const capturedGen = _reloadGen;
    Promise.any([invPromise, acePromise].filter(Boolean)).then(bgResult => {
      if (capturedGen !== _reloadGen) return; // 世代が変わっていたら破棄
      // HQモードをInv/Acethinkerデータで更新
      if (typeof initHQMode === 'function') initHQMode(bgResult.data);
      // HQインスタンスラベルをZernioから実際のソース（inv/ace）に更新
      setHQInstanceLabel(bgResult.instanceUrl);
      // 音声・映像アダプティブフォーマットを更新
      const adaptiveFormats = bgResult.data.adaptiveFormats || [];
      const audioFormats = adaptiveFormats
        .filter(f => f.type?.startsWith('audio/'))
        .sort((a, b) => (parseInt(b.bitrate) || 0) - (parseInt(a.bitrate) || 0));
      const videoFormats = adaptiveFormats.filter(f => f.type?.startsWith('video/'));
      if (audioFormats.length > 0) {
        streamBestAudioUrl = audioFormats[0].url;
        streamAudioFormats = audioFormats;
      }
      if (videoFormats.length > 0) {
        streamVideoFormats = videoFormats;
      }
      // 音声のみ・映像のみボタンを再描画（音声のみボタンが出現する）
      if (typeof setupStreamOnlyBtns === 'function') setupStreamOnlyBtns();
    }).catch(() => {
      if (capturedGen !== _reloadGen) return;
      if (typeof setHQModeError === 'function') setHQModeError();
    });
  }

  return winner;
}

function setInstanceLabel(invInstance) {
  const label = document.getElementById('streamInstanceLabel');
  if (!label) return;
  label.textContent = instanceHostname(invInstance);
}

function setHQInstanceLabel(invInstance) {
  const label = document.getElementById('hqInstanceLabel');
  if (!label) return;
  label.textContent = instanceHostname(invInstance);
}

const FALLBACK_HISTORY_KEY = 'choco_fallback_history';
const FALLBACK_HISTORY_MAX = 50;
function recordFallbackHistory(source, ok, videoId) {
  // v1.54: 再生のたびに取得元（自宅PC／自作API 等）と成功／失敗・
  // 日時・動画IDをこの端末だけに記録する（サーバーには送らない）。
  // 設定の owner 欄で一覧表示する。owner 欄自体が owner 専用のため、
  // free／VIP には見えない。
  try {
    const raw = localStorage.getItem(FALLBACK_HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const arr = Array.isArray(list) ? list : [];
    arr.unshift({ t: Date.now(), v: videoId || '', s: instanceHostname(source) || String(source || 'auto'), ok: !!ok });
    localStorage.setItem(FALLBACK_HISTORY_KEY, JSON.stringify(arr.slice(0, FALLBACK_HISTORY_MAX)));
  } catch (e) {}
}

function _invalidateAutoRaceCache(videoId) {
  // 再生失敗からのリカバリ時に、死んだURLを含む成功キャッシュを
  // 掴み続けないよう対象動画分を捨てる。
  for (const key of [..._autoRaceCache.keys()]) {
    if (key.startsWith(videoId + '|')) _autoRaceCache.delete(key);
  }
}

async function doStreamAlt(videoId, restoreTime = 0) {
  _invalidateAutoRaceCache(videoId);
  // v2.07: リカバリ時はサーバー側の成功キャッシュも迂回して取り直す。
  if (typeof window !== 'undefined') window._streamFreshOnce = true;
  const btn = document.getElementById('streamAltBtn');
  const status = document.getElementById('streamAltStatus');
  const shouldShowStatus = () => isStreamModeActive();

  if (btn) btn.disabled = true;
  if (status && shouldShowStatus()) { status.textContent = '読み込み中...'; status.className = 'pc-alt-status'; }
  // v1.48: 別の取得元を試している間は、前の経路の失敗メッセージを
  // 画面に残さない（成功したら消えたまま、失敗したら状態表示で知らせる）。
  const _prevErrorEl = document.getElementById('playerError');
  if (_prevErrorEl && shouldShowStatus()) _prevErrorEl.hidden = true;

  try {
    const excludeParam = streamExcludeList.length
      ? '?exclude=' + encodeURIComponent(streamExcludeList.join(','))
      : '';
    const result = await fetchBestStream(videoId, excludeParam);
    if (typeof window !== 'undefined') window._streamFreshOnce = false;

    const { data: newStreamData, instanceUrl: newInstanceUrl } = result;

    const newInvInstance = newInstanceUrl || newStreamData._invidious_instance || null;
    if (newInvInstance && !streamExcludeList.includes(newInvInstance)) {
      streamExcludeList.push(newInvInstance);
    }

    if (!isStreamModeActive()) return;

    // v1.49: adaptive ペア再生中だった場合は、新しい形式の適用前に
    // ペア再生（HQ 機構の音声）を止める。モードは通常モードのまま
    // なので、モード切替は伴わない。
    if (window._pairPlayback && typeof teardownHQ === 'function') teardownHQ();

    const player = document.getElementById('videoPlayer');
    const skeleton = document.getElementById('playerSkeleton');
    const errorEl = document.getElementById('playerError');
    const qualityBtns = document.getElementById('qualityBtns');

    skeleton.hidden = true;
    errorEl.hidden = true;

    qualityBtns.innerHTML = '';

    const formats = newStreamData.formatStreams || [];
    // v1.54：取得元と成功／失敗を記録する（0件＝失敗）。
    recordFallbackHistory(newInvInstance, formats.length > 0, videoId);
    if (formats.length === 0) {
      // 統合形式が無くても adaptive の映像+音声ペアがあれば、通常
      // モードのままペアで再生できる（setupPlayer と同じ扱い。
      // v1.48 で入れた HQ モードへの自動切替は v1.49 で廃止）。
      // どちらも無ければ終端エラーで止めず例外にし、呼び出し側
      // （自動リカバリの次段）へ進める。
      const adaptive = newStreamData.adaptiveFormats || [];
      const hasAdaptivePair = adaptive.some(f => f.url && f.type && f.type.startsWith('video/'))
        && adaptive.some(f => f.url && f.type && f.type.startsWith('audio/'));
      if (hasAdaptivePair && isStreamModeActive()) {
        // v1.49: 以前（v1.48）はここで HQ モードへ自動で切り替えて
        // いたが、「勝手に HQ になる」という不満を受けて廃止した。
        // HQ はボタンを押したときだけ。通常モードのまま adaptive
        // ペア（映像＋音声）で再生する。
        if (typeof initHQMode === 'function' && typeof startAdaptivePairPlayback === 'function') {
          initHQMode(newStreamData);
          const hqBtn = document.getElementById('modeHQ');
          if (hqBtn && !hqBtn.disabled) {
            setInstanceLabel(newInvInstance);
            if (typeof setHQInstanceLabel === 'function') setHQInstanceLabel(newInvInstance);
            startAdaptivePairPlayback(restoreTime);
            if (typeof setupStreamOnlyBtns === 'function') setupStreamOnlyBtns();
            if (status) {
              status.textContent = '読み込み完了';
              status.className = 'pc-alt-status stream-alt-ok';
              setTimeout(() => { status.textContent = ''; status.className = 'pc-alt-status'; }, 2500);
            }
            return;
          }
        }
      }
      if (status && isStreamModeActive()) { status.textContent = 'ストリームURLなし'; status.className = 'pc-alt-status stream-alt-fail'; }
      throw new Error('StreamAlt: no playable formats');
    } else {
      setInstanceLabel(newInvInstance);
      streamOnlyMode = 'normal';
      const _dsPw = document.getElementById('playerWrap');
      if (_dsPw) _dsPw.classList.remove('stream-audio-only');
      const _dsAtb = document.getElementById('audioTrackBar');
      if (_dsAtb) _dsAtb.setAttribute('hidden', '');
      const _dsVtb = document.getElementById('videoTrackBar');
      if (_dsVtb) _dsVtb.setAttribute('hidden', '');
      const bestFormat = setupQualities(formats);
      if (bestFormat) {
        lastNormalStreamSrc = bestFormat.url;
        applyVideoSrc(player, bestFormat.url);
        player.muted = volState.muted;
        const vcQualBtn2 = document.getElementById('vcQualBtn');
        if (vcQualBtn2) vcQualBtn2.textContent = bestFormat.qualityLabel || bestFormat.quality || '画質';
        // v1.41: サマリー行用に現在のストリーム（画質＋形式）を覚えて表示する。
        const _c = (bestFormat.container || '').toLowerCase();
        window._currentStreamLabel = _c
          ? `${bestFormat.qualityLabel || bestFormat.quality || '?'} [${_c}]`
          : (bestFormat.qualityLabel || bestFormat.quality || '');
        if (typeof updateStreamSummary === 'function') updateStreamSummary();
        // active は setupQualities が実際に選んだ画質に付けている。
        document.querySelectorAll('#qualityBtns .quality-btn-track[data-track-mode="normal"]').forEach(b => b.classList.add('active'));
        if (isStreamModeActive()) {
          player.removeAttribute('hidden');
          if (restoreTime > 0) {
            player.addEventListener('loadedmetadata', () => {
              player.currentTime = restoreTime;
              tryAutoplay(player, null);
            }, { once: true });
          } else {
            tryAutoplay(player, null);
          }
        }
      }
      setupStreamOnlyBtns();
      if (status && isStreamModeActive()) {
        status.textContent = '読み込み完了';
        status.className = 'pc-alt-status stream-alt-ok';
        setTimeout(() => { status.textContent = ''; status.className = 'pc-alt-status'; }, 2500);
      }
    }
  } catch (e) {
    // 「ストリームURLなし」を表示済みの場合は、その文言を残す。
    if (status && shouldShowStatus() && !(e && e.message === 'StreamAlt: no playable formats')) { status.textContent = '取得に失敗しました'; status.className = 'pc-alt-status stream-alt-fail'; }
    // v1.54：取得自体が失敗したときも記録する（要求した取得元で失敗）。
    recordFallbackHistory((typeof streamSourcePref !== 'undefined' ? streamSourcePref : 'auto'), false, videoId);
    throw e;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function initStreamAltBtn(videoId) {
  const btn = document.getElementById('streamAltBtn');
  if (!btn) return;
  btn.addEventListener('click', () => { doStreamAlt(videoId).catch(() => {}); });
}

function fmtTime(s) {
  s = Math.floor(s) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/* v2.33 時間表示・細かい速度・シーク目安・画面保存の純粋関数 */
const TIME_DISPLAY_MODES = ['elapsed', 'remaining', 'finish'];
function normalizeTimeDisplayMode(m) {
  return TIME_DISPLAY_MODES.includes(m) ? m : 'elapsed';
}
function nextTimeDisplayMode(m) {
  const i = TIME_DISPLAY_MODES.indexOf(normalizeTimeDisplayMode(m));
  return TIME_DISPLAY_MODES[(i + 1) % TIME_DISPLAY_MODES.length];
}
function _safeSpeed(s) {
  const v = parseFloat(s);
  return Number.isFinite(v) && v > 0 ? v : 1;
}
function remainingSeconds(cur, dur, speed) {
  const d = parseFloat(dur), c = parseFloat(cur);
  if (!Number.isFinite(d) || d <= 0) return 0;
  const left = Math.max(0, d - (Number.isFinite(c) ? c : 0));
  return left / _safeSpeed(speed);
}
function finishClockText(cur, dur, speed, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const end = new Date(now + remainingSeconds(cur, dur, speed) * 1000);
  const hh = String(end.getHours()).padStart(2, '0');
  const mm = String(end.getMinutes()).padStart(2, '0');
  const sameDay = end.toDateString() === new Date(now).toDateString();
  return (sameDay ? '' : '明日 ') + hh + ':' + mm;
}
function formatTimeDisplay(mode, cur, dur, speed, nowMs, paused) {
  const m = normalizeTimeDisplayMode(mode);
  if (m === 'remaining') {
    return '-' + fmtTime(Math.ceil(remainingSeconds(cur, dur, speed)))
      + ' / ' + fmtTime(dur);
  }
  if (m === 'finish') {
    return fmtTime(cur) + ' · 終了 ' + finishClockText(cur, dur, speed, nowMs)
      + (paused ? '（停止中）' : '');
  }
  return fmtTime(cur) + ' / ' + fmtTime(dur);
}
function timeDisplayTitle(mode) {
  return {
    elapsed: '経過時間／全体（押すと残り時間）',
    remaining: '残り時間（再生速度込み。押すと終了時刻）',
    finish: '終了予定時刻（再生速度込み。押すと経過時間）',
  }[normalizeTimeDisplayMode(mode)];
}
function clampFineSpeed(v) {
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return 1;
  return Math.min(3, Math.max(0.25, Math.round(n * 20) / 20));
}
function formatSpeed(v) {
  const n = clampFineSpeed(v);
  return (Math.round(n * 100) / 100).toString().replace(/0$/, '').replace(/\.$/, '') + 'x';
}
function nearestSpeedStep(speeds, current, dir) {
  const cur = parseFloat(current);
  if (!Array.isArray(speeds) || !speeds.length || !Number.isFinite(cur)) return null;
  if (dir > 0) {
    const hit = speeds.find(s => s > cur + 1e-9);
    return hit === undefined ? null : hit;
  }
  const below = speeds.filter(s => s < cur - 1e-9);
  return below.length ? below[below.length - 1] : null;
}
function seekHoverText(pct, dur) {
  const p = Math.min(1, Math.max(0, parseFloat(pct) || 0));
  const d = parseFloat(dur);
  if (!Number.isFinite(d) || d <= 0) return Math.round(p * 100) + '%';
  return fmtTime(p * d) + ' · ' + Math.round(p * 100) + '%';
}
function screenshotFileName(videoId, cur) {
  const id = /^[A-Za-z0-9_-]{6,20}$/.test(videoId || '') ? videoId : 'video';
  return id + '-' + fmtTime(cur).replace(/:/g, '-') + '.png';
}

function setSliderfill(el) {
  const pct = ((parseFloat(el.value) - parseFloat(el.min)) / (parseFloat(el.max) - parseFloat(el.min)) * 100).toFixed(2) + '%';
  el.style.setProperty('--pct', pct);
}

function initCustomControls() {
  const player      = document.getElementById('videoPlayer');
  const playerWrap  = document.getElementById('playerWrap');
  const vctrls      = document.getElementById('vctrls');
  const vcPlay      = document.getElementById('vcPlay');
  const vcMute      = document.getElementById('vcMute');
  const vcVol       = document.getElementById('vcVol');
  const vcSeek      = document.getElementById('vcSeek');
  const vcBuf       = document.getElementById('vcBuf');
  const vcTime      = document.getElementById('vcTime');
  const vcFs        = document.getElementById('vcFs');
  const vcPip       = document.getElementById('vcPip');
  const vcSkipBack  = document.getElementById('vcSkipBack');
  const vcSkipFwd   = document.getElementById('vcSkipFwd');
  const vcCenterPlay  = document.getElementById('vcCenterPlay');
  const vcCenterIcon  = document.getElementById('vcCenterIcon');
  const vcSpeedWrap   = document.getElementById('vcSpeedWrap');
  const vcSpeedBtn    = document.getElementById('vcSpeedBtn');
  const vcSpeedPanel  = document.getElementById('vcSpeedPanel');
  const vcQualWrap    = document.getElementById('vcQualWrap');
  const vcHQVidWrap   = document.getElementById('vcHQVidWrap');
  const vcHQAudWrap   = document.getElementById('vcHQAudWrap');
  const kbBackdrop    = document.getElementById('kbModalBackdrop');
  const kbClose       = document.getElementById('kbModalClose');

  const IC = {
    play:    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><polygon points="5,3 19,12 5,21"/></svg>`,
    pause:   `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><rect x="6" y="3" width="4" height="18"/><rect x="14" y="3" width="4" height="18"/></svg>`,
    play_lg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="32" height="32"><polygon points="5,3 19,12 5,21"/></svg>`,
    pause_lg:`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="28" height="28"><rect x="6" y="3" width="4" height="18"/><rect x="14" y="3" width="4" height="18"/></svg>`,
    volOn:   `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20"><polygon points="11,5 6,9 2,9 2,15 6,15 11,19"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`,
    volLow:  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20"><polygon points="11,5 6,9 2,9 2,15 6,15 11,19"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`,
    volOff:  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20"><polygon points="11,5 6,9 2,9 2,15 6,15 11,19"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
    fsOn:    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`,
    fsOff:   `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`,
  };

  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];

  function audioEl() {
    return (hqActive && document.getElementById('hqAudio')) || player;
  }

  // ── v2.50 再生速度・音量の動画別／チャンネル別記憶（設定ON時のみ、既定OFF） ──
  // シークレットモード中は読みも書きもしない。初期適用・記憶からの
  // 復元では記録し直さない（_memApplying / _memInitDone で区別）。
  const SPEED_MEMORY_KEY = 'abe_speed_memory_v1';
  const VOLUME_MEMORY_KEY = 'abe_volume_memory_v1';
  let _memApplying = false;
  let _memInitDone = false;
  let _memUserSpeed = false;
  let _memUserVolume = false;
  function _memEnabled(kind) {
    try {
      if (typeof isSecretMode === 'function' && isSecretMode()) return false;
      const s = getSettings();
      return kind === 'speed' ? s.channelSpeedMemory === true
                              : s.channelVolumeMemory === true;
    } catch (_) { return false; }
  }
  function _memChannelId() {
    try {
      return (typeof currentVideoMeta !== 'undefined' && currentVideoMeta)
        ? (currentVideoMeta.authorId || '') : '';
    } catch (_) { return ''; }
  }
  function _memRead(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); }
    catch (_) { return null; }
  }
  function _memWrite(key, store) {
    try { localStorage.setItem(key, JSON.stringify(store)); } catch (_) {}
  }
  function rememberSpeedMemory(speed) {
    if (!_memInitDone || _memApplying || !_memEnabled('speed')) return;
    if (typeof abeSpeedMemorySet !== 'function') return;
    _memWrite(SPEED_MEMORY_KEY, abeSpeedMemorySet(
      _memRead(SPEED_MEMORY_KEY), videoId, _memChannelId(), speed, Date.now()));
  }
  function rememberVolumeMemory() {
    if (!_memInitDone || _memApplying || !_memEnabled('volume')) return;
    if (typeof abeVolumeMemorySet !== 'function') return;
    _memWrite(VOLUME_MEMORY_KEY, abeVolumeMemorySet(
      _memRead(VOLUME_MEMORY_KEY), videoId, _memChannelId(),
      { vol: volState.vol, muted: volState.muted }, Date.now()));
  }
  function applyPlaybackMemory() {
    // 動画情報が取れた時点（チャンネル判明）でも呼ばれる。ユーザーが
    // すでに手で変えた項目は上書きせず、チャンネル分も含めて記録する。
    if (typeof abeSpeedMemoryGet === 'function' && _memEnabled('speed')) {
      if (_memUserSpeed) {
        rememberSpeedMemory(currentSpeed);
      } else {
        const savedSpeed = abeSpeedMemoryGet(
          _memRead(SPEED_MEMORY_KEY), videoId, _memChannelId());
        if (savedSpeed !== null) {
          _memApplying = true;
          try { setSpeed(savedSpeed); } finally { _memApplying = false; }
        }
      }
    }
    if (typeof abeVolumeMemoryGet === 'function' && _memEnabled('volume')) {
      if (_memUserVolume) {
        rememberVolumeMemory();
      } else {
        const savedVol = abeVolumeMemoryGet(
          _memRead(VOLUME_MEMORY_KEY), videoId, _memChannelId());
        if (savedVol) {
          const plan = (typeof abeMuteRestorePlan === 'function')
            ? abeMuteRestorePlan(savedVol, (getSettings().defaultVolume ?? 100) / 100)
            : { vol: savedVol.vol, muted: savedVol.muted };
          _memApplying = true;
          try {
            const ae = audioEl();
            ae.volume = plan.vol;
            ae.muted = plan.muted;
            player.volume = plan.vol;
            player.muted = plan.muted;
            volState.vol = plan.vol;
            volState.muted = plan.muted;
            updateVolUI();
          } finally { _memApplying = false; }
        }
      }
    }
  }
  window.__abeApplyPlaybackMemory = applyPlaybackMemory;

  // ── Show / hide controls ──
  let hideTimer;
  let playerHovered = false;

  function showCtrls() {
    vctrls.classList.add('vctrls-show');
    clearTimeout(hideTimer);
    if (!player.paused) {
      hideTimer = setTimeout(() => {
        if (!player.paused) {
          vctrls.classList.remove('vctrls-show');
          playerWrap.classList.add('ctrls-playing-hidden');
        }
      }, 3000);
    }
  }
  function keepCtrls() {
    vctrls.classList.add('vctrls-show');
    playerWrap.classList.remove('ctrls-playing-hidden');
    clearTimeout(hideTimer);
  }

  playerWrap.addEventListener('mousemove', () => { playerHovered = true; showCtrls(); });
  playerWrap.addEventListener('mouseenter', () => { playerHovered = true; showCtrls(); updateCenterShow(); });
  playerWrap.addEventListener('mouseleave', () => {
    playerHovered = false;
    vcCenterPlay.classList.remove('vctrls-center-show');
    if (!player.paused) {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        vctrls.classList.remove('vctrls-show');
        playerWrap.classList.add('ctrls-playing-hidden');
      }, 800);
    }
  });
  vctrls.addEventListener('mouseenter', keepCtrls);
  vctrls.addEventListener('mousemove', keepCtrls);

  // ── Center play overlay (hover-only) ──
  function updateCenterIcon() {
    vcCenterIcon.innerHTML = player.paused ? IC.play_lg : IC.pause_lg;
  }
  function updateCenterShow() {
    if (!playerHovered || !player.paused) {
      vcCenterPlay.classList.remove('vctrls-center-show');
    } else {
      updateCenterIcon();
      vcCenterPlay.classList.add('vctrls-center-show');
    }
  }
  vcCenterIcon.addEventListener('click', () => {
    if (player.paused) player.play().catch(() => {});
    else player.pause();
  });

  // ── Skip flash indicator ──
  function makeFlash(side, sec) {
    const el = document.createElement('div');
    el.className = `vctrls-skip-flash flash-${side}`;
    el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="22" height="22">${side === 'left'
      ? '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-3.54"/>'
      : '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-.49-3.54"/>'
    }</svg><span>${sec}秒</span>`;
    playerWrap.appendChild(el);
    requestAnimationFrame(() => {
      el.classList.add('flashing');
      el.addEventListener('animationend', () => el.remove(), { once: true });
    });
  }

  // ── Play / Pause ──
  function updatePlayBtn() {
    vcPlay.innerHTML = player.paused ? IC.play : IC.pause;
    vcPlay.setAttribute('aria-label', player.paused ? '再生' : '一時停止');
  }
  player.addEventListener('play', () => {
    updatePlayBtn();
    updateCenterShow();
    showCtrls();
  });
  player.addEventListener('pause', () => {
    updatePlayBtn();
    updateCenterShow();
    keepCtrls();
  });
  vcPlay.addEventListener('click', () => {
    if (player.paused) player.play().catch(() => {});
    else player.pause();
  });
  player.addEventListener('click', (e) => {
    if (e.target === player) vcPlay.click();
  });
  player.addEventListener('dblclick', (e) => {
    if (e.target !== player) return;
    // v2.50 ダブルタップ／ダブルクリック: 左1/3=戻る、右1/3=進む、
    // 中央は従来通り全画面。秒数は設定（5/10/15/30、既定10）。
    const rect = player.getBoundingClientRect();
    const side = (typeof abeDoubleTapSide === 'function')
      ? abeDoubleTapSide(e.clientX - rect.left, rect.width) : null;
    if (!side) { vcFs.click(); return; }
    const sec = (typeof abeDoubleTapSeekSeconds === 'function')
      ? abeDoubleTapSeekSeconds(getSettings().doubleTapSeekSec) : 10;
    doSkip(side === 'left' ? -sec : sec);
  });

  // ── Skip ──
  function doSkip(sec) {
    if (player.duration) {
      player.currentTime = Math.max(0, Math.min(player.duration, player.currentTime + sec));
      const audio = document.getElementById('hqAudio');
      if (hqActive && audio) audio.currentTime = player.currentTime;
    }
    makeFlash(sec < 0 ? 'left' : 'right', Math.abs(sec));
    showCtrls();
  }
  vcSkipBack.addEventListener('click', () => doSkip(-10));
  vcSkipFwd.addEventListener('click',  () => doSkip(10));

  // ── Volume ──
  function updateVolUI() {
    const ae = audioEl();
    const isMuted = ae.muted || ae.volume === 0;
    if (isMuted) vcMute.innerHTML = IC.volOff;
    else if (ae.volume < 0.5) vcMute.innerHTML = IC.volLow;
    else vcMute.innerHTML = IC.volOn;
    const displayVal = isMuted ? 0 : ae.volume;
    vcVol.value = displayVal;
    setSliderfill(vcVol);
  }
  vcMute.addEventListener('click', () => {
    const ae = audioEl();
    const nextMuted = !ae.muted;
    if (!nextMuted && ae.volume === 0) {
      // v2.50 ミュート解除で無音のままにならないよう、覚えている音量
      // （無ければデフォルト音量）へ戻す。
      const plan = (typeof abeMuteRestorePlan === 'function')
        ? abeMuteRestorePlan({ vol: volState.vol, muted: true },
            (getSettings().defaultVolume ?? 100) / 100)
        : { vol: volState.vol > 0 ? volState.vol : 1 };
      ae.volume = plan.vol;
      if (!hqActive) player.volume = plan.vol;
      volState.vol = plan.vol;
    }
    ae.muted = nextMuted;
    if (!hqActive) player.muted = ae.muted;
    volState.muted = ae.muted;
    updateVolUI();
    _memUserVolume = true;
    rememberVolumeMemory();
  });
  vcVol.addEventListener('input', () => {
    const val = parseFloat(vcVol.value);
    const ae = audioEl();
    ae.volume = val;
    ae.muted = val === 0;
    if (!hqActive) { player.volume = val; player.muted = val === 0; }
    // v2.50 音量0（ミュート）でも直前の音量を覚えておき、解除で戻す
    if (val > 0) volState.vol = val;
    volState.muted = val === 0;
    setSliderfill(vcVol);
    updateVolUI();
    _memUserVolume = true;
    rememberVolumeMemory();
  });
  player.addEventListener('volumechange', () => { if (!hqActive) updateVolUI(); });

  player.addEventListener('autoplay-muted', (e) => {
    const ae = audioEl();
    ae.muted = true;
    if (!hqActive) player.muted = true;
    volState.muted = true;
    updateVolUI();
  });

  // ── v2.33 時間表示（経過→残り→終了時刻、押して切替・端末記憶） ──
  let timeDisplayMode = 'elapsed';
  try { timeDisplayMode = normalizeTimeDisplayMode(localStorage.getItem('abe_time_display_mode')); } catch (_) {}
  function renderTime(curOverride) {
    const cur = curOverride === undefined ? player.currentTime : curOverride;
    vcTime.textContent = formatTimeDisplay(
      timeDisplayMode, cur, player.duration, player.playbackRate, Date.now(), player.paused);
    vcTime.title = timeDisplayTitle(timeDisplayMode);
  }
  if (vcTime) {
    vcTime.addEventListener('click', (e) => {
      e.stopPropagation();
      timeDisplayMode = nextTimeDisplayMode(timeDisplayMode);
      try { localStorage.setItem('abe_time_display_mode', timeDisplayMode); } catch (_) {}
      renderTime();
      showCtrls();
    });
  }
  player.addEventListener('pause', () => renderTime());
  player.addEventListener('play', () => renderTime());
  player.addEventListener('ratechange', () => renderTime());

  // ── Seek ──
  let isSeeking = false;
  function updateSeek() {
    if (isSeeking || !player.duration) return;
    const pct = player.currentTime / player.duration;
    vcSeek.value = Math.round(pct * 1000);
    setSliderfill(vcSeek);
    renderTime();
    if (vcBuf && player.buffered.length) {
      const bufEnd = player.buffered.end(player.buffered.length - 1);
      vcBuf.style.width = ((bufEnd / player.duration) * 100).toFixed(2) + '%';
    }
  }
  player.addEventListener('timeupdate', updateSeek);
  player.addEventListener('progress', updateSeek);
  player.addEventListener('loadedmetadata', () => {
    vcSeek.max = 1000;
    updateSeek();
    vctrls.classList.add('vctrls-show');
    showCtrls();
  });
  vcSeek.addEventListener('mousedown', () => { isSeeking = true; });
  vcSeek.addEventListener('input', () => {
    setSliderfill(vcSeek);
    const pct = vcSeek.value / 1000;
    if (player.duration) renderTime(pct * player.duration);
    showSeekTip(pct); // v2.50 ドラッグ中もプレビューを出す
  });
  vcSeek.addEventListener('change', () => {
    isSeeking = false;
    const _tip = document.getElementById('vcSeekTip');
    if (_tip) _tip.hidden = true;
    const pct = vcSeek.value / 1000;
    if (player.duration) {
      player.currentTime = pct * player.duration;
      const audio = document.getElementById('hqAudio');
      if (hqActive && audio) audio.currentTime = player.currentTime;
    }
  });

  // ── v2.33 シークバーのホバー目安（時刻＋％） ──
  const vcSeekTip = document.getElementById('vcSeekTip');
  const vcProgressWrap = document.getElementById('vctrlsProgressWrap');
  function showSeekTip(pct) {
    if (!vcSeekTip) return;
    // v2.50 時刻＋残り時間＋チャプター名（チャプターは取得済みの分だけ）
    vcSeekTip.textContent = (typeof abeSeekPreviewText === 'function')
      ? abeSeekPreviewText(pct, player.duration,
          (typeof _chapters !== 'undefined' ? _chapters : []))
      : seekHoverText(pct, player.duration);
    vcSeekTip.style.left = (Math.min(96, Math.max(4, pct * 100))) + '%';
    vcSeekTip.hidden = false;
  }
  if (vcSeekTip && vcProgressWrap) {
    const moveTip = (e) => {
      const rect = vcSeek.getBoundingClientRect();
      if (!rect.width) return;
      const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      showSeekTip(pct);
    };
    vcProgressWrap.addEventListener('pointermove', moveTip);
    vcProgressWrap.addEventListener('pointerdown', moveTip);
    vcProgressWrap.addEventListener('pointerleave', () => { vcSeekTip.hidden = true; });
  }

  // ── Generic dropdown helper ──
  function initDropdown(wrap) {
    const btn = wrap.querySelector('.vctrls-dd-btn');
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = wrap.classList.contains('dd-open');
      closeAllDropdowns();
      if (!isOpen) wrap.classList.add('dd-open');
    });
  }
  function closeAllDropdowns() {
    document.querySelectorAll('.vctrls-dd-wrap.dd-open').forEach(w => w.classList.remove('dd-open'));
  }
  document.addEventListener('click', closeAllDropdowns);
  vctrls.addEventListener('click', (e) => e.stopPropagation());

  initDropdown(vcSpeedWrap);
  if (vcQualWrap) initDropdown(vcQualWrap);
  if (vcHQVidWrap) initDropdown(vcHQVidWrap);
  if (vcHQAudWrap) initDropdown(vcHQAudWrap);


  // ── Speed ──
  let currentSpeed = 1;
  function setSpeed(s, keepOpen) {
    const v = parseFloat(s);
    // 壊れた保存値（"999" 等）で再生速度が暴走しないよう範囲を絞る。
    if (!Number.isFinite(v) || v < 0.25 || v > 4) return;
    currentSpeed = v;
    player.playbackRate = currentSpeed;
    // src の張り直し（画質切替・リカバリ）で load() が走ると
    // playbackRate は defaultPlaybackRate に戻るため、そちらにも
    // 同じ値を入れて速度表示と実速度が食い違わないようにする。
    player.defaultPlaybackRate = currentSpeed;
    const audio = document.getElementById('hqAudio');
    if (audio) {
      audio.defaultPlaybackRate = currentSpeed;
      if (hqActive) audio.playbackRate = currentSpeed;
    }
    vcSpeedBtn.textContent = formatSpeed(currentSpeed);
    const fine = document.getElementById('vcSpeedFine');
    const fineVal = document.getElementById('vcSpeedFineVal');
    if (fine && document.activeElement !== fine) fine.value = clampFineSpeed(currentSpeed);
    if (fineVal) fineVal.textContent = formatSpeed(currentSpeed);
    vcSpeedPanel.querySelectorAll('.vctrls-dd-opt').forEach(b => {
      b.classList.toggle('active', parseFloat(b.dataset.speed) === currentSpeed);
    });
    if (!keepOpen) vcSpeedWrap.classList.remove('dd-open');
    // v1.4: 最後に使った速度を覚えておき、次に開く動画にも適用する
    try { localStorage.setItem('choco_last_speed', String(currentSpeed)); } catch (_) {}
    if (_memInitDone && !_memApplying) {
      _memUserSpeed = true;
      rememberSpeedMemory(currentSpeed);
    }
  }
  vcSpeedPanel.querySelectorAll('.vctrls-dd-opt').forEach(btn => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); setSpeed(btn.dataset.speed); });
  });
  // v2.33 細かい速度スライダー（0.05刻み、開いたまま調整できる）
  const vcSpeedFine = document.getElementById('vcSpeedFine');
  if (vcSpeedFine) {
    vcSpeedFine.addEventListener('input', (e) => {
      e.stopPropagation();
      setSpeed(clampFineSpeed(vcSpeedFine.value), true);
    });
    vcSpeedFine.addEventListener('click', (e) => e.stopPropagation());
  }

  // Apply settings: default speed + loop + volume
  // 優先順位: 自由度設定 abe_pref_speed（明示的な既定値）→
  // 前回使った速度 → 設定のデフォルト速度。
  // localStorage が読めない環境でも初期化全体が落ちないよう守る。
  const _initSettings = getSettings();
  const _lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const _prefSpeed = parseFloat(_lsGet('abe_pref_speed') || '');
  const _lastSpeed = parseFloat(_lsGet('choco_last_speed') || '');
  if (Number.isFinite(_prefSpeed) && _prefSpeed >= 0.25 && _prefSpeed <= 4) setSpeed(_prefSpeed);
  else if (Number.isFinite(_lastSpeed) && _lastSpeed >= 0.25 && _lastSpeed <= 4) setSpeed(_lastSpeed);
  else if (_initSettings.defaultSpeed !== 1) setSpeed(_initSettings.defaultSpeed);
  player.loop = listParam ? false : !!_initSettings.loop;

  // ── 再生設定アコーディオン + トグル ──
  {
    const PB_OPEN_KEY = 'choco_pb_settings_open';

    // アコーディオン要素
    const pbHeader = document.getElementById('playbackInfoHeader');
    const pbBody   = document.getElementById('playbackInfoBody');
    const pbToggle = document.getElementById('playbackInfoToggle');

    // 開閉状態を localStorage から復元（未設定時はデフォルトで開く）
    let _pbStored = null;
    try { _pbStored = localStorage.getItem(PB_OPEN_KEY); } catch (_) {}
    let pbOpen = _pbStored === null ? true : _pbStored === '1';
    function _pbApplyOpen(open) {
      pbOpen = open;
      if (pbBody)   { if (open) pbBody.removeAttribute('hidden'); else pbBody.setAttribute('hidden', ''); }
      if (pbToggle)  pbToggle.textContent = open ? '－' : '＋';
      if (pbHeader)  pbHeader.setAttribute('aria-expanded', open ? 'true' : 'false');
      try { localStorage.setItem(PB_OPEN_KEY, open ? '1' : '0'); } catch (_) {}
    }
    _pbApplyOpen(pbOpen);

    if (pbHeader) pbHeader.addEventListener('click', () => _pbApplyOpen(!pbOpen));

    // スイッチ状態ヘルパー
    function _pbSetState(btn, checked) {
      if (!btn) return;
      btn.setAttribute('aria-checked', checked ? 'true' : 'false');
      btn.setAttribute('data-state', checked ? 'checked' : 'unchecked');
      const thumb = btn.querySelector('.switch-thumb');
      if (thumb) thumb.setAttribute('data-state', checked ? 'checked' : 'unchecked');
    }

    const pbLoop        = document.getElementById('pbLoopToggle');
    const pbAutoplay    = document.getElementById('pbAutoplayToggle');
    const pbSavePos     = document.getElementById('pbSavePositionToggle');
    const pbAutoNext    = document.getElementById('pbAutoNextToggle');
    const pbLoopRow     = document.getElementById('pbLoopRow');
    const pbAutoNextRow = document.getElementById('pbAutoNextRow');

    // 初期値を反映
    const _ps = getSettings();
    _pbSetState(pbLoop,     !listParam && !!_ps.loop);
    _pbSetState(pbAutoplay, _ps.autoplay !== false);
    _pbSetState(pbSavePos,  !!_ps.savePosition);
    _pbSetState(pbAutoNext, !!_ps.autoplayNext);
    // v2.02 自動送りフィルタの初期値と保存
    const pbAutoNextMaxMin = document.getElementById('pbAutoNextMaxMin');
    const pbAutoNextSkipRecent = document.getElementById('pbAutoNextSkipRecentToggle');
    if (pbAutoNextMaxMin) {
      pbAutoNextMaxMin.value = String(Number(_ps.autoNextMaxMin) || 0);
      pbAutoNextMaxMin.addEventListener('change', () => {
        _pbPersist({ autoNextMaxMin: Number(pbAutoNextMaxMin.value) || 0 });
      });
    }
    if (pbAutoNextSkipRecent) {
      _pbSetState(pbAutoNextSkipRecent, !!_ps.autoNextSkipRecent);
      pbAutoNextSkipRecent.addEventListener('click', () => {
        const next = pbAutoNextSkipRecent.getAttribute('data-state') !== 'checked';
        _pbSetState(pbAutoNextSkipRecent, next);
        _pbPersist({ autoNextSkipRecent: next });
      });
    }

    // プレイリスト中はループ・次へ自動を無効表示
    if (listParam) {
      if (pbLoopRow)     pbLoopRow.classList.add('disabled');
      if (pbAutoNextRow) pbAutoNextRow.classList.add('disabled');
    }

    // 設定保存ヘルパー
    function _pbPersist(updates) {
      saveSettings(Object.assign({}, getSettings(), updates));
    }

    // ループトグル
    if (pbLoop) pbLoop.addEventListener('click', () => {
      if (listParam) return;
      const next = pbLoop.getAttribute('data-state') !== 'checked';
      _pbSetState(pbLoop, next);
      player.loop = next;
      if (next) {
        _pbSetState(pbAutoNext, false);
        _pbPersist({ loop: true, autoplayNext: false });
      } else {
        _pbPersist({ loop: false });
      }
    });

    // 自動再生トグル
    if (pbAutoplay) pbAutoplay.addEventListener('click', () => {
      const next = pbAutoplay.getAttribute('data-state') !== 'checked';
      _pbSetState(pbAutoplay, next);
      _pbPersist({ autoplay: next });
    });

    // 位置保存トグル
    if (pbSavePos) pbSavePos.addEventListener('click', () => {
      const next = pbSavePos.getAttribute('data-state') !== 'checked';
      _pbSetState(pbSavePos, next);
      _pbPersist({ savePosition: next });
    });

    // 次へ自動トグル
    if (pbAutoNext) pbAutoNext.addEventListener('click', () => {
      if (listParam) return;
      const next = pbAutoNext.getAttribute('data-state') !== 'checked';
      _pbSetState(pbAutoNext, next);
      if (next) {
        _pbSetState(pbLoop, false);
        player.loop = false;
        _pbPersist({ autoplayNext: true, loop: false });
      } else {
        _pbPersist({ autoplayNext: false });
      }
    });
  }

  // ── 再生区間 (clip range) ──
  {
    const clipStartInput  = document.getElementById('clipStartInput');
    const clipEndInput    = document.getElementById('clipEndInput');
    const clipStartError  = document.getElementById('clipStartError');
    const clipEndError    = document.getElementById('clipEndError');
    const clipApplyBtn    = document.getElementById('clipApplyBtn');
    const clipClearBtn    = document.getElementById('clipClearBtn');
    const clipActiveLabel = document.getElementById('clipActiveLabel');

    function _clipUpdateActive() {
      if (!clipActiveLabel) return;
      if (_clipStartSec >= 0 || _clipEndSec >= 0) {
        const parts = [];
        if (_clipStartSec >= 0) parts.push('開始:' + _clipStartSec + 's');
        if (_clipEndSec >= 0)   parts.push('終了:' + _clipEndSec + 's');
        clipActiveLabel.textContent = '✓ ' + parts.join(' / ');
        clipActiveLabel.removeAttribute('hidden');
        if (clipClearBtn) clipClearBtn.removeAttribute('hidden');
      } else {
        clipActiveLabel.setAttribute('hidden', '');
        if (clipClearBtn) clipClearBtn.setAttribute('hidden', '');
      }
    }

    function _validateClipInputs() {
      let valid = true;
      if (clipStartInput && clipStartError) {
        const v = parseTimeSec(clipStartInput.value);
        const hasErr = clipStartInput.value !== '' && v < 0;
        if (hasErr) { clipStartError.removeAttribute('hidden'); valid = false; }
        else           clipStartError.setAttribute('hidden', '');
      }
      if (clipEndInput && clipEndError) {
        const v = parseTimeSec(clipEndInput.value);
        const hasErr = clipEndInput.value !== '' && v < 0;
        if (hasErr) { clipEndError.removeAttribute('hidden'); valid = false; }
        else           clipEndError.setAttribute('hidden', '');
      }
      return valid;
    }

    if (clipStartInput) clipStartInput.addEventListener('input', _validateClipInputs);
    if (clipEndInput)   clipEndInput.addEventListener('input',   _validateClipInputs);

    if (clipApplyBtn) clipApplyBtn.addEventListener('click', () => {
      if (!_validateClipInputs()) return;
      _clipStartSec = clipStartInput ? parseTimeSec(clipStartInput.value) : -1;
      _clipEndSec   = clipEndInput   ? parseTimeSec(clipEndInput.value)   : -1;
      const seekSec = _clipStartSec >= 0 ? _clipStartSec : 0;

      if (!player.hidden) {
        // ネイティブプレイヤー
        player.currentTime = seekSec;
        if (getSettings().autoplay) player.play().catch(() => {});
      }
      _clipUpdateActive();
    });

    if (clipClearBtn) clipClearBtn.addEventListener('click', () => {
      _clipStartSec = -1;
      _clipEndSec   = -1;
      if (clipStartInput) clipStartInput.value = '';
      if (clipEndInput)   clipEndInput.value   = '';
      if (clipStartError) clipStartError.setAttribute('hidden', '');
      if (clipEndError)   clipEndError.setAttribute('hidden', '');
      _clipUpdateActive();
    });

    // ネイティブプレイヤー: timeupdate で終了位置チェック
    player.addEventListener('timeupdate', function _clipTimeUpdate() {
      if (_clipEndSec >= 0 && player.currentTime >= _clipEndSec) {
        const _s = getSettings();
        const restartSec = _clipStartSec >= 0 ? _clipStartSec : 0;
        if (_s.loop && !player.loop) {
          // ループ設定ON・HTMLループOFF時はJS制御でループ
          player.currentTime = restartSec;
          player.play().catch(() => {});
        } else if (!_s.loop) {
          player.pause();
          player.currentTime = _clipEndSec;
        }
      }
    });
  }

  {
    const initVol = Math.max(0, Math.min(1, (_initSettings.defaultVolume ?? 100) / 100));
    const ae = audioEl();
    ae.volume = initVol;
    ae.muted = initVol === 0;
    player.volume = initVol;
    player.muted = initVol === 0;
    volState.vol = initVol;
    volState.muted = initVol === 0;
    vcVol.value = initVol;
    setSliderfill(vcVol);
    updateVolUI();
  }
  // v2.50 初期適用が終わってから記憶を有効化し、動画別の記録を適用
  // （チャンネル別は動画情報取得後に __abeApplyPlaybackMemory で適用）
  _memInitDone = true;
  applyPlaybackMemory();

  // ── Fullscreen ──
  // v1.41: 全画面ボタンが効くようにする。
  // 原因：iPhone Safari には Element.requestFullscreen が無く、
  // 従来の `playerWrap.requestFullscreen().catch(...)` は同期で
  // TypeError を投げて何も起きなかった。
  // 対策：requestFullscreen（ベンダ接頭辞つきも）があればそれを使い、
  // 無ければ video 要素の webkitEnterFullscreen（iOS）を使う。
  function requestPlayerFullscreen() {
    if (document.fullscreenElement) {
      try {
        const p = document.exitFullscreen && document.exitFullscreen();
        if (p && p.catch) p.catch(() => {});
      } catch (_) {}
      return;
    }
    const req = playerWrap.requestFullscreen
      || playerWrap.webkitRequestFullscreen
      || playerWrap.mozRequestFullScreen
      || playerWrap.msRequestFullscreen;
    if (req) {
      try {
        const r = req.call(playerWrap);
        if (r && r.catch) r.catch(() => {});
      } catch (_) {}
      return;
    }
    // iOS Safari（iPhone）：video 要素の専用APIで全画面にする。
    if (player && !player.hidden && player.webkitEnterFullscreen) {
      try { player.webkitEnterFullscreen(); } catch (_) {}
      return;
    }
  }
  function updateFsBtn() {
    vcFs.innerHTML = document.fullscreenElement ? IC.fsOff : IC.fsOn;
  }
  vcFs.addEventListener('click', requestPlayerFullscreen);
  document.addEventListener('fullscreenchange', () => {
    updateFsBtn();
    if (document.fullscreenElement) showCtrls();
  });

  // ── Theater mode ──
  function toggleTheater() {
    document.body.classList.toggle('theater-mode');
  }

  // ── Picture-in-Picture ──
  function togglePiP() {
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => {});
    } else if (player && !player.hidden) {
      player.requestPictureInPicture().catch(() => {});
    }
  }
  // v1.33: プレイヤー右下の PiP ボタン（キーボード P と同じ動作）。
  // 対応していないブラウザではボタンを出さない。
  if (vcPip) {
    if (!document.pictureInPictureEnabled) {
      vcPip.hidden = true;
    } else {
      vcPip.addEventListener('click', togglePiP);
      document.addEventListener('enterpictureinpicture', () => vcPip.classList.add('vctrls-btn-active'));
      document.addEventListener('leavepictureinpicture', () => vcPip.classList.remove('vctrls-btn-active'));
    }
  }

  // ── v2.33 画面保存（配信元が許す場合のみ。不可なら理由を表示） ──
  function showShotMsg(text) {
    let el = document.getElementById('vcShotMsg');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vcShotMsg';
      el.className = 'vc-shot-msg';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      playerWrap.appendChild(el);
    }
    el.textContent = text;
    el.hidden = false;
    clearTimeout(showShotMsg._t);
    showShotMsg._t = setTimeout(() => { el.hidden = true; }, 3500);
  }
  function captureScreenshot() {
    if (!player.videoWidth || !player.videoHeight) {
      showShotMsg('まだ映像が読み込まれていないため保存できません');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = player.videoWidth;
      canvas.height = player.videoHeight;
      canvas.getContext('2d').drawImage(player, 0, 0);
      canvas.toBlob((blob) => {
        if (!blob) { showShotMsg('画面を保存できませんでした'); return; }
        const vid = (() => { try { return new URLSearchParams(location.search).get('v') || ''; } catch (_) { return ''; } })();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = screenshotFileName(vid, player.currentTime);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        showShotMsg('画面を保存しました');
      }, 'image/png');
    } catch (_) {
      showShotMsg('この配信元ではブラウザの制限で画面保存できません');
    }
  }
  const vcShotBtn = document.getElementById('vcShot');
  if (vcShotBtn) vcShotBtn.addEventListener('click', (e) => { e.stopPropagation(); captureScreenshot(); });

  // ── Shortcut help modal ──
  function showKbModal() {
    if (!kbBackdrop) return;
    if (typeof window.abeOpenDialog === 'function') {
      window.abeOpenDialog(kbBackdrop, {
        initialFocus: document.getElementById('kbShortcutSearch')
      });
    } else kbBackdrop.removeAttribute('hidden');
  }
  function hideKbModal() {
    if (!kbBackdrop) return;
    if (typeof window.abeCloseDialog === 'function') window.abeCloseDialog(kbBackdrop);
    else kbBackdrop.setAttribute('hidden', '');
  }
  const vcKbBtn = document.getElementById('vcKbBtn');
  if (vcKbBtn) vcKbBtn.addEventListener('click', showKbModal);
  if (kbClose) kbClose.addEventListener('click', hideKbModal);
  if (kbBackdrop) kbBackdrop.addEventListener('click', (e) => {
    if (e.target === kbBackdrop) hideKbModal();
  });

  // ── Tool panel ──
  function buildPcToolPanel() {
    const panel = document.getElementById('pcToolPanel');
    if (!panel) return;
    panel.innerHTML = '';
    const streamActive = !player.hidden;
    const sections = [
      {
        heading: '再生',
        items: [
          { keys: 'Space / K', label: '再生 / 一時停止', stream: false, fn: () => {
            vcPlay.click();
          }},
          { keys: '← / J',     label: '5秒戻る',  stream: false, fn: () => {
            doSkip(-5);
          }},
          { keys: '→ / L',     label: '5秒進む',  stream: false, fn: () => {
            doSkip(5);
          }},
          { keys: 'Shift+←/J', label: '10秒戻る', stream: false, fn: () => {
            doSkip(-10);
          }},
          { keys: 'Shift+→/L', label: '10秒進む', stream: false, fn: () => {
            doSkip(10);
          }},
        ],
      },
      {
        heading: '音量',
        items: [
          { keys: '↑', label: '音量を上げる', stream: false, fn: () => {
            vcVol.value = Math.min(1, parseFloat(vcVol.value) + 0.1).toFixed(2); vcVol.dispatchEvent(new Event('input')); showCtrls();
          }},
          { keys: '↓', label: '音量を下げる', stream: false, fn: () => {
            vcVol.value = Math.max(0, parseFloat(vcVol.value) - 0.1).toFixed(2); vcVol.dispatchEvent(new Event('input')); showCtrls();
          }},
          { keys: 'M', label: 'ミュート切替', stream: false, fn: () => {
            vcMute.click();
          }},
        ],
      },
      {
        heading: '画面',
        items: [
          { keys: 'F', label: 'フルスクリーン',           stream: true,  fn: () => vcFs.click() },
          { keys: 'T', label: 'シアターモード',           stream: false, fn: () => toggleTheater() },
          { keys: 'P', label: 'ピクチャーインピクチャー', stream: true,  fn: () => togglePiP() },
          { keys: 'S', label: '画面を保存（PNG）',        stream: true,  fn: () => captureScreenshot() },
        ],
      },
      {
        heading: 'フレーム・速度',
        items: [
          { keys: ',', label: '1フレーム戻る',   stream: true,  fn: () => { player.pause(); player.currentTime = Math.max(0, player.currentTime - FPS); } },
          { keys: '.', label: '1フレーム進む',   stream: true,  fn: () => { player.pause(); player.currentTime = Math.min(player.duration || 0, player.currentTime + FPS); } },
          { keys: '<', label: '再生速度を下げる', stream: false, fn: () => {
            const n2 = nearestSpeedStep(SPEEDS, currentSpeed, -1); if (n2 !== null) setSpeed(n2);
          }},
          { keys: '>', label: '再生速度を上げる', stream: false, fn: () => {
            const n2 = nearestSpeedStep(SPEEDS, currentSpeed, 1); if (n2 !== null) setSpeed(n2);
          }},
        ],
      },
      {
        heading: 'ジャンプ (0〜9)',
        grid: true,
        items: Array.from({ length: 10 }, (_, n) => ({
          keys: String(n),
          label: `${n * 10}%`,
          stream: false,
          fn: () => {
            if (player.duration) { player.currentTime = player.duration * (n / 10); showCtrls(); }
          },
        })),
      },
    ];
    sections.forEach((sec, si) => {
      if (si > 0) { const d = document.createElement('div'); d.className = 'pc-tool-divider'; panel.appendChild(d); }
      const h = document.createElement('div');
      h.className = 'pc-tool-heading';
      h.textContent = sec.heading;
      panel.appendChild(h);
      if (sec.grid) {
        const grid = document.createElement('div');
        grid.className = 'pc-tool-grid';
        sec.items.forEach(item => {
          const avail = !item.stream || streamActive;
          const btn = document.createElement('button');
          btn.className = 'pc-tool-grid-btn';
          btn.disabled = !avail;
          btn.title = item.label;
          const kbd = document.createElement('kbd'); kbd.className = 'pc-tool-key'; kbd.textContent = item.keys;
          const lbl = document.createElement('span'); lbl.textContent = item.label;
          btn.appendChild(kbd); btn.appendChild(lbl);
          if (avail) btn.addEventListener('click', () => { closePcToolPanel(); item.fn(); });
          grid.appendChild(btn);
        });
        panel.appendChild(grid);
      } else {
        sec.items.forEach(item => {
          const avail = !item.stream || streamActive;
          const btn = document.createElement('button');
          btn.className = 'pc-tool-item';
          btn.disabled = !avail;
          const kbd = document.createElement('kbd'); kbd.className = 'pc-tool-key'; kbd.textContent = item.keys;
          const lbl = document.createElement('span'); lbl.textContent = item.label;
          btn.appendChild(kbd); btn.appendChild(lbl);
          if (avail) btn.addEventListener('click', () => { closePcToolPanel(); item.fn(); });
          panel.appendChild(btn);
        });
      }
    });
  }
  function openPcToolPanel() {
    buildPcToolPanel();
    const panel = document.getElementById('pcToolPanel');
    if (panel) panel.hidden = false;
    document.getElementById('pcToolBtn')?.classList.add('active');
  }
  function closePcToolPanel() {
    const panel = document.getElementById('pcToolPanel');
    if (panel) panel.hidden = true;
    document.getElementById('pcToolBtn')?.classList.remove('active');
  }
  const pcToolBtn = document.getElementById('pcToolBtn');
  if (pcToolBtn) {
    pcToolBtn.addEventListener('click', e => {
      e.stopPropagation();
      const panel = document.getElementById('pcToolPanel');
      if (!panel || panel.hidden) openPcToolPanel(); else closePcToolPanel();
    });
    document.addEventListener('click', e => {
      const wrap = document.getElementById('pcToolWrap');
      if (wrap && !wrap.contains(e.target)) closePcToolPanel();
    });
  }

  // ── Keyboard shortcuts ──
  const FPS = 1 / 30;
  document.addEventListener('keydown', (e) => {
    if (['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)) return;
    if (e.target.isContentEditable) return;
    if (kbBackdrop && !kbBackdrop.hidden) {
      if (e.key === 'Escape' || e.key === '?') { hideKbModal(); e.preventDefault(); }
      return;
    }
    if (e.key === 't' || e.key === 'T') { toggleTheater(); return; }

    if (player.hidden) return;

    // ── ストリーム / HQ モード: 直接制御 ──
    switch (e.key) {
      case ' ': case 'k': case 'K':
        e.preventDefault();
        vcPlay.click();
        break;
      case 'ArrowLeft': case 'j': case 'J':
        e.preventDefault();
        doSkip(e.shiftKey ? -10 : -5);
        break;
      case 'ArrowRight': case 'l': case 'L':
        e.preventDefault();
        doSkip(e.shiftKey ? 10 : 5);
        break;
      case 'ArrowUp':
        e.preventDefault();
        vcVol.value = Math.min(1, parseFloat(vcVol.value) + 0.1).toFixed(2);
        vcVol.dispatchEvent(new Event('input'));
        showCtrls();
        break;
      case 'ArrowDown':
        e.preventDefault();
        vcVol.value = Math.max(0, parseFloat(vcVol.value) - 0.1).toFixed(2);
        vcVol.dispatchEvent(new Event('input'));
        showCtrls();
        break;
      case 'm': case 'M':
        vcMute.click();
        showCtrls();
        break;
      case 'f': case 'F':
        vcFs.click();
        break;
      case 'p': case 'P':
        togglePiP();
        break;
      case 's': case 'S':
        captureScreenshot();
        showCtrls();
        break;
      case ',':
        e.preventDefault();
        player.pause();
        player.currentTime = Math.max(0, player.currentTime - FPS);
        break;
      case '.':
        e.preventDefault();
        player.pause();
        player.currentTime = Math.min(player.duration || 0, player.currentTime + FPS);
        break;
      case '<':
        e.preventDefault();
        { const n = nearestSpeedStep(SPEEDS, currentSpeed, -1); if (n !== null) setSpeed(n); }
        break;
      case '>':
        e.preventDefault();
        { const n = nearestSpeedStep(SPEEDS, currentSpeed, 1); if (n !== null) setSpeed(n); }
        break;
      case '?':
        e.preventDefault();
        showKbModal();
        break;
      default:
        if (e.key >= '0' && e.key <= '9' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
          const pct = parseInt(e.key) / 10;
          if (player.duration) {
            player.currentTime = player.duration * pct;
            const audio = document.getElementById('hqAudio');
            if (hqActive && audio) audio.currentTime = player.currentTime;
          }
          showCtrls();
        }
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Escape' && kbBackdrop && !kbBackdrop.hidden) hideKbModal();
  });

  // ── Init ──
  updatePlayBtn();
  updateVolUI();
  updateFsBtn();
  updateCenterIcon();
  setSliderfill(vcVol);
  setSliderfill(vcSeek);
}

function initNarrowSidebar() {
  const btn = document.getElementById('sidebarNarrowToggleBtn');
  const fab = document.getElementById('sidebarFab');
  if (!btn) return;
  const STORAGE_KEY = 'chocotube_sidebar_narrow';

  function updateState(hidden) {
    if (hidden) {
      document.body.classList.add('sidebar-narrow-hidden');
      btn.textContent = '▶ 表示';
      if (fab) fab.hidden = false;
    } else {
      document.body.classList.remove('sidebar-narrow-hidden');
      btn.textContent = '◀ 隠す';
      if (fab) fab.hidden = true;
    }
    try { localStorage.setItem(STORAGE_KEY, hidden ? 'hidden' : 'shown'); } catch {}
  }

  let saved = '';
  try { saved = localStorage.getItem(STORAGE_KEY) || ''; } catch {}
  updateState(saved === 'hidden');

  btn.addEventListener('click', () => {
    updateState(!document.body.classList.contains('sidebar-narrow-hidden'));
  });

  if (fab) {
    fab.addEventListener('click', () => updateState(false));
  }
}

async function initWatch(videoId) {
  const relatedList = document.getElementById('relatedList');
  for (let i = 0; i < 8; i++) relatedList.appendChild(createRelatedSkeleton());

  const player = document.getElementById('videoPlayer');
  player.poster = getThumbnailUrl(videoId);

  // v1.47: ストリーム取得を UI 初期化より先に開始する。取得関数
  // （fetchBestStream 一式）は DOM に依存しないため、初期化の同期処理が
  // 終わるのを待たずにネットワーク待ちを裏で進められる。結果の適用
  // （setupPlayer 等）は従来通り下の try ブロックで await して行う。
  // 世代カウンタ（_reloadGen）の加算もこの同期ブロック内で終わるため、
  // 取得側が世代を読むタイミングは従来と変わらない。
  const _streamPromise = withRetryOrReload(videoId, () => fetchBestStream(videoId), { maxAttemptsBeforeReload: 2, maxAutoReloads: 0 });
  // await するまでの間に拒否が「未処理の Promise 拒否」として報告
  // されないようにするための空ハンドラ。実際のエラー処理は await 側。
  _streamPromise.catch(() => {});

  initModeBar(videoId);
  initCustomControls();
  initNarrowSidebar();
  initPlaybackSettingsPanel();
  if (typeof initSleepTimer === 'function') initSleepTimer();
  if (typeof initMobileGestures === 'function') initMobileGestures();
  initComments(videoId);
  if (listParam) initPlaylistPanel(listParam, indexParam);

  let _homeVideoQueue = null;
  let _homeVideoQueueIdx = -1;
  if (!listParam) {
    try {
      const raw = sessionStorage.getItem('chHomeVideoQueue');
      if (raw) {
        const ids = JSON.parse(raw);
        if (Array.isArray(ids) && ids.length > 1) {
          const idx = ids.indexOf(videoId);
          if (idx >= 0) {
            _homeVideoQueue = ids;
            _homeVideoQueueIdx = idx;
          } else {
            sessionStorage.removeItem('chHomeVideoQueue');
          }
        }
      }
    } catch (_) {}
  }

  document.getElementById('reloadAllBtn').addEventListener('click', () => reloadAll(videoId));

  // 初期ロードの世代を記録（ソース切替で無効化される）
  const _initLoadGen = ++_reloadGen;
  const _genOk = () => _initLoadGen === _reloadGen;

  // 動画情報取得：成功 or 最大リトライまで独立して送り続ける（ストリームをブロックしない）
  // v2 Step 6（8.2）：まず Cloudflare Worker の KV キャッシュへ聞き、ダメなら
  // 従来通り Render へ聞く。Worker が 24 時間キャッシュするため、同じ動画を
  // 繰り返し開くときの Render への問い合わせが減る。
  // v1.14：帯域モードで取り方を変える。節約は Worker のキャッシュだけ
  // （Render へ直接聞かない）。緩和は Render から直接（最新・最速）。
  // 通常は Worker 優先、ダメなら Render（今まで通り）。
  let _siteModePromise = null;
  const _getSiteMode = () => {
    if (!_siteModePromise) {
      _siteModePromise = (async () => {
        try {
          const r = await fetch('/api/site-settings', { signal: AbortSignal.timeout(5000) });
          if (r.ok) {
            const d = await r.json();
            return d.bandwidth_mode || 'normal';
          }
        } catch {}
        return 'normal';
      })();
    }
    return _siteModePromise;
  };
  const _fetchVideoinfo = async (id) => {
    const mode = await _getSiteMode();
    if (mode === 'relaxed') {
      return fetch(`/api/videoinfo/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(20000) });
    }
    try {
      const wr = await fetch(`https://abe.abehiroshi-cheap.workers.dev/api/cache/videoinfo/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10000) });
      if (wr.ok) return wr;
    } catch {}
    if (mode === 'limited') throw new Error('videoinfo unavailable in limited mode');
    return fetch(`/api/videoinfo/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(20000) });
  };
  const _infoPromise = (async () => {
    // v1.64: サーバー側で先取りした動画情報があればそれを使い、
    // クライアント側の取得（最大10回リトライ）を省く。
    const serverInfo = (typeof window !== 'undefined' && window.__SERVER_VIDEOINFO__) || null;
    if (serverInfo && serverInfo.title) return serverInfo;
    const maxRetries = 10;
    for (let i = 0; i < maxRetries; i++) {
      if (!_genOk()) return null;
      try {
        const r = await _fetchVideoinfo(videoId);
        if (r.ok) return r.json();
      } catch {}
      if (i < maxRetries - 1)
        await new Promise(res => setTimeout(res, Math.min(1500 * Math.pow(1.5, i), 15000)));
    }
    return null;
  })();

  // ストリーム取得：成功したらすぐ再生開始
  // （取得自体は initWatch 冒頭で先行開始済み。ここでは結果を待つ）
  try {
    const streamResult = await _streamPromise;
    if (!_genOk()) return;

    const { data: streamData, instanceUrl } = streamResult;

    const invInstance = instanceUrl || streamData._invidious_instance || null;
    streamExcludeList = invInstance ? [invInstance] : [];
    cachedInvInstance = invInstance;
    streamAltBarReady = true;
    initStreamAltBtn(videoId);

    // Only show stream-specific UI if stream mode is currently active
    const isStreamModeActive = document.getElementById('modeStream').classList.contains('active');
    if (isStreamModeActive) {
      document.getElementById('streamAltBtn').removeAttribute('hidden');
      setInstanceLabel(invInstance);
    }
    setHQInstanceLabel(invInstance);

    setupPlayer(streamData, videoId, instanceUrl);

    // ── 再生位置の復元と保存 ──
    {
      const _posPlayer = document.getElementById('videoPlayer');
      const _tParam = typeof parseStartTimeParam === 'function'
        ? parseStartTimeParam(location.search) : 0;
      const _savedPos = _tParam > 0 ? _tParam : getSavedPosition(videoId);
      if ((_tParam > 0 || getSettings().savePosition) && _savedPos > 5) {
        _posPlayer.addEventListener('canplay', () => {
          if (_posPlayer.currentTime < 1) _posPlayer.currentTime = _savedPos;
        }, { once: true });
      }
      let _lastPosSave = 0;
      _posPlayer.addEventListener('timeupdate', () => {
        if (!getSettings().savePosition) return;
        const now = Date.now();
        if (now - _lastPosSave < 5000) return;
        _lastPosSave = now;
        const t = _posPlayer.currentTime;
        const dur = _posPlayer.duration;
        if (t > 5) {
          const durKnown = dur && isFinite(dur);
          if (!durKnown || t < dur - 5) {
            savePosition(videoId, t);
          } else {
            clearSavedPosition(videoId);
          }
        }
      });
      _posPlayer.addEventListener('ended', () => clearSavedPosition(videoId), { once: true });
    }

    updatePbsetPanel();

    // 動画情報が取れたら UI を更新（ストリーム再生とは非同期）
    let _related = [];
    _infoPromise.then(metaData => {
      if (!_genOk()) return;
      if (metaData) {
        renderVideoInfo(metaData, videoId);
        _related = metaData.recommendedVideos || [];
        _relatedVideos = _related;
        renderRelated(_related);
      } else {
        document.getElementById('infoSkeleton').hidden = true;
        document.getElementById('videoInfo').removeAttribute('hidden');
        document.getElementById('watchTitle').textContent = '情報を取得できませんでした';
        renderRelated([]);
      }
    });

    // Autoplay next (settings) — skip if in playlist/mix context
    if (!listParam) {
      const _player = document.getElementById('videoPlayer');
      _player.addEventListener('ended', () => {
        if (window.__abeSleepEndArmed) return; // v2.50 スリープ「動画終了時」
        const _currentSettings = getSettings();
        if (_player.loop) return;
        // v2.25: 明示的に積んだ再生キューが最優先（自動再生OFFでも進む）
        if (typeof takeNextFromPlayQueue === 'function') {
          const _queued = takeNextFromPlayQueue(videoId);
          if (_queued) {
            sessionStorage.removeItem('chHomeVideoQueue');
            window.location.href = `/watch?v=${encodeURIComponent(_queued.videoId)}`;
            return;
          }
        }
        if (!_currentSettings.autoplayNext) return;
        if (_homeVideoQueue && _homeVideoQueueIdx >= 0 && _homeVideoQueueIdx < _homeVideoQueue.length - 1) {
          window.location.href = `/watch?v=${encodeURIComponent(_homeVideoQueue[_homeVideoQueueIdx + 1])}`;
        } else if (_related.length > 0) {
          // v2.02: 長さ上限・直近3件除外を適用（既定では従来どおり先頭）
          const _recentIds = (typeof getHistory === 'function')
            ? getHistory().map(h => h && h.videoId).filter(Boolean) : [];
          const _next = pickAutoNext(_related, _currentSettings, _recentIds, videoId);
          if (_next) {
            sessionStorage.removeItem('chHomeVideoQueue');
            window.location.href = `/watch?v=${encodeURIComponent(_next.videoId)}`;
          }
        }
      });
    }

  } catch (e) {
    console.error(e);
    showWatchError('動画情報の取得に失敗しました。しばらく経ってから再試行してください。', false);
  }

  initTranscript(videoId);
}
