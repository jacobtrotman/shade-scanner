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
  let part = 0, all = 0;
  const av = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    // clear plastic is only partly opaque in a cut-out, so keep faint pixels too
    const a = p[i * 4 + 3] / 255; m[i] = a >= 0.2 ? 1 : 0;
    if (a >= 0.2) { all++; if (a < 0.85) part++; }
    av[i] = p[i * 4 + 3];
    for (let k = 0; k < 3; k++) p[i * 4 + k] = p[i * 4 + k] * a + 236 * (1 - a);
    p[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  m.alpha = av; m.translucent = all ? part / all : 0; // how see-through it is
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

/** Part of an image (r in the image's own pixels), at most maxDim pixels on its longer side. */
export function imageRegionToCanvas(img, r, maxDim = 1000) {
  const s = Math.min(1, maxDim / Math.max(r.w, r.h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(r.w * s)); c.height = Math.max(1, Math.round(r.h * s));
  c.getContext('2d', { willReadFrequently: true }).drawImage(img, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  return c;
}

/**
 * When the pair is small in the picture (a screenshot of a shop page, a wide shot), where to look
 * again more closely: the pair plus a margin of plain background, in the image's own pixels.
 */
export function zoomRegion(seg, img) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, k = iw / seg.w, b = seg.box;
  if (b.w > seg.w * 0.55 && b.h > seg.h * 0.3) return null;
  const mx = b.w * 0.3, my = Math.max(b.h * 0.9, b.w * 0.2);
  const x0 = Math.max(0, Math.floor((b.x0 - mx) * k)), y0 = Math.max(0, Math.floor((b.y0 - my) * k));
  const x1 = Math.min(iw, Math.ceil((b.x1 + mx) * k)), y1 = Math.min(ih, Math.ceil((b.y1 + my) * k));
  if ((x1 - x0) * (y1 - y0) > iw * ih * 0.7) return null; // hardly any closer
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/* ------------------------------------------------------------------ */
/*  Binary mask morphology                                             */
/* ------------------------------------------------------------------ */

// Chamfer distance transform: distance (px) from each "on" pixel to the nearest "off" pixel.
export function distanceTransform(m, w, h, edgeOff = true) {
  // edgeOff: whether the area outside the image counts as "off" (true for erosion, false for dilation)
  const INF = 1e9, D1 = 1, D2 = Math.SQRT2, E1 = edgeOff ? D1 : INF, E2 = edgeOff ? D2 : INF;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = m[i] ? INF : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!d[i]) continue;
    let v = d[i];
    v = Math.min(v, x > 0 ? d[i - 1] + D1 : E1);
    v = Math.min(v, y > 0 ? d[i - w] + D1 : E1);
    v = Math.min(v, x > 0 && y > 0 ? d[i - w - 1] + D2 : E2);
    v = Math.min(v, x < w - 1 && y > 0 ? d[i - w + 1] + D2 : E2);
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; if (!d[i]) continue;
    let v = d[i];
    v = Math.min(v, x < w - 1 ? d[i + 1] + D1 : E1);
    v = Math.min(v, y < h - 1 ? d[i + w] + D1 : E1);
    v = Math.min(v, x < w - 1 && y < h - 1 ? d[i + w + 1] + D2 : E2);
    v = Math.min(v, x > 0 && y < h - 1 ? d[i + w - 1] + D2 : E2);
    d[i] = v;
  }
  return d;
}
const notMask = m => { const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = m[i] ? 0 : 1; return o; };
function erode(m, w, h, r) { if (r <= 0) return m.slice(); const d = distanceTransform(m, w, h); const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = d[i] > r ? 1 : 0; return o; }
function dilate(m, w, h, r) { if (r <= 0) return m.slice(); const d = distanceTransform(notMask(m), w, h, false); const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = (m[i] || d[i] <= r) ? 1 : 0; return o; }
const openM = (m, w, h, r) => { const o = dilate(erode(m, w, h, r), w, h, r); for (let i = 0; i < o.length; i++) o[i] &= m[i]; return o; };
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
  const fg = new Uint8Array(w * h), shadow = new Uint8Array(w * h);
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
      if (ratio > 0.62 && ratio < 0.97) {
        const cd = Math.abs(r / lum - bc[0] / blum) + Math.abs(g / lum - bc[1] / blum) + Math.abs(b / lum - bc[2] / blum);
        if (cd < 0.05) { shadow[i] = 1; continue; }
      }
    }
    fg[i] = 1;
  }
  return { fg, bg: bgs[0], bgs, shadow };
}

// Grey lenses and grey metal look like shadow by colour alone. A shadow fades out softly, though,
// while a lens or a frame has a crisp outline. Split the shadow-coloured areas along crisp
// outlines, then put back the pieces that are closed in by the object or by crisp outlines.
// A soft drop shadow (under the bridge, below a lens) stays out.
function restoreSharpShadows(fg, shadow, G, thr, w, h) {
  const soft = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) soft[i] = shadow[i] && G[i] < thr ? 1 : 0;
  const { lab, comps } = labelComponents(soft, w, h);
  if (!comps.length) return;
  const N = comps.length + 1;
  const per = new Uint32Array(N), open = new Uint32Array(N), nf = new Uint32Array(N), gsum = new Float32Array(N);
  // The object's own crisp edge says nothing about a shadow lying against it.
  const near = dilate(fg, w, h, 4);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, id = lab[i]; if (!id) continue;
    let rim = false, plain = false, g = G[i];
    for (const j of [i - 1, i + 1, i - w, i + w]) {
      if (lab[j] !== id) rim = true;
      if (!fg[j] && !shadow[j]) plain = true;
      if (G[j] > g) g = G[j];
    }
    if (rim) per[id]++;
    if (plain) { open[id]++; if (!near[i]) { nf[id]++; gsum[id] += g; } }
  }
  const back = new Uint8Array(N);
  comps.forEach(c => {
    if (c.area < 30) return;
    const closedIn = open[c.id] < per[c.id] * 0.15;
    const crisp = nf[c.id] >= 12 && gsum[c.id] / nf[c.id] > thr;
    if (closedIn || crisp) back[c.id] = 1;
  });
  const kept = new Uint8Array(w * h); let any = false;
  for (let i = 0; i < w * h; i++) if (back[lab[i]]) { kept[i] = 1; any = true; }
  if (!any) return;
  const grown = dilate(kept, w, h, 3);
  for (let i = 0; i < w * h; i++) if (kept[i] || (grown[i] && shadow[i])) fg[i] = 1;
}

function cleanForeground(fg, w, h, openR = 1) {
  let m = openM(fg, w, h, openR);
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
  if (!pick) chosen = withParts(chosen, comps, w, h);
  const others = big.filter(c => !chosen.ids.has(c.id)).map(c => ({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, id: c.id }));
  return { lab, comps, chosen, others };
}

