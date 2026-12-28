// Night over a field, and visitors from everywhere: every assistant comes in a ship of its own, and the last one built its rocket from a
// cardboard box. They all speak MCP, so each may land at your address, and you see who gets out before you open the door.
import { STILL, clamp, hash, lerp, press, set, timeline } from '../scene.js';
import { WHO, buddy, logo } from './parts.js';

const lamp = (n) => Array.from({ length: n }, (_, i) => `<circle class="lamp" cx="${28 + i * (84 / (n - 1))}" cy="${56 + Math.sin((i / (n - 1)) * Math.PI) * 6}" r="4"/>`).join('');
/** One ship each, 140 by 90. Its logo sits in the middle. */
const SHIP = {
  chatgpt: `<path d="M40 42c0-40 60-40 60 0z" fill="#bfeee0" opacity=".8"/><path d="M4 52c0-16 132-16 132 0 0 24-132 24-132 0z" fill="var(--c)"/>${lamp(5)}`,
  claude: '<path d="M106 40c16-14 24-4 32-16-2 22-12 30-30 34zM30 34C6 26 2 60 34 62l-2-9C16 52 18 38 30 43z" fill="var(--c)"/><path d="M26 50c0-26 22-34 44-34s44 8 44 34-20 32-44 32-44-8-44-32z" fill="var(--c)"/><path d="M48 18c4-10 40-10 44 0z" fill="#f6c6a2"/><circle cx="70" cy="6" r="5" fill="#f6c6a2"/>',
  'grok-bot': '<path d="M70 4L138 62c-20 14-116 14-136 0z" fill="var(--c)"/><path d="M2 62c20 14 116 14 136 0l-10 10c-24 9-92 9-116 0z" fill="#8f887a"/>',
  cursor: '<path d="M70 4l46 24v36L70 88 24 64V28z" fill="var(--c)"/><path d="M70 46l46-18v36L70 88z" fill="#000" opacity=".22"/><path d="M70 4l46 24-46 18-46-18z" fill="#fff" opacity=".25"/>',
  'codex-cli': '<path d="M50 14L40 0M90 14l10-14" stroke="#c9d2e4" stroke-width="3"/><circle cx="40" cy="2" r="4" fill="#ffd76a"/><circle cx="100" cy="2" r="4" fill="#ffd76a"/><rect x="20" y="12" width="100" height="62" rx="10" fill="var(--c)"/><rect x="28" y="20" width="84" height="46" rx="4" fill="#d9e0ee"/><path d="M34 74h16l-3 12h-10zM90 74h16l-3 12H93z" fill="#5b6578"/>',
  'claude-code': `<path d="M34 56L18 90M106 56l16 34M70 60v30" stroke="#8d3a1c" stroke-width="6" stroke-linecap="round"/><path d="M12 48c0-32 116-32 116 0 0 22-116 22-116 0z" fill="var(--c)"/>${lamp(4)}`,
  'any-mcp': '<path d="M34 24h64l28 22-28 22H34z" fill="var(--c)"/><path d="M98 24l28 22-28 22z" fill="#a87d48"/><path d="M46 24L26 6v18zM46 68L26 86V68z" fill="#a87d48"/><path d="M34 34h22M34 58h16M84 24v12" stroke="#efe2c4" stroke-width="8"/><path d="M34 46C18 38 10 42 2 46c8 6 16 8 32 0z" fill="#ff9d4d"/><path d="M58 25l6 42" stroke="#7d5a2e" stroke-width="2" stroke-dasharray="5 4"/>',
};
const HOUSE = '<svg viewBox="0 0 220 176" aria-hidden="true"><path d="M164 20h18v40h-18z" fill="#8a4a3a"/><path d="M0 78L110 6l110 72z" fill="#a9574a"/><path d="M16 76h188v100H16z" fill="#e9dcc6"/><path d="M92 122h36v54H92z" fill="#7a4d2c"/><circle cx="120" cy="150" r="2.6" fill="#ffd76a"/></svg>';
/** Windows of the house, in hundredths: one lights up for everybody you let in. */
const PANES = [[13, 47], [31, 47], [56, 47], [74, 47], [13, 72], [27, 72], [74, 72]];
const STARS = Array.from({ length: 70 }, (_, i) => `<circle cx="${(hash(i, 1) * 1920).toFixed(0)}" cy="${(hash(i, 2) * 300).toFixed(0)}" r="${(Math.abs(hash(i, 1) - 0.5) < 0.2 && hash(i, 2) < 0.66 ? 0 : 0.7 + hash(i, 3) * 1.1).toFixed(1)}" opacity="${(0.25 + hash(i, 4) * 0.6).toFixed(2)}"/>`).join('');
const ask = (a) => `Connect ${a.name}?`;

