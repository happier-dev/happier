// Your question flies off with a picture of your screen and comes back with the answer. How far it goes depends on who runs voice control: round
// your own garden, or over the fence to the service you chose.
import { mark as logo } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, press, run, set } from '../scene.js';
import { keys, person, voice, paintVoice } from '../voice/parts.js';

const tree = (x, h, hue) => `<g transform="translate(${x} ${h})"><path d="M-5 0h10v46h-10z" fill="#6b4a33"/><path d="M-34 6q-8-30 14-38 6-26 30-16 28 0 24 28 14 22-12 28z" fill="${hue}"/></g>`;
const HOUSE = `<svg viewBox="0 0 300 220" aria-hidden="true"><path d="M30 96h200v124H30z" fill="#f7ecd9"/><path d="M12 102L130 20l118 82-9 13L130 40 21 115z" fill="#a8432f"/><path d="M182 44V18h22v42z" fill="#a8432f"/><rect x="52" y="122" width="78" height="56" rx="4" fill="var(--pane)"/><path d="M91 122v56M52 150h78" stroke="#fff" stroke-width="5"/><path d="M160 220v-82h46v82z" fill="#7a4c33"/><circle cx="198" cy="180" r="3" fill="#f3c04b"/></svg>`;
/** Where it can go. `far` is how far across the page: the building stands where it turns round. */
const all = (hosted) => [
  { name: 'Your own computer', far: 0.33, say: 'Speech and model run at home. Your words and your screen never leave your machines.' },
  { name: 'Your subscription', far: 0.6, marks: ['claude', 'codex'], say: 'Claude Code, Codex or another agent does the thinking, on the plan you already have.' },
  { name: 'Your own key', far: 0.86, marks: ['openai', 'grok', 'elevenlabs'], say: 'It goes straight to the provider whose key you put in.' },
  ...(hosted ? [{ name: 'Happier Voice', far: 0.74, voice: true, say: 'Happier runs all of it for you. No key to paste, no other account to make.' }] : []),
];
const T = { throw: 0.25, fly: 2.7, end: 6.6 };

export const html = ({ hosted }) => { const places = all(hosted); return `<div class="vbo"><svg class="vbo__hills" viewBox="0 0 1600 260" preserveAspectRatio="none" aria-hidden="true"><path d="M0 120Q200 40 420 110T860 90t420 20 320-30v170H0z" fill="var(--hill)"/><path d="M0 190q300-60 640-20t960-20v110H0z" fill="var(--lawn)"/></svg>
  <svg class="vbo__trees" viewBox="0 0 1600 200" preserveAspectRatio="xMidYMax slice" aria-hidden="true">${tree(700, 118, '#c8622d')}${hosted ? '' : tree(1120, 96, '#e0a03a') + tree(1190, 122, '#b5432f')}${tree(1530, 112, '#e0a03a')}</svg>
  <div class="vbo__house" aria-hidden="true">${HOUSE}${person('#33547f')}</div><i class="vbo__fence" aria-hidden="true"></i>
  ${places.slice(1).map((p) => `<div class="vbo__place" style="--x:${p.far * 100}%"><span>${p.voice ? voice(34) : p.marks.map((id) => `<i class="mk mk--${id}">${logo(id, 28)}</i>`).join('')}</span><b>${p.name}</b></div>`).join('')}
  <canvas aria-hidden="true"></canvas><p class="vbo__a" aria-hidden="true">It’s the blue one.</p></div>
  ${keys('Who runs it', places.map((p) => p.name))}<p class="vbo__n ed-reserve"><span aria-live="polite">${places[0].say}</span>${reserveHTML(places.map((p) => p.say))}</p>`; };

