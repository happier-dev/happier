// A running track, and your session is the baton. It is passed from the laptop to a bigger machine, from one agent to the next, from
// the app to a terminal, and when nobody is there to take it, it waits. The count on it never starts again.
import { icon } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { STILL, ease, lerp, press, set, timeline } from '../scene.js';

const card = (title, body) => `<p class="rl__h">${title}</p>${body}`, go = (word) => `<button type="button" class="go" data-go>${word}</button>`;
/** `x` is the place on the track; `pass` is who gives and who takes; `ui` is what the app shows there. */
const STOPS = [
  { id: 'machine', x: 0.125, pass: [[icon('laptop', 24), 'MacBook Pro'], [mark('hetzner'), 'build-box']], key: 'To another machine', title: 'Move a live session to a bigger machine', text: 'Your laptop has to close but the run must go on. Move the session to a server or a cloud machine: same session, same transcript, and your files follow the way you choose.', link: ['/features/machines#handoff', 'Watch a live handoff'], done: 'Running on build-box',
    ui: card('Move session', `<p class="rl__hop"><span><b>MacBook Pro</b>closing</span>${icon('chevR', 16)}<span><b>build-box</b>Hetzner · online</span></p><div class="rl__seg" role="group" aria-label="Files">${['Keep updated', 'Copy once', 'Don’t move files'].map((f, i) => `<button type="button" aria-pressed="${!i}">${f}</button>`).join('')}</div>${go('Move session')}`) },
  { id: 'agent', x: 0.375, pass: [[mark('claude'), 'Claude'], [mark('codex'), 'Codex']], key: 'To another agent', title: 'Hand the next step to another agent', text: 'Pick Codex in the session’s agent picker and send. It gets a recap and carries on in the same session; switch back and Claude resumes its own conversation.', link: ['/features/agents#switch-agent', 'Switch agents mid-thread'], done: 'Codex has it, with a recap',
    ui: card('Checkout retry', `<div class="rl__w"><p class="rl__hop"><span><b>Claude</b>wrote the fix</span>${icon('chevR', 16)}<span><b>Codex</b>gets a recap</span></p><p class="rl__t"><b>Continued this Session from Claude to Codex</b>Picking up from the recap: the retry test still flakes on slow runners, so I’ll widen the wait and rerun it.</p></div>${go('Continue with Codex')}`) },
  { id: 'terminal', x: 0.625, pass: [[icon('monitor', 24), 'The app'], [icon('terminal', 24), 'A terminal']], key: 'To a terminal', title: 'Resume it from the app, the web or a terminal', text: 'Reopen an inactive session anywhere, attach your terminal to one that is running, or start from a Claude, Codex or OpenCode Resume ID.', link: ['/features/agents#bring-sessions', 'Bring your existing sessions'], done: 'Attached',
    ui: `<div class="rl__sh"><code>happier resume sess_8f2c</code><span>Resumed “Checkout retry” on MacBook Pro</span><code>happier attach 8f2c</code><span>Attached. Ctrl-] detaches, the session keeps running</span></div>${go('Attach here')}` },
  { id: 'offline', x: 0.875, pass: [[icon('phone', 24), 'You, on the go'], [icon('laptop', 24), 'MacBook Pro']], key: 'While it’s offline', title: 'Send even when the machine is offline', text: 'Messages wait in Pending, so nothing is lost. Resume now, retry, or let Happier send them as soon as the machine is back.', link: ['/features/machines', 'Your machines'], done: 'Back online. 1 message sent',
    ui: card('<i></i>MacBook Pro is offline', `<p class="rl__t">1 message waiting in Pending</p><div class="rl__row"><button type="button" data-go>Retry</button><button type="button" data-go>Resume</button>${go('Process when online')}</div>`) },
];
const GAP = 0.052, RUN = 1.1, PASS = 3.2, EVERY = 6, BEND = 74, TURN = 41, LANES = [0, 1, 2, 3, 4, 5];
/** The track bends a little: how far down it is at `x` across the screen. */
const dip = (x) => BEND * (2 * x - 1) ** 2;
/** Where the giving (0) or the taking (1) hand stands. A phone has room for one pair at a time. */
const placeOf = (stop, k, small) => (small ? 0.22 + 0.56 * k : STOPS[stop].x + (k ? GAP : -GAP));

