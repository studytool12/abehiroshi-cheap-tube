/* v2.35 ライブラリ整理: マイプレイリスト並び替え＋視聴履歴の日付グループ。
   v2.40 ライブラリ横断検索パック: お気に入り・あとで見る・履歴・
   ショート履歴・登録チャンネル・マイプレイリスト・時刻付きメモを
   端末内データだけで一括検索する。
   純粋関数はテストから読めるよう IIFE の外に置く。端末内処理のみ。 */

/* 並び替えモードを正規化する（既定は現行順序のまま） */
function abeLibNormalizePlSort(mode) {
  return ['updated', 'name', 'count'].includes(mode) ? mode : 'updated';
}

/* プレイリストを並び替えた新しい配列を返す（元の配列は変えない）。
   updated（既定）は現行の保存順そのまま。name / count は同順位で
   元の順序を保つ安定ソート。 */
function abeLibSortPlaylists(pls, mode) {
  const list = Array.isArray(pls) ? pls.slice() : [];
  const m = abeLibNormalizePlSort(mode);
  if (m === 'updated') return list;
  const decorated = list.map((pl, i) => ({ pl, i }));
  if (m === 'name') {
    decorated.sort((a, b) => {
      const cmp = String((a.pl && a.pl.name) || '')
        .localeCompare(String((b.pl && b.pl.name) || ''), 'ja');
      return cmp !== 0 ? cmp : a.i - b.i;
    });
  } else {
    const count = pl => (pl && Array.isArray(pl.videos) ? pl.videos.length : 0);
    decorated.sort((a, b) => (count(b.pl) - count(a.pl)) || (a.i - b.i));
  }
  return decorated.map(d => d.pl);
}

/* 視聴履歴の日付グループ判定。今日 / 昨日 / 今週（直近7日）/ それ以前。
   日時が無い・不正なものは「それ以前」に寄せる。未来の日時は今日扱い。 */
function abeLibHistoryGroup(ts, nowMs) {
  const t = Number(ts);
  const now = Number(nowMs);
  if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(now)) return 'older';
  const dayStart = daysAgo => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - daysAgo);
    return d.getTime();
  };
  if (t >= dayStart(0)) return 'today';
  if (t >= dayStart(1)) return 'yesterday';
  if (t >= dayStart(6)) return 'week';
  return 'older';
}

const ABE_LIB_HISTORY_GROUPS = [
  ['today', '今日'],
  ['yesterday', '昨日'],
  ['week', '今週'],
  ['older', 'それ以前'],
];

/* 履歴項目を日付グループに分ける。グループ内の順序は元のまま、
   空のグループは返さない。 */
function abeLibGroupHistory(items, nowMs) {
  const buckets = { today: [], yesterday: [], week: [], older: [] };
  for (const v of (Array.isArray(items) ? items : [])) {
    buckets[abeLibHistoryGroup(v && v.watchedAt, nowMs)].push(v);
  }
  return ABE_LIB_HISTORY_GROUPS
    .filter(([key]) => buckets[key].length)
    .map(([key, label]) => ({ key, label, items: buckets[key] }));
}

/* ===== v2.40 ライブラリ横断検索（純粋関数・端末内処理のみ） =====
   入力 data は localStorage 由来の素の配列／オブジェクトをそのまま渡す:
   { favorites, favoritePlaylists, favoriteMixes, watchLater, history,
     shortsHistory, subscriptions, playlists,
     notes: [{videoId,t,text,ts,title}] か {videoId:[{t,text,ts}]} }
   空白区切りAND・全角半角と大小文字を正規化して照合する。
   シークレットモード（opts.secretMode）では視聴履歴・ショート履歴を
   結果に出さない。戻り値は種類ごとのグループ（一致ゼロの種類は除く）で、
   各グループは真の総件数 total と上限まで切り詰めた items を持つ。 */
const ABE_LIB_CROSS_GROUPS = [
  ['favorites', 'お気に入り'],
  ['watchLater', 'あとで見る'],
  ['playlists', 'マイプレイリスト'],
  ['subscriptions', '登録チャンネル'],
  ['history', '視聴履歴'],
  ['shortsHistory', 'ショート履歴'],
  ['notes', '時刻付きメモ'],
];

/* 全角→半角・大小文字・前後と連続空白をそろえる（NFKC） */
function abeLibNormalize(s) {
  return String(s == null ? '' : s).normalize('NFKC')
    .trim().toLowerCase().replace(/\s+/g, ' ');
}

/* 検索語を空白ANDの語リストにする（全角空白も区切り） */
function abeLibSearchTerms(query) {
  const q = abeLibNormalize(query);
  return q ? q.split(' ').filter(Boolean) : [];
}

/* すべての語が、どれかの項目（タイトル・チャンネル名など）に含まれるか */
function abeLibMatchAll(fields, terms) {
  if (!terms.length) return false;
  const hay = (Array.isArray(fields) ? fields : [fields])
    .map(abeLibNormalize).filter(Boolean);
  if (!hay.length) return false;
  return terms.every(t => hay.some(h => h.includes(t)));
}

function abeLibValidVideoId(id) {
  return /^[A-Za-z0-9_-]{6,20}$/.test(String(id || ''));
}
function abeLibValidChannelId(id) {
  return /^[A-Za-z0-9_@.\-]{2,64}$/.test(String(id || ''));
}

/* 時刻付きメモの秒表示（例: 65 → "1:05"、3661 → "1:01:01"） */
function abeLibFormatNoteTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(r).padStart(2, '0');
}

/* タイトル先頭一致を少しだけ上に。元の順序（新しい順）は同点で保つ */
function _abeLibScore(title, terms) {
  const t = abeLibNormalize(title);
  let score = 0;
  if (terms.length && t.startsWith(terms[0])) score += 2;
  if (terms.every(term => t.includes(term))) score += 1;
  return score;
}
function _abeLibSortScored(items, terms) {
  return items
    .map((item, i) => ({ item, i, score: _abeLibScore(item.title, terms) }))
    .sort((a, b) => (b.score - a.score) || (a.i - b.i))
    .map(d => d.item);
}

function _abeLibVideoItem(v, terms, href) {
  if (!v || typeof v !== 'object' || !abeLibValidVideoId(v.videoId)) return null;
  if (!abeLibMatchAll([v.title, v.author], terms)) return null;
  return {
    kind: 'video',
    title: String(v.title || v.videoId),
    sub: String(v.author || ''),
    href: href || ('/watch?v=' + encodeURIComponent(v.videoId)),
  };
}

function abeLibCrossSearch(data, query, opts) {
  const d = (data && typeof data === 'object') ? data : {};
  const o = (opts && typeof opts === 'object') ? opts : {};
  const terms = abeLibSearchTerms(query);
  const limitRaw = Number(o.limitPerGroup);
  const limit = Number.isFinite(limitRaw)
    ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
  if (!terms.length) return { query: '', total: 0, groups: [] };

  const byKey = {};
  const push = (key, item) => { if (item) (byKey[key] = byKey[key] || []).push(item); };
  const videos = (key, list, hrefFn) => {
    for (const v of (Array.isArray(list) ? list : [])) {
      push(key, _abeLibVideoItem(v, terms, hrefFn ? hrefFn(v) : null));
    }
  };

  videos('favorites', d.favorites);
  for (const pl of (Array.isArray(d.favoritePlaylists) ? d.favoritePlaylists : [])) {
    if (!pl || typeof pl !== 'object' || !pl.playlistId) continue;
    if (!abeLibMatchAll([pl.title, pl.author], terms)) continue;
    push('favorites', {
      kind: 'fav-playlist',
      title: String(pl.title || pl.playlistId),
      sub: String(pl.author || 'お気に入りのプレイリスト'),
      href: '/playlist?list=' + encodeURIComponent(pl.playlistId),
    });
  }
  for (const mix of (Array.isArray(d.favoriteMixes) ? d.favoriteMixes : [])) {
    if (!mix || typeof mix !== 'object' || !mix.mixId) continue;
    if (!abeLibMatchAll([mix.title], terms)) continue;
    push('favorites', {
      kind: 'fav-mix',
      title: String(mix.title || mix.mixId),
      sub: 'お気に入りのミックス',
      href: '/mix?id=' + encodeURIComponent(mix.mixId),
    });
  }

  videos('watchLater', d.watchLater);

  for (const pl of (Array.isArray(d.playlists) ? d.playlists : [])) {
    if (!pl || typeof pl !== 'object' || !pl.id) continue;
    const list = Array.isArray(pl.videos) ? pl.videos : [];
    const matched = [];
    list.forEach((v, idx) => {
      const item = _abeLibVideoItem(v, terms,
        v && abeLibValidVideoId(v.videoId)
          ? '/watch?v=' + encodeURIComponent(v.videoId)
            + '&list=' + encodeURIComponent(pl.id) + '&index=' + idx
          : null);
      if (item) matched.push(item);
    });
    const nameHit = abeLibMatchAll([pl.name], terms);
    if (!nameHit && !matched.length) continue;
    push('playlists', {
      kind: 'playlist',
      title: String(pl.name || 'プレイリスト'),
      sub: list.length + '本'
        + (matched.length ? '・一致する動画 ' + matched.length + '本' : ''),
      href: '#playlist-' + encodeURIComponent(pl.id),
      playlistId: String(pl.id),
    });
    for (const item of matched) {
      push('playlists', {
        ...item, kind: 'playlist-video',
        sub: (item.sub ? item.sub + ' ／ ' : '') + String(pl.name || ''),
      });
    }
  }

  for (const ch of (Array.isArray(d.subscriptions) ? d.subscriptions : [])) {
    if (!ch || typeof ch !== 'object' || !abeLibValidChannelId(ch.authorId)) continue;
    if (!abeLibMatchAll([ch.author], terms)) continue;
    push('subscriptions', {
      kind: 'channel',
      title: String(ch.author || ch.authorId),
      sub: '登録チャンネル',
      href: '/channel?id=' + encodeURIComponent(ch.authorId),
    });
  }

  /* シークレットモード中は履歴系を出さない（既存の保存停止と対） */
  if (!o.secretMode) {
    videos('history', d.history);
    videos('shortsHistory', d.shortsHistory,
      v => (v && abeLibValidVideoId(v.videoId))
        ? '/shorts/' + encodeURIComponent(v.videoId) : null);
  }

  const noteRows = [];
  if (Array.isArray(d.notes)) {
    for (const n of d.notes) if (n && typeof n === 'object') noteRows.push(n);
  } else if (d.notes && typeof d.notes === 'object') {
    for (const [videoId, list] of Object.entries(d.notes)) {
      for (const n of (Array.isArray(list) ? list : [])) {
        if (n && typeof n === 'object') noteRows.push({ ...n, videoId });
      }
    }
  }
  for (const n of noteRows) {
    if (!abeLibValidVideoId(n.videoId)) continue;
    const text = String(n.text || '').trim();
    if (!text) continue;
    if (!abeLibMatchAll([text, n.title], terms)) continue;
    const t = Math.max(0, Math.floor(Number(n.t) || 0));
    push('notes', {
      kind: 'note',
      title: text,
      sub: abeLibFormatNoteTime(t) + (n.title ? ' ／ ' + String(n.title) : ''),
      href: '/watch?v=' + encodeURIComponent(n.videoId) + '&t=' + t,
    });
  }

  let total = 0;
  const groups = [];
  for (const [key, label] of ABE_LIB_CROSS_GROUPS) {
    const items = byKey[key] || [];
    if (!items.length) continue;
    total += items.length;
    groups.push({
      key, label, total: items.length,
      items: _abeLibSortScored(items, terms).slice(0, limit),
    });
  }
  return { query: terms.join(' '), total, groups };
}

