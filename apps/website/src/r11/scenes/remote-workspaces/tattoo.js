// A tattoo parlour. The agent draws on a practice arm first: that is the copy on your machine. You look, spot the spelling mistake, and only
// what you ticked goes on the real arm, which is the folder on the server.
import { reserveHTML } from '../../engines/reserve.js';
import { icon } from '../../engines/aui.js';
import { logo } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';

const INKS = [
  { file: 'refresh.go', art: '<path d="M50 84C10 56 14 22 36 22c8 0 12 5 14 11 2-6 6-11 14-11 22 0 26 34-14 62z" fill="#c9443a"/><path d="M8 52l12-8h60l12 8-12 9H20z" fill="#f3e6c8"/><text x="50" y="57" text-anchor="middle">MUM</text>' },
  { file: 'client.go', art: '<path d="M92 26C76 24 66 30 58 42 44 26 26 20 8 22c10 6 16 14 20 24-6 2-12 6-16 12 10 0 20 2 28 0-2 10 0 18 6 28 4-10 10-14 16-20 14-4 20-16 20-28z" fill="#33507f"/><path d="M58 48c0 10-8 18-18 16 8-2 14-8 18-16z" fill="#c9443a"/><circle cx="76" cy="33" r="2.4" fill="#fff"/>' },
  { file: 'clock.go', art: '<path d="M50 26v56M34 38h32M16 58c2 18 16 28 34 28s32-10 34-28M10 66l7-10 10 7M90 66l-7-10-10 7" fill="none" stroke="#2c4a45" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="50" cy="17" r="8" fill="none" stroke="#2c4a45" stroke-width="6"/>' },
  { file: 'motto.txt', bad: true, art: '<path d="M4 40l12-6h68l12 6-8 10 8 12-12-4H16L4 62l8-12z" fill="#f3e6c8" stroke="#2c4a45" stroke-width="3" stroke-linejoin="round"/><text x="50" y="50" text-anchor="middle" class="is-s" textLength="66" lengthAdjust="spacingAndGlyphs">NO REGERTS</text>' },
];
const art = (i) => `<svg viewBox="0 0 100 100" aria-hidden="true">${INKS[i].art}</svg>`;
const count = (n) => `Apply ${n} file${n === 1 ? '' : 's'}`;
const says = { draw: 'The agent works on the copy. Nobody touches the real arm.', look: 'Look at every one before it counts. Is that how you spell “regrets”?', done: (n) => `${n} of 4 went to api-dev. What you left out stays on the copy.` };
/** An arm that reaches in from the edge: rubber with a seam for the copy, skin with a rolled sleeve for the real one. */
const arm = (real) => `<span class="rta__arm" aria-hidden="true"><i class="fore">${real ? '<i class="cuff"></i>' : '<i class="seam"></i>'}</i><svg viewBox="0 0 270 210"><path class="skin" d="M0 34h70c40-4 70-10 100-8 14 2 20 12 18 24l-2 116c0 14-10 22-26 22-34 0-60-10-92-12H0z"/><g class="skin"><rect x="150" y="26" width="98" height="37" rx="18"/><rect x="150" y="66" width="116" height="37" rx="18"/><rect x="150" y="106" width="110" height="37" rx="18"/><rect x="150" y="146" width="88" height="35" rx="17"/></g><path class="thumb" d="M40 40C60 6 100-14 138-8c28 5 26 36 2 40-24 4-34 14-44 40z"/><path class="line" d="M168 64h62M168 104h70M168 144h58M98 70c8-20 20-32 40-37"/></svg></span>`;
const NEEDLE = `<span class="rta__me" aria-hidden="true"><svg viewBox="0 0 120 120"><path d="M8 112L34 78" stroke="#c9ccd2" stroke-width="4" stroke-linecap="round"/><path d="M28 86l20-24 14 12-20 22z" fill="#3a3f4b"/><rect x="50" y="30" width="44" height="38" rx="12" transform="rotate(-40 72 49)" fill="#59616f"/><path d="M96 24c14-14 18-20 24-24" stroke="#3a3f4b" stroke-width="5" fill="none"/></svg><i>${logo('claude')}</i></span>`;
export const html = `<div class="rta" data-at="done"><div class="rta__a is-copy">${arm(false)}<p><b>The copy</b>on studio-mac</p><ul>${INKS.map((k, i) => `<li${k.bad ? ' data-bad' : ' data-in'} data-ink><button type="button" aria-pressed="${!k.bad}" aria-label="Bring back ${k.file}">${art(i)}<span><i>${icon('check', 13)}</i>${k.file}</span></button></li>`).join('')}</ul>${NEEDLE}</div>
  <div class="rta__a is-real">${arm(true)}<p><b>The real one</b>api-dev</p><ul>${INKS.map((k, i) => `<li${k.bad ? '' : ' data-ink'}>${art(i)}</li>`).join('')}</ul></div>
  <div class="rta__k"><button type="button"><span>Start over</span></button></div>
  <p class="rw-say ed-reserve"><span aria-live="polite">${says.done(3)}</span>${reserveHTML([says.draw, says.look, says.done(3)])}</p></div>`;

