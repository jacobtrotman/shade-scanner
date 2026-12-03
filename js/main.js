import { imageToCanvas, extractAlpha, straighten, segmentFront, segmentSide, drawOverlay, buildModel, viewScores, frameWidthFromLenses } from './scanner.js';
import { fetchListing, downloadImage, parseMeasurements, estimateFrameWidth, MATERIAL_THICKNESS, ListingBlocked } from './listing.js';
import { cutoutAt, selectSunglasses, preloadCutout } from './cutout.js';
import { demoFront, demoSide, demoFrontCluttered, demoListing } from './demo.js';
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
    img.onload = () => { res(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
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

// Each photo keeps its own selection mask once the user (or a cut-out PNG) has defined it.
// null = let the automatic detection decide.
const sel = {
  front: { canvas: null, mask: null, orig: null },
  side: { canvas: null, mask: null, orig: null },
};
const undoStack = [];
const resetSelection = () => { state.seeds = [null, null]; state.roi = null; state.pick = null; };
function snapshot(which) {
  undoStack.push({ which, canvas: sel[which].canvas, mask: sel[which].mask, seeds: state.seeds.slice(), roi: state.roi });
  if (undoStack.length > 30) undoStack.shift();
  $('btnUndo').disabled = false;
}
function loadPhoto(which, canvas) {
  const alpha = extractAlpha(canvas); // a cut-out PNG: its transparency is the selection
  sel[which] = { canvas, mask: alpha, orig: { canvas, mask: alpha } };
  for (let k = undoStack.length - 1; k >= 0; k--) if (undoStack[k].which === which) undoStack.splice(k, 1);
  $('btnUndo').disabled = !undoStack.length;
  return !!alpha;
}
function setFront(canvas, name) {
  const cut = loadPhoto('front', canvas);
  state.frontCanvas = canvas; resetSelection();
  state.modelName = name || 'Scanned pair';
  $('dropFront').classList.add('has');
  runSegmentation(cut ? 'Cut-out loaded: its transparent background was used to find the sunglasses.' : null);
  if (matchMedia('(max-width: 820px)').matches) setTimeout(() => $('wrapFront').scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
  setTimeout(preloadCutout, 400); // get the on-device AI ready for taps
}
function setSide(canvas) {
  loadPhoto('side', canvas); state.sideCanvas = canvas;
  $('dropSide').classList.add('has'); runSegmentation();
}
const nameOf = f => (f.name || 'Pasted cut-out').replace(/\.[^.]+$/, '');
async function openFront(f) {
  try { const img = await fileToImage(f); setFront(imageToCanvas(img, 1000), nameOf(f)); }
  catch (e) { status(e.message, true); }
}
setupDrop('dropFront', 'fileFront', openFront);
setupDrop('dropSide', 'fileSide', async f => {
  try { const img = await fileToImage(f); setSide(imageToCanvas(img, 1200)); }
  catch (e) { status(e.message, true); }
});
$('btnClearSide').onclick = () => { state.sideCanvas = null; state.sideSeg = null; sel.side = { canvas: null, mask: null, orig: null }; $('dropSide').classList.remove('has'); $('wrapSide').classList.remove('ready'); runSegmentation(); };
$('btnDemo').onclick = () => {
  loadPhoto('side', state.sideCanvas = demoSide()); $('dropSide').classList.add('has');
  setFront(demoFront(), 'Demo tortoiseshell');
};
$('btnDemoClutter').onclick = e => {
  e.preventDefault();
  loadPhoto('side', state.sideCanvas = demoSide()); $('dropSide').classList.add('has');
  setFront(demoFrontCluttered(), 'Demo (cluttered photo)');
};

/* ---------- shop listings ---------- */
const listing = { title: '', items: [], extras: {} };
const nextFrame = () => new Promise(r => setTimeout(r, 0));
async function pool(list, n, fn) {
  const out = new Array(list.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (k < list.length) { const i = k++; out[i] = await fn(list[i], i); } }));
  return out;
}

// Each listing photo is checked: does it show the sunglasses straight from the front, or from the side?
async function addListingImage(img) {
  const small = imageToCanvas(img, 560);
  const scores = viewScores(small); // (also puts cut-outs onto a plain backdrop)
  const t = imageToCanvas(small, 240);
  const item = { img, scores, thumb: t.toDataURL('image/jpeg', 0.82), role: null, manual: false };
  listing.items.push(item);
  return item;
}
function renderListingImgs() {
  const el = $('listingImgs'); el.innerHTML = '';
  listing.items.forEach((it, k) => {
    const d = document.createElement('div'); d.className = 'limg' + (it.role ? ' ' + it.role : '');
    d.innerHTML = `<img alt="">${it.role ? `<span class="tag">${it.role === 'front' ? 'Front' : 'Arm'}</span>` : ''}<div class="acts"><button data-r="front" title="Use as the front view">Front</button><button data-r="side" title="Use as the side view of an arm">Arm</button><button data-r="x" title="Remove">×</button></div>`;
    d.querySelector('img').src = it.thumb;
    d.querySelectorAll('button').forEach(b => b.onclick = () => {
      const r = b.dataset.r;
      if (r === 'x') { listing.items.splice(k, 1); if (state.listingFront === it) state.listingFront = null; if (state.listingSide === it) state.listingSide = null; }
      else { listing.items.forEach(o => { if (o.role === r) { o.role = null; o.manual = false; } }); it.role = r; it.manual = true; }
      pickRoles();
    });
    el.appendChild(d);
  });
}
function pickRoles() {
  const it = listing.items;
  let f = it.find(i => i.role === 'front' && i.manual) || null, sd = it.find(i => i.role === 'side' && i.manual) || null;
  if (!f) {
    const best = it.filter(i => i !== sd).sort((a, b) => b.scores.front - a.scores.front)[0];
    if (best && (best.scores.front >= 0.08 || (it.length === 1 && best.scores.side < 0.3))) f = best;
  }
  if (!sd) {
    const best = it.filter(i => i !== f).sort((a, b) => b.scores.side - a.scores.side)[0];
    if (best && best.scores.side >= 0.3) sd = best;
  }
  it.forEach(i => { i.role = i === f ? 'front' : i === sd ? 'side' : null; if (!i.role) i.manual = false; });
  renderListingImgs();
  if (sd && sd !== state.listingSide) { state.listingSide = sd; loadPhoto('side', state.sideCanvas = imageToCanvas(sd.img, 1200)); $('dropSide').classList.add('has'); }
  if (f && f !== state.listingFront) { state.listingFront = f; setFront(imageToCanvas(f.img, 1000), listing.title || 'Pair from a listing'); }
  else if (sd) runSegmentation();
  return { f, sd };
}

// sizes
const SZ = { lensWidth: 'szLens', bridge: 'szBridge', temple: 'szTemple', lensHeight: 'szLensH', frameWidth: 'szFrame' };
const SIZE_HINT = $('sizeInfo').innerHTML;
function readSizes() {
  const o = {};
  for (const [k, id] of Object.entries(SZ)) { const v = parseFloat($(id).value); if (isFinite(v) && v > 0) o[k] = v; }
  return o;
}
function sizesFromText(text, replace = true) {
  const m = parseMeasurements(text);
  for (const [k, id] of Object.entries(SZ)) if (m[k] != null && (replace || !$(id).value)) $(id).value = m[k];
  listing.extras = { material: m.material, mirror: m.mirror, polarized: m.polarized, shape: m.shape, lensColour: m.lensColour, frameColour: m.frameColour };
  state.manualWidth = false;
  return m;
}
function setSlider(id, v) {
  const el = $(id), nv = Math.min(+el.max, Math.max(+el.min, v));
  if (Math.abs(+el.value - nv) < 1e-6) return;
  el.value = nv; el.dispatchEvent(new Event('input'));
}
$('frameWidthMm').addEventListener('input', e => { if (e.isTrusted) state.manualWidth = true; });
function applySizes() {
  const s = readSizes(), ex = listing.extras || {}, notes = [];
  let fw = s.frameWidth, how = 'as listed';
  if (!fw && s.lensWidth && s.bridge) {
    fw = frameWidthFromLenses(state.frontSeg, s.lensWidth, s.bridge);
    how = fw ? `measured on the photo from the ${s.lensWidth} mm lenses` : 'estimated from lens + bridge';
    if (!fw) fw = estimateFrameWidth(s);
  }
  if (fw && !state.manualWidth) { setSlider('frameWidthMm', fw); notes.push(`<b>Frame width ${Math.round(fw)} mm</b> (${how})`); }
  if (s.temple) { setSlider('templeLengthMm', s.temple); notes.push(`arms ${s.temple} mm`); }
  if (ex.material && MATERIAL_THICKNESS[ex.material]) { const [t, tt] = MATERIAL_THICKNESS[ex.material]; setSlider('thicknessMm', t); setSlider('templeThicknessMm', tt); notes.push(`${ex.material} frame`); }
  if (ex.mirror) { setSlider('lensMirror', 0.6); notes.push('mirrored lenses'); }
  if (ex.shape) notes.push(ex.shape + ' shape');
  if (ex.lensColour) notes.push(`lenses: ${ex.lensColour}`);
  $('sizeInfo').innerHTML = notes.length ? 'Using: ' + notes.join(' · ') + '.' : SIZE_HINT;
}
let sizeTimer = 0;
$('listingText').addEventListener('input', () => { clearTimeout(sizeTimer); sizeTimer = setTimeout(() => { sizesFromText($('listingText').value); applySizes(); }, 250); });
Object.values(SZ).forEach(id => $(id).addEventListener('input', () => { state.manualWidth = false; clearTimeout(sizeTimer); sizeTimer = setTimeout(applySizes, 250); }));

function resetListing(title = '') {
  listing.title = title; listing.items = []; listing.extras = {};
  state.listingFront = state.listingSide = null;
  Object.values(SZ).forEach(id => { $(id).value = ''; });
  $('listingText').value = '';
  renderListingImgs();
}
function importedMessage(f, sd) {
  const s = readSizes();
  const parts = [];
  parts.push(f ? 'picked the front view' : 'none of the photos shows the sunglasses straight from the front: tap "Front" under the best one');
  if (sd) parts.push('and a side view for the arms');
  parts.push(s.lensWidth ? `sizes ${s.lensWidth}□${s.bridge ?? '?'}${s.temple ? ' ' + s.temple : ''}` : 'no sizes found: type them in below');
  return parts.join(', ') + '.';
}
const PHONE_HELP = 'Your phone\'s browser isn\'t allowed to read other shops\' pages, and this app doesn\'t use an outside server to get around that. Instead: in the shop\'s page, touch and hold the photo that shows the sunglasses from the front, tap Copy, then tap 📋 Paste here. Paste or type the sizes too. (On a computer, Import works with the link.)';
async function importListing(url) {
  url = (url || '').trim();
  if (!url) return status('Paste the link to the sunglasses\' page in the shop first.', true);
  const btn = $('btnListing'); btn.disabled = true;
  try {
    status('Downloading the listing…');
    const info = await fetchListing(url);
    resetListing(info.title);
    sizesFromText(info.text);
    const urls = info.images.slice(0, 14);
    if (!urls.length) throw new Error('no product photos were found on that page');
    let done = 0;
    const imgs = await pool(urls, 4, async u => {
      try { return await downloadImage(u); } catch { return null; }
      finally { status(`Checking the shop's photos… ${++done} of ${urls.length}`); }
    });
    for (const img of imgs) {
      if (!img || Math.min(img.naturalWidth, img.naturalHeight) < 150) continue;
      await addListingImage(img); await nextFrame();
    }
    if (!listing.items.length) throw new Error('the product photos couldn\'t be downloaded');
    finishImport();
  } catch (e) {
    console.warn(e);
    if (e instanceof ListingBlocked) status(PHONE_HELP, true);
    else status('Couldn\'t import that listing: ' + e.message + '. You can still copy its photo and sizes and paste them here.', true);
  } finally { btn.disabled = false; }
}
function finishImport() {
  const { f, sd } = pickRoles();
  applySizes();
  if (f && state.frontSeg) { build(); }
  status(`"${listing.title || 'Listing'}": ${importedMessage(f, sd)} ${f && state.model ? 'The 3D model is ready (2 · 3D model, 3 · Try on). ' : ''}Check the photo choice and the coloured overlay below.`, !f);
}
$('btnListing').onclick = () => importListing($('listingUrl').value);
$('listingUrl').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); importListing($('listingUrl').value); } });
$('btnDemoListing').onclick = async e => {
  e.preventDefault();
  const d = demoListing();
  resetListing(d.title);
  $('listingText').value = d.text; sizesFromText(d.text);
  status('Checking the demo listing\'s photos…'); await nextFrame();
  for (const c of d.images) { await addListingImage(c); await nextFrame(); }
  finishImport();
};

