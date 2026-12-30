// A tape measure. The web page hangs on the tape, and pulling the tape makes the page wider: every width between a phone and a desktop is
// the same page, rearranging itself as it goes. Let go and it springs to the nearest of your screens.
import { mark } from '../markup.js';
import { STILL, clamp, lerp, press, timeline } from '../scene.js';

/** The project's own screens. */
const SCREENS = [['Phone', 390], ['Tablet', 834], ['Desktop', 1440]];
const MIN = 340, MAX = 1520;
const hill = '<svg class="ob__hill" viewBox="0 0 800 300" preserveAspectRatio="xMaxYMax slice" aria-hidden="true"><path d="M0 230Q180 120 400 176T800 128V300H0z" fill="#28407e"/><path d="M0 268Q240 176 470 236T800 212V300H0z" fill="#16264f"/><g transform="translate(612 96)"><path d="M0 56a48 48 0 0 1 96 0z" fill="#f4ead7"/><path d="M40 8h16v48H40z" fill="#16264f"/><path d="m46 14 30-40 12 9-30 40z" fill="#ffb54a"/><rect x="-6" y="56" width="108" height="66" fill="#e2d3b8"/><rect x="38" y="80" width="20" height="42" fill="#8d6a4a"/></g></svg>';
const sky = `<svg class="ob__sky" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${Array.from({ length: 34 }, (_, i) => `<circle cx="${(i * 97) % 400}" cy="${(i * 61) % 230}" r="${[1.4, 0.9, 2][i % 3]}" fill="#fff" opacity="${[0.9, 0.6, 0.8][i % 3]}"/>`).join('')}</svg>`;
const NIGHTS = [['Fri', 'Saturn, very low', '21:40'], ['Sat', 'Moon through the big one', '22:10'], ['Sun', 'Meteors, bring a blanket', '23:00']];

export const html = `<div class="tp" style="--v:1440">
  <div class="tp__in">
    <div class="tp__at" aria-hidden="true">${SCREENS.map(([n, w]) => `<i style="--at:${w}"><b>${n} ${w}</b></i>`).join('')}</div>
    <div class="tp__page" aria-hidden="true"><div class="ob">
      <header><b>Kite Hill</b><nav><span>Tonight</span><span>Telescopes</span><span>Visit</span></nav><i><u></u><u></u></i></header>
      <div class="ob__top">${sky}${hill}<div class="ob__w"><h4>Look up tonight</h4><p>An observatory on a hill, open whenever it is clear.</p><em>Come at ten</em></div></div>
      <ul>${NIGHTS.map(([d, s, h]) => `<li><b>${d}</b><span>${s}</span><i>${h}</i></li>`).join('')}</ul>
    </div></div>
    <div class="tp__tape" aria-hidden="true"><i></i></div>
    <button type="button" class="tp__hook" role="slider" aria-label="Width of the page" aria-valuemin="${MIN}" aria-valuemax="${MAX}" aria-valuenow="1440" aria-valuetext="Desktop, 1440"><svg viewBox="0 0 26 74" aria-hidden="true"><path d="M2 2h12a10 10 0 0 1 10 10v58h-8V14H2z" fill="#c9ced6"/><path d="M2 2h12a10 10 0 0 1 10 10v10h-8v-8H2z" fill="#eef1f5"/></svg><span></span></button>
    <div class="tp__case" aria-hidden="true"><b></b></div>
  </div>
  <div class="dsk" role="group" aria-label="Screens">${SCREENS.map(([n, w], i) => `<button type="button" aria-pressed="${i === 2}">${n} <span>${w}</span></button>`).join('')}</div>
  <p class="ds-say tp__say" aria-live="polite">${mark('claude')}<span>Claude looked at <b>Desktop 1440</b> and found nothing cut off.</span></p>
</div>`;

export function mount(host) {
  const el = host.querySelector('.tp'), hook = el.querySelector('.tp__hook'), label = hook.querySelector('span'), buttons = [...el.querySelectorAll('.dsk button')], say = el.querySelector('.tp__say span');
  let v = 1440, to = 1440, held = false, used = false, next = 0.2, step = 0, told = 2, api = null;
  /** A phone has no room for a desktop page at the same scale: there the page grows less than it says, and is shown smaller. */
  const small = () => innerWidth < 820, SPAN = 90 / 1050;
  /** How many pixels of the screen one pixel of the page takes, for the hand that pulls. */
  const scale = () => (small() ? SPAN : +getComputedStyle(el).getPropertyValue('--k'));
  const near = (x) => SCREENS.reduce((best, [, w], i) => (Math.abs(w - x) < Math.abs(SCREENS[best][1] - x) ? i : best), 0);
  const draw = () => {
    el.style.setProperty('--v', v.toFixed(1)); if (small()) { el.style.setProperty('--k', ((218 + (v - 390) * SPAN) / v).toFixed(4)); el.style.setProperty('--h', `${(390 - (v - 390) * 0.13).toFixed(0)}px`); } else { el.style.removeProperty('--k'); el.style.removeProperty('--h'); }
    const n = Math.round(v), i = near(v), on = Math.abs(SCREENS[i][1] - v) < 6;
    if (label.textContent !== String(n)) { label.textContent = String(n); hook.setAttribute('aria-valuenow', String(n)); hook.setAttribute('aria-valuetext', on ? `${SCREENS[i][0]}, ${SCREENS[i][1]}` : String(n)); }
    if (on && told !== i) { told = i; say.innerHTML = `Claude looked at <b>${SCREENS[i][0]} ${SCREENS[i][1]}</b> and found nothing cut off.`; }
  };
  const go = (i) => { to = SCREENS[i][1]; press(buttons, i); if (STILL) { v = to; draw(); } };
  buttons.forEach((b, i) => { b.onclick = () => { used = true; go(i); }; });
  hook.addEventListener('pointerdown', (e) => {
    if (e.button) return; e.preventDefault(); hook.focus({ preventScroll: true }); used = held = true; const x = e.clientX, from = v, k = scale(); hook.setPointerCapture(e.pointerId);
    const move = (m) => { v = to = clamp(from + (m.clientX - x) / k, MIN, MAX); draw(); };
    const up = () => { held = false; hook.removeEventListener('pointermove', move); hook.removeEventListener('pointerup', up); hook.removeEventListener('pointercancel', up); go(near(v)); };
    hook.addEventListener('pointermove', move); hook.addEventListener('pointerup', up); hook.addEventListener('pointercancel', up);
  });
  hook.addEventListener('keydown', (e) => { const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (!by) return; e.preventDefault(); used = true; go(clamp(near(to) + by, 0, 2)); });
  // By itself: down to the phone, back to the tablet, out to the desktop.
  api = timeline({ el, frame(t, dt) {
    if (STILL || !api) return;
    if (!used && t > next) { go([0, 1, 2, 1][step++ % 4]); next = t + 3; }
    if (!held && Math.abs(to - v) > 0.4) { v = lerp(v, to, 1 - Math.exp(-dt * 5.2)); if (Math.abs(to - v) < 1.2) v = to; draw(); }
  } });
  draw(); addEventListener('resize', draw);
}