;(() => {
  if (!document.body.classList.contains('page-library')) return;
document.addEventListener('DOMContentLoaded', () => {
  initHeaderSearch();
  initLibSearch();
  initCrossSearch();
  renderTabs();
  renderSubs();
  renderHistory();
  renderShortsHistory();
  renderPlaylistList();
  renderFavorites();
  renderWatchLater();
  renderPinnedShelf();
  initLibViewTools();
  renderResumeShelf();
  renderStatsPanel();
  renderNotesPanel();
  document.addEventListener('abe:watchlater-changed', () => renderWatchLater());
  initImportExport();
  initNewPlaylistModal();
  initPlaylistSort();
  initPlaylistTools();
});

/* ===== SEARCH & FILTER (v1.44) ===== */
let libSearchQuery = '';

const LIB_SEARCH_PANELS = [
  { grid: 'subsGrid', empty: 'subsEmpty' },
  { grid: 'histGrid', empty: 'histEmpty' },
  { grid: 'shortsHistGrid', empty: 'shortsHistEmpty' },
  { grid: 'plGrid', empty: 'plEmpty' },
  { grid: 'favGrid', empty: 'favEmpty' },
  { grid: 'favPlGrid', empty: 'favPlEmpty' },
  { grid: 'favMixGrid', empty: 'favMixEmpty' },
  { grid: 'wlGrid', empty: 'wlEmpty' },
];

function initLibSearch() {
  const input = document.getElementById('libSearchInput');
  const kind = document.getElementById('libKindFilter');
  if (!input || !kind) return;
  input.addEventListener('input', () => {
    libSearchQuery = input.value.trim().toLowerCase();
    applyLibSearch();
    /* v2.52 チャンネル別まとめは検索語で描き直す */
    if (typeof currentHistView === 'function'
        && currentHistView() === 'channel') renderHistory();
  });
  kind.addEventListener('change', () => {
    if (kind.value === 'all') return;
    const btn = document.querySelector(`.lib-tab[data-tab="${kind.value}"]`);
    if (btn) btn.click();
  });
}

// 表示中の全パネルを検索語で絞り込む（localStorage のデータをその場で絞るだけ）。
// 各 render のあとにも呼ぶこと（描き直しで非表示が消えるため）。
function applyLibSearch() {
  const q = libSearchQuery;
  LIB_SEARCH_PANELS.forEach(({ grid, empty }) => {
    const gridEl = document.getElementById(grid);
    const emptyEl = document.getElementById(empty);
    if (!gridEl || !emptyEl) return;
    const cards = [...gridEl.children];
    if (!cards.length) return; // 元々空の場合は render 側の空表示のまま
    let visible = 0;
    cards.forEach(card => {
      if (card.dataset && card.dataset.libGroupHead) return; // 見出しは後で判定
      const match = !q || (card.textContent || '').toLowerCase().includes(q);
      card.style.display = match ? '' : 'none';
      if (match) visible++;
    });
    // 日付グループ見出しは、配下に表示中のカードがあるときだけ出す
    cards.forEach((card, idx) => {
      if (!(card.dataset && card.dataset.libGroupHead)) return;
      let anyVisible = false;
      for (let j = idx + 1; j < cards.length; j++) {
        if (cards[j].dataset && cards[j].dataset.libGroupHead) break;
        if (cards[j].style.display !== 'none') { anyVisible = true; break; }
      }
      card.style.display = anyVisible ? '' : 'none';
    });
    if (visible === 0) {
      if (q) setLibEmptyNoMatch(emptyEl);
      else restoreLibEmptyText(emptyEl);
      emptyEl.hidden = false;
    } else {
      restoreLibEmptyText(emptyEl);
      emptyEl.hidden = true;
    }
  });
}

function setLibEmptyNoMatch(emptyEl) {
  const firstP = emptyEl.querySelector('p');
  if (!firstP) return;
  if (firstP.dataset.origText === undefined) firstP.dataset.origText = firstP.textContent;
  firstP.textContent = '検索に一致するものがありません';
  const hint = emptyEl.querySelector('.lib-empty-hint');
  if (hint) {
    if (hint.dataset.origDisplay === undefined) hint.dataset.origDisplay = hint.style.display;
    hint.style.display = 'none';
  }
}

function restoreLibEmptyText(emptyEl) {
  const firstP = emptyEl.querySelector('p');
  if (firstP && firstP.dataset.origText !== undefined) {
    firstP.textContent = firstP.dataset.origText;
    delete firstP.dataset.origText;
  }
  const hint = emptyEl.querySelector('.lib-empty-hint');
  if (hint && hint.dataset.origDisplay !== undefined) {
    hint.style.display = hint.dataset.origDisplay;
    delete hint.dataset.origDisplay;
  }
}

/* ===== v2.40 ライブラリ横断検索（UI配線・端末内処理のみ） =====
   入力中は通常表示（タブ・各パネル）を隠してグループ結果だけを出し、
   空欄に戻すと通常表示へ戻る。表示はすべて textContent で行い、
   保存データ由来の文字列を HTML として解釈させない。 */
let libCrossTimer = null;

function collectCrossSearchData(secret) {
  const safe = fn => { try { return typeof fn === 'function' ? fn() : []; } catch { return []; } };
  const favorites = safe(getFavorites);
  const watchLater = safe(getWatchLater);
  const history = secret ? [] : safe(getHistory);
  const titles = {};
  for (const v of [...favorites, ...watchLater, ...history]) {
    if (v && v.videoId && v.title && !titles[v.videoId]) titles[v.videoId] = v.title;
  }
  const notes = [];
  const allNotes = (() => {
    try { return typeof getAllVideoNotes === 'function' ? getAllVideoNotes() : {}; }
    catch { return {}; }
  })();
  for (const [videoId, list] of Object.entries(allNotes || {})) {
    for (const n of (Array.isArray(list) ? list : [])) {
      notes.push({ ...n, videoId, title: titles[videoId] || '' });
    }
  }
  notes.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
  return {
    favorites,
    favoritePlaylists: safe(getFavoritePlaylists),
    favoriteMixes: safe(getFavoriteMixes),
    watchLater,
    history,
    shortsHistory: secret ? [] : safe(getShortsHistory),
    subscriptions: safe(getSubscriptions),
    playlists: safe(getPlaylists),
    notes,
  };
}

function renderCrossChips() {
  const box = document.getElementById('libCrossChips');
  const input = document.getElementById('libCrossInput');
  if (!box || !input) return;
  box.textContent = '';
  /* シークレットモード中は検索履歴・保存した検索のチップも出さない */
  let secret = false;
  try { secret = typeof isSecretMode === 'function' && isSecretMode(); } catch {}
  if (secret) { box.hidden = true; return; }
  const addChips = (label, terms) => {
    if (!terms.length) return;
    const lab = document.createElement('span');
    lab.className = 'lib-cross-chip-label';
    lab.textContent = label;
    box.appendChild(lab);
    for (const term of terms) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'lib-cross-chip';
      chip.textContent = term;
      chip.title = 'この語でライブラリを横断検索';
      chip.addEventListener('click', () => {
        input.value = term;
        runCrossSearch();
        input.focus();
      });
      box.appendChild(chip);
    }
  };
  let histTerms = [];
  try { histTerms = getSearchHistory().slice(0, 6); } catch {}
  let savedTerms = [];
  try {
    savedTerms = getSavedSearches().map(e => e && e.q).filter(Boolean).slice(0, 6);
  } catch {}
  addChips('検索履歴', histTerms);
  addChips('保存した検索', savedTerms);
  box.hidden = !box.children.length;
}

function clearCrossSearch() {
  const input = document.getElementById('libCrossInput');
  if (input) input.value = '';
  runCrossSearch();
}

function runCrossSearch() {
  const input = document.getElementById('libCrossInput');
  const section = document.getElementById('libCrossResults');
  const summary = document.getElementById('libCrossSummary');
  const groupsEl = document.getElementById('libCrossGroups');
  const clearBtn = document.getElementById('libCrossClear');
  const main = document.querySelector('.lib-main');
  if (!input || !section || !summary || !groupsEl) return;
  const query = input.value.trim();
  if (clearBtn) clearBtn.hidden = !query;
  if (!query) {
    section.hidden = true;
    summary.textContent = '';
    groupsEl.textContent = '';
    if (main) main.classList.remove('lib-cross-searching');
    return;
  }
  let secret = false;
  try { secret = typeof isSecretMode === 'function' && isSecretMode(); } catch {}
  const result = abeLibCrossSearch(collectCrossSearchData(secret), query,
    { secretMode: secret });
  if (main) main.classList.add('lib-cross-searching');
  section.hidden = false;
  groupsEl.textContent = '';
  const secretNote = secret
    ? '（シークレットモード中は視聴履歴・ショート履歴を検索しません）' : '';
  if (!result.total) {
    summary.textContent = '「' + query + '」に一致するものはライブラリにありません'
      + secretNote;
    return;
  }
  summary.textContent = '「' + query + '」： 合計 ' + result.total + '件（'
    + result.groups.map(g => g.label + ' ' + g.total + '件').join('・') + '）'
    + secretNote;
  for (const group of result.groups) {
    const sec = document.createElement('section');
    sec.className = 'lib-cross-group';
    const head = document.createElement('h2');
    head.className = 'lib-cross-group-head';
    head.textContent = group.label;
    const count = document.createElement('span');
    count.className = 'lib-cross-group-count';
    count.textContent = group.total + '件';
    head.appendChild(count);
    sec.appendChild(head);
    const list = document.createElement('ul');
    list.className = 'lib-cross-list';
    for (const item of group.items) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'lib-cross-item';
      a.href = item.href;
      const title = document.createElement('span');
      title.className = 'lib-cross-item-title';
      title.textContent = item.title;
      a.appendChild(title);
      if (item.sub) {
        const sub = document.createElement('span');
        sub.className = 'lib-cross-item-sub';
        sub.textContent = item.sub;
        a.appendChild(sub);
      }
      if (item.kind === 'playlist' && item.playlistId) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          const plId = item.playlistId;
          clearCrossSearch();
          const btn = document.querySelector('.lib-tab[data-tab="playlists"]');
          if (btn) btn.click();
          openPlaylistDetail(plId);
        });
      }
      li.appendChild(a);
      list.appendChild(li);
    }
    sec.appendChild(list);
    if (group.total > group.items.length) {
      const more = document.createElement('p');
      more.className = 'lib-cross-more';
      more.textContent = 'ほか ' + (group.total - group.items.length)
        + '件は検索語を足すと絞り込めます';
      sec.appendChild(more);
    }
    groupsEl.appendChild(sec);
  }
}

