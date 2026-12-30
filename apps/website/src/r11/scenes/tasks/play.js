// The school play. It is the same one every year: the same costumes, the same order on stage, the sheep before the star. Only the faces in the holes
// are new. Nobody writes it again, and nobody has to give back last year's child.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { bubble, head, keys, say, tell } from './parts.js';

const BARK = '<path d="M60 150h30v88H60z" fill="#8a5a34"/><path d="M68 160v60M80 172v54" stroke="#6b4022" stroke-width="4" stroke-linecap="round"/>', LEAVES = (c, d) => `<path d="M75 8c26 0 42 18 40 38 20 8 26 32 12 48 10 26-10 52-36 48-12 12-30 10-38-2-28 2-44-24-34-48C2 76 10 50 32 44 32 22 50 8 75 8z" fill="${c}"/><path d="M34 60q6 10 16 6M100 40q-2 10 8 14M36 116q12 8 20-2M96 126q14 2 18-10" fill="none" stroke="${d}" stroke-width="5" stroke-linecap="round"/>`;
const FEET = '<path d="M52 236c0-9 18-9 18 0zM80 236c0-9 18-9 18 0z" fill="#17161a"/>';
/** The parts, in the order they come on: name, where the face looks out, and the cardboard. 150 by 240. */
const PARTS = [
  ['The sun', 75, 92, `<path d="M75 6l12 26 24-16 2 29 29-1-15 25 26 13-26 14 15 25-29 0-2 28-24-15-12 26-12-26-24 15-2-28-29 0 15-25-26-14 26-13L8 44l29 1 2-29 24 16z" fill="#ffc93c"/><path d="M66 160h18v70H66z" fill="#c98a4b"/>`],
  ['First tree', 75, 84, `${BARK}${LEAVES('#4f9a5d', '#3b7c49')}`], ['Second tree', 75, 84, `${BARK}${LEAVES('#5fae62', '#458a4c')}`], ['Third tree', 75, 84, `${BARK}${LEAVES('#3f8a63', '#2e6d4c')}<path d="M118 116l24-26" stroke="#8a5a34" stroke-width="8" stroke-linecap="round"/><path d="M136 78c10-2 14 8 8 16-10 0-14-8-8-16z" fill="#5fae62"/>`],
  ['The sheep', 75, 92, '<path d="M44 190h12v44H44zM94 190h12v44H94z" fill="#3a342e"/><path d="M75 28c12-10 30-4 34 8 16-2 28 12 24 26 14 8 14 28 2 36 6 16-4 32-20 32 0 20-14 34-28 34-14 8-34 6-42-2-16 0-30-14-28-30-14-4-20-20-12-34-10-10-8-28 6-34-2-16 12-28 28-26 6-12 24-18 36-10z" fill="#f4efe4"/><path d="M34 62c-16-6-22 6-20 14 8 4 18 2 22-4zM116 62c16-6 22 6 20 14-8 4-18 2-22-4z" fill="#3a342e"/><path d="M40 138q8 10 18 2M92 140q10 8 18-2M66 156q9 8 18 0" fill="none" stroke="#d8cfbd" stroke-width="5" stroke-linecap="round"/>'],
  ['The fox', 75, 96, `<path d="M28 58L22 8l38 26zM122 58l6-50-38 26z" fill="#d9682c"/><path d="M75 26c36 0 56 28 54 60-2 40-26 66-54 66S23 126 21 86c-2-32 18-60 54-60z" fill="#e87a36"/><path d="M42 150h66l10 78H32z" fill="#e87a36"/><path d="M60 156h30l6 40c-10 14-32 14-42 0z" fill="#fbeede"/><path d="M116 214c26 4 34-22 26-44-4 14-16 14-28 24z" fill="#d9682c"/>${FEET}`],
  ['The star', 75, 104, '<path d="M75 10l20 52 55 3-43 34 15 54-47-31-47 31 15-54L0 65l55-3z" fill="#ffe08c"/><path d="M52 146h46l12 84H40z" fill="#fff3cd"/><path d="M52 236c0-9 18-9 18 0zM80 236c0-9 18-9 18 0z" fill="#17161a"/>'],
];
const YEARS = ['Last year', 'This year', 'Next year'], CAST = [['maya', 'claude', 'ben', 'codex', 'jules', 'jonas', 'priya'], ['opencode', 'sam', 'ana', 'claude', 'codex', 'alex', 'antigravity'], ['jules', 'codex', 'opencode', 'priya', 'ben', 'claude', 'sam']];
const LINES = ['<b>The first time, it was a lot of work.</b> Who comes on, and after whom.', '<b>Same parts, same order, other faces.</b> Nobody had to write it again.', '<b>And again.</b> Last year’s names stay with last year.'];
const costume = ([name, x, y, art], i) => `<li style="--i:${i}"><svg viewBox="0 0 150 240" aria-hidden="true"><defs><mask id="py-m${i}"><path d="M-10-10h170v260H-10z" fill="#fff"/><circle cx="${x}" cy="${y}" r="29" fill="#000"/></mask></defs><circle cx="${x}" cy="${y}" r="31" fill="#2a1115"/>${CAST.map((c, k) => `<g class="py__h" data-k="${k}" transform="translate(${x} ${y})" clip-path="url(#py-c)">${head(c[i], isTall(c[i]) ? 0.86 : 1.06)}</g>`).join('')}<g mask="url(#py-m${i})">${art}</g><circle cx="${x}" cy="${y}" r="29" fill="none" stroke="rgba(0,0,0,.28)" stroke-width="3"/></svg><b>${name}</b></li>`;
function isTall(id) { return ['claude', 'codex', 'opencode', 'antigravity'].includes(id); }

