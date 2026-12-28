// One code, made of dots as wide as the room. Your phone reads it, the dots cross over, and they settle as the sessions you already have.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, ink, lerp, run, set } from '../scene.js';

const N = 21, FLIGHT = 1.9;
/** A picture of a code, not a real one: three corners and dots that look right. */
const corner = (x, y) => { const f = (a, b) => { const r = Math.max(Math.abs(a - 3), Math.abs(b - 3)); return r === 3 || r <= 1; }; if (x < 8 && y < 8) return x < 7 && y < 7 && f(x, y); if (x > N - 9 && y < 8) return x > N - 8 && y < 7 && f(x - N + 7, y); if (x < 8 && y > N - 9) return x < 7 && y > N - 8 && f(x, y - N + 7); return null; };
const BITS = Array.from({ length: N * N }, (_, i) => [i % N, Math.floor(i / N)]).filter(([x, y]) => corner(x, y) ?? hash(x * 57 + y * 131, 4) > 0.48);
const SESSIONS = [['codex', 'Approve the production deploy', 'Needs you'], ['claude', 'Make webhook retries idempotent', 'Working'], ['antigravity', 'Migrate invoices to the v2 API', 'Working'], ['claude', 'Dark mode for the billing page', '42m']];
const TIMER = { ready: 'New code in 4:48', adding: 'Adding…', joined: 'Added · code closed', cancelled: 'Code cancelled' };
const STEPS = {
  ready: [['Your computer shows a code', 'One QR code for this Home. It lasts a few minutes and renews while the panel is open.'], ['Your phone scans it', 'Point the camera at the code. Or start on the phone and pair the other way.'], ['Your phone joins your Home', 'No password, no key, nothing to type.']],
  adding: [, ['Your phone scans it', 'iPhone 16 Pro scanned the code and is joining Studio MacBook.']],
  joined: [, , ['Your phone joins your Home', 'iPhone 16 Pro is on Studio MacBook’s Home. Your sessions are already there.']],
  cancelled: [, , ['Code cancelled', 'The code stopped working the moment you cancelled it.']],
};
const all = (i) => Object.values(STEPS).map((s) => s[i]).filter(Boolean);

export const html = `<div class="pr" data-s="ready"><canvas class="pr__c" aria-hidden="true"></canvas>
  <div class="pr__q"><span class="pr__box" role="img" aria-label="An example of the code your computer shows"></span><p><b>Studio MacBook · Home</b><span class="ed-reserve"><span class="tnum" data-timer>${TIMER.ready}</span>${reserveHTML(Object.values(TIMER))}</span></p></div>
  <div class="pr__h"><p class="pr__n">On iPhone 16 Pro</p><ul>${SESSIONS.map(([id, name, state]) => `<li${state === 'Needs you' ? ' data-you' : ''}>${mark(id)}<b>${name}</b><span>${state}</span></li>`).join('')}</ul></div>
  <div class="pr__a"><button type="button" class="go" data-scan>Scan with iPhone</button><button type="button" data-cancel>Cancel code</button></div>
  <ol class="pr__s">${STEPS.ready.map(([title, text], i) => `<li${i ? '' : ' data-on'}><h3 class="ed-reserve"><span>${title}</span>${reserveHTML(all(i).map((x) => x[0]))}</h3><p class="ed-reserve"><span>${text}</span>${reserveHTML(all(i).map((x) => x[1]))}</p></li>`).join('')}</ol></div>`;

