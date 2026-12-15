;(() => {
  if (!document.body.classList.contains('page-home')) return;

  // ホームは検索とショートカットが中心の開始ページ。
  // v2.49: 設定でONにしたときだけ、端末内データの発見棚を下に足す
  // （既定OFF。おすすめ・トレンドの動画グリッドは置かない）。

  function initHeroSearch() {
    const form = document.getElementById('heroSearchForm');
    const input = document.getElementById('heroSearchInput');
    const suggList = document.getElementById('heroSuggestions');
    if (!form || !input) return;

    let timer = null;
    let suggestIndex = -1;
    let suggestOriginal = null;
    let suggestSeq = 0;

    async function fetchSugg(q) {
      // v1.46: Piped を削除したため、候補は Invidious と Google Suggest
      // （/api/suggestions）の2系統から取る。
      const [invResult, suggResult] = await Promise.allSettled([
        fetchMain(`/api/search/suggestions?q=${encodeURIComponent(q)}`),
        fetch(`/api/suggestions?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(6000) }).then(r => r.ok ? r.json() : { suggestions: [] }),
      ]);
      const invSugg = invResult.status === 'fulfilled'
        ? (invResult.value.suggestions || (Array.isArray(invResult.value) ? invResult.value : []))
        : [];
      const gsSugg = suggResult.status === 'fulfilled'
        ? (suggResult.value.suggestions || [])
        : [];
      const seen = new Set();
      const merged = [];
      for (const s of [...invSugg, ...gsSugg]) {
        if (typeof s === 'string' && !seen.has(s)) { seen.add(s); merged.push(s); }
      }
      return merged;
    }

    function decodeHtml(s) {
      const el = document.createElement('textarea'); el.innerHTML = s; return el.value;
    }

    const IC = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
    const IH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="12 8 12 12 14 14"/><path d="M3.05 11a9 9 0 1 0 .5-3.5"/><polyline points="3 4 3 11 10 11"/></svg>`;
    const IS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
    const ICH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
    const KIND = {
      history: { icon: IH, label: '履歴' },
      saved: { icon: IS, label: '保存した検索' },
      channel: { icon: ICH, label: '登録チャンネル' },
      search: { icon: IC, label: '' },
    };

    /* v2.49 クイックアクション: 検索履歴・保存した検索・登録チャンネル名
       からの端末内候補。ヘッダー検索と同じ純粋関数を共通利用する。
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

    function hideSugg() {
      if (suggList) suggList.hidden = true;
      suggestIndex = -1;
      suggestOriginal = null;
      input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded', 'false');
    }

    function choose(text) {
      input.value = text;
      hideSugg();
      addSearchHistory(text);
      window.location.href = buildSearchUrl({ q: text });
    }

    function renderItems(items, headerText, showClear) {
      if (!suggList) return;
      suggestIndex = -1;
      if (!items.length) { hideSugg(); return; }
      suggList.innerHTML = '';
      if (headerText) {
        const hdr = document.createElement('li');
        hdr.className = 'suggest-history-header';
        const title = document.createElement('span');
        title.textContent = headerText;
        hdr.appendChild(title);
        if (showClear) {
          const clearBtn = document.createElement('button');
          clearBtn.className = 'suggest-clear-btn';
          clearBtn.type = 'button';
          clearBtn.textContent = '履歴をすべて削除';
          clearBtn.addEventListener('mousedown', e => {
            e.preventDefault();
            clearSearchHistory();
            showQuickActions();
          });
          hdr.appendChild(clearBtn);
        }
        suggList.appendChild(hdr);
      }
      items.slice(0, 8).forEach((item, i) => {
        const meta = KIND[item.kind] || KIND.search;
        const li = document.createElement('li');
        li.className = 'suggestion-item';
        li.id = 'hero-suggest-item-' + i;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        li.dataset.suggestText = item.text;
        li.innerHTML = `${meta.icon}<span class="suggest-text"></span>`
          + (meta.label ? '<span class="suggest-kind"></span>' : '');
        li.querySelector('.suggest-text').textContent = item.text;
        if (meta.label) li.querySelector('.suggest-kind').textContent = meta.label;
        li.addEventListener('mousedown', e => {
          e.preventDefault();
          choose(item.text);
        });
        suggList.appendChild(li);
      });
      suggList.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }

    /* 入力中: 端末内候補を先出しし、サーバー候補とマージして差し替える */
    function showSugg(serverItems, q) {
      const local = localSuggestItems(q, 4);
      const server = (serverItems || [])
        .filter(t => typeof t === 'string').map(t => decodeHtml(t));
      const items = typeof abeSearchMergeSuggestions === 'function'
        ? abeSearchMergeSuggestions(local, server, 8)
        : local;
      renderItems(items, '', false);
    }

    /* 空欄フォーカス時: 履歴・保存した検索・登録チャンネルのクイック
       アクションをまとめて出す */
    function showQuickActions() {
      const items = localSuggestItems('', 8);
      if (!items.length) { hideSugg(); return; }
      const secret = typeof isSecretMode === 'function' && isSecretMode();
      const hasHistory = !secret && typeof getSearchHistory === 'function'
        && getSearchHistory().length > 0;
      renderItems(items, '最近の検索・保存した検索・登録チャンネル', hasHistory);
    }

    async function refreshSugg() {
      const q = input.value.trim();
      if (!q) { showQuickActions(); return; }
      // 端末内候補は通信を待たず先に出す
      showSugg([], q);
      const seq = ++suggestSeq;
      const items = await fetchSugg(q);
      if (seq !== suggestSeq || input.value.trim() !== q) return;
      showSugg(items, q);
    }

    form.addEventListener('submit', async e => {
      e.preventDefault();
      hideSugg();
      const q = input.value.trim();
      if (!q) return;
      addSearchHistory(q);
      window.location.href = buildSearchUrl({ q });
    });

    // 開いてすぐ検索できるように自動フォーカス（マウス/キーボード環境のみ。
    // タッチ環境ではキーボードが飛び出さないようにしない）
    if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
      input.focus();
    }

    input.setAttribute('aria-expanded', 'false');
    input.addEventListener('input', () => {
      clearTimeout(timer);
      suggestOriginal = null;
      const q = input.value.trim();
      if (!q) { showQuickActions(); return; }
      timer = setTimeout(refreshSugg, 280);
    });

    input.addEventListener('focus', () => {
      clearTimeout(timer);
      if (input.value.trim()) timer = setTimeout(refreshSugg, 100);
      else showQuickActions();
    });

    input.addEventListener('blur', () => {
      setTimeout(hideSugg, 150);
    });

    input.addEventListener('keydown', e => {
      if (!suggList || suggList.hidden) return;
      const items = suggList.querySelectorAll('.suggestion-item');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!items.length) return;
        e.preventDefault();
        if (suggestOriginal === null) suggestOriginal = input.value;
        suggestIndex = typeof abeSearchNextSuggestIndex === 'function'
          ? abeSearchNextSuggestIndex(suggestIndex, items.length,
              e.key === 'ArrowDown' ? 1 : -1)
          : -1;
        items.forEach((li, i) => {
          const on = i === suggestIndex;
          li.classList.toggle('active', on);
          li.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        if (suggestIndex >= 0) {
          input.value = items[suggestIndex].dataset.suggestText || '';
          input.setAttribute('aria-activedescendant',
            'hero-suggest-item-' + suggestIndex);
        } else {
          input.value = suggestOriginal;
          input.removeAttribute('aria-activedescendant');
        }
      } else if (e.key === 'Escape') {
        if (suggestOriginal !== null) input.value = suggestOriginal;
        hideSugg();
      }
    });
  }

  /* ===== v2.49 発見棚 =====
     設定（homeShelves）でONの棚だけ描く。既定OFF・シークレットモード
     では何も出さない。材料はすべて端末内の既存データで、追加の通信は
     しない（新着は登録チャンネルページの取得済みキャッシュを使う）。 */
  const SHELF_META = {
    recentFresh: { title: '最近見たチャンネルの新着' },
    watchLater: { title: 'あとで見るの続き' },
    savedSearches: { title: '保存した検索' },
  };

  function shelfPrefs() {
    const settings = typeof getSettings === 'function' ? getSettings() : {};
    return typeof abeHomeShelfPrefs === 'function'
      ? abeHomeShelfPrefs(settings)
      : { enabled: {}, order: Object.keys(SHELF_META) };
  }

  function readFeedCacheItems() {
    // 登録チャンネルページ（page-subscriptions.js）のキャッシュを再利用。
    // 期限切れでも「取得済みの新着」として棚に出す（再取得はしない）。
    for (const key of ['chocotube_subs_feed', 'chocotube_subs_fresh']) {
      try {
        const cached = JSON.parse(localStorage.getItem(key) || 'null');
        if (Array.isArray(cached) && cached.length) return cached;
        if (cached && Array.isArray(cached.items) && cached.items.length) {
          return cached.items;
        }
      } catch (e) { /* 壊れていれば次を見る */ }
    }
    return [];
  }

  function readPositions() {
    try {
      const v = JSON.parse(localStorage.getItem('chocotube_positions') || '{}');
      return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    } catch (e) { return {}; }
  }

  function shelfContent(id) {
    const secret = typeof isSecretMode === 'function' && isSecretMode();
    if (id === 'recentFresh') {
      const history = typeof getHistory === 'function' ? getHistory() : [];
      const items = abeHomeFreshShelf(readFeedCacheItems(), history,
        { secretMode: secret });
      return { kind: 'videos', items,
        empty: 'まだ新着がたまっていません。登録チャンネルページを開くと新着が取得され、ここにも出るようになります。',
        emptyHref: '/subscriptions', emptyLink: '登録チャンネルを開く' };
    }
    if (id === 'watchLater') {
      const list = typeof getWatchLater === 'function' ? getWatchLater() : [];
      const items = abeHomeWatchLaterShelf(list, readPositions(),
        { secretMode: secret });
      return { kind: 'videos', items,
        empty: '「あとで見る」は空です。動画カードの時計ボタンで追加できます。',
        emptyHref: '/library', emptyLink: 'ライブラリを開く' };
    }
    const saved = typeof getSavedSearches === 'function' ? getSavedSearches() : [];
    return { kind: 'saved', items: abeHomeSavedSearchShelf(saved),
      empty: '保存した検索はまだありません。検索ページで検索語を保存できます。',
      emptyHref: '/search', emptyLink: '検索ページを開く' };
  }

  function renderShelves() {
    const wrap = document.getElementById('homeShelves');
    if (!wrap || typeof abeHomeVisibleShelves !== 'function') return;
    const secret = typeof isSecretMode === 'function' && isSecretMode();
    const prefs = shelfPrefs();
    const visible = abeHomeVisibleShelves(prefs, secret);
    wrap.innerHTML = '';
    wrap.hidden = !visible.length;
    if (!visible.length) return;

    visible.forEach((id, idx) => {
      const section = document.createElement('div');
      section.className = 'home-shelf';
      section.dataset.shelf = id;
      const content = shelfContent(id);

      const head = document.createElement('div');
      head.className = 'home-shelf-head';
      const title = document.createElement('h2');
      title.className = 'home-shelf-title';
      title.textContent = SHELF_META[id].title;
      head.appendChild(title);
      if (content.items.length) {
        const count = document.createElement('span');
        count.className = 'home-shelf-count';
        count.textContent = content.items.length + '件';
        head.appendChild(count);
      }
      // 並び替えは上下ボタン（ドラッグなし）。端では無効化する
      [['↑', -1, '上へ移動'], ['↓', 1, '下へ移動']].forEach(([label, dir, aria]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'home-shelf-move';
        btn.textContent = label;
        btn.title = SHELF_META[id].title + 'を' + aria;
        btn.setAttribute('aria-label', btn.title);
        btn.disabled = dir < 0 ? idx === 0 : idx === visible.length - 1;
        btn.addEventListener('click', () => {
          const cur = shelfPrefs();
          const order = abeHomeMoveShelf(cur.order, id, dir,
            abeHomeVisibleShelves(cur, false));
          if (typeof saveSettings === 'function'
              && typeof getSettings === 'function') {
            saveSettings({ ...getSettings(), homeShelfOrder: order });
          }
          renderShelves();
        });
        head.appendChild(btn);
      });
      section.appendChild(head);

      if (!content.items.length) {
        const p = document.createElement('p');
        p.className = 'home-shelf-empty';
        p.textContent = content.empty + ' ';
        const a = document.createElement('a');
        a.href = content.emptyHref;
        a.textContent = content.emptyLink;
        p.appendChild(a);
        section.appendChild(p);
      } else if (content.kind === 'saved') {
        const chips = document.createElement('div');
        chips.className = 'home-shelf-chips';
        content.items.forEach(entry => {
          const a = document.createElement('a');
          a.className = 'home-shelf-chip';
          a.href = typeof savedSearchUrl === 'function'
            ? savedSearchUrl(entry) : '/search';
          const label = document.createElement('span');
          label.textContent = entry.q;
          a.appendChild(label);
          const sub = typeof savedSearchFilterLabel === 'function'
            ? savedSearchFilterLabel(entry) : '';
          if (sub) {
            const sp = document.createElement('span');
            sp.className = 'home-shelf-chip-sub';
            sp.textContent = sub;
            a.appendChild(sp);
          }
          chips.appendChild(a);
        });
        section.appendChild(chips);
      } else {
        const grid = document.createElement('div');
        grid.className = 'home-shelf-grid';
        content.items.forEach(v => {
          if (typeof createVideoCard !== 'function') return;
          const card = createVideoCard(v);
          if (!card) return;
          if (v.resumeAt) {
            card.href = `/watch?v=${encodeURIComponent(v.videoId)}&t=${v.resumeAt}`;
            const meta = document.createElement('div');
            meta.className = 'home-shelf-resume';
            meta.textContent = '▶ ' + formatDuration(v.resumeAt) + ' から'
              + (v.resumePct != null ? `（${v.resumePct}%）` : '');
            card.appendChild(meta);
          }
          grid.appendChild(card);
        });
        section.appendChild(grid);
      }
      wrap.appendChild(section);
    });
  }

  // v1.39 VIP特典：URLから開く。VIP/owner のときだけ入力欄を出す。
  async function initVipUrlBox() {
    const box = document.getElementById('vipUrlBox');
    const form = document.getElementById('vipUrlForm');
    const input = document.getElementById('vipUrlInput');
    const err = document.getElementById('vipUrlError');
    if (!box || !form || !input) return;
    let isVip = false;
    let judged = false;
    try {
      const res = await fetch('/api/vip/status', { credentials: 'same-origin', signal: AbortSignal.timeout(5000) });
      if (res.ok) { const data = await res.json(); isVip = !!data.vip; judged = true; }
    } catch (_e) { /* 取れなければ出さない（判定不確実時は従来挙動） */ }
    if (!isVip) {
      // v2.36: 一般と判定できた場合だけ案内を出す
      const locked = document.getElementById('vipLockedBox');
      if (judged && locked) locked.hidden = false;
      return;
    }
    box.hidden = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = input.value.trim();
      if (!url) return;
      if (err) err.hidden = true;
      try {
        const res = await fetch(`/api/vip/open-url?url=${encodeURIComponent(url)}`, { credentials: 'same-origin', signal: AbortSignal.timeout(8000) });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok && data.watchUrl) {
          window.location.href = data.watchUrl;
        } else {
          if (err) { err.textContent = data.message || 'YouTube の動画URLを貼ってください。'; err.hidden = false; }
        }
      } catch (_e) {
        if (err) { err.textContent = '開けませんでした。もう一度お試しください。'; err.hidden = false; }
      }
    });
  }

  initHeroSearch();
  initHeaderSearch();
  initVipUrlBox();
  renderShelves();
})();
