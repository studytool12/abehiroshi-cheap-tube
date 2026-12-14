const COUNTRIES = [
  { code: 'DZ', name: 'アルジェリア' },
  { code: 'AR', name: 'アルゼンチン' },
  { code: 'AU', name: 'オーストラリア' },
  { code: 'AT', name: 'オーストリア' },
  { code: 'AZ', name: 'アゼルバイジャン' },
  { code: 'BH', name: 'バーレーン' },
  { code: 'BD', name: 'バングラデシュ' },
  { code: 'BY', name: 'ベラルーシ' },
  { code: 'BE', name: 'ベルギー' },
  { code: 'BO', name: 'ボリビア' },
  { code: 'BA', name: 'ボスニア・ヘルツェゴビナ' },
  { code: 'BR', name: 'ブラジル' },
  { code: 'BG', name: 'ブルガリア' },
  { code: 'CA', name: 'カナダ' },
  { code: 'CL', name: 'チリ' },
  { code: 'CO', name: 'コロンビア' },
  { code: 'CR', name: 'コスタリカ' },
  { code: 'HR', name: 'クロアチア' },
  { code: 'CY', name: 'キプロス' },
  { code: 'CZ', name: 'チェコ' },
  { code: 'DK', name: 'デンマーク' },
  { code: 'DO', name: 'ドミニカ共和国' },
  { code: 'EC', name: 'エクアドル' },
  { code: 'EG', name: 'エジプト' },
  { code: 'SV', name: 'エルサルバドル' },
  { code: 'EE', name: 'エストニア' },
  { code: 'ET', name: 'エチオピア' },
  { code: 'FI', name: 'フィンランド' },
  { code: 'FR', name: 'フランス' },
  { code: 'GE', name: 'ジョージア' },
  { code: 'DE', name: 'ドイツ' },
  { code: 'GH', name: 'ガーナ' },
  { code: 'GR', name: 'ギリシャ' },
  { code: 'GT', name: 'グアテマラ' },
  { code: 'HN', name: 'ホンジュラス' },
  { code: 'HK', name: '香港' },
  { code: 'HU', name: 'ハンガリー' },
  { code: 'IN', name: 'インド' },
  { code: 'ID', name: 'インドネシア' },
  { code: 'IQ', name: 'イラク' },
  { code: 'IE', name: 'アイルランド' },
  { code: 'IL', name: 'イスラエル' },
  { code: 'IT', name: 'イタリア' },
  { code: 'JM', name: 'ジャマイカ' },
  { code: 'JP', name: '日本' },
  { code: 'JO', name: 'ヨルダン' },
  { code: 'KZ', name: 'カザフスタン' },
  { code: 'KE', name: 'ケニア' },
  { code: 'KW', name: 'クウェート' },
  { code: 'LA', name: 'ラオス' },
  { code: 'LV', name: 'ラトビア' },
  { code: 'LB', name: 'レバノン' },
  { code: 'LY', name: 'リビア' },
  { code: 'LT', name: 'リトアニア' },
  { code: 'LU', name: 'ルクセンブルク' },
  { code: 'MY', name: 'マレーシア' },
  { code: 'MT', name: 'マルタ' },
  { code: 'MX', name: 'メキシコ' },
  { code: 'MD', name: 'モルドバ' },
  { code: 'ME', name: 'モンテネグロ' },
  { code: 'MA', name: 'モロッコ' },
  { code: 'MZ', name: 'モザンビーク' },
  { code: 'NP', name: 'ネパール' },
  { code: 'NL', name: 'オランダ' },
  { code: 'NZ', name: 'ニュージーランド' },
  { code: 'NI', name: 'ニカラグア' },
  { code: 'NG', name: 'ナイジェリア' },
  { code: 'MK', name: '北マケドニア' },
  { code: 'NO', name: 'ノルウェー' },
  { code: 'OM', name: 'オマーン' },
  { code: 'PK', name: 'パキスタン' },
  { code: 'PA', name: 'パナマ' },
  { code: 'PG', name: 'パプアニューギニア' },
  { code: 'PY', name: 'パラグアイ' },
  { code: 'PE', name: 'ペルー' },
  { code: 'PH', name: 'フィリピン' },
  { code: 'PL', name: 'ポーランド' },
  { code: 'PT', name: 'ポルトガル' },
  { code: 'PR', name: 'プエルトリコ' },
  { code: 'QA', name: 'カタール' },
  { code: 'RO', name: 'ルーマニア' },
  { code: 'RU', name: 'ロシア' },
  { code: 'SA', name: 'サウジアラビア' },
  { code: 'SN', name: 'セネガル' },
  { code: 'RS', name: 'セルビア' },
  { code: 'SG', name: 'シンガポール' },
  { code: 'SK', name: 'スロバキア' },
  { code: 'SI', name: 'スロベニア' },
  { code: 'ZA', name: '南アフリカ' },
  { code: 'KR', name: '韓国' },
  { code: 'ES', name: 'スペイン' },
  { code: 'LK', name: 'スリランカ' },
  { code: 'SE', name: 'スウェーデン' },
  { code: 'CH', name: 'スイス' },
  { code: 'TW', name: '台湾' },
  { code: 'TZ', name: 'タンザニア' },
  { code: 'TH', name: 'タイ' },
  { code: 'TN', name: 'チュニジア' },
  { code: 'TR', name: 'トルコ' },
  { code: 'UG', name: 'ウガンダ' },
  { code: 'UA', name: 'ウクライナ' },
  { code: 'AE', name: 'アラブ首長国連邦' },
  { code: 'GB', name: 'イギリス' },
  { code: 'US', name: 'アメリカ' },
  { code: 'UY', name: 'ウルグアイ' },
  { code: 'UZ', name: 'ウズベキスタン' },
  { code: 'VE', name: 'ベネズエラ' },
  { code: 'VN', name: 'ベトナム' },
  { code: 'YE', name: 'イエメン' },
  { code: 'ZW', name: 'ジンバブエ' },
];

