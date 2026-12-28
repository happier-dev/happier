// Sessions as a mobile, the kind that hangs from a ceiling. Make one of them the coordinator and it goes up; put others under it and
// each takes its place on a rod while the whole thing swings until it balances. A routine question climbs to the lead and is
// answered there; a decision climbs past it, to you.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, lerp, press, set, timeline } from '../scene.js';

/** `else` marks the session that belongs to another project: only a lead for the whole Home can have it under it. */
const LEAD = { id: 'claude', name: 'release-train', sub: 'Claude Code' };
const SESSIONS = [
  { id: 'codex', name: 'api-rate-limits', sub: 'mac-studio, working', on: true }, { id: 'claude', name: 'changelog-draft', sub: 'mac-studio, idle', on: true },
  { id: 'opencode', name: 'docs-search', sub: 'build-01, working' }, { id: 'antigravity', name: 'signup-tests', sub: 'build-01, idle', on: true }, { id: 'codex', name: 'shop-front', sub: 'Another project', else: true },
];
const SAYS = {
  start: 'A session you already have. Make it the coordinator.', made: 'release-train leads. Put a session under it.', other: 'shop-front is in another project. Choose Home to reach it.',
  under: (n) => `${n} session${n > 1 ? 's' : ''} under release-train. ${n > 1 ? 'They keep their machines and transcripts.' : 'It keeps its machine and transcript.'}`,
  routine: 'Which date goes in the changelog? The lead knows. It’s in the brief.', asked: 'Which date goes in the changelog? The lead doesn’t answer, so it comes to you.', yours: 'Ship without the Slack part? That one is yours, so it comes to you.',
};
const disc = (s, i) => `<button type="button" class="hng__d" data-i="${i}" data-e="${s.id}" aria-pressed="${!!s.on}"${s.else ? ' data-else' : ''}><i>${mark(s.id)}</i><span><b>${s.name}</b>${s.sub}</span></button>`;

export const html = `<div class="hng"><div class="hng__a"><svg aria-hidden="true"><path class="hng__r"/><path class="hng__w"/></svg><p class="hng__you" aria-hidden="true">You</p>
    <div class="hng__d hng__lead" data-e="claude"><i>${mark(LEAD.id)}</i><span><b>${LEAD.name}</b>${LEAD.sub}</span></div>${SESSIONS.map(disc).join('')}<p class="hng__q" aria-hidden="true">?</p></div>
  <p class="hng__s ed-reserve"><span aria-live="polite">${SAYS.under(3)}</span>${reserveHTML([SAYS.start, SAYS.made, SAYS.other, SAYS.routine, SAYS.asked, SAYS.yours, SAYS.under(3)])}</p>
  <div class="hng__c"><button type="button" class="go">Start again</button><div role="group" aria-label="Scope"><span>Scope</span><button type="button" aria-pressed="true">Project</button><button type="button" aria-pressed="false">Home</button></div>
    <label><input type="checkbox" checked>Answer worker questions<small>Routine ones. Your decisions still come to you.</small></label></div></div>`;

