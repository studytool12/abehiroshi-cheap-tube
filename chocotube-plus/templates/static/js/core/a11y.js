/* v2.41 操作性・アクセシビリティ強化パック。
   端末内処理のみ（通信なし）。既定の見た目・挙動は変えず、
   キーボード／スクリーンリーダー利用時の操作だけを補う。 */

/* ===== v2.41 アクセシビリティ（純粋関数） ===== */
function abeA11yNormalize(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0x60);
    })
    .replace(/\s+/g, ' ')
    .trim();
}
function abeA11yTerms(query) {
  var normalized = abeA11yNormalize(query);
  return normalized ? normalized.split(' ') : [];
}
/* 文字サイズ: 既定 standard は現行表示（ルート100%）のまま。
   small/large/xlarge は rem 連動の範囲だけを穏やかに変える。 */
var ABE_FONT_SIZES = {
  small:    { label: '小',   rootPercent: 93.75 },
  standard: { label: '標準', rootPercent: 100 },
  large:    { label: '大',   rootPercent: 112.5 },
  xlarge:   { label: '特大', rootPercent: 125 }
};
function abeNormalizeFontSize(value) {
  return Object.prototype.hasOwnProperty.call(ABE_FONT_SIZES, value)
    ? value : 'standard';
}
function abeFontSizePercent(value) {
  return ABE_FONT_SIZES[abeNormalizeFontSize(value)].rootPercent;
}
/* ショートカット一覧の絞り込み。空白区切りAND、全角・大小・
   カタカナ/ひらがなの違いを吸収する。空クエリは全件。 */
function abeShortcutFilter(items, query) {
  var list = Array.isArray(items) ? items.filter(Boolean) : [];
  var terms = abeA11yTerms(query);
  if (!terms.length) return list.slice();
  return list.filter(function (item) {
    var haystack = abeA11yNormalize([
      item.keys, item.label, item.scope, item.keywords
    ].filter(Boolean).join(' '));
    return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
  });
}
/* フォーカストラップの次位置。current=-1（圏外）なら端から入る。 */
function abeFocusTrapIndex(count, current, shiftKey) {
  var n = Math.floor(Number(count) || 0);
  if (n <= 0) return -1;
  var cur = Math.floor(Number(current));
  if (!isFinite(cur) || cur < 0 || cur >= n) return shiftKey ? n - 1 : 0;
  return shiftKey ? (cur - 1 + n) % n : (cur + 1) % n;
}
var ABE_SHORTCUTS = [
  { keys: '?', label: 'キーボードショートカット一覧を開く／閉じる', scope: '全体', keywords: 'help ヘルプ 一覧' },
  { keys: '/', label: '検索欄へ移動', scope: '全体', keywords: 'search 検索 フォーカス' },
  { keys: 'Esc', label: '開いているパネル・モーダルを閉じる（閉じているときは入口画面へ戻る）', scope: '全体', keywords: 'escape 閉じる 戻る' },
  { keys: 'Tab / Shift+Tab', label: '操作できる要素の間を移動', scope: '全体', keywords: 'focus フォーカス 移動' },
  { keys: 'Space / K', label: '再生 / 一時停止', scope: '再生', keywords: 'play pause 停止' },
  { keys: '← / J', label: '5秒戻る（Shift: 10秒）', scope: '再生', keywords: 'seek 戻る 早戻し' },
  { keys: '→ / L', label: '5秒進む（Shift: 10秒）', scope: '再生', keywords: 'seek 進む 早送り' },
  { keys: '↑', label: '音量を上げる', scope: '再生', keywords: 'volume 音量' },
  { keys: '↓', label: '音量を下げる', scope: '再生', keywords: 'volume 音量' },
  { keys: 'M', label: 'ミュート切替', scope: '再生', keywords: 'mute 消音' },
  { keys: 'F', label: 'フルスクリーン', scope: '再生', keywords: 'fullscreen 全画面' },
  { keys: 'T', label: 'シアターモード（再生画面）／テレビモード（それ以外）', scope: '再生', keywords: 'theater tv テレビ' },
  { keys: 'P', label: 'ピクチャーインピクチャー', scope: '再生', keywords: 'pip 小窓' },
  { keys: '0〜9', label: '動画の0〜90%位置にジャンプ', scope: '再生', keywords: 'jump 位置 パーセント' },
  { keys: ',', label: '1フレーム戻る', scope: '再生', keywords: 'frame コマ' },
  { keys: '.', label: '1フレーム進む', scope: '再生', keywords: 'frame コマ' },
  { keys: '<', label: '再生速度を下げる', scope: '再生', keywords: 'speed 速度 遅く' },
  { keys: '>', label: '再生速度を上げる', scope: '再生', keywords: 'speed 速度 速く' },
  { keys: 'A', label: 'A-Bリピートの開始点を設定／解除', scope: '再生', keywords: 'repeat リピート 開始' },
  { keys: 'B', label: 'A-Bリピートの終了点を設定／解除', scope: '再生', keywords: 'repeat リピート 終了' },
  { keys: 'N', label: '時刻付きメモの入力へ移動', scope: '再生', keywords: 'note メモ' },
  { keys: 'S', label: '画面を保存（PNG、配信元が許す場合のみ）', scope: '再生', keywords: 'screenshot スクリーンショット 保存' },
  { keys: '↑', label: '前のショートへ', scope: 'ショート', keywords: 'shorts 前' },
  { keys: '↓', label: '次のショートへ', scope: 'ショート', keywords: 'shorts 次' }
];