// A pair is one object. Smaller pieces that sit inside its outline (a bridge bar drawn apart
// from the rims, hinges, nose pads) belong to it, not to the background.
function withParts(chosen, comps, w, h) {
  const b = chosen.box, bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
  let area = 0; for (const id of chosen.ids) area += comps[id - 1].area;
  const X0 = b.x0 - bw * 0.03, X1 = b.x1 + bw * 0.03, Y0 = b.y0 - bh * 0.12, Y1 = b.y1 + bh * 0.05;
  const add = comps.filter(c => !chosen.ids.has(c.id) && c.area >= Math.max(40, w * h * 0.0004) && c.area < area * 0.2 &&
    c.x0 >= X0 && c.x1 <= X1 && c.y0 >= Y0 && c.y1 <= Y1);
  if (!add.length) return chosen;
  const ids = new Set([...chosen.ids, ...add.map(c => c.id)]);
  const box = { x0: Math.min(b.x0, ...add.map(c => c.x0)), y0: Math.min(b.y0, ...add.map(c => c.y0)), x1: Math.max(b.x1, ...add.map(c => c.x1)), y1: Math.max(b.y1, ...add.map(c => c.y1)) };
  return { ...chosen, ids, box };
}

/* ------------------------------------------------------------------ */
/*  Front photo segmentation: frame vs lenses                          */
/* ------------------------------------------------------------------ */