// Photos pasted or added by hand (e.g. copied from the shop's page on a phone)
async function addListingFiles(files) {
  let n = 0;
  for (const f of files) {
    try { const img = await fileToImage(f); await addListingImage(img); n++; } catch (e) { console.warn(e); }
    await nextFrame();
  }
  if (!n) return status('That picture couldn\'t be opened.', true);
  const { f } = pickRoles();
  applySizes();
  const s = readSizes();
  status(f ? `Photo added${f === listing.items[listing.items.length - 1] ? ' and used as the front view' : ''}. ${s.lensWidth ? '' : 'Now paste or type the sizes (e.g. 52□18 145) so it\'s true to size. '}Tap "Front" or "Arm" under a photo to change what it's used for.`
           : 'Photo added. Tap "Front" under the photo that shows the sunglasses from the front.', !f);
}
(() => {
  const lab = $('dropListing'), inp = $('fileListing');
  inp.addEventListener('change', () => { const fs = [...inp.files]; inp.value = ''; if (fs.length) addListingFiles(fs); });
  lab.addEventListener('dragover', e => { e.preventDefault(); lab.classList.add('over'); });
  lab.addEventListener('dragleave', () => lab.classList.remove('over'));
  lab.addEventListener('drop', e => { e.preventDefault(); lab.classList.remove('over'); const fs = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/')); if (fs.length) addListingFiles(fs); });
})();
function handlePastedText(t) {
  t = (t || '').trim();
  if (!t) return status('There\'s nothing on the clipboard to paste.', true);
  if (/^(https?:\/\/|www\.)\S+$/i.test(t)) { $('listingUrl').value = t; return importListing(t); }
  $('listingText').value = ($('listingText').value ? $('listingText').value + '\n' : '') + t;
  const before = JSON.stringify(readSizes());
  sizesFromText($('listingText').value); applySizes();
  status(JSON.stringify(readSizes()) !== before ? 'Sizes read from the pasted text.' : 'No sizes found in that text: type them into the boxes instead.', JSON.stringify(readSizes()) === before);
}
$('btnPaste').onclick = async () => {
  try {
    if (navigator.clipboard && navigator.clipboard.read) {
      const items = await navigator.clipboard.read();
      const blobs = [];
      let text = null;
      for (const it of items) {
        const type = it.types.find(t => t.startsWith('image/'));
        if (type) blobs.push(await it.getType(type));
        else if (it.types.includes('text/plain')) text = await (await it.getType('text/plain')).text();
      }
      if (blobs.length) return addListingFiles(blobs);
      if (text != null) return handlePastedText(text);
    } else if (navigator.clipboard && navigator.clipboard.readText) return handlePastedText(await navigator.clipboard.readText());
    status('The clipboard is empty. In the shop\'s page, touch and hold the photo (or select the sizes), tap Copy, then try again.', true);
  } catch (e) {
    if (e.name === 'NotAllowedError') return status('Paste was blocked. Allow clipboard access, or save the photo and add it with "Or add saved product photos".', true);
    status('Could not paste: ' + e.message, true);
  }
};
document.addEventListener('paste', e => {
  if (!$('tab-scan').classList.contains('active')) return;
  if (e.target.closest && e.target.closest('input, textarea')) return; // normal typing/pasting into a box
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); return addListingFiles(files); }
  const t = e.clipboardData?.getData('text/plain');
  if (t) { e.preventDefault(); handlePastedText(t); }
});

