// The App's five pets on a trampoline that is longer than the screen. Press one and it jumps, as it does in the App; whoever lands sends the
// others up a little. Pets can be made larger. Make the marmot large, and everybody else learns to fly.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, timeline } from '../scene.js';

/** The sheets are the App's own (assets/pets): a row of idling, one of waving, one of jumping. `jump`: the frames in the air. */
const PETS = [
  { id: 'milo', name: 'Milo', says: 'Milo, a cat with a name tag. In case the cat forgets.' },
  { id: 'fury', name: 'Fury', says: 'Fury, an ibex. The bag is his own.' },
  { id: 'blink', name: 'Blink', says: 'Blink, a marmot. Usually asleep at this time of year.' },
  { id: 'oli', name: 'Oli', says: 'Oli, a black cat. Hard to find in dark mode.' },
  { id: 'titi', name: 'Titi', says: 'Titi, a tabby. Not impressed yet.' },
];
const HELLO = 'Press one. It jumps.', BIG = 'Blink at 150%. The others noticed.', G = 2300, IDLE = [1600, 110, 110, 900, 140, 1800];
const legs = Array.from({ length: 9 }, (_, i) => `<path d="M${i * 250 - 40} 26l-26 84M${i * 250 - 40} 26l26 84"/>`).join('');

export const html = `<div class="tp"><div class="tp__s"><svg class="tp__m" aria-hidden="true"><path class="tp__mat"/></svg><svg class="tp__l" viewBox="0 0 1920 120" preserveAspectRatio="xMidYMin slice" aria-hidden="true">${legs}</svg>
  ${PETS.map((p, i) => `<button type="button" class="tp__p" style="--x:${10 + i * 20}%" data-pet="${p.id}" aria-label="${p.name}. Press, and it jumps."><i><img src="/r11/media/little-things/pets/${p.id}.webp" alt="" width="1152" height="624" loading="lazy" decoding="async" draggable="false"></i></button>`).join('')}</div>
  <p class="tp__t ed-reserve"><span aria-live="polite">${HELLO}</span>${reserveHTML([BIG, ...PETS.map((p) => p.says)])}</p>
  <div class="tp__k"><button type="button" aria-pressed="false">Make Blink larger</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.tp'), stage = el.querySelector('.tp__s'), svg = el.querySelector('.tp__m'), mat = el.querySelector('.tp__mat'), text = el.querySelector('.tp__t > span'), larger = el.querySelector('.tp__k button');
  let W = 0, floor = 0, size = 0, big = false, held = false, turn = 0, next = 0.7;
  const pets = [...el.querySelectorAll('.tp__p')].map((node, i) => ({ ...PETS[i], node, skin: node.querySelector('img'), x: 0, y: 0, v: 0, k: 1, wait: [], idle: i * 700, cell: '' }));
  const mass = (p) => (p.id === 'blink' && big ? 4.2 : 1), scale = (p) => (p.id === 'blink' && big ? 1.5 : 1);
  const frame = (p, col, line) => { const cell = `${col}|${line}`; if (p.cell !== cell) { p.cell = cell; p.skin.style.transform = `translate(${(-col / 6 * 100).toFixed(3)}%, ${(-line / 3 * 100).toFixed(3)}%)`; } };
  /** Nobody leaves through the ceiling. */
  const push = (p, v) => { p.v = Math.min(v, Math.sqrt(2 * G * Math.max(60, floor - size * 1.05 * p.k))); }, jump = (p, v = 880) => push(p, Math.max(p.y > 4 ? p.v + v * 0.5 : v, p.v));
  const say = (words) => { if (text.textContent !== words) text.textContent = words; };
  pets.forEach((p) => { p.node.onclick = () => { held = true; say(p.says); if (STILL) return; jump(p); }; });
  const grow = (on) => { big = on; larger.setAttribute('aria-pressed', String(on)); larger.textContent = on ? 'Make Blink small again' : 'Make Blink larger'; };
  larger.onclick = () => { held = true; grow(!big); say(big ? BIG : HELLO); if (STILL) draw(); else if (big) setTimeout(() => jump(pets[2], 760), 260); };
  const fit = () => { W = stage.clientWidth; floor = stage.clientHeight - 96; size = clamp(W * 0.085, 62, 124); svg.setAttribute('viewBox', `0 0 ${W} ${stage.clientHeight}`); stage.style.setProperty('--size', `${size}px`); pets.forEach((p) => { p.x = parseFloat(p.node.style.getPropertyValue('--x')) / 100 * W; }); };
  const depth = (p) => Math.max(0, -p.y);
  /** The mat: a line that hangs lowest where somebody stands. */
  const draw = () => {
    if (STILL) pets.forEach((p) => { p.k = scale(p); p.y = -9 * mass(p) ** 0.7; });
    let d = ''; for (let x = -20; x <= W + 20; x += 16) { let y = floor; for (const p of pets) y += depth(p) * Math.exp(-(((x - p.x) / (size * 0.95)) ** 2)); d += `${d ? 'L' : 'M'}${x} ${y.toFixed(1)}`; } mat.setAttribute('d', d);
    for (const p of pets) { p.node.style.transform = `translate(${(p.x - size / 2).toFixed(1)}px, ${(floor - p.y - size * 1.083 + 3).toFixed(1)}px) scale(${p.k.toFixed(3)})`; if (STILL) frame(p, 0, 0); }
  };
  const step = (dt) => {
    for (const p of pets) {
      p.k += (scale(p) - p.k) * Math.min(1, dt * 9);
      for (const w of p.wait) { w.in -= dt; if (w.in <= 0 && p.y < 6) { push(p, p.v + w.v); w.v = 0; } } p.wait = p.wait.filter((w) => w.in > 0);
      const m = mass(p); p.v -= G * dt; if (p.y < 0) p.v += (-p.y * (G / 9) / m ** 0.7 - p.v * 7) * dt; const was = p.y; p.y += p.v * dt;
      if (was > 0 && p.y <= 0) { const hit = -p.v; p.v *= 0.55; if (hit > 260) for (const o of pets) if (o !== p) { const far = Math.abs(o.x - p.x) / W; o.wait.push({ in: far * 0.32, v: clamp(hit * m / mass(o) * (m > 1 ? 0.62 : 0.34) * Math.exp(-far * (m > 1 ? 0.7 : 3.4)), 0, 1150) }); } }
    }
  };
  fit(); new ResizeObserver(() => { fit(); draw(); }).observe(stage); draw(); if (STILL) return;
  timeline({ el, frame(t, dt) {
    for (let n = 0; n < 4; n++) step(dt / 4);
    if (!held && t > next) { turn += 1; const n = turn % 9; if (n === 6) { grow(true); say(BIG); next = t + 0.5; } else if (n === 7) { jump(pets[2], 800); next = t + 2.8; } else if (n === 8) { grow(false); next = t + 1; } else { const p = pets[[1, 3, 0, 4, 2, 1][n % 6]]; jump(p); say(p.says); next = t + 1.15; } }
    for (const p of pets) { if (p.y > 14) frame(p, p.v > 500 ? 1 : p.v > -500 ? 2 : p.id === 'fury' ? 2 : 3, 2); else { p.idle = (p.idle + dt * 1000) % 4660; let left = p.idle, col = 0; while (left > IDLE[col]) { left -= IDLE[col]; col += 1; } frame(p, col, 0); } }
    draw();
  } });
}
