// Sunglasses scanner: turns photos into masks, then masks into a textured 3D model.
// Everything here runs locally in the browser - no network, no external services.
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

/* ------------------------------------------------------------------ */
/*  Image helpers                                                      */
/* ------------------------------------------------------------------ */

/**
 * Cut-out PNGs (e.g. iPhone "lift subject", Samsung/Pixel object copy, or any background remover):
 * if the image has a transparent background, use its alpha channel as the outline and put the
 * object on a neutral backdrop. Returns the mask, or null for a normal photo.
 */
export function extractAlpha(canvas) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h); const p = img.data;
  let clear = 0, solid = 0;
  for (let i = 3; i < p.length; i += 4) { if (p[i] < 128) clear++; else if (p[i] > 200) solid++; }
  const n = w * h;
  if (clear < n * 0.03 || solid < n * 0.01) return null;
  const m = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = p[i * 4 + 3] / 255; m[i] = a >= 0.5 ? 1 : 0;
    for (let k = 0; k < 3; k++) p[i * 4 + k] = p[i * 4 + k] * a + 236 * (1 - a);
    p[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return m;
}

export function imageToCanvas(img, maxDim = 1000) {
  const iw = img.naturalWidth || img.videoWidth || img.width;
  const ih = img.naturalHeight || img.videoHeight || img.height;
  const s = Math.min(1, maxDim / Math.max(iw, ih));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(iw * s));
  c.height = Math.max(1, Math.round(ih * s));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/* ------------------------------------------------------------------ */
/*  Binary mask morphology                                             */
/* ------------------------------------------------------------------ */

// Chamfer distance transform: distance (px) from each "on" pixel to the nearest "off" pixel.
export function distanceTransform(m, w, h) {
  const INF = 1e9, D1 = 1, D2 = Math.SQRT2;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = m[i] ? INF : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!d[i]) continue;
    let v = d[i];
    v = Math.min(v, x > 0 ? d[i - 1] + D1 : D1);
    v = Math.min(v, y > 0 ? d[i - w] + D1 : D1);
    v = Math.min(v, x > 0 && y > 0 ? d[i - w - 1] + D2 : D2);
    v = Math.min(v, x < w - 1 && y > 0 ? d[i - w + 1] + D2 : D2);
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; if (!d[i]) continue;
    let v = d[i];
    v = Math.min(v, x < w - 1 ? d[i + 1] + D1 : D1);
    v = Math.min(v, y < h - 1 ? d[i + w] + D1 : D1);
    v = Math.min(v, x < w - 1 && y < h - 1 ? d[i + w + 1] + D2 : D2);
    v = Math.min(v, x > 0 && y < h - 1 ? d[i + w - 1] + D2 : D2);
    d[i] = v;
  }
  return d;
}
const notMask = m => { const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = m[i] ? 0 : 1; return o; };
function erode(m, w, h, r) { if (r <= 0) return m.slice(); const d = distanceTransform(m, w, h); const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = d[i] > r ? 1 : 0; return o; }
function dilate(m, w, h, r) { if (r <= 0) return m.slice(); const d = distanceTransform(notMask(m), w, h); const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = (m[i] || d[i] <= r) ? 1 : 0; return o; }
const openM = (m, w, h, r) => dilate(erode(m, w, h, r), w, h, r);
const closeM = (m, w, h, r) => erode(dilate(m, w, h, r), w, h, r);

function fillHoles(m, w, h) {
  const out = new Uint8Array(w * h).fill(1);
  const st = [];
  const seed = i => { if (!m[i] && out[i]) { out[i] = 0; st.push(i); } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (st.length) {
    const i = st.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) seed(i - 1); if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w); if (y < h - 1) seed(i + w);
  }
  return out;
}

function labelComponents(m, w, h) {
  const lab = new Int32Array(w * h);
  const comps = [];
  const st = [];
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || lab[s]) continue;
    const id = comps.length + 1;
    const c = { id, area: 0, x0: w, y0: h, x1: 0, y1: 0, sx: 0, sy: 0 };
    lab[s] = id; st.push(s);
    while (st.length) {
      const i = st.pop(), x = i % w, y = (i / w) | 0;
      c.area++; c.sx += x; c.sy += y;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && m[j] && !lab[j]) { lab[j] = id; st.push(j); }
    }
    comps.push(c);
  }
  return { lab, comps };
}

function keepComponents(m, w, h, pred) {
  const { lab, comps } = labelComponents(m, w, h);
  const keep = new Uint8Array(comps.length + 1);
  comps.forEach(c => { if (pred(c, comps)) keep[c.id] = 1; });
  const o = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) o[i] = keep[lab[i]];
  return o;
}

function componentAt(m, w, h, x, y) {
  const o = new Uint8Array(w * h);
  const s = y * w + x;
  if (!m[s]) return o;
  const st = [s]; o[s] = 1;
  while (st.length) {
    const i = st.pop(), px = i % w, py = (i / w) | 0;
    const nb = [px > 0 ? i - 1 : -1, px < w - 1 ? i + 1 : -1, py > 0 ? i - w : -1, py < h - 1 ? i + w : -1];
    for (const j of nb) if (j >= 0 && m[j] && !o[j]) { o[j] = 1; st.push(j); }
  }
  return o;
}