export const html = `<div class="rl" data-at="0"><div class="rl__u">${STOPS.map((s, i) => `<div class="rl__c" style="--x:${s.x}"${i ? ' inert' : ' data-on'}>${s.ui}</div>`).join('')}</div>
  <div class="rl__tr"><svg viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true"><path class="rl__f" d="M0 ${12 + BEND}Q50 ${12 - BEND} 100 ${12 + BEND}V${212 + BEND}Q50 ${212 - BEND} 0 ${212 + BEND}Z"/>${LANES.map((l) => `<path d="M0 ${l * 40 + 12 + BEND}Q50 ${l * 40 + 12 - BEND} 100 ${l * 40 + 12 + BEND}"/>`).join('')}</svg>
    ${STOPS.map((s) => s.pass.map(([art, name], k) => { const x = s.x + (k ? GAP : -GAP); return `<p class="rl__p"${s === STOPS[0] ? ' data-here' : ''} data-k="${k}" style="--x:${x};--y:${dip(x).toFixed(1)}px"><span class="rl__o">${art}</span><span>${name}</span></p>`; }).join('')).join('')}
    <p class="rl__b" style="--x:${STOPS[0].x - GAP};--y:${dip(STOPS[0].x - GAP).toFixed(1)}px"><b>Checkout retry</b><span>turn ${TURN}</span></p></div>
  <div class="rl__k" role="group" aria-label="Pass it on">${STOPS.map((s, i) => `<button type="button" aria-pressed="${!i}">${s.key}</button>`).join('')}</div>
  <p class="rl__s" aria-live="polite">Same session, same transcript</p></div>`;

/** What each hand-over is about, for the page to set under the scene. */
export const words = STOPS.map((s) => [s.title, `${s.text} <a href="${s.link[0]}">${s.link[1]}</a>`]);

export function mount(host) {
  const el = host.querySelector('.rl'), cards = [...el.querySelectorAll('.rl__c')], keys = [...el.querySelectorAll('.rl__k button')], baton = el.querySelector('.rl__b'), count = baton.querySelector('span'), state = el.querySelector('.rl__s'), people = [...el.querySelectorAll('.rl__p')];
  let at = 0, since = 0, passed = 0, small = innerWidth < 820, from = small ? -0.3 : placeOf(0, 0, small) - 0.12, /* it is on its way when you arrive */ x = from, held = false, turn = TURN, shown = '';
  const move = (i, t) => { from = small ? -0.3 : x; at = i; since = t; passed = 0; el.dataset.at = i; };
  const scene = timeline({ el, frame(t) {
    small = innerWidth < 820; const s = STOPS[at], give = placeOf(at, 0, small), take = placeOf(at, 1, small), k = t - since;
    if (!STILL && !passed && !held && k > PASS) passed = t;
    if (!STILL && passed && t - passed > (held ? 12 : EVERY - PASS)) { held = false; turn++; move((at + 1) % STOPS.length, t); return; }
    x = STILL ? (passed ? take : give) : passed ? lerp(give, take, ease((t - passed) / 0.6)) : lerp(from, give, ease(k / RUN));
    baton.style.setProperty('--x', x.toFixed(4)); baton.style.setProperty('--y', `${dip(x).toFixed(1)}px`);
    const there = STILL || k > RUN * 0.8, done = passed && (STILL || t - passed > 0.4), now = `${at}|${there}|${Boolean(done)}|${turn}`; if (now === shown) return; shown = now;
    cards.forEach((c, i) => { const on = i === at && there; c.toggleAttribute('data-on', on); c.inert = !on; c.toggleAttribute('data-done', Boolean(done) && i === at); }); press(keys, at);
    people.forEach((p, i) => { const here = Math.floor(i / 2) === at; p.toggleAttribute('data-here', here); p.toggleAttribute('data-on', here && there && i % 2 === (done ? 1 : 0)); }); el.toggleAttribute('data-back', Boolean(done) && at === 3);
    set(state, done ? s.done : 'Same session, same transcript'); set(count, `turn ${turn + (done ? 1 : 0)}`);
  } });
  keys.forEach((key, i) => { key.onclick = () => { held = true; move(i, scene.t); scene.redraw(); }; });
  cards.forEach((c) => c.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return; held = true;
    if (b.hasAttribute('data-go')) { if (!passed) passed = Math.max(scene.t, 0.001); scene.redraw(); } else press([...b.parentElement.children], [...b.parentElement.children].indexOf(b));
  }));
}
