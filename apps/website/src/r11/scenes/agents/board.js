// An old switchboard. Every agent is a socket on the machine it runs on, and one cord after another is plugged in: you to the lead,
// the lead to its helpers, the lead to a session on another machine. What they say rides along the cord. Press a socket to plug in
// yourself and send that one a note.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';

const YOU = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="7" y="2.500" width="10" height="19" rx="2.600"/><path d="M11 18.500h2"/></svg>';
/** The sockets from left to right, each in its place (`at`): your phone, the MacBook Pro or the Mac Studio. */
const SOCKETS = {
  you: { name: 'You', sub: 'on your phone', hue: 'sun', icon: YOU },
  lead: { name: 'Auth implementation', sub: 'Claude Code, the lead', hue: 'claude', icon: mark('claude') },
  codex: { name: 'Redirect review', sub: 'Codex subagent', hue: 'codex', icon: mark('codex'), from: 1 },
  antigravity: { name: 'Accessibility review', sub: 'Antigravity subagent', hue: 'antigravity', icon: mark('antigravity'), from: 1 },
  review: { name: 'Auth review', sub: 'a Codex session', hue: 'codex', icon: mark('codex'), from: 4 },
};
const PLACES = [['Your phone', '', ['you']], ['MacBook Pro', 'the lead’s machine', ['lead', 'codex', 'antigravity']], ['Mac Studio', 'another machine', ['review']]];
/** A cord hangs from `a` to `b`, in the colour of whoever it reaches. */
const CORDS = { ask: ['you', 'lead', 'sun'], codex: ['lead', 'codex', 'codex'], antigravity: ['lead', 'antigravity', 'antigravity'], review: ['lead', 'review', 'claude'], note: ['you', 'codex', 'sun'] };
/** `cords` hang during the step; `says` are [second, cord, towards b?, words]; `state` is [second, socket, words, tone]. */
const STEPS = [
  { label: 'Ask', title: 'You ask your session', text: 'You ask Auth implementation, your Claude Code session, for a Codex review of the redirect and an Antigravity accessibility check.', cap: 'Your ask, and the lead handing it out.', cords: ['ask'], says: [[0.8, 'ask', 1, 'two reviews, please']], state: [[2.4, 'lead', 'Working']] },
  { label: 'Subagents', title: 'It brings in two other agents', text: 'The lead starts a Codex and an Antigravity subagent. Both run beside it on the MacBook Pro, each with its own model and account.', cap: 'The Codex subagent works in its own thread under the lead.', cords: ['ask', 'codex', 'antigravity'], says: [[0.9, 'codex', 1, 'redirect review'], [1.5, 'antigravity', 1, 'accessibility']], state: [[2.5, 'codex', 'Running'], [3.1, 'antigravity', 'Running']],
    ask: { title: 'It asks before it brings anyone in', text: 'Your session asks before tools like this one, so starting two subagents waits on your phone. One press and both start.', cap: 'Once you allow it, the Codex subagent starts in its own thread.', cords: ['ask'], says: [[0.4, 'ask', 0, 'start two subagents?']], state: [[2, 'you', 'Allow?', 'need']] } },
  { label: 'Steer', title: 'Watch any of them, steer any of them', text: 'Each subagent works in the open under the lead. Pick one from the message picker and send it a note, and the others carry on.', cap: 'Choose who gets your next message: the lead, a subagent or everyone.', cords: ['codex', 'antigravity', 'note'], says: [[0.9, 'note', 1, 'check reconnect too']], state: [[2.5, 'codex', 'Note received', 'ok']] },
  { label: 'Results', title: 'Every answer lands in your thread', text: 'Each finished subagent sends its result back to the session that asked. Auth implementation reads both reviews and combines them.', cap: 'Results from the helpers, gathered in the lead’s own thread.', cords: ['ask', 'codex', 'antigravity'], says: [[0.4, 'codex', 0, 'findings'], [1.1, 'antigravity', 0, 'findings']], state: [[0.4, 'codex', 'Done', 'ok'], [1.1, 'antigravity', 'Done', 'ok'], [2.7, 'lead', 'Two results in']] },
  { label: 'Machines', title: 'Another machine? Message a session there', text: 'For the Mac Studio, start a session there. Auth review answers in its own thread, and the reply comes back marked with its sender.', cap: 'Auth review on the Mac Studio, with the request marked “From Auth implementation”.', cords: ['ask', 'review'], says: [[0.9, 'review', 1, 'check the return path'], [3, 'review', 0, 'no blocking findings']], state: [[2.5, 'review', 'Reviewing'], [3, 'review', 'Sent back', 'ok']] },
  { label: 'You', title: 'One thread to follow', text: 'Both reviews and the Mac Studio check are in Auth implementation. Read them on your phone, then send the next note or switch agents.', cap: 'The lead on your phone, with the answer from Auth review in the same thread.', cords: ['ask'], says: [[0.4, 'ask', 0, 'ready for your note']], state: [[0, 'lead', 'Ready', 'ok'], [2, 'you', 'Notified']] },
];
const TRIP = 1.6, EVERY = 6.2, SETTLED = 3, IDS = Object.keys(SOCKETS), ALL = STEPS.flatMap((s) => [s, s.ask].filter(Boolean));
const NOTE = (id) => `Your note is with ${SOCKETS[id].name}. The others carry on.`;
const words = (s) => `<h3>${s.title}</h3><p>${s.text}</p><small>${s.cap}</small>`;
/** What everybody is doing once a step is over, from every step up to it. */
const stateAt = (step, id, t, s = STEPS[step]) => { let last = null; for (let i = 0; i < step; i++) for (const x of STEPS[i].state) if (x[1] === id) last = x; for (const x of s.state) if (x[1] === id && t >= x[0]) last = x; return last; };

