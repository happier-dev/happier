// The luggage belt at the airport, and everybody has the same black suitcase. Nobody says anything: two pull at one, and another goes round for ever. Or whoever
// takes one has it: the moment a hand is on it, a tag with a name hangs there, and the next one takes the next. (Tasks: one take, one holder.)
import { sign } from '../teams/people.js';
import { STILL, clamp, press, timeline } from '../scene.js';
import { T, at, bot, keys, kind, line, moved, on, put, quote, say, stage } from './parts.js';

const N = 18, GAP = 142, X = Array.from({ length: N }, (_, i) => (i - (N - 1) / 2) * GAP), BELT = 408, LONG = N * GAP;
const SAYS = ['<b>Nobody says anything.</b> Two do the same piece, and nobody does the next one.', '<b>Whoever takes it has it.</b> The others see the name on it and take the next.'];
const CASE = (id) => `<svg viewBox="0 0 96 96" aria-hidden="true"><path d="M36 18V6h24v12" fill="none" stroke="#5b6072" stroke-width="5"/><rect x="6" y="16" width="84" height="70" rx="11" fill="var(--case)"/><path d="M22 18v66M36 18v66M60 18v66M74 18v66" stroke="var(--case-2)" stroke-width="4"/><rect x="14" y="85" width="12" height="9" rx="3" fill="#5b6072"/><rect x="70" y="85" width="12" height="9" rx="3" fill="#5b6072"/><g class="bl-tag"><path d="M52 14q8 8 6 16" fill="none" stroke="#fff" stroke-width="2.500"/><rect x="40" y="29" width="38" height="46" rx="7" fill="#ffd45a"/><circle cx="59" cy="36" r="3" fill="#8a6a1c"/>${sign(id, 46, 42, 26, '#1a1c2e')}</g></svg>`;
const BACK = `<path d="M-1300-60h2600v640h-2600z" fill="var(--wall)"/><path d="M-1300 330h2600v230h-2600z" fill="var(--floor)"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${-1270 + i * 292} 20h252v150h-252z" fill="var(--glass)"/>`).join('')}<path d="M-1300 96q300-40 620 0t700-6 620 6 660-4v78h-2600z" fill="var(--cloud)" opacity=".7"/>${[-900, 260, 980].map((x, i) => `<g transform="translate(${x} ${74 + i * 14}) scale(${1 - i * 0.16})"><path d="M-70 6q70-26 130-4 18 4 0 12-60 10-130-2z" fill="#fff"/><path d="M-10 2l-34-26h16l46 24zM-60 2l-14-22h13l20 20z" fill="#e4794f"/></g>`).join('')}
  <g transform="translate(0 40)"><rect x="-150" width="300" height="58" rx="10" fill="#1d2130"/>${T(-34, 37, 'Belt 4', { size: 24, fill: '#ffd45a', weight: 600 })}<g transform="translate(66 14)" fill="none" stroke="#ffd45a" stroke-width="3.500"><path d="M8 6V0h12v6"/><rect y="6" width="28" height="22" rx="4"/></g></g><path d="M-90-80v120M90-80v120" stroke="#1d2130" stroke-width="6"/>`;
const FRONT = `<path d="M-1300 ${BELT + 26}h2600v44h-2600z" fill="var(--steel)"/><path d="M-1300 ${BELT + 26}h2600v7h-2600z" fill="var(--steel-2)"/><path d="M-1300 ${BELT + 70}h2600v12h-2600z" fill="rgba(0, 0, 0, .16)"/>`;

export const html = `<div class="bl" data-tags>${stage(540, BACK, `
    ${X.map((x, i) => put('bl__a', x, BELT - 8, 104, bot(kind(i * 3 + 2)), ` data-i="${i}"`)).join('')}
    <svg class="pa-v bl__belt" viewBox="-1300 0 2600 540" aria-hidden="true"><path d="M-1300 ${BELT - 16}h2600v44h-2600z" fill="#33384a"/><g class="bl-slats">${Array.from({ length: 48 }, (_, i) => `<path d="M${-1370 + i * 58} ${BELT - 16}l-14 44" stroke="#22263a" stroke-width="4"/>`).join('')}</g></svg>
    ${X.map((x, i) => moved(put('bl__s', x, BELT + 14, 84, CASE(kind(i * 3 + 2)), ` data-mine data-i="${i}"`), 'transform:translate(0, -16px)')).join('')}
    ${quote('bl__q', X[6] + 40, 236, 'That’s mine.')}${quote('bl__q', X[7] + 40, 188, 'No, mine.')}${quote('bl__q', X[9] + 12, 236, 'Got one.')}${quote('bl__q', X[6] + 12, 236, 'Then I’ll take this one.')}`, FRONT)}
  ${keys('How they share the work', ['Nobody says anything', 'Whoever takes it has it'], 1)}${line(SAYS[1], SAYS)}</div>`;

const LEN = [3.6, 6.2];
export function mount(host) {
  const el = host.querySelector('.bl'), all = (s) => [...el.querySelectorAll(s)], folk = all('.bl__a'), cases = all('.bl__s'), slats = el.querySelector('.bl-slats'), quotes = all('.bl__q'), buttons = all('.pa-k button'), text = el.querySelector('.pa-say > span');
  let way = STILL ? 1 : 0, since = STILL ? 4 : 0, hold = 0, roll = 0;
  const show = () => { press(buttons, way); say(text, SAYS[way]); on(el, 'data-tags', way); };
  const go = (n, mine) => { way = n; since = STILL ? 4 : 0; hold = mine ? 4 : 0; show(); if (STILL) frame(0, 0); };
  buttons.forEach((b, i) => { b.onclick = () => go(i, true); });
  const n = (v) => v.toFixed(1);
  function frame(t, dt) {
    since += dt; if (!STILL && since > LEN[way] + hold) go(1 - way); roll += dt * 74; slats.style.transform = `translateX(${n(roll % 58)}px)`;
    const pull = way === 0 ? clamp((since - 0.25) * 4) : 0;
    X.forEach((x, i) => {
      // Without names every second agent goes for its neighbour's suitcase. With names each lifts its own, one after the other.
      const pair = i - (i % 2), left = i % 2 === 0, tug = Math.sin(t * 9 + pair), mineAt = 0.35 + ((i * 7) % N) * 0.13, up = way === 1 ? clamp((since - mineAt) * 3.4) * clamp((LEN[1] + hold - since) * 4) : 0, away = way === 1 ? up : 0;
      at(folk[i], way === 0 ? `translate(${n((left ? 1 : -1) * 15 * pull + tug * 5 * pull)}px, 0) rotate(${n((left ? -1 : 1) * 9 * pull + tug * 5 * pull)}deg)` : `translateY(${n(-Math.sin(clamp((since - mineAt) * 2.4) * Math.PI) * 14)}px) rotate(${n(Math.sin(t * 1.6 + i) * 1.4)}deg)`);
      const free = ((x + roll + LONG / 2) % LONG) - LONG / 2, tx = way === 0 ? (left ? x + GAP / 2 + tug * 9 : free) : x; let px = way === 0 ? (left ? free + (tx - free) * pull : free) : free + (tx - free) * away;
      if (STILL && way === 1) px = x; at(cases[i], `translate(${n(px - x)}px, ${n(way === 0 ? (left ? -34 * pull - Math.abs(tug) * 6 * pull : 0) : -16 * away)}px) rotate(${n(way === 0 && left ? tug * 11 * pull : 0)}deg)`); cases[i].style.zIndex = way === 0 && !left ? 4 : 5; on(cases[i], 'data-mine', up > 0.05);
    });
    const q = STILL ? [way === 0, way === 0, way === 1, 0] : [way === 0 && since > 0.5 && since < 3.4, way === 0 && since > 1.1 && since < 3.4, way === 1 && since > 1.4 && since < 5.6, way === 1 && since > 2.4 && since < 5.6]; quotes.forEach((g, i) => on(g, 'data-on', q[i]));
  }
  show(); frame(0, 0); timeline({ el, frame });
}
