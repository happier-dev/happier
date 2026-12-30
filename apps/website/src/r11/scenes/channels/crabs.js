// Hermit crabs come out of the sea. Each is a new thread, looking for a shell. The shells lie there in the order you set, and the first one
// that fits is taken: the shell is the agent, with exactly the tools you gave it. From then on the crab lives in it, and so does the thread.
// One fits nowhere and goes back into the water.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, clamp, press, timeline } from '../scene.js';
import { keys } from './parts.js';

const SHELLS = [{ who: 'Forwarded mail', to: 'Codex', by: 'codex', tools: 'No tools' }, { who: 'Sales', to: 'Claude Code', by: 'claude', tools: 'Intake tools only' }, { who: 'Questions', to: 'Antigravity', by: 'antigravity', tools: 'Read-only' }];
const NEW = [
  { key: 'A forwarded mail', subject: 'Fwd: Contract draft', from: 'ana@acme.dev · forwarded', shell: 0 }, { key: 'A sales lead', subject: 'Pricing for 40 seats', from: 'sales@acme.dev', shell: 1 },
  { key: 'A question', subject: 'Where are the logs?', from: 'lead@acme.dev', shell: 2 }, { key: 'Something else', subject: 'You won a cruise', from: 'lucky@prizes.example', shell: -1 },
];
const HOME = [{ subject: '#ideas · Dark receipts', shell: 1 }, { subject: 'Ops · topic “Backups”', shell: 2 }, { subject: 'Fwd: Invoice #2231', shell: 0 }, { subject: 'Can I pay by invoice?', shell: 1 }, { subject: 'Does SSO work with Okta?', shell: 2 }, { subject: 'Fwd: New logo', shell: 0 }, { subject: 'A quote for 12', shell: 1 }, { subject: 'Invoice, again', shell: 0 }];
const say = (n) => (n.shell < 0 ? 'It fits no route, so no agent starts. The message is dropped, and you can see that it was.' : `Route ${n.shell + 1} fits first: ${SHELLS[n.shell].to}, ${SHELLS[n.shell].tools.toLowerCase()}. The thread has a Session of its own.`);

const shell = (i) => `<svg class="ccr__h ccr__h--${i}" viewBox="0 0 110 96" aria-hidden="true">${[
  '<path class="a" d="M10 88C-4 50 18 10 58 8c34 0 52 26 46 54-4 18-16 26-32 26z"/><path class="b" d="M80 86c18-26 8-58-20-58-22 0-32 20-24 34 6 10 22 8 22-4" fill="none"/>',
  '<path class="a" d="M8 88C2 66 14 52 24 44c2-16 12-26 24-30 4-8 14-12 20-6 22 2 40 22 38 48-1 20-12 32-34 32z"/><path class="b" d="M26 46c24-8 52 2 60 38M50 16c22 0 40 16 46 40M14 66c20-6 38 2 46 20" fill="none"/>',
  '<path class="a" d="M4 86L56 6q8-8 14 2l36 58c6 12-2 22-14 22H10z"/><path class="b" d="M40 32q26 0 44-6M26 54q36 0 70-8M12 76q46 0 90-8" fill="none"/>'][i]}</svg><i class="ccr__a">${logo(SHELLS[i].by)}</i>`;
const CRAB = `<svg class="ccr__b" viewBox="0 0 130 92" aria-hidden="true"><path class="tail" d="M40 74C14 78 4 60 14 48c8-9 20-4 18 6" fill="none" stroke="#f3a58f" stroke-width="17" stroke-linecap="round"/>
  <g class="l l1"><path d="M52 74l-14 14M66 78l-6 12" /></g><g class="l l2"><path d="M78 78l4 12M90 76l12 13"/></g><path d="M36 62c0-20 18-30 38-28 20 0 34 14 32 30-2 16-20 20-38 20S36 80 36 62z" fill="#e2603f"/>
  <path d="M84 42l4-22M98 48l10-20" stroke="#e2603f" stroke-width="4" stroke-linecap="round"/><circle cx="88" cy="17" r="8" fill="#fff"/><circle cx="109" cy="25" r="8" fill="#fff"/><circle cx="90.500" cy="17" r="3.600" fill="#1c1512"/><circle cx="111.500" cy="25" r="3.600" fill="#1c1512"/>
  <path d="M100 66c12-4 20 2 18 12-6 6-16 4-20-2z" fill="#c94c2e"/><path d="M108 74l9 6" stroke="#8e2f1a" stroke-width="2.600" stroke-linecap="round"/></svg>`.replace(/(\d)\.500/g, '$1.5').replace(/(\d)\.600/g, '$1.6');
const crab = (x, home = '') => `<div class="ccr__c"${home}><span>${CRAB}<span class="ccr__s">${x.shell < 0 ? '' : shell(x.shell)}</span></span><p><b>${x.subject}</b>${x.from ? `<small>${x.from}</small>` : ''}</p></div>`;

export const html = `<div class="ccr"><div class="ccr__w" aria-hidden="true"><svg><defs><pattern id="ccr-w" width="240" height="46" patternUnits="userSpaceOnUse"><path d="M0 0h240v18c-30 0-30 20-60 20s-30-20-60-20-30 20-60 20-30-20-60-20z"/></pattern></defs><rect width="100%" height="46" fill="url(#ccr-w)"/></svg></div>
  <div class="ccr__z"><ol>${SHELLS.map((s, i) => `<li>${shell(i)}<p><b><i>${i + 1}</i>${s.who}</b>${s.to} · <span>${s.tools}</span></p></li>`).join('')}</ol>${crab(NEW[1], ' data-on')}${HOME.map((h) => crab(h, ' data-home')).join('')}</div>
  ${keys('A new thread', NEW.map((n) => n.key), 1)}<p class="ccr__t ed-reserve"><span aria-live="polite">${say(NEW[1])}</span>${reserveHTML(NEW.map(say))}</p></div>`;

