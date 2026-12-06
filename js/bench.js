// Training bench: scan lots of photos, rate each 3D result, and the scanner learns from it.
// Runs entirely in the browser; the photos are never uploaded.
import { imageToCanvas, imageRegionToCanvas, zoomRegion, extractAlpha, straighten, segmentFront, buildModel } from './scanner.js';
import { Learner, VARIANTS, variantById, describe } from './learn.js';
import { snapshot } from './snapshot.js';

const $ = id => document.getElementById(id);
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const learner = new Learner();
const items = [];        // one per photo
const queue = [];        // waiting to be scanned
const noneThumbs = {};   // record id -> small photo, for "none of these are right" (goes into the export)
let busy = false, firstGood = 0, firstRated = 0;

let toastTimer = 0;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500); }

/* ---------- adding photos ---------- */
function addFiles(list) {
  const files = [...list].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|avif)$/i.test(f.name));
  if (!files.length) return toast('No photos found there.');
  for (const file of files) {
    const it = { file, name: file.webkitRelativePath || file.name, state: 'queued' };
    it.el = card(it); $('cards').appendChild(it.el);
    items.push(it); queue.push(it);
  }
  updateStats(); run();
}
$('btnFiles').onclick = () => $('files').click();
$('btnFolder').onclick = () => $('folder').click();
$('files').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('folder').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
const drop = $('drop');
for (const ev of ['dragenter', 'dragover']) addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) addEventListener(ev, e => { e.preventDefault(); if (ev === 'drop' || e.target === drop) drop.classList.remove('over'); });
addEventListener('drop', async e => {
  const files = [];
  const entries = [...(e.dataTransfer.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (entries.length) { for (const en of entries) await walk(en, files); } else files.push(...e.dataTransfer.files);
  addFiles(files);
});
// folders dropped in: read every file inside
function walk(entry, out) {
  return new Promise(res => {
    if (entry.isFile) entry.file(f => { out.push(f); res(); }, () => res());
    else if (entry.isDirectory) {
      const rd = entry.createReader(), all = [];
      const more = () => rd.readEntries(async ents => { if (!ents.length) { for (const en of all) await walk(en, out); res(); } else { all.push(...ents); more(); } }, () => res());
      more();
    } else res();
  });
}

/* ---------- scanning ---------- */
// crop: the part of the photo to look at (when the pair is small in it, e.g. a screenshot)
async function loadCanvas(file, crop = null) {
  const url = URL.createObjectURL(file);
  try { const img = new Image(); img.src = url; await img.decode(); return { canvas: crop ? imageRegionToCanvas(img, crop, 1000) : imageToCanvas(img, 1000), img }; }
  finally { URL.revokeObjectURL(url); }
}
function scan(canvas, variant) {
  const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
  c.getContext('2d', { willReadFrequently: true }).drawImage(canvas, 0, 0);
  let cv = c, alpha = extractAlpha(cv);
  if (alpha) { const r = straighten(cv, alpha); if (r) { cv = r.canvas; alpha = r.mask; } }
  return segmentFront(cv, { maskOverride: alpha, ...variantById(variant).opts });
}
function render(seg) {
  const g = buildModel(seg, null, { frameWidthMm: 140, templeLengthMm: 145, gridRes: 170 });
  try { return snapshot(g, { width: 420, height: 260 }); }
  finally { g.traverse(o => { if (o.isMesh) { o.geometry.dispose(); for (const m of [].concat(o.material)) { m.map?.dispose(); m.dispose(); } } }); }
}
function same(a, b) {
  if (!a || !b || a.w !== b.w || a.h !== b.h) return false;
  let diff = 0, n = 0;
  for (let i = 0; i < a.filled.length; i += 7) if (a.filled[i] || b.filled[i]) { n++; if (a.filled[i] !== b.filled[i] || a.lens[i] !== b.lens[i]) diff++; }
  return n > 0 && diff / n < 0.02;
}

async function run() {
  if (busy) return; busy = true;
  while (queue.length) {
    const it = queue.shift();
    $('queueNote').textContent = `Scanning ${items.length - queue.length} of ${items.length}…`;
    it.state = 'scanning'; refresh(it); await nextFrame();
    try {
      let { canvas, img } = await loadCanvas(it.file);
      let std = scan(canvas, 'standard');
      const z = zoomRegion(std, img); // small in the picture: look again, closer
      if (z) {
        try {
          const c2 = imageRegionToCanvas(img, z, 1000), s2 = scan(c2, 'standard');
          if ((s2.stats?.shape ?? 1) >= (std.stats?.shape ?? 1) * 0.8) { std = s2; canvas = c2; it.crop = z; }
        } catch { /* keep the first look */ }
      }
      const tc = imageToCanvas(canvas, 260), flat = document.createElement('canvas'); flat.width = tc.width; flat.height = tc.height;
      const fx = flat.getContext('2d'); fx.fillStyle = '#fff'; fx.fillRect(0, 0, flat.width, flat.height); fx.drawImage(tc, 0, 0); // cut-outs: white, not black
      it.thumb = flat.toDataURL('image/jpeg', 0.75);
      it.feat = describe(std, {});
      const pick = learner.choose(it.feat);
      it.variant = pick.id; it.learned = pick.id !== 'standard';
      it.seg = it.learned ? (() => { try { return scan(canvas, pick.id); } catch { it.variant = 'standard'; it.learned = false; return std; } })() : std;
      await nextFrame();
      it.render = render(it.seg);
      it.segs = { [it.variant]: it.seg };
      it.state = 'ready';
    } catch (e) { console.warn(it.name, e); it.state = 'failed'; it.error = /find the sunglasses/i.test(e.message) ? 'No sunglasses found in this photo' : e.message; }
    refresh(it); pickCurrent(); updateStats();
    await nextFrame();
  }
  $('queueNote').textContent = items.length ? 'All photos scanned.' : '';
  busy = false;
}

/* ---------- cards ---------- */
function card(it) {
  const el = document.createElement('article'); el.className = 'card';
  el.innerHTML = `<div class="pics"><div class="wait">Waiting…</div><div class="wait"></div></div>
    <div class="foot"><span class="name"></span><span class="tag" hidden></span><span class="verdict" hidden></span>
      <button class="link-btn undo" hidden>undo</button>
      <div class="rate-btns"><button class="rate-btn good" title="Looks right (G)">👍</button><button class="rate-btn bad" title="Doesn't look right (B)">👎</button></div></div>
    <div class="alts" hidden><p><b>Which is right?</b></p><div class="alt-grid"></div><button class="link-btn none">None of these (0)</button></div>`;
  el.querySelector('.name').textContent = it.name;
  el.querySelector('.good').onclick = () => rateGood(it);
  el.querySelector('.bad').onclick = () => rateBad(it);
  el.querySelector('.none').onclick = () => rateNone(it);
  el.querySelector('.undo').onclick = () => undo(it);
  el.addEventListener('click', () => { if (it.state === 'ready' || it.state === 'choosing') setCurrent(it); });
  return el;
}
function refresh(it) {
  const el = it.el, pics = el.querySelector('.pics');
  el.className = 'card ' + it.state + (it === current ? ' current' : '');
  if (it.thumb && !pics.querySelector('.ph')) pics.innerHTML = `<img class="ph" alt=""><div class="wait">Building…</div>`, pics.querySelector('.ph').src = it.thumb;
  if (it.render) { const r3 = pics.querySelector('.r3') || Object.assign(document.createElement('img'), { className: 'r3', alt: '' }); r3.src = it.render; pics.querySelector('.wait')?.replaceWith(r3); }
  if (it.state === 'scanning' && !it.thumb) pics.firstElementChild.textContent = 'Scanning…';
  if (it.state === 'failed') { pics.querySelectorAll('.wait').forEach(w => { w.textContent = it.error || 'Failed'; }); }
  const tag = el.querySelector('.tag');
  tag.hidden = !it.variant; tag.textContent = (it.learned && it.state !== 'fixed' ? 'Learned: ' : '') + variantById(it.variant || 'standard').label;
  tag.classList.toggle('learned', !!it.learned);
  const rated = ['good', 'fixed', 'none'].includes(it.state);
  el.querySelector('.rate-btns').hidden = it.state !== 'ready';
  const v = el.querySelector('.verdict'); v.hidden = !rated;
  v.textContent = it.state === 'good' ? '✓ right' : it.state === 'fixed' ? '✓ fixed' : it.state === 'none' ? '✗ none right' : '';
  v.className = 'verdict ' + (it.state === 'none' ? 'no' : 'ok');
  el.querySelector('.undo').hidden = !rated;
  el.querySelector('.alts').hidden = it.state !== 'choosing';
}

/* ---------- rating ---------- */
function firstRating(it, good) { if (it.counted) return; it.counted = true; firstRated++; if (good) firstGood++; }
function rateGood(it) {
  if (it.state !== 'ready') return;
  it.firstVariant = it.variant;
  it.rec = learner.add(it.feat, [it.variant], [], { src: 'bench' });
  firstRating(it, true); it.state = 'good'; done(it);
}
async function rateBad(it) {
  if (it.state !== 'ready') return;
  it.firstVariant = it.variant; firstRating(it, false);
  it.state = 'choosing'; it.altsDone = false; refresh(it);
  const grid = it.el.querySelector('.alt-grid'); grid.innerHTML = '';
  it.options = [];
  let canvas = null;
  try { canvas = (await loadCanvas(it.file, it.crop)).canvas; } catch { /* unreadable now */ }
  for (const v of VARIANTS.filter(x => x.id !== it.firstVariant)) {
    const b = document.createElement('button'); b.className = 'alt wait'; b.innerHTML = `<span>${v.label}</span>`; grid.appendChild(b);
    await nextFrame();
    let seg = null; try { seg = canvas && scan(canvas, v.id); } catch { /* nothing found this way */ }
    if (!seg || same(seg, it.seg) || it.options.some(o => same(o.seg, seg))) { b.remove(); continue; }
    let img; try { img = render(seg); } catch { b.remove(); continue; }
    b.classList.remove('wait');
    b.insertAdjacentHTML('afterbegin', `<i class="num">${it.options.length + 1}</i><img alt="" src="${img}">`);
    const opt = { v: v.id, seg, img }; it.options.push(opt);
    b.onclick = () => choose(it, opt);
  }
  if (!it.options.length) grid.innerHTML = '<p class="muted" style="grid-column:1/-1">No other version looks different. Use “None of these”.</p>';
  it.altsDone = true;
}
function choose(it, opt) {
  if (it.state !== 'choosing') return;
  it.rec = learner.add(it.feat, [opt.v], [it.firstVariant], { src: 'bench' });
  it.variant = opt.v; it.seg = opt.seg; it.render = opt.img; it.state = 'fixed'; done(it);
}
function rateNone(it) {
  if (it.state !== 'choosing') return;
  it.rec = learner.add(it.feat, [], [it.firstVariant, ...it.options.map(o => o.v)], { src: 'bench' });
  noneThumbs[it.rec.id] = it.thumb;
  it.state = 'none'; done(it);
}
function undo(it) {
  if (it.rec) { learner.remove(it.rec); delete noneThumbs[it.rec.id]; it.rec = null; }
  if (it.counted) { it.counted = false; firstRated--; if (it.state === 'good') firstGood--; }
  if (it.firstVariant && it.variant !== it.firstVariant) { it.variant = it.firstVariant; it.seg = it.segs[it.variant] || it.seg; it.render = it.firstRender || it.render; }
  it.state = 'ready'; refresh(it); setCurrent(it); updateStats();
}
function done(it) { if (!it.firstRender) it.firstRender = it.el.querySelector('.r3')?.src; refresh(it); updateStats(); pickCurrent(true); }

/* ---------- keyboard: rate quickly ---------- */
let current = null;
function setCurrent(it) { const old = current; current = it; if (old) refresh(old); if (it) { refresh(it); } }
function pickCurrent(scroll = false) {
  if (current && (current.state === 'ready' || current.state === 'choosing')) return;
  const next = items.find(i => i.state === 'ready' || i.state === 'choosing') || null;
  setCurrent(next);
  if (next && scroll) next.el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /input|textarea/i.test(e.target.tagName)) return;
  const k = e.key.toLowerCase(), it = current;
  if (k === 'u') { const last = [...items].reverse().find(i => i.rec); if (last) undo(last); return; }
  if (!it) return;
  if ((k === 'g' || k === 'y' || k === 'arrowright') && it.state === 'ready') rateGood(it);
  else if ((k === 'b' || k === 'n' || k === 'arrowleft') && it.state === 'ready') rateBad(it);
  else if (it.state === 'choosing' && /^[1-9]$/.test(k) && it.options[+k - 1]) choose(it, it.options[+k - 1]);
  else if (it.state === 'choosing' && k === '0') rateNone(it);
  else return;
  e.preventDefault();
});

