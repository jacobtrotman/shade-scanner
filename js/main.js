import { imageToCanvas, segmentFront, segmentSide, drawOverlay, buildModel } from './scanner.js';
import { demoFront, demoSide, demoFrontCluttered } from './demo.js';
import { Viewer } from './viewer.js';
import { TryOn, modelInfo } from './tryon.js';
import { analyseFit } from './fit.js';
import { savePair, listPairs, deletePair } from './store.js';

const $ = id => document.getElementById(id);
const statusEl = $('status');
const status = (msg, err = false) => { statusEl.textContent = msg; statusEl.classList.toggle('err', err); };

const state = { frontCanvas: null, sideCanvas: null, frontSeg: null, sideSeg: null, seeds: [null, null], roi: null, pick: null, model: null, modelName: 'Scanned pair' };

/* ---------- tabs ---------- */
function showTab(name) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-page').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  if (name !== 'try') tryon?.stopCamera();
}
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

/* ---------- slider value labels ---------- */
document.querySelectorAll('.ctl input[type=range]').forEach(r => {
  const out = r.parentElement.querySelector('output');
  const upd = () => { if (out) out.textContent = r.value; };
  r.addEventListener('input', upd); upd();
});
const num = id => parseFloat($(id).value);

/* ---------- loading photos ---------- */
function fileToImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Could not read that image file.'));
    img.src = url;
  });
}

function setupDrop(labelId, inputId, onFile) {
  const lab = $(labelId), inp = $(inputId);
  inp.addEventListener('change', () => { if (inp.files[0]) onFile(inp.files[0]); inp.value = ''; });
  lab.addEventListener('dragover', e => { e.preventDefault(); lab.classList.add('over'); });
  lab.addEventListener('dragleave', () => lab.classList.remove('over'));
  lab.addEventListener('drop', e => { e.preventDefault(); lab.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) onFile(f); });
}

