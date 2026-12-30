// A catwalk. Your month comes along on two legs, in the seven styles its card really has, stops in the light and poses, and the phones
// in the front row go off. The dollars wait in the dressing room until you call them. Press a style, and it walks to the front.
import { STILL, clamp, ease, hash, timeline } from '../scene.js';

const STYLES = [['daybreak', 'Daybreak'], ['sigil', 'Sigil'], ['editorial', 'Editorial'], ['glass', 'Glass'], ['holo', 'Holo'], ['skyline', 'Skyline'], ['terminal', 'Terminal']], N = STYLES.length;
const MIX = [['#ee5f1c', 54], ['#3a86e8', 27], ['#1fa06a', 12], ['#9a80f0', 7]];
/** What each one wears on its feet: [leg, shoe drawn from the ankle at 0, 0 pointing right]. The Terminal comes in pyjamas and slippers. */
const FEET = {
  daybreak: ['#23202b', '<path d="M-7-6H6c2 6 14 6 17 11 2 4-1 6-4 6H-7z" fill="#ff8a3c"/><path d="M-7 8h30v4H-7z" fill="#fff"/>'],
  sigil: ['#141414', '<path d="M-8-26H7V-2c2 5 12 5 14 9v5H-8z" fill="#141414" stroke="#555" stroke-width="1.5"/>'],
  editorial: ['#2b2a28', '<path d="M-5-14H5v12H-5z" fill="#fff"/><path d="M-7-3H7c4 3 14 4 16 9v6H-7z" fill="#5a2f1c"/>'],
  glass: ['#d9b18e', '<path d="M-7-4C2-4 12 8 25 10c1 2 0 3-2 3H8L-3 4l-1 9h-3z" fill="#ff6a2b"/>'],
  holo: ['#a58bf5', '<path d="M-9-22H8V-2c3 3 13 4 15 8H-9z" fill="#c9b7ff"/><path d="M-9 4h33v9H-9z" fill="#7a5be0"/>'],
  skyline: ['#3c4a78', '<path d="M-8-12H8v9c3 4 13 3 15 9v6H-8z" fill="#e0a13a"/><path d="M-8 8h31v4H-8z" fill="#3a2a16"/>'],
  terminal: ['#8fb6d9', '<path d="M-8-4H9c8 0 15 6 15 12 0 3-2 4-4 4H-8z" fill="#e58fa8"/><circle cx="12" cy="-1" r="5" fill="#fff"/>'],
};
const ART = {
  daybreak: '<i class="us-c__a"></i>', sigil: `<svg class="us-c__a" viewBox="0 0 80 80" aria-hidden="true">${[36, 28, 20].map((r, i) => `<circle cx="40" cy="40" r="${r}" fill="none" stroke="${['#5c5c66', '#ef6a2f', '#3a86e8'][i]}" stroke-width="3" stroke-dasharray="${[2, 5, 9][i]} ${[5, 4, 3][i]}"/>`).join('')}<circle cx="40" cy="40" r="10" fill="#ef6a2f"/></svg>`,
  editorial: '', glass: '', holo: '<i class="us-c__a"></i>', terminal: '<em>~ happier usage recap</em>',
  skyline: `<svg class="us-c__a" viewBox="0 0 150 84" aria-hidden="true">${Array.from({ length: 21 }, (_, i) => { const a = i % 7, b = Math.floor(i / 7), h = 8 + hash(i, 4) * 40, x = 22 + a * 15 - b * 13 + 14, y = 50 + a * 2.4 + b * 10, hue = ['#ffb347', '#f2683c', '#c94f9b', '#6f6af0'][Math.floor(hash(i, 8) * 4)]; return `<path d="M${x} ${y - h}l10-4 9 4v${h}l-9 5-10-5z" fill="${hue}"/><path d="M${x} ${y - h}l10 4v${h + 1}l-10-5z" fill="#000" opacity=".25"/>`; }).join('')}</svg>`,
};
const card = ([id]) => `<article class="us-c__c us-c__c--${id}">${ART[id]}<small>@maya · October</small><b>412M</b><span>tokens with 4 agents</span><i class="us-c__m">${MIX.map(([hue, w]) => `<i style="flex:${w};background:${hue}"></i>`).join('')}</i><p><span><b>41</b>merged</span><span><b>318</b>hours</span><span><b>23</b>days in a row</span></p></article>`;
const leg = (id, back) => `<g data-leg="${back ? 1 : 0}"><path d="M0 0v74" stroke="${FEET[id][0]}" stroke-width="13" stroke-linecap="round"/><g transform="translate(0 76)">${FEET[id][1]}</g></g>`;
const model = (s, i) => `<div class="us-c__w" data-i="${i}">${card(s)}<svg viewBox="-60 0 120 92" aria-hidden="true"><g transform="translate(20 0)">${leg(s[0], true)}</g><g transform="translate(-20 0)">${leg(s[0], false)}</g></svg></div>`;
const FRONT = 26;
const guest = (i) => `<i style="--x:${((i + 0.5) / FRONT) * 100}%;--h:${(hash(i, 2) * 26).toFixed(0)}px" data-up="${hash(i, 6) > 0.42 ? 1 : 0}"></i>`;

