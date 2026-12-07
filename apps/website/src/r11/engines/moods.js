// The sky: four soft bodies of the planet's own halo colours, painted on a tiny canvas (under 100 px wide) that the
// GPU scales to the window, so the gradients never band and a repaint costs nothing. Sections name a mood with
// data-sky; scrolling eases between them. Round 4: slower and subtler than Round 3's Atmosphere. The bodies drift on
// periods of 30 s and more, at most 2% of the screen, and the mood blends over a whole section, so nothing in the
// sky ever reads as motion; it reads as light changing.
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

// Each body: [x vw, y vh, scale, opacity]. Order: azure, plum, rose, sun.
export const MOODS = {
  dawn:  [[8, 10, 1, .7], [96, 96, .8, .4], [50, 92, .9, .55], [70, 70, 1.05, .9]],
  blue:  [[24, 44, 1.1, .9], [66, 22, .9, .5], [76, 96, .7, .3], [96, 6, .55, .25]],
  warm:  [[92, 88, .8, .55], [28, 8, .7, .4], [80, 22, .95, .62], [16, 72, 1, .62]],
  rose:  [[86, 18, .9, .6], [10, 92, .8, .5], [30, 46, 1, .72], [64, 104, .7, .36]],
  calm:  [[90, 2, .75, .36], [8, 10, .7, .28], [0, 104, .5, .18], [100, 104, .5, .12]],
  ember: [[84, 8, .7, .36], [90, 72, .9, .5], [12, 82, 1, .7], [50, 112, 1.15, .9]],
};
const INK = {
  dark: [[38, 86, 206, .4], [92, 44, 142, .34], [204, 58, 104, .28], [255, 141, 52, .3]],
  light: [[120, 150, 240, .26], [176, 138, 230, .18], [240, 128, 140, .2], [255, 176, 96, .32]],
};
const FALLOFF = [[0, 1], [.26, .72], [.54, .34], [.78, .1], [1, 0]];

// Strength (engines/calm.js): `gain` and `paper` scale the washes in the dark and light themes, `sat` pulls their colour
// toward grey of the same lightness, `others` scales every body but the strongest on screen. All 1 is the earlier look.
const desat = (r, g, b, k) => { const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; return [l + (r - l) * k, l + (g - l) * k, l + (b - l) * k].map(Math.round); };

export function createSky(canvas, { theme = 'dark', motion = true, gain = 1, paper = 1, sat = 1, others = 1 } = {}) {
  const ctx = canvas.getContext('2d');
  let anchors = [], dark = theme !== 'light', live = motion, timer = 0, paintRaf = 0, measureRaf = 0;
  const tone = { gain, paper, sat, others };
  function measure() {
    anchors = [];
    document.querySelectorAll('[data-sky]').forEach((el) => {
      const r = el.getBoundingClientRect(); const top = r.top + scrollY; const m = MOODS[el.dataset.sky] || MOODS.calm;
      anchors.push({ y: top + r.height * 0.3, m }, { y: top + r.height * 0.7, m });
    });
    if (!anchors.length) anchors.push({ y: 0, m: MOODS.calm });
    anchors.sort((a, b) => a.y - b.y);
    const nextH = Math.max(32, Math.round(96 * innerHeight / Math.max(1, innerWidth)));
    if (canvas.width !== 96 || canvas.height !== nextH) { canvas.width = 96; canvas.height = nextH; }
    paint();
  }
  function paint() {
    const c = scrollY + innerHeight / 2; let i = 0;
    while (i < anchors.length - 1 && anchors[i + 1].y < c) i++;
    const A = anchors[i], B = anchors[Math.min(i + 1, anchors.length - 1)];
    const t = B.y > A.y ? smooth((c - A.y) / (B.y - A.y)) : 0;
    const cw = canvas.width, ch = canvas.height, vmax = Math.max(innerWidth, innerHeight) * (cw / innerWidth);
    const clock = live ? performance.now() / 1000 : 0; const ink = INK[dark ? 'dark' : 'light'];
    ctx.clearRect(0, 0, cw, ch);
    // The strongest body on screen keeps its strength; weaker ones step back toward `others`. A cubic of each body's share
    // of the strongest one, so nothing jumps when two bodies trade places as the mood blends while scrolling.
    const weight = [0, 0, 0, 0]; let leadO = 1e-6;
    for (let k = 0; k < 4; k++) { weight[k] = lerp(A.m[k][3], B.m[k][3], t) * ink[k][3] * lerp(A.m[k][2], B.m[k][2], t); if (weight[k] > leadO) leadO = weight[k]; }
    for (let k = 0; k < 4; k++) weight[k] = tone.others + (1 - tone.others) * (weight[k] / leadO) ** 3;
    const strength = dark ? tone.gain : tone.paper;
    for (let k = 0; k < 4; k++) {
      const a = A.m[k], b = B.m[k], al = ink[k][3]; const [r, g, bl] = tone.sat === 1 ? ink[k] : desat(ink[k][0], ink[k][1], ink[k][2], tone.sat);
      const x = lerp(a[0], b[0], t) * cw / 100 + Math.sin(clock / (30 + k * 7) + k * 2) * vmax * 0.02;
      const y = lerp(a[1], b[1], t) * ch / 100 + Math.cos(clock / (37 + k * 5) + k) * vmax * 0.016;
      const R = 0.5 * vmax * lerp(a[2], b[2], t), o = lerp(a[3], b[3], t) * al * strength * weight[k];
      const grad = ctx.createRadialGradient(x, y, 0, x, y, R);
      for (const [stop, m] of FALLOFF) grad.addColorStop(stop, `rgba(${r},${g},${bl},${(o * m).toFixed(4)})`);
      ctx.fillStyle = grad; ctx.fillRect(0, 0, cw, ch);
    }
  }
  const queuePaint = () => {
    if (!paintRaf) paintRaf = requestAnimationFrame(() => { paintRaf = 0; paint(); });
  };
  const queueMeasure = () => {
    if (!measureRaf) measureRaf = requestAnimationFrame(() => { measureRaf = 0; measure(); });
  };
  const loop = () => {
    clearInterval(timer); timer = 0;
    if (live && !document.hidden) timer = setInterval(paint, 250);
  };
  document.addEventListener('visibilitychange', () => {
    loop();
    if (!document.hidden) queuePaint();
  });
  addEventListener('scroll', queuePaint, { passive: true });
  addEventListener('resize', queueMeasure);
  new ResizeObserver(queueMeasure).observe(document.body);
  measure(); loop();
  return {
    measure, paint,
    set({ theme: th, motion: mo, ...rest } = {}) { if (th) dark = th !== 'light'; if (mo != null) { live = mo; loop(); } for (const k of Object.keys(tone)) if (rest[k] != null) tone[k] = rest[k]; paint(); },
  };
}
