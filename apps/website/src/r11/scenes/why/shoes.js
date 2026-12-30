// A shoe shop where the shop assistant tells you the truth: these are not for you.
import { timeline } from '../scene.js';
import { agent, each, el, guy, put, says, stage } from './parts.js';

const PAIR = ['#d8574b', '#4a7fd6', '#e8b23c', '#5d8f5a', '#8d6bd1', '#c9764f', '#2f9aa8'];
const shoe = (x, y, c, k) => `<g transform="translate(${x} ${y})">${k === 0 ? `<path d="M-26 0v-22q8 4 16-2 12 12 32 14 10 2 8 10z" fill="${c}"/><path d="M-26-2h56" stroke="#fffaf0" stroke-width="4"/>` : k === 1 ? `<path d="M-22 0v-46h22v26q24 4 28 20z" fill="${c}"/>` : `<path d="M-26 0l4-30q14 22 50 26 4 4-2 4h-32l-12-14v14z" fill="${c}"/>`}</g>`;
const SHELVES = `${[92, 176].map((y, r) => `<path d="M-1200 ${y}h2400v9h-2400z" class="wy-sh"/>${each(27, (i) => { const x = -1170 + i * 88; return Math.abs(x) < 210 && r ? '' : shoe(x, y, PAIR[(i * 3 + r) % 7], (i + r) % 3); })}`).join('')}<path d="M-1200 282h2400v90h-2400z" class="wy-g"/>`;
const FLIPPER = '<path d="M0 0q34-14 92-10 30 4 26 18-6 14-34 12L-6 22z" fill="#2f9aa8"/><path d="M30 0l40 14M52-6l40 20" stroke="#1f7480" stroke-width="4" stroke-linecap="round"/>';
const STOOL = '<svg viewBox="0 0 120 70" width="120" height="70"><path d="M10 10h100v18H10z" fill="#8a5a34"/><path d="M24 28l-8 42M96 28l8 42" stroke="#6b4331" stroke-width="9" stroke-linecap="round"/></svg>';
const legs = `<svg viewBox="0 0 220 120" width="220" height="120"><path d="M30 14h64q14 0 14 14v44" fill="none" stroke="#2c3242" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><path d="M96 74h30q6 0 6 8v6H92z" fill="#17161a"/><path d="M34 6h70q14 0 20 12l18 36" fill="none" stroke="#3a4258" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><g class="wy-flip" transform="translate(140 52) scale(.62)">${FLIPPER}</g></svg>`;

export const html = `<div class="wy wy-shoes">${stage(350, SHELVES, `${el('', -96, 330, STOOL, 120)}${el('wy-shoes__y', -96, 268, guy({ hair: 'short', tint: 3, skin: 0, cloth: '#c05f8a' }).replace('viewBox="0 0 120 240"', 'viewBox="0 0 120 152"').replace(/<path d="M50 150v76[\s\S]*?fill="#17161a"\/>/, ''), 110)}${el('', -28, 330, legs, 220)}${el('wy-shoes__a', 158, 334, agent('opencode', { up: true, hat: '' }), 96)}${says('', 172, 166, 'Honestly? Not for you.')}`)}</div>`;
export function mount(host) {
  const a = host.querySelector('.wy-shoes__a'), flip = host.querySelector('.wy-flip');
  timeline({ el: host.querySelector('.wy-shoes'), frame(t) { put(a, 158, 334 - Math.max(0, Math.sin(t * 1.6) - 0.8) * 20, { r: Math.sin(t * 1.6) * 2 }); flip.setAttribute('transform', `translate(140 52) scale(.62) rotate(${(Math.max(0, Math.sin(t * 2.2)) * -12).toFixed(1)})`); } });
}