function getThumbMode() {
  try {
    return (typeof getSettings === 'function' ? getSettings().thumbnailMode : null) || 'proxy';
  } catch { return 'proxy'; }
}

// 役割（free / vip / owner）とプラン名（一般 / VIP / SVIP / owner）を
// sessionStorage に 1時間キャッシュする。
// サムネイル画質の free 固定やプリフェッチの判定、SVIP限定機能
// （経路の単一選択）の可否判定で使う。
function getCachedRole() {
  try {
    const raw = sessionStorage.getItem('choco_role');
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (Date.now() - d.at > 3600 * 1000) return null;
    return d.role || null;
  } catch { return null; }
}
function getCachedPlan() {
  try {
    const raw = sessionStorage.getItem('choco_role');
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (Date.now() - d.at > 3600 * 1000) return null;
    return d.plan || null;
  } catch { return null; }
}
// 経路の単一選択（SVIP限定機能）が使えるプランかどうか。
// プラン不明のときは false（auto 固定）に倒す。最終的な担保はサーバー側。
function canSelectSelfRoute() {
  const plan = getCachedPlan();
  // 'プレミアム' は v1.84 改名前のキャッシュ互換
  return plan === 'SVIP' || plan === 'プレミアム' || plan === 'owner';
}
function refreshCachedRole(force) {
  try {
    if (!force && getCachedRole() && getCachedPlan()) return;
    fetch('/api/vip/status', { credentials: 'same-origin' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (d && d.role) sessionStorage.setItem('choco_role', JSON.stringify({ role: d.role, plan: d.plan || null, at: Date.now() }));
      })
      .catch(() => {});
  } catch {}
}
// 役割が変わった直後（合言葉での昇格・降格）に呼ぶ（v1.48）。
// 古いプランのキャッシュが sessionStorage に残っていると、経路の
// 単一選択などのSVIP限定機能が実際のレベルと食い違って
// 無効のままになっていた（owner で昇格してもラジオが押せない
// 不具合の原因）。キャッシュを捨てて取り直す。
function invalidateCachedRole() {
  try { sessionStorage.removeItem('choco_role'); } catch {}
  refreshCachedRole(true);
}
document.addEventListener('DOMContentLoaded', refreshCachedRole);