const resetSelection = () => { state.seeds = [null, null]; state.roi = null; state.pick = null; };
function setFront(canvas, name) {
  state.frontCanvas = canvas; resetSelection();
  state.modelName = name || 'Scanned pair';
  $('dropFront').classList.add('has');
  runSegmentation();
  if (matchMedia('(max-width: 820px)').matches) setTimeout(() => $('wrapFront').scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
}
setupDrop('dropFront', 'fileFront', async f => {
  try { const img = await fileToImage(f); setFront(imageToCanvas(img, 1000), f.name.replace(/\.[^.]+$/, '')); }
  catch (e) { status(e.message, true); }
});
setupDrop('dropSide', 'fileSide', async f => {
  try { const img = await fileToImage(f); state.sideCanvas = imageToCanvas(img, 1200); $('dropSide').classList.add('has'); runSegmentation(); }
  catch (e) { status(e.message, true); }
});
$('btnClearSide').onclick = () => { state.sideCanvas = null; state.sideSeg = null; $('dropSide').classList.remove('has'); $('wrapSide').classList.remove('ready'); runSegmentation(); };
$('btnDemo').onclick = () => {
  state.sideCanvas = demoSide(); $('dropSide').classList.add('has');
  setFront(demoFront(), 'Demo tortoiseshell');
};
$('btnDemoClutter').onclick = e => {
  e.preventDefault();
  state.sideCanvas = demoSide(); $('dropSide').classList.add('has');
  setFront(demoFrontCluttered(), 'Demo (cluttered photo)');
};

/* ---------- segmentation ---------- */
let segTimer = 0;
function scheduleSeg() { clearTimeout(segTimer); segTimer = setTimeout(runSegmentation, 200); }
['bgTol', 'lensTol', 'rimPct'].forEach(id => $(id).addEventListener('input', scheduleSeg));
['lensMode', 'hinge', 'removeShadows'].forEach(id => $(id).addEventListener('change', runSegmentation));
$('resetSeeds').onclick = e => { e.preventDefault(); resetSelection(); runSegmentation(); };

const frontCtx = $('cvFront').getContext('2d', { willReadFrequently: true });
function runSegmentation() {
  if (!state.frontCanvas) return;
  const t0 = performance.now();
  try {
    state.frontSeg = segmentFront(state.frontCanvas, {
      bgTol: num('bgTol'), lensTol: num('lensTol'), lensMode: $('lensMode').value, rimPct: num('rimPct'),
      seeds: state.seeds, roi: state.roi, pick: state.pick, removeShadows: $('removeShadows').checked,
    });
    drawOverlay(frontCtx, state.frontSeg);
    $('wrapFront').classList.add('ready');
    const s = state.frontSeg;
    const ignored = s.others.length ? ` · ${s.others.length} other object${s.others.length > 1 ? 's' : ''} ignored` : '';
    $('infoFront').textContent = `Sunglasses found: ${s.box.w}×${s.box.h}px${ignored} · lens method: ${s.modes.join(' / ')}`;
    if (state.sideCanvas) {
      state.sideSeg = segmentSide(state.sideCanvas, { bgTol: num('bgTol'), hinge: $('hinge').value, removeShadows: $('removeShadows').checked });
      drawOverlay($('cvSide').getContext('2d', { willReadFrequently: true }), state.sideSeg, true);
      $('wrapSide').classList.add('ready');
    }
    $('btnBuild').disabled = false;
    const warn = s.confidence < 0.08 ? ' The highlighted object doesn\'t look much like sunglasses: drag a box around the glasses, or click the right object.' : '';
    status(`Scan analysed in ${Math.round(performance.now() - t0)} ms. Check the coloured overlay, then build the 3D model.${warn}`, !!warn);
  } catch (e) {
    console.error(e); status(e.message, true); $('btnBuild').disabled = !state.frontSeg;
  }
}

// Front scan interactions: drag = selection box · click a lens = move marker · click another object = use it
(() => {
  const cv = $('cvFront'); let start = null, cur = null;
  const toImg = e => { const r = cv.getBoundingClientRect(); return [Math.round((e.clientX - r.left) / r.width * cv.width), Math.round((e.clientY - r.top) / r.height * cv.height)]; };
  const boxOf = (a, b) => ({ x0: Math.max(0, Math.min(a[0], b[0])), y0: Math.max(0, Math.min(a[1], b[1])), x1: Math.min(cv.width - 1, Math.max(a[0], b[0])), y1: Math.min(cv.height - 1, Math.max(a[1], b[1])) });
  cv.addEventListener('pointerdown', e => { if (!state.frontSeg) return; start = toImg(e); cur = start; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', e => {
    if (!start) return; cur = toImg(e);
    if (Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 8) drawOverlay(frontCtx, state.frontSeg, false, boxOf(start, cur));
  });
  cv.addEventListener('pointerup', e => {
    if (!start) return; const end = toImg(e); const a = start; start = null;
    const s = state.frontSeg;
    if (Math.hypot(end[0] - a[0], end[1] - a[1]) > 8) { // selection box
      const b = boxOf(a, end);
      if (b.x1 - b.x0 > 30 && b.y1 - b.y0 > 15) { state.roi = b; state.pick = null; state.seeds = [null, null]; runSegmentation(); }
      else drawOverlay(frontCtx, s);
      return;
    }
    const [x, y] = end, i = y * s.w + x;
    if (s.filled[i]) { // on the glasses: move the nearest lens marker
      const side = x < (s.box.x0 + s.box.x1) / 2 ? 0 : 1;
      state.seeds = state.seeds.slice(); state.seeds[side] = [x, y];
      if (!state.seeds[1 - side]) state.seeds[1 - side] = s.seeds[1 - side];
      runSegmentation();
    } else if (s.lab[i] || s.others.some(o => x >= o.x0 && x <= o.x1 && y >= o.y0 && y <= o.y1)) { // another object: use that one
      const o = s.others.find(o => x >= o.x0 && x <= o.x1 && y >= o.y0 && y <= o.y1);
      let p = [x, y];
      if (!s.lab[i] && o) { // clicked inside its box but not on it: use a pixel of that object
        p = null;
        outer: for (let yy = o.y0; yy <= o.y1; yy++) for (let xx = o.x0; xx <= o.x1; xx++) if (s.lab[yy * s.w + xx] === o.id) { p = [xx, yy]; break outer; }
      }
      if (p) { state.pick = p; state.seeds = [null, null]; runSegmentation(); }
    }
  });
})();

/* ---------- build model ---------- */
const viewer = new Viewer($('viewer'));
const tryon = new TryOn({ stage: $('stage'), video: $('video'), image: $('photo'), onStatus: m => status(m), onFit: (m, info) => renderFit(m, info) });

function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function params() {
  return {
    frameWidthMm: num('frameWidthMm'), thicknessMm: num('thicknessMm'), wrapMm: num('wrapMm'), lensBulgeMm: num('lensBulgeMm'),
    templeLengthMm: num('templeLengthMm'), templeThicknessMm: num('templeThicknessMm'),
    lensOpacity: num('lensOpacity'), lensMirror: num('lensMirror'), frameGloss: num('frameGloss'), gridRes: num('gridRes'),
    lensUsePhoto: $('lensUsePhoto').checked, lensTint: $('lensUsePhoto').checked ? null : hexToRgb($('lensTint').value),
  };
}
function setModel(g, name) {
  state.model = g; state.modelName = name || state.modelName;
  viewer.setModel(g); viewer.setWireframe($('wireframe').checked);
  tryon.setModel(g);
  $('currentPair').textContent = state.modelName;
}
function build() {
  if (!state.frontSeg) return;
  const t0 = performance.now();
  try {
    const g = buildModel(state.frontSeg, state.sideSeg, params());
    setModel(g);
    $('modelStats').textContent = `${g.userData.triangles.toLocaleString()} triangles · ${g.userData.frameWidthMm} mm wide · built in ${Math.round(performance.now() - t0)} ms · drag to orbit, scroll to zoom`;
    status('3D model built. Drag to rotate it, export it as .glb, save it to your pairs, or try it on.');
    return true;
  } catch (e) { console.error(e); status('Model build failed: ' + e.message, true); return false; }
}
$('btnBuild').onclick = () => { if (build()) showTab('model'); };
let buildTimer = 0;
document.querySelectorAll('#tab-scan details:nth-of-type(2) input, #tab-scan details:nth-of-type(3) input').forEach(el =>
  el.addEventListener('input', () => { if (!state.model) return; clearTimeout(buildTimer); buildTimer = setTimeout(build, 300); }));

/* ---------- model tab ---------- */
$('autoRotate').onchange = e => { viewer.controls.autoRotate = e.target.checked; };
$('showHead').onchange = e => { viewer.head.visible = e.target.checked; };
$('wireframe').onchange = e => viewer.setWireframe(e.target.checked);
const download = (url, name) => { const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); };
// On phones, hand files to the share sheet (Save to Photos / Files, AirDrop…); on computers, download them.
async function saveFile(blobOrDataUrl, name, type) {
  const blob = typeof blobOrDataUrl === 'string' ? await (await fetch(blobOrDataUrl)).blob() : blobOrDataUrl;
  const file = new File([blob], name, { type: type || blob.type });
  const mobile = matchMedia('(pointer: coarse)').matches;
  if (mobile && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob); download(url, name); setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$('btnExport').onclick = async () => {
  if (!viewer.model) return status('Build or import a model first.', true);
  try { const blob = await viewer.exportGLB(); await saveFile(blob, 'sunglasses.glb', 'model/gltf-binary'); status('Exported sunglasses.glb'); }
  catch (e) { status('Export failed: ' + e.message, true); }
};
$('fileGlb').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try { const g = await Viewer.importGLB(f); setModel(g, f.name.replace(/\.[^.]+$/, '')); $('modelStats').textContent = `Imported ${f.name}`; status('Model imported.'); }
  catch (err) { status('Import failed: ' + err.message, true); }
  e.target.value = '';
};
$('btnShot3d').onclick = () => saveFile(viewer.renderer.domElement.toDataURL('image/png'), 'sunglasses-3d.png', 'image/png');
$('btnGoTry').onclick = () => showTab('try');

