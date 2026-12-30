// A garden light with a motion sensor, at night. Something walks past, and either the light goes on or it stays dark; somebody at the
// window wonders. The trigger's history below knows what came by and why it ran or didn't. Press a line, and it walks past again.
import * as A from '../../engines/aui.js';
import { STILL, clamp, timeline } from '../scene.js';

/** Who walks past, 120 wide and standing on y = 100, looking to the right. */
const ANIMALS = {
  hedgehog: '<path d="M14 98C2 60 26 38 54 40c26 0 40 22 42 42l12 8c3 3 0 6-3 7l-16 2z" fill="#6b503c"/><path d="M14 98C2 60 26 38 54 40l-4 58zM20 60 10 52M28 48l-8-11M40 41l-5-13M54 39l0-14M66 43l5-12M77 51l9-9M16 74 4 70" fill="#4a3629" stroke="#4a3629" stroke-width="4" stroke-linecap="round"/><path d="M80 66c14 2 20 14 28 23 2 5-2 8-6 8H78z" fill="#e2bd94"/><circle cx="91" cy="80" r="3" fill="#1b1512"/><circle cx="109" cy="90" r="4.4" fill="#1b1512"/><path d="M34 96v6M74 96v6" stroke="#c99f75" stroke-width="7" stroke-linecap="round"/>',
  cat: '<path d="M22 66C2 58 4 30 14 22" fill="none" stroke="#3a3f52" stroke-width="8" stroke-linecap="round"/><path d="M20 98V72c0-12 12-18 28-18h26l6-30 9 11h12l9-11 2 30c0 12-8 17-14 18v26h-9V80H38v18z" fill="#3a3f52"/><path d="M84 45h7M99 45h7" stroke="#ffd76a" stroke-width="4.4" stroke-linecap="round"/><path d="M93 53h6l-3 3z" fill="#e9a0a0"/>',
  moose: '<g fill="#d3b184"><path d="M78 6C58 8 50-8 52-24c8 4 8 10 12 12 0-8 0-14 4-20 6 8 4 16 8 22 2-6 4-12 10-16 2 12-2 22-4 28zM94 6c20 2 28-14 26-30-8 4-8 10-12 12 0-8 0-14-4-20-6 8-4 16-8 22-2-6-4-12-10-16-2 12 2 22 4 28z"/></g><path d="M8 98V48c0-14 14-20 30-20h28l8-20h24c8 0 10 10 10 16l12 16c3 6-1 14-9 14H96L88 66v32H76V70H22v28z" fill="#7a5238"/><path d="M8 98V60h12v38zM76 98V70h12v28z" fill="#643f29"/><circle cx="96" cy="20" r="3.4" fill="#fff"/><circle cx="97" cy="20" r="1.8" fill="#1b1512"/><path d="M92 54c0 10 4 12 6 16 3-5 5-8 4-16z" fill="#643f29"/><circle cx="113" cy="44" r="2.4" fill="#3b2417"/>',
  snail: '<path d="M16 98c-6 0-8-6-2-8 22-6 52-4 68-14l8-20c4-8 16-4 14 6l-6 26c-2 8-8 10-16 10z" fill="#d9b48a"/><path d="M96 56l-3-16M103 57l6-14" stroke="#d9b48a" stroke-width="4" stroke-linecap="round"/><circle cx="93" cy="38" r="4" fill="#1b1512"/><circle cx="110" cy="41" r="4" fill="#1b1512"/><circle cx="48" cy="62" r="29" fill="#b0604f"/><path d="M48 62c0-6 9-5 9 2 0 10-17 11-19-2-1-15 22-20 28-4" fill="none" stroke="#7d3c33" stroke-width="5" stroke-linecap="round"/>',
};
/** The trigger's history, newest first: when, what came by, what became of it and why. */
const SEEN = [
  { id: 'moose', at: '03:12', what: '#216 is ready for review', did: 'Ran', why: 'It started run 88', walk: 3.4, say: 'What was that?' },
  { id: 'cat', at: '02:40', what: '#215 changes only docs', did: 'Didn’t run', why: 'Your filter leaves docs out', walk: 2.8 },
  { id: 'hedgehog', at: '01:55', what: '#214 is still a draft', did: 'Didn’t run', why: 'Your filter wants it ready', walk: 3 },
  { id: 'snail', at: '00:20', what: '#213 is ready for review', did: 'Waits', why: 'build-1 is off. It runs when it’s back', walk: 6 },
  { id: 'nobody', at: '23:00', what: 'Nothing came by', did: 'Didn’t run', why: 'GitHub was there. Nobody asked', walk: 2.4, say: 'So quiet.' },
];
const ORDER = [0, 2, 1, 4, 3];

