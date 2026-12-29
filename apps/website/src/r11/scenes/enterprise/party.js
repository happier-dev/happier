// The company's summer party. Agents are welcome, and every one of them wears a sticker that says whom it came with. Ask one, and its
// person puts a hand up. The one at the buffet came with nobody.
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

/** The one who came for the food: a straw hat, a moustache and rather a lot of potato salad. */
const HAT = '<path d="M14 30c0-7 92-7 92 0s-92 7-92 0z" fill="#e2b04c"/><path d="M36 28c0-26 48-26 48 0z" fill="#f0c873"/><path d="M36 24h48v6H36z" fill="#b8423a"/>';
const FACE = '<circle cx="51" cy="50" r="4" fill="#f2efe9"/><circle cx="69" cy="50" r="4" fill="#f2efe9"/><path d="M60 60c-5-6-14-3-17 3 7 2 13 2 17-1 4 3 10 3 17 1-3-6-12-9-17-3z" fill="#a86a3a"/>';
const HEAP = '<ellipse cx="60" cy="140" rx="46" ry="9" fill="#fff"/><path d="M22 137c2-30 18-26 24-40 8-14 24-14 30 0 6 12 20 12 22 40z" fill="#f6e6a6"/><g fill="#7fae52"><circle cx="46" cy="118" r="3.4"/><circle cx="62" cy="104" r="3.4"/><circle cx="76" cy="124" r="3.4"/><circle cx="58" cy="128" r="3.4"/></g><path d="M70 92l22-30" stroke="#d8dce2" stroke-width="5" stroke-linecap="round"/>';
const stranger = walker('claude', `${HAT}${HEAP}`).replace(/<svg x="45".*?<\/svg>/, FACE);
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
  const TURNS = [2, X, 1, 3, X, 0, 4]; let turn = -1, asked = 2, since = 0, now = 0, left = -99, hold = 0, wide = 0;
  const ask = (i) => { asked = i; since = now; guests.forEach((g, k) => g.toggleAttribute('data-ask', k === i)); tell(told, i === X ? NOBODY : PAIRS[i][3]); if (i === X) left = now + 1.7; };
  const scene = timeline({ el, frame(t) {
    now = t; wide ||= el.offsetWidth;
    if (!STILL && t > hold && t - since > (turn < 0 ? 0.5 : asked === X ? 4.4 : 2.6)) { turn += 1; ask(TURNS[turn % TURNS.length]); }
    // Shown out: off to the right with the plate, a look over the hedge, and back at the buffet when nobody is watching.
    const u = STILL ? -1 : t - left, out = u < 0 ? 0 : u < 1.3 ? ease(u / 1.3) : u < 6 ? 1 : 1 - ease((u - 6) / 1.3), going = u > 0 && u < 1.3 || u > 6 && u < 7.3;
    uninvited.style.transform = `translate(${(out * 1050).toFixed(1)}px, ${going ? (-Math.abs(Math.sin(t * 11)) * 8).toFixed(1) : 0}px)`; uninvited.toggleAttribute('data-gone', out > 0.02);
    peek.style.transform = `translateY(${(118 - 118 * clamp(Math.min((u - 1.3) * 2.6, (5 - u) * 2.4))).toFixed(1)}px)`;
    // A phone shows a part of the lawn: it follows whoever is being asked.
    const at = asked === X ? 500 : PAIRS[asked][2] + 50, cam = wide < 820 ? at : 0; world.style.setProperty('--cam', `${-cam}px`);
  } });
  guests.forEach((g, i) => { g.querySelector('button').onclick = () => { hold = now + 7; ask(i); if (i === X && STILL) uninvited.setAttribute('data-ask', ''); scene.redraw(); }; });
  ask(2); left = -99; since = 0; scene.redraw(); addEventListener('resize', () => { wide = 0; });
}
