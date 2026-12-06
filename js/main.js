// Shade Scanner: 1 · paste a link  →  2 · adjust the 3D pair  →  3 · try them on.
import { imageToCanvas, imageRegionToCanvas, zoomRegion, wrapFromSideDepth, extractAlpha, straighten, segmentFront, segmentSide, buildModel, viewScores, frameWidthFromLenses } from './scanner.js';
import { fetchListing, downloadImage, parseMeasurements, estimateFrameWidth, MATERIAL_THICKNESS, ListingBlocked } from './listing.js';
import { demoListing } from './demo.js';
import { Viewer } from './viewer.js';
import { TryOn, modelInfo } from './tryon.js';
import { analyseFit } from './fit.js';
import { Learner, VARIANTS, variantById, describe } from './learn.js';
import { snapshot } from './snapshot.js';

const $ = id => document.getElementById(id);
const isPhone = matchMedia('(max-width: 860px), (pointer: coarse)').matches;
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const state = {
  title: '', photos: [], front: null, side: null, frontSeg: null, sideSeg: null,
  sizes: {}, extras: {}, listed: { width: 140, arm: 145 }, width: 140, arm: 145, model: null,
  variant: 'standard', feat: null, rated: null, source: 'link', sizesFrom: 'listing',
  wrap: 9, wrapWhy: 'default', wrapTouched: false, ratedRec: null,
};
const learner = new Learner();
learner.loadBuiltIn();
class UserError extends Error {}

/* ---------- toast messages ---------- */
let toastTimer = 0;
function toast(msg, err = false) {
  const t = $('toast'); t.textContent = msg; t.classList.toggle('err', !!err); t.hidden = false;
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, err ? 7000 : 3800);
}