function kmeans(pts, k, iters) { return kmeansCounts(pts, k, iters).centers; }
function kmeansCounts(pts, k, iters) {
  if (!pts.length) return { centers: [[128, 128, 128]], counts: [1] };
  k = Math.min(k, pts.length);
  const cs = []; let counts = new Array(k).fill(0);
  for (let i = 0; i < k; i++) cs.push(pts[Math.floor((i + 0.5) * pts.length / k)].slice());
  for (let it = 0; it < iters; it++) {
    const acc = cs.map(() => [0, 0, 0, 0]);
    for (const p of pts) {
      let bi = 0, bd = Infinity;
      for (let c = 0; c < k; c++) { const a = p[0] - cs[c][0], b = p[1] - cs[c][1], e = p[2] - cs[c][2]; const dd = a * a + b * b + e * e; if (dd < bd) { bd = dd; bi = c; } }
      acc[bi][0] += p[0]; acc[bi][1] += p[1]; acc[bi][2] += p[2]; acc[bi][3]++;
    }
    acc.forEach((a, c) => { if (a[3]) cs[c] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
    counts = acc.map(a => a[3]);
  }
  return { centers: cs, counts };
}

// Convex hull of a mask, rasterised back to a mask (fills notches left by reflections).
function convexHullMask(m, w, h) {
  const pts = [];
  for (let y = 0; y < h; y++) {
    let x0 = -1, x1 = -1;
    for (let x = 0; x < w; x++) if (m[y * w + x]) { if (x0 < 0) x0 = x; x1 = x; }
    if (x0 >= 0) { pts.push([x0, y]); if (x1 !== x0) pts.push([x1, y]); }
  }
  if (pts.length < 3) return m.slice();
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  const hull = lo.slice(0, -1).concat(up.slice(0, -1));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.beginPath();
  hull.forEach((p, i) => (i ? ctx.lineTo(p[0] + 0.5, p[1] + 0.5) : ctx.moveTo(p[0] + 0.5, p[1] + 0.5)));
  ctx.closePath(); ctx.fill();
  const a = ctx.getImageData(0, 0, w, h).data;
  const o = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) o[i] = a[i * 4 + 3] > 127 || m[i] ? 1 : 0;
  return o;
}

const countMask = m => { let n = 0; for (let i = 0; i < m.length; i++) n += m[i]; return n; };

function bboxOf(m, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// Background model: several colours sampled around the border of the photo (or of the
// user's selection box), so gradients, two-tone surfaces and vignetting are handled.
function backgroundModel(d, w, h, roi) {
  const R = roi || { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
  const pts = [];
  const push = (x, y) => { if (x < 0 || y < 0 || x >= w || y >= h) return; const i = (y * w + x) * 4; pts.push([d[i], d[i + 1], d[i + 2]]); };
  const stepX = Math.max(1, Math.round((R.x1 - R.x0) / 400)), stepY = Math.max(1, Math.round((R.y1 - R.y0) / 400));
  for (let b = 0; b < 4; b++) {
    for (let x = R.x0; x <= R.x1; x += stepX) { push(x, R.y0 + b); push(x, R.y1 - b); }
    for (let y = R.y0; y <= R.y1; y += stepY) { push(R.x0 + b, y); push(R.x1 - b, y); }
  }
  const { centers, counts } = kmeansCounts(pts, 4, 10);
  const total = counts.reduce((a, b) => a + b, 0);
  const maxC = Math.max(...counts);
  // Ignore small clusters: those are usually other objects touching the edge, not the background.
  const bg = centers.filter((c, k) => counts[k] >= total * 0.12 || counts[k] === maxC);
  return bg;
}

function backgroundMask(d, w, h, tol, roi, removeShadows, extraBg = []) {
  const bgs = backgroundModel(d, w, h, roi).concat(extraBg);
  const fg = new Uint8Array(w * h);
  const t2 = tol * tol;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = i * 4;
    if (roi && (x < roi.x0 || x > roi.x1 || y < roi.y0 || y > roi.y1)) continue;
    const r = d[p], g = d[p + 1], b = d[p + 2];
    let best = Infinity, bc = null;
    for (const c of bgs) { const dr = r - c[0], dg = g - c[1], db = b - c[2]; const dd = dr * dr + dg * dg + db * db; if (dd < best) { best = dd; bc = c; } }
    if (best <= t2) continue;
    if (removeShadows) {
      // A cast shadow is a darker version of the background with the same hue.
      const lum = r + g + b + 1, blum = bc[0] + bc[1] + bc[2] + 1, ratio = lum / blum;
      if (ratio > 0.4 && ratio < 0.97) {
        const cd = Math.abs(r / lum - bc[0] / blum) + Math.abs(g / lum - bc[1] / blum) + Math.abs(b / lum - bc[2] / blum);
        if (cd < 0.05) continue;
      }
    }
    fg[i] = 1;
  }
  return { fg, bg: bgs[0] };
}

function cleanForeground(fg, w, h) {
  let m = openM(fg, w, h, 1);
  const minArea = Math.max(40, w * h * 0.0004);
  m = keepComponents(m, w, h, c => c.area >= minArea);
  return closeM(m, w, h, 2);
}

/* ------------------------------------------------------------------ */
/*  Which object in the photo is the pair of sunglasses?               */
/* ------------------------------------------------------------------ */

// Shape score for a candidate object: sunglasses seen from the front are wide (~2-4x),
// mirror-symmetric, have two big lens areas joined by a thinner bridge, and fill a fair
// part of their bounding box.
function glassesShapeScore(inMask, w, h, box) {
  const bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
  if (bw < 20 || bh < 8) return 0;
  const aspect = bw / bh;
  const sAspect = Math.exp(-Math.pow(Math.log(aspect / 2.6), 2) / (2 * 0.5 * 0.5));
  let inter = 0, uni = 0, area = 0;
  const col = new Float32Array(bw);
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
    const a = inMask(y * w + x), b = inMask(y * w + (box.x0 + box.x1 - x));
    if (a && b) inter++; if (a || b) uni++;
    if (a) { area++; col[x - box.x0]++; }
  }
  const sym = uni ? inter / uni : 0;
  const avg = (f0, f1) => { let s = 0, n = 0; for (let k = Math.floor(f0 * bw); k < Math.ceil(f1 * bw); k++) { s += col[k]; n++; } return n ? s / n : 0; };
  const mid = avg(0.46, 0.54), sides = (avg(0.15, 0.35) + avg(0.65, 0.85)) / 2;
  const bridge = sides ? mid / sides : 1;
  const sBridge = Math.min(1, Math.max(0.08, (1.05 - bridge) / 0.55));
  const fill = area / (bw * bh);
  const sFill = Math.exp(-Math.pow((fill - 0.6) / 0.28, 2));
  return sAspect * sym * sym * sBridge * sFill;
}

// Everything in the mask is the sunglasses (user-confirmed selection).
function selectAll(filledAll, w, h) {
  const { lab, comps } = labelComponents(filledAll, w, h);
  if (!comps.length) return null;
  const ids = new Set(comps.map(c => c.id));
  const box = { x0: Math.min(...comps.map(c => c.x0)), y0: Math.min(...comps.map(c => c.y0)), x1: Math.max(...comps.map(c => c.x1)), y1: Math.max(...comps.map(c => c.y1)) };
  return { lab, comps, chosen: { ids, box, score: 1, shape: 1 }, others: [] };
}

function selectGlasses(filledAll, w, h, pick) {
  const { lab, comps } = labelComponents(filledAll, w, h);
  if (!comps.length) return null;
  const minArea = w * h * 0.002;
  const big = comps.filter(c => c.area >= minArea).sort((a, b) => b.area - a.area).slice(0, 10);
  if (!big.length) big.push(comps.reduce((a, b) => (a.area > b.area ? a : b)));
  const cands = [];
  const touches = c => c.x0 <= 1 || c.y0 <= 1 || c.x1 >= w - 2 || c.y1 >= h - 2;
  const evalSet = (set) => {
    const ids = new Set(set.map(c => c.id));
    const box = { x0: Math.min(...set.map(c => c.x0)), y0: Math.min(...set.map(c => c.y0)), x1: Math.max(...set.map(c => c.x1)), y1: Math.max(...set.map(c => c.y1)) };
    const area = set.reduce((a, c) => a + c.area, 0);
    const shape = glassesShapeScore(i => ids.has(lab[i]), w, h, box);
    const cx = (box.x0 + box.x1) / 2 / w - 0.5, cy = (box.y0 + box.y1) / 2 / h - 0.5;
    const centre = 1 - 0.5 * Math.min(1, Math.hypot(cx, cy) * 1.6);
    const border = set.some(touches) ? 0.25 : 1;
    const score = shape * Math.pow(area / (w * h), 0.25) * centre * border;
    cands.push({ ids, box, score, shape });
  };
  big.forEach(c => evalSet([c]));
  // Pairs: a frame whose bridge didn't survive segmentation shows up as two side-by-side halves.
  for (let i = 0; i < big.length; i++) for (let j = i + 1; j < big.length; j++) {
    const a = big[i], b = big[j];
    if (Math.min(a.area, b.area) / Math.max(a.area, b.area) < 0.5) continue;
    const vov = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const gap = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
    if (vov < 0.5 * Math.min(a.y1 - a.y0, b.y1 - b.y0) || gap > 0.6 * Math.max(a.x1 - a.x0, b.x1 - b.x0)) continue;
    evalSet([a, b]);
  }
  cands.sort((a, b) => b.score - a.score);
  let chosen = cands[0];
  if (pick) {
    const id = lab[pick[1] * w + pick[0]];
    if (id) chosen = cands.find(c => c.ids.has(id)) || { ids: new Set([id]), box: comps[id - 1], score: 0 };
  }
  const others = big.filter(c => !chosen.ids.has(c.id)).map(c => ({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, id: c.id }));
  return { lab, comps, chosen, others };
}

/* ------------------------------------------------------------------ */
/*  Front photo segmentation: frame vs lenses                          */
/* ------------------------------------------------------------------ */

export function segmentFront(canvas, opts = {}) {
  const o = Object.assign({ bgTol: 45, lensTol: 70, lensMode: 'auto', rimPct: 4.5, seeds: null, roi: null, pick: null, removeShadows: true, maskOverride: null }, opts);
  const w = canvas.width, h = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;

  let extraBg = [], best = null;
  if (o.maskOverride) {
    // The outline came from the AI cut-out, a transparent PNG and/or the brush: use it as-is.
    const fgA = keepComponents(o.maskOverride, w, h, c => c.area >= Math.max(30, w * h * 0.0005));
    const filledA = fillHoles(closeM(fgA, w, h, 1), w, h);
    const selA = selectAll(filledA, w, h);
    if (!selA) throw new Error('Nothing is selected yet: tap on the sunglasses to select them.');
    best = { sel: selA, fgAll: fgA, bg: [235, 235, 235] };
  }
  // Try a few background hypotheses. If a huge region is found (e.g. a sheet of paper or a
  // placemat the glasses lie on), its colour is added to the background and we look again
  // inside it. The hypothesis whose best object looks most like sunglasses wins.
  for (let round = 0; round < 3 && !o.maskOverride; round++) {
    const { fg: rawFg, bg } = backgroundMask(d, w, h, o.bgTol, o.roi, o.removeShadows, extraBg);
    const fgA = cleanForeground(rawFg, w, h);
    const filledA = fillHoles(fgA, w, h);
    const selA = selectGlasses(filledA, w, h, o.pick);
    if (!selA) break;
    if (!best || selA.chosen.score > best.sel.chosen.score * 1.05) best = { sel: selA, fgAll: fgA, bg };
    const huge = selA.comps.filter(c => c.area > w * h * 0.12);
    if (!huge.length) break;
    const added = [];
    for (const c of huge) {
      const px = [];
      const step = Math.max(1, Math.floor(c.area / 3000));
      let k = 0;
      for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
        const i = y * w + x; if (selA.lab[i] !== c.id || !fgA[i]) continue;
        if (k++ % step === 0) px.push([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
      }
      const { centers, counts } = kmeansCounts(px, 3, 8);
      const tot = counts.reduce((a, b) => a + b, 0);
      centers.forEach((cc, j) => { if (counts[j] > tot * 0.35) added.push(cc); }); // the dominant surface colour(s)
    }
    if (!added.length) break;
    extraBg = extraBg.concat(added);
  }
  const sel = best && best.sel, fgAll = best && best.fgAll, bg = best && best.bg;
  if (!sel) throw new Error('Could not find the sunglasses in the front photo. Use a plain, evenly-lit background, adjust "Background tolerance", or drag a box around the glasses.');
  const filled = new Uint8Array(w * h), fg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (sel.chosen.ids.has(sel.lab[i])) { filled[i] = 1; fg[i] = fgAll[i]; }
  const box = bboxOf(filled, w, h);
  if (!box || box.w < 30 || box.h < 10) throw new Error('Could not find the sunglasses in the front photo. Use a plain, evenly-lit background, adjust "Background tolerance", or drag a box around the glasses.');
  // the lens markers must lie on the selected object
  if (o.seeds) o.seeds = o.seeds.map(sd => (sd && filled[sd[1] * w + sd[0]] ? sd : null));
  const cx = (box.x0 + box.x1) / 2;

  // Seed points (lens centres): the deepest interior point of the silhouette in each half.
  const dtF = distanceTransform(filled, w, h);
  let seeds = o.seeds;
  if (!seeds || !seeds[0] || !seeds[1]) {
    const auto = [null, null]; const best = [-1, -1];
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      const v = dtF[y * w + x]; const s = x < cx ? 0 : 1;
      if (v > best[s]) { best[s] = v; auto[s] = [x, y]; }
    }
    seeds = [o.seeds?.[0] || auto[0], o.seeds?.[1] || auto[1]];
  }
  const rimPx = Math.max(2, box.w * o.rimPct / 100);

  const holes = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) holes[i] = filled[i] && !fg[i] ? 1 : 0;

  const sideArea = [0, 0];
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (filled[y * w + x]) sideArea[x < cx ? 0 : 1]++;

  // Learn the frame's colours from pixels close to the outer silhouette edge. Only the upper part:
  // half-rimless sunglasses have no frame under the lenses, so there the edge is lens.
  const frameSamples = [];
  {
    const lo = 2, hi = Math.max(3, rimPx * 0.5);
    const cand = [];
    const yTop = box.y0 + Math.round(box.h * 0.55);
    for (let y = box.y0; y <= yTop; y++) for (let x = box.x0; x <= box.x1; x++) {
      const i = y * w + x; const v = dtF[i]; if (v >= lo && v <= hi && fg[i]) cand.push(i);
    }
    const step = Math.max(1, Math.floor(cand.length / 4000));
    for (let k = 0; k < cand.length; k += step) { const p = cand[k] * 4; frameSamples.push([d[p], d[p + 1], d[p + 2]]); }
  }
  const frameCenters = kmeans(frameSamples, 5, 10);
  const dist2 = (p, c) => { const a = d[p] - c[0], b = d[p + 1] - c[1], e = d[p + 2] - c[2]; return a * a + b * b + e * e; };
  const cdist2 = (u, v) => (u[0] - v[0]) ** 2 + (u[1] - v[1]) ** 2 + (u[2] - v[2]) ** 2;

  // Colours well inside each half that don't match the frame: most likely the lens (this catches
  // lenses that are darker at the bottom or have reflections, which the seed patch alone misses).
  const interiorLens = [0, 1].map(s => {
    const px = [];
    const step = Math.max(1, Math.floor(sideArea[s] / 6000));
    let k = 0;
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      if ((x < cx ? 0 : 1) !== s) continue;
      const i = y * w + x; if (!fg[i] || dtF[i] < rimPx * 1.2) continue;
      if (k++ % step === 0) px.push([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
    }
    if (px.length < 50) return [];
    const { centers, counts } = kmeansCounts(px, 4, 8);
    const tot = counts.reduce((a, b) => a + b, 0);
    return centers.filter((c, j) => counts[j] > tot * 0.08 && frameCenters.every(f => cdist2(c, f) > 45 * 45));
  });

  const regionGrow = (seed, s) => {
    const [sx, sy] = seed; const lensSamples = [];
    for (let yy = sy - 6; yy <= sy + 6; yy++) for (let xx = sx - 6; xx <= sx + 6; xx++) {
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const p = (yy * w + xx) * 4; lensSamples.push([d[p], d[p + 1], d[p + 2]]);
    }
    const lensCenters = kmeans(lensSamples, 2, 6).concat(interiorLens[s] || []);
    const t2 = o.lensTol * o.lensTol;
    const lensLike = j => {
      if (!filled[j] || dtF[j] < 1.5) return false;
      const p = j * 4;
      let dl = Infinity; for (const c of lensCenters) dl = Math.min(dl, dist2(p, c));
      if (dl > t2) return false;
      let df = Infinity; for (const c of frameCenters) df = Math.min(df, dist2(p, c));
      return dl < df * 0.8;
    };
    const out = new Uint8Array(w * h);
    const s0 = sy * w + sx; const st = [s0]; out[s0] = 1;
    while (st.length) {
      const i = st.pop(), x = i % w, y = (i / w) | 0;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && !out[j] && lensLike(j)) { out[j] = 1; st.push(j); }
    }
    // drop thin leaks into the rim, then smooth and fill reflections/holes
    let m = openM(out, w, h, Math.max(1, rimPx * 0.15));
    m = componentAt(m, w, h, sx, sy);
    if (!countMask(m)) m = out;
    m = fillHoles(closeM(m, w, h, 3), w, h);
    // lenses are (almost always) convex: close notches left by reflections or glare
    const hull = convexHullMask(m, w, h);
    for (let i = 0; i < w * h; i++) hull[i] = hull[i] && filled[i] ? 1 : 0;
    const a0 = countMask(m), a1 = countMask(hull);
    return a1 < a0 * 1.15 ? hull : m;
  };
  const inset = (seed) => {
    const e = erode(filled, w, h, rimPx);
    let [sx, sy] = seed;
    if (!e[sy * w + sx]) { // move the seed to the nearest eroded pixel
      let bd = 1e9;
      for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (e[y * w + x]) {
        const dd = (x - seed[0]) ** 2 + (y - seed[1]) ** 2; if (dd < bd) { bd = dd; sx = x; sy = y; }
      }
    }
    return componentAt(e, w, h, sx, sy);
  };

  const lens = new Uint8Array(w * h);
  const modesUsed = [];
  for (let s = 0; s < 2; s++) {
    const seed = seeds[s]; if (!seed) continue;
    const si = seed[1] * w + seed[0];
    let m = null, mode = o.lensMode;
    const plausible = mm => { const a = countMask(mm); return a > sideArea[s] * 0.15 && a < sideArea[s] * 0.88; };
    if (mode === 'auto') {
      if (holes[si]) { const c = componentAt(holes, w, h, seed[0], seed[1]); if (plausible(c)) { m = c; mode = 'clear'; } }
      if (!m) { const c = regionGrow(seed, s); if (plausible(c)) { m = c; mode = 'color'; } }
      if (!m) { m = inset(seed); mode = 'inset'; }
    } else if (mode === 'clear') {
      m = holes[si] ? componentAt(holes, w, h, seed[0], seed[1]) : inset(seed);
    } else if (mode === 'color') m = regionGrow(seed, s);
    else m = inset(seed);
    modesUsed.push(mode);
    for (let i = 0; i < w * h; i++) if (m[i]) lens[i] = 1;
  }
  const frame = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) frame[i] = filled[i] && !lens[i] ? 1 : 0;

  // Lens tint = average colour inside the lenses (fallback: dark grey for clear lenses).
  let lr = 0, lg = 0, lb = 0, ln = 0;
  for (let i = 0; i < w * h; i++) if (lens[i] && fg[i]) { lr += d[i * 4]; lg += d[i * 4 + 1]; lb += d[i * 4 + 2]; ln++; }
  const lensColor = ln > 50 ? [lr / ln, lg / ln, lb / ln] : [70, 70, 70];
  const clear = modesUsed.length > 0 && modesUsed.every(m => m === 'clear');

  return { w, h, bg, fg, filled, lens, frame, box, seeds, modes: modesUsed, lensColor, clear, canvas, lab: sel.lab, others: sel.others, confidence: sel.chosen.shape ?? 0, roi: o.roi };
}

