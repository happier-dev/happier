// The clip your agent brings you, shown the way it deserves: a silent movie, with title cards between the clicks. The hero is a mouse pointer
// with a bowler hat. The one control is the app's own recording button: stop it, and the clip lands in the conversation.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, lerp, set, timeline } from '../scene.js';

/** The film: a card is words, a scene is the page. `for` is how long it runs. */
const FILM = [{ card: ['The Button', 'That Did Nothing'], for: 1.4 }, { act: 'walk', for: 2.1 }, { card: ['“Click.”'], for: 1 }, { act: 'press', for: 1.9 }, { card: ['“Click! Click!”'], for: 1 }, { act: 'kick', for: 2.3 }, { card: ['Here somebody typed', 'a password.', 'We don’t show that.'], for: 2 }, { card: ['The End'], end: true, for: 3.6 }];
const TOTAL = FILM.reduce((n, f) => n + f.for, 0), START = FILM.map((_, i) => FILM.slice(0, i).reduce((n, f) => n + f.for, 0)), LAST = FILM.length - 1;
const SAYS = { run: 'A silent clip, with every click and key in it.', end: '<b>order-button.mp4</b> is in the conversation, ready to attach.' };
const clock = (t) => `0:${String(Math.floor(t)).padStart(2, '0')}`;

const curl = '<path d="M0 0h34M0 0v34M0 34c0-14 10-22 20-22 8 0 11 9 4 12-5 2-9-2-7-6M34 0C20 0 12 10 12 20" fill="none" stroke="#e9dcc0" stroke-width="2.5" stroke-linecap="round"/>';
const cardHTML = (lines, on) => { const size = lines.length > 2 ? 34 : lines.join('').length > 16 ? 44 : 54, y = 214 - ((lines.length - 1) * size * 1.2) / 2; return `<g class="mv__card"${on ? ' data-on' : ''}><rect width="720" height="405" fill="#1d1610"/><rect x="26" y="26" width="668" height="353" fill="none" stroke="#e9dcc0" stroke-width="2"/>${[[40, 40, 1, 1], [680, 40, -1, 1], [40, 365, 1, -1], [680, 365, -1, -1]].map(([x, z, a, b]) => `<g transform="translate(${x} ${z}) scale(${a} ${b})">${curl}</g>`).join('')}${lines.map((l, i) => `<text x="360" y="${(y + i * size * 1.2).toFixed(0)}" font-size="${size}">${l}</text>`).join('')}</g>`; };
const hero = '<g class="mv__he"><g class="mv__legs"><path class="mv__l1" d="M-8 62v26h-15" /><path class="mv__l2" d="M12 62v26h17"/></g><path d="M-26-16 32 34 6 38-10 62z" fill="#f7efdc" stroke="#2b2118" stroke-width="5" stroke-linejoin="round"/><path d="M-9 14h.1M5 24h.1" stroke="#2b2118" stroke-width="7" stroke-linecap="round"/><path d="M-13 28q5-5 9 0 5-3 9 3" fill="none" stroke="#2b2118" stroke-width="5" stroke-linecap="round"/><g class="mv__hat"><path d="M-52-12q28-14 52-2l-2 7q-24-10-50 2z" fill="#2b2118"/><path d="M-44-17c-4-30 34-34 38-5-12-4-26-2-38 5z" fill="#2b2118"/></g><path d="M30 40q14 4 16 12M48 34v52M48 36q-1-10-10-8" fill="none" stroke="#2b2118" stroke-width="4.5" stroke-linecap="round"/></g>';
const pageHTML = `<g class="mv__page"><rect width="720" height="405" fill="#e9dcc0"/><path d="M0 330h720v75H0z" fill="#cdbd9a"/><path d="M0 330h720" stroke="#2b2118" stroke-width="3"/><text x="44" y="58" font-size="26" style="text-anchor:start;font-weight:700">Rye &amp; Co.</text><path d="M500 50h50M574 50h50M648 50h32" stroke="#2b2118" stroke-width="5" stroke-linecap="round" opacity=".5"/><path d="M44 78h636" stroke="#2b2118" stroke-width="2"/>
  <g transform="translate(70 118)"><path d="M0 74c0-40 44-64 96-64s96 24 96 64c0 22-15 32-34 32H34C15 106 0 96 0 74z" fill="#a58a5e" stroke="#2b2118" stroke-width="4"/><path d="M44 40c10 8 14 19 15 31M82 28c9 9 14 21 15 34M122 28c9 9 13 20 14 33" fill="none" stroke="#2b2118" stroke-width="5" stroke-linecap="round"/></g>
  <g class="mv__btn"><rect x="436" y="246" width="220" height="70" rx="10" fill="#2b2118"/><text x="546" y="291" font-size="30" style="fill:#e9dcc0">Order</text></g><g class="mv__key"><rect x="38" y="340" width="120" height="46" rx="9" fill="#f7efdc" stroke="#2b2118" stroke-width="3"/><text x="98" y="371" font-size="22">Enter ↵</text></g><g class="mv__puff" stroke="#2b2118" stroke-width="5" stroke-linecap="round"><path d="M428 236l-15-13M420 262l-20-3M440 220l-7-18"/></g>${hero}</g>`;