/* ---------- pages ---------- */
const PAGES = ['link', 'adjust', 'try'];
let viewer = null, tryon = null;
function route() { const h = location.hash.replace(/^#\/?/, ''); return PAGES.includes(h) ? h : 'link'; }
function go(name, push = true) {
  if (name !== 'link' && !state.model) name = 'link';
  PAGES.forEach(p => { $('page-' + p).hidden = p !== name; });
  document.querySelectorAll('.step').forEach(b => {
    const i = PAGES.indexOf(b.dataset.go), cur = PAGES.indexOf(name);
    b.classList.toggle('active', i === cur); b.classList.toggle('done', i < cur);
    b.disabled = i > 0 && !state.model;
  });
  if (name !== 'try' && tryon) tryon.stopCamera();
  if (name === 'adjust') ensureViewer();
  if (name === 'try') ensureTryOn();
  const hash = name === 'link' ? '#/' : '#/' + name;
  if (push && location.hash !== hash) history.pushState(null, '', hash);
  window.scrollTo(0, 0);
}
document.querySelectorAll('.step').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
addEventListener('popstate', () => go(route(), false));

function ensureViewer() {
  if (!viewer) { viewer = new Viewer($('viewer'), { transparent: true, grid: false }); if (state.model) viewer.setModel(state.model); }
  return viewer;
}
function ensureTryOn() {
  if (!tryon) {
    tryon = new TryOn({ stage: $('stage'), video: $('video'), image: $('photo'), onStatus: (m, quiet) => { if (quiet !== 'quiet') toast(m); }, onFit: (m, info) => renderFit(m, info) });
    if (state.model) tryon.setModel(state.model);
  }
  return tryon;
}

/* ---------- 1 · link ---------- */
const STEPS = ['read', 'photos', 'measure', 'build'];
function showLoading(on, fromPhotos = false) {
  $('heroForm').hidden = on; $('loading').hidden = !on;
  if (!on) return;
  document.querySelectorAll('.checklist li').forEach(li => { li.className = ''; });
  document.querySelector('.checklist li[data-s="read"]').hidden = fromPhotos;
  document.querySelector('.checklist li[data-s="photos"]').textContent = fromPhotos ? 'Looking at your photos' : 'Finding the best photos';
  $('loadingTitle').textContent = fromPhotos ? 'Building your sunglasses…' : 'Getting your sunglasses…';
}
function check(step, how) {
  document.querySelector(`.checklist li[data-s="${step}"]`).className = how;
  if (how === 'ok' || how === 'now') STEPS.slice(0, STEPS.indexOf(step)).forEach(s => { document.querySelector(`.checklist li[data-s="${s}"]`).className = 'ok'; });
}
function showError(msg, offerPhotos = false) {
  showLoading(false);
  const el = $('linkError');
  el.innerHTML = '';
  el.append(msg);
  if (offerPhotos) {
    const p = document.createElement('div'); p.style.marginTop = '8px';
    const own = state.source === 'photos';
    const b = document.createElement('button'); b.className = 'link-btn'; b.textContent = own ? 'Choose other photos' : 'Or upload the shop\'s product photo instead';
    b.onclick = () => pickPhotos(!own);
    p.append(b); el.append(p);
  }
  el.hidden = false;
}

function findLink(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+|(?:www\.)[^\s<>"']+\.[a-z]{2,}[^\s<>"']*/i);
  return m ? m[0].replace(/[),.;!?]+$/, '') : null;
}

$('linkForm').addEventListener('submit', e => {
  e.preventDefault();
  const raw = $('listingUrl').value.trim();
  if (!raw) { $('listingUrl').focus(); return toast('Paste the link to the sunglasses first.'); }
  const url = findLink(raw) || (/^[\w-]+(\.[\w-]+)+\//.test(raw) ? raw : null);
  if (!url) return showError('That doesn\'t look like a link. Copy the address of the sunglasses\' page in the shop and paste it here.');
  $('listingUrl').blur();
  importLink(url);
});
$('btnPasteLink').onclick = async () => {
  try {
    const t = await navigator.clipboard.readText();
    const url = findLink(t);
    if (!url) return toast('There\'s no link on the clipboard. Copy the sunglasses\' page address in the shop first.', true);
    $('listingUrl').value = url;
    importLink(url);
  } catch {
    $('listingUrl').focus();
    toast('Touch and hold the box, then tap Paste.');
  }
};
$('btnExample').onclick = async e => {
  e.preventDefault();
  $('linkError').hidden = true; showLoading(true); check('read', 'now'); await sleep(250);
  const d = demoListing();
  state.title = d.title; readSizes(d.text); state.source = 'example'; state.sizesFrom = 'listing';
  check('photos', 'now'); await nextFrame();
  state.photos = [];
  for (const c of d.images) { addPhoto(c); await nextFrame(); }
  finish().catch(failed);
};
/* ---------- 1b · or upload photos (button, drag and drop, or paste) ---------- */
// keepListing: the photos stand in for a listing that was read but whose photos couldn't be
// downloaded, so its name and sizes are kept. Otherwise it's a fresh pair.
let keepListing = false;
function pickPhotos(keep = false) { keepListing = keep; $('filePhotos').click(); }
$('btnUpload').onclick = () => pickPhotos(false);
$('filePhotos').addEventListener('change', e => {
  const files = [...e.target.files]; e.target.value = '';
  importFiles(files, keepListing); keepListing = false;
});
async function importFiles(files, keep = false) {
  files = files.filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|avif|heic|heif)$/i.test(f.name || '')).slice(0, 10);
  if (!files.length) return toast('Those aren\'t photos. Choose photos of the sunglasses.', true);
  $('linkError').hidden = true; showLoading(true, true); check('photos', 'now');
  if (!keep) { state.title = 'Your sunglasses'; readSizes(''); state.sizesFrom = 'none'; }
  state.source = 'photos';
  state.photos = [];
  for (const f of files) {
    try { const img = new Image(); img.src = URL.createObjectURL(f); await img.decode(); addPhoto(img); } catch { /* not an image this browser can open */ }
    await nextFrame();
  }
  if (!state.photos.length) return failed(new UserError('Those photos couldn\'t be opened. Try JPEG or PNG photos.'));
  if (!state.title) state.title = 'Your sunglasses';
  finish().catch(failed);
}
// drop photos anywhere on the first page
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
const canDrop = () => route() === 'link' && $('loading').hidden;
window.addEventListener('dragenter', e => { if (!hasFiles(e) || !canDrop()) return; e.preventDefault(); dragDepth++; $('dropVeil').hidden = false; });
window.addEventListener('dragover', e => { if (hasFiles(e) && canDrop()) e.preventDefault(); });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('dropVeil').hidden = true; } });
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('dropVeil').hidden = true;
  if (canDrop()) importFiles([...e.dataTransfer.files]);
});
// paste a copied photo
window.addEventListener('paste', e => {
  if (!canDrop()) return;
  const files = [...(e.clipboardData?.files || [])].filter(f => /^image\//.test(f.type));
  if (!files.length) return;
  e.preventDefault(); importFiles(files);
});

function readSizes(text) {
  const m = parseMeasurements(text);
  state.sizes = { lensWidth: m.lensWidth, bridge: m.bridge, temple: m.temple, lensHeight: m.lensHeight, frameWidth: m.frameWidth };
  const t = String(text || '');
  state.extras = {
    material: m.material, mirror: m.mirror, shape: m.shape, frameColour: m.frameColour || '',
    clearHint: /clear|transparent|crystal|translucent/i.test(m.frameColour || '') || /\b(clear|transparent|crystal)\s+(acetate|frame|plastic)/i.test(t),
    style: /rimless|frameless/i.test(t) ? 'rimless' : /half[- ]?rim|semi[- ]?rimless/i.test(t) ? 'half-rim' : '',
    wrapHint: /\bwrap[- ]?(?:around|frame|style|sunglasses|fit|lens)|\bhigh[- ]wrap\b|\bshield\b|\bbase[- ]?(?:curve[- ]?)?[89]\b|\b[89][- ]base\b/i.test(t),
  };
}

async function pool(list, n, fn) {
  const out = new Array(list.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (k < list.length) { const i = k++; out[i] = await fn(list[i], i); } }));
  return out;
}

