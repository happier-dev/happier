// A birthday. Nobody said who brings what, so all nine bring what everybody brings. Then somebody asks around first.
import { STILL, clamp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, stage, tell } from '../agent-communication/parts.js';

const H = 570, T = 430, GAP = 130, WHO = ['codex', 'gemini', 'opencode', 'antigravity', 'maya', 'claude', 'kimi', 'copilot', 'cursor', 'qwen'], X = WHO.map((_, i) => (i - 4.5) * GAP);
const POTS = ['#c8643f', '#3f7d9a', '#d9a13b', '#7b5aa6', '#4f8a63', '#c94f6d', '#3b8d86', '#b0673a', '#6f7f3a'];
const cactus = (i) => { const h = 74 + ((i * 37) % 34), g = ['#4f9a5b', '#3f8a58', '#62a852'][i % 3]; return `<path d="M0-40V${-40 - h}" stroke="${g}" stroke-width="34" stroke-linecap="round"/>${i % 4 === 2 ? '' : `<path d="M0-${62 + (i % 3) * 6}h-22q-10 0-10-12v-20M0-${78 + (i % 2) * 8}h20q10 0 10-12v-16" fill="none" stroke="${g}" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`}<path d="M-7-${52 + (i % 2) * 4}v-${h - 16}M7-${50}v-${h - 14}" stroke="#fff" stroke-opacity=".5" stroke-width="3" stroke-dasharray="2 11" stroke-linecap="round"/>${i % 3 ? '' : `<circle cy="${-58 - h}" r="9" fill="#ff7eb0"/><circle cx="-9" cy="${-52 - h}" r="6" fill="#ff9cc3"/><circle cx="9" cy="${-52 - h}" r="6" fill="#ff9cc3"/>`}<path d="M-30-46h60l-7 46h-46z" fill="${POTS[i]}"/><path d="M-34-52h68v14h-68z" fill="${POTS[i]}"/><path d="M-34-40h68" stroke="#000" stroke-opacity=".14" stroke-width="5"/>`; };
const GIFTS = [
  '<path d="M-42 0v-46h84v46z" fill="#f3d9a6"/><path d="M-42-46q10 16 21 0t21 0 21 0 21 0v-14h-84z" fill="#fff"/><path d="M-20-60v-24M0-60v-24M20-60v-24" stroke="#e5594d" stroke-width="7"/><path d="M-20-92l5 8h-10zM0-92l5 8H-5zM20-92l5 8h-10z" fill="#ffb93b"/>',
  '<path d="M0-154l44 50-44 56-44-56z" fill="#e5594d"/><path d="M0-154v106M-44-104h88" stroke="#fff" stroke-width="5"/><path d="M0-48q26 14 4 26t10 22" fill="none" stroke="#8a7764" stroke-width="5"/>',
  '<path d="M0-14v-74" stroke="#8a7764" stroke-width="10"/><path d="M-30 0h60l-8-15h-44z" fill="#8a7764"/><path d="M-26-140h52l22 60h-96z" fill="#ffd34d"/>',
  '<path d="M-46 0v-64q0-10 10-10h72q10 0 10 10v64z" fill="#3f7d9a"/><circle cx="-20" cy="-36" r="16" fill="#fff"/><circle cx="20" cy="-36" r="16" fill="#fff"/><circle cx="-20" cy="-36" r="5" fill="#26262e"/><circle cx="20" cy="-36" r="5" fill="#26262e"/><path d="M-14-74l26-34" stroke="#26262e" stroke-width="5"/>',
  '', '<g transform="rotate(-10 0 -60)"><path d="M0-66v-74" stroke="#8f5733" stroke-width="12"/><circle cy="-34" r="34" fill="#d98a3d"/><circle cy="-74" r="24" fill="#d98a3d"/><circle cy="-52" r="12" fill="#6b3f24"/><path d="M-10-150h20v16h-20z" fill="#6b3f24"/></g>',
  '<circle cx="0" cy="-46" r="46" fill="#fff"/><path d="M0-92a46 46 0 0 1 40 23l-40 23zM40-23A46 46 0 0 1 0 0v-46zM-40-23a46 46 0 0 1 0-46l40 23z" fill="#e5594d"/>',
  '<path d="M-40 0v-74h22v-10q0-22 18-22t18 22v10h22V0z" fill="#7b5aa6"/><path d="M-24-34h48v34h-48z" fill="#9c7cc6"/><path d="M-8-88h16" stroke="#fff" stroke-width="5"/>',
  '<path d="M-44-6h88" stroke="#26262e" stroke-width="7"/><circle cx="-28" cy="-6" r="9" fill="#26262e"/><circle cx="28" cy="-6" r="9" fill="#26262e"/><path d="M-54-22q54 18 108 0" fill="none" stroke="#5aa889" stroke-width="13" stroke-linecap="round"/>',
  '<path d="M-34 0h68V-54h-68z" fill="#4f8a63"/><path d="M-34-54h68v-10h-68zM-28-10h56" fill="#fff" stroke="#fff" stroke-width="3"/><path d="M-30-64h60V-90h-60z" fill="#e0a02c"/><path d="M-36-90h70v-20h-70z" fill="#c94f6d"/>',
];
const SAYS = ['<b>Nine cactuses.</b> Everybody had a good idea, and it was the same one. Agents do that, too, when nobody says who does what.', '<b>One round of asking first,</b> and everybody brings something else. The lead says who does what before anybody starts.'];