const bush = (x, s) => `<g transform="translate(${x} 330) scale(${s})"><circle cx="-34" cy="-18" r="26"/><circle cx="0" cy="-34" r="34"/><circle cx="36" cy="-20" r="28"/><path d="M-60-20H64V8H-60z"/></g>`;
const HOUSE = `<svg class="gdn__h" viewBox="0 0 520 330" aria-hidden="true"><path d="M20 118 260 8l240 110z" fill="#2c2a3d"/><path d="M52 112h416v218H52z" fill="#75695f"/><path d="M52 112h416v16H52z" fill="#000" opacity=".22"/><path d="M52 160h416M52 196h416M52 232h416M52 268h416M52 304h416" stroke="#000" stroke-opacity=".1" stroke-width="2"/><rect x="222" y="206" width="76" height="124" rx="4" fill="#3f4f5b"/><circle cx="286" cy="272" r="4" fill="#d8c27a"/>
  <rect x="92" y="150" width="88" height="82" rx="4" fill="#1a1c2b"/><g class="gdn__me"><rect x="92" y="150" width="88" height="82" rx="4" fill="#ffd98c"/><path d="M108 232c0-24 12-30 28-30s28 6 28 30z" fill="#e8a13a"/><path d="M114 178c-2-30 46-30 44 0l4 34h-52z" fill="#3b2a20"/><path d="M119 180c0-22 34-22 34 0 0 28-34 28-34 0z" fill="#e0a87e"/><path d="M119 178c0-24 34-24 34 0-10-1-20-5-24-9-2 4-5 7-10 9z" fill="#3b2a20"/><circle cx="130" cy="182" r="2.2"/><circle cx="143" cy="182" r="2.2"/><circle cx="137" cy="193" r="2.6" fill="#7a3c30"/></g><path d="M136 150v82M92 191h88" stroke="#3a3330" stroke-width="4"/>
  <rect x="340" y="150" width="88" height="82" rx="4" fill="#1a1c2b"/><path d="M384 150v82M340 191h88" stroke="#3a3330" stroke-width="4"/>
  <path d="M260 156v14" stroke="#1d1b28" stroke-width="7"/><path d="M238 184c0-22 44-22 44 0z" fill="#1d1b28"/><circle class="gdn__b" cx="260" cy="186" r="9"/><circle class="gdn__e" cx="286" cy="164" r="4"/></svg>`;
const row = (s, i) => `<li><button type="button" class="aui-row" aria-pressed="${i === ORDER[0]}" data-i="${i}"><time>${s.at}</time><span class="aui-row__t"><b>${s.what}</b><small>${s.why}</small></span><em data-did="${s.did}">${s.did}</em></button></li>`;

export const html = `<div class="gdn"><div class="gdn__g"><i class="gdn__moon"></i><div class="gdn__f"></div>${HOUSE}<i class="gdn__cone"></i>
    <svg class="gdn__w" viewBox="0 0 1911 340" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g fill="#163c30">${bush(120, 1.2)}${bush(470, 0.9)}${bush(1480, 1)}${bush(1790, 1.3)}</g></svg>
    <p class="gdn__say"></p>${SEEN.map((s) => (ANIMALS[s.id] ? `<div class="gdn__a" data-id="${s.id}"><span>${s.what.split(' ')[0]}</span><svg viewBox="0 -40 124 144" aria-hidden="true">${ANIMALS[s.id]}</svg></div>` : '')).join('')}</div>
  <div class="gdn__l aui"><p><b>History</b><span>Review a pull request · when one is ready</span></p><ul>${SEEN.map(row).join('')}</ul></div></div>`;

export function mount(host) {
  const el = host.querySelector('.gdn'), garden = el.querySelector('.gdn__g'), keys = [...el.querySelectorAll('[data-i]')], say = el.querySelector('.gdn__say'), who = SEEN.map((s) => el.querySelector(`[data-id="${s.id}"]`));
  let turn = 0, now = ORDER[0], since = 0;
  const show = (i) => { now = i; since = 0; keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i))); };
  const draw = (dt) => {
    since += dt; const s = SEEN[now], k = STILL ? 0.5 : since / s.walk, w = garden.clientWidth, half = s.id === 'snail' ? 0.16 : 0.36;
    who.forEach((a, i) => { if (!a) return; const on = i === now; a.style.visibility = on ? '' : 'hidden'; if (!on) return; const x = w * (0.5 - half + k * half * 2), hop = s.id === 'snail' ? 0 : Math.abs(Math.sin(since * (s.id === 'hedgehog' ? 13 : 8))) * 5; a.style.transform = `translate(${x.toFixed(1)}px, ${-hop}px)`; a.style.opacity = clamp(Math.min(k, 1 - k) * 9); });
    // It ran: the light goes on when the visitor is in front of it, and stays a moment.
    const lit = s.did === 'Ran' && (STILL || (k > 0.36 && k < 1.15)); garden.toggleAttribute('data-lit', lit); garden.toggleAttribute('data-seen', k > 0.36 && k < 0.7);
    const talk = s.say && (STILL || k > 0.5) ? s.say : ''; garden.toggleAttribute('data-up', !!talk); if (talk && say.textContent !== talk) say.textContent = talk;
    if (!STILL && k > 1.35) { turn += 1; show(ORDER[turn % ORDER.length]); }
  };
  keys.forEach((b) => { b.onclick = () => { turn = ORDER.indexOf(+b.dataset.i); show(+b.dataset.i); draw(0); }; });

  timeline({ el, frame: (t, dt) => draw(dt) });
}
