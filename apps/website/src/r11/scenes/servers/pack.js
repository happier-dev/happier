// Servers as dogs. A new one jumps out of its box, the ones you had already come along on a lead, and both get the same green collar. Get
// another one either way: the pack moves up.
import { logo } from '../markup.js';
import { STILL, clamp, hash, set, timeline } from '../scene.js';

/** Bodies: a rack, a tower, a flat box, a tiny board. Each is [width, height, colour]. */
const BODY = { rack: [92, 58, '#dfe6fa'], tall: [70, 74, '#dfe6fa'], old: [84, 62, '#d9c49c'], flat: [98, 36, '#c9ced1'], tiny: [54, 34, '#8fc7a2'] };
const NEW = [['shop-prod', 'rack'], ['dev-box', 'tall'], ['shop-staging', 'rack'], ['db-primary', 'tall']], OWN = [['home-server', 'old'], ['nas', 'flat'], ['raspberry', 'tiny'], ['office-pc', 'old']];
const says = (n) => `${n} servers, one pack. All of them are checked, watched and updated.`;

/** One dog, looking to the right, standing on y = 150. */
const dog = (kind) => {
  const [w, h, hue] = BODY[kind], top = 126 - h, x = 40, end = x + w, rows = Math.max(1, Math.round(h / 22)), leg = (at, i) => `<path class="hx__l" style="--i:${i}" d="M${at} 120v29h5" stroke="#5b5f6b" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
  return `<svg viewBox="0 0 200 156" aria-hidden="true"><path class="hx__t" style="transform-origin:${x + 4}px ${top + 14}px" d="M${x + 4} ${top + 14}q-24-4-26-28" stroke="${hue}" stroke-width="10" stroke-linecap="round" fill="none"/>${leg(x + 12, 0)}${leg(x + 24, 1)}${leg(end - 22, 1)}${leg(end - 10, 0)}<rect x="${x}" y="${top}" width="${w}" height="${h}" rx="9" fill="${hue}"/>${Array.from({ length: rows }, (_, r) => `<rect x="${x + 8}" y="${top + 8 + r * ((h - 10) / rows)}" width="${w - 28}" height="${(h - 10) / rows - 6}" rx="3" fill="rgba(20,24,40,.18)"/>${[0, 1, 2].map((d) => `<circle class="hx__d" style="--i:${r * 3 + d}" cx="${x + 15 + d * 8}" cy="${top + 8 + r * ((h - 10) / rows) + ((h - 10) / rows - 6) / 2}" r="2.4"/>`).join('')}`).join('')}
    <g class="hx__h"><path d="M${end - 16} ${top + 20}v-28h26v28z" fill="${hue}"/><rect class="hx__c" x="${end - 20}" y="${top - 6}" width="34" height="9" rx="4.5"/><circle class="hx__c" cx="${end + 8}" cy="${top + 8}" r="6"/><rect x="${end - 20}" y="${top - 46}" width="48" height="42" rx="14" fill="${hue}"/><rect x="${end + 14}" y="${top - 30}" width="28" height="22" rx="10" fill="${hue}"/><circle cx="${end + 39}" cy="${top - 26}" r="5" fill="#22242c"/><circle cx="${end + 12}" cy="${top - 30}" r="3.6" fill="#22242c"/><path d="M${end - 14} ${top - 44}q-16 4-12 30q12 2 16-14z" fill="#5b5f6b"/></g></svg>`;
};
const item = (name, kind, own) => `<li${own ? ' data-own' : ''}>${dog(kind)}<b>${name}</b></li>`;
const box = (id, name) => `<div class="hx__b">${logo(id)}<span>${name}</span></div>`;
const YOU = '<svg class="hx__y" viewBox="0 0 90 190" aria-hidden="true"><path d="M34 120v62h-9M54 120v62h-9" stroke="#33261d" stroke-width="12" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M22 126V84q0-28 23-28t23 28v42z" fill="#33547f"/><path d="M30 82q-16 10-24 24" stroke="#33547f" stroke-width="12" stroke-linecap="round" fill="none"/><circle cx="45" cy="30" r="22" fill="#f0c9a4"/><path d="M22 30q-2-26 24-26t22 22q-14 2-24-6-8 10-22 10z" fill="#4a2f20"/></svg>';
const START = [[...NEW[1]], [...NEW[0]], [...OWN[0], 1], [...OWN[1], 1]];

export const html = `<div class="hx"><div class="hx__v"><div class="hx__x">${box('hetzner', 'Hetzner')}${box('digitalocean', 'DigitalOcean')}</div><ul>${START.map(([n, k, own]) => item(n, k, own)).join('')}</ul><div class="hx__w" aria-hidden="true">${YOU}</div></div>
  <p class="hx__a" aria-live="polite">${says(START.length)}</p><p class="hx__s"><button type="button" class="go">Set one up for me</button><button type="button">Bring one of mine</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.hx'), view = el.querySelector('.hx__v'), list = el.querySelector('ul'), line = el.querySelector('.hx__a'), you = el.querySelector('.hx__w'), boxes = [...el.querySelectorAll('.hx__b')], [make, bring] = el.querySelectorAll('button');
  let pack = [], W = 0, wide = 0, step = 0, next = 2.4, held = false, made = 2, brought = 2, walk = { x: 0, to: 0, on: false };
  const PACE = 230, gap = () => (W < 820 ? 104 : clamp(W * 0.098, 124, 176)), most = () => (W < 820 ? 3 : W < 1400 ? 5 : 6), spot = (i, n) => W / 2 + (W < 820 ? 0 : clamp((1500 - W) * 0.25, 0, 64)) + (i - (n - 1) / 2) * gap();
  /** New ones stand on the left, brought ones on the right, the latest at the outer end. */
  const line_up = () => { const all = [...pack.filter((d) => !d.own).reverse(), ...pack.filter((d) => d.own)]; all.forEach((d, i) => { d.to = spot(i, all.length); }); set(line, says(pack.length)); };
  const put = (d) => { d.el.style.transform = `translate(${(d.x - wide / 2).toFixed(1)}px, ${(-d.y).toFixed(1)}px)`; };
  function arrive(own) {
    const from = own ? OWN : NEW, [name, kind] = from[(own ? brought++ : made++) % from.length], same = pack.findIndex((d) => d.name === name); if (same >= 0) pack.splice(same, 1)[0].el.remove(); if (pack.length >= most()) { const old = pack.findIndex((d) => d.own === own); pack.splice(Math.max(0, old), 1)[0].el.remove(); }
    list.insertAdjacentHTML('beforeend', item(name, kind, own)); const n = list.lastElementChild, b = boxes[made % 2], d = { el: n, name, own, x: own ? W + 90 : b.offsetLeft + b.parentElement.offsetLeft + b.offsetWidth / 2, y: 0, t: 0 }; pack.push(d); line_up();
    if (STILL) { d.x = d.to; n.dataset.in = ''; } else if (!own) { b.dataset.pop = ''; setTimeout(() => { delete b.dataset.pop; }, 900); } else walk = { x: d.x + 70, to: 0, on: true, dog: d };
    pack.forEach(put);
  }
  const measure = () => { W = view.clientWidth; wide = list.firstElementChild.offsetWidth; while (pack.length > most()) pack.pop().el.remove(); line_up(); pack.forEach((d) => { if (d.settled || STILL) d.x = d.to; put(d); }); };
  pack = [...list.children].map((n) => ({ el: n, name: n.lastElementChild.textContent, own: 'own' in n.dataset, x: 0, y: 0, t: 9, settled: true })); pack = [pack[1], pack[0], pack[2], pack[3]]; pack.forEach((d) => { d.el.dataset.in = ''; });
  measure(); addEventListener('resize', () => setTimeout(measure, 140));
  timeline({ el, frame(t, dt) {
    if (STILL) return; if (!held && t > next) { arrive(step % 2 === 1); step++; next = t + 5.2; }
    for (const d of pack) {
      d.t += dt; const jump = !d.own && !d.settled ? clamp(d.t / 0.9) : 1; d.y = !d.own && !d.settled ? (jump < 1 ? Math.sin(jump * Math.PI * 0.78) * 96 + 26 * (1 - jump) : 0) : 0;
      if (jump < 1 && d.t < 0.9) { d.x += 60 * dt; put(d); continue; } const left = d.to - d.x, go = Math.sign(left) * Math.min(Math.abs(left), PACE * dt); d.x += go; const moves = Math.abs(left) > 1.5;
      d.el.toggleAttribute('data-walk', moves); d.el.toggleAttribute('data-back', moves && left < 0); if (!moves && !d.settled) { d.settled = true; d.el.dataset.in = ''; } put(d);
    }
    if (walk.on) { const d = walk.dog, there = d.settled; walk.x = there ? walk.x + PACE * dt : d.x + 78; you.style.transform = `translateX(${walk.x.toFixed(1)}px) scaleX(${there ? -1 : 1})`; if (walk.x > W + 80) walk.on = false; }
    you.style.opacity = walk.on ? 1 : 0;
  } });
  make.onclick = () => { held = true; arrive(false); }; bring.onclick = () => { held = true; arrive(true); };
}
