// The cinema, seen from the screen. Three people have a ticket for seat 3000, and all three sit on it: three dev servers that want the same port.
// Then each worktree gets numbers of its own, everybody sits down, and the row behind sees the film again. The numbers are those in the app's picture below.
import { reserveHTML } from '../../engines/reserve.js';
import { person, somebody } from '../teams/people.js';
import { STILL, press, set, timeline } from '../scene.js';
import { keys, says, stage, wide } from './parts.js';

const CAST = [{ who: 'maya', branch: 'main', port: '40215' }, { who: 'ben', branch: 'fix-cart-badge', port: '41873' }, { who: 'sam', branch: 'checkout-v2', port: '45530' }];
const TAKEN = '3000', PITCH = 140;
/** A seat behind a person, 124 wide, its back's top at y. */
const seat = (x, y, s, c, edge) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-60 170V28q0-26 26-26h68q26 0 26 26v142z" fill="${c}"/><path d="M-48 170V34q0-20 20-20h56q20 0 20 20v136z" fill="none" stroke="${edge}" stroke-width="3"/></g>`;
const inner = (n) => person(somebody(n)).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
/** Somebody in a row further back; the one in the last row has gone to sleep. */
const back = (n, x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><g class="ci-back${Math.abs(x) < 210 ? (x < 0 ? ' ci-back--l' : ' ci-back--r') : ''}"><g transform="translate(-60 0)">${inner(n)}</g></g></g>`;
const ROWS = `<g opacity=".34">${Array.from({ length: 23 }, (_, i) => `${seat((i - 11) * 96, 96, 0.7, '#6a2440', '#7d3150')}${(i * 7) % 5 > 1 ? back(i + 3, (i - 11) * 96, 72, 0.66) : ''}`).join('')}</g><rect x="-1300" y="176" width="2600" height="304" fill="#241732"/>
  <g opacity=".72">${Array.from({ length: 19 }, (_, i) => `${seat((i - 9) * 118, 180, 0.86, '#86284a', '#a03a5e')}${(i * 5) % 7 > 1 ? back(i + 30, (i - 9) * 118, 158, 0.8) : ''}`).join('')}</g><rect x="-1300" y="290" width="2600" height="190" fill="#2a1a38"/>`;
const FRONT = Array.from({ length: 17 }, (_, i) => `<path d="M${(i - 8) * PITCH - 78} 480v-92q0-10 10-10h4q10 0 10 10v92z" fill="#5a1b34"/>`).join('');
const LEGS = '<g class="ci-legs"><path d="M31 74q-10 22-8 48M89 74q10 22 8 48" fill="none" stroke="#39406b" stroke-width="17" stroke-linecap="round"/><path d="M10 134c0-12 24-14 24 0zM86 134c0-14 24-12 24 0z" fill="#17161a"/></g>';

const ONE = '<b>Port 3000 is already in use.</b> By somebody who is right, too.', OWN = '<b>Numbers of its own for each worktree.</b> All three run at once.';
export const html = `<div class="ci" data-own>${stage('ci__s', `${wide('', 480, `<rect x="-1300" width="2600" height="480" fill="#1d1430"/><path class="ci-light" d="M-1300 480L-260-40h520L1300 480z" fill="#7f8fd8" opacity=".12"/>${ROWS}${Array.from({ length: 17 }, (_, i) => seat((i - 8) * PITCH, 296, 1.1, '#b5304f', '#d1506c')).join('')}`)}
  ${CAST.map((c, i) => `<div class="ci__p" style="transform:translateX(${(i - 1) * PITCH}px)">${person(c.who).replace('</svg>', `${i < 2 ? LEGS : ''}</svg>`)}<p class="ci__t"><b>${c.port}</b><span>${c.branch}</span></p></div>`).join('')}
  <svg class="ci__front pj-bg" viewBox="-1300 0 2600 480" width="2600" height="480" aria-hidden="true">${FRONT}</svg>
  ${says('I think that’s my seat.', 34, 78, { cls: 'ci__a' })}${says('3000. It says so here.', -34, 286, { side: 'l', cls: 'ci__b' })}${says('Finally.', 122, 154, { cls: 'ci__c' })}`)}
  <div class="pj-f">${keys('Ports', ['Port 3000 for all', 'Own ports'], 1)}<p class="ed-reserve"><span aria-live="polite">${OWN}</span>${reserveHTML([ONE, OWN])}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ci'), people = [...el.querySelectorAll('.ci__p')], tickets = people.map((p) => p.querySelector('.ci__t')), [A, B, C] = ['a', 'b', 'c'].map((k) => el.querySelector(`.ci__${k}`)), buttons = [...el.querySelectorAll('.pj-k button')], line = el.querySelector('.pj-f p span');
  let own = true, held = false, since = STILL ? 9 : 0;
  // Bottom, middle, top of the pile; and the seats they get. On a phone the seats beside each other are all that fits.
  const PILE = [[0, 0], [9, -92], [-8, -184]], ORDER = [1, 0, 2];
  const lay = (t) => people.forEach((p, i) => { const j = STILL || own ? 0 : Math.sin(t * 2.6 + i) * (2 + i * 5), at = [-1, 0, 1][i] * PITCH * (innerWidth < 1100 ? 1 : 2), [x, y] = own ? [at, 0] : PILE[ORDER[i]]; p.style.transform = `translate(${(x + j).toFixed(1)}px, ${y}px) rotate(${(j * 0.35).toFixed(2)}deg)`; p.style.zIndex = own ? 5 : 5 - ORDER[i]; p.style.transitionDuration = since < 0.8 ? '' : '0s'; });
  const be = (v) => { if (v === own) return; own = v; since = 0; el.toggleAttribute('data-own', v); press(buttons, +v); line.innerHTML = v ? OWN : ONE; tickets.forEach((t, i) => { set(t.firstElementChild, v ? CAST[i].port : TAKEN); t.classList.toggle('is-new', v); }); };
  const scene = timeline({ el, len: 1e6, still: 9, frame(t, dt) {
    since += dt; if (!held && !STILL) be(t % 16 > 5.8); lay(t);
    A.toggleAttribute('data-on', !own && since > 0.7); B.toggleAttribute('data-on', !own && since > 2.1); C.toggleAttribute('data-on', own && since > 1.1 && since < 6);
  } });
  buttons.forEach((k, i) => { k.onclick = () => { held = true; be(!!i); if (STILL) { since = 9; scene.redraw(); } }; });
}
