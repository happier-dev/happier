// Three limbs that reach: the loudspeaker’s neck, the arm with the white glove, and Emil’s own right arm. Each has a place for every step, some of
// them several with a time; between two places it swings over. Then two things only a hand can do: draw your own circle round the red light with
// the mouse, and answer the last question. If nobody answers, Emil does.
import { STILL, ease, lerp } from '../../scene.js';

const WAIT = 7000, SWING = 0.7;
/** step → [seconds, x, y][] */
const HEAD = [[[0, 1320, 562]], [[0.5, 1244, 526]], [[0, 1244, 540]], [[0, 1246, 510]], [[0, 1246, 512]], [[0, 1246, 512]], [[0, 1246, 524]], [[0, 1802, 540]]];
const GLOVE = [[[0, 1392, 690]], [[0, 1392, 690]], [[0, 1392, 690]], [[0, 1392, 690]], [[0.4, 1290, 672]], [[0, 1200, 640], [0.5, 1012, 694], [1.2, 1090, 650], [1.8, 1230, 690]], [[0, 1230, 690]], [[0, 1392, 690]]];
const EMIL = [[[0, 902, 716]], [[0, 890, 740]], [[0.2, 966, 452], [0.55, 912, 494], [0.9, 952, 546], [1.25, 1008, 498], [1.6, 958, 456], [2.6, 906, 640]], [[0, 896, 730]], [[0, 896, 730]], [[0, 896, 730], [2.8, 970, 632], [4, 896, 726]], [[0, 896, 730]], [[0, 896, 730]]];
const SELF = [[0.3, 962, 690], [1.2, 900, 720], [2.8, 970, 632], [4, 896, 726]], TOLD = [[0.3, 962, 690], [1.2, 900, 720], [2.8, 1066, 634], [4, 896, 726]], LAZY = [[0, 896, 730]], TAPS = [[0, 1040, 742], [1, 1230, 690]], PAYS = [[0, 1010, 740], [1, 930, 760]], HIDDEN = [[0, 1392, 690]], PICKS = [[0, 1200, 640], [0.5, 1012, 694], [1.2, 1090, 650], [2.6, 1134, 632], [3.8, 1230, 690]];

export function play(stage) {
  const svg = stage.querySelector('.st__world'), pay = stage.querySelector('[data-set="pay=1"]'), own = svg.querySelector('.ring__own');
  const limb = (id, from, sag) => { const el = svg.querySelector(`.limb--${id}`), end = el.querySelector('.limb__e').getAttribute('transform').match(/[\d.]+/g).map(Number); return { line: el.querySelector('.limb__p'), end: el.querySelector('.limb__e'), from, sag, at: end, start: end, way: null, i: -1, t: 0 }; };
  const head = limb('head', [1420, 330], (x, y) => [lerp(1420, x, 0.4) + 60, Math.max(330, y) + 70]), glove = limb('glove', [1420, 600], (x, y) => [lerp(1420, x, 0.5) + 30, Math.max(600, y) + 60]), emil = limb('emil', [860, 670], (x, y) => [lerp(860, x, 0.45), lerp(670, y, 0.5) + 26]), all = [head, glove, emil];
  let raf = 0, began = 0, timer = 0;
  const put = (l, x, y) => { const [qx, qy] = l.sag(x, y), hook = l === glove ? 44 : l === head ? 40 : 0; l.at = [x, y]; l.line.setAttribute('d', `M${l.from}Q${qx.toFixed(0)} ${qy.toFixed(0)} ${(x + hook).toFixed(1)} ${y.toFixed(1)}`); l.end.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`); };
  function frame(now) {
    raf = 0; const t = (now - began) / 1000; let busy = false;
    for (const l of all) { const i = l.way.findLastIndex(([s]) => s <= t); if (i !== l.i) { l.i = i; l.start = l.at; l.t = t; } if (i >= 0) { const k = Math.min(1, (t - l.t) / SWING), e = ease(k), [, x, y] = l.way[i]; put(l, lerp(l.start[0], x, e), lerp(l.start[1], y, e)); busy ||= k < 1; } busy ||= i < l.way.length - 1; }
    if (busy) raf = requestAnimationFrame(frame);
  }
  function go() {
    const { at, hands, seat, pay: paid } = stage.dataset, self = hands === 'see', s = +at;
    head.way = HEAD[s]; glove.way = self ? HIDDEN : s === 6 && paid ? TAPS : s === 5 && seat ? PICKS : GLOVE[s]; emil.way = s === 5 ? (self ? (seat ? TOLD : SELF) : seat ? LAZY : EMIL[5]) : s === 6 && paid && self ? PAYS : EMIL[s];
    if (STILL) { all.forEach((l) => put(l, ...l.way.at(-1).slice(1))); return; }
    all.forEach((l) => { l.i = -1; }); began = performance.now(); raf ||= requestAnimationFrame(frame);
  }
  new MutationObserver((list) => {
    go(); if (!list.some((m) => m.attributeName === 'data-at')) return; clearTimeout(timer);
    if (stage.dataset.at === '6' && !STILL) timer = setTimeout(() => { if (!stage.dataset.pay) pay.click(); }, WAIT);
  }).observe(stage, { attributeFilter: ['data-at', 'data-hands', 'data-seat', 'data-pay'] });

  // Your own circle: a mouse or a pen only, because a finger on a phone means scrolling.
  let line = '';
  const point = (e) => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse()); return `${p.x.toFixed(0)} ${p.y.toFixed(0)}`; };
  stage.addEventListener('pointerdown', (e) => { if (stage.dataset.at !== '2' || e.pointerType === 'touch' || e.target.closest('button')) return; e.preventDefault(); line = `M${point(e)}`; stage.dataset.own = '1'; own.setAttribute('d', `${line}h.1`); });
  addEventListener('pointermove', (e) => { if (line) own.setAttribute('d', (line += `L${point(e)}`)); }, { passive: true }); addEventListener('pointerup', () => { line = ''; });
  go();
}
