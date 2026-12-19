/* v2.67 iOSモーション補助。
   見た目だけの振る舞いを足す。機能・遷移先・データには触れない。
   - スクロールでナビバーに境界線（.ios-scrolled）
   - 検索フォーカスでキャンセルボタン出現（iOS Search）
   - カード等の出現アニメーション（IntersectionObserver、段差付き）
   - リンク遷移直前の短いフェード
   prefers-reduced-motion では遷移フェードと出現アニメーションを止める。 */
(function () {
  'use strict';
  var reduceMotion = false;
  try {
    reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {}

  /* ---- ナビバーのスクロール状態 ---- */
  var header = document.querySelector('header');
  if (header) {
    var ticking = false;
    var onScroll = function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        header.classList.toggle('ios-scrolled', window.scrollY > 8);
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ---- 検索キャンセルボタン ---- */
  function addSearchCancel(wrap, input) {
    if (!wrap || !input || wrap.querySelector('.ios-search-cancel')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ios-search-cancel';
    btn.textContent = 'キャンセル';
    btn.setAttribute('aria-label', '検索をキャンセル');
    /* フォームの外（ラッパー直下）に置き、submit に混ざらないようにする。
       ラッパーが flex でない場合は見た目だけ崩れないよう inline 配置。 */
    wrap.appendChild(btn);
    input.addEventListener('focus', function () {
      wrap.classList.add('ios-searching');
    });
    input.addEventListener('blur', function () {
      /* 候補クリックを邪魔しないよう少し遅らせる */
      setTimeout(function () { wrap.classList.remove('ios-searching'); }, 150);
    });
    btn.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    btn.addEventListener('click', function () {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
      wrap.classList.remove('ios-searching');
    });
  }
  /* ヘッダー検索：ラッパーを flex 化してキャンセルを横に並べる */
  var searchWrap = document.querySelector('.search-wrapper');
  var searchInput = document.getElementById('searchInput');
  if (searchWrap && searchInput) {
    searchWrap.style.display = 'flex';
    searchWrap.style.alignItems = 'center';
    var form = searchWrap.querySelector('.search-form');
    if (form) form.style.flex = '1';
    addSearchCancel(searchWrap, searchInput);
  }
  var homeWrap = document.querySelector('.home-hero-search-wrap');
  var homeInput = homeWrap && homeWrap.querySelector('.home-search-input');
  if (homeWrap && homeInput) {
    homeWrap.style.display = 'flex';
    homeWrap.style.alignItems = 'center';
    var homeForm = homeWrap.querySelector('.home-search-form');
    if (homeForm) homeForm.style.flex = '1';
    addSearchCancel(homeWrap, homeInput);
  }

  /* ---- 出現アニメーション ---- */
  if (!reduceMotion && 'IntersectionObserver' in window) {
    var riseSelector = '.video-card, .shortcut-card, .about-card, ' +
      '.dist-entry, .feature-item, .settings-section';
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('ios-in');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -4% 0px', threshold: 0.05 });
    var watchRise = function (root) {
      root.querySelectorAll(riseSelector).forEach(function (el, i) {
        if (el.classList.contains('ios-rise')) return;
        el.classList.add('ios-rise');
        /* 同時に現れる分だけ段差を付ける（最大0.3秒） */
        el.style.setProperty('--ios-rise-delay',
          Math.min(i % 12, 6) * 0.05 + 's');
        io.observe(el);
      });
    };
    watchRise(document);
    /* 検索結果・おすすめ等、後から描画されるカードも拾う */
    var mo = new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        m.addedNodes.forEach(function (node) {
          if (node.nodeType === 1) watchRise(node.parentNode || document);
        });
      });
    });
    mo.observe(document.body, { childList: true, subtree: true });
    /* 保険：何があっても3秒後には全部見える状態にする */
    setTimeout(function () {
      document.querySelectorAll('.ios-rise:not(.ios-in)').forEach(function (el) {
        el.classList.add('ios-in');
      });
    }, 3000);
  }

  /* ---- リンク遷移フェード ---- */
  if (!reduceMotion) {
    document.addEventListener('click', function (ev) {
      var a = ev.target.closest && ev.target.closest('a[href]');
      if (!a) return;
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      if (a.target && a.target !== '_self') return;
      var href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0) return;
      var url;
      try { url = new URL(a.href, window.location.href); } catch (e) { return; }
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      document.body.classList.add('ios-leaving');
      /* 遷移がキャンセルされた場合に備えて戻す */
      setTimeout(function () {
        document.body.classList.remove('ios-leaving');
      }, 1200);
    });
    /* 戻る/進む（bfcache）で白いままにならないように */
    window.addEventListener('pageshow', function () {
      document.body.classList.remove('ios-leaving');
    });
  }
})();