// Check each product photo: is it the straight front view, or a side view (for the arms)?
function addPhoto(img) {
  const small = imageToCanvas(img, 480);
  const scores = viewScores(small);
  const t = imageToCanvas(small, 200);
  state.photos.push({ img, scores, thumb: t.toDataURL('image/jpeg', 0.8) });
}

async function importLink(url) {
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  $('linkError').hidden = true;
  // forget the previous pair (if this page can't be read, uploaded photos start from scratch)
  state.source = 'link'; state.title = ''; readSizes(''); state.sizesFrom = 'none';
  showLoading(true); check('read', 'now');
  try {
    const info = await fetchListing(url);
    state.title = info.title || 'Your sunglasses';
    readSizes(info.text); state.sizesFrom = 'listing';
    check('photos', 'now');
    const urls = info.images.slice(0, 10);
    if (!urls.length) throw new UserError('We couldn\'t find any product photos on that page. Is it the page for one pair of sunglasses?');
    const imgs = await pool(urls, 3, u => downloadImage(u).catch(() => null));
    state.photos = [];
    for (const img of imgs) {
      if (!img || Math.min(img.naturalWidth, img.naturalHeight) < 150) continue;
      addPhoto(img); await nextFrame();
    }
    if (!state.photos.length) throw new UserError('We couldn\'t download that shop\'s photos.');
    await finish();
  } catch (e) { failed(e); }
}
function failed(e) {
  console.warn(e);
  if (e instanceof ListingBlocked) showError('We couldn\'t open that page. The shop may block apps from reading it, or the connection failed. Try again, or try the same sunglasses on another shop\'s site.', true);
  else if (e instanceof UserError) showError(e.message, true);
  else showError('Something went wrong: ' + e.message, true);
}

