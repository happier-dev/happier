// Your computer as a kite. The live screen of the machine at home flies over the hills, on a string that ends in your phone, and the
// agent goes on working up there. Put a finger on the phone's trackpad and the pointer in the sky does what your finger does.
import { logo } from '../markup.js';
import { STILL, TAU, clamp, isDark, run, set, typed } from '../scene.js';
import { hand, pill, pointer, screen, spot } from './parts.js';

const STEPS = [{ to: 'name', rest: 0 }, { to: 'name', go: 0.1, text: 'Priya' }, { to: 'bread', rest: 0 }, { to: 'bread', go: 0.1, text: '1 rye loaf' }, { to: 'save', rest: 0.3 }, { to: 'save', go: 0.1, rest: 2.4 }];
const BOWS = [['⌘', '#e0574a'], ['⌥', '#f3c04b'], ['⇧', '#3f7fae'], ['⌃', '#fff6e6'], ['⌘', '#e0574a'], ['⌥', '#f3c04b']];
const cloud = (cls) => `<svg class="cuk__cl ${cls}" viewBox="0 0 220 80" aria-hidden="true"><path d="M30 76a26 26 0 0 1 2-52 40 40 0 0 1 74-8 34 34 0 0 1 56 16 23 23 0 0 1 24 44z" fill="#fff"/></svg>`;
const hills = '<svg class="cuk__hills" viewBox="0 0 1600 260" preserveAspectRatio="none" aria-hidden="true"><path d="M0 130Q230 30 520 110T1080 90T1600 120V260H0z" fill="#e0a24a"/><path d="M0 190Q300 90 700 170T1600 150V260H0z" fill="#cc7a38"/><path d="M0 236Q420 160 860 220T1600 206V260H0z" fill="#a85528"/></svg>';
const tree = (cls) => `<svg class="cuk__tree ${cls}" viewBox="0 0 90 130" aria-hidden="true"><path d="M42 128l4-60M46 92l16-16M44 84L30 70" stroke="#5a2f1c" stroke-width="6" stroke-linecap="round"/><g fill="#d9512f"><circle cx="46" cy="36" r="30"/><circle cx="24" cy="54" r="20"/><circle cx="68" cy="56" r="21"/></g><g fill="#ef7a3d"><circle cx="38" cy="28" r="12"/><circle cx="64" cy="48" r="9"/></g></svg>`;