export const html = `<div class="cuf" data-step="card" style="--c:${WHO[1].hue}"><div class="cuf__s"><svg class="cuf__sky" viewBox="0 0 1920 470" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g fill="#fff">${STARS}</g><path d="M0 380c240-40 520-52 960-40s700-26 960 20v130H0z" fill="var(--far)"/><path d="M0 410c300-24 640-30 960-26s660-14 960 16v90H0z" fill="var(--near)"/></svg>
    <div class="cuf__h">${HOUSE}${PANES.map(([x, y], i) => `<i style="left:${x}%;top:${y}%;--c:${WHO[i].hue};color:${WHO[i].ink}"${i === 0 ? ' data-on' : ''}>${logo(WHO[i].mark)}</i>`).join('')}<code>home.example.com/mcp</code></div>
    <i class="cuf__b" aria-hidden="true"></i><div class="cuf__a" aria-hidden="true">${buddy('claude')}</div>
    ${WHO.map((a, i) => `<button type="button" class="cuf__u" aria-pressed="${i === 1}" style="--c:${a.hue};color:${a.ink}" data-id="${a.id}"><span><svg viewBox="0 0 140 90" aria-hidden="true">${SHIP[a.id]}</svg><i>${logo(a.mark)}</i></span><b>${a.name}</b></button>`).join('')}</div>
    <div class="cuf__c"><b>${ask(WHO[1])}</b><p>Approve only if you just started this in <span>Claude</span>.</p><p class="cuf__r">Read only</p><div><button type="button" class="go">Connect</button><button type="button">Don’t connect</button></div></div></div>`;

