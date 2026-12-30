// The company's summer party. Agents are welcome, and every one of them wears a sticker that says whom it came with. Ask one, and its
// person puts a hand up. The one at the buffet came with nobody, and is two in one coat.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { PEOPLE, agent, person, somebody } from '../teams/people.js';
import { say, tell, walker } from './parts.js';

/** [agent, who brought it, where the two stand, what the line says about them]. */
const PAIRS = [
  ['opencode', 'jules', -800, '<b>OpenCode is here with Jules.</b> It works on the shared build server, because somebody let Jules use it.'],
  ['codex', 'ben', -500, '<b>Codex is here with Ben.</b> It works on his laptop, and he steers it from his phone.'],
  ['claude', 'priya', -200, '<b>Claude is here with Priya.</b> She started the session, so its questions come to her.'],
  ['antigravity', 'maya', 110, '<b>Antigravity is here with Maya.</b> It has a sandbox of its own on the Team’s server.'],
  ['cursor', 'ana', 850, '<b>Cursor is here with Ana.</b> She shared the session with her Group, and decides who may steer.'],
];
const NAMES = { opencode: 'OpenCode', codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity', cursor: 'Cursor' };
const NOBODY = '<b>Nobody knows this one.</b> Without a sign-in your company accepts, there is no way in.';
const sticker = (name) => `<g transform="rotate(-3 60 116)"><rect x="17" y="87" width="86" height="56" rx="7" fill="#fff"/><path d="M17 94a7 7 0 0 1 7-7h72a7 7 0 0 1 7 7v13H17z" fill="#d8483c"/><text x="60" y="102" text-anchor="middle" font-size="12.500" font-weight="500" fill="#fff">I’m with</text><text x="60" y="133" text-anchor="middle" font-size="22" font-weight="600" fill="#25202b">${name}</text></g>`.replace('12.500', '12.5');
const both = (who) => `${person(who, { full: true })}${person(who, { full: true, arm: 'up' })}`;
const pair = ([id, who, x], i) => `<li style="left:${x}px" data-i="${i}"><i class="en-party__p">${both(who)}</i><button type="button" class="en-party__a" aria-label="Ask ${NAMES[id]} who brought it">${walker(id, sticker(PEOPLE[who].name))}</button><p class="en-bub en-party__q"><small>Who are you with?</small>${PEOPLE[who].name}!</p></li>`;

/** The one who came for the food: two small robots in one long coat, and rather a lot of potato salad. Nobody's mark, nobody's sticker. */
const eyes = (y, r = 4) => `<g class="en-two__e" fill="#f2efe9"><circle cx="51" cy="${y}" r="${r}"/><circle cx="69" cy="${y}" r="${r}"/></g>`;
const TOP = `<path d="M60 30V17" stroke="#6b655d" stroke-width="3"/><circle cx="60" cy="15" r="4.5" fill="#e8c25a"/><rect x="35" y="29" width="50" height="45" rx="15" fill="#4a463f"/><rect x="40" y="34" width="40" height="35" rx="11" fill="#1b1a18"/>${eyes(50)}<path d="M55 61h10" stroke="#f2efe9" stroke-width="2.6" stroke-linecap="round"/>`;
const SALAD = '<path d="M66 128c0 17 9 25 24 25s24-8 24-25z" fill="#4f7fae"/><path d="M66 129c3-10 8-7 11-15 4-8 10-3 14-9 5 6 8 2 11 10 3 5 8 4 11 14z" fill="#f6e6a6"/><g fill="#7fae52"><circle cx="80" cy="122" r="2.8"/><circle cx="91" cy="113" r="2.8"/><circle cx="101" cy="123" r="2.8"/></g>';
const stranger = `<svg class="pp en-two" viewBox="0 0 120 240" aria-hidden="true"><path d="M50 200v24M71 200v24" stroke="#2a2825" stroke-width="13" stroke-linecap="round"/><path d="M39 236c0-10 21-10 21 0zM61 236c0-10 21-10 21 0z" fill="#17161a"/>
  <g class="en-two__t"><rect x="53" y="70" width="14" height="24" fill="#2a2825"/>${TOP}</g><path d="M36 92c8-9 40-9 48 0l12 116c-14 8-58 8-72 0z" fill="#d3a968"/><path d="M60 88v125" stroke="#a87e42" stroke-width="2.5"/><path d="M38 90l22 5-9 21zM82 90l-22 5 9 21z" fill="#b98d4f"/><path d="M30 148h60l1 10H29z" fill="#8f6732"/>
  <path d="M60 150l27 62c-14 6-40 6-54 0z" fill="#33271a"/><rect x="38" y="168" width="44" height="39" rx="13" fill="#4a463f"/><rect x="42.5" y="172.5" width="35" height="30" rx="9.5" fill="#1b1a18"/>${eyes(185, 3.6)}<path d="M57 195q3 3 6 0" fill="none" stroke="#f2efe9" stroke-width="2.4" stroke-linecap="round"/><path d="M48 169c-3-8-10-10-16-8" fill="none" stroke="#6b655d" stroke-width="3" stroke-linecap="round"/><circle cx="31" cy="161" r="4.2" fill="#e8c25a"/><g fill="#7a5628"><circle cx="66" cy="126" r="2.8"/><circle cx="66" cy="142" r="2.8"/></g>
  <path d="M35 97c-12 12-15 34-9 50" fill="none" stroke="#c0965a" stroke-width="16" stroke-linecap="round"/><path d="M84 97c16 8 22 24 14 40" fill="none" stroke="#c0965a" stroke-width="16" stroke-linecap="round"/>${SALAD}<circle cx="110" cy="143" r="6.5" fill="#2a2825"/>
  <g class="en-two__f"><path d="M80 196c14-4 16-20 10-36" fill="none" stroke="#4a463f" stroke-width="8" stroke-linecap="round"/><path d="M90 160l4-36" stroke="#e4e8ee" stroke-width="4" stroke-linecap="round"/><circle cx="90" cy="160" r="6" fill="#2a2825"/></g></svg>`;
const TABLE = `<svg class="en-party__t" viewBox="0 0 300 190" aria-hidden="true"><path d="M30 74v112M270 74v112" stroke="#6b4426" stroke-width="10"/><path d="M4 62h292v44c-18 14-30 0-48 0s-32 14-49 0-32 0-49 0-32 14-49 0-32 0-49 0-34 14-48 0z" fill="#fff"/><path d="M4 62h292v13H4z" fill="#e6ddcf"/>
  <path d="M26 34h72c0 34-72 34-72 0z" fill="#4f7fae"/><path d="M30 34c4-15 60-15 64 0z" fill="#f6e6a6"/><circle cx="54" cy="28" r="3" fill="#7fae52"/><circle cx="72" cy="30" r="3" fill="#7fae52"/>
  <path d="M118 60h62l-8-36h-46z" fill="#ef9aa9"/><path d="M124 24c0-12 50-12 50 0z" fill="#fff3dc"/><path d="M149 14V-2" stroke="#4f7fae" stroke-width="5" stroke-linecap="round"/><path d="M200 60l5-40h30l5 40z" fill="#d8483c" opacity=".85"/><path d="M247 60l4-26h24l4 26z" fill="#e8a13a"/></svg>`;
const AGENTS = ['codex', 'claude', 'opencode', 'antigravity'];
const crowd = Array.from({ length: 21 }, (_, i) => `<li style="left:${(i - 10) * 118 - 34}px">${i % 3 === 1 ? agent(AGENTS[(i * 3) % 4]) : person(somebody(i * 3 + 1))}</li>`).join('');
const LAMPS = ['#ffd166', '#ef7f6a', '#8fd0c4', '#f3a4c0', '#ffe9b0'];
const lights = `<svg class="en-party__l" viewBox="0 0 2600 120" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<path d="M${i * 260} 8q130 96 260 0" fill="none" stroke="currentColor" stroke-width="2.4"/>`).join('')}${Array.from({ length: 40 }, (_, i) => { const q = (i % 4) / 4 + 0.125, x = Math.floor(i / 4) * 260 + q * 260, y = 8 + 4 * q * (1 - q) * 48; return `<g class="en-lamp" style="--d:${(i * 7) % 10 / -3}s; transform-origin:${x}px ${y}px"><circle cx="${x}" cy="${y + 19}" r="26" fill="${LAMPS[i % 5]}" opacity=".18"/><ellipse cx="${x}" cy="${y + 19}" rx="15" ry="17" fill="${LAMPS[i % 5]}"/><path d="M${x - 7} ${y + 2}h14M${x - 6} ${y + 36}h12" stroke="#3a2c25" stroke-width="3"/></g>`; }).join('')}</svg>`;

export const html = `<div class="en en-party"><div class="en-stage" style="--h:402"><div class="en-world">${lights}<i class="en-party__k" aria-hidden="true">${stranger}</i><i class="en-party__h" aria-hidden="true"></i><ol class="en-party__c" aria-hidden="true">${crowd}</ol><i class="en-party__g" aria-hidden="true"></i>
  <ul class="en-party__f">${PAIRS.map(pair).join('')}<li class="en-party__x" style="left:470px" data-i="${PAIRS.length}"><button type="button" class="en-party__a" aria-label="Ask the one at the buffet who brought it">${stranger}</button><p class="en-bub en-party__q"><small>Who are you with?</small>The… potato salad?</p></li></ul>${TABLE}</div></div>
  ${say(PAIRS[2][3], [...PAIRS.map((p) => p[3]), NOBODY])}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-party'), world = el.querySelector('.en-world'), guests = [...el.querySelectorAll('.en-party__f > li')], told = el.querySelector('.en-say span'), peek = el.querySelector('.en-party__k'), X = PAIRS.length, uninvited = guests[X];
  // Who is asked, one after the other; every other time it is the one at the buffet.
  const TURNS = [X, 1, 3, X, 0, 4, 2]; let turn = -1, asked = 2, since = 0, now = 0, left = -99, hold = 0, wide = 0;
  const ask = (i) => { asked = i; since = now; guests.forEach((g, k) => g.toggleAttribute('data-ask', k === i)); tell(told, i === X ? NOBODY : PAIRS[i][3]); if (i === X) left = now + 1.7; };
  const scene = timeline({ el, frame(t) {
    now = t; wide ||= el.offsetWidth;
    if (!STILL && t > hold && t - since > (turn < 0 ? 0.35 : asked === X ? 4.4 : 2.6)) { turn += 1; ask(TURNS[turn % TURNS.length]); }
    // Shown out: off to the right with the plate, a look over the hedge, and back at the buffet when nobody is watching.
    const u = STILL ? -1 : t - left, away = wide < 820 ? 0.4 : 0.7, out = u < 0 ? 0 : u < 1.3 ? ease(u / 1.3) : u < 6 ? 1 : 1 - ease((u - 6) / 1.3), going = u > 0 && u < 1.3 || u > 6 && u < 7.3;
    uninvited.style.transform = `translate(${(out * 1050).toFixed(1)}px, ${going ? (-Math.abs(Math.sin(t * 11)) * 8).toFixed(1) : 0}px)`; uninvited.toggleAttribute('data-gone', out > 0.02);
    peek.style.transform = `translateY(${(118 - 118 * clamp(Math.min((u - away) * 2.6, (5 - u) * 2.4))).toFixed(1)}px)`;
    // A phone shows a part of the lawn: it follows whoever is being asked, and there the hedge comes sooner, so the one we talk about is in sight.
    const at = asked === X ? 500 : PAIRS[asked][2] + 50, cam = wide < 820 ? at : 0; world.style.setProperty('--cam', `${-cam}px`);
  } });
  guests.forEach((g, i) => { g.querySelector('button').onclick = () => { hold = now + 7; ask(i); if (i === X && STILL) uninvited.setAttribute('data-ask', ''); scene.redraw(); }; });
  ask(2); left = -99; since = 0; scene.redraw(); addEventListener('resize', () => { wide = 0; });
}
