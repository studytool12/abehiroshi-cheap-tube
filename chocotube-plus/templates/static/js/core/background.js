(() => {
  /* v1.4: 壁紙（localStorage 'choco_wallpaper' {type:'color'|'image'|'none', value}）。
     全テーマ・全ページで適用する。壁紙がある場合は星空キャンバスを描かない
     （壁紙を隠してしまうため）。設定ページから window.applyWallpaper() で即時反映する。 */
  function paintWallpaper(wp) {
    const body = document.body;
    body.style.backgroundImage = '';
    body.style.backgroundColor = '';
    body.style.backgroundSize = '';
    body.style.backgroundPosition = '';
    body.style.backgroundAttachment = '';
    body.classList.remove('has-wallpaper');
    if (!wp || wp.type === 'none' || !wp.value) return false;
    // 星空は壁紙が実際に適用されたときにここで消す（呼び出し元では消さない）。
    const removeStarfield = () => {
      const sf = document.getElementById('starfield');
      if (sf) sf.remove();
    };
    if (wp.type === 'color') {
      body.classList.add('has-wallpaper');
      body.style.backgroundColor = wp.value;
      removeStarfield();
      return true;
    }
    if (wp.type === 'image') {
      // v1.59 (n9): 画像として読めない URL（Instagram のプロフィール URL
      // 等）は背景にしない。読み込み成功時のみ適用し、失敗時は星空の
      // ままにする。従来は読めない URL でも has-wallpaper が付き星空が
      // 消え、背景が真っ白になっていた。
      const img = new Image();
      img.onload = () => {
        body.classList.add('has-wallpaper');
        body.style.backgroundImage = 'url("' + wp.value.replace(/"/g, '%22') + '")';
        body.style.backgroundSize = 'cover';
        body.style.backgroundPosition = 'center';
        body.style.backgroundAttachment = 'fixed';
        removeStarfield();
      };
      img.onerror = () => {};
      img.src = wp.value;
      // 読み込み中は true を返し、サイト壁紙の二重適用を防ぐ。
      return true;
    }
    return false;
  }

  function applyWallpaper() {
    let wp = null;
    try { wp = JSON.parse(localStorage.getItem('choco_wallpaper') || 'null'); } catch (e) {}
    return paintWallpaper(wp);
  }
  window.applyWallpaper = applyWallpaper;
  const wallpaperOn = applyWallpaper();
  if (wallpaperOn) return;

  /* v1.14: 固定壁紙（owner がサイト全体に設定したもの）。
     自分の壁紙がない人だけ、サイト設定の壁紙を使う。10 分だけ
     sessionStorage に覚えて、ページを開くたびに聞きに行かない。 */
  (function applySiteWallpaper() {
    try {
      const raw = sessionStorage.getItem('choco_site_settings');
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && Date.now() - cached.ts < 10 * 60 * 1000) {
          if (cached.settings && cached.settings.wallpaper) {
            // v1.59 (n9): 星空の除去は paintWallpaper が行う（画像の
            // 読み込み成功時のみ）。ここでは消さない。
            paintWallpaper(cached.settings.wallpaper);
          }
          return;
        }
      }
    } catch (e) {}
    fetch('/api/site-settings', { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        try { sessionStorage.setItem('choco_site_settings', JSON.stringify({ settings: data, ts: Date.now() })); } catch (e) {}
        if (data.wallpaper) paintWallpaper(data.wallpaper);
      })
      .catch(() => {});
  })();

  /* abehiroshi-cheap: 星空キャンバスは pro / midnight でのみ描く。
     graphite / ember は各テーマの背景色を潰さないよう描画自体を止める。
     保存値の移行（旧 default→pro 等）は base.html の head で済んでいるため、
     ここでは移行後の値で判定できる。未設定・読めない場合は移行先の pro 扱い。 */
  let _theme = 'pro';
  try { _theme = localStorage.getItem('ui-theme') || 'pro'; } catch (e) {}
  if (_theme !== 'pro' && _theme !== 'midnight') return;

  const canvas = document.createElement('canvas');
  canvas.id = 'starfield';
  canvas.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:-1;pointer-events:none;';
  document.body.prepend(canvas);

  const ctx = canvas.getContext('2d');
  let W, H, stars, nebulas;

  function resize() {
    W = canvas.width = window.innerWidth;
    H = canvas.height = window.innerHeight;
  }

  function initStars() {
    stars = Array.from({ length: 220 }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      r: Math.random() * 1.4 + 0.2,
      alpha: Math.random() * 0.8 + 0.2,
      speed: Math.random() * 0.012 + 0.003,
      phase: Math.random() * Math.PI * 2,
      color: ['#ffffff', '#c4b5fd', '#7dd3fc', '#f9a8d4', '#a5f3fc'][Math.floor(Math.random() * 5)],
    }));

    nebulas = [
      { x: W * 0.15, y: H * 0.25, r: W * 0.38, color: 'rgba(109,40,217,0.07)' },
      { x: W * 0.82, y: H * 0.65, r: W * 0.42, color: 'rgba(6,182,212,0.055)' },
      { x: W * 0.5,  y: H * 0.5,  r: W * 0.55, color: 'rgba(236,72,153,0.038)' },
      { x: W * 0.7,  y: H * 0.1,  r: W * 0.3,  color: 'rgba(167,139,250,0.06)' },
    ];
  }

  let frame = 0;
  function draw() {
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = '#050914';
    ctx.fillRect(0, 0, W, H);

    nebulas.forEach(n => {
      const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r);
      g.addColorStop(0, n.color);
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    });

    frame++;
    stars.forEach(s => {
      const twinkle = s.alpha * (0.6 + 0.4 * Math.sin(frame * s.speed + s.phase));
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.globalAlpha = twinkle;
      ctx.fill();

      if (s.r > 0.9) {
        ctx.globalAlpha = twinkle * 0.25;
        ctx.shadowBlur = 6;
        ctx.shadowColor = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    });

    ctx.globalAlpha = 1;
    requestAnimationFrame(draw);
  }

  window.addEventListener('resize', () => { resize(); initStars(); });
  resize();
  initStars();
  draw();
})();