export function segmentFront(canvas, opts = {}) {
  const o = Object.assign({ bgTol: 45, rimPct: 4.5, seeds: null, roi: null, pick: null, removeShadows: true, maskOverride: null, edges: true, rim: null, tight: false }, opts);
  const w = canvas.width, h = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;

  let extraBg = [], best = null;
  let G = null, edgeThr = 0;
  const edges = () => { if (!G) { G = edgeStrength(d, w, h); edgeThr = Math.max(o.edgeMin ?? 6, borderLevel(G, w, h) * 4); } return G; };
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
    const { fg: rawFg, bg, bgs: bgList, shadow } = backgroundMask(d, w, h, o.bgTol, o.roi, o.removeShadows, extraBg);
    if (o.removeShadows && o.restoreShadows !== false) restoreSharpShadows(rawFg, shadow, edges(), edgeThr * 1.5, w, h);
    const fgA = cleanForeground(rawFg, w, h, o.tight ? 2.5 : 1);
    const filledA = fillHoles(fgA, w, h);
    const selA = selectGlasses(filledA, w, h, o.pick);
    if (!selA) break;
    if (!best || selA.chosen.score > best.sel.chosen.score * 1.05) best = { sel: selA, fgAll: fgA, bg, bgs: bgList };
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
  let filled = new Uint8Array(w * h), fg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (sel.chosen.ids.has(sel.lab[i])) { filled[i] = 1; fg[i] = fgAll[i]; }
  let box = bboxOf(filled, w, h);
  if (!box || box.w < 30 || box.h < 10) throw new Error('Could not find the sunglasses in the front photo. Use a plain, evenly-lit background, adjust "Background tolerance", or drag a box around the glasses.');
  const bgs = best.bgs || [bg];
  const bgDist = i => { let b = Infinity; const p = i * 4; for (const c of bgs) { const e = (d[p] - c[0]) ** 2 + (d[p + 1] - c[1]) ** 2 + (d[p + 2] - c[2]) ** 2; if (e < b) b = e; } return Math.sqrt(b); };

  // Faint parts (clear plastic, thin wire, white-on-white): their outline shows up as edges even
  // when their colour matches the background. Close the outline and fill it in.
  let added = 0;
  if (o.edges && !o.maskOverride) {
    edges();
    const mx = Math.round(box.w * 0.22), my = Math.round(box.h * 0.45);
    const R = { x0: Math.max(0, box.x0 - mx), y0: Math.max(0, box.y0 - my), x1: Math.min(w - 1, box.x1 + mx), y1: Math.min(h - 1, box.y1 + my) };
    const E = new Uint8Array(w * h);
    for (let y = R.y0; y <= R.y1; y++) for (let x = R.x0; x <= R.x1; x++) { const i = y * w + x; E[i] = filled[i] || G[i] > edgeThr ? 1 : 0; }
    // sunglasses are symmetric: a stretch of outline lost on one side is usually visible on the other
    const ax2 = Math.round(2 * symmetry(filled, w, h, box).axis);
    for (let y = R.y0; y <= R.y1; y++) for (let x = R.x0; x <= R.x1; x++) { const xm = ax2 - x; if (xm >= R.x0 && xm <= R.x1 && G[y * w + xm] > edgeThr) E[y * w + x] = 1; }
    const rc = Math.max(2, Math.round(box.w * (o.edgeClose ?? 0.016)));
    const Ec = closeM(E, w, h, rc);
    let F = fillHoles(Ec, w, h);
    if (o.debug) { o.debug.fill = { E: countMask(E), Ec: countMask(Ec), F: countMask(F) }; o.debug.E = E; o.debug.R = R; }
    F = openM(F, w, h, Math.max(1.5, rc * 0.6));
    if (o.debug) o.debug.fill.Fo = countMask(F);
    // keep only what touches the sunglasses already found
    const { lab: fl, comps: fc } = labelComponents(F, w, h);
    const keep = new Set(); for (let i = 0; i < w * h; i++) if (filled[i] && fl[i]) keep.add(fl[i]);
    let grown = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) grown[i] = keep.has(fl[i]) ? 1 : 0;
    // the outline sits half outside the object: trim that halo
    grown = erode(grown, w, h, 2);
    // A reflection or shadow on the table shows up as a faint outline under the pair. Frame parts
    // that were missed sit around the lenses, not hanging below the object: drop added pieces that
    // lie mostly below it.
    {
      const bottom = new Int32Array(w).fill(-1);
      for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (filled[y * w + x]) bottom[x] = y;
      const extra = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) extra[i] = grown[i] && !filled[i] ? 1 : 0;
      const { lab: xl, comps: xc } = labelComponents(extra, w, h);
      const below = new Uint32Array(xc.length + 1), margin = box.h * 0.1;
      for (let i = 0; i < w * h; i++) { const id = xl[i]; if (!id) continue; const x = i % w, y = (i / w) | 0; if (y > (bottom[x] < 0 ? box.y1 : bottom[x]) + margin) below[id]++; }
      const drop = new Uint8Array(xc.length + 1); let dropped = 0;
      xc.forEach(c => { if (below[c.id] > c.area * 0.4) { drop[c.id] = 1; dropped += c.area; } });
      if (dropped) for (let i = 0; i < w * h; i++) if (drop[xl[i]]) grown[i] = 0;
      if (o.debug) o.debug.reflection = dropped;
    }
    let n0 = 0, n1 = 0;
    for (let i = 0; i < w * h; i++) { grown[i] = grown[i] || filled[i] ? 1 : 0; n0 += filled[i]; n1 += grown[i]; }
    const gb = bboxOf(grown, w, h);
    const s0 = glassesShapeScore(i => filled[i], w, h, box), s1 = gb ? glassesShapeScore(i => grown[i], w, h, gb) : 0;
    if (o.debug) o.debug.edges = { n0, n1, s0, s1, gb, thr: edgeThr, rc };
    if (gb && n1 > n0 * 1.04 && n1 < n0 * 3 && s1 >= s0 * 0.62 && !(gb.x0 <= 1 || gb.y0 <= 1 || gb.x1 >= w - 2 || gb.y1 >= h - 2)) {
      for (let i = 0; i < w * h; i++) if (grown[i] && !filled[i]) { filled[i] = 1; fg[i] = 1; added++; }
      box = gb;
    }
  }

  // A pair of sunglasses is one piece: if the two halves came out separate, join them with the
  // bridge seen in the photo, or (if it can't be seen: clear plastic, a thin wire lost in glare)
  // with a bridge drawn where it has to be.
  const synth = new Uint8Array(w * h);
  let bridge = null;
  for (let pass = 0; pass < 3; pass++) {
    const { lab, comps } = labelComponents(filled, w, h);
    const tot = comps.reduce((a, c) => a + c.area, 0);
    const big = comps.filter(c => c.area > tot * 0.04).sort((a, b) => a.x0 - b.x0);
    if (big.length < 2) break;
    // the two pieces with the smallest horizontal gap
    let A = null, B = null, gbest = Infinity;
    for (let i = 0; i < big.length; i++) for (let j = i + 1; j < big.length; j++) {
      const [a, b] = big[i].sx / big[i].area < big[j].sx / big[j].area ? [big[i], big[j]] : [big[j], big[i]];
      const gap = b.x0 - a.x1; if (gap < gbest) { gbest = gap; A = a; B = b; }
    }
    const r = connectParts(A, B, lab);
    if (!r) break;
    bridge = bridge === 'drawn' ? 'drawn' : r;
  }
  function connectParts(A, B, lab) {
    const top = Math.min(A.y0, B.y0), hgt = Math.max(A.y1, B.y1) - top, span = B.x1 - A.x0;
    const yLim = Math.round(top + hgt * 0.6);
    // inner edges (upper part) of each piece
    let xa = -1, xb = w, ia = -1;
    for (let y = top; y <= yLim; y++) for (let x = A.x0; x <= A.x1; x++) { const i = y * w + x; if (lab[i] === A.id && x > xa) { xa = x; ia = i; } }
    for (let y = top; y <= yLim; y++) for (let x = B.x0; x <= B.x1; x++) if (lab[y * w + x] === B.id && x < xb) xb = x;
    if (xa < 0 || xb >= w || xb <= xa) return null;
    if (xb - xa > span * 0.45) return null; // too far apart to be one pair
    const x0 = Math.max(0, xa - 3), x1 = Math.min(w - 1, xb + 3), y0 = Math.max(0, top - Math.round(hgt * 0.15)), y1 = Math.min(h - 1, yLim);
    // evidence: anything a bit different from the background, or a visible edge
    edges();
    const ev = new Uint8Array(w * h);
    const tolEv = (o.bgTol || 45) * 0.45;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * w + x; if (filled[i] || bgDist(i) > tolEv || G[i] > edgeThr * 0.8) ev[i] = 1; }
    const evc = closeM(ev, w, h, 2);
    // is there a path from A to B through the evidence?
    const seen = new Uint8Array(w * h), st = [ia]; seen[ia] = 1; let reached = false;
    while (st.length) {
      const i = st.pop(), x = i % w, y = (i / w) | 0;
      if (lab[i] === B.id) reached = true;
      for (const j of [x > x0 ? i - 1 : -1, x < x1 ? i + 1 : -1, y > y0 ? i - w : -1, y < y1 ? i + w : -1]) if (j >= 0 && evc[j] && !seen[j]) { seen[j] = 1; st.push(j); }
    }
    if (reached) {
      let n = 0; const pts = new Uint8Array(w * h);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * w + x; if (seen[i] && !filled[i]) { pts[i] = 1; n++; } }
      // a bridge is a bar, not a slab (a slab means shadow or background got in)
      if (n <= (x1 - x0 + 1) * Math.max(4, hgt * 0.16)) {
        const thick = dilate(pts, w, h, 1);
        for (let i = 0; i < w * h; i++) if (thick[i] && !filled[i]) { filled[i] = 1; fg[i] = 1; }
        return 'photo';
      }
    }
    // nothing visible: draw a bridge between the upper inner corners, its ends anchored inside each piece
    const t = Math.max(3, span * 0.022);
    const anchor = (col, id) => { for (let y = top; y <= yLim; y++) if (lab[y * w + col] === id) return y; return -1; };
    let cA = xa - Math.round(t), cB = xb + Math.round(t), yA = anchor(cA, A.id), yB = anchor(cB, B.id);
    if (yA < 0) { cA = xa; yA = anchor(xa, A.id); }
    if (yB < 0) { cB = xb; yB = anchor(xb, B.id); }
    if (yA < 0 || yB < 0) return null;
    yA += t * 0.75; yB += t * 0.75;
    // a separate piece in between (a bridge bar seen apart from the rims): go through it
    let mx0 = w, mx1 = -1, my = 0, mn = 0;
    for (let y = y0; y <= y1; y++) for (let x = xa + 1; x < xb; x++) {
      const i = y * w + x; if (filled[i] && lab[i] !== A.id && lab[i] !== B.id) { if (x < mx0) mx0 = x; if (x > mx1) mx1 = x; my += y; mn++; }
    }
    const mid = mn > t * t ? my / mn : null;
    const put = i => { if (!filled[i]) { filled[i] = 1; fg[i] = 1; synth[i] = 1; } };
    if (mid != null) {
      // short struts from the bar's ends to the nearest point of each side
      const nearest = (P, id) => {
        let b = null, bd = Infinity;
        for (let y = y0; y <= y1; y++) for (let x = Math.max(0, P[0] - span); x <= Math.min(w - 1, P[0] + span); x++) {
          if (lab[y * w + x] !== id) continue; const dd = (x - P[0]) ** 2 + (y - P[1]) ** 2; if (dd < bd) { bd = dd; b = [x, y]; }
        }
        return b;
      };
      const strut = (P, Q) => {
        const dx = Q[0] - P[0], dy = Q[1] - P[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
        const S = [P[0] - ux * t * 0.75, P[1] - uy * t * 0.75], E = [Q[0] + ux * t * 0.75, Q[1] + uy * t * 0.75], r = t / 2;
        const bx0 = Math.max(0, Math.floor(Math.min(S[0], E[0]) - r)), bx1 = Math.min(w - 1, Math.ceil(Math.max(S[0], E[0]) + r));
        const by0 = Math.max(0, Math.floor(Math.min(S[1], E[1]) - r)), by1 = Math.min(h - 1, Math.ceil(Math.max(S[1], E[1]) + r));
        const ex = E[0] - S[0], ey = E[1] - S[1], LL = ex * ex + ey * ey || 1;
        for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
          const u = Math.max(0, Math.min(1, ((x - S[0]) * ex + (y - S[1]) * ey) / LL));
          if ((x - S[0] - u * ex) ** 2 + (y - S[1] - u * ey) ** 2 <= r * r) put(y * w + x);
        }
      };
      const PA = nearest([mx0, mid], A.id), PB = nearest([mx1, mid], B.id);
      if (PA && PB) { strut(PA, [mx0, mid]); strut(PB, [mx1, mid]); return 'drawn'; }
    }
    for (let x = cA; x <= cB; x++) {
      const u = (x - cA) / Math.max(1, cB - cA);
      let yc = yA + (yB - yA) * u - Math.sin(Math.PI * u) * t * 0.35;
      for (let y = Math.round(yc - t / 2); y <= Math.round(yc + t / 2); y++) {
        if (y < 0 || y >= h || x < 0 || x >= w) continue; const i = y * w + x;
        if (!filled[i]) { filled[i] = 1; fg[i] = 1; synth[i] = 1; }
      }
    }
    return 'drawn';
  }
  if (bridge) box = bboxOf(filled, w, h);

  // the lens markers must lie on the selected object
  if (o.seeds) o.seeds = o.seeds.map(sd => (sd && filled[sd[1] * w + sd[0]] ? sd : null));
  const cx = (box.x0 + box.x1) / 2;
  const dtF = distanceTransform(filled, w, h);
  // Seed points (lens centres): the deepest interior point of the silhouette in each half.
  let seeds = o.seeds;
  if (!seeds || !seeds[0] || !seeds[1]) {
    const auto = [null, null]; const bst = [-1, -1];
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      const v = dtF[y * w + x]; const s = x < cx ? 0 : 1;
      if (v > bst[s]) { bst[s] = v; auto[s] = [x, y]; }
    }
    seeds = [o.seeds?.[0] || auto[0], o.seeds?.[1] || auto[1]];
  }
  const rimPrior = Math.max(2, box.w * o.rimPct / 100);
  const sideArea = [0, 0];
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (filled[y * w + x]) sideArea[x < cx ? 0 : 1]++;
  const seedY = ((seeds[0] || seeds[1] || [0, (box.y0 + box.y1) / 2])[1] + (seeds[1] || seeds[0] || [0, (box.y0 + box.y1) / 2])[1]) / 2;

  // How thick is the rim? Walk inwards from the outline, layer by layer, along the top half
  // (every frame has a top rim; half-rimless ones have none at the bottom) and find where the
  // colour changes from frame to lens.
  let rim = o.rim ?? null;
  const maxT = Math.max(6, Math.round(box.w * 0.09));
  const layers = Array.from({ length: maxT + 2 }, () => [0, 0, 0, 0]);
  for (let y = box.y0; y < seedY; y++) for (let x = box.x0; x <= box.x1; x++) {
    const i = y * w + x; if (!filled[i] || synth[i]) continue;
    const t = Math.floor(dtF[i]); if (t < 1 || t > maxT + 1) continue;
    const L = layers[t], p = i * 4; L[0] += d[p]; L[1] += d[p + 1]; L[2] += d[p + 2]; L[3]++;
  }
  const lm = layers.map(L => (L[3] ? [L[0] / L[3], L[1] / L[3], L[2] / L[3]] : null));
  const avgL = (a, b) => { let r = 0, g = 0, bb = 0, n = 0; for (let t = a; t <= b; t++) if (lm[t]) { r += lm[t][0]; g += lm[t][1]; bb += lm[t][2]; n++; } return n ? [r / n, g / n, bb / n] : null; };
  const cdist = (u, v) => Math.sqrt((u[0] - v[0]) ** 2 + (u[1] - v[1]) ** 2 + (u[2] - v[2]) ** 2);
  // Change point: split the layers (from 3 in: 1-2 are the soft edge) into an outer part (frame)
  // and an inner part (lens) with the most different colours.
  let rimJump = 0;
  if (rim == null) {
    const cnt = layers.map(L => L[3]);
    let bestE = Infinity, bestT = 0;
    const segStat = (a, b) => { let n = 0; const m = [0, 0, 0]; for (let t = a; t <= b; t++) if (lm[t]) { for (let k = 0; k < 3; k++) m[k] += lm[t][k] * cnt[t]; n += cnt[t]; } if (!n) return null; for (let k = 0; k < 3; k++) m[k] /= n; let e = 0; for (let t = a; t <= b; t++) if (lm[t]) e += cnt[t] * cdist(lm[t], m) ** 2; return { m, e }; };
    for (let t = 4; t <= maxT - 3; t++) {
      const A = segStat(3, t), B = segStat(t + 1, maxT);
      if (!A || !B) continue;
      if (A.e + B.e < bestE) { bestE = A.e + B.e; bestT = t; rimJump = cdist(A.m, B.m); }
    }
    // a real frame-to-lens line is sharp; a gradient lens only drifts
    const local = bestT ? cdist(avgL(Math.max(3, bestT - 2), bestT), avgL(bestT + 1, bestT + 3) || [0, 0, 0]) : 0;
    if (rimJump > 22 && local > Math.max(5, rimJump * 0.2)) rim = bestT + 0.5;
    if (o.debug) o.debug.rim = { bestT, rimJump, local };
    // a thin wire rim hides inside the soft edge: its colour shows in layers 3-4 only
    if (rim == null && lm[2] && lm[6]) { const thin = cdist(avgL(1, 2), avgL(5, 9)); if (thin > 45) rim = 3; }
  }
  if (o.debug) o.debug.profile = lm.slice(1, 40).map(c => (c ? Math.round((c[0] + c[1] + c[2]) / 3) : null)).join(' ');
  let R = rim ?? rimPrior;

  // Colours of the frame (just inside the outline) and of the lenses (deep inside).
  const frameSamples = [];
  {
    const hi = rim != null ? Math.max(3.9, rim * 0.7) : 3.9, cand = [];
    for (let y = box.y0; y < seedY; y++) for (let x = box.x0; x <= box.x1; x++) {
      const i = y * w + x; const v = dtF[i]; if (v >= 2 && v <= hi && !synth[i]) cand.push(i);
    }
    const step = Math.max(1, Math.floor(cand.length / 4000));
    for (let k = 0; k < cand.length; k += step) { const p = cand[k] * 4; frameSamples.push([d[p], d[p + 1], d[p + 2]]); }
  }
  let frameCenters = [[30, 30, 30]], frameMain = frameCenters;
  if (frameSamples.length) {
    const fk = kmeansCounts(frameSamples, 4, 10), ft = fk.counts.reduce((a, b) => a + b, 0);
    frameCenters = fk.centers; frameMain = fk.centers.filter((c, j) => fk.counts[j] >= ft * 0.18);
    if (!frameMain.length) frameMain = frameCenters;
  }
  const lensCenters = [0, 1].map(s => {
    const px = []; const step = Math.max(1, Math.floor(sideArea[s] / 6000)); let k = 0;
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      if ((x < cx ? 0 : 1) !== s) continue;
      const i = y * w + x; if (!filled[i] || dtF[i] < R * 1.4 + 2) continue;
      if (k++ % step === 0) px.push([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
    }
    const sd = seeds[s];
    if (sd) for (let yy = sd[1] - 5; yy <= sd[1] + 5; yy++) for (let xx = sd[0] - 5; xx <= sd[0] + 5; xx++) {
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const p = (yy * w + xx) * 4; px.push([d[p], d[p + 1], d[p + 2]]);
    }
    if (px.length < 20) return [];
    const { centers, counts } = kmeansCounts(px, 4, 8);
    const tot = counts.reduce((a, b) => a + b, 0);
    return centers.filter((c, j) => counts[j] > tot * 0.06);
  });
  // How well can colour alone tell frame from lens? (black frame + dark lenses: hardly)
  const sepOf = s => Math.min(...lensCenters[s].map(c => Math.min(...frameMain.map(f => cdist(c, f)))), 999);

  if (rim == null && sepOf(0) > 60 && sepOf(1) > 60) { rim = 3; R = 3; }
  // Each pixel: lens or frame? Colour evidence plus where it is (near the outline = frame).
  const lensSide = (s, Rr) => {
    const seed = seeds[s].slice();
    const sep = sepOf(s), wC = sep > 45 ? 1 : sep > 25 ? 0.6 : 0.25, wS = sep > 60 ? 0.3 : 0.55;
    const lc = lensCenters[s].filter(c => frameMain.every(f => cdist(c, f) > 18));
    const L = lc.length ? lc : lensCenters[s];
    const cand = new Uint8Array(w * h), byColour = new Uint8Array(w * h);
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      if ((x < cx ? 0 : 1) !== s) continue;
      const i = y * w + x; if (!filled[i] || synth[i]) continue;
      const p = i * 4; let dl = Infinity, df = Infinity;
      for (const c of L) dl = Math.min(dl, (d[p] - c[0]) ** 2 + (d[p + 1] - c[1]) ** 2 + (d[p + 2] - c[2]) ** 2);
      for (const c of frameMain) df = Math.min(df, (d[p] - c[0]) ** 2 + (d[p + 1] - c[1]) ** 2 + (d[p + 2] - c[2]) ** 2);
      dl = Math.sqrt(dl); df = Math.sqrt(df);
      const ec = (dl - df) / (dl + df + 12);
      const es = Math.max(-1.5, Math.min(1.5, (Rr - dtF[i]) / Math.max(1.5, Rr * 0.45)));
      if (wC * ec + wS * es < 0 && dtF[i] >= Math.min(1.5, Rr * 0.5)) cand[i] = 1;
      if (ec < 0) byColour[i] = 1;
    }
    let [sx, sy] = seed;
    if (!cand[sy * w + sx]) { // move the seed onto the nearest lens pixel
      let bd = Infinity;
      for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (cand[y * w + x]) { const dd = (x - seed[0]) ** 2 + (y - seed[1]) ** 2; if (dd < bd) { bd = dd; sx = x; sy = y; } }
    }
    let m = componentAt(openM(cand, w, h, Math.max(1, Rr * 0.15)), w, h, sx, sy);
    if (!countMask(m)) m = componentAt(cand, w, h, sx, sy);
    m = fillHoles(closeM(m, w, h, 3), w, h);
    const hull = convexHullMask(m, w, h);
    for (let i = 0; i < w * h; i++) hull[i] = hull[i] && filled[i] && !synth[i] ? 1 : 0;
    if (countMask(hull) < countMask(m) * 1.2) m = hull;
    // keep each lens on its own side of the bridge
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if ((x < cx ? 0 : 1) !== s) m[y * w + x] = 0;
    const a = countMask(m);
    // the lens by colour alone (no help from where it is), as a convex outline
    let core = null;
    {
      let bx = sx, by = sy, bd = byColour[by * w + bx] ? 0 : Infinity;
      if (bd) for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (byColour[y * w + x]) { const dd = (x - seed[0]) ** 2 + (y - seed[1]) ** 2; if (dd < bd) { bd = dd; bx = x; by = y; } }
      if (bd < Infinity) {
        const c = componentAt(openM(byColour, w, h, Math.max(1, Rr * 0.2)), w, h, bx, by);
        if (countMask(c) > a * 0.3) core = convexHullMask(fillHoles(closeM(c, w, h, 3), w, h), w, h);
      }
    }
    return { m, core, ok: a >= sideArea[s] * 0.15 && a <= sideArea[s] * (rimless || Rr < 8 ? 0.985 : 0.92) };
  };
  const rimless = o.rimless || (rim != null && rim <= 3 && !(sepOf(0) > 45 && sepOf(1) > 45));
  const lens = new Uint8Array(w * h);
  const modesUsed = [], cores = [null, null];
  for (let s = 0; s < 2; s++) {
    if (!seeds[s] || !lensCenters[s].length) continue;
    let r = lensSide(s, R), mode = 'color';
    if (!r.ok && rim != null && rim >= 8) { r = lensSide(s, rimPrior); mode = 'color-prior'; }
    if (!r.ok) { // implausible: "inside the rim"
      const e = erode(filled, w, h, rimPrior); const m = componentAt(e, w, h, seeds[s][0], seeds[s][1]);
      if (!countMask(m)) continue;
      r = { m }; mode = 'inset';
    }
    modesUsed.push(mode);
    cores[s] = r.core || null;
    for (let i = 0; i < w * h; i++) if (r.m[i]) lens[i] = 1;
  }
  const bothColour = modesUsed.length === 2 && modesUsed.every(m => m !== 'inset');
  // Each lens's extent, and how far the frame normally reaches beyond the lenses (measured along
  // the top half of the outline, where every frame has a rim).
  const lensReach = () => {
    const lb = [0, 1].map(s => { let x0 = w, x1 = -1, y0 = h, y1 = -1, sy = 0, n = 0;
      for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) if (lens[y * w + x] && (x < cx ? 0 : 1) === s) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; sy += y; n++; }
      return n ? { x0, x1, y0, y1, cy: sy / n } : null; });
    if (!lb[0] || !lb[1]) return null;
    const dL = distanceTransform(notMask(lens), w, h, false);
    const reach = [];
    for (let y = box.y0 + 1; y < box.y1; y++) for (let x = box.x0 + 1; x < box.x1; x++) {
      const i = y * w + x; if (!filled[i] || lens[i]) continue;
      const s = x < cx ? 0 : 1; if (y > lb[s].cy) continue;
      if (!filled[i - 1] || !filled[i + 1] || !filled[i - w] || !filled[i + w]) reach.push(dL[i]);
    }
    reach.sort((a, b) => a - b);
    return { lb, dL, typical: reach.length ? reach[Math.floor(reach.length * 0.5)] : R };
  };
  // Crumbs left over after a cut, no longer attached to the pair.
  const dropCrumbs = tot => {
    let n = 0; const kept = keepComponents(filled, w, h, c => c.area >= tot * 0.01);
    for (let i = 0; i < w * h; i++) if (filled[i] && !kept[i]) { filled[i] = 0; fg[i] = 0; lens[i] = 0; n++; }
    box = bboxOf(filled, w, h) || box;
    return n;
  };

  // The gap under the bridge. Through a see-through frame the photo shows whatever is behind it
  // there (the folded arms, the table); the outline closes over it and the lenses spill into it.
  // Colour alone finds each lens cleanly, and lenses are convex: whatever lies outside the hull of
  // a lens's own colour and runs into the middle is not lens. Then the gap below the bridge is
  // opened up, keeping a rim's width of frame around each lens.
  let noseCut = 0;
  if (bothColour && cores[0] && cores[1]) {
    const ax = Math.round(cx), band = Math.max(2, R * 0.6);
    const both = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) both[i] = cores[0][i] || cores[1][i] ? 1 : 0;
    const near = dilate(both, w, h, 2), leak = new Uint8Array(w * h);
    let lensA = 0, inCore = 0;
    for (let i = 0; i < w * h; i++) if (lens[i]) { lensA++; if (near[i]) inCore++; else leak[i] = 1; }
    if (inCore >= lensA * 0.75) { // colour accounts for most of the lenses: trust it
      const { lab: ll, comps: lcs } = labelComponents(leak, w, h), drop = new Uint8Array(lcs.length + 1);
      lcs.forEach(c => { if (c.x0 <= ax + band && c.x1 >= ax - band && c.area > lensA * 0.004) drop[c.id] = 1; });
      const spilled = new Uint8Array(w * h); let nSpill = 0;
      for (let i = 0; i < w * h; i++) if (drop[ll[i]]) { lens[i] = 0; spilled[i] = 1; nSpill++; }
      const rr = nSpill ? lensReach() : null;
      if (rr) {
        const { lb, dL, typical } = rr;
        const reachN = Math.max(R * 1.2, typical * 1.15) + 1;
        // the bridge: from the top of the outline down to the first sharp change in brightness
        let top = -1;
        for (let y = box.y0; y <= box.y1; y++) if (filled[y * w + ax] && !synth[y * w + ax]) { top = y; break; }
        const k = Math.max(1, Math.round(R * 0.3));
        const lum = y => { let t = 0, n = 0; for (let x = ax - k; x <= ax + k; x++) { const p = (y * w + x) * 4; t += d[p] + d[p + 1] + d[p + 2]; n++; } return t / (3 * n); };
        let yB = top + Math.round(typical * 2);
        for (let y = top + Math.max(3, Math.round(typical * 0.8)); top >= 0 && y < Math.min(box.y1 - 1, top + box.h * 0.5); y++) if (Math.abs(lum(y + 1) - lum(y - 1)) > 40) { yB = y; break; }
        const xa = Math.round((lb[0].x0 + lb[0].x1) / 2), xb = Math.round((lb[1].x0 + lb[1].x1) / 2);
        const cut = new Uint8Array(w * h);
        for (let y = Math.max(yB + 1, box.y0); y <= box.y1; y++) for (let x = xa; x <= xb; x++) {
          const i = y * w + x; if (filled[i] && !lens[i] && !synth[i] && dL[i] > reachN) cut[i] = 1;
        }
        // only what joins up with where the lens spilled over
        const sp = dilate(spilled, w, h, 2), { lab: cl, comps: cc } = labelComponents(cut, w, h), hit = new Uint8Array(cc.length + 1);
        for (let i = 0; i < w * h; i++) if (cl[i] && sp[i]) hit[cl[i]] = 1;
        const tot = countMask(filled);
        let n = 0; for (let i = 0; i < w * h; i++) if (hit[cl[i]]) n++;
        if (n < tot * 0.15) for (let i = 0; i < w * h; i++) if (hit[cl[i]]) { filled[i] = 0; fg[i] = 0; noseCut++; }
        if (noseCut) noseCut += dropCrumbs(tot);
        if (o.debug) o.debug.nose = { spilled: nSpill, yB, top, reachN, typical, cut: noseCut };
      }
    }
  }
  // Arms seen from the front: they run backwards from the hinges, and their ends often show
  // below the frame's outer corners. The 3D arms are built separately, so cut anything that lies
  // well outside the rim in the lower outer corners.
  let armsCut = 0, hingeYpx = null;
  const fit = bothColour ? lensReach() : null;
  if (fit) {
    const { lb, dL, typical } = fit;
    const far = Math.max(R * 1.6, typical * 1.4) + box.w * 0.012;
    const cut = new Uint8Array(w * h);
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      const i = y * w + x; if (!filled[i] || lens[i] || dL[i] <= far) continue;
      const s = x < cx ? 0 : 1, L = lb[s];
      const outer = s === 0 ? x < L.x0 : x > L.x1;
      if (outer && y > L.cy + (L.y1 - L.y0) * 0.15) cut[i] = 1;
    }
    const { lab: cl, comps: cc } = labelComponents(cut, w, h);
    const tot = countMask(filled), gone = new Uint8Array(cc.length + 1);
    // A piece cut beside the frame (not below it) is a folded arm's hinge knuckle: the arm joins
    // the frame there, so it marks the height of the hinges.
    const knuckle = [null, null];
    cc.forEach(c => {
      if (c.area >= tot * 0.04) return;
      gone[c.id] = 1;
      const s = c.sx / c.area < cx ? 0 : 1, L = lb[s];
      if (c.sy / c.area < L.y1 - (L.y1 - L.y0) * 0.05 && c.area > typical * typical * 0.3 && (!knuckle[s] || c.area > knuckle[s].area)) knuckle[s] = c;
    });
    for (let i = 0; i < w * h; i++) if (gone[cl[i]]) { filled[i] = 0; fg[i] = 0; armsCut++; }
    // Trim the knuckle's base back to where the frame's side runs just above it.
    let stubs = 0;
    const ky = [], trimmed = [];
    for (const s of [0, 1]) {
      const c = knuckle[s]; if (!c) continue;
      const outer = y => { // the frame's outermost column in a row, on this side
        if (s === 0) { for (let x = box.x0; x < cx; x++) if (filled[y * w + x]) return x; }
        else { for (let x = box.x1; x > cx; x--) if (filled[y * w + x]) return x; }
        return -1;
      };
      const above = [];
      for (let y = Math.max(box.y0, c.y0 - Math.round(typical) - 2); y < c.y0 - 1; y++) { const x = outer(y); if (x >= 0) above.push(x); }
      if (above.length < 3) continue;
      above.sort((a, b) => a - b);
      const lim = above[above.length >> 1];
      for (let y = Math.max(0, c.y0 - 1); y <= Math.min(h - 1, c.y1 + 1); y++) for (let x = box.x0; x <= box.x1; x++) {
        const i = y * w + x; if (!filled[i] || lens[i] || synth[i] || (s === 0 ? x >= lim : x <= lim)) continue;
        trimmed.push(i); stubs++;
      }
      ky.push(c.sy / c.area);
    }
    if (stubs <= tot * 0.015) { // more than that is not a knuckle: leave it, and the hinge height
      for (const i of trimmed) { filled[i] = 0; fg[i] = 0; }
      if (ky.length) hingeYpx = ky.reduce((a, b) => a + b, 0) / ky.length;
      armsCut += stubs;
    } else stubs = 0;
    if (armsCut) armsCut += dropCrumbs(tot);
    if (o.debug) o.debug.arms = { far, typical, cut: armsCut, stubs, hingeYpx };
  }
  const frame = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) frame[i] = filled[i] && !lens[i] ? 1 : 0;

  // Lens tint = average colour inside the lenses.
  let lr = 0, lg = 0, lb = 0, ln = 0;
  for (let i = 0; i < w * h; i++) if (lens[i]) { lr += d[i * 4]; lg += d[i * 4 + 1]; lb += d[i * 4 + 2]; ln++; }
  const lensColor = ln > 50 ? [lr / ln, lg / ln, lb / ln] : [70, 70, 70];
  // See-through parts look like the background behind them.
  let fdist = 0, fn = 0, ldist = 0;
  const fc = [0, 0, 0];
  for (let i = 0; i < w * h; i += 3) if (frame[i] && !synth[i]) { fdist += bgDist(i); fn++; fc[0] += d[i * 4]; fc[1] += d[i * 4 + 1]; fc[2] += d[i * 4 + 2]; }
  const frameColor = fn ? fc.map(v => v / fn) : [60, 60, 60];
  for (let i = 0; i < w * h; i += 7) if (lens[i]) ldist += bgDist(i);
  const frameBgDist = fn ? fdist / fn : 255;
  const clear = ln > 50 && ldist / Math.max(1, ln / 7) < 28; // clear lenses
  let translucent = 0;
  if (o.maskOverride && o.maskOverride.alpha) { // cut-out PNG: is the frame itself see-through?
    const A = o.maskOverride.alpha; let k = 0, n = 0;
    for (let i = 0; i < w * h; i++) if (frame[i] && !synth[i] && dtF[i] > 2) { n++; if (A[i] < 205) k++; }
    translucent = n ? k / n : 0;
  }
  const clearFrame = fn > 50 && (o.clearFrame ?? (frameBgDist < 38 || translucent > 0.35));
  const stats = { shape: sel.chosen.shape ?? null, rimJump, frameBgDist, edgeAdded: added / Math.max(1, countMask(filled)), sep: Math.min(sepOf(0), sepOf(1)), rim: R / box.w, rimFound: rim != null, translucent, bridge, armsCut: armsCut / Math.max(1, countMask(filled)), noseCut: noseCut / Math.max(1, countMask(filled)) };

  return { w, h, bg, fg, filled, lens, frame, synth, box, seeds, hingeYpx, modes: modesUsed, lensColor, frameColor, clear, clearFrame, bridge, stats, transparentBg: !!o.maskOverride, canvas, lab: sel.lab, others: sel.others, confidence: sel.chosen.shape ?? 0, roi: o.roi };
}