function segmentPhoto(photo, variant = 'standard') {
  let canvas = photo.crop ? imageRegionToCanvas(photo.img, photo.crop, 1000) : imageToCanvas(photo.img, 1000);
  let alpha = extractAlpha(canvas); // product photos with a transparent background
  if (alpha) { const r = straighten(canvas, alpha); if (r) { canvas = r.canvas; alpha = r.mask; } }
  const hints = {};
  if (state.extras.clearHint) hints.clearFrame = true;
  if (state.extras.style === 'rimless') hints.rim = 3;
  return segmentFront(canvas, { maskOverride: alpha, ...hints, ...variantById(variant).opts });
}
// Scan the front photo the standard way, then the way that worked best for similar photos rated before.
function scanFront(photo) {
  let seg = segmentPhoto(photo);
  if (!photo.crop) { // the pair is small in the picture (a screenshot, a wide shot): look again, closer
    const r = zoomRegion(seg, photo.img);
    if (r) {
      photo.crop = r;
      let near = null; try { near = segmentPhoto(photo); } catch { /* keep the first look */ }
      if (near && (near.stats?.shape ?? 1) >= (seg.stats?.shape ?? 1) * 0.8) { seg = near; photo.thumb = imageRegionToCanvas(photo.img, r, 200).toDataURL('image/jpeg', 0.8); }
      else photo.crop = null;
    }
  }
  const feat = describe(seg, state.extras);
  const pick = learner.choose(feat);
  let out = { seg, variant: 'standard', feat };
  if (pick.id !== 'standard') { try { out = { seg: segmentPhoto(photo, pick.id), variant: pick.id, feat }; } catch { /* keep the standard scan */ } }
  return out;
}
function useScan(photo, r) { state.front = photo; state.frontSeg = r.seg; state.variant = r.variant; state.feat = r.feat; state.rated = null; state.ratedRec = null; }
function segmentArm(photo) {
  const c = imageToCanvas(photo.img, 1200);
  return segmentSide(c, { maskOverride: extractAlpha(c) });
}

async function finish() {
  check('measure', 'now'); await nextFrame();
  // the clearest straight-on photo becomes the front; a long side-on shot (if any) shapes the arms
  const byFront = state.photos.slice().sort((a, b) => b.scores.front - a.scores.front);
  state.front = null; state.frontSeg = null; state.variant = 'standard';
  // A scan that doesn't come out pair-shaped (two lenses side by side) is probably not a straight
  // front view, or not sunglasses at all: try the next photo first.
  let fallback = null;
  for (const p of byFront.slice(0, 3)) {
    if (p.scores.front < 0.05 && state.photos.length > 1) break;
    let r; try { r = scanFront(p); } catch { continue; }
    if ((r.seg.stats?.shape ?? 1) >= 0.12) { useScan(p, r); break; }
    fallback = fallback || [p, r];
  }
  if (!state.front && fallback && state.source !== 'photos') useScan(...fallback);
  if (!state.front) throw new UserError(state.source === 'photos'
    ? 'We couldn\'t find the sunglasses in those photos. Use a photo taken straight from the front, with the whole pair on a plain, light background.'
    : 'None of the photos shows the sunglasses straight from the front, so we can\'t build them. Try another shop\'s listing for the same pair.');
  const sideCand = state.photos.filter(p => p !== state.front).sort((a, b) => b.scores.side - a.scores.side)[0];
  state.side = null; state.sideSeg = null;
  if (sideCand && sideCand.scores.side >= 0.3) { try { state.sideSeg = segmentArm(sideCand); state.side = sideCand; } catch { /* arms are generated */ } }
  measure();
  estimateWrap();
  check('build', 'now'); await nextFrame();
  build();
  check('build', 'ok'); await sleep(450);
  showLoading(false);
  showPair();
  go('adjust');
}

// Real size: the listed frame width, or measured on the photo from the listed lens width + bridge.
function measure() {
  const s = state.sizes;
  let width = s.frameWidth || null;
  if (!width && s.lensWidth && s.bridge) width = frameWidthFromLenses(state.frontSeg, s.lensWidth, s.bridge) || estimateFrameWidth(s);
  state.listed = { width: Math.round(width || 140), arm: Math.round(s.temple || 145) };
  state.width = state.listed.width; state.arm = state.listed.arm;
}

