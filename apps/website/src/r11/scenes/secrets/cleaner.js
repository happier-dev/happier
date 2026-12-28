// A dry cleaner's. The clothes hang on a rail that moves, from one edge of the screen to the other, and Happier only has the tickets. When an
// agent needs something, its ticket goes in, the rail runs until the right piece hangs there, and after it was worn it goes back up.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { flat, pose, robot, tell } from './parts.js';

/** Clothes, 100 wide, hanging from (50, 0). They fit an agent, more or less. */
const CUT = {
  coat: (c, d) => `<path d="M34 26L18 38 8 92l14 4 6-24-4 84h52l-4-84 6 24 14-4-10-54-16-12-16 8z" fill="${c}"/><path d="M50 34v122" stroke="${d}" stroke-width="3"/><path d="M36 26l14 24 14-24-14 8z" fill="${d}"/><circle cx="57" cy="74" r="3" fill="${d}"/><circle cx="57" cy="96" r="3" fill="${d}"/>`,
  dress: (c, d) => `<path d="M36 26l-6 26 8 20-22 80h68L62 72l8-20-6-26-14 14z" fill="${c}"/><path d="M38 70h24v7H38z" fill="${d}"/><g fill="${d}"><circle cx="38" cy="104" r="4"/><circle cx="58" cy="96" r="4"/><circle cx="50" cy="122" r="4"/><circle cx="68" cy="128" r="4"/><circle cx="32" cy="136" r="4"/></g>`,
  shirt: (c, d) => `<path d="M34 26L12 40 6 74l16 5 6-14v56h44V65l6 14 16-5-6-34-22-14-16 9z" fill="${c}"/><path d="M28 62h44v11H28zM28 88h44v11H28z" fill="${d}"/>`,
  jacket: (c, d) => `<path d="M34 26L14 38 6 102h16l6-34v62h44V68l6 34h16l-8-64-20-12-16 10z" fill="${c}"/><path d="M36 26l14 38 14-38-14 10z" fill="#fffaf0"/><path d="M47 38h6l3 22-6 8-6-8z" fill="${d}"/>`,
};
const HUES = [['#e2694f', '#8e2f20'], ['#3f7fb8', '#d7e9f5'], ['#f0b73f', '#8a5a10'], ['#7b5ea7', '#e5d8f5'], ['#2f8f78', '#bfe9dc'], ['#d97fa2', '#fff0f5'], ['#50596b', '#e2694f']], KINDS = ['coat', 'dress', 'shirt', 'jacket'];
const COUNT = 28, GAP = 104, LONG = COUNT * GAP;
const piece = (i) => `<svg viewBox="0 0 100 160" aria-hidden="true"><path class="cl__k" d="M50 0v8c8 0 8 9 0 11L18 34h64L50 19" fill="none" stroke="#7d8a86" stroke-width="3.4" stroke-linejoin="round"/>${CUT[KINDS[(i * 7 + (i >> 2)) % 4]](...HUES[(i * 3) % HUES.length])}<g class="cl__k" transform="translate(64 14) rotate(9)"><rect width="30" height="19" rx="4" fill="#fffaf0"/><text x="15" y="14" text-anchor="middle" font-size="13" font-weight="600" fill="#2c3b36">${i + 12}</text></g></svg>`;
/** What Happier has: a ticket that says where the value lives. `hang` is the piece it belongs to. */
const TICKETS = [
  { hang: 9, by: 'onepassword', from: '1Password', name: 'OpenRouter', where: 'Engineering vault' }, { hang: 18, by: 'vault', from: 'HashiCorp Vault', name: 'Database', where: 'secret/shop' }, { hang: 4, by: '', from: 'Infisical', name: 'Registry token', where: 'shop, production' },
];
const SAYS = { idle: '<b>Happier keeps where the value lives,</b> and no copy of it.', run: '<b>Something needs it.</b> The value is read at that moment.', worn: '<b>In use.</b> Nothing is cached.' };
/** Seconds: the ticket goes in, the rail stops, the piece is on, it comes off, and it is up again. */
const T = { go: 0.25, stop: 1.7, on: 2.2, off: 4.2, up: 4.7, end: 5.8 };

