/* パニック機能（v1.14・仕様 §6.2）。
 *
 * 先生や親が来たときにすぐ Googla（ログイン画面）へ戻るための仕組み。
 * ログイン後の全ページで動く（base.html から読み込む）。
 *
 * - キーボード（Chromebook・PC・タッチPCのキーボード）：Esc キー1回
 * - タッチ（iPhone・Android・タッチPC）：画面を 600ms 以内に 3 回タップ
 * - マウス：600ms 以内に 3 回クリック（タップと同じ扱い）
 *
 * 誤作動を防ぐため、次では反応しない：
 * - 入力欄（input / textarea / select / contenteditable）の中
 * - 文字を選んでいるとき（3回目のタップ時点で選択範囲がある場合）
 * - モーダルやダイアログが開いているとき（Esc はそちらを優先）
 * 戻る先は /login（Googla 入口）。ログイン状態は消さないので、
 * ブラウザの「戻る」で元の画面に戻れる。
 */
(function () {
  'use strict';

  var PANIC_URL = '/login';
  var TRIPLE_WINDOW_MS = 600;

  function goPanic() {
    if (window.location.pathname === '/login') return;
    window.location.href = PANIC_URL;
  }

  function isFormField(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    return !!el.closest('input, textarea, select, [contenteditable="true"]');
  }

  function isDialogOpen() {
    var dialog = document.querySelector('dialog[open]');
    if (dialog) return true;
    var candidates = document.querySelectorAll(
      '.modal.open, .modal--open, [role="dialog"][aria-modal="true"]');
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.hidden || el.closest('[hidden]')) continue;
      if (window.getComputedStyle(el).display === 'none') continue;
      return true;
    }
    return false;
  }

  // ---- キーボード：Esc 1回 ----
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (isFormField(document.activeElement)) return;
    if (isDialogOpen()) return;
    if (e.defaultPrevented) return;
    e.preventDefault();
    goPanic();
  });

  // ---- タッチ／マウス：600ms 以内に 3 回（Pointer Events で統一） ----
  // pointerdown はマウス・タッチ・ペンすべてで発火するため、
  // Chromebook・iPhone・Android・タッチPC・マウスを1つの処理で扱える。
  var tapCount = 0;
  var tapTimer = null;
  var lastTarget = null;

  function resetTaps() {
    tapCount = 0;
    lastTarget = null;
    if (tapTimer) {
      clearTimeout(tapTimer);
      tapTimer = null;
    }
  }

  document.addEventListener('pointerdown', function (e) {
    if (isFormField(e.target)) {
      resetTaps();
      return;
    }
    // 文字を選んでいるとき（ダブルクリックで単語選択→トリプルクリックで
    // 段落選択）はパニックにしない。
    try {
      var sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString()) {
        resetTaps();
        return;
      }
    } catch (_err) { /* getSelection が使えない環境では無視する */ }

    var now = Date.now();
    if (tapCount === 0 || e.target !== lastTarget) {
      tapCount = 1;
      lastTarget = e.target;
    } else {
      tapCount += 1;
    }
    if (tapTimer) clearTimeout(tapTimer);
    tapTimer = setTimeout(resetTaps, TRIPLE_WINDOW_MS);
    if (tapCount >= 3) {
      resetTaps();
      goPanic();
    }
  });
})();
