// public/xmas-banner.js — The Christmas banner on the Character sheet tab
// (views/tabs/characterSheet.js, turned on in Settings): a snowy night by
// Grimbold's shop, drawn in pixels on a small canvas that CSS scales up. The
// characters hang from garlands as baubles in Santa hats (sprites from
// /admin/assets/xmas-sprites.png, made by scripts/xmas-sprites.py). Hover a
// bauble for the name; DMs click it to open the sheet. Snow falls, lights
// blink and smoke rises unless the viewer prefers reduced motion. "Fold away"
// is remembered in this browser.

(function () {
  'use strict';

  const section = document.querySelector('.xmas-banner');
  if (!section) return;
  const canvas = section.querySelector('canvas');
  const scene = section.querySelector('.xmas-banner-scene');
  const tip = section.querySelector('.xmas-banner-tip');
  const toggle = section.querySelector('.xmas-banner-toggle');
  const ctx = canvas.getContext('2d');
  const baubles = JSON.parse(section.dataset.baubles || '[]');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FOLD_KEY = 'xmasBannerFolded';

  const SCALE = 2;          // screen pixels per scene pixel
  const SPRITE = 32;        // a bauble's portrait, in scene pixels
  const STEP = 38;          // room per bauble along a garland
  const ROW = 60;           // from one garland to the next
  const GROUND = 34;        // the snow and the buildings under the garlands

  const C = {
    sky: ['#0b1030', '#111a43', '#1b2456', '#2a2c63', '#3b336b'],
    star: '#fff6d8', moon: '#f6ecc8', moonShade: '#d9cfa8',
    hillFar: '#4b5b8f', hillNear: '#6f80b3',
    snow: '#e9f1ff', snowShade: '#b9c8e8', snowDeep: '#8fa2cf',
    wood: '#5a3a26', woodDark: '#3d2617', beam: '#2c1a10', stone: '#6d6a78',
    window: '#ffc861', windowHot: '#fff0b0', door: '#7a2e1f',
    needle: '#1f6b3a', needleDark: '#124a27', needleLight: '#2f8f4e', trunk: '#4a2d1a',
    gold: '#f4c542', goldDark: '#b8862a', red: '#d8323c', redDark: '#9c1f2a', white: '#fbfbff', whiteShade: '#c9d3ea',
    rope: '#2e7d45', ropeDark: '#1b5530', string: '#d9b45a', outline: '#140d1c',
    lights: ['#ff5a5f', '#ffd25a', '#5ad1ff', '#7dff8a', '#ff8af0']
  };

  // A fixed seed: the same stars every time.
  function seeded(seed) {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
  }

  let W = 0;
  let H = 0;
  let layout = [];          // [{ entry, x, y, attachX, attachY, hatLeft }]
  let garlands = [];        // [{ y, sag }]
  let stars = [];
  let flakes = [];
  let hovered = -1;
  let sprites = null;

  const px = (x, y, w, h, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  };

  // ── Layout ────────────────────────────────────────────────────────────────

  function garlandY(garland, x) {
    const t = x / W;
    return garland.y + Math.round(garland.sag * 4 * t * (1 - t));
  }

  function build() {
    W = Math.max(160, Math.floor(scene.clientWidth / SCALE));
    const perRow = Math.max(1, Math.floor((W - 12) / STEP));
    const rows = Math.max(1, Math.ceil(baubles.length / perRow));
    H = 6 + rows * ROW + GROUND;
    canvas.width = W;
    canvas.height = H;
    canvas.style.width = `${W * SCALE}px`;
    canvas.style.height = `${H * SCALE}px`;

    garlands = [];
    layout = [];
    for (let row = 0; row < rows; row += 1) {
      const garland = { y: 3 + row * ROW, sag: 7 };
      garlands.push(garland);
      const items = baubles.slice(row * perRow, (row + 1) * perRow);
      const span = items.length * STEP;
      const left = Math.round((W - span) / 2 + (row % 2 ? STEP / 4 : -STEP / 4));
      items.forEach((entry, index) => {
        const centre = Math.min(W - 18, Math.max(18, left + index * STEP + STEP / 2));
        const n = row * perRow + index;
        const drop = n % 2 ? 4 : 0;               // every other bauble hangs a little lower
        const attachX = Math.round(centre);
        const attachY = garlandY(garland, attachX);
        layout.push({ entry, n, attachX, attachY, x: Math.round(centre - SPRITE / 2), y: attachY + 20 + drop, hatLeft: n % 3 === 1 });
      });
    }

    const random = seeded(11);
    stars = Array.from({ length: Math.round(W * H / 140) }, () => ({ x: Math.floor(random() * W), y: Math.floor(Math.pow(random(), 1.4) * (H - GROUND)), bright: random() > 0.8, phase: random() * 6 }));
    flakes = Array.from({ length: Math.round(W * H / 90) }, () => ({ x: random() * W, y: random() * H, speed: 4 + random() * 8, drift: random() * 6, size: random() > 0.85 ? 2 : 1 }));
  }

  // ── The scene ─────────────────────────────────────────────────────────────

  function sky() {
    const bands = C.sky.length;
    const band = Math.ceil(H / bands);
    for (let i = 0; i < bands; i += 1) {
      px(0, i * band, W, band, C.sky[i]);
      if (i < bands - 1) {
        // A checkered line where two bands meet, as old games did.
        ctx.fillStyle = C.sky[i + 1];
        for (let x = (i % 2); x < W; x += 2) ctx.fillRect(x, (i + 1) * band - 1, 1, 1);
      }
    }
  }

  function drawStars(time) {
    for (const star of stars) {
      const on = !star.bright || Math.sin(time * 2 + star.phase) > -0.3;
      if (!on) continue;
      px(star.x, star.y, 1, 1, star.bright ? C.star : '#9aa3d6');
    }
  }

  function moon() {
    const cx = W - 34;
    const cy = 16;
    for (let y = -9; y <= 9; y += 1) {
      for (let x = -9; x <= 9; x += 1) {
        if (x * x + y * y > 81) continue;
        const shaded = (x - 3) * (x - 3) + (y + 2) * (y + 2) < 30 && x > 0;
        px(cx + x, cy + y, 1, 1, shaded ? C.moonShade : C.moon);
      }
    }
  }

  function hills() {
    const base = H - GROUND;
    for (let x = 0; x < W; x += 1) {
      const far = Math.round(10 + Math.sin(x / 23) * 5 + Math.sin(x / 9 + 1) * 2);
      px(x, base - far, 1, far + 2, C.hillFar);
      px(x, base - far, 1, 1, C.snowShade);
    }
    for (let x = 0; x < W; x += 1) {
      const near = Math.round(4 + Math.sin(x / 31 + 2) * 3 + Math.sin(x / 13) * 1.5);
      px(x, base - near, 1, near + 2, C.hillNear);
      px(x, base - near, 1, 1, C.snow);
    }
  }

  function ground() {
    const base = H - GROUND;
    px(0, base, W, GROUND, C.snow);
    for (let x = 0; x < W; x += 1) {
      const wave = Math.round(Math.sin(x / 7) * 1.5 + Math.sin(x / 17) * 2);
      px(x, base + 10 + wave, 1, 1, C.snowShade);
      if (x % 3 === 0) px(x, base + 22 + Math.round(Math.sin(x / 11) * 2), 1, 1, C.snowShade);
    }
    px(0, H - 3, W, 3, C.snowShade);
  }

  // Grimbold's shop: timber and stone, a snowy roof, warm windows, a sign.
  function shop(time) {
    const left = Math.max(6, Math.round(W * 0.06));
    const base = H - GROUND + 6;
    const width = 58;
    const wall = 26;
    const top = base - wall;
    // Chimney and smoke.
    px(left + 40, top - 22, 7, 14, C.stone);
    px(left + 39, top - 23, 9, 2, C.snow);
    if (!still) {
      for (let i = 0; i < 4; i += 1) {
        const rise = (time * 5 + i * 6) % 24;
        const x = left + 43 + Math.round(Math.sin((time + i) * 1.5) * 2 + rise / 5);
        ctx.globalAlpha = Math.max(0, 0.6 - rise / 40);
        px(x, top - 25 - rise, 3, 2, '#c9cbe0');
        ctx.globalAlpha = 1;
      }
    }
    // Walls: stone below, timber above.
    px(left, top, width, wall, C.wood);
    px(left, base - 7, width, 7, C.stone);
    for (let x = left; x < left + width; x += 6) px(x + ((x / 6) % 2 ? 3 : 0), base - 4, 2, 1, '#55525f');
    px(left, top, 2, wall, C.beam);
    px(left + width - 2, top, 2, wall, C.beam);
    px(left, top + 8, width, 1, C.beam);
    // Roof, snow on it.
    for (let row = 0; row < 14; row += 1) {
      const inset = 14 - row;
      px(left - 4 + inset, top - 14 + row, width + 8 - inset * 2, 1, row < 3 ? C.snow : row < 5 ? C.snowShade : C.woodDark);
    }
    for (let x = left - 4; x < left + width + 4; x += 5) px(x, top, 2, 2 + (x % 3), C.whiteShade); // icicles
    // Windows: two lit panes that flicker.
    const flicker = still ? 0 : Math.sin(time * 7) + Math.sin(time * 11.3);
    for (const wx of [left + 6, left + 38]) {
      px(wx - 1, top + 11, 13, 10, C.beam);
      px(wx, top + 12, 11, 8, flicker > 1.2 ? C.windowHot : C.window);
      px(wx + 5, top + 12, 1, 8, C.beam);
      px(wx, top + 15, 11, 1, C.beam);
      px(wx - 1, top + 21, 13, 1, C.snow);
    }
    // Door with a wreath.
    px(left + 22, base - 15, 12, 15, C.door);
    px(left + 22, base - 15, 12, 1, C.beam);
    px(left + 31, base - 8, 1, 2, C.gold);
    for (const [dx, dy] of [[0, -2], [1, -2], [2, -1], [2, 0], [2, 1], [1, 2], [0, 2], [-1, 2], [-2, 1], [-2, 0], [-2, -1], [-1, -2]]) px(left + 28 + dx, base - 11 + dy, 1, 1, C.needle);
    px(left + 28, base - 9, 1, 1, C.red);
    // The hanging sign: a coin on a board.
    px(left + width + 1, top + 6, 8, 1, C.beam);
    px(left + width + 2, top + 7, 1, 2, C.beam);
    px(left + width + 7, top + 7, 1, 2, C.beam);
    px(left + width + 1, top + 9, 8, 7, C.wood);
    px(left + width + 3, top + 10, 4, 5, C.gold);
    px(left + width + 4, top + 11, 2, 3, C.goldDark);
    // Snow piled at the foot.
    px(left - 3, base - 1, width + 6, 2, C.snow);
  }

  // A tall tree with a star and blinking lights.
  function tree(time) {
    const centre = W - Math.max(30, Math.round(W * 0.08));
    const base = H - GROUND + 8;
    const height = 46;
    px(centre - 2, base - 6, 5, 6, C.trunk);
    const tiers = [[0, 14, 6], [11, 21, 9], [22, 30, 13], [33, 40, 17]];
    const lightSpots = [];
    for (const [from, to, half] of tiers) {
      for (let y = from; y <= to; y += 1) {
        const t = (y - from) / (to - from);
        const reach = Math.round(2 + t * half);
        const row = base - height + y;
        px(centre - reach, row, reach * 2 + 1, 1, C.needle);
        px(centre - reach, row, 1, 1, C.needleDark);
        px(centre + reach, row, 1, 1, C.needleDark);
        if (y === to) {
          px(centre - reach, row, reach * 2 + 1, 1, C.needleDark);
          px(centre - reach + 1, row - 1, Math.max(1, reach - 2), 1, C.snow);
        }
        if ((y + from) % 4 === 0) lightSpots.push([centre - reach + 2 + ((y * 7) % Math.max(1, reach * 2 - 3)), row]);
        if (y % 3 === 0) px(centre - Math.round(reach / 2), row, 1, 1, C.needleLight);
      }
    }
    lightSpots.forEach(([x, y], i) => {
      const on = still || Math.sin(time * 3 + i * 1.7) > -0.2;
      px(x, y, 1, 1, on ? C.lights[i % C.lights.length] : C.needleDark);
    });
    // The star.
    const top = base - height - 3;
    const glow = still || Math.sin(time * 2.5) > 0;
    px(centre, top - 2, 1, 5, C.gold);
    px(centre - 2, top, 5, 1, C.gold);
    px(centre - 1, top - 1, 3, 3, glow ? '#fff2a8' : C.gold);
    // Presents under it.
    px(centre - 14, base - 4, 7, 5, C.red);
    px(centre - 11, base - 4, 1, 5, C.gold);
    px(centre + 7, base - 5, 8, 6, '#3d7fd6');
    px(centre + 10, base - 5, 2, 6, C.white);
  }

  function snowman() {
    const centre = Math.round(W * 0.5);
    const base = H - GROUND + 20;
    const ball = (cx, cy, r) => {
      for (let y = -r; y <= r; y += 1) {
        for (let x = -r; x <= r; x += 1) {
          if (x * x + y * y > r * r + r * 0.6) continue;
          px(cx + x, cy + y, 1, 1, x + y > r * 0.6 ? C.whiteShade : C.white);
        }
      }
    };
    ball(centre, base - 5, 6);
    ball(centre, base - 15, 4);
    px(centre - 1, base - 16, 1, 1, C.outline);
    px(centre + 2, base - 16, 1, 1, C.outline);
    px(centre + 1, base - 15, 3, 1, '#f08a24');
    px(centre - 4, base - 12, 9, 2, C.red);             // scarf
    px(centre + 2, base - 11, 2, 4, C.redDark);
    px(centre - 3, base - 21, 7, 2, C.outline);         // hat
    px(centre - 2, base - 25, 5, 4, C.outline);
    px(centre - 2, base - 22, 5, 1, C.red);
    px(centre, base - 7, 1, 1, C.outline);
    px(centre, base - 4, 1, 1, C.outline);
  }

  // ── Garlands and baubles ──────────────────────────────────────────────────

  function drawGarland(garland, index, time) {
    for (let x = 0; x < W; x += 1) {
      const y = garlandY(garland, x);
      px(x, y, 1, 3, (x + index) % 3 ? C.rope : C.ropeDark);
      if (x % 4 === 1) px(x, y - 1, 1, 1, C.needleLight);
      if (x % 4 === 3) px(x, y + 3, 1, 1, C.ropeDark);
    }
    for (let x = 6, i = 0; x < W; x += 11, i += 1) {
      const on = still || Math.sin(time * 2.2 + i * 2.1 + index) > -0.1;
      px(x, garlandY(garland, x) + 1, 2, 2, on ? C.lights[(i + index) % C.lights.length] : C.ropeDark);
    }
  }

  // The hat: a red cone leaning to one side, white brim and pompom.
  // Returns where the string ties on (the pompom).
  function hat(x, y, leftward) {
    const brimTop = y - 2;
    const tipX = leftward ? x + 7 : x + SPRITE - 8;
    const tipY = y - 13;
    for (let row = tipY; row < brimTop; row += 1) {
      const t = (row - tipY) / (brimTop - tipY);
      const from = Math.round(tipX + (x + 7 - tipX) * t);
      const to = Math.round(tipX + (x + SPRITE - 8 - tipX) * t);
      px(from, row, to - from + 1, 1, C.red);
      px(leftward ? from : to, row, 1, 1, C.redDark);
    }
    px(x + 5, brimTop, SPRITE - 10, 4, C.white);
    px(x + 6, brimTop + 3, SPRITE - 12, 1, C.whiteShade);
    px(x + 4, brimTop + 1, 1, 2, C.white);
    px(x + SPRITE - 5, brimTop + 1, 1, 2, C.white);
    px(tipX - 1, tipY - 2, 3, 3, C.white);
    px(tipX + 1, tipY, 1, 1, C.whiteShade);
    return { x: tipX, y: tipY - 2 };
  }

  function ring(cx, cy, radius, color) {
    ctx.fillStyle = color;
    for (let a = 0; a < 360; a += 3) {
      const rad = (a * Math.PI) / 180;
      ctx.fillRect(Math.round(cx + Math.cos(rad) * radius), Math.round(cy + Math.sin(rad) * radius), 1, 1);
    }
  }

  function drawBauble(item, index, time) {
    const bob = still ? 0 : Math.round(Math.sin(time * 1.3 + item.n * 0.9) * 0.6);
    const x = item.x;
    const y = item.y + bob;
    const cx = x + SPRITE / 2 - 0.5;
    const cy = y + SPRITE / 2 - 0.5;
    item.drawnY = y;
    // String first, so the hat covers its end.
    const tieX = item.hatLeft ? x + 7 : x + SPRITE - 8;
    const tieY = y - 15;
    const fromY = item.attachY + 2;
    for (let row = fromY; row <= tieY; row += 1) {
      const t = (row - fromY) / Math.max(1, tieY - fromY);
      px(Math.round(item.attachX + (tieX - item.attachX) * t), row, 1, 1, C.string);
    }
    ring(cx, cy, SPRITE / 2 + 0.6, C.outline);
    if (index === hovered) ring(cx, cy, SPRITE / 2 + 1.6, C.gold);
    if (sprites) ctx.drawImage(sprites, item.entry.sprite * SPRITE, 0, SPRITE, SPRITE, x, y, SPRITE, SPRITE);
    else {
      ctx.fillStyle = C.lights[item.n % C.lights.length];
      ctx.beginPath();
      ctx.arc(cx, cy, SPRITE / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    // A glint, like glass.
    px(x + 7, y + 7, 2, 1, 'rgba(255,255,255,0.55)');
    px(x + 6, y + 8, 1, 2, 'rgba(255,255,255,0.55)');
    hat(x, y, item.hatLeft);
  }

  function drawSnow(time, dt) {
    ctx.fillStyle = C.white;
    for (const flake of flakes) {
      if (!still) {
        flake.y += flake.speed * dt;
        if (flake.y > H) {
          flake.y = -2;
          flake.x = Math.random() * W;
        }
      }
      const x = Math.round(flake.x + Math.sin(time * 0.8 + flake.drift) * 2) % W;
      ctx.fillRect(x, Math.round(flake.y), flake.size, flake.size);
    }
  }

  // ── Drawing loop ──────────────────────────────────────────────────────────

  let last = 0;
  let running = false;
  let visible = true;

  function frame(now) {
    const time = now / 1000;
    const dt = last ? Math.min(0.2, time - last) : 0;
    last = time;
    ctx.imageSmoothingEnabled = false;
    sky();
    drawStars(time);
    moon();
    hills();
    ground();
    shop(time);
    snowman();
    tree(time);
    drawSnow(time, dt);
    garlands.forEach((garland, index) => drawGarland(garland, index, time));
    layout.forEach((item, index) => drawBauble(item, index, time));
  }

  let lastDraw = 0;
  function loop(now) {
    if (!running) return;
    if (now - lastDraw > 1000 / 15) { // 15 frames a second: pixel art, not video
      lastDraw = now;
      frame(now);
    }
    requestAnimationFrame(loop);
  }

  function start() {
    if (still || running || !visible || section.classList.contains('folded')) return;
    running = true;
    requestAnimationFrame(loop);
  }

  function stop() {
    running = false;
    last = 0;
  }

  // ── Hover, click, fold ────────────────────────────────────────────────────

  function baubleAt(event) {
    const box = canvas.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * W;
    const y = ((event.clientY - box.top) / box.height) * H;
    return layout.findIndex(item => {
      const top = item.drawnY !== undefined ? item.drawnY : item.y;
      const dx = x - (item.x + SPRITE / 2);
      const dy = y - (top + SPRITE / 2);
      return dx * dx + dy * dy <= (SPRITE / 2 + 1) ** 2 || (y >= top - 15 && y < top && Math.abs(dx) < 12);
    });
  }

  canvas.addEventListener('mousemove', event => {
    const index = baubleAt(event);
    if (index !== hovered) {
      hovered = index;
      if (still) frame(0);
    }
    if (index < 0) {
      tip.hidden = true;
      canvas.style.cursor = '';
      return;
    }
    const item = layout[index];
    tip.textContent = item.entry.name;
    tip.hidden = false;
    const sceneBox = scene.getBoundingClientRect();
    const canvasBox = canvas.getBoundingClientRect();
    tip.style.left = `${canvasBox.left - sceneBox.left + (item.x + SPRITE / 2) * SCALE}px`;
    tip.style.top = `${canvasBox.top - sceneBox.top + (item.y + SPRITE + 3) * SCALE}px`;
    canvas.style.cursor = item.entry.href ? 'pointer' : '';
  });

  canvas.addEventListener('mouseleave', () => {
    hovered = -1;
    tip.hidden = true;
    if (still) frame(0);
  });

  canvas.addEventListener('click', event => {
    const index = baubleAt(event);
    if (index >= 0 && layout[index].entry.href) window.location.href = layout[index].entry.href;
  });

  function setFolded(folded) {
    section.classList.toggle('folded', folded);
    toggle.textContent = folded ? 'Unfold' : 'Fold away';
    toggle.setAttribute('aria-expanded', String(!folded));
    try { localStorage.setItem(FOLD_KEY, folded ? '1' : '0'); } catch { /* private mode */ }
    if (folded) stop();
    else {
      build();
      frame(performance.now());
      start();
    }
  }

  toggle.addEventListener('click', () => setFolded(!section.classList.contains('folded')));

  document.addEventListener('visibilitychange', () => {
    visible = !document.hidden;
    if (visible) start(); else stop();
  });

  let resizeTimer = null;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (section.classList.contains('folded')) return;
      const width = Math.max(160, Math.floor(scene.clientWidth / SCALE));
      if (width === W) return;
      build();
      frame(performance.now());
    }, 100);
  }).observe(scene);

  let folded = false;
  try { folded = localStorage.getItem(FOLD_KEY) === '1'; } catch { /* private mode */ }
  const image = new Image();
  image.onload = () => {
    sprites = image;
    if (!section.classList.contains('folded')) frame(performance.now());
  };
  image.src = section.dataset.sprites;
  setFolded(folded);
}());