export const html = `<div class="py" data-year="1"><div class="py__s"><svg width="0" height="0" aria-hidden="true" style="position:absolute"><defs><clipPath id="py-c"><circle r="30"/></clipPath></defs></svg><i class="py__beam" aria-hidden="true"></i><ul>${PARTS.map(costume).join('')}</ul><p class="py__q" aria-hidden="true">${bubble('I’m the third tree!')}</p><i class="py__cl" data-side="l" aria-hidden="true"></i><i class="py__cl" data-side="r" aria-hidden="true"></i><i class="py__top" aria-hidden="true"></i></div>
  <svg class="py__crowd" aria-hidden="true"><defs><pattern id="py-crowd" width="420" height="96" patternUnits="userSpaceOnUse"><g fill="var(--dark)"><circle cx="44" cy="46" r="24"/><path d="M4 100c0-36 80-36 80 0z"/><circle cx="142" cy="34" r="25"/><path d="M100 100c0-46 84-46 84 0z"/><circle cx="142" cy="8" r="11"/><circle cx="246" cy="50" r="23"/><path d="M206 100c0-32 80-32 80 0z"/><circle cx="352" cy="38" r="26"/><path d="M308 100c0-42 88-42 88 0z"/></g></pattern></defs><rect width="100%" height="96" fill="url(#py-crowd)"/></svg><svg class="py__film" viewBox="0 0 90 130" aria-hidden="true"><path d="M24 130c-6-30 4-44 14-62M72 130c4-30-4-44-14-62" fill="none" stroke="var(--dark)" stroke-width="13" stroke-linecap="round"/><rect x="6" y="14" width="80" height="48" rx="7" fill="#121015"/><rect x="11" y="19" width="70" height="38" rx="3" fill="#5a1f28"/><circle cx="46" cy="34" r="9" fill="#3f8a63"/><path d="M43 42h6v12h-6z" fill="#8a5a34"/><circle cx="74" cy="25" r="2.6" fill="#ff5b4a"/></svg>
  <div class="tk-f">${keys('Which year', YEARS, 1)}${say(LINES[1], LINES)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.py'), roles = [...el.querySelectorAll('.py__s li')], curtains = [...el.querySelectorAll('.py__cl')], buttons = [...el.querySelectorAll('.tk-keys button')], says = el.querySelector('.tk-say span'), third = el.querySelector('.py__q');
  let year = STILL ? 1 : 0, held = false, since = STILL ? 9 : 0.95, to = year, auto = 0, scene;
  const dress = () => { el.dataset.year = year; tell(says, LINES[year]); }; const mark = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === to)));
  const change = (n) => { if (n === to) return; to = n; since = 0; auto = 0; mark(); if (STILL) { year = n; since = 9; dress(); } };
  scene = timeline({ el, still: 0, frame(t, dt) {
    since += dt; auto += dt; if (!held && !STILL && auto > 5) change((to + 1) % 3); if (year !== to && since > 0.5) { year = to; dress(); }
    // The curtain closes, the faces change behind it, it opens again.
    const shut = since < 0.42 ? ease(since / 0.42) : 1 - ease((since - 0.7) / 0.55); curtains.forEach((c) => { c.style.width = `calc(var(--rest) + (50.5% - var(--rest)) * ${clamp(shut).toFixed(3)})`; });
    roles.forEach((r, i) => { const u = since - 1 - i * 0.13, hop = u > 0 && u < 0.42 ? Math.sin((u / 0.42) * Math.PI) * 22 : 0, sway = Math.sin(t * 1.7 + i * 1.3) * 1.3; r.firstElementChild.style.transform = STILL ? '' : `translateY(${(-hop).toFixed(1)}px) rotate(${sway.toFixed(2)}deg)`; });
    third.toggleAttribute('data-on', STILL || (since > 2.4 && since < 5.2));
  } });
  dress(); mark(); buttons.forEach((b, i) => { b.onclick = () => { held = true; change(i); scene.redraw(); }; });
}