export function mount(host) {
  const el = host.querySelector('.vbo'), canvas = el.querySelector(':scope > canvas'), asks = [...host.querySelectorAll('.v-keys button')], places = all(asks.length > 3), spots = [...el.querySelectorAll('.vbo__place')], answer = el.querySelector('.vbo__a'), note = host.querySelector('.vbo__n span'), hand = el.querySelector('.v-person');
  let W, H, trail, on = 0, start = 0, now = 0; paintVoice(el);
  const go = (i) => { on = i; start = now; press(asks, i); set(note, places[i].say); spots.forEach((s, k) => s.toggleAttribute('data-on', k === i - 1)); };
  const scene = {
    el, canvas, still: 0, threshold: 0.35, layout(w, h) { W = w; H = h; trail = getComputedStyle(el).getPropertyValue('--trail').trim(); },
    frame(c, t) {
      now = t; const u = STILL ? 1.5 : t - start; if (!STILL && u > T.end) { go((on + 1) % places.length); return; } const o = canvas.getBoundingClientRect(), r = hand.getBoundingClientRect(), x0 = r.right - o.left + 2, y0 = r.top - o.top + r.height * 0.36, p = places[on], box = on ? spots[on - 1].firstElementChild.getBoundingClientRect() : null, xf = box ? box.left - o.left + box.width / 2 : Math.max(W * p.far, x0 + 120), lift = box ? y0 - (box.top - o.top + box.height / 2) : 26, long = T.fly * (0.62 + (on ? 0.45 : 0)), k = clamp((u - T.throw) / long), rx = (xf - x0) / 2, ry = on ? Math.min(H * 0.3, Math.abs(rx) * 0.62 + 40) : 56;
      const at = (q) => { const b = q * TAU; return [x0 + rx * (1 - Math.cos(b)), y0 - lift * (1 - Math.cos(b)) * 0.5 - Math.sin(b) * ry]; }, [x, y] = at(ease(k) * 0.35 + k * 0.65);
      c.lineCap = 'round'; c.strokeStyle = trail; c.lineWidth = 2.6; c.setLineDash([2, 10]); c.globalAlpha = 0.5; c.beginPath(); for (let i = 0; i <= 70 * k; i++) c.lineTo(...at(ease(i / 70) * 0.35 + (i / 70) * 0.65)); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
      const flying = k > 0 && k < 1; c.save(); c.translate(x, y); if (flying) { c.save(); c.translate(0, k < 0.5 ? -4 : 0); const w = W < 820 ? 44 : 58, h = w * 0.66; c.fillStyle = 'rgba(60,30,10,.3)'; c.beginPath(); c.roundRect(-w / 2 + 3, -h / 2 + 5, w, h, 5); c.fill(); c.fillStyle = k < 0.5 ? '#fff' : '#ffe08a'; c.beginPath(); c.roundRect(-w / 2, -h / 2, w, h, 5); c.fill(); if (k < 0.5) { c.fillStyle = '#d5d9e2'; c.fillRect(-w / 2 + 5, -h / 2 + 6, w * 0.3, h - 12); c.fillStyle = '#2f6bff'; c.fillRect(w * 0.06, h * 0.06, w * 0.32, h * 0.22); c.fillStyle = '#aab1c0'; c.fillRect(-w * 0.08, -h / 2 + 7, w * 0.44, 4); } else { c.strokeStyle = '#7a4c12'; c.lineWidth = 3; c.beginPath(); c.moveTo(-w * 0.3, -h * 0.14); c.lineTo(w * 0.3, -h * 0.14); c.moveTo(-w * 0.3, h * 0.14); c.lineTo(w * 0.12, h * 0.14); c.stroke(); } c.restore(); }
      c.rotate(STILL ? 0.6 : flying ? u * 13 : -0.6); c.strokeStyle = '#5a2b16'; c.lineWidth = W < 820 ? 13 : 17; c.lineJoin = 'round'; const b = W < 820 ? 26 : 36; for (const [w, hue] of [[0, '#7d2f16'], [-6, '#e07b39']]) { c.lineWidth = (W < 820 ? 13 : 17) + w; c.strokeStyle = hue; c.beginPath(); c.moveTo(-b, b * 0.42); c.quadraticCurveTo(0, -b * 0.78, b, b * 0.42); c.stroke(); } c.restore();
      answer.toggleAttribute('data-on', k === 1 || STILL); spots.forEach((s, i) => s.toggleAttribute('data-hit', i === on - 1 && k > 0.42 && k < 0.62));
    },
  };
  asks.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