export function mount(host) {
  const el = host.querySelector('.hng'), area = el.querySelector('.hng__a'), rods = el.querySelector('.hng__r'), wires = el.querySelector('.hng__w'), svg = rods.parentElement, says = el.querySelector('.hng__s span'), bubble = el.querySelector('.hng__q'), leadEl = el.querySelector('.hng__lead'), keys = [...area.querySelectorAll('button')], make = el.querySelector('.hng__c .go'), scopes = [...el.querySelectorAll('[role="group"] button')], answers = el.querySelector('input');
  let W, H, small, up = STILL, order = STILL ? [0, 1, 3] : [], home = false, sway = 0, swing = 0, auto = !STILL, asks = null, count = 0, clock = 0, quiet = 0;
  const items = [{ el: leadEl, x: 0, y: 0 }, ...keys.map((k) => ({ el: k, x: 0, y: 0 }))];
  const say = (text) => set(says, text);
  const rest = (i) => { const all = SESSIONS.length + 1; return small ? [W * ((i % 3) * 0.33 + 0.17), H - (i > 2 ? 54 : 150)] : [W * (0.5 + (i - (all - 1) / 2) * 0.158), H - 58]; };
  /** Where everything hangs: a rod under the lead, and under its longer end the next rod. Its weight decides how it tips. */
  function hang() {
    const at = [[W / 2, small ? 96 : 84]], rodsAt = []; let x = W / 2, y = at[0][1] + (small ? 74 : 72), side = 1, from = [W / 2, at[0][1]];
    order.forEach((_, k) => {
      const left = order.length - k - 1, last = left === 0, arm = (small ? 82 : Math.min(236, W * 0.18)) * (1 - k * 0.12), tip = clamp(sway * (1 - k * 0.12) * 0.8 + Math.sin(clock * 0.8 + k * 1.7) * (STILL ? 0 : 0.018), -0.4, 0.4);
      if (last && k === 0) { at[1] = [x + Math.sin(sway) * 40, y + 40]; rodsAt.push([from, [x, y], null, null]); return; }
      if (last) { at[k + 1] = [x + Math.sin(sway) * 30, y + (small ? 26 : 22)]; return; }
      const near = [x - side * arm * Math.cos(tip), y + Math.sin(tip) * arm * side], far = [x + side * arm * 0.72 * Math.cos(tip), y - Math.sin(tip) * arm * 0.72 * side];
      rodsAt.push([from, [x, y], near, far]); at[k + 1] = [near[0], near[1] + (small ? 52 : 50)]; from = far; x = far[0]; y = far[1] + (small ? 66 : order.length > 3 ? 58 : 68); side = -side;
    });
    return { at, rodsAt };
  }
  const put = (i, on) => { const has = order.includes(i); if (on === has) return; quiet = 0; order = on ? [...order, i] : order.filter((k) => k !== i); swing += (on ? 1 : -0.6) * (order.length % 2 ? 1.4 : -1.4); keys[i].setAttribute('aria-pressed', String(on)); say(order.length ? SAYS.under(order.length) : SAYS.made); };
  const lead = () => { up = true; say(SAYS.made); set(make, 'Start again'); el.toggleAttribute('data-up', true); };
  const reset = () => { up = false; order = []; asks = null; quiet = 0; keys.forEach((k) => k.setAttribute('aria-pressed', 'false')); set(make, 'Make coordinator'); el.toggleAttribute('data-up', false); say(SAYS.start); clock = 0; };
  const ask = () => { if (!order.length) return; const routine = count++ % 2 === 0, lets = routine && answers.checked; asks = { i: order[order.length - 1], t: 0, top: !lets }; say(lets ? SAYS.routine : routine ? SAYS.asked : SAYS.yours); };
  const frame = (_, dt) => {
    const box = area.clientWidth; if (box !== W || !dt) { W = box; H = area.clientHeight; small = innerWidth < 820; svg.setAttribute('viewBox', `0 0 ${W} ${H}`); }
    if (auto) { const was = clock; clock += dt; const at = (t, fn) => { if (was < t && clock >= t) fn(); }; at(1.6, lead); at(3.2, () => put(0, true)); at(4.8, () => put(1, true)); at(6.4, () => put(3, true)); } else clock += dt;
    // A question comes up once nobody has moved anything for a while.
    quiet += dt; if (up && order.length && !asks && quiet > (auto ? 3 : 6)) ask();
    swing += (-sway * 26 - swing * 2.1) * dt; sway += swing * dt;
    const { at, rodsAt } = hang(), spot = items.map((_, i) => (i === 0 ? (up ? at[0] : rest(0)) : order.includes(i - 1) ? at[order.indexOf(i - 1) + 1] : rest(i)));
    items.forEach((it, i) => { const k = STILL || !it.set ? 1 : clamp(dt * 7), [x, y] = spot[i]; it.set = true; it.x = lerp(it.x, x, k); it.y = lerp(it.y, y, k); it.el.style.transform = `translate(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px) translate(-50%, -50%)`; it.el.toggleAttribute('data-hung', i ? order.includes(i - 1) : up); });
    const p = ([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`, L = items[0]; let r = '', w = up ? `M${W / 2} 0L${p([L.x, L.y])}` : '';
    if (up) { rodsAt.forEach(([a, m, n, f], k) => { w += `M${p(k ? a : [L.x, L.y])}L${p(m)}`; if (n) r += `M${p(n)}L${p(f)}`; }); order.forEach((i, k) => { const it = items[i + 1], rod = rodsAt[Math.min(k, rodsAt.length - 1)], tip = k < rodsAt.length ? rod[2] || rod[1] : rod[3]; if (tip) w += `M${p(tip)}L${p([it.x, it.y])}`; }); }
    rods.setAttribute('d', r || 'M0 0'); wires.setAttribute('d', w || 'M0 0');
    if (asks) {
      asks.t += dt; const it = items[asks.i + 1], q = clamp(asks.t / 1.5), k = clamp((asks.t - 1.9) / 0.9), y = asks.top ? lerp(L.y, 26, k) : L.y;
      bubble.style.transform = `translate(${lerp(it.x + 24, L.x + 30, q).toFixed(1)}px, ${(lerp(it.y - 26, y - 24, q)).toFixed(1)}px)`; bubble.style.opacity = asks.t < 4.6 ? 1 : 0; const done = !asks.top && asks.t > 1.9; set(bubble, done ? '✓' : '?'); bubble.toggleAttribute('data-ok', done); el.toggleAttribute('data-you', asks.top && asks.t > 2.6 && asks.t < 5.4);
      if (asks.t > 5.6) { asks = null; quiet = 0; }
    } else bubble.style.opacity = 0;
  };
  if (!STILL) { keys.forEach((k) => k.setAttribute('aria-pressed', 'false')); set(make, 'Make coordinator'); say(SAYS.start); } else el.toggleAttribute('data-up', true);
  const scene = timeline({ el, frame }), mine = () => { auto = false; };
  make.onclick = () => { mine(); if (up) reset(); else lead(); scene.redraw(); };
  keys.forEach((k, i) => { k.onclick = () => { mine(); if (!up) lead(); if (SESSIONS[i].else && !home) say(SAYS.other); else put(i, !order.includes(i)); scene.redraw(); }; });
  scopes.forEach((b, i) => { b.onclick = () => { mine(); home = i === 1; press(scopes, i); el.toggleAttribute('data-home', home); if (!home) SESSIONS.forEach((s, k) => { if (s.else) put(k, false); }); scene.redraw(); }; });
  answers.onchange = () => { mine(); asks = null; count = 0; if (order.length) ask(); scene.redraw(); };
}
