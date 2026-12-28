// A headless server, taken at its word. One Linux box in the cellar has no monitor, so it grows a head for everybody who needs one: a
// desktop of their own on a long neck, with their own agent at work on it. Press, and there is one more.
import { STILL, clamp, hash, outExpo, run, set } from '../scene.js';
import { pointer } from './parts.js';

const bar = (title) => `<p class="cu-win__b"><i></i><i></i><i></i><span>${title}</span><u></u></p>`;
const small = (title, body) => `<div class="cu-scr"><p class="cu-bar"><i class="cu-bar__l"></i><time>18:42</time></p><div class="cu-win">${bar(title)}<div class="cuh__a">${body}</div></div></div>`;
/** Whose head it is, what goes on on it, and who is at the mouse. */
const HEADS = [
  { who: 'Maya', does: 'Claude Code testing the installer', by: 'claude', at: [-0.355, 0.11], scr: small('Install Rye Till', '<b>Installing</b><i class="cuh__bar"></i><p>Copying files</p><em>Next</em>') },
  { who: 'Jules', does: 'Codex filling a settings form', by: 'codex', at: [0.355, 0.09], scr: small('Settings', '<p class="is-row">Start at login<i class="is-on"></i></p><p class="is-row">Print receipts<i class="is-on"></i></p><p class="is-row">Dark theme<i></i></p><p class="is-row">Open drawer<i class="is-on"></i></p>') },
  { who: 'Sam', does: 'Finishing a sign-in by hand', by: 'you', at: [0, 0.05], scr: small('Sign in', '<b>Rye &amp; Co.</b><p class="is-in">sam@rye.example.com</p><p class="is-in">••••••••</p><em>Sign in</em>') },
  { who: 'Priya', does: 'Antigravity taking an order', by: 'antigravity', at: [-0.175, 0.35], scr: small('Rye &amp; Co.', '<b>New order</b><p class="is-in">Priya</p><p class="is-in">1 rye loaf</p><em>Save order</em>') },
  { who: 'Jonas', does: 'OpenCode checking the till', by: 'opencode', at: [0.175, 0.35], scr: small('Till', '<b>Today</b><p class="is-row">Orders<b>38</b></p><p class="is-row">Cash<b>€212</b></p><p class="is-row">Card<b>€486</b></p>') },
];
const START = 3;
const head = (h, i) => `<li data-os="linux"${i < START ? ' data-on' : ''}><div class="cuh__m"><i class="cuh__horn"></i><i class="cuh__horn"></i><div class="cuh__s">${h.scr}${pointer(h.by)}</div></div><p><b>${h.who}</b><span>${h.does}</span></p></li>`;
const body = '<svg class="cuh__box" viewBox="0 0 420 190" aria-hidden="true"><path d="M372 120c46 4 40-44 18-46 18-14 34 12 26 40-6 24-24 36-46 34z" fill="#3f9a72"/><path d="M96 150v28M150 154v24M270 154v24M324 150v28" stroke="#2f7a5a" stroke-width="26" stroke-linecap="round"/><path d="M82 182h30M136 182h30M256 182h30M310 182h30" stroke="#b9f0cf" stroke-width="10" stroke-linecap="round"/><rect x="40" y="40" width="340" height="120" rx="26" fill="#4fb286"/><path d="M70 40l14-16 14 16zM118 40l14-16 14 16zM274 40l14-16 14 16zM322 40l14-16 14 16z" fill="#b9f0cf"/><rect x="66" y="60" width="288" height="34" rx="8" fill="#17231e"/><rect x="66" y="104" width="288" height="34" rx="8" fill="#17231e"/><g class="cuh__led" fill="#7dffb2"><circle cx="82" cy="77" r="5"/><circle cx="82" cy="121" r="5"/></g></svg>';

