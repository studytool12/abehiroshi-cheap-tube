/* v2.22 ミニプレイヤー。
   再生中にプレイヤーが画面外へスクロールしたら右下に小さく固定し、
   コメントや関連動画を見ながら再生を続けられるようにする。
   - 設定 miniPlayer が OFF のときは何もしない（既定ON）
   - 全画面・PiP 中は発動しない。閉じるボタンでその動画の間は無効化
   - 元の場所には同じ高さのプレースホルダーを残し、レイアウトをずらさない */
(function () {
  'use strict';

  function enabled() {
    try {
      const s = typeof getSettings === 'function' ? getSettings() : {};
      return s.miniPlayer !== false;
    } catch { return true; }
  }

  function init() {
    const wrap = document.getElementById('playerWrap');
    const player = document.getElementById('videoPlayer');
    if (!wrap || !player || wrap.dataset.miniInit) return;
    wrap.dataset.miniInit = '1';

    const placeholder = document.createElement('div');
    placeholder.className = 'mini-player-placeholder';
    placeholder.hidden = true;
    wrap.parentNode.insertBefore(placeholder, wrap);

    const bar = document.createElement('div');
    bar.className = 'mini-player-bar';
    bar.innerHTML =
      '<button type="button" class="mini-player-btn" data-mini="expand">大きく表示</button>' +
      '<button type="button" class="mini-player-btn" data-mini="close" aria-label="ミニプレイヤーを閉じる">閉じる</button>';
    wrap.appendChild(bar);

    let dismissed = false;
    let placeholderVisible = true;

    function setMini(on) {
      if (on === wrap.classList.contains('mini-player')) return;
      wrap.classList.toggle('mini-player', on);
      placeholder.hidden = !on;
    }

    function update() {
      const playing = !player.paused && !player.ended && player.readyState > 0;
      const busy = document.fullscreenElement || document.pictureInPictureElement;
      setMini(enabled() && !dismissed && !placeholderVisible && playing && !busy);
    }

    bar.querySelector('[data-mini="close"]').addEventListener('click', (e) => {
      e.stopPropagation();
      dismissed = true;
      update();
    });
    bar.querySelector('[data-mini="expand"]').addEventListener('click', (e) => {
      e.stopPropagation();
      placeholder.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    if (typeof IntersectionObserver === 'function') {
      new IntersectionObserver((entries) => {
        if (placeholder.hidden) return; // 非表示中の判定は wrap 側に任せる
        placeholderVisible = entries[0].isIntersecting;
        update();
      }, { threshold: 0.15 }).observe(placeholder);
      // プレースホルダーは通常時 hidden のため、wrap 自体も監視して
      // 画面内かどうかの判定を placeholderVisible に反映する
      new IntersectionObserver((entries) => {
        if (!wrap.classList.contains('mini-player')) {
          placeholderVisible = entries[0].isIntersecting;
          update();
        }
      }, { threshold: 0.15 }).observe(wrap);
    }
    ['play', 'pause', 'ended'].forEach((ev) => player.addEventListener(ev, update));
    document.addEventListener('fullscreenchange', update);

    /* 設定タブのトグル */
    const toggle = document.getElementById('miniPlayerToggle');
    if (toggle && !toggle.dataset.miniInit) {
      toggle.dataset.miniInit = '1';
      const sync = () => {
        const on = enabled();
        toggle.setAttribute('aria-checked', String(on));
        toggle.dataset.state = on ? 'checked' : 'unchecked';
        const thumb = toggle.querySelector('.switch-thumb');
        if (thumb) thumb.dataset.state = on ? 'checked' : 'unchecked';
      };
      toggle.addEventListener('click', () => {
        const s = getSettings();
        saveSettings({ ...s, miniPlayer: s.miniPlayer === false });
        dismissed = false;
        sync();
        update();
      });
      sync();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