function initCrossSearch() {
  const input = document.getElementById('libCrossInput');
  if (!input) return;
  renderCrossChips();
  input.addEventListener('input', () => {
    if (libCrossTimer) clearTimeout(libCrossTimer);
    libCrossTimer = setTimeout(() => { libCrossTimer = null; runCrossSearch(); }, 150);
  });
  input.addEventListener('search', runCrossSearch);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      clearCrossSearch();
    }
  });
  const clearBtn = document.getElementById('libCrossClear');
  if (clearBtn) clearBtn.addEventListener('click', () => {
    clearCrossSearch();
    input.focus();
  });
}

/* ===== SUBSCRIPTIONS: NEW VIDEOS =====
   v1.60: 新着フィードは登録チャンネルページ（/subscriptions）に集約した。
   ライブラリ側は登録チャンネルの管理（一覧・登録解除）に絞り、
   同じフィードを2か所で取得・描画する重複をなくした。
   キャッシュキーは登録解除時の無効化にだけ使う。 */
const SUBS_FRESH_CACHE_KEY = 'chocotube_subs_fresh';
const SUBS_FEED_CACHE_KEY = 'chocotube_subs_feed';

/* ===== TABS ===== */
function renderTabs() {
  document.querySelectorAll('.lib-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.lib-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('subsPanel').hidden = tab !== 'subs';
      document.getElementById('histPanel').hidden = tab !== 'history';
      document.getElementById('shortsHistPanel').hidden = tab !== 'shorts-history';
      document.getElementById('plPanel').hidden = tab !== 'playlists';
      document.getElementById('favPanel').hidden = tab !== 'favorites';
      document.getElementById('wlPanel').hidden = tab !== 'watchlater';
      const kind = document.getElementById('libKindFilter');
      if (kind) kind.value = tab;
    });
  });
}