/* ---------- numbers ---------- */
const pct = v => Math.round(v * 100) + '%';
function updateStats() {
  const s = learner.stats();
  $('sRated').textContent = s.rated;
  $('sFirst').textContent = firstRated ? pct(firstGood / firstRated) : '–';
  $('sStd').textContent = s.answerable ? pct(s.standard) : '–';
  $('sLearned').textContent = s.answerable >= 3 ? pct(s.learned) : '–';
}

/* ---------- the learning file ---------- */
$('btnExport').onclick = () => {
  const data = JSON.parse(learner.exportFile());
  for (const r of data.records) if (noneThumbs[r.id]) r.thumb = noneThumbs[r.id]; // photos nothing read right: worth a closer look
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'learned.json';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
};
$('btnImport').onclick = () => $('importFile').click();
$('importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const n = learner.importFile(await f.text()); toast(`Added ${n} rating${n === 1 ? '' : 's'}.`); updateStats(); }
  catch { toast('That isn\'t a Shade Scanner learning file.'); }
};
$('btnReset').onclick = () => {
  if (!confirm('Forget every rating made on this device? (The learning built into the app stays.)')) return;
  learner.reset(); items.forEach(i => { i.rec = null; }); toast('Forgotten.'); updateStats();
};

learner.loadBuiltIn().then(updateStats);
updateStats();
window.bench = { learner, items, addFiles };
