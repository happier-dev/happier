// A mountain path, and the workers walk it. At a signpost with a real choice one stops and waits for you; the one with a sensible idea
// carries it on a flag and keeps walking. Press the arms that are right, send both answers at once, and everybody is on the way again.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, lerp, set, timeline } from '../scene.js';

/** Who stands where (hundredths of the width), what the signs say, and which are chosen to begin with. */
const POSTS = [
  { agent: 'codex', name: 'migration-v3', at: 27, ask: 'Backfill the 2.1M legacy rows now, or migrate new rows only?', signs: ['Backfill now', 'New rows only'], on: [0] },
  { agent: 'antigravity', name: 'languages', at: 69, ask: 'Which languages come first? Choose as many as you like.', signs: ['German', 'French', 'Spanish'], on: [0, 1], many: true },
];
/** The ones who don't stop. The first says what it assumes. */
const PASS = [{ agent: 'claude', flag: 'Using “Workspaces” as the product name. Reply to change it.' }, { agent: 'opencode' }, { agent: 'cursor' }, { agent: 'claude' }, { agent: 'codex' }], PACE = 44;
const SEND = 'Send 2 answers', WAITS = 'Two workers wait for you. The others walk on.', SENT = 'Sent to both. Everybody moves.', COATS = { claude: '#d9774f', codex: '#5d7fc4', antigravity: '#e2b13c', opencode: '#5fa08a', cursor: '#a06a9c' };

const hiker = (agent, extra = '') => `<svg viewBox="0 0 80 124" aria-hidden="true"><g class="tz__lg"><path d="M36 80V118h9"/></g><g class="tz__lg tz__lg--2"><path d="M44 80V118h9"/></g><rect x="9" y="42" width="22" height="38" rx="9" fill="#6b4630"/><rect x="11" y="36" width="18" height="9" rx="4.5" fill="#e9dcc3"/><rect x="24" y="42" width="32" height="46" rx="14" fill="${COATS[agent]}"/><g class="tz__st"><path d="M44 58l18 10" stroke="${COATS[agent]}" stroke-width="9"/><path d="M63 50l5 69" stroke="#b98a52" stroke-width="4"/></g><circle cx="40" cy="22" r="21" fill="#fffaf0"/></svg>${mark(agent)}${extra}`;
const hill = (id, d) => `<path class="tz__${id}" d="${d}"/>`;
export const html = `<div class="tz"><div class="tz__v"><svg class="tz__g" viewBox="0 0 1000 500" preserveAspectRatio="none" aria-hidden="true">${hill('far', 'M0 262C90 190 170 176 262 236S430 300 540 214S760 150 850 214S960 262 1000 236V500H0z')}${hill('near', 'M0 316C160 270 300 330 470 300S800 262 1000 312V500H0z')}${hill('path', 'M0 336H1000V358H0z')}${hill('front', 'M0 382C240 366 520 398 1000 376V500H0z')}${hill('path', 'M0 442H1000V470H0z')}</svg>
    ${POSTS.map((p) => `<div class="tz__p" style="left:${p.at}%"><p class="tz__q"><span>${p.name}</span>${p.ask}</p><i></i><div role="group" aria-label="${p.many ? 'Choose any' : 'Choose one'}: ${p.ask}">${p.signs.map((s, k) => `<button type="button" aria-pressed="${p.on.includes(k)}">${s}</button>`).join('')}</div></div><div class="tz__h tz__h--w" data-s="wait" style="left:${p.at}%">${hiker(p.agent)}</div>`).join('')}
    ${PASS.map((p, i) => `<div class="tz__h tz__h--p" aria-hidden="${!p.flag}" style="transform:translateX(${(4 + i * 21).toFixed(0)}vw)">${hiker(p.agent, p.flag ? `<p class="tz__f">${p.flag}</p>` : '')}</div>`).join('')}</div>
  <p class="tz__s"><button type="button" class="go">${SEND}</button><span class="ed-reserve" aria-live="polite"><span>${WAITS}</span>${reserveHTML([WAITS, SENT])}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.tz'), view = el.querySelector('.tz__v'), posts = [...el.querySelectorAll('.tz__p')], waits = [...el.querySelectorAll('.tz__h--w')], pass = [...el.querySelectorAll('.tz__h--p')], send = el.querySelector('.go'), says = el.querySelector('.tz__s span > span');
  let sent = -1, held = false, on = 0, W = 0; const measure = () => { W = view.clientWidth; }; measure(); addEventListener('resize', measure);
  const show = () => { const ready = posts[1].querySelector('[aria-pressed="true"]'); set(send, sent >= 0 ? 'Sent' : ready ? SEND : 'Send 1 answer'); send.disabled = sent >= 0; set(says, sent >= 0 ? SENT : WAITS); };
  const pose = (n, s) => { if (n.dataset.s !== s) n.dataset.s = s; };
  /** Off along the path once answered; the next one with a question comes up from the left. */
  const LEAVE = 8, COME = 5.4;
  const scene = timeline({ el, frame(t, dt) {
    const k = sent < 0 ? -1 : t - sent; if (sent < 0 && !STILL && !held && t > 7) { sent = t; show(); }
    if (k > LEAVE + COME) { sent = -1; held = false; scene.t = 0; show(); }
    waits.forEach((n, i) => { const at = (POSTS[i].at / 100) * W, gone = k >= 0 && k < LEAVE, comes = k >= LEAVE, x = STILL || k < 0 ? 0 : gone ? k * clamp(k, 0, 1) * 150 : lerp(-at - 160, 0, clamp((k - LEAVE) / COME)); n.style.transform = `translateX(${x.toFixed(1)}px)`; pose(n, (gone && !STILL) || comes ? 'walk' : 'wait'); posts[i].toggleAttribute('data-done', k >= 0 && k < LEAVE + COME - 0.5); });
    if (STILL) return; on += dt;
const some = W < 820 ? 3 : PASS.length; pass.forEach((n, i) => { n.hidden = i >= some; const span = W + 560, x = (on * PACE + ((i / some + hash(i, 4) * 0.05 + 0.24) % 1) * span) % span; n.style.transform = `translateX(${(x - 460).toFixed(1)}px)`; });
  } });
  posts.forEach((p, i) => { const arms = [...p.querySelectorAll('button')]; arms.forEach((b) => { b.onclick = () => { held = true; if (sent >= 0) return; if (POSTS[i].many) b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); else arms.forEach((o) => o.setAttribute('aria-pressed', String(o === b))); show(); }; }); });
  send.onclick = () => { held = true; sent = Math.max(scene.t, 0); show(); scene.redraw(); };
}
