// On-device "tap to select" cut-out. Uses Google MediaPipe's interactive segmenter
// (the "Magic Touch" model, Apache-2.0), bundled with the app and run locally in
// WebAssembly: the photo never leaves the device and no API is called.

import { distanceTransform } from './scanner.js';

let segPromise = null;

export function cutoutReady() { return !!segPromise; }

function loadSegmenter() {
  if (!segPromise) {
    segPromise = (async () => {
      const { FilesetResolver, InteractiveSegmenterLegacy } = await import('../vendor/mediapipe/tasks-vision/vision_bundle.mjs');
      const fs = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/tasks-vision/wasm', import.meta.url).href);
      return InteractiveSegmenterLegacy.createFromOptions(fs, {
        baseOptions: { modelAssetPath: new URL('../vendor/models/magic_touch.tflite', import.meta.url).href },
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
    })();
    segPromise.catch(() => { segPromise = null; });
  }
  return segPromise;
}

/** Start downloading/compiling the model in the background (e.g. when a photo is opened). */
export function preloadCutout() { return loadSegmenter().catch(() => {}); }

/**
 * Outline the object under the point (x, y) (canvas pixels).
 * If `box` ({x0,y0,x1,y1}) is given, only that part of the photo is looked at, which gives a
 * sharper outline for small objects in a big photo.
 * Returns a Uint8Array mask the size of the canvas (1 = object).
 */
export async function cutoutAt(canvas, x, y, box = null) {
  const seg = await loadSegmenter();
  const W = canvas.width, H = canvas.height;
  // Work on a crop around the tap so the object fills more of the model's input.
  let cx0 = 0, cy0 = 0, cw = W, ch = H;
  if (box) {
    const mx = (box.x1 - box.x0) * 0.08, my = (box.y1 - box.y0) * 0.08;
    cx0 = Math.max(0, Math.floor(box.x0 - mx)); cy0 = Math.max(0, Math.floor(box.y0 - my));
    cw = Math.min(W, Math.ceil(box.x1 + mx)) - cx0; ch = Math.min(H, Math.ceil(box.y1 + my)) - cy0;
  }
  const src = document.createElement('canvas'); src.width = cw; src.height = ch;
  src.getContext('2d').drawImage(canvas, cx0, cy0, cw, ch, 0, 0, cw, ch);

  const r = seg.segment(src, { keypoint: { x: (x - cx0) / cw, y: (y - cy0) / ch } });
  const cm = r.confidenceMasks[0];
  const mw = cm.width, mh = cm.height;
  const conf = cm.getAsFloat32Array().slice();
  r.close?.();
  let mx = 0; for (let i = 0; i < conf.length; i++) if (conf[i] > mx) mx = conf[i];
  const scale = mx > 1.5 ? 1 / 255 : 1;

  // Resample (bilinear) to full photo resolution and threshold.
  const out = new Uint8Array(W * H);
  for (let py = 0; py < ch; py++) {
    const fy = Math.min(mh - 1, Math.max(0, (py + 0.5) * mh / ch - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(mh - 1, y0 + 1), ty = fy - y0;
    for (let px = 0; px < cw; px++) {
      const fx = Math.min(mw - 1, Math.max(0, (px + 0.5) * mw / cw - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(mw - 1, x0 + 1), tx = fx - x0;
      const v = (conf[y0 * mw + x0] * (1 - tx) + conf[y0 * mw + x1] * tx) * (1 - ty)
              + (conf[y1 * mw + x0] * (1 - tx) + conf[y1 * mw + x1] * tx) * ty;
      if (v * scale >= 0.5) out[(py + cy0) * W + px + cx0] = 1;
    }
  }
  return dropSpecks(out, W, H, Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x))));
}

/**
 * First tap on the sunglasses: outline them, then look again from the deepest point of the other
 * half (usually the other lens) and merge, which fills in parts the first look missed. The second
 * look only counts if it stays on the same object.
 */
export async function selectSunglasses(canvas, x, y, box = null) {
  const m = await cutoutAt(canvas, x, y, box);
  const W = canvas.width, H = canvas.height;
  let n = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let i = 0; i < m.length; i++) if (m[i]) { n++; const px = i % W, py = (i / W) | 0; if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
  if (n < 200) return m;
  const cx = (x0 + x1) / 2, other = x < cx ? 1 : 0;
  const dt = distanceTransform(m, W, H);
  let best = -1, bx = 0, by = 0;
  for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
    if ((px < cx ? 0 : 1) !== other) continue;
    const v = dt[py * W + px]; if (v > best) { best = v; bx = px; by = py; }
  }
  if (best < 3) return m;
  const m2 = await cutoutAt(canvas, bx, by, box);
  const ex = (x1 - x0) * 0.08, ey = (y1 - y0) * 0.08;
  const inside = i => { const px = i % W, py = (i / W) | 0; return px >= x0 - ex && px <= x1 + ex && py >= y0 - ey && py <= y1 + ey; };
  let n2 = 0, in2 = 0;
  for (let i = 0; i < m2.length; i++) if (m2[i]) { n2++; if (inside(i)) in2++; }
  if (n2 < 200 || in2 < n2 * 0.85 || n2 > n * 1.8) return m; // it wandered off onto something else
  for (let i = 0; i < m.length; i++) if (m2[i] && inside(i)) m[i] = 1;
  return m;
}

// Keep the object that was tapped: drop stray blobs the model sometimes adds elsewhere, but keep
// pieces that belong together (e.g. two lenses whose thin bridge was missed).
function dropSpecks(m, w, h, tapIndex) {
  const lab = new Int32Array(w * h); const comps = [null]; const st = [];
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || lab[s]) continue;
    const id = comps.length; const c = { area: 0, x0: w, y0: h, x1: 0, y1: 0 }; lab[s] = id; st.push(s);
    while (st.length) {
      const i = st.pop(), x = i % w, y = (i / w) | 0; c.area++;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      if (x > 0 && m[i - 1] && !lab[i - 1]) { lab[i - 1] = id; st.push(i - 1); }
      if (x < w - 1 && m[i + 1] && !lab[i + 1]) { lab[i + 1] = id; st.push(i + 1); }
      if (i >= w && m[i - w] && !lab[i - w]) { lab[i - w] = id; st.push(i - w); }
      if (i < w * (h - 1) && m[i + w] && !lab[i + w]) { lab[i + w] = id; st.push(i + w); }
    }
    comps.push(c);
  }
  if (comps.length <= 2) return m;
  let main = 0;
  for (let k = 1; k < comps.length; k++) if (!main || comps[k].area > comps[main].area) main = k;
  const M = comps[main], mx = (M.x1 - M.x0) * 0.15, my = (M.y1 - M.y0) * 0.15;
  const keep = comps.map((c, k) => {
    if (!c) return false;
    if (k === main || k === lab[tapIndex]) return true;
    if (c.area >= M.area * 0.12) return true;
    const near = c.x1 >= M.x0 - mx && c.x0 <= M.x1 + mx && c.y1 >= M.y0 - my && c.y0 <= M.y1 + my;
    return near && c.area >= 20;
  });
  for (let i = 0; i < w * h; i++) if (m[i] && !keep[lab[i]]) m[i] = 0;
  return m;
}
