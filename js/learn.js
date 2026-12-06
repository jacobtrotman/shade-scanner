// Learning from "looks right / doesn't look right".
//
// The scanner has a few ways of reading a photo (below). Different kinds of photo suit different
// ways: thin metal frames, clear plastic, busy backgrounds... Each rating is stored with a short
// description of the photo (a list of numbers), and a new photo is scanned the way that worked
// best for the most similar photos rated before (nearest neighbours). Everything stays on this
// device; a learning file can be exported and built into the app for everyone.

export const VARIANTS = [
  { id: 'standard', label: 'Standard', opts: {} },
  { id: 'thin', label: 'Thin metal or rimless', opts: { rim: 3 } },
  { id: 'clear', label: 'Clear or faint frame', opts: { bgTol: 32, edgeMin: 4, edgeClose: 0.022 } },
  { id: 'tight', label: 'Ignore shadows and background', opts: { bgTol: 62, tight: true, edges: false } },
  { id: 'loose', label: 'Pick up faint parts', opts: { bgTol: 28 } },
];
export const variantById = id => VARIANTS.find(v => v.id === id) || VARIANTS[0];

const KEY = 'shade-learning-v1';
const clamp = (v, a = 0, b = 1.5) => Math.max(a, Math.min(b, Number.isFinite(v) ? v : 0));
const lum = c => (c ? (0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]) / 255 : 0.5);

/** A short numeric description of a scanned photo (from the standard scan) and its listing. */
export function describe(seg, extras = {}) {
  const st = seg.stats || {}, b = seg.box;
  let area = 0; for (let i = 0; i < seg.filled.length; i++) area += seg.filled[i];
  const text = `${extras.frameColour || ''} ${extras.material || ''} ${extras.style || ''}`.toLowerCase();
  return [
    lum(seg.bg),                                  // background brightness
    clamp(st.frameBgDist / 120),                  // how different the frame looks from the background
    clamp(st.sep / 150),                          // how different frame and lenses look
    clamp(st.rim * 20),                           // rim thickness (share of the width)
    st.rimFound ? 1 : 0,
    clamp(st.edgeAdded * 3),                      // faint parts found from outlines
    lum(seg.lensColor),
    lum(seg.frameColor),                          // frame brightness
    seg.transparentBg ? 1 : 0,                    // cut-out PNG
    clamp(b.w / b.h / 4),                         // shape
    clamp(area / (b.w * b.h)),
    /clear|transparent|crystal|translucent/.test(text) ? 1 : 0,
    /metal|titanium|steel|wire|gold|silver/.test(text) ? 1 : 0,
    /rimless|frameless|half.?rim/.test(text) ? 1 : 0,
    st.bridge === 'drawn' ? 1 : 0,
    st.bridge === 'photo' ? 1 : 0,
    clamp(st.translucent),
  ].map(v => Math.round(v * 1000) / 1000);
}

const dist = (a, b) => { let s = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s); };

export class Learner {
  constructor() { this.local = this.read(); this.builtIn = []; }
  read() { try { return JSON.parse(localStorage.getItem(KEY) || '{}').records || []; } catch { return []; } }
  save() { try { localStorage.setItem(KEY, JSON.stringify({ records: this.local })); } catch { /* storage full or blocked */ } }
  /** The learning file shipped with the app (made with the training bench). */
  async loadBuiltIn(url = 'learned.json') {
    try { const r = await fetch(url, { cache: 'no-cache' }); if (r.ok) this.builtIn = (await r.json()).records || []; } catch { /* none yet */ }
    return this;
  }
  get records() { const ids = new Set(this.local.map(r => r.id)); return this.local.concat(this.builtIn.filter(r => !ids.has(r.id))); }
  get count() { return this.records.length; }

  /** good / bad: lists of variant ids. Returns the record (so it can be undone or updated). */
  add(f, good, bad, extra = {}) {
    const rec = { id: Math.random().toString(36).slice(2, 10), f, good: [...new Set(good)], bad: [...new Set(bad)].filter(v => !good.includes(v)), t: Date.now(), ...extra };
    this.local.push(rec); this.save(); return rec;
  }
  update(rec, good, bad) {
    rec.good = [...new Set(good)]; rec.bad = [...new Set(bad)].filter(v => !rec.good.includes(v)); this.save();
  }
  setWrap(rec, mm) { rec.wrap = mm; this.save(); }
  remove(rec) { this.local = this.local.filter(r => r !== rec); this.save(); }

  /** How much similar pairs were set to curve around the face (mm), or null if none are close. */
  wrapFor(f, records = this.records, k = 5) {
    const near = records.filter(r => r.f && Number.isFinite(r.wrap)).map(r => ({ r, d: dist(f, r.f) }))
      .filter(n => n.d < 0.45).sort((a, b) => a.d - b.d).slice(0, k);
    if (!near.length) return null;
    let s = 0, W = 0; for (const { r, d } of near) { const wgt = 1 / (0.05 + d); s += r.wrap * wgt; W += wgt; }
    return Math.round(s / W);
  }
  reset() { this.local = []; this.save(); }

  /** Which way of scanning suits a photo described by f? */
  choose(f, records = this.records, k = 7) {
    const near = records.filter(r => r.f && (r.good.length || r.bad.length))
      .map(r => ({ r, d: dist(f, r.f) })).filter(n => n.d < 0.9).sort((a, b) => a.d - b.d).slice(0, k);
    if (!near.length) return { id: 'standard', why: 'none' };
    const score = Object.fromEntries(VARIANTS.map(v => [v.id, 0])); let W = 0;
    for (const { r, d } of near) {
      const w = 1 / (0.08 + d); W += w;
      for (const v of r.good) if (v in score) score[v] += w;
      for (const v of r.bad) if (v in score) score[v] -= 0.7 * w;
    }
    for (const v in score) score[v] /= W;
    const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
    if (best[0] !== 'standard' && best[1] > 0.15 && best[1] > score.standard + 0.1) return { id: best[0], score, why: 'learned', n: near.length };
    return { id: 'standard', score, why: 'learned', n: near.length };
  }

  /** How often would each approach be right? (leave-one-out over rated photos with a right answer) */
  stats() {
    const recs = this.records.filter(r => r.f && r.good.length);
    let std = 0, learned = 0;
    recs.forEach((r, i) => {
      if (r.good.includes('standard')) std++;
      const others = recs.filter((_, j) => j !== i).concat(this.records.filter(x => !x.good.length));
      if (r.good.includes(this.choose(r.f, others).id)) learned++;
    });
    return { rated: this.records.length, answerable: recs.length, standard: recs.length ? std / recs.length : 0, learned: recs.length ? learned / recs.length : 0 };
  }

  exportFile() {
    return JSON.stringify({ app: 'shade-scanner', kind: 'learning', version: 1, made: new Date().toISOString(), variants: VARIANTS.map(v => v.id), records: this.records }, null, 0);
  }
  importFile(text) {
    const data = JSON.parse(text); const ids = new Set(this.local.map(r => r.id)); let n = 0;
    for (const r of data.records || []) if (r && r.f && !ids.has(r.id)) { this.local.push(r); n++; }
    this.save(); return n;
  }
}
