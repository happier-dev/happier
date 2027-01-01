// The cloakroom of a kindergarten: a row of hooks from edge to edge, over each a sign, and under it what somebody has hung up. Somebody new comes in
// with a rucksack. The row makes room, there is a hook with its sign, and it belongs. The hooks that are there already are the agents Happier ships;
// the new one comes from the public ACP Registry or is a command of yours.
import { NAMED_AGENTS } from '../../agentRoster';
import { at, figure, stage } from '../../home/scenes/crew/parts.js';
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { sign } from '../teams/people.js';
import { bot, keys, line, speak } from './parts.js';
import { logo } from './registry-marks.js';

/** Who comes in: [logo, name, coat, rucksack, what it says]. */
const NEW = [['goose', 'goose', '#e9e2d3', '#3f7d5a', 'Hello. I’m goose.'], ['amp', 'Amp', '#e5594d', '#2f4b7a', 'Is this one free?'], ['cline', 'Cline', '#7a6fd0', '#f0a840', 'Where do the shoes go?'], ['vibe', 'Mistral Vibe', '#f2903a', '#5a7be0', 'Bonjour!'], ['own', 'Your own command', '#4fa3a5', '#d8574b', 'I’m from round here.']];
const NAMES = NEW.map((n) => n[1]);
const LINES = NEW.map(([id, name]) => (id === 'own' ? '<b>Your own command has a place.</b> If it speaks ACP, it’s an agent like the others.' : `<b>${name} has a place.</b> Pick it like any other agent, and sign in with your own account.`));

const CLOTH = ['#e5594d', '#f0a840', '#4fa3a5', '#5a7be0', '#8d6bd1', '#3f8f63', '#d9739b', '#c9764f'];
/** Things that hang on a hook, from (0, 0) down: a jacket, a rucksack, a scarf with a hat, an umbrella. */
const HUNG = [
  (c) => `<path d="M0 0v8" stroke="#6b4a30" stroke-width="4"/><path d="M-12 8q12 9 24 0l22 14-8 62h-14l2-34v46h-28V50l2 34h-14l-8-62z" fill="${c}"/><path d="M0 14v82" stroke="#fff" stroke-opacity=".5" stroke-width="3"/><circle cx="6" cy="36" r="3" fill="#fff" fill-opacity=".8"/><circle cx="6" cy="56" r="3" fill="#fff" fill-opacity=".8"/>`,
  (c) => `<path d="M-9 18Q0-14 9 18" fill="none" stroke="#6b4a30" stroke-width="5"/><rect x="-27" y="14" width="54" height="66" rx="19" fill="${c}"/><rect x="-18" y="46" width="36" height="26" rx="8" fill="#fff" fill-opacity=".34"/><path d="M-20 34h40" stroke="#fff" stroke-opacity=".6" stroke-width="3"/>`,
  (c) => `<path d="M-6 0q-14 40-8 92h15q-4-52 4-92zM8 0q12 34 8 74H2q3-40-4-74z" fill="${c}"/><path d="M-14 78h15M-13 66h14M3 60h13M4 48h12" stroke="#fff" stroke-opacity=".6" stroke-width="5"/><path d="M-24 16q0-30 24-30t24 30z" fill="#fff4e2"/><path d="M-27 13h54v10h-54z" fill="${c}"/><circle cy="-18" r="8" fill="${c}"/>`,
  (c) => `<path d="M0-4q12 0 10 12" fill="none" stroke="#6b4a30" stroke-width="5" stroke-linecap="round"/><path d="M0 0v104" stroke="#6b4a30" stroke-width="4"/><path d="M0 14Q22 44 9 92Q4 98 0 92Q-4 98-9 92Q-22 44 0 14z" fill="${c}"/><path d="M0 18v72" stroke="#fff" stroke-opacity=".4" stroke-width="3"/>`,
];
const shoes = (c) => `<path d="M-23 0h19q2-9-7-10l-3-8h-9zM4 0h19q2-9-7-10l-3-8H4z" fill="${c}"/>`;
const RAIL = 148, FLOOR = 446, GAP = 104;
const board = (inner, name = '') => `<circle cy="-52" r="31" fill="#fffaf0"/><circle cy="-52" r="31" fill="none" stroke="#d9b98a" stroke-width="4"/><g${name}>${inner}</g><path d="M0 0v13q0 8 9 8" fill="none" stroke="#6d4a2c" stroke-width="7" stroke-linecap="round"/><circle r="6" fill="#6d4a2c"/>`;
const half = Math.ceil(NAMED_AGENTS.length / 2);
const ROW = NAMED_AGENTS.map((a, i) => { const side = i < half ? -1 : 1, n = i < half ? i : i - half, c = CLOTH[Math.floor(hash(i, 4) * CLOTH.length)]; return `<g class="hk__hook" data-side="${side}" data-x="${side * (n + 0.5) * GAP}"><g transform="translate(0 ${RAIL})">${board(sign(a.mark, -16, -68, 32, '#2a2420'))}<g transform="translate(5 18)">${HUNG[(i * 3 + 1) % 4](c)}</g></g><g transform="translate(0 366)">${shoes(CLOTH[(i * 5 + 2) % CLOTH.length])}</g></g>`; }).join('');
const FRIENDS = [['codex', -520, 0.86], ['claude', -236, 0.92], ['cursor', 318, 0.9], ['antigravity', 566, 0.84], ['kimi', -806, 0.86], ['qwen', 840, 0.88]];
const face = (id) => logo(id, 26, { x: 37, y: 22.5, ink: '#f6f3ec' });