export const html = `<div class="cuk"><div class="cuk__sky">${cloud('is-a')}${cloud('is-b')}${cloud('is-c')}${hills}${tree('is-a')}${tree('is-b')}<canvas aria-hidden="true"></canvas>
    <div class="cuk__kite" data-os="mac" aria-hidden="true"><svg class="cuk__sail" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M50 0L0 46h50z" fill="#e0574a"/><path d="M50 0l50 46H50z" fill="#f3c04b"/><path d="M0 46l50 54V46z" fill="#fff6e6"/><path d="M100 46L50 100V46z" fill="#3f7fae"/></svg>${screen(pointer('claude'))}</div>
    <div class="cuk__ph"><p class="cuk__top" aria-hidden="true"><time>9:41</time><i></i></p><p class="cuk__head"><i>${logo('claude')}</i><span><b>Monday’s orders</b><small>bakery · MacBook Pro</small></span></p>
      <div class="cuk__live" data-os="mac" aria-hidden="true">${screen(pointer('claude'))}</div>${pill('Claude is using Rye &amp; Co.', 'Typing the next order', 'Take control')}
      <p class="cuk__tabs" aria-hidden="true"><span>Direct touch</span><span class="is-on">Trackpad</span></p>
      <div class="cuk__pad" role="group" tabindex="0" aria-label="Trackpad: drag, or use the arrow keys and Enter, to move the pointer on the computer at home"><i></i><span>Drag here</span></div><p class="cuk__mods" aria-hidden="true"><i>⌘</i><i>⌥</i><i>⌃</i><i>⇧</i><i>←</i><i>↑</i><i>↓</i><i>→</i></p></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cuk'), canvas = el.querySelector('canvas'), kite = el.querySelector('.cuk__kite'), phone = el.querySelector('.cuk__ph'), pad = el.querySelector('.cuk__pad'), finger = pad.querySelector('i'), title = el.querySelector('.cu-pill b'), sub = el.querySelector('.cu-pill p span'), button = el.querySelector('.cu-pill button');
  const screens = [...el.querySelectorAll('.cu-scr')].map((scr) => ({ scr, pt: scr.querySelector('.cu-pt'), till: scr.querySelector('.cu-till'), name: scr.querySelector('[data-f="name"]'), bread: scr.querySelector('[data-f="bread"]') })), plan = hand(STEPS);
  let places = [], home = [0, 0], pin = [0, 0], big = [1, 1], mine = false, me = [0.6, 0.6], tap = 0, saved = false, drag = null, clock = 0, tilt = 0, last = 0.5, small = false;
  const take = (on) => { mine = on; el.toggleAttribute('data-you', on); set(title, on ? 'You have control' : 'Claude is using Rye & Co.'); set(sub, on ? 'Claude is paused until you hand back' : 'Typing the next order'); set(button.querySelector('span'), on ? 'Hand back' : 'Take control'); if (!on) clock = 0; if (on) saved = false; };
  const click = () => { tap = 0.2; const { scr, till } = screens[0], n = till.querySelector('[data-t="save"]'), [x, y] = spot(n, scr, 0, 0), px = me[0] * scr.offsetWidth, py = me[1] * scr.offsetHeight; if (px > x - 8 && px < x + n.offsetWidth + 8 && py > y - 8 && py < y + n.offsetHeight + 8) saved = true; };
  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    layout() {
      const box = canvas.getBoundingClientRect(); home = [kite.offsetLeft, kite.offsetTop]; big = [kite.offsetWidth, kite.offsetHeight]; const p = phone.getBoundingClientRect(); small = box.width < 820; pin = small ? [p.left - box.left + p.width / 2, p.top - box.top + 4] : [p.right - box.left - 3, p.top - box.top + 150];
      places = screens.map(({ scr }) => { const all = { rest: [scr.offsetWidth * 0.75, scr.offsetHeight * 0.8] }; for (const n of scr.querySelectorAll('[data-t]')) all[n.dataset.t] = spot(n, scr, 0.55, 0.62); return all; });
    },
    frame(c, t, dt) {
      if (!places.length) return; if (!mine) clock = STILL ? plan.len - 0.2 : (clock + dt) % plan.len; tap = Math.max(0, tap - dt);
      let frac = 0.5;
      screens.forEach((s, i) => {
        const p = plan.at(clock, places[i]), W = s.scr.offsetWidth, H = s.scr.offsetHeight, x = mine ? me[0] * W : p.x, y = mine ? me[1] * H : p.y, down = mine ? tap > 0 : p.down;
        s.pt.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${down ? 0.84 : 1})`; if (!i) { frac = x / W; if (!mine) me = [x / W, y / H]; }
        typed(s.name, 'Priya', mine ? 1 : p.step < 1 ? 0 : p.typed(1)); typed(s.bread, '1 rye loaf', mine ? 1 : p.step < 3 ? 0 : p.typed(3)); s.till.toggleAttribute('data-saved', mine ? saved : p.done(4));
      });
      finger.style.transform = `translate(${(me[0] * (pad.clientWidth - 30)).toFixed(1)}px,${(me[1] * (pad.clientHeight - 30)).toFixed(1)}px)`;
      // The wind, and a pull on one side whenever the pointer runs there.
      tilt += ((frac - 0.5) * 7 + clamp((frac - last) * 260, -5, 5) - tilt) * clamp(dt * 3); last = frac;
      const dx = Math.sin(t * 0.7) * (small ? 5 : 16) + Math.sin(t * 1.9) * 3, dy = Math.sin(t * 1.1 + 1) * (small ? 5 : 11), r = -5 + Math.sin(t * 0.9) * 2.4 + tilt; kite.style.transform = `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px) rotate(${r.toFixed(2)}deg)`;
      const cx = home[0] + big[0] / 2 + dx, cy = home[1] + big[1] / 2 + dy, a = (r * Math.PI) / 180, at = (x, y) => [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
      const foot = at(0, big[1] * 0.78); c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = isDark() ? 'rgba(251,243,232,.7)' : 'rgba(40,30,30,.75)'; c.lineWidth = 1.6;
      c.beginPath(); c.moveTo(...at(0, 0)); c.quadraticCurveTo(...(small ? [pin[0] + 60, pin[1] - 20] : [pin[0] + 120, pin[1] + 130 + Math.sin(t * 1.4) * 14]), ...pin); c.stroke();
      // Its tail: the keys that stay on.
      const from = foot, size = small ? 12 : 17, gap = small ? 30 : 46, pts = [from]; for (let i = 1; i <= BOWS.length; i++) { const w = Math.sin(t * 2.4 - i * 0.8) * (5 + i * 2.4); pts.push([from[0] + i * gap, from[1] + Math.sin(i * 0.75) * gap * 0.5 + w]); }
      c.beginPath(); c.moveTo(...from); for (const p of pts.slice(1)) c.lineTo(...p); c.stroke(); c.font = `600 ${size * 0.86}px Inter, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
      BOWS.forEach(([key, hue], i) => { const [x, y] = pts[i + 1]; c.save(); c.translate(x, y); c.rotate(1.35 + Math.sin(t * 2.4 - i) * 0.25); c.fillStyle = hue; c.beginPath(); c.moveTo(0, 0); c.lineTo(-size * 1.5, -size * 0.8); c.lineTo(-size * 1.5, size * 0.8); c.closePath(); c.moveTo(0, 0); c.lineTo(size * 1.5, -size * 0.8); c.lineTo(size * 1.5, size * 0.8); c.closePath(); c.fill(); c.beginPath(); c.arc(0, 0, size * 0.72, 0, TAU); c.fill(); c.fillStyle = '#26231f'; c.rotate(-1.35); c.fillText(key, 0, 1); c.restore(); });
    },
  };
  const move = (dx, dy) => { me = [clamp(me[0] + dx, 0.01, 0.97), clamp(me[1] + dy, 0.02, 0.95)]; if (STILL) scene.redraw(); };
  button.onclick = () => { take(!mine); if (STILL) scene.redraw(); };
  pad.addEventListener('pointerdown', (e) => { if (!mine) take(true); drag = { x: e.clientX, y: e.clientY, far: 0 }; pad.setPointerCapture(e.pointerId); });
  pad.addEventListener('pointermove', (e) => { if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag = { x: e.clientX, y: e.clientY, far: drag.far + Math.abs(dx) + Math.abs(dy) }; move((dx / pad.clientWidth) * 1.15, (dy / pad.clientHeight) * 1.15); });
  for (const end of ['pointerup', 'pointercancel']) pad.addEventListener(end, () => { if (drag && drag.far < 5) { click(); if (STILL) scene.redraw(); } drag = null; });
  pad.addEventListener('keydown', (e) => { const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!by && e.key !== 'Enter') return; e.preventDefault(); if (!mine) take(true); if (by) move(by[0] * 0.035, by[1] * 0.05); else { click(); if (STILL) scene.redraw(); } });
  return run(scene);
}