export const html = `<div class="cuh"><div class="cuh__st"><canvas aria-hidden="true"></canvas><ul>${HEADS.map(head).join('')}</ul><div class="cuh__b">${body}<p><b>devbox</b><span>Linux server · no monitor</span></p></div><i class="cuh__fl"></i></div>
  <div class="cu-keys"><button type="button">Somebody else needs a desktop</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cuh'), canvas = el.querySelector('canvas'), items = [...el.querySelectorAll('li')], box = el.querySelector('.cuh__b'), button = el.querySelector('.cu-keys button'), pts = items.map((li) => li.querySelector('.cu-pt'));
  let count = STILL ? START : 1, grown = items.map((_, i) => (i < count ? 1 : 0)), W = 0, H = 0, base = [0, 0], size = [], held = false, since = 0, most = 5, room = 1;
  const more = () => { if (count >= most) { count = 1; grown = grown.map((_, i) => +(i < 1)); } else count++; set(button, count >= most ? 'Everybody has one. Start again' : 'Somebody else needs a desktop'); };
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w, h, phone) { W = w; H = h; room = phone ? 0.87 : w < 1021 ? 0.95 : w < 1321 ? 1.13 : Math.min(1, 1560 / w); most = w < 1021 ? 3 : 5; base = [w / 2, box.offsetTop + 26]; size = items.map((li) => [li.offsetWidth, li.firstChild.offsetHeight]); },
    frame(c, t, dt) {
      if (!W) return; if (!STILL && !held) { since += dt; if (since > (count >= most ? 5 : count < 3 ? 1.1 : 2.4)) { since = 0; more(); } }
      c.lineCap = 'round';
      items.forEach((li, i) => {
        const on = i < count; grown[i] = on ? (STILL ? 1 : Math.min(1, grown[i] + dt / 1.1)) : 0; li.toggleAttribute('data-on', on); if (!on) return;
        const k = outExpo(grown[i]), fx = HEADS[i].at[0], fy = most === 3 && i === 2 ? 0.43 : HEADS[i].at[1], sway = STILL ? 0 : 1, tx = W / 2 + fx * W * room + Math.sin(t * 0.8 + i * 2) * 9 * sway, ty = fy * H + size[i][1] / 2 + Math.sin(t * 1.1 + i * 1.7) * 7 * sway, root = [base[0] + fx * 330, base[1]];
        const x = root[0] + (tx - root[0]) * k, y = root[1] + (ty - root[1]) * k, turn = Math.sin(t * 0.9 + i) * 2.2 * sway + (1 - k) * 20;
        li.style.transform = `translate(${(x - size[i][0] / 2).toFixed(1)}px,${(y - size[i][1] / 2).toFixed(1)}px) scale(${(0.25 + 0.75 * k).toFixed(3)}) rotate(${turn.toFixed(2)}deg)`;
        // The neck: up out of the box first, then over to where the head is.
        const neck = (w, hue, dash) => { c.setLineDash(dash); c.lineWidth = w; c.strokeStyle = hue; c.beginPath(); c.moveTo(root[0], root[1] + 16); c.bezierCurveTo(root[0] + fx * 60, root[1] - (root[1] - y) * 0.55, x + Math.sin(t + i) * 12 * sway, y + (root[1] - y) * 0.62, x, y + size[i][1] * 0.3 * k); c.stroke(); };
        const thick = W < 820 ? 15 : 24; neck(thick, '#4fb286', []); c.lineCap = 'butt'; neck(thick * 0.5, 'rgba(23,60,44,.35)', [5, 13]); c.setLineDash([]); c.lineCap = 'round';
        // Its own agent, at work: from one thing on the screen to the next.
        const s = pts[i].offsetParent, u = t * 0.55 + i * 0.7, n = Math.floor(u), f = clamp((u % 1) * 3), e = f * f * (3 - 2 * f), px = (m) => [0.25 + 0.55 * hash(m, i + 3), 0.32 + 0.48 * hash(m, i + 9)], a = px(n), b = px(n + 1);
        pts[i].style.transform = `translate(${((a[0] + (b[0] - a[0]) * e) * s.clientWidth).toFixed(1)}px,${((a[1] + (b[1] - a[1]) * e) * s.clientHeight).toFixed(1)}px)`;
      });
    },
  };
  button.onclick = () => { held = true; more(); if (STILL) scene.redraw(); };
  return run(scene);
}