// Principal axis of a component: orientation and elongation (long axis / short axis).
function componentPCA(lab, id, w, c) {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (lab[y * w + x] === id) {
    n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
  }
  const mx = sx / n, my = sy / n;
  const a = sxx / n - mx * mx, b = sxy / n - mx * my, cc = syy / n - my * my;
  const t = Math.sqrt(((a - cc) / 2) ** 2 + b * b);
  const l1 = (a + cc) / 2 + t, l2 = Math.max(1e-6, (a + cc) / 2 - t);
  return { angle: 0.5 * Math.atan2(2 * b, a - cc), elong: Math.sqrt(l1 / l2) };
}

function pickArm(fgAll, w, h) {
  const filled = fillHoles(fgAll, w, h);
  const { lab, comps } = labelComponents(filled, w, h);
  let best = null;
  for (const c of comps) {
    if (c.area < w * h * 0.001) continue;
    const pca = componentPCA(lab, c.id, w, c);
    const border = (c.x0 <= 1 || c.y0 <= 1 || c.x1 >= w - 2 || c.y1 >= h - 2) ? 0.3 : 1;
    // temple arms are long and thin
    const score = Math.min(pca.elong, 25) * Math.sqrt(c.area) * border;
    if (!best || score > best.score) best = { c, pca, score };
  }
  if (!best) return null;
  const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (lab[i] === best.c.id) m[i] = 1;
  return { mask: m, angle: best.pca.angle, others: comps.filter(c => c !== best.c && c.area >= w * h * 0.001) };
}

