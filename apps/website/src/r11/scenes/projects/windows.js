// The town hall. Window 5 sends you to window 3, window 3 to window 7, and window 7 would like to know who sent you. Then everything about one
// project is at one window, and nobody has to stand behind it: a project opens without an agent.
import { reserveHTML } from '../../engines/reserve.js';
import { person, somebody } from '../teams/people.js';
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { figure, keys, stage, walk, wide } from './parts.js';

const EVERY = 190;
const DOORS = ['Dev servers', 'Context', 'Code', 'Changes', 'Scripts', 'Deployments', 'Sessions', 'Memory', 'Lost property'];
/** The pages a project has, and what lies in each on this afternoon. */
const PAGES = [
  ['Overview', 'Main is up to date. 2 agents are at work.'], ['Code', 'src/cart/Badge.tsx, last touched by Codex.'], ['Changes', '3 files wait to be committed.'], ['Scripts', 'test: passed 12 minutes ago.'],
  ['Dev servers', 'web runs on localhost:41873.'], ['Deployments', 'Production has been live since Friday.'], ['Sessions', '“Fix cart badge”, open since 9:20.'], ['Context', '4 documents each session reads first.'], ['Memory', '“Prices are always in cents.”'],
];
const CLERK = ['That’s window N.', 'Try window N.', 'Who sent you? N?', 'Closed. Ask at N.', 'Do you have form N?'];
const BUSY = '<b>Ask here, then there, then here again.</b> Each of them knows one thing.', ONE = '<b>One project, one window.</b> And you don’t have to wake an agent to look.';

const shutter = '<g class="tw-sh"><rect x="-62" y="118" width="124" height="142" fill="#b9c4b2"/><path d="M-62 136h124M-62 154h124M-62 172h124M-62 190h124M-62 208h124M-62 226h124M-62 244h124" stroke="#96a48f" stroke-width="3"/></g>';
const window_ = (name, i) => `<g transform="translate(${(i - 4) * EVERY} 0)"><rect x="-72" y="106" width="144" height="164" rx="5" fill="#8b6746"/><rect x="-62" y="118" width="124" height="142" fill="#34443f"/><svg x="-50" y="142" width="100" height="118" viewBox="6 0 108 128">${person(somebody(i + 11))}</svg>${shutter}<rect x="-84" y="262" width="168" height="16" rx="3" fill="#a57f58"/><path d="M-72 278h144l-8 10H-64z" fill="#6f5036"/>
  <g class="tw-sign"><path d="M-40 28v14M40 28v14" stroke="#c9a24e" stroke-width="3"/><rect x="-74" y="40" width="148" height="56" rx="6" fill="#fdf8ea"/><text x="0" y="66" text-anchor="middle" font-size="23" font-weight="600" fill="#22352f">${i + 1}</text><text x="0" y="87" text-anchor="middle" font-size="16" fill="#4a5a53">${name}</text></g></g>`;
const HOLES = PAGES.map((p, i) => `<g class="tw-hole" transform="translate(${-248 + i * 56} 0)"><rect y="122" width="48" height="64" rx="3" fill="#2b211a"/><path d="M8 186v-34h32v34zM12 160h24M12 168h24M12 176h16" fill="#fff6df" stroke="#c7b38b" stroke-width="2"/></g>`).join('');
const DESK = `<g class="tw-one"><rect x="-292" y="96" width="584" height="180" rx="8" fill="#8b6746"/><rect x="-278" y="110" width="556" height="154" fill="#4b3a2c"/>${HOLES}<rect x="-306" y="262" width="612" height="18" rx="4" fill="#b98f63"/><path d="M-290 280h580l-14 14H-276z" fill="#6f5036"/>
  <path d="M-150 14v26M150 14v26" stroke="#c9a24e" stroke-width="4"/><rect x="-190" y="30" width="380" height="54" rx="9" fill="#fdf8ea"/><path d="M-84 47h13l6 7h20v21h-39z" fill="none" stroke="#22352f" stroke-width="3" stroke-linejoin="round"/><text x="-30" y="66" font-size="26" font-weight="600" fill="#22352f">acme/web</text>
  <g transform="translate(226 262)" class="tw-cat"><path d="M-44 0c-4-30 20-40 44-38s40 14 38 38z" fill="#e0893d"/><path d="M-20-37l4 12M-4-39l3 12M12-36l1 11" stroke="#b5662a" stroke-width="5" stroke-linecap="round"/><circle cx="-34" cy="-16" r="17" fill="#e0893d"/><path d="M-50-24l2-16 12 8zM-34-32l12-8 3 15z" fill="#e0893d"/><path d="M-43-14q4 4 8 0M-32-14q4 4 8 0" fill="none" stroke="#5a2f12" stroke-width="2.500" stroke-linecap="round"/><path d="M36-6q18 10-6 10h-40" fill="none" stroke="#e0893d" stroke-width="10" stroke-linecap="round"/></g></g>`.replace('2.500', '2.5');
