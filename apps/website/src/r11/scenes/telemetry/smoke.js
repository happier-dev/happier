// Your app as a flat with two rooms, the server and the browser, and a smoke detector in each. The agent doesn't only screw them on: it
// climbs up with a match and waits until both have beeped. That is what "done" means here.
import { helper } from '../issues/parts.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { keys, line, teller } from './parts.js';

const WHO = [['claude', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity']], ROOMS = ['The server', 'The browser'];
const says = (name) => [`<b>${name} has wired it up.</b> Is it true? One test error on the server.`, `<b>The server’s error has arrived.</b> The browser is next.`, `<b>Both have arrived, so ${name} is done.</b> You can see them in the Telemetry tab.`];
/** For each room: the ladder is up, the match is lit, it beeps, down again. Then across to the other one. */
const T = { beep: [1.5, 5.3], off: [2.7, 6.9], move: [2.9, 4.1], end: 10.5 };
const detector = '<svg viewBox="0 0 84 46" aria-hidden="true"><rect x="10" y="0" width="64" height="9" rx="3" fill="#d9d2c6"/><path d="M4 9h76c0 18-10 26-38 26S4 27 4 9z" fill="#fbf7ee"/><path d="M20 20h16M20 26h16" stroke="#cfc6b6" stroke-width="3" stroke-linecap="round"/><circle class="tl-sm__l" cx="56" cy="22" r="6"/></svg>';
const RACK = `<svg class="tl-sm__o" viewBox="0 0 330 250" aria-hidden="true"><rect x="20" y="24" width="118" height="226" rx="8" fill="#2f3b52"/>${[0, 1, 2, 3, 4].map((i) => `<rect x="31" y="${37 + i * 41}" width="96" height="31" rx="4" fill="#46557a"/><path d="M40 ${47 + i * 41}h38M40 ${56 + i * 41}h38" stroke="#2f3b52" stroke-width="4" stroke-linecap="round"/><circle cx="104" cy="${52.5 + i * 41}" r="4" fill="${i === 3 ? '#ffc94d' : '#6fe0a4'}"/><circle cx="116" cy="${52.5 + i * 41}" r="4" fill="#6fe0a4"/>`).join('')}
  <path d="M176 250v-78h134v78" fill="none" stroke="#7a4e30" stroke-width="10"/><rect x="166" y="164" width="154" height="11" rx="3" fill="#94613c"/><path d="M196 164c-3-30 6-44 6-44s8 14 6 44zM206 164c4-26 18-34 18-34s0 18-12 34z" fill="#4d8a55"/><rect x="188" y="146" width="32" height="20" rx="3" fill="#d9694a"/><rect x="250" y="134" width="50" height="30" rx="3" fill="#2f3b52"/><path d="M262 149h18M262 155h10" stroke="#6fe0a4" stroke-width="3" stroke-linecap="round"/></svg>`;
const SOFA = '<svg class="tl-sm__o" viewBox="0 0 420 250" aria-hidden="true"><rect x="130" y="10" width="178" height="126" rx="9" fill="#fffaf0"/><path d="M130 30h178" stroke="#e4d8c4" stroke-width="3"/><circle cx="143" cy="20" r="3.500" fill="#ee6352"/><circle cx="154" cy="20" r="3.500" fill="#f6bd3b"/><circle cx="165" cy="20" r="3.500" fill="#5fbf86"/><rect x="182" y="15" width="96" height="10" rx="5" fill="#ece2d0"/><rect x="139" y="40" width="160" height="87" rx="3" fill="#bfe0ee"/><circle cx="274" cy="60" r="11" fill="#ffd35c"/><path d="M139 127v-20c30-26 60-26 88-4 26-16 50-14 72 4v20z" fill="#7fb98a"/><path d="M36 250v-18M376 250v-18" stroke="#6a3f2c" stroke-width="11" stroke-linecap="round"/><path d="M52 232v-50c0-16 10-22 24-22h260c14 0 24 6 24 22v50z" fill="#cf5f4a"/><rect x="20" y="180" width="48" height="58" rx="18" fill="#e0745e"/><rect x="344" y="180" width="48" height="58" rx="18" fill="#e0745e"/><rect x="66" y="196" width="280" height="42" rx="10" fill="#e0745e"/><path d="M206 198v38" stroke="#cf5f4a" stroke-width="4"/></svg>'.replaceAll('3.500', '3.5');
/** What fills the rest of a wide screen: a second rack, and a lamp with a plant. */
const MORE = [`<svg class="tl-sm__o tl-sm__o--more" viewBox="0 0 150 250" aria-hidden="true"><rect x="16" y="72" width="118" height="178" rx="8" fill="#2f3b52"/>${[0, 1, 2, 3].map((i) => `<rect x="27" y="${84 + i * 41}" width="96" height="31" rx="4" fill="#46557a"/><path d="M36 ${94 + i * 41}h38M36 ${103 + i * 41}h38" stroke="#2f3b52" stroke-width="4" stroke-linecap="round"/><circle cx="100" cy="${99.5 + i * 41}" r="4" fill="#6fe0a4"/><circle cx="112" cy="${99.5 + i * 41}" r="4" fill="#6fe0a4"/>`).join('')}</svg>`,
  '<svg class="tl-sm__o tl-sm__o--more" viewBox="0 0 150 250" aria-hidden="true"><path d="M50 250V58M24 248h52" stroke="#4a2c30" stroke-width="7" stroke-linecap="round"/><path d="M18 66L32 14h36l14 52z" fill="#ffd98a"/><path d="M112 212c-22-30-24-66-18-96 16 26 24 60 18 96zM116 212c-2-40 8-66 28-88 4 34-6 66-28 88z" fill="#5f9a68"/><path d="M96 208h40l-6 42h-28z" fill="#fffaf0"/></svg>'];
const LADDER = `<svg class="tl-sm__d" viewBox="0 0 96 150" aria-hidden="true"><path d="M34 2L10 148M62 2l24 146" stroke="#c08a4c" stroke-width="7" stroke-linecap="round"/>${[24, 52, 80, 108].map((y) => `<path d="M${31 - y * 0.16} ${y + 8}h${34 + y * 0.32}" stroke="#dba562" stroke-width="7" stroke-linecap="round"/>`).join('')}<rect x="28" y="0" width="40" height="8" rx="3" fill="#dba562"/></svg>`;
const MATCH = '<path d="M78 82L86 30" stroke="#c99a5a" stroke-width="4" stroke-linecap="round"/><g class="tl-sm__m"><path d="M87 32c-11-7-4-17 1-26 6 9 12 19-1 26z" fill="#ff9d3b"/><path d="M87 31c-5-4-2-9 1-14 3 5 6 11-1 14z" fill="#ffe08a"/></g>';

export const html = `<div class="tl-sm" data-a="on" data-b="on"><div class="tl-sm__r">${ROOMS.map((name, i) => `<div class="tl-sm__x tl-sm__x--${i ? 'b' : 'a'}"><div class="tl-sm__q">${detector}<i aria-hidden="true"></i><i aria-hidden="true"></i></div><p>Test error arrived</p>${i ? SOFA : RACK}${MORE[i]}<b>${name}</b></div>`).join('')}
    <div class="tl-sm__h" aria-hidden="true">${LADDER}${WHO.map(([id], i) => `<i${i ? ' hidden' : ''}>${helper(id, { hold: MATCH })}</i>`).join('')}<u></u><u></u><u></u></div></div>
  ${keys('Which agent adds the telemetry', WHO.map(([, name]) => name))}${line(says('Claude Code')[2], WHO.flatMap(([, name]) => says(name)))}</div>`;

export function mount(host) {
  const el = host.querySelector('.tl-sm'), man = el.querySelector('.tl-sm__h'), faces = [...man.querySelectorAll('i')], rooms = [...el.querySelectorAll('.tl-sm__x')], buttons = [...el.querySelectorAll('.tl-keys button')], tell = teller(el); let who = 0;
  const frame = (t) => {
    const spot = rooms.map((r) => r.querySelector('.tl-sm__q')).map((q) => q.offsetLeft + q.offsetParent.offsetLeft + q.offsetWidth / 2), k = ease((t - T.move[0]) / (T.move[1] - T.move[0])), going = k > 0 && k < 1;
    man.style.transform = `translate(${lerp(spot[0], spot[1], k).toFixed(1)}px, ${(going ? -Math.abs(Math.sin(t * 13)) * 7 : 0).toFixed(1)}px) rotate(${(going ? Math.sin(t * 13) * 2.4 : 0).toFixed(1)}deg)`;
    // Under the detector with the match lit, a moment before it beeps.
    const lit = (t > 0.5 && t < T.off[0]) || (t > T.move[1] && t < T.off[1]); man.toggleAttribute('data-lit', lit); el.dataset.a = t < T.beep[0] ? '' : t < T.off[0] ? 'beep' : 'on'; el.dataset.b = t < T.beep[1] ? '' : t < T.off[1] ? 'beep' : 'on';
    tell(says(WHO[who][1])[t < T.beep[0] + 0.3 ? 0 : t < T.beep[1] + 0.3 ? 1 : 2]);
  };
  const scene = timeline({ el, len: T.end, still: T.end - 1, frame });
  buttons.forEach((b, i) => { b.onclick = () => { who = i; press(buttons, i); faces.forEach((f, n) => { f.hidden = n !== i; }); if (!STILL) scene.t = 0; scene.redraw(); }; });
}
