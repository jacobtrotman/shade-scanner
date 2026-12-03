// "Do these suit me?" – turns face measurements + frame measurements into plain-language advice.
// These are the common optician / stylist rules of thumb; personal taste always wins.

export function faceRatios(m) {
  return { L: m.faceLength / m.cheekWidth, J: m.jawWidth / m.cheekWidth, F: m.foreheadWidth / m.cheekWidth };
}

// Thresholds are tuned for MediaPipe's landmarks (forehead point 10 sits below the hairline,
// so "length" is shorter than a tape-measure face length).
export function classifyFace(m) {
  const { L, J, F } = faceRatios(m);
  if (L >= 1.38) return 'Oblong';
  if (F - J >= 0.12 && J < 0.8) return 'Heart';
  if (J >= 0.86 && L < 1.3) return 'Square';
  if (L < 1.14) return 'Round';
  return 'Oval';
}

export function frameStyle(info) {
  const sq = info.lensSquareness ?? 0.82;
  const style = sq >= 0.86 ? 'angular' : sq <= 0.8 ? 'round' : 'soft-square';
  const depth = (info.frameHeightMm ?? 50) / (info.frameWidthMm ?? 140);
  return { style, deep: depth > 0.36, label: { angular: 'Angular / rectangular', round: 'Round / curved', 'soft-square': 'Soft-square' }[style] };
}

const STYLE_ADVICE = {
  Round: {
    angular: ['great', 'Angular frames add definition to a round face – a classic flattering match.'],
    'soft-square': ['good', 'Soft-square lenses give a round face some structure without looking harsh.'],
    round: ['bold', 'Round frames echo a round face. It can be a deliberate look, but angular frames usually flatter more.'],
  },
  Square: {
    round: ['great', 'Curved lenses soften a strong jawline – a classic flattering match.'],
    'soft-square': ['good', 'Softened corners balance a square face nicely.'],
    angular: ['bold', 'Angular frames emphasise a square jaw. Strong look; rounder frames would soften it.'],
  },
  Oval: {
    angular: ['great', 'Oval faces suit almost every shape – here width and size matter most.'],
    'soft-square': ['great', 'Oval faces suit almost every shape – here width and size matter most.'],
    round: ['great', 'Oval faces suit almost every shape – here width and size matter most.'],
  },
  Heart: {
    round: ['great', 'Rounded frames balance a wider forehead and narrower chin.'],
    'soft-square': ['good', 'A softer shape works well; keep the top of the frame from looking heavy.'],
    angular: ['ok', 'Fine, but strong top-heavy frames can exaggerate a wider forehead.'],
  },
  Oblong: {
    deep: ['great', 'Deep lenses shorten the look of a longer face – a flattering match.'],
    shallow: ['ok', 'Shallow frames can make a long face look longer; deeper lenses usually suit better.'],
  },
};

export function analyseFit(m, info) {
  const res = { shape: null, checks: [], overall: null };
  if (!m || !m.cheekWidth) return res;
  res.shape = classifyFace(m);
  if (!info) return res;
  const fs = frameStyle(info);
  res.frameStyle = fs;

  // 1) width: the frame front should be about as wide as the face at the temples
  const diff = info.frameWidthMm - m.templeWidth;
  let w;
  if (diff < -8) w = ['poor', `Too narrow: ${Math.abs(diff).toFixed(0)} mm narrower than your face. They'll look small and may pinch at the temples.`];
  else if (diff < -3) w = ['ok', `Slightly narrow (${Math.abs(diff).toFixed(0)} mm under your face width). Snug, a neat look.`];
  else if (diff <= 8) w = ['great', `Good width: within ${Math.max(1, Math.abs(diff)).toFixed(0)} mm of your face width.`];
  else if (diff <= 15) w = ['ok', `Slightly wide (+${diff.toFixed(0)} mm): an oversized look that may slide a little.`];
  else w = ['poor', `Too wide (+${diff.toFixed(0)} mm): they'll overhang your face and are likely to slip.`];
  res.checks.push({ name: 'Width', level: w[0], text: w[1] });

  // 2) eye position: pupils should sit near the lens centres
  if (m.pd && info.lensCentersMm) {
    const pdDiff = info.lensCentersMm - m.pd;
    let p;
    if (Math.abs(pdDiff) <= 7) p = ['great', `Your eyes sit near the centre of the lenses (pupils ${m.pd.toFixed(0)} mm apart, lens centres ${info.lensCentersMm.toFixed(0)} mm).`];
    else if (pdDiff > 0) p = [pdDiff > 14 ? 'ok' : 'good', `Your eyes sit toward the inner side of the lenses (lens centres ${pdDiff.toFixed(0)} mm wider than your eyes). Normal for larger frames.`];
    else p = ['ok', `Your eyes sit toward the outer side of the lenses: the frame is small for your eye spacing.`];
    res.checks.push({ name: 'Eye position', level: p[0], text: p[1] });
  }

  // 3) style vs face shape
  const table = STYLE_ADVICE[res.shape];
  const s = res.shape === 'Oblong' ? table[fs.deep ? 'deep' : 'shallow'] : table[fs.style];
  res.checks.push({ name: 'Shape', level: s[0], text: `${res.shape} face + ${fs.label.toLowerCase()} frames: ${s[1]}` });

  // 4) size vs face: lens height relative to face length
  const rel = (info.frameHeightMm ?? 50) / m.faceLength;
  let z;
  if (rel > 0.42) z = ['ok', 'Large frames for your face: a bold, statement look.'];
  else if (rel < 0.24) z = ['ok', 'Small frames for your face: a minimal, retro look.'];
  else z = ['great', 'Frame size is in proportion with your face.'];
  res.checks.push({ name: 'Proportion', level: z[0], text: z[1] });

  const pts = { great: 3, good: 2.5, ok: 1.5, bold: 1.5, poor: 0 };
  const avg = res.checks.reduce((a, c) => a + pts[c.level], 0) / res.checks.length;
  const anyPoor = res.checks.some(c => c.level === 'poor');
  res.overall = anyPoor ? ['poor', 'Not the best fit'] : avg >= 2.6 ? ['great', 'Great match'] : avg >= 2 ? ['good', 'Good match'] : ['ok', 'Could work: a matter of taste'];
  return res;
}
