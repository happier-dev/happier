// Two minutes before a first date, and five look you over: three agents, a review engine and a friend. Each sees something else. You say what gets
// fixed and what stays; in round two they look again.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { agent, each, el, guy, put, reach, says, show, stage } from './parts.js';

/** What is found: who says it, where it is on you (in the drawing of a person, 120 by 240), and whether it is fixed unless you say otherwise. */
const FOUND = [
  { id: 'teeth', by: 'claude', name: 'Claude Code', says: 'Spinach.', x: -210, fix: true }, { id: 'tag', by: 'codex', name: 'Codex', says: 'Price tag.', x: 212, fix: true }, { id: 'paper', by: 'antigravity', name: 'Antigravity', says: 'Left shoe. Don’t ask.', x: 322, fix: true },
  { id: 'button', by: 'coderabbit', name: 'CodeRabbit', says: 'One button too high.', x: -322, fix: true }, { id: 'socks', by: 'ana', name: 'Ana, your friend', says: 'Odd socks?', x: -430, fix: false },
];
const WHO = { hair: 'curls', tint: 1, skin: 3, cloth: '#e9e4d8' };
const FLAWS = `<g class="fl fl--teeth"><path d="M54 66c3 6 9 6 12 0z" fill="#fff"/><path d="M59 66l3 4 2-4z" fill="#3f8b3f"/></g><g class="fl fl--button"><path d="M60 82v66" stroke="#b9b09c" stroke-width="2"/><path d="M52 84l8 12 9-16" fill="none" stroke="#b9b09c" stroke-width="3" stroke-linecap="round"/></g><path class="fl-ok fl-ok--button" d="M60 84v64M50 82l10 10 10-10" fill="none" stroke="#b9b09c" stroke-width="2.400" stroke-linecap="round"/><g fill="#6b6256"><circle cx="60" cy="104" r="2"/><circle cx="60" cy="120" r="2"/><circle cx="60" cy="136" r="2"/></g>
  <g class="fl fl--tag"><path d="M100 124l12 14" stroke="#6b6256" stroke-width="1.500"/><path d="M106 136h22v15h-22l-6-7z" fill="#ffd66b"/><path d="M111 141h12M111 146h8" stroke="#8a6a2a" stroke-width="1.600"/></g><path d="M43 214h16v11H43z" fill="#d8574b"/><path d="M63 214h16v11H63z" class="fl-sock"/><g class="fl fl--paper"><path d="M46 237q-22 6-34-2t-34 3" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/><path d="M40 235q-14 5-22 1" stroke="#dcdfe6" stroke-width="2" fill="none"/></g>`;
const you = guy(WHO).replace('viewBox="0 0 120 240"', 'viewBox="-30 0 180 246"').replace(/<\/svg>$/, `${FLAWS}</svg>`);
const HALL = `${each(41, (i) => `<path d="M${-1200 + i * 60} 0h30v372h-30z" class="wy-st"/>`)}<path d="M-1200 372h2400v120h-2400z" class="wy-g"/><path d="M-1200 356h2400v16h-2400z" fill="#fffaf0"/><path d="M-96 86h192v286H-96z" fill="#fffaf0"/><path d="M-82 100H82v272H-82z" class="wy-door"/><path d="M-66 118h56v96h-56zM10 118h56v96H10zM-66 234h56v112h-56zM10 234h56v112H10z" fill="none" stroke="#000" stroke-width="3" opacity=".16"/>
  <path d="M560 60v312M520 372h80" class="wy-pole"/><path d="M560 84l34 22M560 84l-34 22" class="wy-pole"/><path d="M588 104q34 10 30 90l-8 60h-46l-6-60q-2-70 30-90z" fill="#c9764f"/><path d="M700 130h150v110H700z" fill="#fffaf0"/><path d="M712 142h126v86H712z" fill="#8fb6c9"/><path d="M712 228l40-50 30 30 20-18 36 38z" fill="#5d8f5a"/><path d="M-760 120h130v170h-130z" fill="#fffaf0"/><path d="M-748 132h106v146h-106z" fill="#cfe0e6"/><path d="M-1010 372v-90h150v90z" fill="#b27c4d"/><path d="M-960 282q-10-60 26-70 34 10 26 70z" fill="#4f9b74"/>`;