const WORKER_THUMB_BASE = 'https://abe.abehiroshi-cheap.workers.dev/api/thumb';

function workerThumbUrl(url) {
  // i.ytimg.com/vi/<動画ID>/... だけを Worker のサムネイル配信へ回す。
  // それ以外（チャンネルアイコン等）は従来通り。
  const m = String(url || '').match(/i\.ytimg\.com\/vi\/([A-Za-z0-9_-]{11})\//);
  return m ? WORKER_THUMB_BASE + '/' + m[1] : null;
}

function wsrv(url, w) {
  if (!url) return '';
  const mode = getThumbMode();
  if (mode === 'proxy') {
    // 仕様 8.4: 動画サムネイルは Cloudflare のエッジキャッシュから配信する。
    // 画質は owner の設定で決まる（高画質・標準・節約）。
    const workerUrl = workerThumbUrl(url);
    // free はサムネイルを標準画質（320x180・字がギリギリ読める程度）に固定。
    if (workerUrl) {
      if (getCachedRole() === 'free') return workerUrl + '?q=standard';
      return workerUrl;
    }
    const encoded = encodeURIComponent(url);
    return w
      ? `https://wsrv.nl/?url=${encoded}&w=${w}&output=webp`
      : `https://wsrv.nl/?url=${encoded}&output=webp`;
  }
  /* abehiroshi-cheap: サーバー帯域削減のため /api/thumb 中継は使わず
     サムネイル元（ytimg 等）からブラウザが直接取得する */
  return url;
}

const _b64Cache = new Map();

function _attachBase64Loader(img) {
  if (img._b64done) return;
  const src = img.getAttribute('src') || '';
  if (!src.includes('/api/thumb')) return;
  img._b64done = true;
  const doConvert = () => {
    if (img._b64converted) return;
    img._b64converted = true;
    const apiUrl = img.src.split('#')[0];
    if (_b64Cache.has(apiUrl)) { img.src = _b64Cache.get(apiUrl); return; }
    fetch(apiUrl + '&fmt=b64')
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d || !d.src) return;
        _b64Cache.set(apiUrl, d.src);
        document.querySelectorAll(`img[data-b64api="${CSS.escape(apiUrl)}"]`).forEach(el => { el.src = d.src; });
        img.src = d.src;
      })
      .catch(() => {});
  };
  img.setAttribute('data-b64api', img.src);
  if (img.complete && img.naturalWidth > 0) doConvert();
  else img.addEventListener('load', doConvert, { once: true });
}

function _processBase64Images(root) {
  root.querySelectorAll('img.thumb-img, img.channel-icon').forEach(_attachBase64Loader);
}

let _b64Observer = null;
function _initBase64ThumbLoader() {
  if (_b64Observer) return;
  _processBase64Images(document);
  _b64Observer = new MutationObserver(mutations => {
    for (const m of mutations) {
      m.addedNodes.forEach(node => {
        if (!node || node.nodeType !== 1) return;
        if (node.tagName === 'IMG') _attachBase64Loader(node);
        else _processBase64Images(node);
      });
    }
  });
  _b64Observer.observe(document.body, { childList: true, subtree: true });
}

document.addEventListener('DOMContentLoaded', () => {
  if (getThumbMode() === 'base64') _initBase64ThumbLoader();
});

function formatDuration(seconds) {
  if (!seconds || seconds < 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatViews(n) {
  if (!n) return '';
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)}億回視聴`;
  if (n >= 10000) return `${Math.floor(n / 10000)}万回視聴`;
  return `${n.toLocaleString()}回視聴`;
}

function formatSubs(n) {
  if (!n) return '';
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)}億人`;
  if (n >= 10000) return `${Math.floor(n / 10000)}万人`;
  return `${n.toLocaleString()}人`;
}

/* 投稿日時テキスト（publishedText）の日本語化。
   上流（Invidious等）は "3 days ago" のような英語で返すことがあり、
   日本語UIにそのまま混ざると未完成に見えるため表示時に変換する。
   既に日本語のもの・未知の形式はそのまま返す。 */