/** Seconds: a walk between two shells, a try, and how long the end stays. */
const WALK = 0.5, TRY = 0.62, REST = 3.2;
export function mount(host) {
  const el = host.querySelector('.ccr'), beach = el.querySelector('.ccr__z'), stones = [...el.querySelectorAll('ol li')], buttons = [...el.querySelectorAll('.c-keys button')], told = el.querySelector('.ccr__t span'), all = [...el.querySelectorAll('.ccr__c')];
  let me = all[0], homes = all.slice(1), at = STILL ? 1 : 0, since = 0, path = [], W = 0, H = 0, worn = false;
  const spot = (i) => { const r = stones[i].getBoundingClientRect(), b = beach.getBoundingClientRect(); return [r.left - b.left + r.width / 2, r.top - b.top + 20]; };
  const room = () => (W < 640 ? 3 : W < 1024 ? 4 : W < 1500 ? 6 : homes.length);
  const slot = (n) => { const row = room(), step = W / (row + (W < 1024 ? 0 : 0.2)); return [W / 2 + (n - (row - 1) / 2) * step, H - 62]; };
  const put = (node, x, y, face = 1, hop = 0) => { node.style.transform = `translate(${x.toFixed(1)}px, ${(y - hop).toFixed(1)}px)`; node.firstElementChild.style.transform = `scaleX(${face})`; };
  /** Where it goes: out of the water, along the shells until one fits, then home or back into the sea. */
  const plan = () => {
    const { shell: fit } = NEW[at], first = spot(0), out = [Math.max(40, first[0] - Math.min(190, W * 0.2)), -40]; path = [{ t: 0, p: out }, { t: 0.75, p: first }]; let t = 0.75;
    for (let i = 0; i < 3; i++) { t += TRY; path.push({ t, p: spot(i), tried: i }); if (i === fit) break; if (i < 2) { t += WALK; path.push({ t, p: spot(i + 1) }); } }
    t += fit < 0 ? 0.9 : 0.8; path.push({ t, p: fit < 0 ? [spot(2)[0] + Math.min(150, W * 0.14), -50] : slot(0), last: true });
  };
  const dress = (node, x) => { node.querySelector('.ccr__s').innerHTML = x.shell < 0 ? '' : shell(x.shell); node.querySelector('p').innerHTML = `<b>${x.subject}</b>${x.from ? `<small>${x.from}</small>` : ''}`; };
  let scene;
  const go = (i) => {
    if (worn && NEW[at].shell >= 0) { homes.unshift(me); me = homes.pop(); homes.forEach((h) => { h.dataset.home = ''; h.removeAttribute('data-on'); }); me.removeAttribute('data-home'); } // it moved in, and the others make room
    at = i; since = scene.t; worn = false; me.dataset.on = ''; me.removeAttribute('data-worn'); dress(me, NEW[i]); press(buttons, i); told.textContent = say(NEW[i]); plan(); };
  const settle = () => { W = beach.clientWidth; H = beach.clientHeight; plan(); };
  settle(); dress(me, NEW[at]); press(buttons, at); told.textContent = say(NEW[at]);
  scene = timeline({ el, still: 0, frame(t) {
    const end = path.at(-1).t, u = STILL ? end : t - since; if (!STILL && u > end + REST) { go((at + 1) % NEW.length); return; }
    const n = Math.max(1, path.findIndex((s) => s.t >= u)), b = u >= end ? path.at(-1) : path[n], a = u >= end ? b : path[n - 1], k = clamp((u - a.t) / Math.max(0.01, b.t - a.t)), moves = a.p[0] !== b.p[0] || a.p[1] !== b.p[1], fit = NEW[at].shell;
    if (!worn && fit >= 0 && u >= path.find((s) => s.tried === fit).t - 0.12) { worn = true; me.dataset.worn = ''; }
    const trying = b.tried !== undefined && !moves && u < end; stones.forEach((s, i) => { s.toggleAttribute('data-try', trying && b.tried === i && i !== fit); s.toggleAttribute('data-gone', worn && i === fit && u < end + 0.2); });
    put(me, a.p[0] + (b.p[0] - a.p[0]) * k, a.p[1] + (b.p[1] - a.p[1]) * k, b.last && b.p[0] < a.p[0] ? -1 : 1, trying ? Math.abs(Math.sin(k * Math.PI * 2)) * 13 : moves ? Math.abs(Math.sin(u * 20)) * 4 : 0); me.toggleAttribute('data-go', moves && u < end); me.toggleAttribute('data-in', u >= end); me.style.opacity = STILL ? 1 : fit < 0 && u > end - 0.35 ? clamp((end - u) / 0.35) : clamp(u / 0.25);
    homes.forEach((h, i) => { h.toggleAttribute('data-out', i + 1 >= room()); const [x, y] = slot(i + 1); if (h.at !== x) { h.at = x; put(h, x, y); } });
  } });
  addEventListener('resize', () => setTimeout(() => { settle(); scene.redraw(); }, 160)); document.fonts.ready.then(() => { settle(); scene.redraw(); });
  buttons.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
}