/* ===== SUBSCRIPTIONS ===== */
function renderSubs() {
  const subs = getSubscriptions();
  const grid = document.getElementById('subsGrid');
  const empty = document.getElementById('subsEmpty');
  const count = document.getElementById('subsCount');

  count.textContent = subs.length > 0 ? subs.length : '';

  if (!subs.length) {
    empty.hidden = false;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  grid.innerHTML = '';

  subs.forEach(ch => {
    const card = document.createElement('div');
    card.className = 'lib-channel-card';

    const iconUrl = ch.authorThumbnails
      ? wsrv((ch.authorThumbnails.find(t => (t.width || 0) >= 88) || ch.authorThumbnails[0])?.url, 88)
      : '';

    const subsText = ch.subCountText
      ? `登録者 ${ch.subCountText}`
      : ch.subCount
        ? `登録者 ${formatSubs(ch.subCount)}`
        : '';

    card.innerHTML = `
      <a class="lib-channel-link" href="/channel?id=${encodeURIComponent(ch.authorId)}">
        ${iconUrl
          ? `<img class="lib-channel-avatar" src="${iconUrl}" alt="${escapeHtml(ch.author || '')}" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-channel-avatar-ph">${escapeHtml((ch.author || '?')[0])}</div>`
        }
        <div class="lib-channel-info">
          <div class="lib-channel-name">${escapeHtml(ch.author || '')}</div>
          ${subsText ? `<div class="lib-channel-subs">${escapeHtml(subsText)}</div>` : ''}
          <div class="lib-channel-date">登録日 ${formatLibDate(ch.subscribedAt)}</div>
        </div>
      </a>
      <button class="lib-unsub-btn" data-id="${escapeHtml(ch.authorId)}">登録解除</button>
    `;

    card.querySelector('.lib-unsub-btn').addEventListener('click', () => {
      toggleSubscription({ authorId: ch.authorId });
      renderSubs();
      // 登録解除したら新着フィードのキャッシュも捨てる
      // （登録チャンネルページ側で古い新着が残らないように）
      try { localStorage.removeItem(SUBS_FRESH_CACHE_KEY); } catch (_e) {}
      try { localStorage.removeItem(SUBS_FEED_CACHE_KEY); } catch (_e) {}
    });

    grid.appendChild(card);
  });
  applyLibSearch();
}

/* ===== HISTORY ===== */
/* v2.52 履歴の表示方法（日付別が既定／チャンネル別まとめ）と展開状態 */
const histExpandedChannels = new Set();
function currentHistView() {
  try { return abeLibNormalizeHistView(localStorage.getItem(ABE_LIB_HIST_VIEW_KEY)); }
  catch (_) { return 'date'; }
}
/* キュー追加の対象になる「表示中」の履歴（表示方法の順序＋ライブラリ内検索） */
function displayedHistoryItems(hist) {
  const ordered = currentHistView() === 'channel'
    ? abeLibGroupHistoryByChannel(hist).flatMap(g => g.items)
    : hist.slice();
  const q = libSearchQuery;
  if (!q) return ordered;
  return ordered.filter(v =>
    ((v.title || '') + ' ' + (v.author || '')).toLowerCase().includes(q));
}
function renderHistoryChannelGroups(hist) {
  const box = document.getElementById('histChannelGroups');
  if (!box) return;
  box.textContent = '';
  const q = libSearchQuery;
  for (const group of abeLibGroupHistoryByChannel(hist)) {
    const items = q
      ? group.items.filter(v =>
          ((v.title || '') + ' ' + (v.author || '')).toLowerCase().includes(q))
      : group.items;
    if (!items.length) continue;
    const sec = document.createElement('section');
    sec.className = 'lib-hist-channel';
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'lib-hist-channel-head';
    const expanded = histExpandedChannels.has(group.key);
    head.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const name = document.createElement('span');
    name.className = 'lib-hist-channel-name';
    name.textContent = group.author;
    const meta = document.createElement('span');
    meta.className = 'lib-hist-channel-meta';
    const totalText = group.knownCount
      ? '合計 ' + abeLibFormatTotalDuration(group.totalSec)
        + (group.knownCount < group.count
          ? '（長さ不明 ' + (group.count - group.knownCount) + '件を除く）' : '')
      : '合計時間は不明';
    meta.textContent = items.length + '件 ／ ' + totalText;
    const toggle = document.createElement('span');
    toggle.className = 'lib-hist-channel-toggle';
    toggle.textContent = expanded ? '閉じる' : '動画一覧を開く';
    head.appendChild(name);
    head.appendChild(meta);
    head.appendChild(toggle);
    const list = document.createElement('div');
    list.className = 'video-grid lib-hist-channel-list';
    list.hidden = !expanded;
    let rendered = false;
    const renderItems = () => {
      if (rendered) return;
      rendered = true;
      const missingIcons = [];
      items.forEach(v => {
        const card = createVideoCard(v);
        if (!card) return;
        const dateEl = document.createElement('div');
        dateEl.className = 'lib-hist-date';
        dateEl.textContent = formatLibDate(v.watchedAt);
        card.appendChild(dateEl);
        list.appendChild(card);
        if (!v.authorThumbnails && v.authorId) {
          missingIcons.push({ card, authorId: v.authorId });
        }
      });
      if (missingIcons.length > 0) fillMissingIcons(missingIcons);
    };
    if (expanded) renderItems();
    head.addEventListener('click', () => {
      const nowExpanded = list.hidden;
      list.hidden = !nowExpanded;
      head.setAttribute('aria-expanded', nowExpanded ? 'true' : 'false');
      toggle.textContent = nowExpanded ? '閉じる' : '動画一覧を開く';
      if (nowExpanded) {
        histExpandedChannels.add(group.key);
        renderItems();
      } else {
        histExpandedChannels.delete(group.key);
      }
    });
    sec.appendChild(head);
    sec.appendChild(list);
    box.appendChild(sec);
  }
}
function renderHistory() {
  const hist = getHistory();
  const grid = document.getElementById('histGrid');
  const empty = document.getElementById('histEmpty');
  const count = document.getElementById('histCount');
  const toolbar = document.getElementById('histToolbar');
  const clearBtn = document.getElementById('clearHistBtn');

  count.textContent = hist.length > 0 ? hist.length : '';

  const channelBox = document.getElementById('histChannelGroups');
  const viewSel = document.getElementById('histViewSelect');
  if (viewSel) viewSel.value = currentHistView();
  if (!hist.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    if (channelBox) { channelBox.hidden = true; channelBox.textContent = ''; }
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  /* v2.52 チャンネル別まとめ表示（既定の日付別は従来通り） */
  if (currentHistView() === 'channel') {
    grid.hidden = true;
    if (channelBox) {
      channelBox.hidden = false;
      renderHistoryChannelGroups(hist);
    }
    const clearBtnCh = document.getElementById('clearHistBtn');
    if (clearBtnCh) clearBtnCh.onclick = () => {
      if (confirm('視聴履歴をすべて削除しますか？')) {
        clearHistory();
        histExpandedChannels.clear();
        renderHistory();
      }
    };
    return;
  }
  grid.hidden = false;
  if (channelBox) { channelBox.hidden = true; channelBox.textContent = ''; }

  const missingIcons = [];
  // v2.35 日付グループ見出し（今日／昨日／今週／それ以前）
  for (const group of abeLibGroupHistory(hist, Date.now())) {
    const head = document.createElement('div');
    head.className = 'lib-hist-group-head';
    head.dataset.libGroupHead = '1';
    head.textContent = group.label + '（' + group.items.length + '件）';
    grid.appendChild(head);
    group.items.forEach(v => {
    const card = createVideoCard(v);
    if (card) {
      const dateEl = document.createElement('div');
      dateEl.className = 'lib-hist-date';
      dateEl.textContent = formatLibDate(v.watchedAt);
      card.appendChild(dateEl);
      // v1.4: 途中で止めた動画には「続きから」バッジを出す
      if (typeof getSavedPosition === 'function') {
        const pos = getSavedPosition(v.videoId);
        if (pos > 5) {
          const resumeEl = document.createElement('div');
          resumeEl.className = 'lib-hist-resume';
          resumeEl.textContent = '▶ 続きから ' + formatDuration(pos);
          card.appendChild(resumeEl);
        }
      }
      grid.appendChild(card);
      if (!v.authorThumbnails && v.authorId) {
        missingIcons.push({ card, authorId: v.authorId });
      }
    }
    });
  }
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);

  clearBtn.onclick = () => {
    if (confirm('視聴履歴をすべて削除しますか？')) {
      clearHistory();
      renderHistory();
    }
  };
  applyLibSearch();
}

/* ===== SHORTS HISTORY ===== */
function renderShortsHistory() {
  const hist = getShortsHistory();
  const grid = document.getElementById('shortsHistGrid');
  const empty = document.getElementById('shortsHistEmpty');
  const count = document.getElementById('shortsHistCount');
  const toolbar = document.getElementById('shortsHistToolbar');
  const clearBtn = document.getElementById('clearShortsHistBtn');

  count.textContent = hist.length > 0 ? hist.length : '';

  /* v2.42 ショートの続きから（シークレットモードでは出さない） */
  const resumeBtn = document.getElementById('shortsResumeBtn');
  let shortsResume = null;
  try {
    if (typeof abeShortsParseResume === 'function'
        && !(typeof isSecretMode === 'function' && isSecretMode())) {
      shortsResume = abeShortsParseResume(
        localStorage.getItem(ABE_SHORTS_RESUME_KEY), Date.now());
    }
  } catch (_) {}
  if (resumeBtn) {
    if (shortsResume) {
      resumeBtn.hidden = false;
      resumeBtn.href = '/shorts/' + encodeURIComponent(shortsResume.videoId) + '?resume=1';
      resumeBtn.textContent = '▶ ショートの続きから見る'
        + (shortsResume.title ? '（' + shortsResume.title.slice(0, 24) + '）' : '');
    } else {
      resumeBtn.hidden = true;
    }
  }

  if (!hist.length) {
    empty.hidden = false;
    toolbar.hidden = !shortsResume;
    if (clearBtn) clearBtn.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  if (clearBtn) clearBtn.hidden = false;
  grid.innerHTML = '';

  hist.forEach(v => {
    const thumb = (v.videoThumbnails || []).find(t => t.quality === 'medium' || t.quality === 'default') || (v.videoThumbnails || [])[0];
    const thumbUrl = thumb ? wsrv(thumb.url, 320) : '';
    const authorThumb = (v.authorThumbnails || []).find(t => (t.width || 0) >= 36) || (v.authorThumbnails || [])[0];
    const authorThumbUrl = authorThumb ? wsrv(authorThumb.url, 36) : '';

    const card = document.createElement('div');
    card.className = 'lib-shorts-hist-card';
    card.innerHTML = `
      <a class="lib-shorts-hist-link" href="/shorts/${encodeURIComponent(v.videoId)}">
        <div class="lib-shorts-hist-thumb">
          ${thumbUrl ? `<img src="${escapeHtml(thumbUrl)}" alt="" loading="lazy" />` : '<div class="lib-shorts-hist-thumb-ph"></div>'}
          <span class="lib-shorts-badge">Shorts</span>
        </div>
        <div class="lib-shorts-hist-info">
          <div class="lib-shorts-hist-title">${escapeHtml(v.title || '')}</div>
          <div class="lib-shorts-hist-meta">
            ${authorThumbUrl ? `<img class="lib-shorts-hist-avatar" src="${escapeHtml(authorThumbUrl)}" alt="" loading="lazy" />` : ''}
            <span>${escapeHtml(v.author || '')}</span>
          </div>
          <div class="lib-shorts-hist-date">${formatLibDate(v.watchedAt)}</div>
        </div>
      </a>
    `;
    grid.appendChild(card);
  });

  clearBtn.onclick = () => {
    if (confirm('ショートの視聴履歴をすべて削除しますか？')) {
      clearShortsHistory();
      renderShortsHistory();
    }
  };
  applyLibSearch();
}

/* ===== PLAYLISTS ===== */
let currentPlId = null;

/* v2.35 並び替え選択（端末に記憶。既定は現行順序） */
const LIB_PL_SORT_KEY = 'abe_lib_pl_sort';
function currentPlSort() {
  try { return abeLibNormalizePlSort(localStorage.getItem(LIB_PL_SORT_KEY)); }
  catch (_) { return 'updated'; }
}
function initPlaylistSort() {
  const sel = document.getElementById('plSortSelect');
  if (!sel) return;
  sel.value = currentPlSort();
  sel.addEventListener('change', () => {
    try { localStorage.setItem(LIB_PL_SORT_KEY, abeLibNormalizePlSort(sel.value)); } catch (_) {}
    renderPlaylistList();
  });
}

function renderPlaylistList() {
  const pls = abeLibSortPlaylists(getPlaylists(), currentPlSort());
  const sortSel = document.getElementById('plSortSelect');
  if (sortSel) sortSel.value = currentPlSort();
  const grid = document.getElementById('plGrid');
  const empty = document.getElementById('plEmpty');
  const count = document.getElementById('plCount');

  count.textContent = pls.length > 0 ? pls.length : '';

  document.getElementById('plListView').hidden = false;
  document.getElementById('plDetailView').hidden = true;

  if (!pls.length) {
    empty.hidden = false;
    grid.innerHTML = '';
    applyLibSearch();
    return;
  }
  empty.hidden = true;
  grid.innerHTML = '';

  pls.forEach(pl => {
    const videos = Array.isArray(pl.videos) ? pl.videos : [];
    const thumb = videos.length > 0 ? getThumbnailUrl(videos[0].videoId) : null;
    const card = document.createElement('div');
    card.className = 'lib-pl-card';
    card.innerHTML = `
      <div class="lib-pl-card-thumb">
        ${thumb
          ? `<img src="${thumb}" alt="" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-pl-card-thumb-empty"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg></div>`
        }
        <div class="lib-pl-card-count">${videos.length}本</div>
      </div>
      <div class="lib-pl-card-info">
        <div class="lib-pl-card-name">${escapeHtml(pl.name)}</div>
        <div class="lib-pl-card-date">作成日 ${formatLibDate(pl.createdAt)}</div>
      </div>
    `;
    card.addEventListener('click', () => openPlaylistDetail(pl.id));
    const wrap = document.createElement('div');
    wrap.className = 'lib-pl-card-wrap';
    wrap.appendChild(card);
    wrap.appendChild(makePinButton('playlist', pl.id));
    grid.appendChild(wrap);
  });
  applyLibSearch();
}

function openPlaylistDetail(id) {
  currentPlId = id;
  const pl = getPlaylist(id);
  if (!pl) return;

  document.getElementById('plListView').hidden = true;
  document.getElementById('plDetailView').hidden = false;
  document.getElementById('plDetailName').textContent = pl.name;
  document.getElementById('plDetailCount').textContent = `${pl.videos.length}本の動画`;
  /* v2.46: 開くたびに絞り込みは空へ戻す（並び替えは端末記憶のまま） */
  plDetailQuery = '';
  const searchInput = document.getElementById('plDetailSearch');
  if (searchInput) searchInput.value = '';
  const mergePanel = document.getElementById('plMergePanel');
  if (mergePanel) mergePanel.hidden = true;
  showPlDetailMsg('');

  document.getElementById('plBackBtn').onclick = () => {
    currentPlId = null;
    renderPlaylistList();
  };

  document.getElementById('plRenameBtn').onclick = () => {
    const newName = prompt('新しいプレイリスト名を入力してください', pl.name);
    if (newName && newName.trim()) {
      renamePlaylist(id, newName.trim());
      document.getElementById('plDetailName').textContent = newName.trim();
      renderPlaylistList();
    }
  };

  document.getElementById('plDeleteBtn').onclick = () => {
    if (confirm(`「${pl.name}」を削除しますか？`)) {
      deletePlaylist(id);
      currentPlId = null;
      renderPlaylistList();
    }
  };

  renderPlaylistDetail(id);
}

/* v2.46 プレイリスト内の絞り込み・並び替え表示（表示のみ・元順序不変）。
   並び替えは端末に記憶し、既定は登録順（従来表示）。 */
let plDetailQuery = '';
function currentPlVideoSort() {
  try { return abePlNormalizeVideoSort(localStorage.getItem(ABE_PL_VIDEO_SORT_KEY)); }
  catch (_) { return 'added'; }
}
function showPlDetailMsg(text) {
  const el = document.getElementById('plDetailMsg');
  if (el) el.textContent = text || '';
}
/* 合計時間・平均の長さ・チャンネル内訳（上位）を1行で表示する */
function renderPlDetailStats(pl) {
  const el = document.getElementById('plDetailStats');
  if (!el) return;
  const videos = pl && Array.isArray(pl.videos) ? pl.videos : [];
  if (!videos.length) { el.textContent = ''; return; }
  const st = abePlStats(videos);
  const parts = [`合計 ${abePlFormatDuration(st.totalSec)}`];
  if (st.knownCount) parts.push(`平均 ${abePlFormatDuration(st.avgSec)}`);
  if (st.knownCount < st.count) {
    parts.push(`長さ不明 ${st.count - st.knownCount}本`);
  }
  if (st.topChannels.length) {
    parts.push('チャンネル内訳: ' + st.topChannels
      .map(c => `${c.author} ${c.count}本`).join('・')
      + (st.channelCount > st.topChannels.length
        ? `（ほか${st.channelCount - st.topChannels.length}チャンネル）` : ''));
  }
  el.textContent = parts.join(' ／ ');
}

function renderPlaylistDetail(id) {
  const pl = getPlaylist(id);
  const listEl = document.getElementById('plDetailList');
  listEl.innerHTML = '';
  const sortSel = document.getElementById('plDetailSort');
  if (sortSel) sortSel.value = currentPlVideoSort();
  const viewCount = document.getElementById('plDetailViewCount');
  renderPlDetailStats(pl);

  if (!pl || !pl.videos.length) {
    listEl.innerHTML = `<div class="lib-empty" style="padding:3rem 0">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="40" height="40"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
      <p>動画がありません</p>
      <p class="lib-empty-hint">動画ページの「＋ プレイリスト」から追加できます</p>
    </div>`;
    document.getElementById('plDetailCount').textContent = '0本の動画';
    if (viewCount) viewCount.textContent = '';
    return;
  }

  document.getElementById('plDetailCount').textContent = `${pl.videos.length}本の動画`;

  const entries = abePlViewVideos(pl.videos, plDetailQuery, currentPlVideoSort());
  if (viewCount) {
    viewCount.textContent = plDetailQuery.trim()
      ? `${entries.length}件表示（全${pl.videos.length}本）`
      : `${pl.videos.length}本`;
  }
  if (!entries.length) {
    listEl.innerHTML = `<div class="lib-empty" style="padding:3rem 0">
      <p>条件に合う動画はありません</p>
      <p class="lib-empty-hint">検索の言葉を減らすか、検索欄を空にすると全${pl.videos.length}本が表示されます</p>
    </div>`;
    return;
  }

  entries.forEach(({ video: v, index: idx }) => {
    const thumb = getThumbnailUrl(v.videoId);
    const dur = formatDuration(v.lengthSeconds);
    const item = document.createElement('div');
    item.className = 'lib-pl-item';
    item.innerHTML = `
      <span class="lib-pl-item-num">${idx + 1}</span>
      <a class="lib-pl-item-link" href="/watch?v=${v.videoId}&list=${encodeURIComponent(id)}&index=${idx}">
        <div class="lib-pl-item-thumb-wrap">
          <img class="lib-pl-item-thumb" src="${thumb}" alt="" loading="lazy" onload="this.classList.add('loaded')" />
          ${dur ? `<span class="lib-pl-item-dur">${dur}</span>` : ''}
        </div>
        <div class="lib-pl-item-info">
          <div class="lib-pl-item-title">${escapeHtml(v.title || '')}</div>
          <div class="lib-pl-item-ch">${escapeHtml(v.author || '')}</div>
        </div>
      </a>
      <button class="lib-pl-item-remove" data-vid="${escapeHtml(v.videoId)}" title="プレイリストから削除">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    `;
    item.querySelector('.lib-pl-item-remove').addEventListener('click', () => {
      removeVideoFromPlaylist(id, v.videoId);
      renderPlaylistDetail(id);
    });
    listEl.appendChild(item);
  });
}

/* ===== v2.46 複製・統合・書き出し・読み込みの配線 ===== */
function openCreatedPlaylist(pl, msg) {
  renderPlaylistList();
  openPlaylistDetail(pl.id);
  showPlDetailMsg(msg);
}
function initPlaylistTools() {
  const searchInput = document.getElementById('plDetailSearch');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      plDetailQuery = searchInput.value;
      if (currentPlId) renderPlaylistDetail(currentPlId);
    });
  }
  const sortSel = document.getElementById('plDetailSort');
  if (sortSel) {
    sortSel.value = currentPlVideoSort();
    sortSel.addEventListener('change', () => {
      try {
        localStorage.setItem(ABE_PL_VIDEO_SORT_KEY,
          abePlNormalizeVideoSort(sortSel.value));
      } catch (_) {}
      if (currentPlId) renderPlaylistDetail(currentPlId);
    });
  }

  const dupBtn = document.getElementById('plDuplicateBtn');
  if (dupBtn) dupBtn.addEventListener('click', () => {
    if (!currentPlId) return;
    const copy = duplicatePlaylist(currentPlId);
    if (copy) {
      openCreatedPlaylist(copy,
        `複製しました（${copy.videos.length}本）。元のプレイリストはそのままです`);
    }
  });

  const exportTextBtn = document.getElementById('plExportTextBtn');
  if (exportTextBtn) exportTextBtn.addEventListener('click', () => {
    if (currentPlId && !exportPlaylistText(currentPlId)) {
      showPlDetailMsg('動画がありません');
    }
  });
  const exportM3uBtn = document.getElementById('plExportM3uBtn');
  if (exportM3uBtn) exportM3uBtn.addEventListener('click', () => {
    if (currentPlId && !exportPlaylistM3u(currentPlId)) {
      showPlDetailMsg('動画がありません');
    }
  });

  /* 統合パネル */
  const mergePanel = document.getElementById('plMergePanel');
  const mergeSelect = document.getElementById('plMergeSelect');
  const mergeName = document.getElementById('plMergeName');
  const mergeBtn = document.getElementById('plMergeBtn');
  if (mergeBtn && mergePanel && mergeSelect) {
    mergeBtn.addEventListener('click', () => {
      const others = getPlaylists().filter(p => p.id !== currentPlId);
      if (!others.length) {
        showPlDetailMsg('統合できる他のマイプレイリストがありません');
        return;
      }
      mergeSelect.innerHTML = '';
      others.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.name}（${Array.isArray(p.videos) ? p.videos.length : 0}本）`;
        mergeSelect.appendChild(opt);
      });
      if (mergeName) mergeName.value = '';
      mergePanel.hidden = false;
    });
    document.getElementById('plMergeCancel').addEventListener('click', () => {
      mergePanel.hidden = true;
    });
    document.getElementById('plMergeOk').addEventListener('click', () => {
      if (!currentPlId || !mergeSelect.value) return;
      const result = mergePlaylists(currentPlId, mergeSelect.value,
        mergeName ? mergeName.value : '');
      if (!result) {
        showPlDetailMsg('統合できませんでした');
        return;
      }
      mergePanel.hidden = true;
      openCreatedPlaylist(result.playlist,
        `統合しました（全${result.playlist.videos.length}本・重複${result.duplicates}本を除去）。元の2つはそのままです`);
    });
  }

  /* URL一覧の読み込みパネル（一覧ビュー） */
  const importPanel = document.getElementById('plImportPanel');
  const importBtn = document.getElementById('plImportBtn');
  if (importBtn && importPanel) {
    const nameInput = document.getElementById('plImportName');
    const textInput = document.getElementById('plImportText');
    const fileInput = document.getElementById('plImportFile');
    const msg = document.getElementById('plImportMsg');
    importBtn.addEventListener('click', () => {
      importPanel.hidden = !importPanel.hidden;
      if (!importPanel.hidden && textInput) textInput.focus();
    });
    document.getElementById('plImportCancel').addEventListener('click', () => {
      importPanel.hidden = true;
    });
    if (fileInput) fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => { if (textInput) textInput.value = String(reader.result || ''); };
      reader.onerror = () => { if (msg) msg.textContent = 'ファイルを読めませんでした'; };
      reader.readAsText(file);
      fileInput.value = '';
    });
    document.getElementById('plImportOk').addEventListener('click', () => {
      const text = textInput ? textInput.value : '';
      const parsed = abePlParseUrlList(text);
      if (!parsed.videos.length) {
        if (msg) {
          msg.textContent = `読み込めるURLがありませんでした（不正な行 ${parsed.invalid}件）`;
        }
        return;
      }
      const result = importPlaylistFromText(
        nameInput ? nameInput.value : '', text);
      if (!result) return;
      importPanel.hidden = true;
      if (textInput) textInput.value = '';
      if (nameInput) nameInput.value = '';
      const notes = [`${result.added}本を読み込みました`];
      if (result.invalid) notes.push(`不正な行 ${result.invalid}件を除外`);
      if (result.duplicates) notes.push(`重複 ${result.duplicates}件を除外`);
      if (result.truncated) notes.push(`上限を超えた ${result.truncated}件を除外`);
      openCreatedPlaylist(result.playlist, notes.join('・'));
    });
  }
}