export const html = `<div class="brd"><div class="brd__b"><svg aria-hidden="true">${Object.entries(CORDS).map(([id, [, , hue]]) => `<g data-c="${id}" style="--hue:var(--${hue})"><path/><circle r="11"/><circle r="11"/></g>`).join('')}</svg>
    ${PLACES.map(([name, sub, ids]) => `<div class="brd__p" data-n="${ids.length}"><p><b>${name}</b>${sub}</p><div>${ids.map((id) => { const s = SOCKETS[id], at = stateAt(SETTLED, id, 9); const tag = id === 'you' ? 'div' : 'button type="button"'; return `<${tag} class="brd__k" data-s="${id}" style="--hue:var(--${s.hue})"${(s.from ?? 0) > SETTLED ? ' data-off' : ''}><i>${s.icon}</i><b>${s.name}</b><span>${s.sub}</span><em data-tone="${at?.[3] ?? ''}">${at?.[2] ?? ''}</em><u></u></${tag.split(' ')[0]}>${id === 'you' ? '<button type="button" class="brd__ok go" hidden>Allow</button>' : ''}`; }).join('')}</div></div>`).join('')}
    <p class="brd__s" aria-hidden="true"></p><p class="brd__s" aria-hidden="true"></p></div>
  <div class="brd__t" role="tablist" aria-label="Steps">${STEPS.map((s, i) => `<button type="button" role="tab" aria-selected="${i === SETTLED}">${s.label}</button>`).join('')}</div>
  <div class="brd__w ed-reserve"><div aria-live="polite">${words(STEPS[SETTLED])}</div>${reserveHTML(ALL.map(words), 'div')}</div>
  <div class="brd__m" role="radiogroup" aria-label="Before it brings in another agent"><span>Before it brings in another agent</span><button type="button" role="radio" aria-checked="true">On its own</button><button type="button" role="radio" aria-checked="false">Ask me first</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.brd'), board = el.querySelector('.brd__b'), svg = board.querySelector('svg'), tabs = [...el.querySelectorAll('.brd__t button')], modes = [...el.querySelectorAll('.brd__m button')], text = el.querySelector('.brd__w > div'), tags = [...el.querySelectorAll('.brd__s')], allow = el.querySelector('.brd__ok');
  const sockets = Object.fromEntries(IDS.map((id) => [id, { key: board.querySelector(`[data-s="${id}"]`), x: 0, y: 0 }]));
  const cords = Object.entries(CORDS).map(([id, [a, b]]) => ({ id, a, b, g: svg.querySelector(`[data-c="${id}"]`), in: 0, bow: 0, speed: 0, seen: '' }));
  let step = STILL ? SETTLED : 0, at = STILL ? 9 : 0, held = false, asks = false, allowed = false, noted = false, to = 'codex', small = false, high = 0, shown = '';
  const now = () => (asks && !allowed && STEPS[step].ask) || STEPS[step];
  const go = (i) => { step = i; at = STILL ? 9 : 0; allowed = false; noted = false; to = 'codex'; show(); };
  const show = () => {
    const s = now(), key = `${step}${asks}${allowed}${noted}${to}`; if (key === shown) return; shown = key; text.innerHTML = words(noted ? { ...s, text: NOTE(to) } : s); tabs.forEach((b, i) => b.setAttribute('aria-selected', String(i === step)));
    IDS.forEach((id) => sockets[id].key.toggleAttribute('data-off', (SOCKETS[id].from ?? 0) > step || (s === STEPS[1].ask && id !== 'you' && id !== 'lead')));
  };
  const measure = () => {
    const box = board.getBoundingClientRect(); small = innerWidth < 820; high = board.clientHeight; svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    IDS.forEach((id) => { const r = sockets[id].key.querySelector('u').getBoundingClientRect(); sockets[id].x = r.left - box.left + r.width / 2; sockets[id].y = r.top - box.top + r.height / 2; }); cords.forEach((c) => { c.seen = ''; });
  };
  const frame = (_, dt) => {
    if (!STILL) { at += dt; if (!held && at > EVERY && now() !== STEPS[1].ask) go((step + 1) % STEPS.length); }
    const s = now();
    cords.forEach((c) => {
      const on = s.cords.includes(c.id), b = c.id === 'note' ? to : c.b; c.in = STILL ? Number(on) : clamp(c.in + (on ? dt : -dt) * 2.2);
      // A cord that has just been plugged in swings before it hangs still.
      if (!STILL) { c.speed += ((on ? 1 : 0) - c.bow) * dt * 70 - c.speed * dt * 5; c.bow += c.speed * dt; } else c.bow = 1;
      const A = sockets[c.a], B = sockets[b], k = ease(c.in), x = lerp(A.x, B.x, k), y = lerp(A.y + (small ? 30 : 60), B.y, k), span = Math.hypot(x - A.x, small ? y - A.y : 0), sag = (small ? 22 + Math.min(44, span * 0.18) : 44 + Math.min(92, span * 0.2)) * 2 * c.bow;
      // On a phone the sockets stand under each other, and the cords hang to the side.
      c.p = [A.x, A.y, (A.x + x) / 2 - (small ? sag : 0), (A.y + y) / 2 + (small ? 0 : sag), x, y];
      const d = `M${A.x} ${A.y}Q${c.p[2].toFixed(1)} ${c.p[3].toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`; if (d + c.in === c.seen) return; c.seen = d + c.in; const [path, p1, p2] = c.g.children; path.setAttribute('d', d); p1.setAttribute('cx', A.x); p1.setAttribute('cy', A.y); p2.setAttribute('cx', x); p2.setAttribute('cy', y); c.g.style.opacity = clamp(c.in * 3);
    });
    tags.forEach((tag, i) => {
      const say = s.says[i], q = say ? (at - say[0]) / TRIP : -1, on = q > 0 && q < 1.35 && !STILL; tag.toggleAttribute('data-on', on); if (!on) return;
      const [x0, y0, x1, y1, x2, y2] = cords.find((c) => c.id === say[1]).p, k = lerp(0.14, 0.86, ease(q)), u = say[2] ? k : 1 - k, v = 1 - u; set(tag, say[3]);
      tag.style.transform = `translate(${Math.max(small ? tag.offsetWidth / 2 + 2 : 0, v * v * x0 + 2 * v * u * x1 + u * u * x2).toFixed(1)}px, ${(v * v * y0 + 2 * v * u * y1 + u * u * y2).toFixed(1)}px) translate(-50%, -50%)`;
    });
    IDS.forEach((id) => { const chip = sockets[id].key.querySelector('em'), st = step === 2 && to !== 'codex' && id === to && at > 2.5 ? [0, id, 'Note received', 'ok'] : step === 2 && to !== 'codex' && id === 'codex' ? stateAt(1, id, 9) : stateAt(step, id, at, s); set(chip, st?.[2] ?? ''); if (chip.dataset.tone !== (st?.[3] ?? '')) chip.dataset.tone = st?.[3] ?? ''; });
    allow.hidden = !(s === STEPS[1].ask && (STILL || at > 2));
  };
  const scene = timeline({ el, frame(t, dt) { if (!dt || board.clientHeight !== high) measure(); frame(t, dt); } });
  tabs.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  modes.forEach((b, i) => { b.onclick = () => { modes.forEach((o) => o.setAttribute('aria-checked', String(o === b))); asks = i === 1; held = false; go(asks ? 1 : 0); scene.redraw(); }; });
  allow.onclick = () => { allowed = true; at = 0; show(); scene.redraw(); };
  IDS.slice(1).forEach((id) => { sockets[id].key.onclick = () => { held = true; noted = true; to = id; shown = ''; step = 2; at = STILL ? 9 : 0; allowed = true; show(); sockets[id].key.removeAttribute('data-off'); cords.find((c) => c.id === 'note').in = 0; scene.redraw(); }; });
  document.fonts.ready.then(() => { show(); scene.redraw(); });
}