/* ===== v2.41 アクセシビリティ（UI配線） ===== */
(function () {
  if (typeof document === 'undefined' || !document.body) return;

  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]),'
    + ' select:not([disabled]), textarea:not([disabled]),'
    + ' [tabindex]:not([tabindex="-1"])';
  var dialogStack = []; /* {el, returnFocus, onClose} */

  function isTypingTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = (el.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      || !!el.isContentEditable;
  }
  function focusablesIn(el) {
    return Array.prototype.filter.call(
      el.querySelectorAll(FOCUSABLE),
      function (node) {
        return !node.hidden && node.getClientRects().length > 0
          && node.getAttribute('aria-hidden') !== 'true';
      });
  }
  function restoreFocus(target) {
    if (target && target.isConnected && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); return; } catch (e) {}
      try { target.focus(); } catch (e) {}
    }
  }

  /* --- aria-live 通知（単一の受け口） --- */
  function liveRegion(assertive) {
    var id = assertive ? 'abeLiveAssertive' : 'abeLiveRegion';
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.className = 'abe-visually-hidden';
      el.setAttribute('role', assertive ? 'alert' : 'status');
      el.setAttribute('aria-live', assertive ? 'assertive' : 'polite');
      el.setAttribute('aria-atomic', 'true');
      document.body.appendChild(el);
    }
    return el;
  }
  window.abeAnnounce = function (message, assertive) {
    var text = String(message == null ? '' : message).trim();
    if (!text) return;
    var el = liveRegion(!!assertive);
    /* 同じ文言の連続通知でも読み上げられるよう一度空にする */
    el.textContent = '';
    window.setTimeout(function () { el.textContent = text; }, 30);
  };

  /* --- モーダル開閉とフォーカス管理 --- */
  window.abeOpenDialog = function (el, options) {
    if (!el) return false;
    var opts = options || {};
    if (!el.hidden && dialogStack.some(function (d) { return d.el === el; })) {
      return true; /* 二重に開かない（戻り先を上書きしない） */
    }
    var returnFocus = opts.returnFocus || document.activeElement;
    if (returnFocus === document.body) returnFocus = null;
    dialogStack.push({ el: el, returnFocus: returnFocus, onClose: opts.onClose });
    if (!el.getAttribute('role')) el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.hidden = false;
    var initial = opts.initialFocus
      || el.querySelector('[data-abe-autofocus]')
      || focusablesIn(el)[0];
    if (initial) {
      restoreFocus(initial);
      if (initial.select && initial.tagName === 'INPUT') {
        try { initial.select(); } catch (e) {}
      }
    } else {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      restoreFocus(el);
    }
    return true;
  };
  window.abeCloseDialog = function (el) {
    if (!el) return false;
    var idx = -1;
    for (var i = dialogStack.length - 1; i >= 0; i--) {
      if (dialogStack[i].el === el) { idx = i; break; }
    }
    var entry = idx >= 0 ? dialogStack.splice(idx, 1)[0] : null;
    el.hidden = true;
    if (entry && typeof entry.onClose === 'function') entry.onClose();
    if (entry) restoreFocus(entry.returnFocus);
    return true;
  };
  function topDialog() {
    while (dialogStack.length && dialogStack[dialogStack.length - 1].el.hidden) {
      dialogStack.pop();
    }
    return dialogStack.length ? dialogStack[dialogStack.length - 1] : null;
  }

  /* --- スキップリンクの飛び先（本文）を用意する --- */
  function initSkipLink() {
    var main = document.querySelector('main')
      || document.getElementById('sfRoot')
      || document.querySelector('[role="main"]');
    if (!main) return;
    if (!main.id) main.id = 'mainContent';
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    var link = document.querySelector('.skip-link');
    if (link) {
      link.setAttribute('href', '#' + main.id);
      link.addEventListener('click', function () {
        window.setTimeout(function () { restoreFocus(main); }, 0);
      });
    }
  }

  /* --- ショートカット一覧（全体用ダイアログを生成） --- */
  var shortcutBackdrop = null;
  function renderShortcutRows(listEl, items) {
    listEl.textContent = '';
    items.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'kb-row abe-shortcut-row';
      var kbd = document.createElement('kbd');
      kbd.textContent = item.keys;
      var scope = document.createElement('span');
      scope.className = 'abe-shortcut-scope';
      scope.textContent = item.scope;
      var label = document.createElement('span');
      label.textContent = item.label;
      row.appendChild(kbd);
      row.appendChild(scope);
      row.appendChild(label);
      listEl.appendChild(row);
    });
  }
  function buildShortcutDialog() {
    if (shortcutBackdrop) return shortcutBackdrop;
    shortcutBackdrop = document.createElement('div');
    shortcutBackdrop.className = 'abe-dialog-backdrop';
    shortcutBackdrop.id = 'abeShortcutBackdrop';
    shortcutBackdrop.hidden = true;
    shortcutBackdrop.setAttribute('aria-label', 'キーボードショートカット');

    var dialog = document.createElement('div');
    dialog.className = 'abe-dialog';
    var header = document.createElement('div');
    header.className = 'abe-dialog-header';
    var title = document.createElement('h2');
    title.className = 'abe-dialog-title';
    title.textContent = 'キーボードショートカット';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'abe-dialog-close';
    closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', function () {
      window.abeCloseDialog(shortcutBackdrop);
    });
    header.appendChild(title);
    header.appendChild(closeBtn);

    var searchWrap = document.createElement('div');
    searchWrap.className = 'abe-shortcut-search-wrap';
    var search = document.createElement('input');
    search.type = 'search';
    search.className = 'abe-shortcut-search';
    search.id = 'abeShortcutSearch';
    search.placeholder = 'キーや操作で絞り込み（例: 音量、F、再生）';
    search.setAttribute('aria-label', 'ショートカットを絞り込む');
    search.setAttribute('autocomplete', 'off');
    search.setAttribute('data-abe-autofocus', '');
    var count = document.createElement('p');
    count.className = 'abe-shortcut-count';
    count.setAttribute('aria-live', 'polite');
    searchWrap.appendChild(search);
    searchWrap.appendChild(count);

    var list = document.createElement('div');
    list.className = 'abe-shortcut-list';
    var empty = document.createElement('p');
    empty.className = 'abe-shortcut-empty';
    empty.textContent = '一致するショートカットがありません';
    empty.hidden = true;

    function applyFilter() {
      var items = abeShortcutFilter(ABE_SHORTCUTS, search.value);
      renderShortcutRows(list, items);
      empty.hidden = items.length > 0;
      count.textContent = items.length + '件 / 全' + ABE_SHORTCUTS.length + '件';
    }
    search.addEventListener('input', applyFilter);
    applyFilter();

    dialog.appendChild(header);
    dialog.appendChild(searchWrap);
    dialog.appendChild(list);
    dialog.appendChild(empty);
    shortcutBackdrop.appendChild(dialog);
    shortcutBackdrop.addEventListener('click', function (e) {
      if (e.target === shortcutBackdrop) window.abeCloseDialog(shortcutBackdrop);
    });
    document.body.appendChild(shortcutBackdrop);
    return shortcutBackdrop;
  }
  window.abeOpenShortcutHelp = function () {
    /* 再生画面では既存のショートカット表（検索付き）を優先する */
    var watchBackdrop = document.getElementById('kbModalBackdrop');
    if (watchBackdrop) {
      return window.abeOpenDialog(watchBackdrop, {
        initialFocus: document.getElementById('kbShortcutSearch')
      });
    }
    return window.abeOpenDialog(buildShortcutDialog());
  };

  /* --- 再生画面の既存ショートカット表に検索を配線 --- */
  function initWatchShortcutSearch() {
    var input = document.getElementById('kbShortcutSearch');
    var backdrop = document.getElementById('kbModalBackdrop');
    if (!input || !backdrop || input.dataset.abeInit) return;
    input.dataset.abeInit = '1';
    var rows = Array.prototype.slice.call(backdrop.querySelectorAll('.kb-row'));
    var count = document.getElementById('kbShortcutCount');
    var empty = document.getElementById('kbShortcutEmpty');
    input.addEventListener('input', function () {
      var terms = abeA11yTerms(input.value);
      var shown = 0;
      rows.forEach(function (row) {
        var haystack = abeA11yNormalize(row.textContent);
        var hit = terms.every(function (t) { return haystack.indexOf(t) !== -1; });
        row.hidden = !hit;
        if (hit) shown++;
      });
      if (count) count.textContent = shown + '件 / 全' + rows.length + '件';
      if (empty) empty.hidden = shown > 0;
    });
    if (count) count.textContent = rows.length + '件 / 全' + rows.length + '件';
  }

  /* --- サイドバー（ドロワー）のフォーカス管理 --- */
  function initSidebarFocus() {
    var sidebar = document.getElementById('appSidebar');
    var hamburger = document.getElementById('hamburgerBtn');
    if (!sidebar || !hamburger || typeof MutationObserver === 'undefined') return;
    var wasOpen = sidebar.classList.contains('open');
    var observer = new MutationObserver(function () {
      var open = sidebar.classList.contains('open');
      if (open === wasOpen) return;
      wasOpen = open;
      hamburger.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        var first = sidebar.querySelector('.sidebar-nav-link, button, a[href]');
        if (first) restoreFocus(first);
      } else if (sidebar.contains(document.activeElement)) {
        restoreFocus(hamburger);
      }
    });
    observer.observe(sidebar, { attributes: true, attributeFilter: ['class'] });
    hamburger.setAttribute('aria-expanded', wasOpen ? 'true' : 'false');
    hamburger.setAttribute('aria-controls', 'appSidebar');
  }

  function initShortcutButton() {
    var btn = document.getElementById('shortcutHelpBtn');
    if (!btn || btn.dataset.abeInit) return;
    btn.dataset.abeInit = '1';
    btn.addEventListener('click', function () { window.abeOpenShortcutHelp(); });
  }

  /* --- キーボード: Esc / Tab トラップ / ? ---
     capture で受けることで、モーダルが開いている間の Esc は
     パニック（入口へ戻る）より閉じる操作を優先する。
     何も開いていないときの Esc は従来どおり素通しする。 */
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      var top = topDialog();
      if (top) {
        e.preventDefault();
        e.stopPropagation();
        window.abeCloseDialog(top.el);
        return;
      }
      var sidebar = document.getElementById('appSidebar');
      if (sidebar && sidebar.classList.contains('open')
          && !isTypingTarget(document.activeElement)) {
        e.preventDefault();
        e.stopPropagation();
        var closeBtn = document.getElementById('sidebarClose');
        if (closeBtn) closeBtn.click();
        else sidebar.classList.remove('open');
        restoreFocus(document.getElementById('hamburgerBtn'));
      }
      return;
    }
    if (e.key === 'Tab') {
      var current = topDialog();
      if (!current) return;
      var items = focusablesIn(current.el);
      if (!items.length) { e.preventDefault(); return; }
      var idx = items.indexOf(document.activeElement);
      var next = abeFocusTrapIndex(items.length, idx, e.shiftKey);
      /* 端で折り返すときだけ介入し、通常の Tab 移動はブラウザに任せる */
      if (idx === -1 || (e.shiftKey && idx === 0)
          || (!e.shiftKey && idx === items.length - 1)) {
        e.preventDefault();
        restoreFocus(items[next]);
      }
      return;
    }
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey
        && !isTypingTarget(e.target)) {
      var open = topDialog();
      e.preventDefault();
      e.stopPropagation();
      if (open) window.abeCloseDialog(open.el);
      else window.abeOpenShortcutHelp();
    }
  }, true);

  function init() {
    initSkipLink();
    initWatchShortcutSearch();
    initSidebarFocus();
    initShortcutButton();
    liveRegion(false);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