/* ===== NEW PLAYLIST MODAL ===== */
function initNewPlaylistModal() {
  const modal = document.getElementById('newPlModal');
  const input = document.getElementById('newPlInput');
  const okBtn = document.getElementById('newPlOk');
  const cancelBtn = document.getElementById('newPlCancel');

  document.getElementById('newPlBtn').addEventListener('click', () => {
    input.value = '';
    if (typeof window.abeOpenDialog === 'function') {
      window.abeOpenDialog(modal, { initialFocus: input });
    } else {
      modal.hidden = false;
      setTimeout(() => input.focus(), 50);
    }
  });

  function closeModal() {
    if (typeof window.abeCloseDialog === 'function') window.abeCloseDialog(modal);
    else modal.hidden = true;
  }

  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

  okBtn.addEventListener('click', () => {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    createPlaylist(name);
    closeModal();
    renderPlaylistList();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') okBtn.click();
    if (e.key === 'Escape') closeModal();
  });
}

/* ===== IMPORT / EXPORT ===== */
/* v2.37 整理・削除のあとに画面全体を描き直す（開いているプレイリスト詳細は保つ） */
function renderAllLibrary() {
  renderSubs();
  renderHistory();
  renderShortsHistory();
  renderPlaylistList();
  if (currentPlId && getPlaylist(currentPlId)) openPlaylistDetail(currentPlId);
  renderFavorites();
  renderWatchLater();
  renderPinnedShelf();
  renderResumeShelf();
  renderStatsPanel();
  runCrossSearch();
}