// How far the frame curves back around the face (mm from the middle of the front to its ends).
// Best: measured on a side photo of the whole pair. Otherwise from what was learned on similar
// photos, the listing's words, and the frame's proportions (sports wraps are long and narrow).
function estimateWrap() {
  state.wrapTouched = false;
  const seg = state.frontSeg, b = seg.box, mmPerPx = state.width / b.w;
  let mm = 9, why = 'default';
  const fb = state.sideSeg && state.sideSeg.front;
  if (fb && fb.heightPx > 0) {
    mm = wrapFromSideDepth(fb.depthPx * (b.h * mmPerPx) / fb.heightPx); why = 'side';
  } else {
    const learned = state.feat && learner.wrapFor(state.feat);
    if (learned != null) { mm = learned; why = 'learned'; }
    else {
      const aspect = b.w / b.h;
      if (state.extras.wrapHint) { mm = 24; why = 'listing'; }
      if (aspect > 3.5) { mm += Math.min(14, (aspect - 3.5) * 28); why = why === 'default' ? 'shape' : why; }
      if ((seg.stats?.armsCut || 0) > 0.002) mm += 5; // arms showing past the corners: the ends turn back
    }
  }
  state.wrap = Math.round(Math.max(2, Math.min(40, mm)));
  state.wrapWhy = why;
}
const wrapWord = mm => mm < 6 ? 'Flat' : mm < 13 ? 'Slight curve' : mm < 21 ? 'Curved' : 'Wraparound';

/* ---------- 2 · adjust ---------- */
function params() {
  const th = MATERIAL_THICKNESS[state.extras.material] || [4.5, 3];
  const metal = state.extras.material === 'metal' || state.extras.material === 'titanium';
  return {
    frameWidthMm: state.width, templeLengthMm: state.arm, thicknessMm: th[0], templeThicknessMm: th[1],
    wrapMm: state.wrap, lensBulgeMm: 3 + Math.max(0, state.wrap - 12) * 0.15, lensOpacity: 0.85, lensMirror: state.extras.mirror ? 0.6 : 0, frameGloss: metal ? 0.85 : 0.6,
    gridRes: isPhone ? 260 : 320, lensUsePhoto: true, symmetric: true,
  };
}
function build() {
  const g = buildModel(state.frontSeg, state.sideSeg, params());
  const old = state.model;
  state.model = g;
  if (viewer) viewer.setModel(g);
  if (tryon) tryon.setModel(g);
  disposeModel(old); // free the previous version (sliders rebuild the model often)
}
function showPair() {
  $('pairTitle').textContent = state.title || 'Your sunglasses';
  $('pairThumb').src = state.front ? state.front.thumb : '';
  const s = state.sizes, mine = state.sizesFrom === 'you';
  $('pairSizes').textContent = s.lensWidth
    ? `${mine ? 'Size' : 'Listed size'} ${s.lensWidth}${s.bridge ? '□' + s.bridge : ''}${s.temple ? ' ' + s.temple : ''}${state.extras.material ? ' · ' + state.extras.material : ''}`
    : s.frameWidth ? `Listed width ${s.frameWidth} mm`
    : state.source === 'photos' ? 'Your photos' : 'No sizes in the listing';
  const noSize = !s.lensWidth && !s.frameWidth;
  $('sizeForm').hidden = !(noSize || mine);
  if (noSize) $('sizeInput').value = '';
  $('btnResetSize').textContent = noSize ? 'Reset the width' : mine ? 'Reset to the size you typed' : 'Reset to the listing\'s size';
  setSliders();
  const th = $('thumbs'); th.innerHTML = '';
  state.photos.forEach(p => {
    const b = document.createElement('button'); b.className = p === state.front ? 'on' : '';
    b.innerHTML = '<img alt="">'; b.querySelector('img').src = p.thumb;
    b.onclick = () => useAsFront(p);
    th.appendChild(b);
  });
  $('otherPhoto').hidden = state.photos.length < 2;
  showRating();
}

