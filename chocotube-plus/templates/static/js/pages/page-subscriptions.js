/* ===== v2.39 登録・新着まわり強化パック（純粋関数・端末内処理のみ） =====
   絞り込み・並び替え・未視聴判定はすべて手元のデータだけで行い、
   追加の通信はしない。新着件数は取得済みフィードから数える。 */
function abeSubsNormalize(s) {
  return String(s == null ? '' : s).normalize('NFKC').trim().toLowerCase();
}
function abeSubsFilterChannels(subs, query, notes) {
  const list = Array.isArray(subs) ? subs.filter(c => c && c.authorId) : [];
  const q = abeSubsNormalize(query);
  if (!q) return list.slice();
  // v2.48: チャンネルのメモ（notes: {authorId: 本文}）でも探せる
  const noteOf = c => {
    if (!notes || typeof notes !== 'object') return '';
    const v = notes[c.authorId];
    return typeof v === 'string' ? v : (v && v.text) || '';
  };
  return list.filter(c => abeSubsNormalize(c.author).includes(q)
    || abeSubsNormalize(noteOf(c)).includes(q));
}
function abeSubsCountByChannel(items) {
  const counts = {};
  (Array.isArray(items) ? items : []).forEach(v => {
    if (v && v.authorId) counts[v.authorId] = (counts[v.authorId] || 0) + 1;
  });
  return counts;
}
function abeSubsSortChannels(subs, mode, counts) {
  const list = (Array.isArray(subs) ? subs : []).slice();
  if (mode === 'name') {
    list.sort((a, b) => abeSubsNormalize(a.author)
      .localeCompare(abeSubsNormalize(b.author), 'ja'));
  } else if (mode === 'fresh') {
    const c = counts || {};
    list.sort((a, b) => ((c[b.authorId] || 0) - (c[a.authorId] || 0))
      || abeSubsNormalize(a.author).localeCompare(abeSubsNormalize(b.author), 'ja'));
  }
  return list; // 'added'（登録順）と未知の値は元の順序のまま
}
function abeSubsFilterFeed(items, opts) {
  const o = opts || {};
  const q = abeSubsNormalize(o.query);
  const watched = (o.watchedIds && typeof o.watchedIds.has === 'function')
    ? o.watchedIds : new Set();
  return (Array.isArray(items) ? items : []).filter(v => {
    if (!v || !v.videoId) return false;
    if (o.unwatchedOnly && watched.has(v.videoId)) return false;
    if (!q) return true;
    return abeSubsNormalize(v.title).includes(q)
      || abeSubsNormalize(v.author).includes(q);
  });
}

