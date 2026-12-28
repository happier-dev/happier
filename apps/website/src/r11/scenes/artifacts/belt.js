// A sushi belt as wide as the screen. The agents are the chefs behind it, and what goes round is the conversation: short answers, and now
// and then something good. Chopsticks take those off the belt; from then on they stand on your counter, while the talk moves on.
import { sign } from '../teams/people.js';
import { STILL, clamp, ease, lerp, outExpo, timeline } from '../scene.js';
import { THINGS, thing } from './things.js';

const CHEFS = ['antigravity', 'claude', 'codex', 'claude', 'opencode', 'antigravity', 'codex', 'claude'];
const chef = (id) => `<li><svg viewBox="0 0 120 150" aria-hidden="true"><path d="M20 152v-24c0-16 14-22 26-22h28c12 0 26 6 26 22v24z" fill="#f4efe4" stroke="#cfc6b4" stroke-width="1.6"/><path d="M42 106l18 16 18-16 4 6-22 22-22-22z" fill="#d7573f"/><rect x="26" y="42" width="68" height="62" rx="20" fill="#34312d"/><rect x="32" y="48" width="56" height="50" rx="15" fill="#191816"/>${sign(id, 43, 56, 34)}<path d="M34 46V30c-14-4-10-24 6-22 4-11 36-11 40 0 16-2 20 18 6 22v16z" fill="#fffdf7" stroke="#cfc6b4" stroke-width="1.6"/><path d="M34 36h52v10H34z" fill="#e6dfd0"/></svg></li>`;
/** What comes past: words in quotes are the talk, the rest are things. */
const ROUND = ['“On it.”', 'doc', '“Which blue?”', '“The second one.”', 'app', '“Tests pass.”', 'chart', '“Still looking…”', 'flow', '“Done!”', 'table', '“Shall I go on?”', '“Yes, please.”', 'picture', '“Fixed.”', 'map', '“One moment.”', 'list'];
const RIMS = ['#d7573f', '#e8b04a', '#4f86c6', '#6fa37c', '#8d6bd1'], SLOTS = 6, KEPT = ['doc', 'app', 'chart', 'flow'], PACE = 58;
const plate = (rim) => `<svg class="be__p" viewBox="0 0 130 34" aria-hidden="true"><ellipse cx="65" cy="20" rx="62" ry="13" fill="#000" opacity=".22"/><ellipse cx="65" cy="15" rx="62" ry="13" fill="${rim}"/><ellipse cx="65" cy="13.5" rx="49" ry="9" fill="#fffdf7"/></svg>`;
const stop = (id, i) => (THINGS[id] ? `<li data-id="${id}"><button type="button" aria-label="Keep “${THINGS[id][0]}”">${thing(id)}</button>${plate(RIMS[i % RIMS.length])}</li>` : `<li><q>${id.slice(1, -1)}</q></li>`);
const kept = (id) => `${thing(id)}<b>${THINGS[id][0]}</b><small>${THINGS[id][1]}</small>`;

export const html = `<div class="be"><ol class="be__c" aria-hidden="true">${CHEFS.map(chef).join('')}</ol><div class="be__b"><i></i><ul style="--n:${ROUND.length}">${ROUND.map(stop).join('')}</ul></div>
  <ul class="be__t" aria-label="What you kept">${Array.from({ length: SLOTS }, (_, i) => `<li${KEPT[i] ? ' data-on' : ''}>${KEPT[i] ? kept(KEPT[i]) : ''}</li>`).join('')}</ul>
  <svg class="be__s" viewBox="0 0 70 260" aria-hidden="true"><path d="M22 4l34 250" stroke="#7d2f22" stroke-width="7" stroke-linecap="round"/><path d="M48 4l20 250" stroke="#97402f" stroke-width="7" stroke-linecap="round"/><path d="M22 4l3 22M48 4l2 22" stroke="#e8b04a" stroke-width="7" stroke-linecap="round"/></svg></div>`;