/* ---------- "does it look right?" → the scanner learns ---------- */
let altJob = 0;
function showRating() {
  altJob++;
  $('alts').hidden = true; $('altGrid').innerHTML = '';
  const r = state.rated;
  $('rate').classList.toggle('done', !!r);
  $('btnGood').disabled = $('btnBad').disabled = !!r;
  $('btnGood').classList.toggle('on', r === 'good'); $('btnBad').classList.toggle('on', r === 'bad');
  $('rateQ').textContent = r ? 'Thanks, noted.' : 'Does the 3D pair look right?';
  const v = variantById(state.variant);
  $('learnNote').hidden = state.variant === 'standard';
  $('learnNote').textContent = `Scanned for “${v.label.toLowerCase()}”, from your earlier ratings of similar photos.`;
}
$('btnGood').onclick = () => {
  if (!state.feat || state.rated) return;
  state.ratedRec = upsertRating([state.variant], []);
  state.rated = 'good'; showRating();
};
$('btnBad').onclick = async () => {
  if (!state.feat || state.rated) return;
  const job = ++altJob, photo = state.front, from = state.variant, base = state.frontSeg;
  $('btnBad').classList.add('on'); $('btnGood').disabled = $('btnBad').disabled = true;
  $('alts').hidden = false; const grid = $('altGrid'); grid.innerHTML = '';
  const shown = [];
  const slots = VARIANTS.filter(v => v.id !== from).map(v => {
    const b = document.createElement('button'); b.className = 'alt wait'; b.innerHTML = `<span>${v.label}</span>`;
    grid.appendChild(b); return { v, b };
  });
  for (const { v, b } of slots) {
    await nextFrame(); if (job !== altJob) return;
    let seg = null;
    try { seg = segmentPhoto(photo, v.id); } catch { /* this way finds nothing */ }
    if (!seg || sameScan(seg, base) || shown.some(x => sameScan(seg, x.seg))) { b.remove(); continue; }
    let g = null;
    try { g = buildModel(seg, state.sideSeg, { ...params(), gridRes: 150 }); b.querySelector('span').insertAdjacentHTML('beforebegin', `<img alt="" src="${snapshot(g, { width: 320, height: 180 })}">`); }
    catch { b.remove(); continue; } finally { disposeModel(g); }
    b.classList.remove('wait'); shown.push({ v, seg });
    b.onclick = () => {
      state.ratedRec = upsertRating([v.id], [from]);
      state.frontSeg = seg; state.variant = v.id; state.rated = 'bad';
      build(); showRating();
      toast('Thanks! Similar photos will be scanned this way from now on.');
    };
  }
  if (job !== altJob) return;
  if (!shown.length) { grid.innerHTML = '<p class="muted" style="grid-column:1/-1;font-size:13.5px">There\'s no other way to read this photo. Try a different photo below, or another shop\'s listing.</p>'; }
};
$('btnNone').onclick = () => {
  if (!state.feat) return;
  const tried = [...$('altGrid').querySelectorAll('.alt:not(.wait)')].length ? VARIANTS.map(v => v.id) : [state.variant];
  state.ratedRec = upsertRating([], tried);
  state.rated = 'bad'; showRating();
  if (state.photos.length > 1) $('otherPhoto').open = true;
  toast('Thanks. Try a different photo below, or the same pair on another shop\'s site.');
};
// One record per pair: a rating made after setting the curve joins that record.
function upsertRating(good, bad) {
  const extra = { src: 'app', ...(state.wrapTouched ? { wrap: state.wrap } : {}) };
  if (state.ratedRec) { learner.update(state.ratedRec, good, bad); if (state.wrapTouched) learner.setWrap(state.ratedRec, state.wrap); return state.ratedRec; }
  return learner.add(state.feat, good, bad, extra);
}
// Two scans that came out (almost) the same: no point showing both.
function sameScan(a, b) {
  if (!a || !b || a.w !== b.w || a.h !== b.h) return false;
  let diff = 0, n = 0;
  for (let i = 0; i < a.filled.length; i += 7) { if (a.filled[i] || b.filled[i]) { n++; if (a.filled[i] !== b.filled[i] || a.lens[i] !== b.lens[i]) diff++; } }
  return n > 0 && diff / n < 0.02;
}
function disposeModel(g) {
  g?.traverse(o => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    for (const m of [].concat(o.material)) { m.map?.dispose(); m.dispose(); }
  });
}
function setSliders() {
  $('adjWidth').value = state.width; $('adjArm').value = state.arm; $('adjCurve').value = state.wrap;
  $('outWidth').textContent = state.width + ' mm'; $('outArm').textContent = state.arm + ' mm';
  $('outCurve').textContent = wrapWord(state.wrap);
  $('curveNote').textContent = { side: 'Measured on the side photo', learned: 'From your earlier corrections to similar pairs', listing: 'The listing says it wraps around', shape: 'Looks like a sports wrap: drag to match the photos' }[state.wrapWhy] || 'From flat to wraparound';
}
let rebuildTimer = 0;
function rebuildSoon() { clearTimeout(rebuildTimer); rebuildTimer = setTimeout(() => { try { build(); } catch (e) { toast('Couldn\'t update the model: ' + e.message, true); } }, 180); }
$('adjWidth').addEventListener('input', e => { state.width = +e.target.value; $('outWidth').textContent = state.width + ' mm'; rebuildSoon(); });
$('adjArm').addEventListener('input', e => { state.arm = +e.target.value; $('outArm').textContent = state.arm + ' mm'; rebuildSoon(); });
$('adjCurve').addEventListener('input', e => {
  state.wrap = +e.target.value; state.wrapTouched = true; state.wrapWhy = 'you';
  $('outCurve').textContent = wrapWord(state.wrap); $('curveNote').textContent = 'Set by you';
  rebuildSoon();
});
// A curve you set is remembered with the photo's description, for similar pairs next time.
$('adjCurve').addEventListener('change', () => {
  if (!state.feat) return;
  if (state.ratedRec) learner.setWrap(state.ratedRec, state.wrap);
  else state.ratedRec = learner.add(state.feat, [], [], { src: 'app', wrap: state.wrap });
});
// "52 18 145" from inside the arm: lens width, bridge, arm length
$('sizeForm').addEventListener('submit', e => {
  e.preventDefault();
  const raw = $('sizeInput').value.trim();
  const m = parseMeasurements(raw.replace(/^\s*(\d{2})\D+(\d{2})\s*$/, '$1□$2'));
  if (!m.lensWidth || !m.bridge) return toast('Type the numbers printed inside the arm, like 52 18 145 (lens width, bridge, arm length).', true);
  state.sizes = { ...state.sizes, lensWidth: m.lensWidth, bridge: m.bridge, temple: m.temple || state.sizes.temple, frameWidth: null };
  state.sizesFrom = 'you';
  $('sizeInput').value = `${m.lensWidth} ${m.bridge}${m.temple ? ' ' + m.temple : ''}`;
  $('sizeInput').blur();
  measure(); if (!state.wrapTouched) estimateWrap(); build(); showPair();
  toast(`Set to true size: ${state.width} mm across the front.`);
});
$('btnResetSize').onclick = () => { state.width = state.listed.width; state.arm = state.listed.arm; setSliders(); rebuildSoon(); };
$('btnToTry').onclick = () => go('try');
function useAsFront(p) {
  try {
    useScan(p, scanFront(p));
    measure(); if (!state.wrapTouched) estimateWrap(); build(); showPair();
    toast('Rebuilt from that photo.');
  } catch { toast('We couldn\'t find the sunglasses in that photo.', true); }
}