export function mount(host) {
  const el = host.querySelector('.pr'), box = el.querySelector('.pr__box'), card = el.querySelector('.pr__h'), rows = [...card.querySelectorAll('li')], [scan, cancel] = el.querySelectorAll('.pr__a button'), timer = el.querySelector('[data-timer]'), steps = [...el.querySelectorAll('.pr__s li')];
  let state = 'ready', since = 0, now = 0, mine = false, W = 0, H = 0, dots = [], unit = 8;
  const go = (next) => {
    state = next; since = now; el.dataset.s = next; if (next !== 'ready') set(timer, TIMER[next]);
    steps.forEach((li, i) => { const [title, text] = STEPS[next]?.[i] || STEPS.ready[i]; set(li.querySelector('h3 > span'), title); set(li.querySelector('p > span'), text); li.toggleAttribute('data-on', i === 0 || (i === 1 && (next === 'adding' || next === 'joined')) || (i === 2 && (next === 'joined' || next === 'cancelled'))); });
    const over = next === 'joined' || next === 'cancelled'; set(scan, over ? 'Make a new code' : next === 'adding' ? 'Adding iPhone 16 Pro…' : 'Scan with iPhone'); scan.disabled = next === 'adding'; cancel.style.visibility = next === 'ready' ? '' : 'hidden'; if (STILL) scene.redraw();
  };
  scan.onclick = () => { mine = true; go(state === 'ready' ? (STILL ? 'joined' : 'adding') : 'ready'); }; cancel.onclick = () => { mine = true; go('cancelled'); };
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.15, still: 3,
    layout(w, h) {
      W = w; H = h; const o = el.getBoundingClientRect(), a = box.getBoundingClientRect(), k = card.getBoundingClientRect(); unit = a.width / N;
      dots = BITS.map(([x, y], i) => { const row = i % rows.length, r = rows[row].getBoundingClientRect(); return { x: a.left - o.left + (x + 0.5) * unit, y: a.top - o.top + (y + 0.5) * unit, tx: r.left - o.left + 34 + hash(i, 1) * (k.width - 110), ty: r.top - o.top + r.height / 2 + (hash(i, 2) - 0.5) * 12, late: hash(i, 3) * 0.7, arc: (hash(i, 5) - 0.5) * 220, fall: hash(i, 6) }; });
    },
    frame(c, t) {
      now = t; const s = t - since;
      if (!STILL && !mine) { if (state === 'ready' && s > 4) go('adding'); else if (state === 'joined' && s > 6) go('ready'); }
      if (state === 'adding' && s > FLIGHT) go('joined');
      if (state === 'ready') { const left = 288 - Math.floor(s) % 288; set(timer, `New code in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`); }
      // The room: a field of faint dots, and the light of the camera crossing it.
      const beam = state === 'adding' ? ease(s / 1.2) * (W + 400) - 200 : -999; for (let y = 14; y < H; y += 36) for (let x = 14; x < W; x += 36) { const lit = clamp(1 - Math.abs(x - beam) / 170); c.fillStyle = lit ? `rgba(255,178,74,${(0.12 + lit * 0.6).toFixed(3)})` : ink(0.09); c.fillRect(x - 1, y - 1, 2 + lit, 2 + lit); }
      dots.forEach((d) => {
        let { x, y } = d, alpha = 1, size = unit * 0.86;
        if (state === 'adding' || state === 'joined') { const k = state === 'joined' ? 1 : ease((s - 0.25 - d.late * 0.7) / 0.95); x = lerp(d.x, d.tx, k); y = lerp(d.y, d.ty, k) + Math.sin(k * Math.PI) * d.arc; size = lerp(size, 3, k); alpha = state === 'joined' ? 1 - ease(s / 0.45) : 1; } else if (state === 'cancelled') { const k = clamp((s - d.late * 0.3) / 0.9); y += k * k * 260 * (0.6 + d.fall); alpha = STILL ? 0 : 1 - k; } else if (s < 0.6 && !STILL && since) alpha = ease((s - d.late * 0.4) / 0.3);
        if (alpha > 0) { c.globalAlpha = alpha; c.fillStyle = state === 'ready' || state === 'cancelled' ? (state === 'ready' ? '#17130f' : '#ef7f7f') : '#ffb24a'; c.beginPath(); c.roundRect(x - size / 2, y - size / 2, size, size, size * 0.3); c.fill(); }
      }); c.globalAlpha = 1;
    },
  };
  run(scene);
}