;(() => {
  if (!document.body.classList.contains('page-subscriptions')) return;

/* ===== 登録チャンネル専用ページ =====
   登録リストは localStorage（library.js の getSubscriptions /
   toggleSubscription）が正。ライブラリページの「登録チャンネルの新着」
   （v1.45）と同じ /api/channels/{id}/latest を使うが、こちらは専用
   ページとして上限を広げ、キャッシュも別キーで持つ。解除時は
   ライブラリ側の新着キャッシュも一緒に捨てて、表示が食い違わない
   ようにする。
   v2.02: siatubeのアイデアを自前実装。5チャンネルずつ分割取得して
   取れた分から逐次描画し、登録数に応じて1チャンネルあたりの本数を
   スケーリングする（帯域は本数制限と全体上限で相殺）。一部失敗しても
   残りを表示する。 */

const FEED_CACHE_KEY = 'chocotube_subs_feed';
const LIB_FRESH_CACHE_KEY = 'chocotube_subs_fresh'; // ライブラリ側の新着キャッシュ
const FEED_TTL_MS = 3600 * 1000; // 1時間キャッシュ（ライブラリ側と同方針）
const FEED_CHUNK = 5;            // v2.02: 5チャンネルずつ分割取得して逐次描画
const FEED_MAX_ITEMS = 120;      // フィード全体の表示上限（サムネ帯域の相殺）
const FEED_CONCURRENCY = 4;      // 同時取得数（帯域と上流への配慮）
let _feedGen = 0;                // 逐次描画の世代（更新連打・解除時の競合防止）
// v2.39: 絞り込み・並び替え・未視聴のみの状態（並び替えと未視聴は端末に記憶）
let _subsQuery = '';
let _subsSort = 'added';
let _unwatchedOnly = false;
let _feedItems = [];             // 取得済みフィード（絞り込み再描画用）
let _feedCounts = {};            // チャンネル別新着件数
try {
  const s = localStorage.getItem('abe_subs_sort');
  if (s === 'name' || s === 'fresh' || s === 'added') _subsSort = s;
  _unwatchedOnly = localStorage.getItem('abe_subs_unwatched') === '1';
} catch (_e) { /* 記憶できなくても既定で動く */ }

function watchedVideoIds() {
  const ids = new Set();
  try {
    if (typeof getHistory === 'function') {
      getHistory().forEach(h => { if (h && h.videoId) ids.add(h.videoId); });
    }
    if (typeof getShortsHistory === 'function') {
      getShortsHistory().forEach(h => { if (h && h.videoId) ids.add(h.videoId); });
    }
  } catch (_e) { /* 履歴が読めなければ全て未視聴扱い */ }
  return ids;
}

// v2.02: 登録数が少ないほど1チャンネルから深く取る
function feedPerChannel(subCount) {
  if (subCount <= 10) return 30;
  if (subCount <= 30) return 10;
  if (subCount <= 60) return 5;
  return 3;
}

document.addEventListener('DOMContentLoaded', () => {
  initHeaderSearch();
  const refreshBtn = document.getElementById('subsRefreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => renderFeed(true));
  // v2.39: 絞り込み・並び替え・未視聴のみ
  const filterInput = document.getElementById('subsFilterInput');
  if (filterInput) {
    let timer = null;
    filterInput.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        _subsQuery = filterInput.value;
        renderChannelList(getSubscriptions());
        if (_feedItems.length) renderFeedItems(_feedItems);
      }, 150);
    });
  }
  const sortSelect = document.getElementById('subsSortSelect');
  if (sortSelect) {
    sortSelect.value = _subsSort;
    sortSelect.addEventListener('change', () => {
      _subsSort = sortSelect.value;
      try { localStorage.setItem('abe_subs_sort', _subsSort); } catch (_e) {}
      renderChannelList(getSubscriptions());
    });
  }
  const unwatchedBtn = document.getElementById('subsUnwatchedToggle');
  if (unwatchedBtn) {
    const syncBtn = () => {
      unwatchedBtn.setAttribute('aria-pressed', _unwatchedOnly ? 'true' : 'false');
      unwatchedBtn.classList.toggle('is-on', _unwatchedOnly);
    };
    syncBtn();
    unwatchedBtn.addEventListener('click', () => {
      _unwatchedOnly = !_unwatchedOnly;
      try { localStorage.setItem('abe_subs_unwatched', _unwatchedOnly ? '1' : '0'); } catch (_e) {}
      syncBtn();
      if (_feedItems.length) renderFeedItems(_feedItems);
    });
  }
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
  // v2.39: 絞り込み＋並び替え（元の登録順データは書き換えない）
  // v2.48: チャンネルのメモ（シークレットモードでは出さない・探さない）
  const secret = (() => {
    try { return typeof isSecretMode === 'function' && isSecretMode(); }
    catch (_e) { return false; }
  })();
  const notes = (!secret && typeof getChannelNotes === 'function')
    ? getChannelNotes() : {};
  const visible = abeSubsSortChannels(
    abeSubsFilterChannels(subs, _subsQuery, notes), _subsSort, _feedCounts);
  count.textContent = !subs.length ? ''
    : visible.length === subs.length ? `${subs.length}件`
    : `${visible.length}件（全${subs.length}件）`;
  const filterEmpty = document.getElementById('subsFilterEmpty');
  if (filterEmpty) filterEmpty.hidden = !(subs.length && !visible.length);
  list.innerHTML = '';

  visible.forEach(ch => {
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
          ${notes[ch.authorId] && notes[ch.authorId].text
            ? `<div class="subs-channel-note">メモ: ${escapeHtml(notes[ch.authorId].text)}</div>` : ''}
          ${_feedCounts[ch.authorId]
            ? `<div class="subs-fresh-badge">新着 ${_feedCounts[ch.authorId]}件</div>` : ''}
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

async function fetchChannelLatest(ch, perChannel) {
  const raw = await fetchMain(`/api/channels/${encodeURIComponent(ch.authorId)}/latest`);
  const items = Array.isArray(raw) ? raw : (raw.videos || []);
  return items
    .filter(v => v && v.videoId && !v.errorMessage)
    .slice(0, perChannel)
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

// 1チャンク（最大5チャンネル）を同時取得数を絞って取る。
// 1チャンネルの失敗はそのチャンネルだけ諦めて全体は止めない。
async function fetchChunkLatest(channels, perChannel) {
  const per = new Array(channels.length).fill(null);
  let failed = 0;
  let next = 0;
  async function worker() {
    while (next < channels.length) {
      const i = next++;
      try {
        per[i] = await fetchChannelLatest(channels[i], perChannel);
      } catch (_e) {
        failed++;
        per[i] = [];
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(FEED_CONCURRENCY, channels.length) }, () => worker())
  );
  return { items: per.flat(), failed };
}

async function renderFeed(force) {
  const grid = document.getElementById('subsFeedGrid');
  const empty = document.getElementById('subsFeedEmpty');
  const status = document.getElementById('subsFeedStatus');
  if (!grid || !empty || !status) return;
  const subs = getSubscriptions();
  if (!subs.length) return;
  const gen = ++_feedGen;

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

  // v2.02: 全登録チャンネルを5件ずつ分割し、取れた分から描画する
  const perChannel = feedPerChannel(subs.length);
  let items = [];
  let failed = 0;
  let doneChannels = 0;
  for (let i = 0; i < subs.length; i += FEED_CHUNK) {
    const chunk = subs.slice(i, i + FEED_CHUNK);
    const r = await fetchChunkLatest(chunk, perChannel);
    if (gen !== _feedGen) return; // 新しい取得が始まっていたら古い結果を捨てる
    failed += r.failed;
    doneChannels += chunk.length;
    items = items.concat(r.items);
    items.sort((a, b) => (b.published || 0) - (a.published || 0));
    items = items.slice(0, FEED_MAX_ITEMS);
    renderFeedItems(items);
    if (doneChannels < subs.length) {
      status.textContent = `新着動画を取得中...（${doneChannels}/${subs.length}チャンネル）`;
    }
  }
  try {
    localStorage.setItem(FEED_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), items }));
  } catch (_e) { /* 保存できなくても表示はする */ }
  const notes = [];
  if (failed > 0) notes.push(`一部チャンネルの取得に失敗しました（${failed}件）`);
  notes.push(`最終更新 ${formatFeedDate(Date.now())}`);
  status.textContent = notes.join('・');
}

function renderFeedItems(items) {
  const grid = document.getElementById('subsFeedGrid');
  const empty = document.getElementById('subsFeedEmpty');
  if (!grid || !empty) return;
  // v2.39: 取得済みを保持し、絞り込み・未視聴のみは再取得なしで再描画する
  _feedItems = Array.isArray(items) ? items : [];
  const newCounts = abeSubsCountByChannel(_feedItems);
  const countsChanged = JSON.stringify(newCounts) !== JSON.stringify(_feedCounts);
  _feedCounts = newCounts;
  if (countsChanged) renderChannelList(getSubscriptions());

  const watched = watchedVideoIds();
  const visible = abeSubsFilterFeed(_feedItems, {
    query: _subsQuery, unwatchedOnly: _unwatchedOnly, watchedIds: watched,
  });
  const feedCount = document.getElementById('subsFeedCount');
  if (feedCount) {
    feedCount.textContent = !_feedItems.length ? ''
      : visible.length === _feedItems.length ? `${_feedItems.length}件`
      : `${visible.length}件（全${_feedItems.length}件）`;
  }
  grid.innerHTML = '';
  if (!visible.length) {
    empty.hidden = false;
    const title = empty.querySelector('p');
    const hint = empty.querySelector('.subs-empty-hint');
    if (_feedItems.length) {
      if (title) title.textContent = '条件に合う新着動画はありません';
      if (hint) hint.textContent = '絞り込みを消すか、「未視聴のみ」を切ってみてください';
    } else {
      if (title) title.textContent = '新着動画はまだありません';
      if (hint) hint.textContent = '時間をおいて「新着を更新」を押してみてください';
    }
    return;
  }
  empty.hidden = true;
  const missingIcons = [];
  visible.forEach(v => {
    const card = createVideoCard(v);
    if (!card) return;
    if (watched.has(v.videoId)) {
      const badge = document.createElement('div');
      badge.className = 'subs-watched-badge';
      badge.textContent = '視聴済み';
      card.appendChild(badge);
      card.classList.add('subs-card--watched');
    }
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
