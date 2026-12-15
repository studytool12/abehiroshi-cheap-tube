;(() => {
  if (!document.body.classList.contains('page-home')) return;

  // ホームは検索とショートカットだけの開始ページ。
  // おすすめ・トレンドの動画グリッドは置かない（旧実装は削除済み）。

  function initHeroSearch() {
    const form = document.getElementById('heroSearchForm');
    const input = document.getElementById('heroSearchInput');
    const suggList = document.getElementById('heroSuggestions');
    if (!form || !input) return;

    let timer = null;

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

    function showSugg(items, q) {
      if (!suggList) return;
      if (!items.length) { suggList.hidden = true; return; }
      suggList.innerHTML = '';
      items.slice(0, 8).forEach(raw => {
        const text = decodeHtml(raw);
        const li = document.createElement('li');
        li.className = 'suggestion-item';
        li.innerHTML = `${q ? IC : IH}<span class="suggest-text"></span>`;
        li.querySelector('.suggest-text').textContent = text;
        li.addEventListener('mousedown', e => {
          e.preventDefault();
          input.value = text;
          if (suggList) suggList.hidden = true;
          addSearchHistory(text);
          window.location.href = buildSearchUrl({ q: text });
        });
        suggList.appendChild(li);
      });
      suggList.hidden = false;
    }

    function showHistSugg() {
      if (!suggList) return;
      const hist = getSearchHistory();
      if (!hist.length) { suggList.hidden = true; return; }
      suggList.innerHTML = '';
      const hdr = document.createElement('li');
      hdr.className = 'suggest-history-header';
      hdr.innerHTML = `<span>最近の検索</span><button class="suggest-clear-btn" type="button">すべて削除</button>`;
      hdr.querySelector('.suggest-clear-btn').addEventListener('mousedown', e => {
        e.preventDefault(); clearSearchHistory(); if (suggList) suggList.hidden = true;
      });
      suggList.appendChild(hdr);
      hist.slice(0, 8).forEach(term => {
        const li = document.createElement('li');
        li.className = 'suggestion-item';
        li.innerHTML = `${IH}<span class="suggest-text"></span>`;
        li.querySelector('.suggest-text').textContent = term;
        li.addEventListener('mousedown', e => {
          e.preventDefault();
          input.value = term;
          if (suggList) suggList.hidden = true;
          addSearchHistory(term);
          window.location.href = buildSearchUrl({ q: term });
        });
        suggList.appendChild(li);
      });
      suggList.hidden = false;
    }

    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (suggList) suggList.hidden = true;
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

    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q) { showHistSugg(); return; }
      timer = setTimeout(async () => {
        const items = await fetchSugg(q);
        showSugg(items, input.value.trim());
      }, 280);
    });

    input.addEventListener('focus', () => {
      const q = input.value.trim();
      if (q) {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const items = await fetchSugg(q);
          showSugg(items, input.value.trim());
        }, 100);
      } else {
        showHistSugg();
      }
    });

    input.addEventListener('blur', () => {
      setTimeout(() => { if (suggList) suggList.hidden = true; }, 150);
    });

    input.addEventListener('keydown', e => {
      if (!suggList) return;
      const items = suggList.querySelectorAll('.suggestion-item');
      const active = suggList.querySelector('.suggestion-item.active');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = active ? active.nextElementSibling : items[0];
        if (active) active.classList.remove('active');
        if (next) { next.classList.add('active'); input.value = next.querySelector('.suggest-text').textContent; }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = active ? active.previousElementSibling : items[items.length - 1];
        if (active) active.classList.remove('active');
        if (prev) { prev.classList.add('active'); input.value = prev.querySelector('.suggest-text').textContent; }
      } else if (e.key === 'Escape') {
        if (suggList) suggList.hidden = true;
      }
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
})();