/* ---------- segmentation ---------- */
let segTimer = 0;
function scheduleSeg() { clearTimeout(segTimer); segTimer = setTimeout(() => runSegmentation(), 200); }
['bgTol', 'lensTol', 'rimPct'].forEach(id => $(id).addEventListener('input', scheduleSeg));
['lensMode', 'hinge', 'removeShadows'].forEach(id => $(id).addEventListener('change', () => runSegmentation()));
function resetAll() {
  for (const which of ['front', 'side']) {
    const o = sel[which].orig; if (!o) continue;
    snapshot(which);
    sel[which].canvas = o.canvas; sel[which].mask = o.mask;
    if (which === 'side') state.sideCanvas = o.canvas; else state.frontCanvas = o.canvas;
  }
  resetSelection(); runSegmentation('Selection reset to the automatic result.');
}
$('resetSeeds').onclick = e => { e.preventDefault(); resetAll(); };
$('btnResetSel').onclick = resetAll;
$('btnUndo').onclick = () => {
  const u = undoStack.pop(); $('btnUndo').disabled = !undoStack.length;
  if (!u) return;
  sel[u.which].canvas = u.canvas; sel[u.which].mask = u.mask;
  if (u.which === 'side') state.sideCanvas = u.canvas; else state.frontCanvas = u.canvas;
  state.seeds = u.seeds; state.roi = u.roi;
  runSegmentation('Undone.');
};

