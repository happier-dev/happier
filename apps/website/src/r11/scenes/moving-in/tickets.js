// The night train. The inspector comes through, and every agent has its own season ticket already: the plan you pay for, as it is. A click with the punch, and
// it is still valid. The last passenger travels with an API key, and that is a ticket, too.
import { figure } from './people.js';
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { MARK, T, keys, line, n, on, put, quote, speak, stage } from './parts.js';

const H = 500, G = 440;
const RIDERS = [['claude', 'Claude plan'], ['codex', 'ChatGPT plan'], ['cursor', 'Cursor plan'], ['antigravity', 'Google plan'], ['copilot', 'Copilot plan'], ['opencode', 'API key']], X = [-490, -290, -90, 110, 310, 510];
const ticket = (word) => `<g class="tk-t"><rect x="-62" y="-22" width="124" height="44" rx="7" fill="#fff4d6"/><path d="M-62-6a6 6 0 0 1 0 12zM62-6a6 6 0 0 0 0 12z" fill="var(--wall)"/><path d="M-50-14h100M-50 14h100" stroke="#d9b86a" stroke-width="2" stroke-dasharray="4 4"/>${T(0, 6, word, { size: 15, fill: '#4a3414' })}<g class="tk-ok"><circle cx="52" cy="-20" r="13" fill="#2f9a63"/><path d="M46-20l4.500 5 8-10" fill="none" stroke="#fff" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/></g></g>`;
const seat = (x) => `<g transform="translate(${x} ${G})"><path d="M-68 0v-118q0-22 22-22h92q22 0 22 22V0z" fill="var(--seat)"/><path d="M-50-122h100v18H-50z" fill="var(--rest)"/></g>`, lap = (x) => `<path d="M${x - 76} ${G - 56}h152v40q0 16-16 16h-120q-16 0-16-16z" fill="var(--seat-2)"/>`;
const windows = Array.from({ length: 7 }, (_, i) => `M${-990 + i * 290} 74h220v138q0 14-14 14h-192q-14 0-14-14z`).join('');
const INSPECTOR = `<g><path d="M-14-40V0M14-40V0" stroke="#22304a" stroke-width="15" stroke-linecap="round"/><path d="M-40-128q0-16 16-16h48q16 0 16 16v84h-80z" fill="#2d4a86"/><path d="M0-144v100" stroke="#22385f" stroke-width="3"/><circle cx="10" cy="-116" r="4" fill="#ffd34d"/><circle cx="10" cy="-92" r="4" fill="#ffd34d"/><circle cx="10" cy="-68" r="4" fill="#ffd34d"/><g transform="translate(0 -190) scale(.92)">${MARK}</g><path d="M-52-236q52-26 104 0l4 20H-56z" fill="#2d4a86"/><path d="M-60-218q60-14 120 0v9q-60-12-120 0z" fill="#1c2c4c"/><circle cy="-232" r="7" fill="#ffd34d"/></g>`;
const SAYS = ['<b>Your plans travel with you.</b> The sign-ins on your computer go on working, and no new key is needed.', '<b>An API key is a ticket, too.</b> So is a gateway, or a model on your own computer.', '<b>Two accounts of the same kind?</b> Connect both, and the next one takes over when the first is used up.'];

