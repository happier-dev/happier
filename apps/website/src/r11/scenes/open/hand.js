// Five promises, so one hand is enough to count them. While you read, one finger after the other goes up; press a finger and its promise comes.
import { STILL, clamp } from '../scene.js';

const SKIN = '#b97a50', LINE = '#8f5836';
/** [middle of its foot, where the foot is, how long, how wide, how far it leans] */
const FINGERS = [[104, 268, 118, 50, -50], [142, 196, 142, 46, -12], [194, 180, 164, 48, -2], [244, 190, 148, 46, 8], [290, 218, 116, 40, 18]];
const finger = ([x, y, len, w, lean], i) => `<g transform="translate(${x} ${y}) rotate(${lean})"><g class="op-fi" data-f="${i}"><rect x="${-w / 2}" y="${-len}" width="${w}" height="${len + 30}" rx="${w / 2}" fill="${SKIN}"/><rect x="${-w / 2 + 10}" y="${-len + 7}" width="${w - 20}" height="24" rx="10" fill="#f0c9a8"/><path d="M${-w / 2 + 10} ${-len * 0.52}q${w / 2 - 10} 7 ${w - 20} 0" fill="none" stroke="${LINE}" stroke-width="2.600" stroke-linecap="round"/></g><text y="${-len - 14}" transform="rotate(${-lean} 0 ${-len - 20})" text-anchor="middle" class="op-fn" data-n="${i}">${i + 1}</text></g>`;
export const hand = `<svg viewBox="0 -20 390 480" role="img" aria-label="A raised hand. One finger for each promise.">${FINGERS.map(finger).join('')}<path d="M106 240q-6-66 60-68h70q72 4 76 62 6 70-34 120v106H140V360q-34-40-34-120z" fill="${SKIN}"/><path d="M128 330q34 26 84 6M176 252q40-22 104-6" fill="none" stroke="${LINE}" stroke-width="3" stroke-linecap="round"/><path d="M128 386h164v90H128z" fill="#3f6b8a"/><path d="M122 378h176v24H122z" fill="#fffaf0"/></svg>`;
/** `list` is five [promise, what it means]. */
export const html = (list) => `<div class="op-hand"><div class="op-hand__h">${hand}</div><ol>${list.map(([title, text]) => `<li><h3>${title}</h3><p>${text}</p></li>`).join('')}</ol></div>`;

export function mount(host) {
  const root = host.querySelector('.op-hand'), items = [...root.querySelectorAll('li')], fingers = [...root.querySelectorAll('.op-fi')], names = [...root.querySelectorAll('.op-fn')]; let queued = 0, near = false, shown = -1;
  const paint = () => {
    queued = 0; const line = innerHeight * 0.62, up = STILL || innerWidth < 820 ? 5 : clamp(items.filter((li) => li.getBoundingClientRect().top < line).length, 0, 5); if (up === shown) return; shown = up;
    [...fingers, ...names].forEach((f) => f.toggleAttribute('data-up', +(f.dataset.f ?? f.dataset.n) < up)); items.forEach((li, i) => li.toggleAttribute('data-on', i === up - 1));
  };
  const ask = () => { if (near) queued ||= requestAnimationFrame(paint); };
  new IntersectionObserver((es) => { near = es.at(-1).isIntersecting; ask(); }, { rootMargin: '100px 0px' }).observe(root); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask); paint();
  fingers.forEach((f, i) => { f.onclick = () => items[i].scrollIntoView({ block: 'center', behavior: STILL ? 'instant' : 'smooth' }); });
}