/* ---------- 3 · try on ---------- */
async function startCam() {
  const t = ensureTryOn();
  try { $('stageEmpty').hidden = true; await t.startCamera(); }
  catch (e) { console.error(e); $('stageEmpty').hidden = false; toast('Couldn\'t start the camera. Allow camera access for this site and try again.', true); }
}
$('btnCam').onclick = startCam; $('btnCam2').onclick = startCam;
$('btnSelfie').onclick = () => $('fileSelfie').click(); $('btnSelfie2').onclick = () => $('fileSelfie').click();
$('fileSelfie').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const t = ensureTryOn();
  try {
    const img = new Image(); img.src = URL.createObjectURL(f); await img.decode();
    $('stageEmpty').hidden = true; toast('Finding your face…'); await t.usePhoto(img);
  } catch (err) { console.error(err); toast('Couldn\'t open that photo.', true); }
});
$('btnSnap').onclick = () => { if (!tryon || !tryon.source) return toast('Start your camera or use a photo first.'); saveFile(tryon.snapshot(), 'try-on.png'); };
document.querySelectorAll('.fine input[type=range]').forEach(r => {
  const out = r.parentElement.querySelector('output');
  const show = () => { out.textContent = r.id === 'tSize' ? Math.round(r.value * 100) + '%' : (r.value > 0 ? '+' : '') + r.value + ' mm'; };
  r.addEventListener('input', () => { show(); ensureTryOn().settings[r.id === 'tSize' ? 'size' : 'offsetY'] = parseFloat(r.value); });
  show();
});