export const html = `<div class="us-c"><div class="us-c__s"><i class="us-c__beam"></i><i class="us-c__floor"></i>${STYLES.map(model).join('')}<div class="us-c__f" aria-hidden="true">${Array.from({ length: FRONT }, (_, i) => guest(i)).join('')}</div></div>
  <div class="us-keys" role="group" aria-label="Seven styles">${STYLES.map(([, name], i) => `<button type="button" aria-pressed="${i === 0}">${name}</button>`).join('')}</div></div>`;

const WALK = 1.15, POSE = 2;
export function mount(host) {
  const el = host.querySelector('.us-c'), stage = el.querySelector('.us-c__s'), models = [...el.querySelectorAll('.us-c__w')], legs = models.map((m) => [...m.querySelectorAll('[data-leg]')]), keys = [...el.querySelectorAll('button')], phones = [...el.querySelectorAll('[data-up="1"]')];
  let from = 0, to = 0, since = WALK, held = false, last = '';
  const go = (i) => { from = to; const way = ((i - from) % N + N) % N; to = from + (way > N / 2 ? way - N : way); since = 0; keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i))); };
  keys.forEach((k, i) => { k.onclick = () => { held = true; go(i); if (STILL) { since = WALK; draw(0); } }; });
  const draw = (dt) => {
    since += dt; const steps = Math.max(1, Math.abs(to - from)), long = WALK * (1 + (steps - 1) * 0.35), k = ease(since / long), pos = from + (to - from) * k, going = since < long && from !== to, gap = innerWidth < 820 ? 250 : clamp(innerWidth / 5.4, 290, 390);
    models.forEach((m, i) => {
      let off = ((pos - i) % N + N) % N; if (off > N / 2) off -= N; const near = clamp(1 - Math.abs(off)), size = 0.82 + near * 0.3, hop = going ? Math.abs(Math.sin(pos * Math.PI * 3)) * 7 : 0;
      m.style.transform = `translate(${(off * gap).toFixed(1)}px, ${-hop.toFixed(1)}px) scale(${size.toFixed(3)}) rotate(${going ? (Math.sin(pos * Math.PI * 3) * 1.6).toFixed(2) : near * -2}deg)`; m.style.zIndex = Math.round(near * 10); m.style.opacity = clamp((N / 2 - Math.abs(off)) * 4);
      const swing = going ? Math.sin(pos * Math.PI * 3) * 24 : near > 0.9 ? 9 : 3; legs[i][0].style.transform = `rotate(${swing.toFixed(1)}deg)`; legs[i][1].style.transform = `rotate(${(going ? -swing : -4).toFixed(1)}deg)`;
    });
    // The front row takes its pictures while somebody poses.
    const pose = since - long, flash = pose > 0.1 && pose < 1.3 ? Math.floor(pose * 9) : -1; if (String(flash) !== last) { last = String(flash); phones.forEach((p, i) => p.toggleAttribute('data-flash', flash >= 0 && hash(i, flash + to * 3) > 0.72)); stage.toggleAttribute('data-flash', flash >= 0 && flash % 3 === 0); }
    if (!held && !STILL && since > long + POSE) go((((to + 1) % N) + N) % N);
  };
  if (STILL) since = 99;
  timeline({ el, frame: (t, dt) => draw(dt) });
}