export function mount(host) {
  const el = host.querySelector('.be'), row = el.querySelector('.be__b ul'), slats = el.querySelector('.be__b i'), stops = [...row.children], slots = [...el.querySelectorAll('.be__t > li')], sticks = el.querySelector('.be__s');
  let pitch = 0, W = 0, along = 0, trip = null, next = 0.5, held = false, waits = false, pace = PACE; // `trip` is one thing on its way from its plate to its place
  const measure = () => { const r = el.getBoundingClientRect(); W = r.width; pitch = stops[0].offsetWidth; };
  const place = (i) => { const lap = pitch * stops.length; return ((i * pitch - along + pitch * 1.5) % lap + lap) % lap - pitch * 1.5; };
  const room = () => slots.find((s) => !s.hasAttribute('data-on') && s.offsetWidth);
  const land = (li, slot) => { slot.innerHTML = kept(li.dataset.id); slot.setAttribute('data-on', ''); };
  function take(li) {
    const slot = room(); if (trip || !slot || li.hasAttribute('data-empty')) return;
    if (STILL) { li.setAttribute('data-empty', ''); li.querySelector('button').disabled = true; land(li, slot); return; }
    trip = { li, slot, t: 0, i: stops.indexOf(li), ghost: null };
  }
  const point = (node, fx, fy) => { const a = el.getBoundingClientRect(), b = node.getBoundingClientRect(); return [b.left - a.left + b.width * fx, b.top - a.top + b.height * fy]; };
  function travel(dt) {
    const g = trip; g.t += dt; const down = ease(g.t / 0.32), over = ease((g.t - 0.42) / 0.62), away = clamp((g.t - 1.14) / 0.5);
    const goal = point(g.slot, 0.5, 0), end = [goal[0], goal[1] + slots[0].offsetHeight - 101]; let [x, y] = g.from || point(g.li.querySelector('.th'), 0.5, 0.5);
    if (g.t > 0.36 && !g.ghost) { g.from = [x, y]; g.ghost = document.createElement('span'); g.ghost.className = 'be__g'; g.ghost.innerHTML = thing(g.li.dataset.id); el.append(g.ghost); g.li.setAttribute('data-empty', ''); g.li.querySelector('button').disabled = true; }
    if (g.ghost) { x = lerp(x, end[0], over); y = lerp(y, end[1], over) - Math.sin(over * Math.PI) * 46; g.ghost.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) scale(${lerp(0.82, 1, over).toFixed(3)})`; }
    if (g.t > 1.08 && !g.slot.hasAttribute('data-on')) { land(g.li, g.slot); g.ghost.remove(); }
    const rise = (1 - down) * 210 + outExpo(away) * 260; sticks.style.opacity = '1'; sticks.style.transform = `translate(${(x - 44 - rise * 0.24).toFixed(1)}px, ${(y - 8 + rise).toFixed(1)}px)`;
    if (away >= 1) { trip = null; sticks.style.opacity = '0'; }
  }
  if (!STILL) slots.forEach((s) => { s.removeAttribute('data-on'); s.innerHTML = ''; });
  stops.forEach((li) => { const b = li.querySelector('button'); if (!b) return; b.onclick = () => { held = true; take(li); };
    // The belt waits for you while you reach for something.
    b.onpointerenter = b.onfocus = () => { waits = true; }; b.onpointerleave = b.onblur = () => { waits = false; }; });
  measure(); addEventListener('resize', () => setTimeout(measure, 160));
  timeline({ el, frame(t, dt) {
    if (!pitch) measure();
    // It starts with the first thing right in front of you.
    if (!along) along = STILL ? 1 : pitch * 1.5 - W * 0.5 + pitch * stops.length;
    pace += ((waits ? 0 : PACE) - pace) * (1 - Math.exp(-dt * 9)); along += dt * pace; slats.style.transform = `translateX(${(-(along % 46)).toFixed(1)}px)`;
    stops.forEach((li, i) => { li.style.transform = `translateX(${place(i).toFixed(1)}px)`; });
    if (trip) travel(dt); else if (!held && t > next) { next = t + 2.1; if (slots.filter((s) => s.hasAttribute('data-on')).length < KEPT.length) { const mid = W * 0.5, li = stops.filter((s) => s.dataset.id && !s.hasAttribute('data-empty')).sort((a, b) => Math.abs(place(stops.indexOf(a)) + pitch / 2 - mid) - Math.abs(place(stops.indexOf(b)) + pitch / 2 - mid))[0]; if (li) take(li); } }
  } });
}