const ICON = { great: '✔', good: '✔', ok: '•', bold: '◆', poor: '✖' };
function renderFit(m, info) {
  const r = analyseFit(m, info || modelInfo(state.model));
  if (!r.shape) return;
  const f = v => (v == null ? '–' : v.toFixed(0));
  let html = '<h3>Do they suit me?</h3>';
  if (r.overall) html += `<div class="verdict ${r.overall[0]}">${r.overall[1]}</div>`;
  html += `<p class="meas">Your face: ${r.shape.toLowerCase()} · ${f(m.templeWidth)} mm wide${m.calibrated ? '' : ' (estimated)'}</p>`;
  html += r.checks.map(c => `<div class="check ${c.level}"><i>${ICON[c.level]}</i><div><b>${c.name}:</b> ${c.text}</div></div>`).join('');
  $('fitCard').innerHTML = html;
}

/* ---------- saving ---------- */
async function saveFile(dataUrl, name) {
  const blob = await (await fetch(dataUrl)).blob();
  const file = new File([blob], name, { type: blob.type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* ---------- install as an app + offline + share-to-app ---------- */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // When a new version has just been stored, show it straight away unless someone is mid-way
  // through (building a pair, adjusting, trying on): then it appears next time the app opens.
  const hadOld = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadOld && route() === 'link' && $('loading').hidden && !state.model) location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(e => console.warn('Offline mode unavailable:', e));
}
(() => {
  const bar = $('installBar'), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone || localStorage.getItem('installDismissed')) return;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let deferred = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('installText').textContent = 'Install Shade Scanner as an app.'; $('btnInstall').hidden = false; bar.hidden = false; });
  $('btnInstall').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; bar.hidden = true; };
  if (isIOS) { $('installText').innerHTML = 'Add to your home screen: tap <b>Share</b> → <b>Add to Home Screen</b>.'; bar.hidden = false; }
  $('btnInstallClose').onclick = () => { bar.hidden = true; localStorage.setItem('installDismissed', '1'); };
})();

// Opened by sharing a shop page to the app (Android), or with ?url=…
(() => {
  const q = new URLSearchParams(location.search);
  const link = findLink([q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' '));
  if (location.search) history.replaceState(null, '', location.pathname);
  go('link', false);
  if (link) { $('listingUrl').value = link; importLink(link); }
})();

window.app = { state, go, importLink, learner, get viewer() { return viewer; }, get tryon() { return tryon; } };
