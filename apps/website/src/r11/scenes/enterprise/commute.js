// Every morning the same agents come up from the underground, with a lunch box, a plant or their slippers, and go to work. You choose which
// house they work in: ours or yours. Its lights go on. Nobody ever walks from one house to the other, because an Account and its data stay
// with the Home they belong to.
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { keys, say, tell, walker } from './parts.js';

/** In units from the middle: the two doors, the room each agent needs, how far down the stairs go. */
const DOOR = 433, GAP = 98, DEEP = 150, RISE = 0.7, SPEED = 92;
const lunch = (lid, side) => `<g><path d="M46 88c0-16 28-16 28 0" fill="none" stroke="${lid}" stroke-width="6"/><rect x="18" y="88" width="84" height="54" rx="12" fill="${side}"/><path d="M18 108v-8a12 12 0 0 1 12-12h60a12 12 0 0 1 12 12v8z" fill="${lid}"/><rect x="52" y="102" width="16" height="13" rx="4" fill="#fff"/></g>`;
const PLANT = '<g transform="translate(18 46) scale(.7)"><path d="M60 98C40 82 30 58 34 36c16 10 24 30 26 62zM60 98c0-34-2-60 8-84 14 24 8 58-8 84zM60 98c8-26 22-42 42-48-2 24-20 42-42 48z" fill="#4aa36a"/><path d="M32 98h56l-8 50H40z" fill="#d8574b"/><path d="M28 92h64v13H28z" fill="#b8423a"/></g>';
const LAMP = '<g transform="translate(18 44) scale(.7)"><path d="M60 146V70" stroke="#c9963a" stroke-width="7"/><path d="M34 74l12-44h28l12 44z" fill="#ffd166"/><path d="M38 150h44v-9H38z" fill="#c9963a"/></g>';
const COFFEE = '<g><path d="M42 92h36l-6 54H48z" fill="#fff"/><path d="M38 84h44v10H38z" fill="#6b4022"/><path d="M44 108h32l-2 20H46z" fill="#c98a52"/></g>';
const SLIPPERS = '<g><path d="M22 138c-6-22 4-40 16-40s20 16 18 40c-1 10-32 10-34 0z" fill="#e58a63"/><path d="M26 118c2-14 24-14 28 0z" fill="#b8573a"/><circle cx="40" cy="108" r="7" fill="#fff"/><path d="M64 138c-6-22 4-40 16-40s20 16 18 40c-1 10-32 10-34 0z" fill="#e58a63"/><path d="M68 118c2-14 24-14 28 0z" fill="#b8573a"/><circle cx="82" cy="108" r="7" fill="#fff"/></g>';
const CREW = [['claude', lunch('#d8483c', '#f0725f')], ['codex', PLANT], ['opencode', COFFEE], ['antigravity', SLIPPERS], ['cursor', lunch('#2f7f78', '#5fb8ad')], ['claude', LAMP], ['codex', COFFEE]];
/** Who is already on the way when the scene comes into view. */
const START = [330, 225, 120];

const pane = (x, y, w, h, i) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" class="en-way__l" style="--d:${i * 0.14}s"/>`;
const OURS = `<svg class="en-way__h" data-home="0" viewBox="0 0 330 330" aria-hidden="true"><path d="M18 140L165 24l147 116v190H18z" fill="#f2c9a2"/><path d="M4 146L165 14l161 132-14 14L165 42 18 160z" fill="#a8452f"/>${pane(52, 172, 58, 50, 1)}${pane(136, 172, 58, 50, 2)}${pane(52, 250, 58, 50, 3)}${pane(138, 86, 54, 48, 4)}<path d="M222 210h66v120h-66z" fill="#6b2a1e"/><path d="M230 218h50v112h-50z" class="en-way__l" style="--d:0s"/></svg>`;
const YOURS = `<svg class="en-way__h" data-home="1" viewBox="0 0 330 330" aria-hidden="true"><path d="M10 74h310v256H10z" fill="#7d93a8"/><path d="M0 60h330v20H0z" fill="#4c6076"/><path d="M42 60V34h52v26zM238 60V18h34v42z" fill="#4c6076"/>${pane(120, 106, 52, 54, 1)}${pane(188, 106, 52, 54, 2)}${pane(256, 106, 44, 54, 3)}<path d="M138 196h162v104H138z" fill="#2c3a4a"/>${[0, 1, 2].map((r) => `<path d="M150 ${214 + r * 28}h138v17H150z" fill="#41536a"/><circle cx="276" cy="${222.5 + r * 28}" r="4" class="en-way__e"/><circle cx="262" cy="${222.5 + r * 28}" r="4" class="en-way__e"/>`).join('')}<path d="M36 210h66v120H36z" fill="#2c3a4a"/><path d="M44 218h50v112H44z" class="en-way__l" style="--d:0s"/></svg>`;
const SIGN = '<svg class="en-way__s" viewBox="0 0 90 230" aria-hidden="true"><path d="M45 60v170" stroke="#3a4150" stroke-width="8"/><rect x="5" y="2" width="80" height="80" rx="14" fill="#f0b13d"/><path d="M22 44h13V32h13V20h13" fill="none" stroke="#2b2620" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><text x="45" y="70" text-anchor="middle" font-size="17" font-weight="600" fill="#2b2620">08:45</text></svg>';
const SAYS = ['<b>The lights are on at ours.</b> We run the Home: nothing to install or keep running, and it’s hosted in the EU.', '<b>The lights are on at yours.</b> You run the Home inside your own network, with the same features.'];