const TILES = Array.from({ length: 28 }, (_, i) => `<path d="M${-1300 + i * 96} 330h48l${(i - 13.5) * 6} 140h-58z" fill="var(--tile)"/>`).join('');
const FOLDER = '<path d="M70 142h38l5 6h22v36H70z" fill="#e9b949"/><path d="M76 138h42v10H76z" fill="#fff"/>', TEA = '<path d="M84 146h22v18q0 8-11 8t-11-8z" fill="#fff"/><path d="M106 150q9 1 0 12" fill="none" stroke="#fff" stroke-width="4"/>';

export const html = `<div class="tw" data-one>${stage('tw__s', `${wide('', 470, `<rect x="-1300" width="2600" height="330" fill="var(--wall)"/><rect x="-1300" y="288" width="2600" height="42" fill="var(--panel)"/><rect x="-1300" y="322" width="2600" height="8" fill="var(--panel-2)"/><rect x="-1300" y="330" width="2600" height="140" fill="var(--floor)"/>${TILES}<g class="tw-all">${DOORS.map(window_).join('')}</g>${DESK}`)}
  <div class="tw__who" data-tea>${figure('alex', { hold: `<g class="tw-folder">${FOLDER}</g><g class="tw-tea">${TEA}</g>` })}</div>
  <p class="pj-b pj-b--r tw__say"><span>${CLERK[0].replace('N', 3)}</span></p>
  <p class="tw__paper"><b>${PAGES[4][0]}</b><span>${PAGES[4][1]}</span></p>`)}
  <div class="pj-f">${keys('Pages of the project', PAGES.map((p) => p[0]), 4)}<p class="ed-reserve"><span>${ONE}</span>${reserveHTML([BUSY, ONE])}</p></div></div>`;

const STOP = 0.95;
export function mount(host) {
  const el = host.querySelector('.tw'), who = el.querySelector('.tw__who'), say = el.querySelector('.tw__say'), sayT = say.firstElementChild, paper = el.querySelector('.tw__paper'), [title, text] = paper.children, buttons = [...el.querySelectorAll('.pj-k button')], holes = [...el.querySelectorAll('.tw-hole')], line = el.querySelector('.pj-f p span');
  let one = true, held = false, page = -1, x = 0, at = 0, wait = 0.4, n = 0, step = 0;
  const show = (i) => { if (i === page) return; page = i; press(buttons, one ? i : -1); holes.forEach((h, k) => h.toggleAttribute('data-on', k === i)); set(title, PAGES[i][0]); set(text, PAGES[i][1]); paper.classList.remove('is-in'); void paper.offsetWidth; paper.classList.add('is-in'); };
  const be = (v) => { if (v === one) return; one = v; el.toggleAttribute('data-one', v); who.toggleAttribute('data-tea', v); line.innerHTML = v ? ONE : BUSY; press(buttons, v ? page : -1); say.removeAttribute('data-on'); if (!v) { at = 0; wait = 0.4; n = 0; } };
  show(4);
  timeline({ el, len: 1e6, frame(t, dt) {
    if (STILL) return; const u = t % 21; if (!held) { be(u > 6.6); if (one) show([4, 2, 6, 3, 5][Math.floor((u - 6.6) / 2.9)] ?? 4); }
    const near = innerWidth < 820 ? [0, 1, -1, 1, 0, -1] : innerWidth < 1400 ? [0, -2, 2, -1, 1, -2] : [0, -2, 2, -3, 1, -1], to = one ? 0 : near[at % near.length] * EVERY, d = clamp(to - x, -760 * dt, 760 * dt); x += d;
    const runs = Math.abs(d) > 0.4; step += Math.abs(d) * 0.045; walk(who.firstElementChild, runs ? step : 0, runs ? 1.2 : 0); who.style.transform = `translate(${x.toFixed(1)}px, ${(runs ? -Math.abs(Math.sin(step)) * 7 : 0).toFixed(1)}px)`;
    if (!one && !runs) { if (!say.hasAttribute('data-on')) { const next = near[(at + 1) % near.length] + 5; set(sayT, CLERK[n % CLERK.length].replace('N', String(next))); say.style.setProperty('--x', `${x + 34}px`); say.classList.toggle('pj-b--l', innerWidth < 820 && x > 60); say.classList.toggle('pj-b--r', innerWidth >= 820 || x <= 60); say.setAttribute('data-on', ''); n += 1; wait = STOP; } wait -= dt; if (wait < 0) { say.removeAttribute('data-on'); at += 1; } }
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; be(true); page = -1; show(i); line.setAttribute('aria-live', 'polite'); }; });
}