function maskToCanvas(m, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) { const v = m[i] ? 255 : 0; img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  ctx.putImageData(img, 0, 0); return c;
}
function canvasToMask(c) {
  const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
  const m = new Uint8Array(c.width * c.height);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4] > 127 ? 1 : 0;
  return m;
}

/**
 * If the selected sunglasses lie at an angle, rotate the photo (and the selection) so they are
 * level, as the 3D builder expects. Returns null when they are already level.
 */
export function straighten(canvas, mask) {
  const w = canvas.width, h = canvas.height;
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
  if (n < 200) return null;
  const mx = sx / n, my = sy / n;
  const a = sxx / n - mx * mx, b = sxy / n - mx * my, c = syy / n - my * my;
  const t = Math.sqrt(((a - c) / 2) ** 2 + b * b);
  const l1 = (a + c) / 2 + t, l2 = Math.max(1e-6, (a + c) / 2 - t);
  const angle = 0.5 * Math.atan2(2 * b, a - c);
  if (Math.abs(angle) < 0.07 || Math.sqrt(l1 / l2) < 1.5) return null;
  // fill the new corners with the photo's border colour
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const fill = [0, 0, 0]; let k = 0;
  const add = i => { fill[0] += d[i * 4]; fill[1] += d[i * 4 + 1]; fill[2] += d[i * 4 + 2]; k++; };
  for (let x = 0; x < w; x += 4) { add(x); add((h - 1) * w + x); }
  for (let y = 0; y < h; y += 4) { add(y * w); add(y * w + w - 1); }
  const c2 = rotateCanvas(canvas, -angle, fill.map(v => v / k));
  const m2 = canvasToMask(rotateCanvas(maskToCanvas(mask, w, h), -angle, [0, 0, 0]));
  return { canvas: c2, mask: m2, angle };
}