// Edge strength (Sobel, brightness + colour), roughly in 0..255 units per pixel step.
function edgeStrength(d, w, h) {
  const n = w * h, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), G = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2]; L[i] = (r + g + b) / 3; A[i] = r - g; B[i] = (r + g) / 2 - b; }
  // a light blur first: keeps faint outlines, drops sensor/JPEG noise
  const Ls = boxBlur(L, w, h, 1), As = boxBlur(A, w, h, 1), Bs = boxBlur(B, w, h, 1);
  L.set(Ls); A.set(As); B.set(Bs);
  const sob = (F, i) => {
    const gx = F[i - w + 1] + 2 * F[i + 1] + F[i + w + 1] - F[i - w - 1] - 2 * F[i - 1] - F[i + w - 1];
    const gy = F[i + w - 1] + 2 * F[i + w] + F[i + w + 1] - F[i - w - 1] - 2 * F[i - w] - F[i - w + 1];
    return Math.sqrt(gx * gx + gy * gy) / 4;
  };
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; G[i] = Math.max(sob(L, i), 0.7 * Math.max(sob(A, i), sob(B, i))); }
  return G;
}
// Typical edge strength of the background (around the border of the photo).
function borderLevel(G, w, h) {
  const v = [];
  for (let b = 2; b < 8; b++) {
    for (let x = 2; x < w - 2; x += 3) { v.push(G[b * w + x], G[(h - 1 - b) * w + x]); }
    for (let y = 2; y < h - 2; y += 3) { v.push(G[y * w + b], G[y * w + w - 1 - b]); }
  }
  v.sort((a, b) => a - b);
  return v[Math.floor(v.length * 0.75)] || 2;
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
  if (mask.alpha) {
    const ac = document.createElement('canvas'); ac.width = w; ac.height = h;
    const actx = ac.getContext('2d', { willReadFrequently: true }); const im = actx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = mask.alpha[i]; im.data[i * 4 + 3] = 255; }
    actx.putImageData(im, 0, 0);
    const rd = rotateCanvas(ac, -angle, [0, 0, 0]).getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c2.width, c2.height).data;
    m2.alpha = new Uint8Array(c2.width * c2.height); for (let i = 0; i < m2.alpha.length; i++) m2.alpha[i] = rd[i * 4];
  }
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
  let fg = arm.mask;
  let box = bboxOf(fg, w, h);
  if (!box || box.w < 30) throw new Error('Could not find the temple arm in the side photo.');

  // A side photo of the whole pair: the front of the frame (the lens seen side-on) is a tall block
  // at one end of the arm. How deep it is shows how far the frame wraps back around the face.
  // Measure it, then keep only the arm.
  const front = sideFrontBlock(fg, w, h, box, o.debug);
  if (front) {
    const arm2 = new Uint8Array(w * h);
    const cutX = front.left ? box.x0 + front.depth : box.x1 - front.depth;
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      const i = y * w + x; if (fg[i] && (front.left ? x >= cutX : x <= cutX)) arm2[i] = 1;
    }
    const ab = bboxOf(arm2, w, h);
    if (ab && ab.w >= box.w * 0.4) { fg = arm2; box = ab; }
  }

  const endStats = (fromLeft) => {
    const span = Math.max(2, Math.round(box.w * 0.1));
    let sy = 0, n = 0;
    for (let k = 0; k < span; k++) {
      const x = fromLeft ? box.x0 + k : box.x1 - k;
      for (let y = box.y0; y <= box.y1; y++) if (fg[y * w + x]) { sy += y; n++; }
    }
    return n ? sy / n : (box.y0 + box.y1) / 2;
  };
  let yl = endStats(true), yr = endStats(false);
  const hingeLeft = o.hinge === 'left' ? true : o.hinge === 'right' ? false : front ? front.left : yl <= yr; // the ear end droops down
  // Both arms often show in a side photo, parting towards the ears: follow one of them.
  const one = singleArm(fg, w, h, box, hingeLeft, hingeLeft ? yl : yr);
  if (one) { fg = one; box = bboxOf(fg, w, h) || box; yl = endStats(true); yr = endStats(false); }
  const hingeY = hingeLeft ? yl : yr;
  return { w, h, fg, box, hingeLeft, hingeY, canvas: c, others: arm.others, front: front && { depthPx: front.depth, heightPx: front.height } };
}