const frontCtx = $('cvFront').getContext('2d', { willReadFrequently: true });
const sideCtx = $('cvSide').getContext('2d', { willReadFrequently: true });
function drawPlain(ctx, canvas) { // photo only, so it can be tapped even when nothing was found
  ctx.canvas.width = canvas.width; ctx.canvas.height = canvas.height; ctx.drawImage(canvas, 0, 0);
}
function runSegmentation(note = null) {
  if (!state.frontCanvas) return;
  const t0 = performance.now();
  let frontErr = null, sideErr = null;
  const userSel = !!sel.front.mask;
  if (userSel) { // level the glasses if they were photographed at an angle
    const r = straighten(sel.front.canvas, sel.front.mask);
    if (r) {
      sel.front.canvas = state.frontCanvas = r.canvas; sel.front.mask = r.mask;
      state.roi = null; state.seeds = [null, null];
      note = (note ? note + ' ' : '') + `Photo turned ${Math.abs(Math.round(r.angle * 180 / Math.PI))}° so the sunglasses are level.`;
    }
  }
  try {
    state.frontSeg = segmentFront(state.frontCanvas, {
      bgTol: num('bgTol'), lensTol: num('lensTol'), lensMode: $('lensMode').value, rimPct: num('rimPct'),
      seeds: state.seeds, roi: state.roi, pick: state.pick, removeShadows: $('removeShadows').checked,
      maskOverride: sel.front.mask,
    });
    drawOverlay(frontCtx, state.frontSeg);
    const s = state.frontSeg;
    const ignored = s.others.length ? ` · ${s.others.length} other object${s.others.length > 1 ? 's' : ''} ignored` : '';
    $('infoFront').textContent = `${userSel ? 'Your selection' : 'Found automatically'}: ${s.box.w}×${s.box.h}px${ignored} · lens method: ${s.modes.join(' / ')}`;
  } catch (e) {
    console.warn(e); frontErr = e; state.frontSeg = null;
    drawPlain(frontCtx, state.frontCanvas);
    $('infoFront').textContent = 'Nothing selected yet.';
  }
  $('wrapFront').classList.add('ready');
  if (state.sideCanvas) {
    try {
      state.sideSeg = segmentSide(state.sideCanvas, { bgTol: num('bgTol'), hinge: $('hinge').value, removeShadows: $('removeShadows').checked, maskOverride: sel.side.mask });
      if (state.sideSeg.canvas !== state.sideCanvas) { // the photo was straightened: keep working on the straight version
        state.sideCanvas = sel.side.canvas = state.sideSeg.canvas;
        if (sel.side.mask) sel.side.mask = state.sideSeg.fg;
      }
      drawOverlay(sideCtx, state.sideSeg, true);
    } catch (e) {
      console.warn(e); sideErr = e; state.sideSeg = null; drawPlain(sideCtx, state.sideCanvas);
    }
    $('wrapSide').classList.add('ready');
  }
  $('btnBuild').disabled = !state.frontSeg;
  if (frontErr) {
    setTool('ai');
    return status(userSel ? frontErr.message : 'Couldn\'t pick out the sunglasses automatically. Tap on them with ✨ Select and the on-device AI will outline them.', true);
  }
  const s = state.frontSeg;
  let msg = note ? note + ' ' : `Scan analysed in ${Math.round(performance.now() - t0)} ms. `;
  let warn = false;
  if (!userSel && s.confidence < 0.08) { msg += 'Not sure that\'s the sunglasses: tap on them with ✨ Select.'; warn = true; }
  else if (sideErr) { msg += 'Couldn\'t find the arm in the side photo: tap on it with ✨ Select.'; warn = true; }
  else msg += userSel ? 'Check the overlay (orange = frame, blue = lenses), touch up with 🖌 / ⌫ if needed, then build the 3D model.'
                      : 'Not quite right? Tap the sunglasses with ✨ Select. Then build the 3D model.';
  status(msg, warn);
  if (Object.keys(readSizes()).length || Object.values(listing.extras).some(Boolean)) applySizes();
}