export const html = `<div class="en en-way" data-to="1"><div class="en-stage" style="--h:420"><div class="en-world"><i class="en-way__t" aria-hidden="true"></i><i class="en-way__g" aria-hidden="true"></i>${OURS}${YOURS}<b class="en-way__n" data-home="0">Happier Cloud</b><b class="en-way__n" data-home="1">Your own servers</b>
  <i class="en-way__u" aria-hidden="true"></i>${SIGN}<ol class="en-way__c" aria-hidden="true">${CREW.map(([id, thing]) => `<li>${walker(id, thing)}</li>`).join('')}</ol><i class="en-way__r" aria-hidden="true"></i></div></div>
  ${keys('Who runs your Home', ['Hosted by us', 'Hosted by you'], 1)}${say(SAYS[1], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-way'), buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span'), world = el.querySelector('.en-world'); let to = 1, since = 0, now = 0, held = false, wide = 0;
  // x is null while somebody is still on the train; up is how far up the stairs they are.
  const crew = [...el.querySelectorAll('.en-way__c li')].map((li, i) => ({ li, leg: li.querySelector('.en-legs path'), x: START[i] ?? null, up: 1, wait: i }));
  const choose = (i) => { to = i; since = now; el.dataset.to = String(i); press(buttons, i); tell(told, SAYS[i]); if (STILL) crew.forEach((a, k) => { a.x = k < START.length ? (i ? START[k] : -START[k]) : null; }); };
  const scene = timeline({ el, frame(t, dt) {
    now = t; wide ||= el.offsetWidth; if (!STILL && !held && t - since > 6.5) choose(1 - to); const dir = to ? 1 : -1;
    if (!STILL && !crew.some((a) => a.x !== null && Math.abs(a.x) < GAP)) { const next = crew.filter((a) => a.x === null).sort((a, b) => a.wait - b.wait)[0]; if (next) { next.x = 0; next.up = 0; } }
    crew.forEach((a, i) => {
      a.li.style.visibility = a.x === null ? 'hidden' : ''; if (a.x === null) return;
      if (a.up < 1) a.up = Math.min(1, a.up + dt / RISE); else if (!STILL) a.x += dir * SPEED * dt;
      const down = (1 - ease(a.up)) * DEEP, step = STILL ? 0 : Math.sin(t * 8.5 + i * 1.7), inside = clamp((DOOR - a.x * dir) / 30);
      if (!inside) { a.x = null; a.wait = t + crew.length; a.li.style.visibility = 'hidden'; return; }
      a.li.style.opacity = inside.toFixed(2); a.li.style.zIndex = Math.abs(a.x) > 66 ? 3 : 1; a.li.style.clipPath = down ? `inset(-60px -60px ${down.toFixed(1)}px)` : '';
      a.li.style.transform = `translate(${(a.x - 46).toFixed(1)}px, ${(down - Math.abs(step) * 6).toFixed(1)}px) rotate(${(dir * 2 + step * 1.6).toFixed(1)}deg)`; a.leg.style.transform = `translateX(${(step * 6).toFixed(1)}px)`;
    });
    world.style.setProperty('--cam', wide < 820 ? `${-dir * 285}px` : '0px');
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; choose(i); scene.redraw(); }; });
  addEventListener('resize', () => { wide = 0; });
}
