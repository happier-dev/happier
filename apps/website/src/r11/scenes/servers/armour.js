// A fresh server stands in a rain of arrows. Around it hang five pieces of armour, one for each checked recipe. Leave off what you don't
// want, apply the rest, and piece by piece it is dressed; then the arrows drop off.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, set, timeline } from '../scene.js';

/** `side` is where a piece hangs; `art` is drawn in the server's own 240 by 300 picture, so it hangs and sits in the same shape. */
const PIECES = [
  { id: 'ssh', side: 'l', title: 'SSH hardening', bare: 'Password login allowed', worn: 'Keys only, fail2ban watching', view: '52 -8 136 92', art: '<path d="M64 78V48q0-48 56-48t56 48v30z" fill="#aab4bf"/><path d="M80 44h80v16H80z" fill="#22262e"/><path d="M114 60h12v18h-12z" fill="#22262e"/><path d="M120 0q30-14 42 8-18-2-42 4z" fill="#d9412c"/>' },
  { id: 'fw', side: 'l', title: 'Firewall', bare: 'Every port is open', worn: 'Only 22, 80 and 443', view: '-18 104 100 124', art: '<path d="M-10 122q22 0 40-12 18 12 40 12v46q0 34-40 52-40-18-40-52z" fill="#2f5bd8"/><path d="M30 110v110M-10 158h80" stroke="#f4c534" stroke-width="9"/>' },
  { id: 'updates', side: 'l', title: 'Packages & security updates', bare: 'No updates scheduled', worn: 'They install themselves', view: '56 96 128 104', art: '<path d="M66 104h108v56q-10 30-54 34-44-4-54-34z" fill="#c3ccd5"/><path d="M120 106v86M72 134h96" stroke="#8d98a4" stroke-width="5"/><circle cx="84" cy="118" r="4" fill="#8d98a4"/><circle cx="156" cy="118" r="4" fill="#8d98a4"/>' },
  { id: 'docker', side: 'r', title: 'Docker & Caddy', bare: 'Nothing can run your apps', worn: 'Running, with HTTPS', view: '48 196 144 54', art: '<path d="M58 206h124v24H58z" fill="#8c4a2a"/><rect x="106" y="201" width="28" height="34" rx="5" fill="#f4c534"/><rect x="66" y="214" width="26" height="28" rx="5" fill="#6b3520"/><rect x="148" y="214" width="26" height="28" rx="5" fill="#6b3520"/>' },
  { id: 'monitor', side: 'r', title: 'Monitoring', bare: 'Nobody is watching', worn: 'One message per outage', view: '176 86 74 116', art: '<path d="M213 96v24" stroke="#6b4630" stroke-width="6"/><path d="M195 120h36l8 60h-52z" fill="#6b4630"/><path d="M200 128h26l5 44h-36z" fill="#ffe08a"/><path d="M213 140q12 14 0 28-12-14 0-28z" fill="#f0813a"/>' },
];
const N = PIECES.length, count = (n) => `${n} recipe${n === 1 ? '' : 's'}`;
const SAYS = { pick: 'Happier looks at the server first, so nothing that already runs is overwritten.', look: 'Inspecting vps-1: running services, open ports, what is already installed.', diff: (n) => `Every package, port and script line for ${count(n)}, shown before a command runs.`, apply: (title) => `Applying ${title}.`, done: 'Hardened, watched and ready for apps.', some: (n) => `${n} of ${N} recipes applied. The rest is still open.` };
const RACK = `<rect x="66" y="22" width="108" height="222" rx="14" fill="#5c6474"/>${[0, 1, 2, 3, 4].map((i) => `<rect x="78" y="${36 + i * 40}" width="84" height="28" rx="6" fill="#3a404d"/><circle cx="92" cy="${50 + i * 40}" r="4" fill="#5ad38c"/><circle cx="105" cy="${50 + i * 40}" r="4" fill="#ffbe5c"/>`).join('')}<path d="M94 244v40H80M146 244v40h14" stroke="#3a404d" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
const hook = (p) => `<label data-id="${p.id}"><input type="checkbox" checked><svg viewBox="${p.view}" aria-hidden="true">${p.art}</svg><span><b>${p.title}</b><small class="ed-reserve"><span data-is>${p.bare}</span>${reserveHTML([p.bare, p.worn])}</small></span></label>`;
const side = (id) => PIECES.filter((p) => p.side === id).map(hook).join('');
const ARROWS = 9;

export const html = `<div class="za"><div class="za__v"><div class="za__q" aria-hidden="true">${'<i></i>'.repeat(ARROWS)}</div><div class="za__l">${side('l')}</div><svg class="za__k" viewBox="-20 -12 280 304" role="img" aria-label="A fresh server, and the armour its recipes give it">${RACK}${PIECES.map((p) => `<g data-on="${p.id}">${p.art}</g>`).join('')}</svg><div class="za__l za__l--r">${side('r')}</div></div>
  <p class="za__a ed-reserve"><span role="status">${SAYS.pick}</span>${reserveHTML([SAYS.pick, SAYS.look, SAYS.diff(N), SAYS.apply(PIECES[2].title)])}</p><p class="za__s"><button type="button" class="go">Review &amp; apply ${count(N)}</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.za'), view = el.querySelector('.za__v'), hooks = [...el.querySelectorAll('label')], boxes = hooks.map((h) => h.querySelector('input')), worn = PIECES.map((p) => el.querySelector(`[data-on="${p.id}"]`)), says = el.querySelector('[role=status]'), go = el.querySelector('.go'), arrows = [...el.querySelectorAll('.za__q i')], order = hooks.map((h) => PIECES.findIndex((p) => p.id === h.dataset.id));
  let W = 0, phase = 'pick', since = 0, now = 0, held = false, list = [];
  const chosen = () => order.filter((_, i) => boxes[i].checked).sort((a, b) => a - b), label = () => { const n = chosen().length; set(go, phase === 'done' ? 'Take it off again' : phase === 'run' ? 'Applying' : `Review & apply ${count(n)}`); go.disabled = phase === 'run' || (phase === 'pick' && !n); };
  /** A piece leaves its hook and lands on the server. */
  const wear = (i, on) => { const at = order.indexOf(i), h = hooks[at]; if (h.hasAttribute('data-worn') === on) return; h.toggleAttribute('data-worn', on); worn[i].toggleAttribute('data-worn', on); set(h.querySelector('[data-is]'), on ? PIECES[i].worn : PIECES[i].bare); if (!on || STILL) return; const a = h.querySelector('svg').getBoundingClientRect(), b = worn[i].getBoundingClientRect(); worn[i].animate([{ transform: `translate(${a.left + a.width / 2 - b.left - b.width / 2}px, ${a.top + a.height / 2 - b.top - b.height / 2}px) scale(.8)` }, { transform: 'none' }], { duration: 620, easing: 'cubic-bezier(.3,.9,.3,1)' }); };
  const strip = () => { PIECES.forEach((_, i) => wear(i, false)); phase = 'pick'; since = now; boxes.forEach((b) => { b.disabled = false; }); set(says, SAYS.pick); label(); };
  const finish = () => { phase = 'done'; since = now; set(says, list.length === N ? SAYS.done : SAYS.some(list.length)); label(); };
  const start = () => { list = chosen(); if (!list.length) return; phase = 'run'; since = now; boxes.forEach((b) => { b.disabled = true; }); label(); if (STILL) { list.forEach((i) => wear(i, true)); finish(); } };
  boxes.forEach((b) => { b.onchange = () => { held = true; label(); }; }); go.onclick = () => { held = true; if (phase === 'done') strip(); else start(); };
  const measure = () => { W = view.clientWidth; }; measure(); addEventListener('resize', measure);
  timeline({ el, frame(t) {
    now = t; const k = t - since; if (STILL) return;
    if (phase === 'run') { if (k < 1.4) set(says, SAYS.look); else if (k < 2.9) set(says, SAYS.diff(list.length)); else { const n = Math.floor((k - 2.9) / 0.85); if (n < list.length) { set(says, SAYS.apply(PIECES[list[n]].title)); wear(list[n], true); } else finish(); } }
    else if (!held && phase === 'pick' && k > 4) start(); else if (!held && phase === 'done' && k > 7) strip();
    // Arrows come from both edges. Armour turns them away; without it they hit.
    const safe = worn.filter((n) => n.hasAttribute('data-worn')).length / N, reach = Math.min(W * 0.2, 74);
    arrows.forEach((n, i) => { const v = (t * 0.42 + i / ARROWS + hash(i, 3) * 0.1) % 1, from = i % 2 ? 1 : -1, turn = Math.floor(t * 0.42 + i / ARROWS + hash(i, 3) * 0.1), y0 = W < 700 ? 40 + hash(i * 7 + turn, 5) * 210 : (from < 0 ? [151, 257, 40, 150, 362] : [204, 74, 334, 204, 336])[Math.floor(hash(i * 7 + turn, 5) * 5)] + (hash(turn, i + 9) - 0.5) * 12, fly = clamp(v / 0.56), off = hash(turn, i) < safe, after = clamp((v - 0.56) / 0.44), x = W / 2 + from * ((W / 2 + 60) * (1 - fly) + reach * fly + (off ? after * 90 : -after * 5)), y = y0 + (off ? after * after * 230 - Math.sin(after * 3.1) * 34 : 0); n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(from > 0 ? 180 : 0) + (off ? after * 420 * from : 4 * from)}deg)`; n.style.opacity = off ? 1 - after * after : after > 0.7 ? 1 - (after - 0.7) / 0.3 : 1; });
  } });
  label();
}
