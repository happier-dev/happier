// "Make it look like that." Four things lie on a table. Put one on the app and the whole app takes after it, down to its corners. Nothing is
// saved until you keep it, and Undo brings back what you had. The window is the one of glass.js, drawn with its classes.
import { composer, head, icon, mark } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { facts } from '../markup.js';
import { STILL, timeline } from '../scene.js';

/** `t` paints the chat, `s` the sidebar and title bar; `says` is what the agent answers. */
const LOOKS = {
  plain: { t: { canvas: '#ffffff', elev: '#fbfbfb', user: '#f1f1ef', line: 'rgba(0,0,0,.09)', fg: '#141416', fg2: '#5d5d63' }, s: { base: '#f6f6f4', sel: '#e9e9e6', fg: '#141416', fg2: '#5d5d63' } },
  melon: { name: 'a slice of watermelon', says: 'Red inside, green outside. I left the pips in.', t: { canvas: '#ff8f8b', elev: '#ffb3ae', user: '#fff1ec', line: 'rgba(90,10,20,.2)', fg: '#43090f', fg2: '#6b1a21' }, s: { base: '#1f7d43', sel: '#2f9a57', fg: '#f3ffe9', fg2: '#d2f0c4' } },
  teapot: { name: 'Granny’s teapot', says: 'Brown and orange, and a flower wherever there was room.', t: { canvas: '#f6dfb4', elev: '#fff0cf', user: '#ef9a3d', line: 'rgba(96,48,16,.25)', fg: '#40200c', fg2: '#6d421f' }, s: { base: '#7a3b16', sel: '#a5561f', fg: '#ffeecb', fg2: '#f3cf97' } },
  wasp: { name: 'a wasp', says: 'Black and yellow. Please don’t wave at it.', t: { canvas: '#ffd21f', elev: '#ffe26a', user: '#17150e', userFg: '#ffe89a', line: 'rgba(23,21,14,.3)', fg: '#17150e', fg2: '#4b4216' }, s: { base: '#17150e', sel: '#3b3515', fg: '#ffd94a', fg2: '#d9b94b' } },
  egg: { name: 'a fried egg', says: 'White, one yolk, and not one straight corner.', t: { canvas: '#fffdf6', elev: '#fff4cf', user: '#ffe08a', line: 'rgba(120,84,20,.16)', fg: '#3a2a10', fg2: '#6f5b33' }, s: { base: '#ffb21c', sel: '#ffcc5c', fg: '#3a2408', fg2: '#5f3f0c' } },
};
const THINGS = {
  melon: '<path d="M10 34h140C150 80 118 112 80 112S10 80 10 34z" fill="#2a8a4c"/><path d="M18 34h124c0 40-28 69-62 69S18 74 18 34z" fill="#eaf6cf"/><path d="M25 34h110c0 35-25 61-55 61S25 69 25 34z" fill="#f4525a"/><g fill="#3b1015"><path d="M52 50q6 6 0 12-6-6 0-12zM80 44q6 6 0 12-6-6 0-12zM108 50q6 6 0 12-6-6 0-12zM66 68q6 6 0 12-6-6 0-12zM94 68q6 6 0 12-6-6 0-12z"/></g>',
  teapot: '<path d="M116 56c34-10 36 36 2 40" fill="none" stroke="#7a3b16" stroke-width="10"/><path d="M40 62C22 58 22 40 8 34l14-6c14 8 16 18 26 22z" fill="#8f4a1c"/><path d="M34 74c0-30 22-40 46-40s46 10 46 40c0 26-18 38-46 38S34 100 34 74z" fill="#a5561f"/><path d="M50 40c6-14 54-14 60 0z" fill="#7a3b16"/><circle cx="80" cy="24" r="7" fill="#ef9a3d"/><g fill="#ffcf6b"><circle cx="80" cy="60" r="8"/><circle cx="95" cy="71" r="8"/><circle cx="89" cy="88" r="8"/><circle cx="71" cy="88" r="8"/><circle cx="65" cy="71" r="8"/></g><circle cx="80" cy="76" r="8" fill="#d8482f"/>',
  wasp: '<g class="ak-wing"><ellipse cx="66" cy="32" rx="15" ry="28" fill="#dff1fb" stroke="#8fb6c9" stroke-width="2" transform="rotate(-24 66 32)"/><ellipse cx="94" cy="32" rx="15" ry="28" fill="#dff1fb" stroke="#8fb6c9" stroke-width="2" transform="rotate(18 94 32)"/></g><path d="M22 74l-14 5 14 6z" fill="#17150e"/><rect x="20" y="48" width="96" height="54" rx="27" fill="#ffcd1c"/><path d="M42 50v50M64 48v54M86 48v54" stroke="#17150e" stroke-width="11"/><circle cx="122" cy="72" r="24" fill="#ffcd1c"/><circle cx="130" cy="68" r="6" fill="#17150e"/><path d="M122 60l14-5" stroke="#17150e" stroke-width="4" stroke-linecap="round"/><path d="M124 84q7-5 13 0" stroke="#17150e" stroke-width="3" stroke-linecap="round" fill="none"/><path d="M118 49q2-16 14-20M130 50q6-12 18-12" stroke="#17150e" stroke-width="3" fill="none" stroke-linecap="round"/>',
  egg: '<path d="M30 40c14-26 40-10 58-18 24-10 52 2 52 26 0 16 14 24 6 40-10 20-36 8-52 18-22 12-46 8-54-10-6-12-26-14-24-30 2-14 8-16 14-26z" fill="#fffdf6" stroke="#e6d9b8" stroke-width="3"/><circle cx="82" cy="64" r="25" fill="#ffb21c"/><path d="M68 56q5-10 15-10" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none"/>',
};
const NAMES = Object.keys(THINGS), pic = (id) => `<svg viewBox="0 0 160 120" aria-hidden="true">${THINGS[id]}</svg>`;
const vars = ({ t, s }) => [...Object.entries(t).map(([k, v]) => `--t-${k}:${v}`), ...Object.entries(s).map(([k, v]) => `--s-${k}:${v}`)].join(';');
const ASK = 'I’d like a new look. Like what? Pick something.', KEPT = 'It’s yours. Undo still works.';
const row = (agent, name, end, on) => `<span class="dk-th__row${on ? ' is-on' : ''}">${mark(agent, 15)}<b>${name}</b><small>${end}</small></span>`;
const START = 'melon';

