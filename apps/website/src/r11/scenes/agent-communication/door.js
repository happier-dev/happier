// Two very polite ones at the door of a bakery, and a queue behind them. Nobody means any harm, and nobody gets any bread. After five turns the app's own
// check-in asks you, with its own words and buttons. One sentence of yours ends it at once.
import { STILL, ease, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from './parts.js';

const H = 610, F = 540, L = -178, R = 178, QUEUE = [['antigravity', -420], ['kimi', -560], ['cursor', -700], ['copilot', -840], ['gemini', 420], ['qwen', 560], ['kimi', 700], ['antigravity', 840]];
const PAUSE = '<b>Five turns without you, and Happier stops them.</b> They can’t go round in circles all night while you’re asleep.', GO = '<b>They go on, and Happier keeps counting.</b> Two agents that are getting somewhere should be able to finish.', STOP = '<b>That’s the end of it.</b> What they have done so far stays where it is.', YOU = '<b>One word from you, and the count starts afresh.</b> You can always just write something yourself.';
export const html = `<div class="dr" data-at="pause">${stage('dr__s', H, `<path d="M-1000 0h2000v${F}h-2000z" fill="var(--wall)"/><g fill="var(--brick)">${Array.from({ length: 48 }, (_, i) => `<path d="M${-980 + (i % 12) * 172 + (Math.floor(i / 12) % 2) * 86} ${100 + Math.floor(i / 12) * 118}h64v18h-64z"/>`).join('')}</g><path d="M-1000 ${F}h2000v${H - F}h-2000z" fill="var(--street)"/><path d="M-1000 ${F}h2000v9h-2000z" fill="var(--curb)"/>
    ${[-690, 690].map((x) => `<g transform="translate(${x} 0)"><path d="M-230 150h460v250h-460z" fill="var(--frame)"/><path d="M-216 164h432v222h-432z" fill="var(--lit)"/><path d="M-216 330h432v14h-432z" fill="var(--frame)"/><g fill="#c98343">${[-160, -80, 0, 80, 160].map((v) => `<path d="M${v - 32} 330q-4-40 32-40t32 40z"/>`).join('')}</g></g>`).join('')}
    <path d="M-120 120h240v${F - 120}h-240z" fill="var(--lit)"/><path d="M-120 120h240v${F - 120}h-240zM-104 136v${F - 136}h208v-${F - 136}z" fill="var(--frame)" fill-rule="evenodd"/><g transform="translate(0 ${F - 120})"><path d="M-104 0h208v120h-208z" fill="#a8673f"/><path d="M-104-10h208v14h-208z" fill="#c4825a"/><g fill="#d99a58"><path d="M-84-10q0-34 32-34t32 34zM-8-10q0-34 32-34t32 34z"/></g></g>
    <g class="dr-awn">${Array.from({ length: 9 }, (_, i) => `<path d="M${-252 + i * 56} 66h56v54a28 24 0 0 1-56 0z" fill="${i % 2 ? '#fff6e6' : '#d8574b'}"/>`).join('')}</g><path d="M-262 52h524v18h-524z" fill="var(--frame)"/>
    ${QUEUE.map(([id, x], i) => `${shadow(x, F + 28, 44)}<g class="dr-q" transform="translate(${x} ${F + 26})">${figure(id)}<g class="dr-yawn"><path d="M-24-146h48v46h-48z" fill="#1a1c2e"/><path d="M-19-122h13M6-122h13" stroke="#cfd6e6" stroke-width="4" stroke-linecap="round"/><ellipse cy="-107" rx="${7 + (i % 3) * 2}" ry="7" fill="#cfd6e6"/></g></g>`).join('')}
    ${[['claude', L], ['codex', R]].map(([id, x]) => `<g class="dr-b" transform="translate(${x} ${F + 40})">${shadow(0, 2, 56)}${figure(id)}</g>${limbs(id, x, F + 40, 'dr-a')}`).join('')}`,
  `${says('After you.', L - 10, F - 140, 'dr-l ac-r')}${says('No, after you.', R + 10, F - 140, 'dr-r')}${says('Oh. Thank you.', R + 10, F - 140, 'dr-t')}`)}
  <div class="dr__c"><p><b>Agents asked each other 5 times</b><span>Writing here yourself starts a fresh count.</span></p><div class="dr__b" role="group" aria-label="What the app asks you"><button type="button">Stop</button><button type="button">Continue 10 more</button><button type="button">Continue</button></div></div>
  ${keys('Or write something yourself', ['“Codex goes first”'])}${line([PAUSE, GO, STOP, YOU])}</div>`;

export function mount(host) {
  const el = host.querySelector('.dr'), g = (q) => [...el.querySelectorAll(q)], $ = (q) => el.querySelector(q), text = $('.ac-l > span'), card = $('.dr__c'), title = $('.dr__c b'), [stop, ten, more] = g('.dr__b button'), [mine] = g('.ac-k button'), bodies = g('.dr-b'), arms = g('.dr-a'), queue = g('.dr-q'), l = $('.dr-l'), r = $('.dr-r'), th = $('.dr-t'), TURN = 0.62;
  // talk: they talk until `limit`; pause: the app asks; stop: over; you: Codex goes in.
  let at = 'pause', since = 0, count = 5, limit = 5, held = false, scene;
  const put = (s, by) => { at = s; since = 0; if (by) held = true; el.dataset.at = s; on(card, 'data-on', s === 'pause'); tell(text, { talk: by ? GO : PAUSE, pause: PAUSE, stop: STOP, you: YOU }[s], held); title.textContent = `Agents asked each other ${s === 'pause' ? count : limit} times`; [stop, ten, more].forEach((k) => { k.disabled = s !== 'pause' && !STILL; }); mine.setAttribute('aria-pressed', String(s === 'you')); if (STILL) scene?.redraw(); };
  const go = (k) => { limit = count + k; put(STILL ? 'pause' : 'talk', true); if (STILL) { count = limit; title.textContent = `Agents asked each other ${count} times`; tell(text, GO, true); } };
  stop.onclick = () => put('stop', true); ten.onclick = () => go(10); more.onclick = () => go(5); mine.onclick = () => put('you', true);
  if (STILL) put('pause'); else { count = 0; put('talk'); }
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (at === 'talk' && !STILL) { const c = Math.min(limit, limit - (limit > 5 ? Math.min(10, limit - 5) : 5) + Math.floor(since / TURN)); if (c !== count) count = c; if (count >= limit && since > 0.4) put('pause', false); }
    if (!STILL && ((at === 'pause' && !held && since > 5) || (at === 'you' && since > 5.5) || (at === 'stop' && since > 6))) { count = 0; limit = 5; held = false; put('talk'); }
    const who = at === 'talk' ? Math.floor(since / TURN) % 2 : -1, bow = at === 'talk' ? Math.sin(((since / TURN) % 1) * Math.PI) : 0, enter = at === 'you' ? (STILL ? 0.25 : ease((since - 0.5) / 1.1)) : 0;
    [['claude', L, 1], ['codex', R, -1]].forEach(([id, x, s], i) => { const px = i === 1 ? x + (0 - x) * enter : x, py = F + 40 - (i === 1 ? enter * 34 : 0), tilt = who === i ? bow * 15 * s : 0; move(bodies[i], `translate(${n(px)} ${n(py)}) rotate(${n(tilt)})`);       const [a, b] = arms[i].children, out = who === i ? bow : 0, inner = s > 0 ? b : a, outer = s > 0 ? a : b, off = Math.sin((tilt * Math.PI) / 180) * 74; reach(inner, id, px + off, py, s, px + off + s * (40 + out * 42), py - 22 - out * 62); reach(outer, id, px + off, py, -s, px + off - s * (at === 'you' && i === 0 ? 52 : 40), py - (at === 'you' && i === 0 ? 118 : 24)); });
    bodies[1].style.opacity = arms[1].style.opacity = at === 'you' && !STILL ? 1 - ease((since - 1.5) / 0.3) : 1;
    queue.forEach((q, i) => { const side = QUEUE[i][1] < 0 ? 1 : -1; move(q, `translate(${QUEUE[i][1]} ${F + 26}) rotate(${n(STILL ? 0 : Math.sin(t * 1.1 + i * 1.8) * 2.6 * side)})`); on(q, 'data-yawn', at !== 'you' && (STILL ? i % 3 === 0 : Math.sin(t * 0.9 + i * 2.1) > 0.45)); });
    on(l, 'data-on', who === 0 || (at === 'pause' && STILL)); on(r, 'data-on', who === 1 || (at === 'pause' && STILL)); on(th, 'data-on', at === 'you' && (STILL || (since > 0.2 && since < 1.6)));
  } });
}
