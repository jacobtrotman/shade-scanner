// Shop listings: read a product page (its structured product data, photo gallery and text),
// pull out the frame measurements, and work out which product photo is the front view and
// which is the side view. Everything runs here; the page is downloaded straight from the shop.

/* ------------------------------------------------------------------ */
/*  Downloading                                                         */
/* ------------------------------------------------------------------ */

let launcher = null; // does the local launcher (computer version) offer downloads?
async function hasLauncher() {
  if (launcher === null) {
    try {
      const r = await fetch('fetch?ping=1', { headers: { 'X-Shade-Scanner': '1' }, cache: 'no-store' });
      launcher = r.ok && (await r.text()) === 'ok';
    } catch { launcher = false; }
  }
  return launcher;
}

export class ListingBlocked extends Error {}

// Phones can't read other shops' pages directly (the browser forbids it), so the page and its photos
// are fetched through a free public relay. The relay only sees the product link and photo addresses.
// (The computer version downloads them itself through the local launcher and never uses a relay.)
const RELAYS = [
  u => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u),
  u => 'https://corsproxy.io/?url=' + encodeURIComponent(u),
  u => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u),
];
let goodRelay = -1;
async function timedFetch(url, ms, opts = {}) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ac.signal, credentials: 'omit' }); } finally { clearTimeout(t); }
}

/** Download a URL as a Response: through the local launcher on computers, else directly or via a relay. */
async function download(url, kind = 'page') {
  if (await hasLauncher()) {
    const r = await fetch('fetch?url=' + encodeURIComponent(url), { headers: { 'X-Shade-Scanner': '1' } });
    if (!r.ok) throw new Error(await r.text());
    return r;
  }
  // many image CDNs allow direct reading; shop pages almost never do
  if (kind === 'image') { try { const r = await timedFetch(url, 12000, { mode: 'cors' }); if (r.ok) return r; } catch { /* use a relay */ } }
  const order = goodRelay >= 0 ? [goodRelay, ...RELAYS.keys()].filter((v, i, a) => a.indexOf(v) === i) : [...RELAYS.keys()];
  let last = null;
  for (const i of order) {
    try {
      const r = await timedFetch(RELAYS[i](url), kind === 'page' ? 20000 : 15000);
      if (r.ok) { goodRelay = i; return r; }
      last = new Error(`The shop answered ${r.status}.`);
    } catch (e) { last = e; }
  }
  throw new ListingBlocked(last ? last.message : 'blocked');
}

export async function downloadImage(url) {
  const r = await download(url, 'image');
  const blob = await r.blob();
  if (!/^image\//.test(blob.type) && blob.size < 2000) throw new Error('not an image');
  const bmpUrl = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = bmpUrl; await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(bmpUrl), 2000); }
}