/* ---------- saved pairs ---------- */
function thumbnail() {
  const src = viewer.renderer.domElement; const c = document.createElement('canvas');
  c.width = 240; c.height = 150; const ctx = c.getContext('2d');
  const s = Math.min(src.width / c.width, src.height / c.height) * 0.55;
  const sw = c.width * s, sh = c.height * s;
  ctx.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
$('btnSavePair').onclick = async () => {
  if (!viewer.model) return status('Build or import a model first.', true);
  const name = prompt('Name for this pair:', state.modelName); if (name === null) return;
  try {
    const glb = await viewer.exportGLB();
    await savePair({ name: name || 'Untitled pair', glb, thumb: thumbnail() });
    state.modelName = name || state.modelName; $('currentPair').textContent = state.modelName;
    status(`Saved "${name}" to My pairs (stored on this computer).`); renderPairs();
  } catch (e) { status('Could not save: ' + e.message, true); }
};
async function renderPairs() {
  let pairs = [];
  try { pairs = await listPairs(); } catch (e) { console.warn(e); }
  const el = $('pairs'); el.innerHTML = '';
  if (!pairs.length) { el.innerHTML = '<p class="hint">No saved pairs yet. Use "Save to my pairs" on the 3D model page to compare several pairs here.</p>'; return; }
  for (const p of pairs.reverse()) {
    const d = document.createElement('div'); d.className = 'pair';
    d.innerHTML = `<img alt=""><span></span><button class="del" title="Delete">×</button>`;
    d.querySelector('img').src = p.thumb; d.querySelector('span').textContent = p.name;
    d.onclick = async () => {
      try { const g = await Viewer.importGLB(p.glb); setModel(g, p.name); status(`Now wearing "${p.name}".`); }
      catch (e) { status('Could not load pair: ' + e.message, true); }
    };
    d.querySelector('.del').onclick = async ev => { ev.stopPropagation(); if (confirm(`Delete "${p.name}"?`)) { await deletePair(p.id); renderPairs(); } };
    el.appendChild(d);
  }
}
renderPairs();

/* ---------- try-on tab ---------- */
const bindT = (id, key) => $(id).addEventListener('input', e => { tryon.settings[key] = parseFloat(e.target.value); });
bindT('tSize', 'size'); bindT('tOffY', 'offsetY'); bindT('tOffZ', 'offsetZ'); bindT('tSmooth', 'smoothing'); bindT('tTilt', 'tiltDeg'); bindT('tShadow', 'shadow');
$('tMirror').onchange = e => tryon.setMirror(e.target.checked);
$('tOcc').onchange = e => { tryon.settings.showOccluder = e.target.checked; };
$('tLight').onchange = e => { tryon.settings.matchLight = e.target.checked; };
const needModel = () => { if (!state.model) { status('Build a 3D model first (step 1 → 2), or pick one of your saved pairs.', true); return false; } return true; };
$('btnCam').onclick = async () => {
  if (!needModel()) return;
  try { $('stageEmpty').style.display = 'none'; await tryon.startCamera(); }
  catch (e) { console.error(e); $('stageEmpty').style.display = ''; status('Camera error: ' + e.message + ' (allow camera access in your browser)', true); }
};
$('btnStopCam').onclick = () => { tryon.stopCamera(); $('video').style.display = 'none'; $('stageEmpty').style.display = ''; status('Camera stopped.'); };
setupDrop('dropSelfie', 'fileSelfie', async f => {
  if (!needModel()) return;
  try { const img = await fileToImage(f); $('stageEmpty').style.display = 'none'; status('Finding face…'); await tryon.usePhoto(img); }
  catch (e) { console.error(e); status(e.message, true); }
});
$('btnSnap').onclick = () => { if (!tryon.source) return status('Start the camera or open a photo first.', true); saveFile(tryon.snapshot(), 'try-on.png', 'image/png'); };

/* ---------- fit check ---------- */
const ICON = { great: '✔', good: '✔', ok: '•', bold: '◆', poor: '✖' };
function renderFit(m, info) {
  const el = $('fitCard');
  info = info || modelInfo(state.model);
  const r = analyseFit(m, info);
  if (!r.shape) { el.innerHTML = '<p class="hint">Start the camera or open a selfie to measure your face.</p>'; return; }
  const f = v => (v == null ? '–' : v.toFixed(0));
  let html = '';
  if (r.overall) html += `<div class="verdict ${r.overall[0]}">${r.overall[1]}</div>`;
  html += `<div class="meas"><div><b>Your face</b><span>${r.shape} · ${f(m.templeWidth)} mm wide · eyes ${f(m.pd)} mm apart</span></div>`;
  if (info) html += `<div><b>These frames</b><span>${r.frameStyle.label} · ${f(info.frameWidthMm)} mm wide · lens centres ${f(info.lensCentersMm)} mm</span></div>`;
  html += '</div>';
  html += r.checks.map(c => `<div class="check ${c.level}"><i>${ICON[c.level]}</i><div><b>${c.name}</b> ${c.text}</div></div>`).join('');
  if (!m.calibrated) html += '<p class="hint">Scale is estimated (iris not visible).</p>';
  html += '<p class="hint">Measurements are approximate (±5 mm). Style tips are rules of thumb; wear what you love.</p>';
  el.innerHTML = html;
}

/* ---------- install as an app + offline support ---------- */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('Offline mode unavailable:', e));
}
(() => {
  const bar = $('installBar'), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone || localStorage.getItem('installDismissed')) return;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let deferred = null;
  window.addEventListener('beforeinstallprompt', e => { // Android / Chrome / Edge
    e.preventDefault(); deferred = e;
    $('installText').textContent = 'Install Shade Scanner as an app: full screen, works offline.';
    $('btnInstall').hidden = false; bar.hidden = false;
  });
  $('btnInstall').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; bar.hidden = true; };
  if (isIOS) { // iPhone / iPad: Safari has no install button, explain the share-sheet route
    $('installText').innerHTML = 'Install on your iPhone: tap <b>Share</b> then <b>Add to Home Screen</b>.';
    bar.hidden = false;
  }
  $('btnInstallClose').onclick = () => { bar.hidden = true; localStorage.setItem('installDismissed', '1'); };
})();

// Expose for debugging / automation
window.app = { state, viewer, tryon, build, runSegmentation, showTab };