/** Seconds: each drawing, how long you look, each one on the real arm, and the rest. */
const DRAW = 0.55, LOOK = 2.6, REAL = 0.3, REST = 3.6;
export function mount(host) {
  const el = host.querySelector('.rta'), copy = [...el.querySelectorAll('.is-copy li')], real = [...el.querySelectorAll('.is-real li')], ticks = copy.map((c) => c.firstElementChild), needle = el.querySelector('.rta__me'), go = el.querySelector('.rta__k button'), say = el.querySelector('.rw-say span');
  let since = 0, applied = STILL ? 0 : null, held = false, spots = null;
  const chosen = () => ticks.filter((b) => b.getAttribute('aria-pressed') === 'true').length;
  const scene = timeline({ el, frame(t) {
    if (!spots) { const b = needle.parentElement.getBoundingClientRect(); spots = copy.map((c) => { const r = c.getBoundingClientRect(); return [r.left - b.left + r.width * 0.5, r.top - b.top + r.height * 0.42]; }); }
    const u = STILL ? 60 : t - since, drawn = u / DRAW, ready = drawn >= 4, done = applied !== null, v = done ? (STILL ? 60 : t - applied) : 0;
    copy.forEach((c, i) => c.toggleAttribute('data-ink', drawn > i + 0.35));
    const n = Math.min(3, Math.floor(drawn)), at = spots[n]; needle.style.opacity = ready ? 0 : 1; needle.style.transform = `translate(${(at[0] + Math.sin(t * 9) * 16).toFixed(1)}px, ${(at[1] + Math.cos(t * 13) * 12).toFixed(1)}px)`;
    let k = 0; real.forEach((r, i) => { const wants = ticks[i].getAttribute('aria-pressed') === 'true'; r.toggleAttribute('data-ink', done && wants && v > (k + 1) * REAL); if (wants) k += 1; });
    const at2 = !ready ? 'draw' : done ? 'done' : 'look'; if (el.dataset.at !== at2) el.dataset.at = at2; set(say, at2 === 'done' ? says.done(chosen()) : says[at2]); set(go.firstElementChild, at2 === 'done' ? 'Start over' : count(chosen())); go.disabled = !ready;
    if (STILL) return; if (ready && !done && !held && u > DRAW * 4 + LOOK) applied = t; if (done && !held && v > REST + 1) again();
  } });
  function again() { since = scene.t; applied = null; if (!STILL) ticks.forEach((b, i) => { b.setAttribute('aria-pressed', String(!INKS[i].bad)); copy[i].toggleAttribute('data-in', !INKS[i].bad); }); }
  go.onclick = () => { if (applied !== null) { again(); held = false; } else { applied = scene.t; held = false; } scene.redraw(); };
  ticks.forEach((b, i) => { b.onclick = () => { held = true; if (applied !== null) applied = null; const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); copy[i].toggleAttribute('data-in', on); scene.redraw(); }; });
  const anew = () => { spots = null; scene.redraw(); }; addEventListener('resize', () => setTimeout(anew, 140)); document.fonts?.ready.then(anew);
}