export const html = `<div class="ak" data-look="${START}"><div class="ak__st"><div class="ak__w"><div class="ak__win dk-th__win" data-mode="light" style="${vars(LOOKS[START])}">
    <div class="dk-th__app"><div class="dk-th__top" aria-hidden="true"><span class="dk-tls"><i></i><i></i><i></i></span><span class="dk-th__crumb">web-app<i>/</i><b>Something nicer to look at</b></span></div>
      <div class="dk-th__body"><div class="dk-th__side" aria-hidden="true"><span class="dk-th__my"><b>My work</b>${icon('search', 16)}${icon('more', 16)}</span><span class="dk-th__label">Working 2</span>${row('codex', 'Checkout tests', '<i class="dk-th__ring"></i>')}${row('claude', 'Something nicer', '<i class="dk-th__ring"></i>', true)}<span class="dk-th__label">Sessions</span>${row('opencode', 'Release notes', '1h')}${row('antigravity', 'Dark photos', '3h')}${row('cursor', 'Rounding bug', '1d')}</div>
        <div class="dk-th__main"><div aria-hidden="true">${head({ mark: 'm:claude', title: 'Something nicer to look at', sub: 'web-app · studio-mac' })}</div>
          <div class="ak__f"><p class="ak__you">Make it look like <b>${LOOKS[START].name}</b>.</p>
            <div class="ak__card"><p class="ed-reserve"><span aria-live="polite">${LOOKS[START].says}</span>${reserveHTML([...NAMES.map((n) => LOOKS[n].says), ASK, KEPT])}</p><p class="ak__b"><button type="button" data-undo>Undo</button><button type="button" data-keep>Keep</button></p></div></div>
          <div aria-hidden="true">${composer({ chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Ask first' }] })}</div></div></div></div></div></div></div>
  <div class="ak__k" role="group" aria-label="What should it look like?">${NAMES.map((n) => `<button type="button" data-thing="${n}" aria-pressed="${n === START}">${pic(n)}<span>${LOOKS[n].name.replace(/^./, (c) => c.toUpperCase())}</span></button>`).join('')}</div></div>`;