function initImportExport() {
  document.getElementById('exportBtn').addEventListener('click', () => {
    exportLibrary();
  });

  // v2.37 書き出し・整理パック（端末内処理のみ）
  const libMsg = document.getElementById('importMsg');
  const showLibMsg = (text) => {
    if (!libMsg) return;
    libMsg.textContent = text;
    libMsg.className = 'lib-import-msg lib-import-ok';
  };
  const csvBtn = document.getElementById('exportHistoryCsvBtn');
  if (csvBtn && typeof exportHistoryCsv === 'function') {
    csvBtn.addEventListener('click', () => {
      showLibMsg(exportHistoryCsv()
        ? '履歴をCSVで書き出しました'
        : '視聴履歴が空のため、書き出すものがありません');
    });
  }
  const savedBtn = document.getElementById('exportSavedListsBtn');
  if (savedBtn && typeof exportSavedListsText === 'function') {
    savedBtn.addEventListener('click', () => {
      showLibMsg(exportSavedListsText()
        ? '保存一覧をテキストで書き出しました'
        : 'お気に入り・あとで見る・マイプレイリストが空のため、書き出すものがありません');
    });
  }
  const dedupeBtn = document.getElementById('dedupeLibraryBtn');
  if (dedupeBtn && typeof dedupeLibrary === 'function') {
    dedupeBtn.addEventListener('click', () => {
      if (!confirm('履歴・お気に入り・あとで見る・登録チャンネル・マイプレイリストの中の重複を取り除きますか？（新しい方を残します）')) return;
      const c = dedupeLibrary();
      const parts = [
        ['視聴履歴', c.history], ['ショート履歴', c.shorts],
        ['お気に入り', c.favorites], ['あとで見る', c.watchLater],
        ['登録チャンネル', c.subscriptions], ['プレイリスト内', c.playlistVideos],
      ].filter(([, n]) => n > 0).map(([label, n]) => `${label} ${n}件`);
      showLibMsg(c.total
        ? `重複を ${c.total} 件取り除きました（${parts.join('・')}）`
        : '重複はありませんでした');
      renderAllLibrary();
    });
  }
  const pruneBtn = document.getElementById('pruneOldHistoryBtn');
  if (pruneBtn && typeof pruneOldHistory === 'function') {
    pruneBtn.addEventListener('click', () => {
      if (!confirm('90日より古い視聴履歴とショート履歴を削除しますか？この操作は戻せません。')) return;
      const c = pruneOldHistory(90);
      showLibMsg(c.total
        ? `90日より古い履歴を ${c.total} 件削除しました（視聴履歴 ${c.history}件・ショート履歴 ${c.shorts}件）`
        : '90日より古い履歴はありませんでした');
      renderAllLibrary();
    });
  }

  // v2.19 アカウント同期（個人／owner のみ。対象外なら理由を表示）
  const syncBtn = document.getElementById('syncNowBtn');
  const syncMsg = document.getElementById('syncMsg');
  if (syncBtn && syncMsg && typeof syncLibraryNow === 'function') {
    const showSyncState = () => {
      const st = librarySyncStatus();
      if (st.disabled) {
        syncMsg.textContent = '同期は個人アカウント／ownerのみ';
      } else if (st.lastSyncAt) {
        syncMsg.textContent = '同期済み ' + new Date(st.lastSyncAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
      }
    };
    showSyncState();
    setTimeout(showSyncState, 4000);
    syncBtn.addEventListener('click', async () => {
      syncMsg.textContent = '同期中...';
      const ok = await syncLibraryNow();
      if (ok) {
        renderSubs(); renderHistory(); renderShortsHistory();
        renderPlaylistList(); renderFavorites();
      }
      showSyncState();
      if (!ok && !librarySyncStatus().disabled) syncMsg.textContent = '同期に失敗しました';
    });
  }

  const input = document.getElementById('importInput');
  const msg = document.getElementById('importMsg');

  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    msg.textContent = '読み込み中...';
    msg.className = 'lib-import-msg';
    try {
      await importLibrary(file);
      msg.textContent = '読み込み完了！';
      msg.className = 'lib-import-msg lib-import-ok';
      renderSubs();
      renderHistory();
      renderShortsHistory();
      renderPlaylistList();
      renderFavorites();
    } catch {
      msg.textContent = '読み込みに失敗しました';
      msg.className = 'lib-import-msg lib-import-err';
    }
    input.value = '';
    setTimeout(() => { msg.textContent = ''; msg.className = 'lib-import-msg'; }, 3000);
  });
}

/* ===== FAVORITES ===== */
let currentFavTab = 'videos';

function initFavSubtabs() {
  document.querySelectorAll('.lib-fav-subtab').forEach(btn => {
    btn.addEventListener('click', () => {
      currentFavTab = btn.dataset.favtab;
      document.querySelectorAll('.lib-fav-subtab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('favVideosPanel').hidden = currentFavTab !== 'videos';
      document.getElementById('favPlPanel').hidden = currentFavTab !== 'playlists';
      document.getElementById('favMixPanel').hidden = currentFavTab !== 'mixes';
    });
  });
}

function renderFavorites() {
  initFavSubtabs();
  renderFavVideos();
  renderFavPlaylists();
  renderFavMixes();

  const total = getFavorites().length + getFavoritePlaylists().length + getFavoriteMixes().length;
  document.getElementById('favCount').textContent = total > 0 ? total : '';
  applyLibSearch();
}

function renderFavVideos() {
  const favs = getFavorites();
  const grid = document.getElementById('favGrid');
  const empty = document.getElementById('favEmpty');
  const toolbar = document.getElementById('favToolbar');
  const clearBtn = document.getElementById('clearFavBtn');
  /* v2.52 絞り込み・並び替え表示（表示のみ・追加順の元データは不変） */
  const tools = document.getElementById('favViewTools');
  const sortSel = document.getElementById('favSort');
  const viewCount = document.getElementById('favViewCount');
  if (tools) tools.hidden = !favs.length;
  if (sortSel) sortSel.value = currentLibViewSort(ABE_LIB_FAV_SORT_KEY);
  const entries = abeLibViewVideos(favs, favViewQuery,
    currentLibViewSort(ABE_LIB_FAV_SORT_KEY));
  if (viewCount) {
    viewCount.textContent = favs.length
      ? (favViewQuery.trim()
        ? entries.length + '件表示（全' + favs.length + '件）'
        : favs.length + '件')
      : '';
  }

  if (!favs.length) {
    restoreLibEmptyText(empty);
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  toolbar.hidden = false;
  grid.innerHTML = '';
  if (!entries.length) {
    setLibEmptyNoMatch(empty);
    empty.hidden = false;
    clearBtn.onclick = () => {
      if (confirm('お気に入りの動画をすべて削除しますか？')) {
        clearFavorites();
        renderFavVideos();
        updateFavCount();
        renderPinnedShelf();
      }
    };
    return;
  }
  restoreLibEmptyText(empty);
  empty.hidden = true;

  const missingIcons = [];
  entries.forEach(({ video: v }) => {
    const card = createVideoCard(v);
    if (card) {
      const wrap = document.createElement('div');
      wrap.className = 'fav-card-wrap';
      const delBtn = document.createElement('button');
      delBtn.className = 'fav-del-btn';
      delBtn.title = 'お気に入りから削除';
      delBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      delBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeFavorite(v.videoId);
        renderFavVideos();
        updateFavCount();
        renderPinnedShelf();
      });
      wrap.appendChild(card);
      wrap.appendChild(delBtn);
      wrap.appendChild(makePinButton('fav-video', v.videoId));
      grid.appendChild(wrap);
      if (!v.authorThumbnails && v.authorId) {
        missingIcons.push({ card, authorId: v.authorId });
      }
    }
  });
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);

  clearBtn.onclick = () => {
    if (confirm('お気に入りの動画をすべて削除しますか？')) {
      clearFavorites();
      renderFavVideos();
      updateFavCount();
      renderPinnedShelf();
    }
  };
}