function formatPublishedText(text) {
  if (!text || typeof text !== 'string') return text || '';
  const t = text.trim();
  if (/[ぁ-んァ-ヶ一-龠]/.test(t)) return t;
  if (/^(streamed\s+)?0 seconds ago$/i.test(t)) return 'ライブ配信中';
  const m = t.match(/^(streamed|premiered)?\s*(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago$/i);
  if (!m) return t;
  const unit = { second: '秒', minute: '分', hour: '時間', day: '日',
                 week: '週間', month: 'か月', year: '年' }[m[3].toLowerCase()];
  const base = `${m[2]}${unit}前`;
  if (m[1] && m[1].toLowerCase() === 'streamed') return `${base}に配信`;
  if (m[1] && m[1].toLowerCase() === 'premiered') return `${base}にプレミア公開`;
  return base;
}

function getThumbnailUrl(videoId) {
  const ytUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return wsrv(ytUrl, 480);
}

function getChannelIconUrl(authorThumbnails) {
  if (!authorThumbnails || authorThumbnails.length === 0) return '';
  const small = authorThumbnails.find(t => t.width <= 48) || authorThumbnails[0];
  return wsrv(small.url, 68);
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function isShortVideo(video) {
  if (video.isShort) return true;
  if (video.type === 'shortVideo' || video.type === 'short') return true;
  const len = parseInt(video.lengthSeconds);
  return len > 0 && len <= 90;
}


/* ===== TITLE DISGUISE（タイトル偽装 v1.5）=====
   タブのタイトルだけを無害なものに見せかける（学校で使う場面を想定）。
   ページの中身・URL・ファビコンは変わらない。
   document.title への代入を横取りするため、動画ページ等があとから
   タイトルを書き換えても偽装が維持される。設定は既存の仕組みと同じく
   localStorage の chocotube_settings に保存する。 */
const TITLE_DISGUISE_PRESETS = {
  google: 'Google',
  drive: 'Google ドライブ',
  classroom: 'Google Classroom',
  docs: 'Google ドキュメント',
  wiki: 'Wikipedia',
};

function getTitleDisguiseText() {
  try {
    if (typeof getSettings !== 'function') return '';
    const s = getSettings();
    if (s.titleDisguise === 'custom') return (s.titleDisguiseCustom || '').trim();
    if (s.titleDisguise && s.titleDisguise !== 'off') return TITLE_DISGUISE_PRESETS[s.titleDisguise] || '';
    return '';
  } catch { return ''; }
}

let _titleDisguiseInstalled = false;
let _lastRealTitle = '';
let _titleProtoDesc = null;

function applyTitleDisguise() {
  if (!_titleDisguiseInstalled) return false;
  /* プロトタイプの setter へ直接書く。document.title への代入だと
     横取り用 setter が偽装後のタイトルを「本当のタイトル」と誤認し、
     オフに戻したときに復元できなくなるため。 */
  _titleProtoDesc.set.call(document, getTitleDisguiseText() || _lastRealTitle);
  return true;
}

function _installTitleDisguise() {
  if (_titleDisguiseInstalled) return;
  const protoDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'title');
  if (!protoDesc || typeof protoDesc.set !== 'function') return; /* 対応外ブラウザでは無効 */
  _titleProtoDesc = protoDesc;
  _lastRealTitle = document.title;
  Object.defineProperty(document, 'title', {
    configurable: true,
    get() { return protoDesc.get.call(document); },
    set(v) {
      _lastRealTitle = String(v == null ? '' : v);
      const disguise = getTitleDisguiseText();
      protoDesc.set.call(document, disguise || _lastRealTitle);
    },
  });
  _titleDisguiseInstalled = true;
  /* 初期タイトル（サーバー描画分）にも偽装を適用する */
  const disguise = getTitleDisguiseText();
  if (disguise) protoDesc.set.call(document, disguise);
}

document.addEventListener('DOMContentLoaded', _installTitleDisguise);