/** Fetch and read a listing page. Returns { title, images: [url], text, url }. */
export async function fetchListing(url) {
  url = url.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const r = await download(url);
  const finalUrl = decodeURIComponent(r.headers.get('X-Final-URL') || '') || url;
  const html = await r.text();
  const info = parseListingHTML(html, finalUrl);
  if (!info.images.length && /just a moment|attention required|access denied|captcha|robot check|are you a human|enable javascript/i.test(info.title + ' ' + html.slice(0, 4000)))
    throw new ListingBlocked('This shop blocks automatic reading of its pages.');
  // Shopify shops also publish the product as JSON, with the full photo gallery.
  if (/cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(html) && /\/products\/[^/?#]+/.test(new URL(finalUrl).pathname)) {
    try {
      const u = new URL(finalUrl); const m = u.pathname.match(/^(.*\/products\/[^/?#]+)/);
      const j = await (await download(u.origin + m[1] + '.js')).json();
      const imgs = (j.images || []).map(s => absolute(s, finalUrl));
      info.images = dedupe(imgs.concat(info.images));
      if (j.description) info.text += '\n' + htmlToText(j.description);
      if (j.title && !info.title) info.title = j.title;
    } catch { /* not available: the page itself is enough */ }
  }
  info.url = finalUrl;
  return info;
}

/* ------------------------------------------------------------------ */
/*  Reading the page                                                    */
/* ------------------------------------------------------------------ */

function absolute(u, base) {
  try { return new URL(u.trim().replace(/^\/\//, 'https://'), base).href; } catch { return null; }
}
// one entry per photo: ignore size variants such as _200x, ?width=400, ._AC_SX300_
function imageKey(u) {
  try {
    const x = new URL(u);
    let p = x.pathname.replace(/_(\d+x\d*|\d*x\d+|small|medium|large|grande|compact|master)(@\dx)?(?=\.\w+$)/i, '')
      .replace(/\._[A-Z0-9_,]+_(?=\.\w+$)/, '');
    return x.hostname + p;
  } catch { return u; }
}
function dedupe(list) {
  const seen = new Set(), out = [];
  for (const u of list) { if (!u) continue; const k = imageKey(u); if (seen.has(k)) continue; seen.add(k); out.push(u); }
  return out;
}
function largestFromSrcset(ss) {
  let best = null, bw = -1;
  for (const part of ss.split(/,\s+(?=\S)/)) {
    const [u, d] = part.trim().split(/\s+/);
    const v = d ? parseFloat(d) * (d.endsWith('x') ? 1000 : 1) : 1;
    if (u && v > bw) { bw = v; best = u; }
  }
  return best;
}
function htmlToText(html) {
  const d = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  d.querySelectorAll('script,style,noscript,svg').forEach(e => e.remove());
  d.querySelectorAll('br,p,li,tr,div,h1,h2,h3,h4,dt,dd,td,th').forEach(e => e.append('\n'));
  return (d.body.textContent || '').replace(/[ \t ]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
const SKIP_IMG = /\.svg(\?|$)|\.gif(\?|$)|sprite|logo|icon|favicon|badge|payment|flag|avatar|placeholder|loading|spinner|pixel|tracking|rating|star|banner|swatch|klarna|paypal|trustpilot/i;

export function parseListingHTML(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const ldImages = [], texts = [];
  let title = '';
  // 1. schema.org Product data (most shops publish this for search engines)
  const visit = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(visit);
    const type = [].concat(o['@type'] || []).join(' ');
    if (/Product/i.test(type)) {
      if (o.name && !title) title = String(o.name);
      for (const im of [].concat(o.image || [])) {
        const u = typeof im === 'string' ? im : (im && (im.url || im.contentUrl));
        if (u) ldImages.push(absolute(u, base));
      }
      if (o.description) texts.push(htmlToText(String(o.description)));
      for (const k of ['color', 'material', 'size', 'model', 'pattern']) if (o[k]) texts.push(`${k}: ${[].concat(o[k]).join(', ')}`);
      for (const p of [].concat(o.additionalProperty || [])) if (p && p.name) texts.push(`${p.name}: ${p.value ?? ''}${p.unitText ? ' ' + p.unitText : ''}`);
    }
    for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') visit(o[k]);
  };
  doc.querySelectorAll('script[type="application/ld+json"]').forEach(s => { try { visit(JSON.parse(s.textContent)); } catch { /* malformed */ } });
  // 2. social-media preview tags
  const meta = n => [...doc.querySelectorAll(`meta[property="${n}"],meta[name="${n}"]`)].map(m => m.getAttribute('content')).filter(Boolean);
  if (!title) title = meta('og:title')[0] || doc.title || '';
  const ogImages = meta('og:image').concat(meta('og:image:secure_url'), meta('twitter:image')).map(u => absolute(u, base));
  // 3. photos on the page, biggest version of each
  const pageImages = [];
  doc.querySelectorAll('img, source').forEach(el => {
    const cands = [el.getAttribute('data-zoom-image'), el.getAttribute('data-large_image'), el.getAttribute('data-old-hires'), el.getAttribute('data-full'),
      el.getAttribute('data-srcset') && largestFromSrcset(el.getAttribute('data-srcset')), el.getAttribute('srcset') && largestFromSrcset(el.getAttribute('srcset')),
      el.getAttribute('data-src'), el.getAttribute('src')];
    const u = cands.find(x => x && !x.startsWith('data:'));
    if (!u) return;
    const wAttr = parseInt(el.getAttribute('width') || '0', 10);
    if (wAttr && wAttr < 120) return;
    const abs = absolute(u.replace(/\{width\}/g, '1200'), base);
    if (abs && !SKIP_IMG.test(abs)) pageImages.push(abs);
  });
  // big product photos that only appear inside scripts (e.g. "hiRes":"https://...jpg")
  for (const m of html.matchAll(/"(?:hiRes|large|zoom|full|src|url|image)"\s*:\s*"(https?:\\?\/\\?\/[^"]+?\.(?:jpe?g|png|webp|avif)[^"]*)"/gi)) {
    const u = m[1].replace(/\\\//g, '/');
    if (!SKIP_IMG.test(u)) pageImages.push(u);
  }
  // 4. readable text (sizes are usually in the description or a "size & fit" table)
  doc.querySelectorAll('script,style,noscript,svg,header,footer,nav').forEach(e => e.remove());
  texts.push(htmlToText(doc.body ? doc.body.innerHTML : ''));
  return { title: title.trim(), images: dedupe(ldImages.concat(ogImages, pageImages)).slice(0, 24), text: texts.join('\n') };
}

/* ------------------------------------------------------------------ */
/*  Measurements                                                        */
/* ------------------------------------------------------------------ */

const NUM = '(\\d{1,3}(?:[.,]\\d)?)';
const inRange = (v, lo, hi) => v != null && v >= lo && v <= hi;
function mm(value, unit) {
  let v = parseFloat(String(value).replace(',', '.'));
  if (/cm/i.test(unit || '')) v *= 10;
  else if (/in|"|”/i.test(unit || '') && v < 8) v *= 25.4;
  return Math.round(v * 10) / 10;
}

/**
 * Pull frame measurements and descriptions out of listing text.
 * Understands size codes such as "52□18 145", "52-18-140", "A 52 / DBL 18 / Temple 145" and
 * labelled values such as "Lens width: 52 mm", "Bridge 1.8 cm", "Arm length 145mm".
 */
export function parseMeasurements(text) {
  const t = ' ' + String(text || '').replace(/\s+/g, ' ') + ' ';
  const out = {};
  const take = (key, v, lo, hi) => { if (out[key] == null && inRange(v, lo, hi)) out[key] = v; };
  const lab = (re, key, lo, hi) => {
    for (const m of t.matchAll(re)) { take(key, mm(m[1], m[2]), lo, hi); if (out[key] != null) break; }
  };
  const U = '\\s*(mm|cm|millimet(?:er|re)s?|centimet(?:er|re)s?|in(?:ch(?:es)?)?|"|”)?';
  const SEP = '[\\s:=\\-–(]{0,4}(?:approx\\.?\\s*|about\\s*|ca\\.?\\s*)?';
  lab(new RegExp(`(?:lens(?:es)?[\\s-]*(?:width|size|diameter)|eye[\\s-]*size|\\blens(?=\\s*:\\s*\\d)|\\bA\\b(?=\\s*[:=-]?\\s*\\d))${SEP}${NUM}${U}`, 'gi'), 'lensWidth', 38, 75);
  lab(new RegExp(`(?:bridge(?:[\\s-]*(?:width|size))?|\\bDBL\\b|nose[\\s-]*bridge)${SEP}${NUM}${U}`, 'gi'), 'bridge', 10, 30);
  lab(new RegExp(`(?:temple(?:[\\s-]*(?:arm|length|size))*|arm[\\s-]*length|(?:side|leg)[\\s-]*length|\\barms?\\b)${SEP}${NUM}${U}`, 'gi'), 'temple', 100, 170);
  lab(new RegExp(`(?:lens(?:es)?[\\s-]*height|vertical(?:[\\s-]*lens)?(?:[\\s-]*height)?|\\bB\\b(?=\\s*[:=-]?\\s*\\d))${SEP}${NUM}${U}`, 'gi'), 'lensHeight', 18, 70);
  lab(new RegExp(`(?:(?:total|overall|full)?[\\s-]*frame[\\s-]*(?:front[\\s-]*)?width|(?:total|overall)[\\s-]*width|frame[\\s-]*front|width[\\s-]*of[\\s-]*(?:the[\\s-]*)?frame)${SEP}${NUM}${U}`, 'gi'), 'frameWidth', 105, 180);
  // size code: lens □ bridge temple
  if (out.lensWidth == null || out.bridge == null) {
    const re = /(?:^|[^\d.])(\d{2})\s*(?:mm)?\s*(?:□|☐|◻|▢|⬜|\[\s*\]|\||\/|-|–|x|×|\s)\s*(\d{2})\s*(?:mm)?\s*(?:(?:\||\/|-|–|x|×|\s)\s*(\d{3})\s*(?:mm)?)?(?![\d.])/g;
    for (const m of t.matchAll(re)) {
      const a = +m[1], b = +m[2], c = m[3] ? +m[3] : null;
      const boxSym = /□|☐|◻|▢|⬜|\[\s*\]/.test(m[0]);
      if (!inRange(a, 40, 70) || !inRange(b, 12, 26) || (c != null && !inRange(c, 120, 160))) continue;
      if (!boxSym && c == null) continue; // "52 18" alone is too ambiguous
      take('lensWidth', a, 38, 75); take('bridge', b, 10, 30); if (c != null) take('temple', c, 100, 170);
      break;
    }
  }
  const low = t.toLowerCase();
  const find = (pairs) => { for (const [re, v] of pairs) if (re.test(low)) return v; return null; };
  out.material = find([[/titanium/, 'titanium'], [/stainless|metal frame|frame material:? ?metal|wire frame|\bmetal\b/, 'metal'], [/acetate/, 'acetate'], [/nylon|tr-?90|grilamid|polyamide/, 'nylon'], [/plastic|injected|polycarbonate frame|propionate/, 'plastic']]);
  out.mirror = /mirror(ed)?\b/.test(low);
  out.polarized = /polari[sz]ed/.test(low);
  out.shape = find([[/aviator|pilot/, 'aviator'], [/wayfarer/, 'wayfarer'], [/cat[\s-]?eye/, 'cat-eye'], [/club ?master|browline/, 'browline'], [/round|circle|lennon/, 'round'], [/oval/, 'oval'], [/hexagon|octagon|geometric/, 'geometric'], [/shield|wrap/, 'shield / wrap'], [/square/, 'square'], [/rectang/, 'rectangle'], [/butterfly|oversized/, 'oversized']]);
  const lensCol = t.match(/lens(?:es)?\s*(?:colou?r|tint)\s*[:\-]?\s*([A-Za-z][A-Za-z0-9 \-/]{2,30})/i);
  const frameCol = t.match(/frame\s*colou?r\s*[:\-]?\s*([A-Za-z][A-Za-z0-9 \-/]{2,30})/i);
  const clean = m => m ? m[1].split(/[.,;|·•(]|\s(?=(?:lens|frame|temple|bridge|size|material|arms?|polari[sz]ed|uv\d*|100%|category|cat\.?)\b)/i)[0].trim() || null : null;
  out.lensColour = clean(lensCol);
  out.frameColour = clean(frameCol);
  return out;
}

/** Overall frame width when the listing gives only the lens and bridge sizes. */
export function estimateFrameWidth(s) {
  if (s.frameWidth) return s.frameWidth;
  if (s.lensWidth && s.bridge) return Math.round(2 * s.lensWidth + s.bridge + 14);
  return null;
}

export const MATERIAL_THICKNESS = { metal: [2, 1.5], titanium: [2, 1.5], acetate: [5, 3.5], nylon: [4, 3], plastic: [4.5, 3] };
