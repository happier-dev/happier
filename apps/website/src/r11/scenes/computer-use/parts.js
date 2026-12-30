// What the Computer Use scenes share: the agent's pointer as the app draws it, one small app on every kind of desktop (the till of
// Rye & Co.), the pill of the live viewer, and somebody at the mouse who follows a list of steps.
import { logo } from '../markup.js';
import { clamp, ease } from '../scene.js';

export const NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
/** A mouse pointer; its tip is at the top left corner. */
export const arrow = '<svg class="cu-ar" viewBox="0 0 18 20" aria-hidden="true"><path d="M1.6 1.4 16 9.5l-6.5 1.7-3.4 6z"/></svg>';
/** The pointer of an agent, or yours: its arrow and a small round badge, as the live viewer draws it. */
export const pointer = (by, cls = '') => `<span class="cu-pt cu-pt--${by} ${cls}" aria-hidden="true">${arrow}<i>${by === 'you' ? '' : logo(by)}</i></span>`;
const HAND = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V11m0-1V4.7a1.5 1.5 0 0 1 3 0V11m0-4.3a1.5 1.5 0 0 1 3 0V14c0 4-2.2 6.5-5.6 6.5-3 0-4.3-1.4-5.9-4.3L4.3 13.5a1.45 1.45 0 0 1 2.4-1.6L8 13.5"/></svg>';
/** The live viewer's pill: who is acting, what they do, and the button that changes it. */
export const pill = (title, sub, button = '') => `<div class="cu-pill"><i class="cu-pill__m">${logo('claude')}</i><p><b>${title}</b><span>${sub}</span></p>${button ? `<button type="button">${HAND}<span>${button}</span></button>` : ''}</div>`;

/** Orders at the bakery, a small desktop app. `data-t` names what a pointer can go to, `data-f` what gets typed into. */
const TILL = `<div class="cu-till"><ul><li><b>Maya</b>2 rye loaves</li><li><b>Jonas</b>6 rolls</li><li class="is-new"><b>Priya</b>1 rye loaf</li></ul>
  <div class="cu-form"><b>New order</b><p data-t="name"><span>Name</span><i data-f="name">Priya</i></p><p data-t="bread"><span>Bread</span><i data-f="bread">1 rye loaf</i></p><p><span>Pick up</span><i>Tomorrow, 7:30</i></p><div><em>Cancel</em><em class="is-main" data-t="save">Save order</em></div></div>
  <p class="cu-done">Order saved</p></div>`;
export const win = (body = TILL, title = 'Rye &amp; Co.') => `<div class="cu-win"><p class="cu-win__b"><i></i><i></i><i></i><span>${title}</span><u></u><u></u><u></u></p>${body}</div>`;
/** A whole screen. `data-os` on a parent (mac, windows, linux, iphone) gives it the bars, the window and the shape that belong to it. */
export const screen = (more = '') => `<div class="cu-scr"><p class="cu-bar"><i class="cu-bar__l"></i><b>Rye &amp; Co.</b><span>File</span><span>Edit</span><span>View</span><time>Tue 18:42</time></p>${win()}<p class="cu-dock"><i></i><i></i><i></i><i></i><i></i><time>18:42</time></p>${more}</div>`;

/** Where a thing stands inside `root`, in its own pixels: a tilt or a scale of the picture changes nothing. */
export function spot(node, root, fx = 0.5, fy = 0.6) {
  let x = node.offsetWidth * fx, y = node.offsetHeight * fy;
  for (let n = node; n && n !== root; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
  return [x, y];
}
/** Somebody at the mouse. Each step goes `to` a place, then clicks or types `text`. at(t) says where the pointer is and what is done. */
export function hand(steps, { go = 0.6, rest = 0.3, key = 0.075 } = {}) {
  let t = 0; const plan = steps.map((s) => { const a = t, b = a + (s.go ?? go), c = b + (s.text ? 0.2 + s.text.length * key : 0.24), d = c + (s.rest ?? rest); t = d; return { ...s, a, b, c, d }; });
  return {
    len: t, plan,
    at(u, places) {
      const i = Math.max(0, plan.findIndex((p) => u < p.d)), n = u >= t ? plan.length - 1 : i, p = plan[n], from = places[plan[n - 1]?.to ?? 'rest'], to = places[p.to], k = ease((u - p.a) / (p.b - p.a)), bow = Math.sin(k * Math.PI) * 0.07;
      return { step: n, x: from[0] + (to[0] - from[0]) * k + (to[1] - from[1]) * bow, y: from[1] + (to[1] - from[1]) * k - (to[0] - from[0]) * bow, down: u > p.b && u < p.b + 0.17, typed: (s) => clamp((u - plan[s].b - 0.2) / (plan[s].c - plan[s].b - 0.2)), done: (s) => u > plan[s].b + 0.1 };
    },
  };
}
