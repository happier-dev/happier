// The bench in the park, and everybody has carved something into it. Here each slat is a line of code, and beside it stands who did it and when; the last two
// aren't committed yet, and they name the answer they come from. The card is the app's own (files.blame), and so is what it says.
import { icon, mark } from '../../engines/aui.js';
import { STILL, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { line, stage, tell } from './parts.js';

/** [the line, whose, what the card says, its second line, what you can open] */
const LINES = [
  ['const sale = season === "winter";', 'maya', 'Maya', '3 weeks ago · Winter sale, first try', 'Open commit'],
  ['if (!sale) return price;', 'jonas', 'Jonas', 'Yesterday · No sale without a season', 'Open commit'],
  ['const off = price * 0.2;', 'claude', 'Claude, turn 14', 'Not committed yet. Written in “Winter sale in the cart” at 9:41. Asked by Maya.', 'Open turn'],
  ['return round5(price - off);', 'codex', 'Codex, turn 3', 'Not committed yet. Written in “Prices in five-cent steps” at 10:06. Asked by Jonas.', 'Open turn'],
];
const isAgent = (id) => id === 'claude' || id === 'codex';
const face = (id) => (isAgent(id) ? `<i class="gb__i" data-a="${id}">${mark(id, 18)}</i>` : `<i class="gb__i gb__p">${person(id)}</i>`);
const card = ([, who, name, text, act], i) => `<span class="gb__h">${face(who)}<b>${name}</b><small>Line ${12 + i}</small></span><span class="gb__t">${text}</span><span class="gb__a">${icon(isAgent(who) ? 'chat' : 'branch', 14)}${act}</span>`;
const tree = (x, k) => `<g transform="translate(${x} 452) scale(${k})"><path d="M-13 0v-120h26V0z" fill="#7a5134"/><circle cy="-190" r="92" fill="var(--leaf)"/><circle cx="-66" cy="-142" r="62" fill="var(--leaf)"/><circle cx="66" cy="-142" r="62" fill="var(--leaf-2)"/></g>`;
const pigeon = '<g class="gb-pg"><path d="M-26-14q4-22 28-20 16 2 34 16-14 14-36 14-22 0-26-10z" fill="#8b93a5"/><path d="M-8-16q14-12 34-2-14 12-34 2z" fill="#6d7488"/><circle class="gb-hd" cx="-22" cy="-34" r="10" fill="#5f6f8a"/><path class="gb-hd" d="M-31-35l-9 4 9 3z" fill="#e0a64a"/><path d="M-2-6v8M8-6v8" stroke="#e58a6a" stroke-width="3"/></g>';

const SAYS = ['<b>You did, three weeks ago.</b> The commit is one press away.', '<b>Somebody on your team.</b> With the reason they gave.', '<b>An agent, in its fourteenth answer.</b> Open it and read what it was asked for.', '<b>Another agent, in another session.</b> And you know whose request it was.'];
export const html = `<div class="gb" data-i="2">${stage('gb__s', 524, `<path d="M-1000 330q300-60 640-20t700-20 660 10v270h-2000z" fill="var(--lawn)"/>${tree(-760, 1.15)}${tree(-540, 0.85)}${tree(640, 1)}${tree(860, 1.25)}<path d="M-1000 470h2000v90h-2000z" fill="var(--way)"/><path d="M-372 96h26v366h-26zM346 96h26v366h-26z" fill="#2c3242"/><path d="M-404 440h90v22h-90zM314 440h90v22h-90z" fill="#2c3242"/><path d="M-392 352h784v24h-784z" fill="#8f5733"/><path d="M-392 376h784v8h-784z" fill="#5f3820"/><g transform="translate(300 92)">${pigeon}</g><g transform="translate(-470 494) scale(-1 1)">${pigeon}</g>`)}
    <div class="gb__b">${LINES.map((l, i) => `<button type="button" class="gb__line" aria-pressed="${i === 2}"><code>${l[0].replace(/"/g, '&quot;')}</code>${face(l[1])}</button>`).join('')}</div>
    <p class="gb__card aui" aria-live="polite">${card(LINES[2], 2)}</p>
  ${line([SAYS[2], SAYS[0], SAYS[1], SAYS[3]])}</div>`;

export function mount(host) {
  const el = host.querySelector('.gb'), buttons = [...el.querySelectorAll('.gb__line')], box = el.querySelector('.gb__card'), text = el.querySelector('.gi-l > span'), birds = [...el.querySelectorAll('.gb-pg')]; let at = 2, since = 1.7, held = false;
  const show = (i, by) => { held ||= by; since = 0; if (at === i && box.dataset.on) return; at = i; box.dataset.on = '1'; el.dataset.i = i; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); box.innerHTML = card(LINES[i], i); tell(text, SAYS[i], false); };
  buttons.forEach((b, i) => { b.onclick = () => show(i, true); b.onpointerenter = (e) => { if (e.pointerType === 'mouse') show(i, true); }; });
  if (STILL) return;
  timeline({ el, frame(t, dt) { since += dt; if (!held && since > 2.5) show((at + 1) % LINES.length, false); birds.forEach((b, i) => { const p = Math.sin(t * 2.3 + i * 2) > 0.7 ? 12 : 0; b.style.transform = `rotate(${p}deg)`; }); } });
}