// Walk along the arm from the hinge, column by column, keeping the run of pixels that continues
// the one before. Where two arms part, the second one is left out.
function singleArm(fg, w, h, box, fromLeft, startY) {
  const out = new Uint8Array(w * h);
  let cy = startY, slope = 0, forks = 0;
  for (let k = 0; k < box.w; k++) {
    const x = fromLeft ? box.x0 + k : box.x1 - k;
    const runs = []; let y0 = -1;
    for (let y = box.y0; y <= box.y1 + 1; y++) {
      const on = y <= box.y1 && fg[y * w + x];
      if (on && y0 < 0) y0 = y; else if (!on && y0 >= 0) { runs.push([y0, y - 1]); y0 = -1; }
    }
    if (!runs.length) continue;
    if (runs.length > 1) forks++;
    const want = cy + slope;
    let best = runs[0], bd = Infinity;
    for (const r of runs) { const d = r[0] <= want && want <= r[1] ? 0 : Math.min(Math.abs(r[0] - want), Math.abs(r[1] - want)); if (d < bd) { bd = d; best = r; } }
    if (bd > box.h * 0.25) continue; // a jump: not the same arm
    for (let y = best[0]; y <= best[1]; y++) out[y * w + x] = 1;
    const c = (best[0] + best[1]) / 2; slope = slope * 0.8 + (c - cy) * 0.2; cy = c;
  }
  return forks ? out : null;
}

