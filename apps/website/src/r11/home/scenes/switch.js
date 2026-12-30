// One conversation, any agent. The agent's mark is made of dots; choose another and the dots fly into its shape while the conversation stays.
import { head, mark } from '../../scenes/markup.js';
import { STILL, TAU, bitmap, clamp, colour, ease, hash, lerp, press, rgb, run, set } from '../../scenes/scene.js';

const AGENTS = [['codex', 'Codex', 'Finding why the export is slow'], ['claude', 'Claude', 'Finishing what Codex started'], ['antigravity', 'Antigravity', 'Checking the result in the browser'], ['opencode', 'OpenCode', 'Writing the last tests'], ['cursor', 'Cursor', 'Tidying up the code']];
const DOTS = 1500;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Start in Codex. Finish in Claude.', p: 'Change the agent in the middle of a conversation. The next one gets the context and carries on, and you never start over.' })}
  <div class="sw"><canvas class="sc__c" aria-hidden="true"></canvas><div class="sw__s card"><span class="sw__m">${mark(AGENTS[0][0])}</span><p><b>Make the export faster</b><span class="sw__t">${AGENTS[0][2]}</span></p></div></div>
  <div class="eng" role="group" aria-label="Choose the agent">${AGENTS.map(([e, name], i) => `<button type="button" aria-pressed="${!i}">${mark(e)}${name}</button>`).join('')}</div>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('.eng button')], logo = el.querySelector('.sw__m'), doing = el.querySelector('.sw__t');
  let cx, cy, r, shapes = [], from = 0, to = 0, at = -9, now = 0, next = 0.7, held = 0; // whoever arrives sees Codex turn into Claude at once
  const go = (i) => { if (i === to) return; from = to; to = i; at = now; press(buttons, i); logo.innerHTML = mark(AGENTS[i][0]); set(doing, AGENTS[i][2]); if (STILL) scene.redraw(); };
  buttons.forEach((b, i) => { b.onclick = () => { held = now + 9; go(i); }; });
  const scene = {
    el, canvas, still: 1,
    async layout(W, H, phone) {
      const S = phone ? 220 : 300, pitch = S / 46; cx = W / 2; cy = S / 2 + 20; r = pitch * 0.36;
      shapes = await Promise.all(AGENTS.map(async ([e]) => {
        const box = document.createElement('canvas'); box.width = box.height = S; const g = box.getContext('2d', { willReadFrequently: true }); g.drawImage(await bitmap(e, S, '#fff'), 0, 0, S, S);
        const px = g.getImageData(0, 0, S, S).data, points = [];
        for (let y = pitch / 2; y < S; y += pitch) for (let x = pitch / 2; x < S; x += pitch) if (px[(Math.floor(y) * S + Math.floor(x)) * 4 + 3] > 110) points.push([x - S / 2, y - S / 2]);
        points.sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
        return Array.from({ length: DOTS }, (_, i) => points[Math.floor((i / DOTS) * points.length)]);
      }));
    },
    frame(c, t) {
      now = t; if (!STILL && t > next && t > held) { go(to === 0 ? 1 : to === 1 ? 2 : 0); next = t + 3.2; }
      const A = shapes[from], B = shapes[to], all = STILL ? 1 : clamp((t - at) / 1.4), mix = ease(all), a = rgb(colour(AGENTS[from][0])), b = rgb(colour(AGENTS[to][0]));
      c.fillStyle = `rgb(${a.map((v, i) => Math.round(lerp(v, b[i], mix)))})`; c.beginPath();
      for (let i = 0; i < DOTS; i++) {
        const k = all >= 1 ? 1 : ease((t - at - hash(i, 1) * 0.45) / 0.95), out = Math.sin(Math.PI * k), angle = hash(i, 2) * TAU, R = out * (60 + 130 * hash(i, 3)), bob = STILL ? 0 : Math.sin(t * 1.3 + i * 0.05) * 0.8;
        const x = cx + lerp(A[i][0], B[i][0], k) + Math.cos(angle) * R, y = cy + lerp(A[i][1], B[i][1], k) + Math.sin(angle) * R * 0.7 + bob, size = r * (1 - 0.35 * out); c.moveTo(x + size, y); c.arc(x, y, size, 0, TAU);
      }
      c.fill();
    },
  };
  return run(scene);
}