export const html = `<div class="cx" data-at="none">${stage('cx__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><path d="M-1000 34Q-750 120-500 40T0 40 500 40 1000 34" fill="none" stroke="var(--cord)" stroke-width="4"/>${Array.from({ length: 25 }, (_, i) => { const x = -980 + i * 81, u = ((x + 1000) / 500) % 1, y = 40 + Math.sin(u * Math.PI) * 42; return `<path d="M${x - 24} ${n(y)}h48l-24 46z" fill="${['#e5594d', '#ffb93b', '#5fb7c9', '#8ec07a', '#c94f6d'][i % 5]}"/>`; }).join('')}<path d="M-1000 ${T + 60}h2000v${H - T - 60}h-2000z" fill="var(--floor)"/>
    ${WHO.map((w, i) => `<g class="cx-w" transform="translate(${X[i]} ${T + (w === 'maya' ? 50 : 14)})">${figure(w, { legs: false })}${w === 'maya' ? '<path d="M0-272l26 66h-52z" fill="#ffd34d"/><circle cy="-274" r="9" fill="#e5594d"/><path d="M-19-224h38" stroke="#e5594d" stroke-width="6"/>' : ''}${limbs(w, 0, 0, 'cx-l')}</g>`).join('')}
    <path d="M-960 ${T}h1920v26h-1920z" fill="var(--cloth)"/><path d="M-960 ${T + 26}h1920v104q-40 26-80 0t-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0-80 0z" fill="var(--cloth-2)"/>
    ${WHO.map((w, i) => (w === 'maya' ? '' : `<g class="cx-g" transform="translate(${X[i] + 4} ${T + 8})"><g class="cx-bad">${cactus(i > 4 ? i - 1 : i)}</g><g class="cx-good">${GIFTS[i]}</g></g>`)).join('')}`,
  `${says('A cactus!', X[4] - 8, T - 238, 'cx-q cx-q0')}${says('Another cactus!', X[4] - 8, T - 238, 'cx-q cx-q1')}${says('Oh. A cactus.', X[4] - 8, T - 238, 'cx-q cx-q2')}${says('You the kite, you the lamp …', X[5] - 20, T - 172, 'cx-q cx-q3')}${says('A guitar!', X[4] - 8, T - 238, 'cx-q cx-q4')}`)}
  ${keys('Before the party', ['Nobody says who brings what', 'Somebody asks first'], 0)}${line(SAYS, 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.cx'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), gifts = g('.cx-g'), arms = g('.cx-l').map((x) => x.children), q = [0, 1, 2, 3, 4].map((i) => el.querySelector(`.cx-q${i}`));
  const base = gifts.map((x) => x.getAttribute('transform')), order = [3, 5, 1, 7, 0, 4, 8, 2, 6];
  let at = 0, since = STILL ? 9 : 0.5, held = false, scene;
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = i ? 'asked' : 'none'; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0); if (!STILL) since = 0.5;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [5.2, 5.4][at]) put(1 - at); const from = at ? 1.3 : 0.35, step = at ? 0.2 : 0.32;
    order.forEach((k, i) => { const u = clamp((since - from - i * step) / 0.26), s = u <= 0 ? 0 : 1 + Math.sin(u * Math.PI) * 0.22 * (1 - u * 0.4) - (1 - u) * 0.6; move(gifts[k], `${base[k]} scale(${n(Math.max(0, s) * 76) / 100})`); });
    const all = since > from + 9 * step, wave = STILL ? 0 : Math.sin(t * 6) * 6;
    arms.forEach(([l, r], i) => { const w = WHO[i]; let a = [[-44, -58], [44, -58]]; if (w === 'maya') a = at && all ? [[-62, -196 + wave], [62, -196 - wave]] : !at && all ? [[-30, -186], [30, -186]] : [[-52, -96], [52, -96]]; else if (at && i === 5 && since < 1.6) a = [[-44, -58], [62, -118 + wave]]; else if (at && all) a = [[-46, -150 + wave], [46, -150 - wave]]; reach(l, w, 0, 0, -1, ...a[0]); reach(r, w, 0, 0, 1, ...a[1]); });
    on(q[0], 'data-on', !at && since > 0.5 && since < 1.05); on(q[1], 'data-on', !at && since > 1.15 && since < 3.2); on(q[2], 'data-on', !at && since > 3.3); on(q[3], 'data-on', at === 1 && since > 0.1 && since < 2.2); on(q[4], 'data-on', at === 1 && since > 2.9);
  } });
}
