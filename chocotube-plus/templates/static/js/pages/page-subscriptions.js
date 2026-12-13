;(() => {
  if (!document.body.classList.contains('page-subscriptions')) return;

/* ===== 登録チャンネル専用ページ =====
   登録リストは localStorage（library.js の getSubscriptions /
   toggleSubscription）が正。ライブラリページの「登録チャンネルの新着」
   （v1.45）と同じ /api/channels/{id}/latest を使うが、こちらは専用
   ページとして上限を広げ（最大20チャンネル・全体60件）、キャッシュも
   別キーで持つ。解除時はライブラリ側の新着キャッシュも一緒に捨てて、
   表示が食い違わないようにする。 */

const FEED_CACHE_KEY = 'chocotube_subs_feed';
const LIB_FRESH_CACHE_KEY = 'chocotube_subs_fresh'; // ライブラリ側の新着キャッシュ
const FEED_TTL_MS = 3600 * 1000; // 1時間キャッシュ（ライブラリ側と同方針）
const FEED_MAX_CHANNELS = 20;    // 新着を取るのは直近の登録順に最大20チャンネル
const FEED_PER_CHANNEL = 5;      // 1チャンネルから採用する新着の上限
const FEED_MAX_ITEMS = 60;       // フィード全体の表示上限
const FEED_CONCURRENCY = 4;      // 同時取得数（帯域と上流への配慮）

document.addEventListener('DOMContentLoaded', () => {
  initHeaderSearch();
  const refreshBtn = document.getElementById('subsRefreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => renderFeed(true));
  renderPage();
});

function renderPage() {
  const subs = getSubscriptions();
  const empty = document.getElementById('subsEmpty');
  const chSection = document.getElementById('subsChannelsSection');
  const feedSection = document.getElementById('subsFeedSection');
  if (!subs.length) {
    empty.hidden = false;
    chSection.hidden = true;
    feedSection.hidden = true;
    return;
  }
  empty.hidden = true;
  chSection.hidden = false;
  feedSection.hidden = false;
  renderChannelList(subs);
  renderFeed(false);
}

/* ===== 登録チャンネル一覧 ===== */
function renderChannelList(subs) {
  const list = document.getElementById('subsChannelList');
  const count = document.getElementById('subsCount');
  if (!list) return;
  count.textContent = subs.length ? `${subs.length}件` : '';
  list.innerHTML = '';

  subs.forEach(ch => {
    const thumb = (ch.authorThumbnails || []).find(t => (t.width || 0) >= 88)
      || (ch.authorThumbnails || [])[0];
    const iconUrl = thumb ? wsrv(thumb.url, 88) : '';
    const subsText = ch.subCountText
      ? `登録者 ${ch.subCountText}`
      : ch.subCount
        ? `登録者 ${formatSubs(ch.subCount)}`
        : '';

    const card = document.createElement('div');
    card.className = 'subs-channel-card';
    card.innerHTML = `
      <a class="subs-channel-link" href="/channel?id=${encodeURIComponent(ch.authorId)}">
        ${iconUrl
          ? `<img class="subs-channel-avatar" src="${iconUrl}" alt="${escapeHtml(ch.author || '')}" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="subs-channel-avatar-ph">${escapeHtml((ch.author || '?')[0])}</div>`
        }
        <div class="subs-channel-info">
          <div class="subs-channel-name">${escapeHtml(ch.author || '')}</div>
          ${subsText ? `<div class="subs-channel-meta">${escapeHtml(subsText)}</div>` : ''}
        </div>
      </a>
      <button class="subs-unsub-btn" type="button">登録解除</button>
    `;
    card.querySelector('.subs-unsub-btn').addEventListener('click', () => {
      toggleSubscription({ authorId: ch.authorId });
      invalidateFeedCaches();
      renderPage();
    });
    list.appendChild(card);
  });
}

/* ===== 新着フィード ===== */
function invalidateFeedCaches() {
  try { localStorage.removeItem(FEED_CACHE_KEY); } catch (_e) {}
  try { localStorage.removeItem(LIB_FRESH_CACHE_KEY); } catch (_e) {}
}

function readFeedCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(FEED_CACHE_KEY) || 'null');
    if (cached && Array.isArray(cached.items) && Date.now() - cached.fetchedAt < FEED_TTL_MS) {
      return cached;
    }
  } catch (_e) { /* 壊れていれば取り直す */ }
  return null;
}

