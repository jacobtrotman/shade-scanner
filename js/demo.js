// Generates synthetic "photos" of a pair of sunglasses so the app can be tried
// without taking any pictures. They are drawn like a product shot on a light backdrop.

function rand(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }

function backdrop(ctx, W, H) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#f3f3f1'); g.addColorStop(1, '#e6e6e3');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const r = rand(7); const img = ctx.getImageData(0, 0, W, H); const d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (r() - 0.5) * 6; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  ctx.putImageData(img, 0, 0);
}

function tortoise(ctx, W, H) {
  ctx.fillStyle = '#4a2511'; ctx.fillRect(0, 0, W, H);
  const r = rand(42);
  for (let k = 0; k < 520; k++) {
    const x = r() * W, y = r() * H, rr = 4 + r() * 22;
    const c = r();
    ctx.fillStyle = c < 0.35 ? 'rgba(150,80,25,0.55)' : c < 0.7 ? 'rgba(25,10,4,0.6)' : 'rgba(200,120,40,0.35)';
    ctx.beginPath(); ctx.ellipse(x, y, rr, rr * (0.5 + r()), r() * 3, 0, Math.PI * 2); ctx.fill();
  }
}

// The glasses alone, on a transparent 1200x520 layer.
export function glassesLayer() {
  const W = 1200, H = 520;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const cy = 255, lw = 360, lh = 250, gap = 110;
  const L = W / 2 - gap / 2 - lw / 2, R = W / 2 + gap / 2 + lw / 2;

  // frame body (tortoiseshell) clipped to the outer outline
  const frameCanvas = document.createElement('canvas'); frameCanvas.width = W; frameCanvas.height = H;
  const fc = frameCanvas.getContext('2d', { willReadFrequently: true });
  tortoise(fc, W, H);
  ctx.save();
  const outline = new Path2D();
  // build outline path pieces
  const addLens = (cx, mirror, grow) => {
    const a = lw / 2 + grow, b = lh / 2 + grow, n = 3.2; const path = new Path2D();
    for (let k = 0; k <= 200; k++) {
      const t = (k / 200) * Math.PI * 2, cc = Math.cos(t), s = Math.sin(t);
      const ty = Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
      const taper = 1 - 0.14 * (ty + 1) / 2;
      let x = a * taper * Math.sign(cc) * Math.pow(Math.abs(cc), 2 / n);
      const outer = mirror ? -1 : 1;
      if (ty < 0 && x * outer > 0) x *= 1 + 0.08 * -ty;
      const y = b * ty;
      if (k === 0) path.moveTo(cx + x, cy + y); else path.lineTo(cx + x, cy + y);
    }
    path.closePath(); return path;
  };
  outline.addPath(addLens(L, true, 30)); outline.addPath(addLens(R, false, 30));
  // bridge + end pieces
  outline.rect(W / 2 - gap / 2 - 20, cy - lh / 2 - 22, gap + 40, 46);
  outline.rect(L - lw / 2 - 52, cy - lh / 2 - 26, 60, 52);
  outline.rect(R + lw / 2 - 8, cy - lh / 2 - 26, 60, 52);
  ctx.clip(outline, 'nonzero');
  ctx.drawImage(frameCanvas, 0, 0);
  // subtle highlight along the top
  const hg = ctx.createLinearGradient(0, cy - lh / 2 - 40, 0, cy - lh / 2 + 10);
  hg.addColorStop(0, 'rgba(255,255,255,0.25)'); hg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = hg; ctx.fillRect(0, 0, W, H);
  ctx.restore();

  // lenses: dark green-grey gradient with a reflection
  for (const [cx, m] of [[L, true], [R, false]]) {
    const lp = addLens(cx, m, 0);
    ctx.save(); ctx.clip(lp);
    const g = ctx.createLinearGradient(0, cy - lh / 2, 0, cy + lh / 2);
    g.addColorStop(0, '#1b2420'); g.addColorStop(1, '#3a4a40');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.beginPath(); ctx.ellipse(cx - 60, cy - 50, 120, 40, -0.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  // tiny hinge rivets
  ctx.fillStyle = '#c9c4b8';
  for (const x of [L - lw / 2 - 30, R + lw / 2 + 30]) { ctx.beginPath(); ctx.arc(x, cy - lh / 2, 6, 0, Math.PI * 2); ctx.fill(); }
  return c;
}

export function demoFront() {
  const g = glassesLayer();
  const c = document.createElement('canvas'); c.width = g.width; c.height = g.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  backdrop(ctx, c.width, c.height);
  ctx.drawImage(g, 0, 0);
  return c;
}

// A realistic "messy desk" shot: two-tone surface, cast shadow, and other objects around.
export function demoFrontCluttered() {
  const W = 1600, H = 1100;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  // light wooden desk with a sheet of paper on it
  const wood = ctx.createLinearGradient(0, 0, W, H);
  wood.addColorStop(0, '#d9c3a0'); wood.addColorStop(1, '#cbb08a');
  ctx.fillStyle = wood; ctx.fillRect(0, 0, W, H);
  const r = rand(11);
  for (let k = 0; k < 90; k++) { ctx.strokeStyle = `rgba(120,85,45,${0.05 + r() * 0.07})`; ctx.lineWidth = 1 + r() * 3; ctx.beginPath(); const y = r() * H; ctx.moveTo(0, y); ctx.bezierCurveTo(W * 0.3, y + 30 * (r() - 0.5), W * 0.6, y + 30 * (r() - 0.5), W, y + 20 * (r() - 0.5)); ctx.stroke(); }
  ctx.save(); ctx.translate(800, 560); ctx.rotate(-0.03);
  ctx.shadowColor = 'rgba(0,0,0,0.18)'; ctx.shadowBlur = 18; ctx.fillStyle = '#f4f3ef'; ctx.fillRect(-640, -360, 1280, 720); ctx.restore();
  // phone (dark) bottom-left, partly on the paper
  ctx.save(); ctx.translate(250, 900); ctx.rotate(0.35);
  ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 20; ctx.fillStyle = '#1c1d22';
  ctx.beginPath(); ctx.roundRect(-90, -175, 180, 350, 26); ctx.fill(); ctx.restore();
  // keys + ring (metal) top-right
  ctx.save(); ctx.translate(1380, 170); ctx.strokeStyle = '#8f949b'; ctx.lineWidth = 9; ctx.beginPath(); ctx.arc(0, 0, 38, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#a7abb1'; ctx.rotate(0.6); ctx.fillRect(30, -12, 130, 24); ctx.beginPath(); ctx.arc(175, 0, 34, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  // pen at the bottom
  ctx.save(); ctx.translate(980, 1010); ctx.rotate(-0.12); ctx.fillStyle = '#1d4fa8'; ctx.beginPath(); ctx.roundRect(-260, -11, 520, 22, 10); ctx.fill(); ctx.fillStyle = '#c9ccd1'; ctx.fillRect(250, -7, 40, 14); ctx.restore();
  // coin
  ctx.fillStyle = '#b8893c'; ctx.beginPath(); ctx.arc(1420, 860, 48, 0, Math.PI * 2); ctx.fill();
  // the sunglasses, with a soft cast shadow on the paper
  const g = glassesLayer();
  const gx = 230, gy = 300, s = 0.95;
  const sh = document.createElement('canvas'); sh.width = g.width; sh.height = g.height;
  const sc = sh.getContext('2d', { willReadFrequently: true }); sc.drawImage(g, 0, 0); sc.globalCompositeOperation = 'source-in'; sc.fillStyle = 'rgba(60,50,40,0.35)'; sc.fillRect(0, 0, sh.width, sh.height);
  ctx.save(); ctx.filter = 'blur(10px)'; ctx.drawImage(sh, gx + 14, gy + 26, g.width * s, g.height * s); ctx.restore();
  ctx.drawImage(g, gx, gy, g.width * s, g.height * s);
  // a little noise like a real camera
  const img = ctx.getImageData(0, 0, W, H); const d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (r() - 0.5) * 8; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function demoSide() {
  const W = 1200, H = 360;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  backdrop(ctx, W, H);
  const fcv = document.createElement('canvas'); fcv.width = W; fcv.height = H;
  tortoise(fcv.getContext('2d', { willReadFrequently: true }), W, H);
  // temple arm: hinge at the left, bends down at the right (ear end)
  const path = new Path2D();
  const x0 = 90, y0 = 110, L = 1000, bendAt = 0.72 * L;
  const top = [], bot = [];
  for (let t = 0; t <= 1.0001; t += 0.005) {
    const dist = t * L; let x, y;
    if (dist <= bendAt) { x = x0 + dist; y = y0 + dist * 0.03; }
    else { const k = dist - bendAt; const ang = (k / (L - bendAt)) * 0.85; x = x0 + bendAt + Math.sin(ang) / 0.85 * k * 0.92; y = y0 + bendAt * 0.03 + (1 - Math.cos(ang)) / 0.85 * k * 1.7; }
    const hh = (t < 0.12 ? 44 : 44 - (t - 0.12) * 26);
    top.push([x, y - hh / 2]); bot.push([x, y + hh / 2]);
  }
  path.moveTo(top[0][0], top[0][1]);
  top.forEach(p => path.lineTo(p[0], p[1]));
  bot.reverse().forEach(p => path.lineTo(p[0], p[1]));
  path.closePath();
  ctx.save(); ctx.clip(path); ctx.drawImage(fcv, 0, 0);
  ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(0, 0, W, y0 - 8);
  ctx.restore();
  ctx.fillStyle = '#c9c4b8'; ctx.beginPath(); ctx.arc(x0 + 30, y0, 6, 0, Math.PI * 2); ctx.fill();
  return c;
}

// A pretend shop listing: the kind of gallery a product page has (front, angled, side and
// "lifestyle" shots) plus its description with the size code.
function productShot(draw, W, H) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  draw(ctx);
  return c;
}
export function demoListing() {
  const g = glassesLayer();
  const front = productShot(ctx => {
    ctx.save(); ctx.filter = 'blur(14px)'; ctx.globalAlpha = 0.18; ctx.drawImage(g, 110, 175, 1180, 470); ctx.restore();
    ctx.drawImage(g, 100, 140);
  }, 1400, 800);
  const angled = productShot(ctx => { // three-quarter view: the far half foreshortened
    ctx.drawImage(g, 0, 0, 600, 520, 160, 150, 600, 520);
    ctx.drawImage(g, 600, 0, 600, 520, 760, 180, 330, 470);
  }, 1400, 800);
  const sideImg = demoSide();
  const side = productShot(ctx => ctx.drawImage(sideImg, 100, 220), 1400, 800);
  const lifestyle = demoFrontCluttered();
  return {
    title: 'Demo Tortoise Square Sunglasses',
    images: [angled, front, lifestyle, side],
    text: 'Tortoise square sunglasses in hand-polished acetate. Size 52□16 140. Lens width: 52 mm · Bridge: 16 mm · Temple length: 140 mm · Lens height: 36 mm. Frame material: Acetate. Lens colour: Dark blue, 100% UV400.',
  };
}