// The frame front in a side photo: columns at one end that hold far more of the object than the
// arm does. Returns which end, how many columns deep it is, and how tall.
function sideFrontBlock(fg, w, h, box, debug) {
  const n = box.w, col = new Int32Array(n);
  for (let x = box.x0; x <= box.x1; x++) { let k = 0; for (let y = box.y0; y <= box.y1; y++) k += fg[y * w + x]; col[x - box.x0] = k; }
  if (n < 40) return null;
  // the arm on its own: the middle stretch
  const mid = Array.from(col.slice(Math.floor(n * 0.3), Math.ceil(n * 0.65))).sort((a, b) => a - b);
  const armH = Math.max(2, mid[Math.floor(mid.length / 2)]);
  if (debug) { debug.col = Array.from(col); debug.armH = armH; }
  const maxGap = Math.max(3, n * 0.02), reach = Math.floor(n * 0.42);
  const run = left => {
    const at = j => col[left ? j : n - 1 - j];
    let peak = 0; for (let j = 0; j < reach; j++) peak = Math.max(peak, at(j));
    const thr = armH + 0.35 * (peak - armH);
    let depth = 0, started = false, gap = 0;
    for (let j = 0; j < reach; j++) {
      if (at(j) > thr) { started = true; depth = j + 1; gap = 0; }
      else if (started || j > maxGap * 2) { if (++gap > maxGap) break; }
    }
    return { left, depth, height: peak };
  };
  const a = run(true), b = run(false);
  const best = a.height * a.depth >= b.height * b.depth ? a : b, other = best === a ? b : a;
  if (best.depth < 3 || best.height < armH * 1.8 || best.depth > n * 0.4) return null;
  if (other.height > best.height * 0.75 && other.depth > best.depth * 0.5) return null; // no clear front end
  return best;
}

