let _headerSearchInitialized = false;

function initHeaderSearch(options) {
  if (_headerSearchInitialized) return;
  _headerSearchInitialized = true;

  const onSubmit = (options && options.onSubmit) || function(q) {
    window.location.href = buildSearchUrl({ q });
  };

  const searchInput = document.getElementById('searchInput');
  const suggestionList = document.getElementById('suggestions');
  const form = document.getElementById('searchForm');

  if (!searchInput || !form) return;
  searchInput.setAttribute('aria-autocomplete', 'list');
  searchInput.setAttribute('aria-controls', 'suggestions');
  searchInput.setAttribute('aria-expanded', 'false');
  if (suggestionList) suggestionList.setAttribute('role', 'listbox');

  // 「/」キーでヘッダー検索にフォーカス（YouTube と同じ操作感）
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  });

  let suggestTimer = null;

  function decodeHtml(str) {
    const el = document.createElement('textarea');
    el.innerHTML = str;
    return el.value;
  }

  // v1.47 体感速度改善：候補表示を段階表示にする。
  // 以前は Promise.allSettled で2系統の遅い方に合わせていたうえ、Invidious
  // 候補は fetchMain（20秒タイムアウト＋リトライ）経由だったため、候補が
  // 出るまで最悪で数十秒待たされることがあった。Google Suggest が返った
  // 時点でまず表示し、Invidious 側が返ったらマージして差し替える。
  // Invidious 候補は候補表示専用の単発・短めタイムアウトで取る（失敗して
  // も Google Suggest 側で補えるので、リトライはしない）。
  let _suggestSeq = 0;

  function fetchInvSuggestions(q) {
    return fetch(`/proxy/main/api/search/suggestions?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(4000) })
      .then(r => (r.ok ? r.json() : null))
      .then(v => {
        if (!v) return [];
        const s = v.suggestions || (Array.isArray(v) ? v : []);
        return Array.isArray(s) ? s : [];
      })
      .catch(() => []);
  }

  function fetchGoogleSuggestions(q) {
    return fetch(`/api/suggestions?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(6000) })
      .then(r => (r.ok ? r.json() : { suggestions: [] }))
      .then(v => (v && Array.isArray(v.suggestions)) ? v.suggestions : [])
      .catch(() => []);
  }

  function mergeSuggestions(invSugg, gsSugg) {
    const seen = new Set();
    const merged = [];
    for (const s of [...invSugg, ...gsSugg]) {
      if (typeof s === 'string' && !seen.has(s)) { seen.add(s); merged.push(s); }
    }
    return merged;
  }

  function requestSuggestions(q, render) {
    if (!q) { render([]); return; }
    const seq = ++_suggestSeq;
    let invSugg = null;
    let gsSugg = null;
    let lastKey = null;
    const emit = () => {
      if (seq !== _suggestSeq) return;
      const merged = mergeSuggestions(invSugg || [], gsSugg || []);
      // v2.47: 端末内候補（履歴・保存・登録チャンネル）は showSuggestions
      // 側で先頭に混ぜる。サーバー候補が空でも端末内候補だけ出す
      // （v1.61 の履歴フォールバックを置き換え）。
      if (merged.length || (invSugg !== null && gsSugg !== null)) {
        const key = merged.join('\n');
        if (key === lastKey && merged.length) return;
        lastKey = key;
        render(merged);
      }
    };
    fetchGoogleSuggestions(q).then(s => { gsSugg = s; emit(); });
    fetchInvSuggestions(q).then(s => { invSugg = s; emit(); });
  }

  const IC_SEARCH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
  const IC_HIST   = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="12 8 12 12 14 14"/><path d="M3.05 11a9 9 0 1 0 .5-3.5"/><polyline points="3 4 3 11 10 11"/></svg>`;
  const IC_SAVED  = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
  const IC_CHAN   = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
  const SUGGEST_KIND = {
    history: { icon: IC_HIST, label: '履歴' },
    saved: { icon: IC_SAVED, label: '保存した検索' },
    channel: { icon: IC_CHAN, label: '登録チャンネル' },
    search: { icon: IC_SEARCH, label: '' },
  };

  /* v2.47 端末内サジェスト: 検索履歴＋保存した検索＋登録チャンネル名。
     シークレットモードでは履歴由来を出さない（純粋関数側でも除外）。 */
  function localSuggestItems(q, limit) {
    if (typeof abeSearchLocalSuggestions !== 'function') return [];
    try {
      return abeSearchLocalSuggestions(q, {
        history: typeof getSearchHistory === 'function' ? getSearchHistory() : [],
        saved: typeof getSavedSearches === 'function' ? getSavedSearches() : [],
        channels: typeof getSubscriptions === 'function' ? getSubscriptions() : [],
        secretMode: typeof isSecretMode === 'function' && isSecretMode(),
      }, limit);
    } catch (e) { return []; }
  }

  /* キーボード選択の状態。-1 は入力そのものの位置。 */
  let suggestIndex = -1;
  let suggestOriginal = null;

  function chooseSuggestion(text) {
    searchInput.value = text;
    hideSuggestions();
    addSearchHistory(text);
    onSubmit(text);
  }

  function renderSuggestItems(items, headerText, showClear) {
    if (!suggestionList) return;
    suggestIndex = -1;
    if (!items.length) { suggestionList.hidden = true; syncSuggestAria(); return; }
    suggestionList.innerHTML = '';
    if (headerText) {
      const header = document.createElement('li');
      header.className = 'suggest-history-header';
      const title = document.createElement('span');
      title.textContent = headerText;
      header.appendChild(title);
      if (showClear) {
        const clearBtn = document.createElement('button');
        clearBtn.className = 'suggest-clear-btn';
        clearBtn.type = 'button';
        clearBtn.textContent = '履歴をすべて削除';
        clearBtn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          clearSearchHistory();
          showHistorySuggestions();
        });
        header.appendChild(clearBtn);
      }
      suggestionList.appendChild(header);
    }
    items.slice(0, 8).forEach((item, i) => {
      const meta = SUGGEST_KIND[item.kind] || SUGGEST_KIND.search;
      const li = document.createElement('li');
      li.className = 'suggestion-item';
      li.id = 'suggest-item-' + i;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.dataset.suggestText = item.text;
      li.innerHTML = `${meta.icon}<span class="suggest-text"></span>`
        + (meta.label ? '<span class="suggest-kind"></span>' : '');
      li.querySelector('.suggest-text').textContent = item.text;
      if (meta.label) li.querySelector('.suggest-kind').textContent = meta.label;
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        chooseSuggestion(item.text);
      });
      suggestionList.appendChild(li);
    });
    suggestionList.hidden = false;
    syncSuggestAria();
  }

  function syncSuggestAria() {
    if (!suggestionList) return;
    const open = !suggestionList.hidden;
    searchInput.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && suggestIndex >= 0) {
      searchInput.setAttribute('aria-activedescendant',
        'suggest-item-' + suggestIndex);
    } else {
      searchInput.removeAttribute('aria-activedescendant');
    }
  }

  function showSuggestions(serverItems, q) {
    if (!suggestionList) return;
    // 端末内候補を先頭に最大4件、残りをサーバー候補で埋める（重複除去）
    const local = localSuggestItems(q, 4);
    const seen = new Set(local.map(it =>
      typeof abeSearchNormalizeText === 'function'
        ? abeSearchNormalizeText(it.text) : it.text.toLowerCase()));
    const items = [...local];
    for (const rawText of (serverItems || [])) {
      if (items.length >= 8) break;
      if (typeof rawText !== 'string') continue;
      const text = decodeHtml(rawText).trim();
      if (!text) continue;
      const key = typeof abeSearchNormalizeText === 'function'
        ? abeSearchNormalizeText(text) : text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ text, kind: 'search' });
    }
    renderSuggestItems(items, '', false);
  }

  function showHistorySuggestions() {
    if (!suggestionList) return;
    const items = localSuggestItems('', 8);
    if (!items.length) { suggestionList.hidden = true; syncSuggestAria(); return; }
    const secret = typeof isSecretMode === 'function' && isSecretMode();
    const hasHistory = !secret && typeof getSearchHistory === 'function'
      && getSearchHistory().length > 0;
    renderSuggestItems(items,
      '最近の検索・保存した検索・登録チャンネル', hasHistory);
  }

  function hideSuggestions() {
    if (suggestionList) suggestionList.hidden = true;
    suggestIndex = -1;
    suggestOriginal = null;
    syncSuggestAria();
  }

  function extractYouTubeVideoId(str) {
    const patterns = [
      /(?:youtube\.com\/watch[?&]v=|youtu\.be\/)([A-Za-z0-9_-]{11})/,
      /youtube\.com\/shorts\/([A-Za-z0-9_-]{11})/,
    ];
    for (const re of patterns) {
      const m = str.match(re);
      if (m) return m[1];
    }
    return null;
  }

  function extractYouTubePlaylistId(str) {
    const m = str.match(/[?&]list=([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }

  function extractYouTubeChannelId(str) {
    const m = str.match(/youtube\.com\/channel\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }

  async function tryResolveUrl(q) {
    const videoId = extractYouTubeVideoId(q);
    if (videoId) { window.location.href = `/watch?v=${videoId}`; return true; }

    const listId = extractYouTubePlaylistId(q);
    if (listId) { window.location.href = `/playlist?list=${encodeURIComponent(listId)}`; return true; }

    const channelId = extractYouTubeChannelId(q);
    if (channelId) { window.location.href = `/channel?id=${encodeURIComponent(channelId)}`; return true; }

    if (/^https?:\/\/(www\.)?youtu(\.be|be\.com)/.test(q)) {
      try {
        const data = await fetchMain(`/api/resolveurl?url=${encodeURIComponent(q)}`);
        if (data.pageType === 'WatchPage' && data.videoId) {
          window.location.href = `/watch?v=${data.videoId}`;
          return true;
        }
        if (data.pageType === 'PlaylistPage' && data.listId) {
          window.location.href = `/playlist?list=${encodeURIComponent(data.listId)}`;
          return true;
        }
        if ((data.pageType === 'ChannelPage' || data.pageType === 'Channel') && data.ucid) {
          window.location.href = `/channel?id=${encodeURIComponent(data.ucid)}`;
          return true;
        }
      } catch (e) {
        console.warn('resolveurl failed:', e);
      }
    }
    return false;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideSuggestions();
    const q = searchInput.value.trim();
    if (!q) return;
    const resolved = await tryResolveUrl(q);
    if (!resolved) { addSearchHistory(q); onSubmit(q); }
  });

  function suggestionsEnabled() {
    return typeof getSettings !== 'function' || getSettings().searchSuggestions !== false;
  }

  searchInput.addEventListener('input', () => {
    clearTimeout(suggestTimer);
    suggestIndex = -1;
    suggestOriginal = null;
    const q = searchInput.value.trim();
    if (!q) { if (suggestionsEnabled()) showHistorySuggestions(); else hideSuggestions(); return; }
    if (!suggestionsEnabled()) { hideSuggestions(); return; }
    // v2.47: 端末内候補は通信を待たず先に出し、サーバー候補で差し替える
    const localNow = localSuggestItems(q, 4);
    if (localNow.length) renderSuggestItems(localNow, '', false);
    // v1.47: デバウンスを 280ms → 200ms に短縮。/api/suggestions は
    // サーバー側キャッシュ＋ブラウザキャッシュ（max-age=120）が効くため、
    // 早めてもリクエスト増はほぼ吸収される。
    suggestTimer = setTimeout(() => {
      requestSuggestions(q, items => {
        if (searchInput.value.trim() === q) showSuggestions(items, q);
      });
    }, 200);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (!suggestionList || suggestionList.hidden) return;
    const items = [...suggestionList.querySelectorAll('.suggestion-item')];
    if (!items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (suggestOriginal === null) suggestOriginal = searchInput.value;
      suggestIndex = (typeof abeSearchNextSuggestIndex === 'function')
        ? abeSearchNextSuggestIndex(suggestIndex, items.length,
            e.key === 'ArrowDown' ? 1 : -1)
        : (e.key === 'ArrowDown'
            ? Math.min(items.length - 1, suggestIndex + 1)
            : Math.max(-1, suggestIndex - 1));
      items.forEach((li, i) => {
        li.classList.toggle('active', i === suggestIndex);
        li.setAttribute('aria-selected', i === suggestIndex ? 'true' : 'false');
      });
      searchInput.value = suggestIndex >= 0
        ? items[suggestIndex].dataset.suggestText
        : suggestOriginal;
      syncSuggestAria();
    } else if (e.key === 'Enter' && suggestIndex >= 0
        && items[suggestIndex]) {
      e.preventDefault();
      chooseSuggestion(items[suggestIndex].dataset.suggestText);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (suggestOriginal !== null) searchInput.value = suggestOriginal;
      hideSuggestions();
    }
  });

  searchInput.addEventListener('blur', () => {
    setTimeout(hideSuggestions, 150);
  });

  searchInput.addEventListener('focus', () => {
    if (!suggestionsEnabled()) return;
    const q = searchInput.value.trim();
    if (q) {
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => {
        requestSuggestions(q, items => {
          if (searchInput.value.trim() === q) showSuggestions(items, q);
        });
      }, 100);
    } else {
      showHistorySuggestions();
    }
  });
}