/** The back row, seen from behind: hats, ears and a robot. */
const heads = Array.from({ length: 17 }, (_, i) => { const x = 60 + i * 122, h = 60 + hash(i, 3) * 34, y = 170 - h, k = i % 6; const top = k === 1 ? `<path d="M${x - 48} ${y + 8}h96v9h-96zM${x - 30} ${y - 26}h60v36h-60z"/>` : k === 2 ? `<path d="M${x - 34} ${y + 10}l-2-36 26 18zM${x + 34} ${y + 10}l2-36-26 18z"/>` : k === 4 ? `<path d="M${x - 3} ${y - 30}h6v26h-6z"/><circle cx="${x}" cy="${y - 32}" r="8"/>` : k === 5 ? `<circle cx="${x}" cy="${y - 8}" r="17"/>` : ''; return `<g class="mv__h" style="animation-delay:-${(hash(i, 5) * 0.5).toFixed(2)}s"><rect x="${x - 36}" y="${y - 4}" width="72" height="${h + 20}" rx="${k === 4 ? 14 : 34}"/>${top}<path d="M${x - 60} 190c0-44 24-56 60-56s60 12 60 56z"/></g>`; }).join('');
const drape = (side) => `<i class="mv__cu" data-side="${side}" aria-hidden="true"></i>`;

export const html = `<div class="mv" data-act="kick"><div class="mv__s"><div class="mv__f"><svg viewBox="0 0 720 405" role="img" aria-label="A silent movie of the page: a mouse pointer in a bowler hat presses the Order button, and nothing happens.">${pageHTML}${FILM.filter((f) => f.card).map((f) => cardHTML(f.card, false)).join('')}</svg><i class="mv__grain" aria-hidden="true"></i></div>${drape('l')}${drape('r')}<svg class="mv__crowd" viewBox="0 0 2080 180" preserveAspectRatio="xMidYMax slice" aria-hidden="true">${heads}</svg></div>
  <div class="mv__c"><button type="button" class="mv__rec"><i></i><span class="tnum">${clock(9)}</span><b>Stop</b></button><p class="ed-reserve"><span>${SAYS.run}</span>${reserveHTML(Object.values(SAYS))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.mv'), cards = [...el.querySelectorAll('.mv__card')], man = el.querySelector('.mv__he'), hat = el.querySelector('.mv__hat'), rec = el.querySelector('.mv__rec'), time = rec.querySelector('span'), word = rec.querySelector('b'), says = el.querySelector('.mv__c p span');
  const cardOf = FILM.map((f, i) => (f.card ? FILM.slice(0, i).filter((x) => x.card).length : -1)); let t = STILL ? START[5] + 1.4 : 0.9, /* the title has been read when he walks in */ now = -1, stopped = 0;
  function show(i) {
    now = i; cards.forEach((c, n) => c.toggleAttribute('data-on', n === cardOf[i])); el.dataset.act = FILM[i].end ? 'end' : FILM[i].act || 'card'; const end = !!FILM[i].end; if (says.innerHTML !== SAYS[end ? 'end' : 'run']) says.innerHTML = SAYS[end ? 'end' : 'run']; set(word, end ? 'Play again' : 'Stop'); rec.toggleAttribute('data-end', end);
  }
  function draw() {
    const i = START.findLastIndex((s) => t >= s); if (i !== now) show(i); const u = t - START[i], act = FILM[i].act; if (i !== LAST) { stopped = t; set(time, clock(t)); } else set(time, clock(stopped));
    if (!act) return; let x = 392, y = 236, turn = 0, lift = 0;
    if (act === 'walk') { x = lerp(-60, 392, clamp(u / 1.7)); y -= Math.abs(Math.sin(u * 11)) * 7; turn = Math.sin(u * 11) * 5; }
    if (act === 'press') { const k = Math.sin(clamp((u - 0.25) / 0.35) * Math.PI) + Math.sin(clamp((u - 0.8) / 0.35) * Math.PI); x += k * 17; turn = k * 9; lift = u > 1.3 ? ease((u - 1.3) / 0.2) * 18 : 0; }
    if (act === 'kick') { const run = clamp(u / 0.55), hit = clamp((u - 0.55) / 0.22), off = clamp((u - 0.95) / 0.5); x += -70 * Math.sin(run * Math.PI * 0.5) * (1 - hit) + 26 * hit - 90 * off; y -= Math.sin(off * Math.PI) * 60; turn = -14 * run * (1 - hit) + 20 * hit - 98 * off; y += off * 34; lift = off * 46; }
    man.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${turn.toFixed(1)} 0 60)`); hat.setAttribute('transform', `translate(${(-lift * 0.4).toFixed(1)} ${(-lift).toFixed(1)}) rotate(${(-lift * 0.7).toFixed(1)} -26 -16)`);
  }
  rec.onclick = () => { if (now === LAST) t = STILL ? START[5] + 1.4 : 0; else t = START[LAST]; draw(); };
  timeline({ el, frame(_, dt) { if (!STILL) t = (t + dt) % TOTAL; draw(); } });
}