function rotateCanvas(src, angle, fill) {
  const cs = Math.abs(Math.cos(angle)), sn = Math.abs(Math.sin(angle));
  const c = document.createElement('canvas');
  c.width = Math.ceil(src.width * cs + src.height * sn); c.height = Math.ceil(src.width * sn + src.height * cs);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = `rgb(${fill.map(Math.round).join(',')})`; ctx.fillRect(0, 0, c.width, c.height);
  ctx.translate(c.width / 2, c.height / 2); ctx.rotate(angle); ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

export function segmentSide(canvas, opts = {}) {
  const o = Object.assign({ bgTol: 45, hinge: 'auto', removeShadows: true, maskOverride: null }, opts);
  let c = canvas, w = c.width, h = c.height;
  let d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  let bgm = o.maskOverride ? { fg: o.maskOverride, bg: [235, 235, 235] } : backgroundMask(d, w, h, o.bgTol, null, o.removeShadows);
  let arm = pickArm(o.maskOverride ? keepComponents(bgm.fg, w, h, cc => cc.area >= 30) : cleanForeground(bgm.fg, w, h), w, h);
  if (!arm) throw new Error(o.maskOverride ? 'Nothing selected in the side photo: tap on the arm.' : 'Could not find the temple arm in the side photo.');
  if (Math.abs(arm.angle) > 0.05) { // photographed at an angle: straighten so the arm runs left-right
    const mc = maskToCanvas(arm.mask, w, h);
    c = rotateCanvas(c, -arm.angle, bgm.bg);
    const rm = rotateCanvas(mc, -arm.angle, [0, 0, 0]);
    w = c.width; h = c.height;
    d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const rotated = canvasToMask(rm);
    bgm = o.maskOverride ? { fg: rotated, bg: bgm.bg } : backgroundMask(d, w, h, o.bgTol, null, o.removeShadows);
    const again = pickArm(o.maskOverride ? keepComponents(bgm.fg, w, h, cc => cc.area >= 30) : cleanForeground(bgm.fg, w, h), w, h);
    arm = again || { mask: rotated, angle: 0, others: [] };
  }
  const fg = arm.mask;
  const box = bboxOf(fg, w, h);
  if (!box || box.w < 30) throw new Error('Could not find the temple arm in the side photo.');

  const endStats = (fromLeft) => {
    const span = Math.max(2, Math.round(box.w * 0.1));
    let sy = 0, n = 0;
    for (let k = 0; k < span; k++) {
      const x = fromLeft ? box.x0 + k : box.x1 - k;
      for (let y = box.y0; y <= box.y1; y++) if (fg[y * w + x]) { sy += y; n++; }
    }
    return n ? sy / n : (box.y0 + box.y1) / 2;
  };
  const yl = endStats(true), yr = endStats(false);
  const hingeLeft = o.hinge === 'left' ? true : o.hinge === 'right' ? false : yl <= yr; // the ear end droops down
  const hingeY = hingeLeft ? yl : yr;
  return { w, h, fg, box, hingeLeft, hingeY, canvas: c, others: arm.others };
}

export function drawOverlay(ctx, seg, isSide = false, dragBox = null) {
  const { w, h } = seg;
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) { ctx.canvas.width = w; ctx.canvas.height = h; }
  if (!seg._overlay) {
    ctx.drawImage(seg.canvas, 0, 0);
    const img = ctx.getImageData(0, 0, w, h); const p = img.data;
    for (let i = 0; i < w * h; i++) {
      let col = null;
      if (isSide) { if (seg.fg[i]) col = [255, 140, 0]; }
      else if (seg.lens[i]) col = [40, 150, 255];
      else if (seg.frame[i]) col = [255, 120, 0];
      const k = i * 4;
      if (col) { p[k] = p[k] * 0.45 + col[0] * 0.55; p[k + 1] = p[k + 1] * 0.45 + col[1] * 0.55; p[k + 2] = p[k + 2] * 0.45 + col[2] * 0.55; }
      else { p[k] = p[k] * 0.45 + 120; p[k + 1] = p[k + 1] * 0.45 + 120; p[k + 2] = p[k + 2] * 0.45 + 120; }
    }
    seg._overlay = img;
  }
  ctx.putImageData(seg._overlay, 0, 0);
  const lw = Math.max(1, w / 400);
  ctx.lineWidth = lw;
  ctx.strokeStyle = '#fff';
  const fs = Math.max(11, w / 60);
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  // other objects that were recognised as "not the sunglasses"
  (seg.others || []).forEach(b => {
    ctx.setLineDash([3 * lw, 3 * lw]); ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); ctx.setLineDash([]);
    const label = isSide ? 'ignored' : 'ignored · tap to use';
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; const tw = ctx.measureText(label).width;
    ctx.fillRect(b.x0, Math.max(0, b.y0 - fs * 1.4), tw + 10, fs * 1.4);
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(label, b.x0 + 5, Math.max(fs * 0.7, b.y0 - fs * 0.7));
  });
  ctx.strokeStyle = '#fff';
  if (!isSide) {
    const b = seg.box; ctx.setLineDash([6, 4]); ctx.strokeRect(b.x0, b.y0, b.w, b.h); ctx.setLineDash([]);
    if (seg.roi) { ctx.strokeStyle = '#3d9bff'; ctx.lineWidth = lw * 2; const r = seg.roi; ctx.strokeRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0); ctx.lineWidth = lw; ctx.strokeStyle = '#fff'; }
    seg.seeds.forEach((s, k) => {
      if (!s) return; const r = Math.max(5, w / 120);
      ctx.fillStyle = '#ffeb3b'; ctx.beginPath(); ctx.arc(s[0], s[1], r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#000'; ctx.font = `bold ${r * 1.4}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(k ? 'R' : 'L', s[0], s[1] + 1);
    });
  } else {
    const b = seg.box; const x = seg.hingeLeft ? b.x0 : b.x1; const r = Math.max(6, w / 100);
    ctx.fillStyle = '#ffeb3b'; ctx.beginPath(); ctx.arc(x, seg.hingeY, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  if (dragBox) {
    ctx.strokeStyle = '#3d9bff'; ctx.lineWidth = lw * 2; ctx.setLineDash([8, 5]);
    ctx.strokeRect(dragBox.x0, dragBox.y0, dragBox.x1 - dragBox.x0, dragBox.y1 - dragBox.y0); ctx.setLineDash([]);
  }
}

/* ------------------------------------------------------------------ */
/*  Listing photos: which view is it? how big is it?                    */
/* ------------------------------------------------------------------ */

/** Left-right mirror symmetry of a mask: best vertical axis near the box centre and its overlap (0..1). */
export function symmetry(mask, w, h, box) {
  const c0 = (box.x0 + box.x1) / 2, range = Math.max(2, Math.round((box.x1 - box.x0) * 0.05));
  const step = Math.max(1, Math.round((box.x1 - box.x0) / 300));
  let best = { axis: c0, iou: 0 };
  for (let k = -range; k <= range; k += Math.max(1, Math.round(range / 12))) {
    const ax2 = Math.round(2 * c0 + k); // x + mirrored x = ax2
    let inter = 0, uni = 0;
    for (let y = box.y0; y <= box.y1; y += step) for (let x = box.x0; x <= box.x1; x += step) {
      const xm = ax2 - x; const a = mask[y * w + x], b = xm >= 0 && xm < w ? mask[y * w + xm] : 0;
      if (a || b) { uni++; if (a && b) inter++; }
    }
    const iou = inter / Math.max(1, uni);
    if (iou > best.iou) best = { axis: ax2 / 2, iou };
  }
  return best;
}

/**
 * How much a product photo looks like a straight front view, and like a side view (0..1 each).
 * Front views of sunglasses are mirror-symmetric and about 2-4x wider than tall; side views are long and thin.
 */
export function viewScores(canvas) {
  const alpha = extractAlpha(canvas);
  let front = 0, side = 0, iou = 0;
  try {
    const seg = segmentFront(canvas, { maskOverride: alpha });
    iou = symmetry(seg.filled, seg.w, seg.h, seg.box).iou;
    const ar = seg.box.w / seg.box.h;
    const arScore = ar < 1.7 ? Math.max(0, (ar - 1.1) / 0.6) : ar > 4.2 ? Math.max(0, 1 - (ar - 4.2) / 1.5) : 1;
    const fill = Math.min(1, seg.box.w / seg.w / 0.35 + 0.25);
    const lensOk = countMask(seg.lens) > seg.box.w * seg.box.h * 0.08 ? 1 : 0.6;
    const sure = alpha ? 1 : 0.55 + 0.45 * Math.min(1, (seg.confidence || 0) / 0.3);
    const clean = 1 / (1 + 0.35 * (seg.others || []).length); // studio shots beat busy "lifestyle" photos
    front = iou * iou * arScore * fill * lensOk * sure * clean;
  } catch { /* nothing glasses-like */ }
  try {
    const sd = segmentSide(canvas, { maskOverride: alpha });
    const ar = sd.box.w / Math.max(1, sd.box.h);
    if (ar > 3.2) side = Math.min(1, 0.4 + (ar - 3.2) / 4) * Math.min(1, sd.box.w / sd.w / 0.45) * (1 - iou * 0.5)
      / (1 + 0.35 * (sd.others || []).length); // one long object on its own, not a line of text or a busy scene
  } catch { /* no arm */ }
  return { front, side, transparent: !!alpha };
}

/**
 * Real-world frame width from the listing's lens width (A) and bridge (DBL): outer edge of the left
 * lens to outer edge of the right lens is 2A + DBL. Returns null if the lenses in the photo don't
 * match the listed proportions (then the caller falls back to an estimate).
 */
export function frameWidthFromLenses(seg, lensWidthMm, bridgeMm) {
  if (!seg || !lensWidthMm || !bridgeMm) return null;
  const { comps } = labelComponents(seg.lens, seg.w, seg.h);
  const two = comps.sort((a, b) => b.area - a.area).slice(0, 2);
  if (two.length < 2 || two[1].area < two[0].area * 0.5) return null;
  const [l, r] = two.sort((a, b) => a.x0 - b.x0);
  const spanPx = r.x1 - l.x0, lensPx = (l.x1 - l.x0 + r.x1 - r.x0) / 2, gapPx = r.x0 - l.x1;
  if (spanPx <= 0 || gapPx <= 0) return null;
  const listed = 2 * lensWidthMm + bridgeMm;
  const fw = seg.box.w * listed / spanPx;
  const agree = Math.abs(gapPx / lensPx - bridgeMm / lensWidthMm) < 0.25 && fw >= listed * 0.98 && fw <= listed * 1.35;
  return agree ? Math.round(fw) : null;
}

/* ------------------------------------------------------------------ */
/*  Mask -> smooth scalar field -> marching-squares mesh                */
/* ------------------------------------------------------------------ */

function boxBlur(src, w, h, r) {
  if (r < 1) return src;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0; const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / (2 * r + 1);
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// Build a grid-sampled field from a mask region (crop) with grid step f pixels.
function makeField(mask, w, h, crop, f) {
  const src = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) src[i] = mask[i];
  const r = Math.max(1, Math.round(f * 0.7));
  const bl = boxBlur(boxBlur(src, w, h, r), w, h, Math.max(1, r >> 1));
  const gw = Math.floor(crop.w / f) + 1, gh = Math.floor(crop.h / f) + 1;
  const F = new Float32Array(gw * gh);
  const sample = (x, y) => {
    x = Math.min(w - 1.001, Math.max(0, x)); y = Math.min(h - 1.001, Math.max(0, y));
    const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, i = yi * w + xi;
    return bl[i] * (1 - fx) * (1 - fy) + bl[i + 1] * fx * (1 - fy) + bl[i + w] * (1 - fx) * fy + bl[i + w + 1] * fx * fy;
  };
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    F[j * gw + i] = (i === 0 || j === 0 || i === gw - 1 || j === gh - 1) ? 0 : sample(crop.x + i * f, crop.y + j * f);
  }
  return { F, gw, gh };
}