/* ---------- selection tools ---------- */
let tool = 'ai';
const TOOL_HINT = {
  ai: 'Tap the sunglasses to select them with the on-device AI. Tap again on any part it missed. Drag a box to keep only what\'s inside it.',
  paint: 'Paint over parts of the sunglasses that were missed (they turn orange/blue when you lift your finger).',
  erase: 'Rub out anything that isn\'t part of the sunglasses.',
  lens: 'Tap the middle of each lens if a lens was found in the wrong place.',
};
function setTool(t) {
  tool = t;
  document.querySelectorAll('#selTools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  $('brushCtl').hidden = !(t === 'paint' || t === 'erase');
  $('toolHint').textContent = TOOL_HINT[t];
}
document.querySelectorAll('#selTools [data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));

// the mask a touch-up starts from: the user's selection, else what was found automatically
function currentMask(which) {
  if (sel[which].mask) return sel[which].mask.slice();
  const seg = which === 'front' ? state.frontSeg : state.sideSeg;
  const c = sel[which].canvas;
  if (seg && seg.w === c.width && seg.h === c.height) return (which === 'front' ? seg.filled : seg.fg).slice();
  return new Uint8Array(c.width * c.height);
}
function brushRadius(c) { return Math.max(2, num('brushSize') / 100 * Math.max(c.width, c.height) / 2); }
function strokeMask(c, pts, r) {
  const t = document.createElement('canvas'); t.width = c.width; t.height = c.height;
  const g = t.getContext('2d', { willReadFrequently: true });
  g.strokeStyle = g.fillStyle = '#fff'; g.lineWidth = r * 2; g.lineCap = g.lineJoin = 'round';
  g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (const p of pts) g.lineTo(p[0], p[1]);
  if (pts.length === 1) { g.arc(pts[0][0], pts[0][1], r, 0, Math.PI * 2); g.fill(); } else g.stroke();
  const d = g.getImageData(0, 0, t.width, t.height).data;
  const m = new Uint8Array(t.width * t.height);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  return m;
}

let aiBusy = false, aiLoaded = false;
async function aiSelect(which, x, y) {
  if (aiBusy) return;
  aiBusy = true;
  const busy = $(which === 'front' ? 'busyFront' : 'busySide');
  busy.querySelector('span').textContent = aiLoaded ? 'Selecting…' : 'Loading the on-device AI (first time only)…';
  busy.hidden = false;
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    const c = sel[which].canvas;
    const roi = which === 'front' && state.roi && x >= state.roi.x0 && x <= state.roi.x1 && y >= state.roi.y0 && y <= state.roi.y1 ? state.roi : null;
    const prev = sel[which].mask;
    const m = which === 'front' && !prev ? await selectSunglasses(c, x, y, roi) : await cutoutAt(c, x, y, roi);
    aiLoaded = true;
    let n = 0; for (let i = 0; i < m.length; i++) n += m[i];
    if (n < 30) { status('The AI couldn\'t outline anything there. Tap right on the frame or a lens, or use 🖌 Paint.', true); return; }
    snapshot(which);
    if (prev && prev.length === m.length) for (let i = 0; i < m.length; i++) m[i] |= prev[i]; // add to the selection
    sel[which].mask = m;
    if (which === 'front') state.seeds = [null, null];
    runSegmentation(prev ? 'Added to the selection.' : 'Selected with the on-device AI.');
  } catch (e) {
    console.error(e);
    status('The on-device AI could not run here (' + e.message + '). Use 🖌 Paint to mark the sunglasses instead.', true);
  } finally { aiBusy = false; busy.hidden = true; }
}

function attachTools(cv, which) {
  const ctx = which === 'front' ? frontCtx : sideCtx;
  let start = null, pts = null, moved = false;
  const toImg = e => { const r = cv.getBoundingClientRect(); return [Math.round((e.clientX - r.left) / r.width * cv.width), Math.round((e.clientY - r.top) / r.height * cv.height)]; };
  const boxOf = (a, b) => ({ x0: Math.max(0, Math.min(a[0], b[0])), y0: Math.max(0, Math.min(a[1], b[1])), x1: Math.min(cv.width - 1, Math.max(a[0], b[0])), y1: Math.min(cv.height - 1, Math.max(a[1], b[1])) });
  const seg = () => (which === 'front' ? state.frontSeg : state.sideSeg);
  const redraw = (box = null) => { const s = seg(); if (s) drawOverlay(ctx, s, which === 'side', box); else drawPlain(ctx, sel[which].canvas); };
  const brushing = () => tool === 'paint' || tool === 'erase';
  cv.addEventListener('pointerdown', e => {
    if (!sel[which].canvas || aiBusy) return;
    start = toImg(e); moved = false; cv.setPointerCapture(e.pointerId);
    if (brushing()) { pts = [start]; drawStroke(); }
  });
  const drawStroke = () => {
    redraw();
    ctx.save(); ctx.globalAlpha = 0.6; ctx.strokeStyle = ctx.fillStyle = tool === 'paint' ? '#ff8a2a' : '#ff3b3b';
    ctx.lineWidth = brushRadius(cv) * 2; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (const p of pts) ctx.lineTo(p[0], p[1]);
    if (pts.length === 1) { ctx.arc(pts[0][0], pts[0][1], brushRadius(cv), 0, Math.PI * 2); ctx.fill(); } else ctx.stroke();
    ctx.restore();
  };
  cv.addEventListener('pointermove', e => {
    if (!start) return; const cur = toImg(e);
    if (Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 8) moved = true;
    if (pts) { pts.push(cur); drawStroke(); }
    else if (moved && tool === 'ai' && which === 'front') redraw(boxOf(start, cur));
  });
  cv.addEventListener('pointercancel', () => { start = null; pts = null; redraw(); });
  cv.addEventListener('pointerup', e => {
    if (!start) return; const end = toImg(e), a = start; start = null;
    if (pts) { // apply a paint / erase stroke
      const stroke = strokeMask(cv, pts, brushRadius(cv)); pts = null;
      const m = currentMask(which);
      const v = tool === 'paint' ? 1 : 0;
      for (let i = 0; i < m.length; i++) if (stroke[i]) m[i] = v;
      snapshot(which); sel[which].mask = m;
      return runSegmentation(tool === 'paint' ? 'Painted.' : 'Erased.');
    }
    if (tool === 'ai') {
      if (moved && which === 'front') { // box: look only inside it
        const b = boxOf(a, end);
        if (b.x1 - b.x0 < 30 || b.y1 - b.y0 < 15) return redraw();
        snapshot(which);
        state.roi = b; state.pick = null; state.seeds = [null, null];
        if (sel.front.mask) { // keep only the selected parts inside the box
          const m = sel.front.mask.slice(), w = cv.width;
          for (let i = 0; i < m.length; i++) { const x = i % w, y = (i / w) | 0; if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) m[i] = 0; }
          sel.front.mask = m;
        }
        return runSegmentation('Looking only inside the box. Tap the sunglasses to select them with the AI.');
      }
      if (!moved) aiSelect(which, end[0], end[1]);
      return;
    }
    if (tool === 'lens') {
      const s = seg();
      if (which !== 'front' || !s) return status('Lens markers go on the front photo, on the selected sunglasses.', true);
      const [x, y] = end, i = y * s.w + x;
      if (!s.filled[i]) return status('Tap inside a lens of the selected sunglasses.', true);
      snapshot('front');
      const side = x < (s.box.x0 + s.box.x1) / 2 ? 0 : 1;
      state.seeds = state.seeds.slice(); state.seeds[side] = [x, y];
      if (!state.seeds[1 - side]) state.seeds[1 - side] = s.seeds[1 - side];
      runSegmentation('Lens marker moved.');
    }
  });
}
attachTools($('cvFront'), 'front');
attachTools($('cvSide'), 'side');

// Make offline use complete: fetch the AI files into the offline cache in the background.
window.addEventListener('load', () => setTimeout(async () => {
  if (!('caches' in window) || !navigator.serviceWorker?.controller) return;
  for (const u of ['vendor/mediapipe/tasks-vision/wasm/vision_wasm_internal.js', 'vendor/mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm', 'vendor/models/magic_touch.tflite']) {
    try { if (!(await caches.match(u, { ignoreSearch: true }))) await fetch(u); } catch (e) { /* offline: try again next time */ }
  }
}, 4000));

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
    symmetric: $('symmetric').checked,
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
document.querySelectorAll('#sizeShape input, #materials input').forEach(el =>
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
window.app = { state, sel, listing, importListing, viewer, tryon, build, runSegmentation, showTab, setFront, setSide, setTool, aiSelect };