export const more = facts([
  ['Say it your way', 'A mood, a colour, your brand. Ask for several, and try one after the other before you choose.'],
  ['Nothing is saved while you try', 'Keep saves the look. Undo brings back the one you had.'],
  ['More than colours', 'It can change corners and typefaces, too. If a look comes with CSS of its own, the agent asks before it puts it on.'],
  ['Then on your other devices', 'Choose which of your connected devices wear it, too. <a href="/features/little-things">More little things like this</a>'],
]);

export function mount(host) {
  const el = host.querySelector('.ak'), box = el.querySelector('.ak__w'), win = el.querySelector('.ak__win'), you = win.querySelector('.ak__you b'), line = win.querySelector('.ak__card span'), [undo, keep] = win.querySelectorAll('.ak__b button'), things = [...el.querySelectorAll('.ak__k button')];
  let look = START, kept = 'plain', before = 'plain', held = false, at = 0, turn = 0, wasThere = null;
  const buttons = () => { undo.disabled = look === 'plain'; keep.disabled = look === 'plain' || look === kept; };
  /** The new look grows over the old one from where the thing landed; the old window lies underneath until it is covered. */
  const wear = (id, says, from = [50, 30]) => {
    wasThere?.remove(); const old = win.cloneNode(true); old.inert = true; old.setAttribute('aria-hidden', 'true'); old.dataset.old = ''; box.prepend(old); wasThere = old;
    look = id; el.dataset.look = id; win.style.cssText = vars(LOOKS[id]); if (LOOKS[id].name) you.textContent = LOOKS[id].name; line.textContent = says; things.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.thing === id))); buttons();
    if (STILL || !win.animate) { old.remove(); return; }
    win.animate([{ clipPath: `circle(0% at ${from[0]}% ${from[1]}%)` }, { clipPath: `circle(125% at ${from[0]}% ${from[1]}%)` }], { duration: 720, easing: 'cubic-bezier(.3,.1,.25,1)' }).onfinish = () => old.remove();
  };
  const put = (id) => {
    const button = things.find((b) => b.dataset.thing === id), thing = button.querySelector('svg'); if (STILL || !thing.animate) { wear(id, LOOKS[id].says); return; }
    const a = thing.getBoundingClientRect(), w = win.getBoundingClientRect(), x = w.left + w.width * 0.62 - a.left - a.width / 2, y = w.top + w.height * 0.36 - a.top - a.height / 2, fly = thing.cloneNode(true); fly.classList.add('ak__fly'); button.append(fly);
    fly.animate([{ transform: 'none' }, { transform: `translate(${x * 0.6}px, ${y * 1.12}px) rotate(-16deg) scale(1.25)`, offset: 0.6 }, { transform: `translate(${x}px, ${y}px) rotate(6deg) scale(.5)` }], { duration: 480, easing: 'cubic-bezier(.4,0,.5,1)' }).onfinish = () => { fly.remove(); wear(id, LOOKS[id].says, [62, 36]); };
  };
  const scene = timeline({ el, frame(t) { if (STILL || held || t < at) return; at = t + 5; put(NAMES[turn++ % NAMES.length]); } });
  things.forEach((b) => { b.onclick = () => { held = true; put(b.dataset.thing); }; });
  undo.onclick = () => { held = true; if (look === kept) { kept = before; before = 'plain'; } wear(kept, kept === 'plain' ? ASK : KEPT, [80, 60]); };
  keep.onclick = () => { held = true; before = kept; kept = look; line.textContent = KEPT; buttons(); };
  if (!STILL) { win.style.cssText = vars(LOOKS.plain); el.dataset.look = look = 'plain'; line.textContent = ASK; things.forEach((b) => b.setAttribute('aria-pressed', 'false')); at = 0.2; } buttons(); scene.redraw();
}