function sampleGrid(F, gw, gh, gx, gy) {
  gx = Math.min(gw - 1.001, Math.max(0, gx)); gy = Math.min(gh - 1.001, Math.max(0, gy));
  const xi = gx | 0, yi = gy | 0, fx = gx - xi, fy = gy - yi, i = yi * gw + xi;
  return F[i] * (1 - fx) * (1 - fy) + F[i + 1] * fx * (1 - fy) + F[i + gw] * (1 - fx) * fy + F[i + gw + 1] * fx * fy;
}

/**
 * Marching squares "solid sheet" builder.
 *  map(gx, gy) -> {x, y, u, v}
 *  zFront(gx, gy, x) -> z of the front surface
 *  zBack(gx, gy, x)  -> z of the back surface, or null for a single-sided sheet
 */
function marchSheet(field, iso, map, zFront, zBack) {
  const { F, gw, gh } = field;
  const pos = [], uv = [];
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpN = new THREE.Vector3();
  const pushTri = (a, b, c, nx, ny, nz) => {
    tmpA.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    tmpB.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    tmpN.crossVectors(tmpA, tmpB);
    if (tmpN.x * nx + tmpN.y * ny + tmpN.z * nz < 0) { const t = b; b = c; c = t; }
    for (const p of [a, b, c]) { pos.push(p[0], p[1], p[2]); uv.push(p[3], p[4]); }
  };
  const vtx = (gx, gy, front) => {
    const m = map(gx, gy);
    const z = front ? zFront(gx, gy, m.x) : zBack(gx, gy, m.x);
    return [m.x, m.y, z, m.u, m.v];
  };
  for (let j = 0; j < gh - 1; j++) for (let i = 0; i < gw - 1; i++) {
    const c = [[i, j, F[j * gw + i]], [i + 1, j, F[j * gw + i + 1]], [i + 1, j + 1, F[(j + 1) * gw + i + 1]], [i, j + 1, F[(j + 1) * gw + i]]];
    if (c[0][2] < iso && c[1][2] < iso && c[2][2] < iso && c[3][2] < iso) continue;
    const poly = [], onEdge = [];
    for (let k = 0; k < 4; k++) {
      const a = c[k], b = c[(k + 1) % 4];
      if (a[2] >= iso) { poly.push([a[0], a[1]]); onEdge.push(false); }
      if ((a[2] >= iso) !== (b[2] >= iso)) {
        const t = (iso - a[2]) / (b[2] - a[2]);
        poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); onEdge.push(true);
      }
    }
    const fr = poly.map(p => vtx(p[0], p[1], true));
    const bk = zBack ? poly.map(p => vtx(p[0], p[1], false)) : null;
    for (let k = 1; k < poly.length - 1; k++) {
      pushTri(fr[0], fr[k], fr[k + 1], 0, 0, 1);
      if (bk) pushTri(bk[0], bk[k], bk[k + 1], 0, 0, -1);
    }
    if (bk) {
      const n = poly.length;
      for (let k = 0; k < n; k++) {
        const k2 = (k + 1) % n;
        if (!(onEdge[k] && onEdge[k2])) continue;
        // outward direction = towards decreasing field value
        const mx = (poly[k][0] + poly[k2][0]) / 2, my = (poly[k][1] + poly[k2][1]) / 2;
        const gx = sampleGrid(F, gw, gh, mx + 0.25, my) - sampleGrid(F, gw, gh, mx - 0.25, my);
        const gy = sampleGrid(F, gw, gh, mx, my + 0.25) - sampleGrid(F, gw, gh, mx, my - 0.25);
        const ma = map(mx, my), mb = map(mx - gx, my - gy); // world-space outward direction
        const ox = mb.x - ma.x, oy = mb.y - ma.y;
        pushTri(fr[k], fr[k2], bk[k2], ox, oy, 0);
        pushTri(fr[k], bk[k2], bk[k], ox, oy, 0);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

// Copy the photo crop into a texture and "bleed" the masked colours outward so that
// background colour never leaks into the model's edges.
function paddedTexture(srcCanvas, mask, w, crop, passes = 14) {
  const c = document.createElement('canvas');
  c.width = crop.w; c.height = crop.h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
  const img = ctx.getImageData(0, 0, crop.w, crop.h); const p = img.data;
  const cw = crop.w, ch = crop.h;
  let known = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) known[y * cw + x] = mask[(y + crop.y) * w + x + crop.x];
  known = erode(known, cw, ch, 1.2);
  if (countMask(known) < 10) return { canvas: c, avg: [128, 128, 128] };
  let ar = 0, ag = 0, ab = 0, an = 0;
  for (let i = 0; i < cw * ch; i++) if (known[i]) { ar += p[i * 4]; ag += p[i * 4 + 1]; ab += p[i * 4 + 2]; an++; }
  const avg = [ar / an, ag / an, ab / an];
  for (let pass = 0; pass < passes; pass++) {
    const nk = known.slice();
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const i = y * cw + x; if (known[i]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= cw || yy >= ch) continue;
        const j = yy * cw + xx; if (known[j]) { r += p[j * 4]; g += p[j * 4 + 1]; b += p[j * 4 + 2]; n++; }
      }
      if (n) { p[i * 4] = r / n; p[i * 4 + 1] = g / n; p[i * 4 + 2] = b / n; nk[i] = 1; }
    }
    known = nk;
  }
  for (let i = 0; i < cw * ch; i++) if (!known[i]) { p[i * 4] = avg[0]; p[i * 4 + 1] = avg[1]; p[i * 4 + 2] = avg[2]; }
  ctx.putImageData(img, 0, 0);
  return { canvas: c, avg };
}