export const html = `<div class="cl"><div class="cl__r"><i class="cl__bar"></i>${Array.from({ length: COUNT }, (_, i) => `<span class="cl__c" style="left:calc(50% + ${(((i - TICKETS[0].hang + COUNT + COUNT / 2) % COUNT) - COUNT / 2) * GAP - 50}px)">${piece(i)}</span>`).join('')}<div class="cl__a">${robot('codex', { arms: ['down', 'wave'] })}</div></div>
  <div class="cl__t"><p>Tickets</p><div role="group" aria-label="Use a linked secret">${TICKETS.map((k, i) => `<button type="button" aria-pressed="${!i}"><em>${k.hang + 12}</em><span><b>${k.name}</b><small>${k.by ? flat(k.by) : icon('lock', 14)}${k.from} · ${k.where}</small></span></button>`).join('')}</div></div></div>
  <div class="sx-f"><p class="ed-reserve"><span aria-live="polite">${SAYS.idle}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cl'), clothes = [...el.querySelectorAll('.cl__c')], bot = el.querySelector('.rb'), keys = [...el.querySelectorAll('button')], says = host.querySelector('.sx-f p span'), wrap = (v) => ((v % LONG) + LONG) % LONG;
  let at = -1, start = 0, now = 0, from = wrap(-TICKETS[0].hang * GAP + 380), to = 0, off = from;
  clothes.forEach((c) => { c.style.left = 'calc(50% - 50px)'; });
  const call = (i) => { from = off; at = i; start = now; const goal = wrap(-TICKETS[i].hang * GAP); to = from + 700 + wrap(goal - from - 700); press(keys, i); };
  const hang = (t, turn) => clothes.forEach((c, i) => { const x = wrap(i * GAP + off + LONG / 2) - LONG / 2, mine = at >= 0 && i === TICKETS[at].hang, u = t - start, down = mine && !STILL ? ease((u - T.stop) / 0.45) * (1 - ease((u - T.off) / 0.45)) : mine ? 1 : 0; c.style.visibility = Math.abs(x) > innerWidth / 2 + GAP ? 'hidden' : ''; c.style.transform = `translate(${x.toFixed(1)}px, ${(down * 212).toFixed(1)}px) rotate(${(down ? 0 : turn + Math.sin(t * 1.5 + i) * 0.8).toFixed(2)}deg)`; c.toggleAttribute('data-on', down > 0.02); c.toggleAttribute('data-worn', down > 0.8); });
  keys.forEach((b, i) => { b.onclick = () => { call(i); if (STILL) { off = to; hang(0, 0); tell(says, SAYS.worn); pose(bot, 'down', 'glad'); } }; });
  if (STILL) { call(0); off = to; hang(0, 0); tell(says, SAYS.worn); pose(bot, 'down', 'glad'); return; }
  timeline({ el, frame(t) {
    now = t; if (at < 0) call(0); if (t - start > T.end) call((at + 1) % TICKETS.length);
    const u = t - start, k = clamp((u - T.go) / (T.stop - T.go)), last = off; off = from + (to - from) * ease(k); hang(t, clamp((off - last) * 0.9, 0, 14) + (k >= 1 ? Math.sin((u - T.stop) * 9) * 7 * Math.exp(-(u - T.stop) * 2.4) : 0));
    const worn = u > T.on && u < T.off; tell(says, u < T.go || u > T.up ? SAYS.idle : worn ? SAYS.worn : SAYS.run); pose(bot, u < T.stop && u > T.go ? 'wave' : 'down', worn ? 'glad' : 'open'); bot.style.transform = worn ? `rotate(${(Math.sin((u - T.on) * 5) * 5 * clamp((T.off - u) * 3)).toFixed(1)}deg)` : '';
  } });
}