export const html = `<div class="hk" data-at="goose">${stage('hk__st', 490, `<path d="M-1000 0h2000v490h-2000z" class="hk__wall"/><path d="M-1000 262h2000v170h-2000z" class="hk__low"/><path d="M-1000 258h2000v9h-2000z" class="hk__trim"/><path d="M-1000 ${RAIL - 13}h2000v26h-2000z" fill="#b98450"/><path d="M-1000 ${RAIL + 9}h2000v4h-2000z" fill="#8f6238"/>
    <path d="M-1000 366h2000v13h-2000z" fill="#b98450"/><path d="${Array.from({ length: 13 }, (_, i) => `M${-960 + i * 160} 379v50`).join('')}" stroke="#8f6238" stroke-width="13"/><path d="M-1000 428h2000v62h-2000z" class="hk__floor"/>
    <g class="hk__row">${ROW}</g><g class="hk__new" transform="translate(0 ${RAIL})"><g>${board(`<g>${logo('goose', 32, { x: -16, y: -68, ink: '#2a2420' })}</g>`, ' data-sign="goose"')}</g></g>
    ${FRIENDS.map(([id, x, k]) => `<g class="hk__f" transform="translate(${x} ${FLOOR + 14}) scale(${k})"><g>${figure(id)}</g></g>`).join('')}
    <g class="hk__who"><g class="hk__bot">${bot(NEW[0][2], face('goose'))}</g></g><g class="hk__bag"><g>${HUNG[1](NEW[0][3])}</g></g>`,
  `<p class="hk__say" style="${at(52, 304)}">${NEW[0][4]}</p>`)}
  <div class="ag-f">${keys('Who comes in', NAMES, 0)}${line(LINES, 0)}</div></div>`;

/** Seconds: it walks in, the row makes room, the rucksack goes up, it stays, it goes to play and the row closes. */
const WALK = 0.8, ROOM = 0.75, HANG = 1.15, STAY = 3.3, LEAVE = 3.9;
export function mount(host) {
  const el = host.querySelector('.hk'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], hooks = all('.hk__hook').map((g) => ({ g, side: +g.dataset.side, x: +g.dataset.x })), fresh = q('.hk__new'), plate = fresh.querySelector('[data-sign]'), who = q('.hk__who'), body = q('.hk__bot'), bag = q('.hk__bag'), friends = all('.hk__f > g'), say = q('.hk__say'), says = q('.ag-s > span'), buttons = all('.ag-k button');
  let i = 0, s = STILL ? 2.4 : -0.1, held = false, scene;
  const come = (n, from = 0) => { i = n; s = STILL ? 2.4 : from; const [id, , coat, sack, words] = NEW[n]; el.dataset.at = id; plate.dataset.sign = id; plate.innerHTML = logo(id, 32, { x: -16, y: -68, ink: '#2a2420' }); body.innerHTML = bot(coat, face(id)); bag.firstElementChild.innerHTML = HUNG[1](sack); say.textContent = words; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === n))); speak(says, LINES[n], held); };
  scene = timeline({ el: q('.hk__st'), frame(t, dt) {
    s += dt; if (!STILL && s > LEAVE) { if (held) s = Math.min(s, LEAVE); else come((i + 1) % NEW.length); }
    const end = held ? 0 : ease((s - STAY) / (LEAVE - STAY)), room = ease((s - ROOM + 0.3) / 0.35) * (1 - ease((s - LEAVE + 0.25) / 0.25) * (held ? 0 : 1)), pop = clamp((s - ROOM) / 0.3), up = ease((s - HANG) / 0.35), walk = ease((s + 0.15) / WALK);
    for (const h of hooks) h.g.setAttribute('transform', `translate(${(h.x + h.side * room * GAP * 0.5).toFixed(1)} 0)`);
    const size = pop <= 0 ? 0 : (1 + Math.sin(pop * Math.PI) * 0.24) * Math.min(1, pop * 1.6) * room; fresh.setAttribute('transform', `translate(0 ${RAIL}) scale(${size.toFixed(3)})`);
    const x = lerp(lerp(470, 52, walk), -1180, end * end), step = (walk < 1 || end > 0) && !STILL ? Math.abs(Math.sin(s * 15)) * 8 : 0; who.setAttribute('transform', `translate(${x.toFixed(1)} ${(FLOOR + 26 - step).toFixed(1)}) rotate(${(step ? Math.sin(s * 15) * 3 : 0).toFixed(1)})`);
    // On its back on the way in, on the hook from then on.
    bag.setAttribute('transform', `translate(${lerp(x + 46, 5, up).toFixed(1)} ${(lerp(FLOOR - 76 - step, RAIL + 18, up) - Math.sin(up * Math.PI) * 46).toFixed(1)}) scale(${lerp(0.92, 1, up).toFixed(2)})`); bag.style.opacity = up < 1 ? 1 : room > 0.6 ? 1 : 0;
    friends.forEach((f, k) => { const joy = STILL ? 0 : clamp(1 - Math.abs(s - HANG - 0.45 - k * 0.05) * 2.4); f.setAttribute('transform', `translate(0 ${(-joy * 20).toFixed(1)}) rotate(${(STILL ? 0 : Math.sin(t * 1.5 + k * 2) * 1.5).toFixed(1)})`); });
    say.classList.toggle('is-on', s > 0.55 && s < STAY);
  } });
  buttons.forEach((b, n) => { b.onclick = () => { held = true; come(n); scene.redraw(); }; });
}