function canvasTexture(c) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/* ------------------------------------------------------------------ */
/*  Temple arms                                                         */
/* ------------------------------------------------------------------ */

// Draw a generic temple silhouette when no side photo is provided.
function proceduralTempleCanvas(lengthMm, heightMm, colorRGB) {
  const s = 4; // px per mm
  const c = document.createElement('canvas');
  c.width = Math.round((lengthMm + 10) * s); c.height = Math.round(Math.max(60, lengthMm * 0.32) * s);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const lum = 0.3 * colorRGB[0] + 0.59 * colorRGB[1] + 0.11 * colorRGB[2];
  ctx.fillStyle = lum > 128 ? '#000000' : '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
  const x0 = 5 * s, y0 = 10 * s, L = lengthMm * s, bendAt = 0.72 * L;
  ctx.strokeStyle = `rgb(${colorRGB.map(v => Math.round(v)).join(',')})`;
  ctx.lineCap = 'round';
  // tapered stroke drawn as many short segments
  const pts = [];
  for (let t = 0; t <= 1.0001; t += 0.01) {
    const dist = t * L;
    let x, y;
    if (dist <= bendAt) { x = x0 + dist; y = y0 + dist * 0.02; }
    else { const k = dist - bendAt; const ang = Math.min(0.9, k / (L - bendAt) * 0.9); x = x0 + bendAt + Math.sin(ang) / 0.9 * k * 0.92; y = y0 + bendAt * 0.02 + (1 - Math.cos(ang)) / 0.9 * k * 1.6; }
    pts.push([x, y, heightMm * s * (1 - 0.35 * t)]);
  }
  for (let k = 1; k < pts.length; k++) {
    ctx.lineWidth = pts[k][2]; ctx.beginPath(); ctx.moveTo(pts[k - 1][0], pts[k - 1][1]); ctx.lineTo(pts[k][0], pts[k][1]); ctx.stroke();
  }
  return c;
}

function buildTempleMesh(sideSeg, lengthMm, thicknessMm, material) {
  const { w, h, fg, box, hingeLeft, hingeY, canvas } = sideSeg;
  const G = 360;
  const f = Math.max(1, box.w / G);
  const pad = Math.ceil(3 * f) + 2;
  const crop = { x: Math.max(0, box.x0 - pad), y: Math.max(0, box.y0 - pad) };
  crop.w = Math.min(w, box.x1 + pad + 1) - crop.x; crop.h = Math.min(h, box.y1 + pad + 1) - crop.y;
  const field = makeField(fg, w, h, crop, f);
  const mmPerPx = lengthMm / box.w;
  const hingeX = hingeLeft ? box.x0 : box.x1;
  const map = (gx, gy) => {
    const px = crop.x + gx * f, py = crop.y + gy * f;
    return { x: (hingeLeft ? px - hingeX : hingeX - px) * mmPerPx, y: -(py - hingeY) * mmPerPx, u: (gx * f) / crop.w, v: 1 - (gy * f) / crop.h };
  };
  const tex = paddedTexture(canvas, fg, w, crop);
  const geo = marchSheet(field, 0.5, map, () => thicknessMm / 2, () => -thicknessMm / 2);
  const g2 = toCreasedNormals(geo, Math.PI / 4);
  const mat = material.clone(); mat.map = canvasTexture(tex.canvas);
  return new THREE.Mesh(g2, mat);
}

/* ------------------------------------------------------------------ */
/*  Full model                                                          */
/* ------------------------------------------------------------------ */

export const DEFAULT_PARAMS = {
  frameWidthMm: 140, thicknessMm: 4.5, wrapMm: 9, lensBulgeMm: 3,
  templeLengthMm: 145, templeThicknessMm: 3, lensOpacity: 0.85, lensTint: null,
  lensUsePhoto: true, lensMirror: 0.0, frameGloss: 0.6, gridRes: 320, symmetric: true,
};