function renderFavPlaylists() {
  const favs = getFavoritePlaylists();
  const grid = document.getElementById('favPlGrid');
  const empty = document.getElementById('favPlEmpty');
  const toolbar = document.getElementById('favPlToolbar');
  const clearBtn = document.getElementById('clearFavPlBtn');

  if (!favs.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  favs.forEach(pl => {
    const card = document.createElement('a');
    card.className = 'lib-pl-card fav-pl-card';
    card.href = `/playlist?list=${encodeURIComponent(pl.playlistId)}`;
    const thumb = pl.thumbnail || '';
    card.innerHTML = `
      <div class="lib-pl-card-thumb">
        ${thumb
          ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-pl-card-thumb-empty"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg></div>`
        }
        ${pl.videoCount != null ? `<div class="lib-pl-card-count">${pl.videoCount}本</div>` : ''}
      </div>
      <div class="lib-pl-card-info">
        <div class="lib-pl-card-name">${escapeHtml(pl.title || '')}</div>
        ${pl.author ? `<div class="lib-pl-card-date">${escapeHtml(pl.author)}</div>` : ''}
        <div class="lib-pl-card-date">追加日 ${formatLibDate(pl.favoritedAt)}</div>
      </div>
    `;
    const wrap = document.createElement('div');
    wrap.className = 'fav-card-wrap';
    const delBtn = document.createElement('button');
    delBtn.className = 'fav-del-btn';
    delBtn.title = 'お気に入りから削除';
    delBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeFavoritePlaylist(pl.playlistId);
      renderFavPlaylists();
      updateFavCount();
    });
    wrap.appendChild(card);
    wrap.appendChild(delBtn);
    grid.appendChild(wrap);
  });

  clearBtn.onclick = () => {
    if (confirm('お気に入りのプレイリストをすべて削除しますか？')) {
      clearFavoritePlaylists();
      renderFavPlaylists();
      updateFavCount();
    }
  };
}

function renderFavMixes() {
  const favs = getFavoriteMixes();
  const grid = document.getElementById('favMixGrid');
  const empty = document.getElementById('favMixEmpty');
  const toolbar = document.getElementById('favMixToolbar');
  const clearBtn = document.getElementById('clearFavMixBtn');

  if (!favs.length) {
    empty.hidden = false;
    toolbar.hidden = true;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  toolbar.hidden = false;
  grid.innerHTML = '';

  favs.forEach(mix => {
    const card = document.createElement('a');
    card.className = 'lib-pl-card fav-pl-card';
    card.href = `/mix?id=${encodeURIComponent(mix.mixId)}`;
    const thumb = mix.thumbnail || '';
    card.innerHTML = `
      <div class="lib-pl-card-thumb">
        ${thumb
          ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" onload="this.classList.add('loaded')" />`
          : `<div class="lib-pl-card-thumb-empty"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/></svg></div>`
        }
        ${mix.videoCount != null ? `<div class="lib-pl-card-count">${mix.videoCount}本</div>` : ''}
      </div>
      <div class="lib-pl-card-info">
        <div class="lib-pl-card-name">${escapeHtml(mix.title || '')}</div>
        <div class="lib-pl-card-date">追加日 ${formatLibDate(mix.favoritedAt)}</div>
      </div>
    `;
    const wrap = document.createElement('div');
    wrap.className = 'fav-card-wrap';
    const delBtn = document.createElement('button');
    delBtn.className = 'fav-del-btn';
    delBtn.title = 'お気に入りから削除';
    delBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeFavoriteMix(mix.mixId);
      renderFavMixes();
      updateFavCount();
    });
    wrap.appendChild(card);
    wrap.appendChild(delBtn);
    grid.appendChild(wrap);
  });

  clearBtn.onclick = () => {
    if (confirm('お気に入りのミックスをすべて削除しますか？')) {
      clearFavoriteMixes();
      renderFavMixes();
      updateFavCount();
    }
  };
}

function updateFavCount() {
  const total = getFavorites().length + getFavoritePlaylists().length + getFavoriteMixes().length;
  document.getElementById('favCount').textContent = total > 0 ? total : '';
}

/* ===== HELPERS ===== */
function formatLibDate(ts) {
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

/* ===== WATCH LATER + RESUME SHELF (v2.24) ===== */
function renderWatchLater() {
  const list = (typeof getWatchLater === 'function') ? getWatchLater() : [];
  const grid = document.getElementById('wlGrid');
  const empty = document.getElementById('wlEmpty');
  const count = document.getElementById('wlCount');
  const toolbar = document.getElementById('wlToolbar');
  if (!grid || !empty || !count) return;
  count.textContent = list.length > 0 ? list.length : '';
  if (toolbar) toolbar.hidden = !list.length;
  /* v2.52 絞り込み・並び替え表示（表示のみ・追加順の元データは不変） */
  const tools = document.getElementById('wlViewTools');
  const sortSel = document.getElementById('wlSort');
  const viewCount = document.getElementById('wlViewCount');
  if (tools) tools.hidden = !list.length;
  if (sortSel) sortSel.value = currentLibViewSort(ABE_LIB_WL_SORT_KEY);
  const entries = abeLibViewVideos(list, wlViewQuery,
    currentLibViewSort(ABE_LIB_WL_SORT_KEY));
  if (viewCount) {
    viewCount.textContent = list.length
      ? (wlViewQuery.trim()
        ? entries.length + '件表示（全' + list.length + '件）'
        : list.length + '件')
      : '';
  }
  if (!list.length) {
    restoreLibEmptyText(empty);
    empty.hidden = false;
  } else if (!entries.length) {
    setLibEmptyNoMatch(empty);
    empty.hidden = false;
  } else {
    restoreLibEmptyText(empty);
    empty.hidden = true;
  }
  grid.innerHTML = '';
  entries.forEach(({ video: v }) => {
    const card = createVideoCard(v);
    if (card) grid.appendChild(card);
  });
  const clearBtn = document.getElementById('clearWlBtn');
  if (clearBtn) clearBtn.onclick = () => {
    if (confirm('「あとで見る」をすべて削除しますか？')) {
      clearWatchLater();
      renderWatchLater();
    }
  };
  const pruneBtn = document.getElementById('wlPruneBtn');
  if (pruneBtn) pruneBtn.onclick = () => {
    const n = pruneWatchedWatchLater();
    const msg = document.getElementById('wlMsg');
    if (msg) msg.textContent = n ? `視聴済み ${n} 件を取り除きました` : '視聴済みはありません';
    renderWatchLater();
  };
  applyLibSearch();
}

function renderResumeShelf() {
  const shelf = document.getElementById('resumeShelf');
  const scroll = document.getElementById('resumeScroll');
  const count = document.getElementById('resumeCount');
  if (!shelf || !scroll || typeof getResumeList !== 'function') return;
  const items = getResumeList(12);
  shelf.hidden = !items.length;
  if (count) count.textContent = items.length ? items.length + '件' : '';
  scroll.innerHTML = '';
  items.forEach(v => {
    const card = createVideoCard(v);
    if (!card) return;
    card.href = `/watch?v=${encodeURIComponent(v.videoId)}&t=${v.resumeAt}`;
    const meta = document.createElement('div');
    meta.className = 'resume-meta';
    meta.textContent = '▶ ' + formatDuration(v.resumeAt) + ' から'
      + (v.resumePct != null ? `（${v.resumePct}%）` : '');
    card.appendChild(meta);
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'resume-remove-btn';
    rm.textContent = '×';
    rm.title = '続きから外す';
    rm.setAttribute('aria-label', '続きから外す');
    rm.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearSavedPosition(v.videoId);
      renderResumeShelf();
      renderHistory();
    });
    card.appendChild(rm);
    scroll.appendChild(card);
  });
}

/* ===== v2.28 視聴統計・保存した検索・検索履歴 ===== */
function _statsChip(href, text, sub, onDelete, deleteLabel) {
  const chip = document.createElement('span');
  chip.className = 'stats-chip';
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  chip.appendChild(a);
  if (sub) {
    const sp = document.createElement('span');
    sp.className = 'ss-filter';
    sp.textContent = sub;
    chip.appendChild(sp);
  }
  if (onDelete) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'stats-chip-del';
    del.textContent = '×';
    del.title = deleteLabel || '削除';
    del.setAttribute('aria-label', deleteLabel || '削除');
    del.addEventListener('click', onDelete);
    chip.appendChild(del);
  }
  return chip;
}

function renderStatsPanel() {
  const grid = document.getElementById('statsGrid');
  if (!grid || typeof computeLibraryStats !== 'function') return;
  const st = computeLibraryStats();
  const hours = Math.floor(st.totalLengthSec / 3600);
  const mins = Math.round((st.totalLengthSec % 3600) / 60);
  const items = [
    [st.history, '視聴履歴'],
    [st.last7d, '直近7日に見た'],
    [st.last30d, '直近30日に見た'],
    [hours ? hours + '時間' + mins + '分' : mins + '分', '履歴の合計時間'],
    [st.shorts, 'ショート履歴'],
    [st.favorites, 'お気に入り'],
    [st.watchLater, 'あとで見る'],
    [st.subscriptions, '登録チャンネル'],
    [st.savedSearches, '保存した検索'],
  ];
  grid.textContent = '';
  for (const [num, label] of items) {
    const box = document.createElement('div');
    box.className = 'stats-item';
    const n = document.createElement('div');
    n.className = 'stats-num';
    n.textContent = String(num);
    const l = document.createElement('div');
    l.className = 'stats-label';
    l.textContent = label;
    box.appendChild(n); box.appendChild(l);
    grid.appendChild(box);
  }
  const top = document.getElementById('statsTopChannels');
  if (top) {
    top.textContent = '';
    if (st.topChannels.length) {
      const h = document.createElement('p');
      h.className = 'stats-sub';
      h.textContent = 'よく見るチャンネル';
      top.appendChild(h);
      for (const c of st.topChannels) {
        top.appendChild(_statsChip(
          '/search?q=' + encodeURIComponent(c.author), c.author, c.count + '本', null));
      }
    }
  }
  const saved = document.getElementById('statsSavedSearches');
  if (saved) {
    saved.textContent = '';
    const list = getSavedSearches();
    if (list.length) {
      const h = document.createElement('p');
      h.className = 'stats-sub';
      h.textContent = '保存した検索';
      saved.appendChild(h);
      for (const entry of list) {
        saved.appendChild(_statsChip(savedSearchUrl(entry), entry.q,
          savedSearchFilterLabel(entry),
          () => { removeSavedSearch(entry); renderStatsPanel(); },
          '保存した検索を削除'));
      }
    }
  }
  const hist = document.getElementById('statsSearchHistory');
  if (hist) {
    hist.textContent = '';
    const terms = getSearchHistory();
    if (terms.length) {
      const h = document.createElement('p');
      h.className = 'stats-sub';
      h.textContent = '検索履歴';
      hist.appendChild(h);
      for (const term of terms) {
        hist.appendChild(_statsChip('/search?q=' + encodeURIComponent(term), term, '',
          () => { removeSearchHistoryTerm(term); renderStatsPanel(); },
          '検索履歴から削除'));
      }
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'stats-clear';
      clear.textContent = '検索履歴をすべて削除';
      clear.addEventListener('click', () => {
        if (confirm('検索履歴をすべて削除しますか？')) {
          clearSearchHistory();
          renderStatsPanel();
        }
      });
      hist.appendChild(clear);
    }
  }
}
/* v2.30: 時刻付きメモ横断検索。タイトルは履歴・お気に入り・あとで見るから引く。 */
function renderNotesPanel() {
  const input = document.getElementById('notesSearchInput');
  const listEl = document.getElementById('notesList');
  const countEl = document.getElementById('notesCount');
  if (!input || !listEl || typeof searchAllVideoNotes !== 'function') return;
  const titles = {};
  for (const src of [getHistory, getFavorites, getWatchLater]) {
    try {
      for (const v of src()) {
        if (v && v.videoId && v.title && !titles[v.videoId]) titles[v.videoId] = v.title;
      }
    } catch {}
  }
  const fmt = (sec) => {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  };
  const render = () => {
    const total = countAllVideoNotes();
    const rows = searchAllVideoNotes(input.value);
    countEl.textContent = total
      ? 'メモ全' + total + '件' + (input.value.trim() ? '中 ' + rows.length + '件が一致' : '（新しい順）')
      : 'まだメモがありません。動画ページで時刻にメモを付けられます';
    listEl.textContent = '';
    for (const n of rows) {
      const row = document.createElement('div'); row.className = 'notes-row';
      const time = document.createElement('a');
      time.className = 'notes-time';
      time.href = '/watch?v=' + encodeURIComponent(n.videoId) + '&t=' + n.t;
      time.textContent = fmt(n.t);
      const main = document.createElement('div'); main.className = 'notes-main';
      const text = document.createElement('div'); text.className = 'notes-text';
      text.textContent = n.text;
      const vid = document.createElement('div'); vid.className = 'notes-video';
      const va = document.createElement('a');
      va.href = '/watch?v=' + encodeURIComponent(n.videoId);
      va.textContent = titles[n.videoId] || n.videoId;
      vid.appendChild(va);
      main.appendChild(text); main.appendChild(vid);
      row.appendChild(time); row.appendChild(main);
      listEl.appendChild(row);
    }
  };
  input.addEventListener('input', render);
  render();
}

/* ===== v2.52 ライブラリ仕上げ（UI配線・端末内処理のみ） =====
   お気に入り／あとで見るの絞り込み・並び替え表示（端末記憶・元データ不変）、
   履歴のチャンネル別まとめ切替と一括キュー追加、ピン留め棚（最大10件）。 */
let favViewQuery = '';
let wlViewQuery = '';

function currentLibViewSort(key) {
  try { return abeLibNormalizeViewSort(localStorage.getItem(key)); }
  catch (_) { return 'added'; }
}

function getLibPins() {
  try {
    return abeLibNormalizePins(JSON.parse(localStorage.getItem(ABE_LIB_PINS_KEY) || '[]'));
  } catch (_) { return []; }
}
function saveLibPins(pins) {
  try {
    localStorage.setItem(ABE_LIB_PINS_KEY,
      JSON.stringify(abeLibNormalizePins(pins)));
  } catch (_) {}
}
function showPinnedMsg(text) {
  const el = document.getElementById('pinnedMsg');
  if (el) el.textContent = text || '';
}
/* 画面上のピン留めボタンの表示を現在の保存状態にそろえる */
function syncPinButtons() {
  const pins = getLibPins();
  document.querySelectorAll('[data-pin-kind]').forEach(btn => {
    const pinned = abeLibIsPinned(pins, btn.dataset.pinKind, btn.dataset.pinId);
    btn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    btn.textContent = pinned ? 'ピン留め中' : 'ピン留め';
    btn.title = pinned ? 'ピン留めを外す' : 'ライブラリ上部にピン留めする';
  });
}
function makePinButton(kind, id) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'lib-pin-btn';
  btn.dataset.pinKind = kind;
  btn.dataset.pinId = id;
  const pinned = abeLibIsPinned(getLibPins(), kind, id);
  btn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
  btn.textContent = pinned ? 'ピン留め中' : 'ピン留め';
  btn.title = pinned ? 'ピン留めを外す' : 'ライブラリ上部にピン留めする';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleLibPin(kind, id);
  });
  return btn;
}
function toggleLibPin(kind, id) {
  const result = abeLibTogglePin(getLibPins(), kind, id, Date.now());
  if (result.error === 'full') {
    showPinnedMsg('ピン留めは最大' + ABE_LIB_PIN_MAX
      + '件までです。どれかを外してから追加してください');
    const shelf = document.getElementById('pinnedShelf');
    if (shelf) shelf.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (result.error) return;
  saveLibPins(result.pins);
  showPinnedMsg(result.pinned ? 'ピン留めしました' : 'ピン留めを外しました');
  renderPinnedShelf();
  syncPinButtons();
}

function renderPinnedShelf() {
  const shelf = document.getElementById('pinnedShelf');
  const grid = document.getElementById('pinnedGrid');
  const count = document.getElementById('pinnedCount');
  if (!shelf || !grid) return;
  const favorites = (typeof getFavorites === 'function') ? getFavorites() : [];
  const playlists = (typeof getPlaylists === 'function') ? getPlaylists() : [];
  /* 本体が消えたピンは取り除いて上限の空きを戻す */
  const stored = getLibPins();
  const pruned = abeLibPrunePins(stored, favorites, playlists);
  if (pruned.length !== stored.length) saveLibPins(pruned);
  const resolved = abeLibResolvePins(pruned, favorites, playlists);
  shelf.hidden = !resolved.length;
  if (count) {
    count.textContent = resolved.length
      ? resolved.length + '件（最大' + ABE_LIB_PIN_MAX + '件）' : '';
  }
  grid.textContent = '';
  const missingIcons = [];
  for (const item of resolved) {
    const wrap = document.createElement('div');
    wrap.className = 'lib-pinned-item';
    if (item.kind === 'fav-video') {
      const card = createVideoCard(item.video);
      if (!card) continue;
      wrap.appendChild(card);
      if (!item.video.authorThumbnails && item.video.authorId) {
        missingIcons.push({ card, authorId: item.video.authorId });
      }
    } else {
      const pl = item.playlist;
      const videos = Array.isArray(pl.videos) ? pl.videos : [];
      const thumb = videos.length > 0 ? getThumbnailUrl(videos[0].videoId) : null;
      const card = document.createElement('div');
      card.className = 'lib-pl-card';
      card.innerHTML = `
        <div class="lib-pl-card-thumb">
          ${thumb
            ? `<img src="${thumb}" alt="" loading="lazy" onload="this.classList.add('loaded')" />`
            : `<div class="lib-pl-card-thumb-empty"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg></div>`
          }
          <div class="lib-pl-card-count">${videos.length}本</div>
        </div>
        <div class="lib-pl-card-info">
          <div class="lib-pl-card-name">${escapeHtml(pl.name)}</div>
          <div class="lib-pl-card-date">作成日 ${formatLibDate(pl.createdAt)}</div>
        </div>
      `;
      card.addEventListener('click', () => {
        const btn = document.querySelector('.lib-tab[data-tab="playlists"]');
        if (btn) btn.click();
        openPlaylistDetail(pl.id);
      });
      wrap.appendChild(card);
    }
    const kindLabel = document.createElement('div');
    kindLabel.className = 'lib-pinned-kind';
    kindLabel.textContent = item.kind === 'fav-video'
      ? 'お気に入りの動画' : 'マイプレイリスト';
    wrap.appendChild(kindLabel);
    wrap.appendChild(makePinButton(item.kind, item.id));
    grid.appendChild(wrap);
  }
  if (missingIcons.length > 0) fillMissingIcons(missingIcons);
}

function initLibViewTools() {
  const wireView = (searchId, sortId, sortKey, setQuery, render) => {
    const search = document.getElementById(searchId);
    if (search) {
      search.addEventListener('input', () => {
        setQuery(search.value);
        render();
        applyLibSearch();
      });
    }
    const sort = document.getElementById(sortId);
    if (sort) {
      sort.value = currentLibViewSort(sortKey);
      sort.addEventListener('change', () => {
        try {
          localStorage.setItem(sortKey, abeLibNormalizeViewSort(sort.value));
        } catch (_) {}
        render();
        applyLibSearch();
      });
    }
  };
  wireView('favSearch', 'favSort', ABE_LIB_FAV_SORT_KEY,
    q => { favViewQuery = q; }, renderFavVideos);
  wireView('wlSearch', 'wlSort', ABE_LIB_WL_SORT_KEY,
    q => { wlViewQuery = q; }, renderWatchLater);

  const histViewSel = document.getElementById('histViewSelect');
  if (histViewSel) {
    histViewSel.value = currentHistView();
    histViewSel.addEventListener('change', () => {
      try {
        localStorage.setItem(ABE_LIB_HIST_VIEW_KEY,
          abeLibNormalizeHistView(histViewSel.value));
      } catch (_) {}
      renderHistory();
    });
  }
  const queueBtn = document.getElementById('histQueueBtn');
  if (queueBtn) {
    queueBtn.addEventListener('click', () => {
      const msg = document.getElementById('histMsg');
      const targets = abeLibTopForQueue(
        displayedHistoryItems(getHistory()), ABE_LIB_QUEUE_BULK_MAX);
      if (!targets.length || typeof addToPlayQueue !== 'function') {
        if (msg) msg.textContent = 'キューに追加できる動画がありません';
        return;
      }
      let queueLen = 0;
      for (const v of targets) {
        const n = addToPlayQueue(v);
        if (n >= 0) queueLen = n;
      }
      if (msg) {
        msg.textContent = '表示中の上位' + targets.length
          + '件を再生キューに追加しました（キュー全' + queueLen + '件）';
      }
    });
  }
}

})();