async function fetchChannelLatest(ch) {
  const raw = await fetchMain(`/api/channels/${encodeURIComponent(ch.authorId)}/latest`);
  const items = Array.isArray(raw) ? raw : (raw.videos || []);
  return items
    .filter(v => v && v.videoId && !v.errorMessage)
    .slice(0, FEED_PER_CHANNEL)
    .map(v => ({
      videoId: v.videoId,
      title: v.title || '',
      author: v.author || ch.author || '',
      authorId: v.authorId || ch.authorId,
      authorThumbnails: v.authorThumbnails || ch.authorThumbnails || [],
      lengthSeconds: v.lengthSeconds,
      viewCount: v.viewCount,
      published: v.published || 0,
      publishedText: v.publishedText || '',
      liveNow: !!v.liveNow,
    }));
}

// 同時取得数を絞ったプールでチャンネルを巡回する（帯域と上流への配慮）。
// 1チャンネルの失敗はそのチャンネルだけ諦めて全体は止めない。
async function fetchAllLatest(channels) {
  const perChannel = new Array(channels.length).fill(null);
  let failed = 0;
  let next = 0;
  async function worker() {
    while (next < channels.length) {
      const i = next++;
      try {
        perChannel[i] = await fetchChannelLatest(channels[i]);
      } catch (_e) {
        failed++;
        perChannel[i] = [];
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(FEED_CONCURRENCY, channels.length) }, () => worker())
  );
  const merged = perChannel.flat();
  merged.sort((a, b) => (b.published || 0) - (a.published || 0));
  return { items: merged.slice(0, FEED_MAX_ITEMS), failed };
}

async function renderFeed(force) {
  const grid = document.getElementById('subsFeedGrid');
  const empty = document.getElementById('subsFeedEmpty');
  const status = document.getElementById('subsFeedStatus');
  if (!grid || !empty || !status) return;
  const subs = getSubscriptions();
  if (!subs.length) return;

  if (!force) {
    const cached = readFeedCache();
    if (cached) {
      renderFeedItems(cached.items);
      status.textContent = `最終更新 ${formatFeedDate(cached.fetchedAt)}（1時間キャッシュ）`;
      return;
    }
  }

  status.textContent = '新着動画を取得中...';
  grid.innerHTML = '';
  for (let i = 0; i < 8; i++) grid.appendChild(createSkeletonCard());
  empty.hidden = true;

  const targets = subs.slice(0, FEED_MAX_CHANNELS);
  const { items, failed } = await fetchAllLatest(targets);
  try {
    localStorage.setItem(FEED_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), items }));
  } catch (_e) { /* 保存できなくても表示はする */ }
  renderFeedItems(items);
  const notes = [];
  if (subs.length > FEED_MAX_CHANNELS) {
    notes.push(`登録${subs.length}件のうち直近${FEED_MAX_CHANNELS}チャンネル分を表示`);
  }
  if (failed > 0) notes.push(`一部チャンネルの取得に失敗しました（${failed}件）`);
  notes.push(`最終更新 ${formatFeedDate(Date.now())}`);
  status.textContent = notes.join('・');
}

function renderFeedItems(items) {
  const grid = document.getElementById('subsFeedGrid');
  const empty = document.getElementById('subsFeedEmpty');
  if (!grid || !empty) return;
  grid.innerHTML = '';
  if (!items.length) {
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  const missingIcons = [];
  items.forEach(v => {
    const card = createVideoCard(v);
    if (!card) return;
    const dateEl = document.createElement('div');
    dateEl.className = 'subs-feed-date';
    dateEl.textContent = v.published ? formatFeedDate(v.published * 1000) : formatPublishedText(v.publishedText || '');
    card.appendChild(dateEl);
    grid.appendChild(card);
    if (!v.authorThumbnails && v.authorId) missingIcons.push({ card, authorId: v.authorId });
  });
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);
}

/* ===== HELPERS ===== */
function formatFeedDate(ts) {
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
})();