export const html = `<div class="tk">${stage(H, `<path d="M-1000 0H1000V${H}H-1000z" fill="var(--wall)"/><g clip-path="url(#tk-w)"><path d="M-1000 60H1000V240H-1000z" fill="var(--night)"/><circle cx="-160" cy="112" r="22" fill="#fff3c4"/><g class="tk__out"><path d="${Array.from({ length: 24 }, (_, i) => `M${-1100 + i * 180} 240l${50 + hash(i) * 40}-${40 + hash(i, 1) * 56} ${60 + hash(i, 2) * 50} ${60 + hash(i, 3) * 30}z`).join('')}" fill="var(--hills)"/>${Array.from({ length: 24 }, (_, i) => `<path d="M${-1080 + i * 180} 214h12v12h-12z" fill="#ffd98c"/>`).join('')}</g></g><clipPath id="tk-w"><path d="${windows}"/></clipPath><path d="${windows}" fill="none" stroke="var(--frame)" stroke-width="12"/><path d="M-1000 34H1000" stroke="var(--frame)" stroke-width="8"/><path d="M-1000 ${G - 6}H1000V${H}H-1000z" fill="var(--floor)"/>
    ${[-890, -690, ...X, 710, 910].map(seat).join('')}${RIDERS.map(([who], i) => `<g class="tk__r" transform="translate(${X[i]} ${G - 34})"><g>${figure(who, { legs: false })}</g></g>`).join('')}${[-890, -690, ...X, 710, 910].map(lap).join('')}${RIDERS.map(([, word], i) => `<g class="tk__c" data-ok transform="translate(${X[i]} ${G - 66})">${ticket(word)}</g>`).join('')}<g class="tk__i" transform="translate(620 ${H - 6})">${INSPECTOR}<path class="tk-arm" d="M36-118q26 18 34 44" fill="none" stroke="#2d4a86" stroke-width="15" stroke-linecap="round"/><g class="tk-p" transform="translate(74 -66)"><path d="M-6-4l24-10M-6 4l24 12" stroke="#c9d0d8" stroke-width="7" stroke-linecap="round"/><circle r="7" fill="#f7f3ea"/></g></g>`,
  `${quote('tk__q tk__q--a', -470, 150, 'Tickets, please!')}${quote('tk__q tk__q--b', 440, 150, 'Still valid.')}`)}
  ${keys('Who travels', ['Your plans', 'An API key', 'Two accounts'])}${line(SAYS)}</div>`;

const WALK = 4.6, END = 7.6;
export function mount(host) {
  const el = host.querySelector('.tk'), man = el.querySelector('.tk__i'), cards = [...el.querySelectorAll('.tk__c')], riders = [...el.querySelectorAll('.tk__r > g')], out = el.querySelector('.tk__out'), [a, b] = el.querySelectorAll('.tk__q'), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')], punch = el.querySelector('.tk-p');
  let t = 0.1, held = false, about = 0;
  const only = () => cards.forEach((c, i) => on(c, 'data-dim', about === 1 && i !== 5));
  buttons.forEach((k, i) => { k.onclick = () => { held = true; about = i; buttons.forEach((q, j) => q.setAttribute('aria-pressed', String(i === j))); speak(says, SAYS[i], true); only(); t = i === 1 ? 3.6 : 0; }; });
  if (STILL) { cards.forEach((c) => on(c, 'data-ok', true)); on(b, 'data-on', true); return; }
  timeline({ el, frame(now, dt) {
    t += dt; if (t > END) t = 0;
    const x = lerp(-760, 590, clamp(t / WALK)) + (t > END - 0.8 ? ease((t - END + 0.8) / 0.8) * 560 : 0), step = t < WALK || t > END - 0.8;
    put(man, `translate(${n(x)} ${n(H - 6 - (step ? Math.abs(Math.sin(now * 9)) * 6 : 0))}) rotate(${n(step ? Math.sin(now * 9) * 1.6 : 0)})`);
    cards.forEach((c, i) => { const d = x + 74 - X[i], ok = d > 0; on(c, 'data-ok', ok); c.style.opacity = t < 0.3 ? n(t / 0.3) : 1; put(c.firstElementChild, `translate(0 ${n(Math.abs(d) < 90 ? -16 * (1 - Math.abs(d) / 90) : 0)}) rotate(${n(-4 + (i % 3) * 4)})`); });
    const near = Math.min(...X.map((q) => Math.abs(x + 74 - q))); put(punch, `translate(74 -66) rotate(${n(near < 30 ? -14 : 8)}) scale(1 ${near < 30 ? 0.6 : 1})`);
    riders.forEach((r, i) => put(r, `translate(0 ${n(Math.sin(now * 7 + i) * 1.2)}) rotate(${n(Math.sin(now * 1.4 + i * 1.7) * 1.8)})`)); out.run = ((out.run ?? 0) + dt * 260) % 180; put(out, `translate(${n(-out.run)} 0)`);
    on(a, 'data-on', t > 0.15 && t < 1.7); on(b, 'data-on', t > WALK - 0.7 && t < END - 0.9);
  } });
}