const LINES = ['Five have looked. What gets fixed is up to you.', (n) => (n ? `Round two: ${['', 'one is', 'two are', 'three are', 'four are', 'all five are'][n]} gone${n < 5 ? ', and the rest stays because you said so' : ''}.` : 'Nothing was fixed, so round two finds the same again.')];
export const html = `<div class="wy wy-date">${stage(500, HALL, `${FOUND.map((f, i) => el(`wy-date__w wy-date__w--${i}`, f.x, f.by === 'ana' ? 446 : 452, f.by === 'ana' ? guy('ana') : agent(f.by), f.by === 'ana' ? 96 : 92)).join('')}${el('wy-date__y', 0, 470, you, 216)}${says('wy-date__ok', 0, 96, 'You’re good. Go!')}`)}
  <ul class="wy-date__f">${FOUND.map((f, i) => `<li style="--i:${i}"><small>${f.name}</small><b>${f.says}</b><span role="group" aria-label="${f.says} ${f.name}"><button type="button" aria-pressed="${f.fix}">Fix it</button><button type="button" aria-pressed="${!f.fix}">Leave it</button></span></li>`).join('')}</ul>
  <button type="button" class="wy-go">Fix what I chose</button><p class="wy-say" aria-live="polite">${LINES[0]}</p></div>`;

export function mount(host) {
  const root = host.querySelector('.wy-date'), q = (s) => root.querySelector(s), who = [...root.querySelectorAll('.wy-date__w')], items = [...root.querySelectorAll('.wy-date__f li')], line = q('.wy-say'), ok = q('.wy-date__ok'), go = q('.wy-go');
  const fix = FOUND.map((f) => f.fix); let round = 1, held = false, changed = 0, now = 0;
  const paint = () => {
    items.forEach((li, i) => { press([...li.querySelectorAll('button')], fix[i] ? 0 : 1); li.toggleAttribute('data-gone', round === 2 && fix[i]); });
    FOUND.forEach((f, i) => root.toggleAttribute(`data-${f.id}`, round === 2 && fix[i])); root.dataset.round = round;
    set(line, round === 1 ? LINES[0] : LINES[1](fix.filter(Boolean).length)); set(go, round === 1 ? 'Fix what I chose' : 'Look again from the start');
  };
  const turn = (r) => { if (r === round) return; round = r; changed = now; paint(); };
  items.forEach((li, i) => [...li.querySelectorAll('button')].forEach((b, k) => { b.onclick = () => { held = true; fix[i] = k === 0; round = 1; changed = now; paint(); }; }));
  go.onclick = () => { held = true; turn(round === 1 ? 2 : 1); draw(now); };
  function draw(t) {
    now = t; const u = t - changed; if (!held && !STILL && u > (round === 1 ? 5.5 : 6)) turn(round === 1 ? 2 : 1);
    const near = reach(root) < 420; who.forEach((node, i) => { const nx = [-150, 150, 214, -214, -214][i], late = clamp((t - 0.3 - i * 0.35) / 0.5), hop = Math.max(0, Math.sin(t * 6 + i * 2)) * (u < 1.2 && round === 2 ? 14 : Math.max(0, Math.sin(t * 0.8 + i) - 0.8) * 30); put(node, near ? nx : FOUND[i].x, (i === 4 ? 446 : 452) - hop - (near && i > 1 ? 40 : 0), { s: (near ? 0.74 : 1) * (0.6 + 0.4 * ease(late)), o: STILL ? 1 : late }); });
    show(ok, round === 2 && u > 0.6 && u < 4.6 ? 1 : 0); root.toggleAttribute('data-seen', STILL || t > 0.5);
  }
  paint(); timeline({ el: root, still: 9, frame: draw });
}