/** How far the frame curves back (mm), from the depth of its front in a side photo (mm). */
export function wrapFromSideDepth(depthMm) {
  // calibrated on side views of built models: the front's depth is the lens, the frame and the
  // end piece (about 14 mm on a flat pair) plus about 0.8 mm per mm of curve
  return Math.max(2, Math.min(40, (depthMm - 14.5) / 0.8));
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
    const seg = segmentFront(canvas, { maskOverride: alpha, edges: false });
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
    const ar = sd.box.w / Math.max(1, sd.box.h), whole = sd.front ? sd.box.w + sd.front.depthPx : sd.box.w;
    if (ar > 3.2) side = Math.min(1, 0.4 + (ar - 3.2) / 4 + (sd.front ? 0.25 : 0)) * Math.min(1, whole / sd.w / 0.45) * (1 - iou * 0.5)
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
// What shows through a tinted lens in a product photo (the folded arms, the far side of the
// frame, the studio) is not part of the lens. Keep the lens's own tint and gradient: the median
// colour of a coarse grid of cells over each lens, blended smoothly from cell to cell.
function smoothLensCanvas(src, lens, w, h) {
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true }); ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, w, h), p = img.data;
  const { lab, comps } = labelComponents(lens, w, h);
  const NX = 5, NY = 6, med = a => { a.sort((u, v) => u - v); return a[a.length >> 1]; };
  for (const c of comps) {
    if (c.area < 200) continue;
    const cw = c.x1 - c.x0 + 1, chh = c.y1 - c.y0 + 1;
    const cells = Array.from({ length: NX * NY }, () => [[], [], []]);
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
      const i = y * w + x; if (lab[i] !== c.id) continue;
      const k = Math.min(NY - 1, ((y - c.y0) * NY / chh) | 0) * NX + Math.min(NX - 1, ((x - c.x0) * NX / cw) | 0);
      for (let q = 0; q < 3; q++) cells[k][q].push(p[i * 4 + q]);
    }
    let col = cells.map(cl => (cl[0].length >= 12 ? cl.map(med) : null));
    for (let pass = 0; pass < NX + NY && col.some(v => !v); pass++) { // empty cells take their neighbours' colour
      col = col.map((v, k) => {
        if (v) return v;
        const cx = k % NX, cy = (k / NX) | 0, nb = [];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = cx + dx, yy = cy + dy; if (xx >= 0 && yy >= 0 && xx < NX && yy < NY && col[yy * NX + xx]) nb.push(col[yy * NX + xx]); }
        return nb.length ? [0, 1, 2].map(q => nb.reduce((a, u) => a + u[q], 0) / nb.length) : null;
      });
    }
    if (col.some(v => !v)) continue;
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
      const i = y * w + x; if (lab[i] !== c.id) continue;
      const fx = Math.max(0, Math.min(NX - 1, (x - c.x0 + 0.5) * NX / cw - 0.5)), fy = Math.max(0, Math.min(NY - 1, (y - c.y0 + 0.5) * NY / chh - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(NX - 1, x0 + 1), y1 = Math.min(NY - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
      for (let q = 0; q < 3; q++) {
        const top = col[y0 * NX + x0][q] * (1 - ax) + col[y0 * NX + x1][q] * ax, bot = col[y1 * NX + x0][q] * (1 - ax) + col[y1 * NX + x1][q] * ax;
        p[i * 4 + q] = top * (1 - ay) + bot * ay;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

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
  lensUsePhoto: true, lensSmooth: true, lensMirror: 0.0, frameGloss: 0.6, gridRes: 320, symmetric: true,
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
  // thin wire rims and bridges would vanish at the mesh resolution: give them a minimum thickness
  const frameSolid = dilate(frame, w, h, Math.max(1, f * 0.75));
  const frameField = mirrored(makeField(frameSolid, w, h, crop, f));
  const synth = front.synth;
  const texMask = synth ? frame.map((v, i) => (v && !synth[i] ? 1 : 0)) : frame; // a drawn bridge takes the frame's colour
  const frameTex = paddedTexture(canvas, texMask, w, crop);
  const clearFrame = P.clearFrame ?? front.clearFrame;
  const clearTint = () => { const a = frameTex.avg, m = Math.max(...a, 1); return new THREE.Color(`rgb(${a.map(v => Math.round(200 + 55 * v / m)).join(',')})`); };
  const frameGeo = toCreasedNormals(marchSheet(frameField, 0.5, map, (gx, gy, x) => bend(x) + P.thicknessMm, (gx, gy, x) => bend(x)), Math.PI / 5);
  // Clear plastic: see-through and glossy rather than painted with the background behind it.
  const frameMat = clearFrame
    ? new THREE.MeshPhysicalMaterial({ color: clearTint(), transparent: true, opacity: 0.38, roughness: 0.06, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.6, side: THREE.DoubleSide, depthWrite: false })
    : new THREE.MeshPhysicalMaterial({
      map: canvasTexture(frameTex.canvas), roughness: 1 - P.frameGloss * 0.85, metalness: 0.05,
      clearcoat: P.frameGloss, clearcoatRoughness: 0.15, side: THREE.DoubleSide,
    });
  const frameMesh = new THREE.Mesh(frameGeo, frameMat);
  frameMesh.name = 'Frame';
  if (clearFrame) frameMesh.renderOrder = 3;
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
    const lensTex = paddedTexture(P.lensSmooth ? smoothLensCanvas(canvas, lens, w, h) : canvas, lens, w, crop);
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
  // where the photo showed the folded arms' knuckles, else the middle of the frame's ends
  const hingeYpx = Number.isFinite(front.hingeYpx) ? front.hingeYpx : ((nl ? yl / nl : cyPx) + (nr ? yr / nr : cyPx)) / 2;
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
  if (clearFrame) { templeMesh.material.dispose(); templeMesh.material.map?.dispose(); templeMesh.material = frameMat.clone(); templeMesh.renderOrder = 3; }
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
    hinge: [hingeXmm, hingeYmm, hingeZ], params: P, clearFrame: !!clearFrame,
  };
  let tris = 0; group.traverse(o => { if (o.isMesh) tris += o.geometry.attributes.position.count / 3; });
  group.userData.triangles = Math.round(tris);
  return group;
}
