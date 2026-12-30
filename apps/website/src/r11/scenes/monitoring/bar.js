// The bar at the entrance of a fairground ride, but for releases. A release is as tall as it is slow, and walks up to a bar that hangs a
// little above the one before it. Too tall, and it bumps its head: an agent comes to have a look. Hang the bar higher or lower yourself.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';

/** `past` are the releases that got through; the last one is what the new one is compared with. */
const WEIGH = [
  { name: 'Response time', unit: 'p95', past: ['290 ms', '305 ms', '310 ms'], sizes: [0.93, 0.98, 1], after: '420 ms', more: 35, word: 'slower' },
  { name: 'Errors', unit: 'of requests', past: ['0.5%', '0.4%', '0.4%'], sizes: [1.12, 1, 1], after: '0.4%', more: 0, word: 'worse' },
  { name: 'AI spend', unit: 'per 1,000 requests', past: ['$1.10', '$1.15', '$1.20'], sizes: [0.92, 0.96, 1], after: '$1.42', more: 18, word: 'more expensive' },
], VERSIONS = ['v1.3.9', 'v1.4.0', 'v1.4.1'], NEW = 'v1.4.2', LIMITS = [10, 25, 50], WALK = 2.6, SAY = 3.3, LAP = 9.5;
const verdict = (m, limit) => (!m.more ? ['No difference.', 'As good as the release before it. Nobody is bothered.'] : m.more > limit ? [`${m.more}% ${m.word}, and your limit is ${limit}%.`, 'A diagnosis session is open, with both half hours attached.'] : [`${m.more}% ${m.word}, within your ${limit}%.`, 'It’s in the comparison if you want to see it. No alarm.']);
const says = (m, limit) => { const [a, b] = verdict(m, limit); return `<b>${a}</b> ${b}`; }, WAIT = '<b>30 minutes before, 30 minutes after.</b> The same half hour, measured twice.';

const parcel = (name, value, size) => `<div class="hb__p" style="--size:${size}"><div><i></i><i></i><u></u><p>${name}<b class="tnum">${value}</b></p></div><s></s><s></s></div>`;
export const html = `<div class="hb" data-s="bad"><div class="hb__k" role="group" aria-label="What is measured">${WEIGH.map((m, i) => `<button type="button" aria-pressed="${!i}">${m.name}</button>`).join('')}</div>
  <div class="hb__g"><div class="hb__w">${parcel(NEW, WEIGH[0].after, 1.35)}</div>
    <div class="hb__b"><span></span><em>${mark('claude')}Having a look</em><button type="button" aria-label="How much more is fine: 25%. Press to move the bar"><b>+25%</b> is fine</button></div>
    <div class="hb__o">${VERSIONS.map((v, i) => parcel(v, WEIGH[0].past[i], WEIGH[0].sizes[i])).reverse().join('')}</div></div>
  <p class="hb__s ed-reserve"><span aria-live="polite">${says(WEIGH[0], 25)}</span>${reserveHTML([WAIT, ...WEIGH.flatMap((m) => LIMITS.map((l) => says(m, l)))])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.hb'), stage = el.querySelector('.hb__g'), keys = [...el.querySelectorAll('.hb__k button')], bar = el.querySelector('.hb__b'), dial = bar.querySelector('button'), fresh = el.querySelector('.hb__w .hb__p'), old = [...el.querySelectorAll('.hb__o .hb__p')].reverse(), line = el.querySelector('.hb__s > span'); let metric = 0, limit = 1, start = 0, held = false, shown = '', from = 0, stop = 0, home = 0, scene;
  const tall = () => WEIGH[metric].more > LIMITS[limit];
  const measure = () => { const g = stage.getBoundingClientRect(), b = bar.getBoundingClientRect(), w = fresh.offsetWidth, mid = b.left - g.left + b.width / 2; from = -w - 20; stop = mid - w - 6; home = mid + 26; };
  const show = () => {
    const m = WEIGH[metric]; press(keys, metric); fresh.style.setProperty('--size', 1 + m.more / 100); set(fresh.querySelector('p b'), m.after); old.forEach((p, i) => { p.style.setProperty('--size', m.sizes[i]); set(p.querySelector('p b'), m.past[i]); });
    bar.style.setProperty('--limit', 1 + LIMITS[limit] / 100); set(dial.firstChild, `+${LIMITS[limit]}%`); dial.setAttribute('aria-label', `How much more is fine: ${LIMITS[limit]}%. Press to move the bar`);
  };
  const draw = (t) => {
    const hit = tall(), u = STILL ? 9 : t - start, k = clamp(u / WALK), arrive = lerp(from, stop, ease(k) * 0.35 + k * 0.65), on = u > WALK; let x = arrive, lean = 0, step = !on;
    if (on && hit) { const v = u - WALK; x = stop - Math.sin(clamp(v / 0.3) * Math.PI / 2) * 26 * Math.exp(-Math.max(0, v - 0.3) * 0.4); lean = -9 * Math.exp(-v * 2.2) * Math.cos(v * 13); } else if (on) { const v = clamp((u - WALK) / 1.5); x = lerp(stop, home, v); step = v < 1; }
    fresh.style.transform = `translateX(${x.toFixed(1)}px) translateY(${step && !STILL ? (-Math.abs(Math.sin(u * 9)) * 5).toFixed(1) : 0}px) rotate(${lean.toFixed(2)}deg)`; fresh.toggleAttribute('data-walk', step && !STILL);
    const state = u < WALK ? 'walk' : hit ? 'bad' : 'ok'; if (el.dataset.s !== state) el.dataset.s = state; const text = u < SAY && !STILL ? WAIT : says(WEIGH[metric], LIMITS[limit]); if (text !== shown) { shown = text; line.innerHTML = text; }
  };
  const again = () => { start = scene ? scene.t : 0; show(); measure(); if (scene) draw(scene.t); };
  show(); measure(); addEventListener('resize', measure); document.fonts.ready.then(measure);
  scene = timeline({ el, still: 0, frame(t) { if (!STILL && t - start > LAP) { start = t; if (!held) metric = (metric + 1) % WEIGH.length; show(); } draw(t); } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; metric = i; again(); }; });
  dial.onclick = () => { held = true; limit = (limit + 1) % LIMITS.length; again(); };
}
