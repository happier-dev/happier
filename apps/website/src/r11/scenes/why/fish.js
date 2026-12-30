// "How big was it?" You don't say it, you show it, and the arms go as far as you pull. An agent can ask a question the same way: something to slide, sort or
// point at, with your answer in words below it before you send it.
import { STILL, clamp, lerp, set, timeline } from '../scene.js';
import { agent, each, el, guy, reach, says, show, stage } from './parts.js';

const G = 300, SKIN = '#f3cfb3', CLOTH = '#5b6b7d';
const reed = (x, h) => `<path d="M${x} ${G - 20}q4-${h / 2} 0-${h}" stroke="#5d8f5a" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M${x} ${G - 20 - h}v-22" stroke="#6b4331" stroke-width="10" stroke-linecap="round"/>`;
const BACK = `<path d="M-1200 ${G - 92}q200-70 420-20t420-30 420 34 420-40 420 30 300-16V${G}h-2400z" class="wy-hill"/><path d="M-1200 ${G - 46}h2400v170h-2400z" class="wy-lake"/>${each(16, (i) => `<path d="M${-1160 + i * 150} ${G - 26 + (i % 3) * 12}h${60 + (i % 4) * 14}" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".35"/>`)}${[-1100, -1070, -700, -676, -430, 420, 446, 760, 1010, 1040].map((x, i) => reed(x, 44 + (i % 3) * 16)).join('')}<path d="M-1200 ${G + 18}h2400v20h-2400z" fill="#a5713f"/>${each(38, (i) => `<path d="M${-1190 + i * 64} ${G + 18}v20" stroke="#7d5030" stroke-width="3"/>`)}${each(10, (i) => `<path d="M${-1130 + i * 250} ${G + 38}v70" stroke="#7d5030" stroke-width="18"/>`)}`;
const noArms = guy({ hair: 'swoop', tint: 3, skin: 0, cloth: CLOTH, extra: 'beard' }).replace(/<path d="M31 106c-7[^>]*>\s*<circle[^>]*>/, '').replace(/<path d="M90 106c7[^>]*>\s*<circle[^>]*>/, '');
const FISH = '<g class="wy-fish"><path d="M-50 0Q-14-26 28-6L50-20Q42 0 50 20L28 6Q-14 26-50 0z" fill="none" stroke="#fffaf0" stroke-width="3" stroke-dasharray="1 7" stroke-linecap="round" vector-effect="non-scaling-stroke"/></g><circle class="wy-fish__e" r="4" fill="#fffaf0"/>';
/** [from this many centimetres on, the answer in words, what the listener says] */
const SIZES = [[0, 'Like a sardine.', 'Sweet.'], [18, 'Like a good trout.', 'Dinner!'], [45, 'As long as my arm.', 'Not bad.'], [90, 'As big as the dog.', 'Really?'], [150, 'Longer than you.', 'Hm.'], [230, 'As long as the boat.', 'It ate the boat?']];

export const html = `<div class="wy wy-angler">${stage(400, BACK, `${el('', 0, G + 22, noArms, 112)}<svg class="wy-bg wy-front" viewBox="-1200 0 2400 400" width="2400" height="400"><path class="wy-arms" fill="none" stroke="${CLOTH}" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>${FISH}<circle class="wy-hnd" r="9" fill="${SKIN}"/><circle class="wy-hnd" r="9" fill="${SKIN}"/></svg>${el('wy-angler__a', -196, G + 24, agent('cursor', { hat: '' }), 82)}${el('wy-angler__c', 196, G + 24, agent('opencode'), 82)}${says('wy-angler__q', -176, 156, 'How big was it?')}${says('wy-angler__r', 196, 156, 'Not bad.')}`)}
  <label class="wy-pull"><span>Show it</span><input type="range" min="4" max="300" value="60" aria-label="How big the fish was"></label><p class="wy-say" aria-live="polite"><b>Your answer:</b> 60 cm. As long as my arm.</p><button type="button" class="wy-go wy-send">Send</button></div>`;
export function mount(host) {
  const root = host.querySelector('.wy-angler'), arms = root.querySelector('.wy-arms'), fish = root.querySelector('.wy-fish'), eye = root.querySelector('.wy-fish__e'), hands = [...root.querySelectorAll('.wy-hnd')], input = root.querySelector('input'), line = root.querySelector('.wy-say'), r = root.querySelector('.wy-angler__r'), q = root.querySelector('.wy-angler__q'), send = root.querySelector('.wy-send');
  let cm = 60, held = false, sent = -9, now = 0, words = '';
  const frame = (t) => {
    now = t; if (!held && !STILL) { const u = (t % 9) / 9; cm = lerp(12, 270, u < 0.55 ? (u / 0.55) ** 1.5 : u < 0.72 ? 1 : (1 - (u - 0.72) / 0.28) ** 2); input.value = cm; }
    const most = Math.min(reach(root) - 26, 330), w = lerp(20, most, clamp((cm - 4) / 296) ** 0.8), y = 206 + Math.sin(t * 9) * (cm > 200 ? 3 : 0.6), sh = 190; arms.setAttribute('d', `M-26 ${sh}Q${-26 - w * 0.4} ${sh + 46 - w * 0.08} ${-w} ${y}M26 ${sh}Q${26 + w * 0.4} ${sh + 46 - w * 0.08} ${w} ${y}`);
    hands.forEach((h, i) => { h.setAttribute('cx', i ? w : -w); h.setAttribute('cy', y); }); const s = Math.max(0.1, (w - 12) / 50), sy = Math.min(1.9, Math.max(0.5, s * 0.62)); fish.setAttribute('transform', `translate(0 ${y - 4}) scale(${s.toFixed(3)} ${sy.toFixed(3)})`); eye.setAttribute('cx', -w * 0.6); eye.setAttribute('cy', y - 7 * sy);
    const size = SIZES.findLast((x) => cm >= x[0]), done = t - sent < 3.2, text = `${Math.round(cm / 5) * 5 || 5} cm. ${size[1]}`; if (text !== words) { words = text; line.lastChild.textContent = ` ${text}`; } set(r, done ? 'Got it!' : size[2]); set(q, done ? 'Thank you.' : 'How big was it?'); show(r, 1); show(q, 1);
  };
  input.oninput = () => { held = true; cm = +input.value; frame(now); }; send.onclick = () => { held = true; sent = now; frame(now); }; timeline({ el: root, frame });
}