/** Where the ships wait, in hundredths of the width and px from the top: beside each other on a computer, in two rows on a phone. */
const SKY = [[6, 40], [16.5, 150], [27, 20], [39, 96], [82, 30], [94, 58], [85, 178]], SKY_TABLET = [[6, 30], [17, 140], [27, 10], [40, 90], [91, -34], [92, 78], [92, 190]], SKY_PHONE = [[13, 0], [38, 8], [63, 0], [88, 8], [25, 84], [50, 92], [75, 84]];
const PARK = [6, 15, 24, 69, 78, 87, 96], CARD = 0.75, YES = 2.5, IN = 3.3, NEXT = 3.7;
export function mount(host) {
  const el = host.querySelector('.cuf'), stage = el.querySelector('.cuf__s'), ships = [...el.querySelectorAll('.cuf__u')], panes = [...el.querySelectorAll('.cuf__h > i')], beam = el.querySelector('.cuf__b'), guest = el.querySelector('.cuf__a'), face = guest.querySelector('i'), card = el.querySelector('.cuf__c'), [yes, no] = card.querySelectorAll('button'), title = card.querySelector('b'), name = card.querySelector('p span');
  const state = WHO.map(() => 'sky'), at = WHO.map((_, i) => [SKY[i][0], SKY[i][1], 1]); let now = 1, began = 0, held = false, answered = false, scene; state[0] = 'park';
  const step = (s) => { if (el.dataset.step !== s) el.dataset.step = s; };
  const call = (i) => { state.forEach((s, k) => { if (s === 'pad') state[k] = 'sky'; }); now = i; state[i] = 'pad'; panes[i].removeAttribute('data-on'); began = scene ? scene.t : 0; answered = false; el.style.setProperty('--c', WHO[i].hue); guest.style.color = WHO[i].ink; face.innerHTML = logo(WHO[i].mark); set(title, ask(WHO[i])); set(name, WHO[i].name); press(ships, i); };
  const letIn = () => { answered = true; began = scene.t - YES; };
  const next = () => { if (state.every((s, i) => s === 'park' || i === now)) state.fill('sky'), panes.forEach((p) => p.removeAttribute('data-on')); let i = now; do i = (i + 1) % WHO.length; while (state[i] !== 'sky'); call(i); };
  call(1);
  scene = timeline({ el, still: 0, frame(t, dt) {
    const W = stage.clientWidth, H = stage.clientHeight, phone = innerWidth < 820, u = STILL ? (answered ? NEXT : CARD + 0.5) : t - began, ground = H - (phone ? 74 : 92), pad = W * (phone ? 0.68 : 0.5), door = W * (phone ? 0.25 : 0.5) - (phone ? 0 : 236), hover = phone ? H - 290 : 74;
    if (!STILL && !answered && !held && u > YES) letIn();
    if (answered && u > IN) { state[now] = 'park'; panes[now].setAttribute('data-on', ''); if (!STILL && u > NEXT && (!held || u > NEXT + 1)) next(); }
    WHO.forEach((_, i) => {
      const s = state[i], p = at[i], sky = (phone ? SKY_PHONE : W < 1400 ? SKY_TABLET : SKY)[i], to = s === 'pad' ? [pad / W * 100, hover, 1.12] : s === 'park' ? [phone ? 9 + i * 13.6 : PARK[i], H - (phone ? 46 : 74) + (i % 2) * (phone ? 0 : 12), phone ? 0.62 : 0.72] : [sky[0], sky[1], 1], k = STILL ? 1 : 1 - Math.exp(-dt * 6);
      const move = to[0] - p[0]; p[0] = lerp(p[0], to[0], k); p[1] = lerp(p[1], to[1], k); p[2] = lerp(p[2], to[2], k); const float = s === 'park' ? 0 : Math.sin(t * 1.4 + i * 1.9) * 7;
      ships[i].style.transform = `translate(${(p[0] / 100 * W).toFixed(1)}px, ${(p[1] + float).toFixed(1)}px) translateX(-50%) rotate(${clamp(move * 0.8, -16, 16).toFixed(1)}deg) scale(${p[2].toFixed(3)})`; if (ships[i].dataset.s !== s) ships[i].dataset.s = s;
    });
    // The beam, and the visitor: down, a word with you, and through the door.
    const out = clamp((u - 0.45) / 0.35), walk = clamp((u - YES - 0.1) / (IN - YES - 0.1)), x = lerp(pad, door, walk); beam.style.transform = `translate(${pad}px, ${hover + (phone ? 36 : 70)}px)`; beam.style.height = `${ground - hover - (phone ? 28 : 62)}px`; beam.style.opacity = u > IN ? 0 : out;
    guest.style.transform = `translate(${x.toFixed(1)}px, ${(ground - (1 - out) * 150 - Math.abs(Math.sin(walk * 22)) * 7).toFixed(1)}px) scale(${lerp(0.4, 1, out).toFixed(2)})`; guest.style.opacity = u > IN ? 0 : out;
    const open = u > CARD && !answered; step(open ? 'card' : 'fly'); yes.disabled = no.disabled = !open;
  } });
  ships.forEach((b, i) => { b.onclick = () => { held = true; call(i); scene.redraw(); }; }); yes.onclick = () => { held = true; letIn(); scene.redraw(); }; no.onclick = () => { held = true; state[now] = 'sky'; next(); scene.redraw(); };
}