export function buildModel(front, side, params) {
  const P = Object.assign({}, DEFAULT_PARAMS, params);
  const { w, h, box, frame, lens, canvas } = front;
  const G = P.gridRes;
  const f = Math.max(1, box.w / G);
  const pad = Math.ceil(3 * f) + 2;
  // Make both sides match: mirror around the frame's own axis of symmetry and average,
  // which evens out reflections, shadows and a slightly off-straight photo.
  const axis = P.symmetric ? symmetry(front.filled, w, h, box).axis : (box.x0 + box.x1) / 2;
  const sx0 = P.symmetric ? Math.min(box.x0, 2 * axis - box.x1) : box.x0, sx1 = P.symmetric ? Math.max(box.x1, 2 * axis - box.x0) : box.x1;
  const crop = { x: Math.max(0, Math.floor(sx0) - pad), y: Math.max(0, box.y0 - pad) };
  crop.w = Math.min(w, Math.ceil(sx1) + pad + 1) - crop.x; crop.h = Math.min(h, box.y1 + pad + 1) - crop.y;
  const mirrored = fld => {
    if (!P.symmetric) return fld;
    const { F, gw, gh } = fld, out = new Float32Array(F.length), ga = (axis - crop.x) / f;
    for (let j = 1; j < gh - 1; j++) for (let i = 1; i < gw - 1; i++) {
      const gm = 2 * ga - i;
      out[j * gw + i] = (F[j * gw + i] + (gm < 0 || gm > gw - 1 ? 0 : sampleGrid(F, gw, gh, gm, j))) / 2;
    }
    return { F: out, gw, gh };
  };

  const mmPerPx = P.frameWidthMm / box.w;
  const cxPx = axis;
  // vertical origin = lens centre height (falls back to the box centre)
  let ly = 0, ln = 0;
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (lens[y * w + x]) { ly += y; ln++; }
  const cyPx = ln > 20 ? ly / ln : (box.y0 + box.y1) / 2;
  const halfW = P.frameWidthMm / 2;
  const bend = x => -P.wrapMm * Math.pow(Math.min(1.2, Math.abs(x) / halfW), 2);

  const map = (gx, gy) => {
    const px = crop.x + gx * f, py = crop.y + gy * f;
    return { x: (px - cxPx) * mmPerPx, y: -(py - cyPx) * mmPerPx, u: (px - crop.x) / crop.w, v: 1 - (py - crop.y) / crop.h };
  };

  const group = new THREE.Group();
  group.name = 'Sunglasses';

  // --- frame front ---
  const frameField = mirrored(makeField(frame, w, h, crop, f));
  const frameTex = paddedTexture(canvas, frame, w, crop);
  const frameGeo = toCreasedNormals(marchSheet(frameField, 0.5, map, (gx, gy, x) => bend(x) + P.thicknessMm, (gx, gy, x) => bend(x)), Math.PI / 5);
  const frameMat = new THREE.MeshPhysicalMaterial({
    map: canvasTexture(frameTex.canvas), roughness: 1 - P.frameGloss * 0.85, metalness: 0.05,
    clearcoat: P.frameGloss, clearcoatRoughness: 0.15, side: THREE.DoubleSide,
  });
  const frameMesh = new THREE.Mesh(frameGeo, frameMat);
  frameMesh.name = 'Frame';
  group.add(frameMesh);

  // --- lenses (domed sheet tucked inside the frame) ---
  const lensBig = dilate(lens, w, h, Math.max(1.5, f * 1.2));
  const lensField = mirrored(makeField(lensBig, w, h, crop, f));
  let lensForDome = lens;
  if (P.symmetric) {
    lensForDome = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      if (!lens[i]) continue; lensForDome[i] = 1;
      const x = i % w, xm = Math.round(2 * axis - x); if (xm >= 0 && xm < w) lensForDome[i - x + xm] = 1;
    }
  }
  const lensDT = distanceTransform(lensForDome, w, h);
  let dtMax = 1; for (let i = 0; i < w * h; i++) if (lensDT[i] > dtMax) dtMax = lensDT[i];
  const dome = (gx, gy) => {
    const px = Math.min(w - 1, Math.max(0, Math.round(crop.x + gx * f))), py = Math.min(h - 1, Math.max(0, Math.round(crop.y + gy * f)));
    const t = Math.min(1, lensDT[py * w + px] / dtMax);
    return Math.sqrt(t) * P.lensBulgeMm;
  };
  let lensMesh = null;
  if (countMask(lens) > 50) {
    const lensGeo = marchSheet(lensField, 0.5, map, (gx, gy, x) => bend(x) + P.thicknessMm * 0.55 + dome(gx, gy), null);
    lensGeo.computeVertexNormals();
    const lensTex = paddedTexture(canvas, lens, w, crop);
    const tintRGB = P.lensTint || front.lensColor;
    const lensMat = new THREE.MeshPhysicalMaterial({
      color: P.lensUsePhoto && !front.clear ? 0xffffff : new THREE.Color(`rgb(${tintRGB.map(v => Math.round(v)).join(',')})`),
      map: P.lensUsePhoto && !front.clear ? canvasTexture(lensTex.canvas) : null,
      transparent: true, opacity: P.lensOpacity, roughness: 0.04, metalness: P.lensMirror,
      clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.4, side: THREE.DoubleSide, depthWrite: false,
    });
    lensMesh = new THREE.Mesh(toCreasedNormals(lensGeo, Math.PI / 3), lensMat);
    lensMesh.name = 'Lenses';
    lensMesh.renderOrder = 2;
    group.add(lensMesh);
  }

  // --- hinge positions: outermost frame columns ---
  let xmin = w, xmax = -1;
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (frame[y * w + x]) { if (x < xmin) xmin = x; if (x > xmax) xmax = x; }
  const band = Math.max(2, box.w * 0.03);
  let yl = 0, nl = 0, yr = 0, nr = 0;
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (frame[y * w + x]) {
    if (x <= xmin + band) { yl += y; nl++; } if (x >= xmax - band) { yr += y; nr++; }
  }
  const hingeYpx = ((nl ? yl / nl : cyPx) + (nr ? yr / nr : cyPx)) / 2;
  const hingeXmm = ((xmax - xmin) / 2) * mmPerPx - P.templeThicknessMm * 0.5;
  const hingeYmm = -(hingeYpx - cyPx) * mmPerPx;
  const hingeZ = bend(hingeXmm) + P.thicknessMm * 0.5;

  // Average frame colour near the hinge end-pieces (for procedural temples)
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  let er = 0, eg = 0, eb = 0, en = 0;
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
    const i = y * w + x; if (!frame[i] || (x > xmin + band * 2 && x < xmax - band * 2)) continue;
    er += d[i * 4]; eg += d[i * 4 + 1]; eb += d[i * 4 + 2]; en++;
  }
  const endColor = en ? [er / en, eg / en, eb / en] : frameTex.avg;

  // --- temples ---
  let sideSeg = side;
  if (!sideSeg) {
    const endH = Math.min(7, Math.max(3.5, (nl / Math.max(1, band)) * mmPerPx * 0.6));
    const pc = proceduralTempleCanvas(P.templeLengthMm, endH, endColor);
    sideSeg = segmentSide(pc, { bgTol: 30, hinge: 'left', removeShadows: false });
  }
  const templeMatBase = new THREE.MeshPhysicalMaterial({ roughness: 1 - P.frameGloss * 0.85, metalness: 0.05, clearcoat: P.frameGloss, clearcoatRoughness: 0.15, side: THREE.DoubleSide });
  const templeMesh = buildTempleMesh(sideSeg, P.templeLengthMm, P.templeThicknessMm, templeMatBase);
  const right = new THREE.Group(); right.name = 'TempleRight';
  templeMesh.name = 'TempleRightMesh';
  templeMesh.rotation.y = Math.PI / 2 - 0.035; // runs backwards along -Z, splayed slightly outwards
  templeMesh.position.set(hingeXmm, hingeYmm, hingeZ);
  right.add(templeMesh);
  const left = new THREE.Group(); left.name = 'TempleLeft';
  const lm = templeMesh.clone(); lm.name = 'TempleLeftMesh'; lm.material = templeMesh.material.clone(); lm.material.side = THREE.DoubleSide;
  left.add(lm); left.scale.x = -1;
  group.add(right, left);

  // Measurements used by the fit check: lens centre distance, lens shape, frame height.
  const { comps: lensComps } = labelComponents(lens, w, h);
  const twoLenses = lensComps.sort((a, b) => b.area - a.area).slice(0, 2);
  let lensCentersMm = P.frameWidthMm * 0.5, lensSquareness = 0.82, lensHeightMm = 45;
  if (twoLenses.length === 2) {
    lensCentersMm = Math.abs(twoLenses[0].sx / twoLenses[0].area - twoLenses[1].sx / twoLenses[1].area) * mmPerPx;
    lensSquareness = twoLenses.reduce((a, c) => a + c.area / ((c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1)), 0) / 2;
    lensHeightMm = twoLenses.reduce((a, c) => a + (c.y1 - c.y0 + 1), 0) / 2 * mmPerPx;
  }
  group.userData = {
    kind: 'sunglasses-scan', frameWidthMm: P.frameWidthMm, frameHeightMm: box.h * mmPerPx,
    lensCentersMm, lensSquareness, lensHeightMm,
    hinge: [hingeXmm, hingeYmm, hingeZ], params: P,
  };
  let tris = 0; group.traverse(o => { if (o.isMesh) tris += o.geometry.attributes.position.count / 3; });
  group.userData.triangles = Math.round(tris);
  return group;
}
