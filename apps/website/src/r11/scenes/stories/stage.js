// The stage of a story: one drawn world that stays while the steps pass over it. This file knows which step is being read, tells the world
// (data-at is the step now, data-been all steps so far) and moves the camera there. What happens in a step is the story's own CSS, so
// going back up the page takes everything back, and a step somebody skipped has still happened.
import { STILL, clamp, ease, lerp } from '../scene.js';

/** Narrower than this the world stands above the words (shared/story.css): beside a card there would be too little of it. */
const PHONE = 1000, MOVE = 1.1;
/** Closer than this, one figure would fill the screen. */
const CLOSEST = 1.3;
const box = (text) => text.split(' ').map(Number);

export function mount(root) {
  const stage = root.querySelector('.st__stage'), svg = stage.querySelector('.st__world'), over = stage.querySelector('.st__over'), pins = [...over.querySelectorAll('[data-xy]')].map((el) => ({ el, at: box(el.dataset.xy), w: 0 }));
  const places = [...root.querySelectorAll('[data-step]')]; let now = -1, cam = null, from = null, to = null, k = 1, raf = 0, last = 0, W = 1, H = 1, left = 0, seen = null;

  /** The rectangle of the world the whole stage shows, so that what the place is about fills the part no card stands in front of. */
  function view(i) {
    const at = places[i] || stage, phone = innerWidth < PHONE, [x, y, w, h] = box((phone && at.dataset.phone) || at.dataset.focus), card = i < 0 || phone ? null : at.querySelector('.st__card');
    const free = card ? card.offsetLeft + card.offsetWidth + 36 : 0, top = i < 0 && !phone ? 12 : 74, high = i < 0 && !phone ? Math.max(260, Math.min(H, innerHeight - (stage.parentElement.getBoundingClientRect().top + scrollY))) : H;
    const wide = W - free - (phone ? 0 : 28), s = Math.min(wide / w, (high - top - 14) / h, CLOSEST);
    left = free; return [x + w / 2 - (free + wide / 2) / s, y + h / 2 - (top + (high - top - 14) / 2) / s, W / s, H / s];
  }
  function draw() {
    svg.setAttribute('viewBox', cam.map((v) => v.toFixed(1)).join(' ')); const s = W / cam[2];
    for (const { el, at, w } of pins) el.style.transform = `translate(${clamp((at[0] - cam[0]) * s, Math.min(left + w / 2 + 6, W / 2), W - w / 2 - 10).toFixed(1)}px, ${((at[1] - cam[1]) * s).toFixed(1)}px) translate(-50%, -100%)`;
  }
  function tick(t) { raf = 0; k = clamp(k + (t - last) / 1000 / MOVE); last = t; const e = ease(k); cam = from.map((v, n) => lerp(v, to[n], e)); draw(); if (k < 1) raf = requestAnimationFrame(tick); }
  function measure() {
    W = stage.clientWidth; H = stage.clientHeight; pins.forEach((p) => { p.w = p.el.offsetWidth; });
    root.querySelectorAll('.st__card').forEach((c) => c.style.setProperty('--h', `${c.offsetHeight}px`)); cam = to = view(now); k = 1; draw(); watch();
  }

  function go(i) {
    if (i === now) return; now = i; const step = i < 0 ? 0 : +places[i].dataset.step;
    stage.dataset.at = step; stage.dataset.been = Array.from({ length: step + 1 }, (_, n) => n).join(' '); places.forEach((p, n) => p.toggleAttribute('data-on', n === i));
    to = view(i); if (STILL || !cam) { cam = to; draw(); return; } from = cam; k = 0; last = performance.now(); raf ||= requestAnimationFrame(tick);
  }
  /** A step begins when its words cross this line of the screen. */
  function watch() {
    seen?.disconnect(); const line = Math.round(innerWidth < PHONE ? (H + innerHeight) / 2 : innerHeight * 0.6);
    seen = new IntersectionObserver(() => go(places.findLastIndex((p) => p.getBoundingClientRect().top <= line)), { rootMargin: `-${line}px 0px -${innerHeight - line - 1}px 0px` }); places.forEach((p) => seen.observe(p));
  }
  stage.addEventListener('click', (e) => {
    const b = e.target.closest('[data-set]'); if (!b) return; const [name, value] = b.dataset.set.split('='), on = stage.dataset[name] !== value;
    if (on) stage.dataset[name] = value; else delete stage.dataset[name]; b.setAttribute('aria-pressed', String(on)); pins.forEach((p) => { p.w = p.el.offsetWidth; }); draw();
  });
  let timer = 0; addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(measure, 120); });
  new IntersectionObserver((es) => stage.toggleAttribute('data-off', !es.at(-1).isIntersecting)).observe(stage);
  document.fonts.ready.then(() => { measure(); stage.setAttribute('data-live', ''); });
}
