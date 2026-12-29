// And if we stop? The hut at night: the warden has moved on, the stove is cold, a note hangs on the door. The door is open. You light the stove yourself.
import { STILL, clamp, ease, hash, lerp, set, timeline } from '../scene.js';
import { PASS, hut } from './hut.js';
import { agent, each, el, guy, put, reach, says, show, stage } from '../why/parts.js';

const NOTE = '<svg viewBox="-10 0 190 92" width="190" height="92"><path d="M-6 4h182v84H-6z" fill="#fffaf0" transform="rotate(-2 85 46)"/><circle cx="85" cy="10" r="5" fill="#d8574b"/><text x="85" y="36" text-anchor="middle">Moved on.</text><text x="85" y="56" text-anchor="middle">Wood is behind the hut.</text><text x="85" y="76" text-anchor="middle">Recipes are on the wall.</text></svg>';
const COMING = [['guy', 'maya', -1], ['bot', 'claude', -1], ['guy', 'ben', 1], ['bot', 'codex', 1], ['bot', 'antigravity', 1]];
export const html = `<div class="wy op-dark">${stage(440, `${each(60, (i) => `<circle class="op-star" cx="${(-1190 + hash(i, 3) * 2380).toFixed(0)}" cy="${(6 + hash(i, 5) * 190).toFixed(0)}" r="${1.2 + (i % 3) * 0.6}"/>`)}${PASS}`, `<i class="op-glow"></i>${el('op-dark__h', 0, 340, hut('Open'), 340)}${el('op-dark__n', 200, 262, NOTE, 190)}${COMING.map(([kind, who]) => el('op-dark__p', 0, 370, kind === 'guy' ? guy(who) : agent(who), kind === 'guy' ? 70 : 66)).join('')}${says('op-dark__b', -110, 210, 'Anybody home?')}${says('op-dark__c', -110, 210, 'We are, now.')}`)}
  <button type="button" class="wy-go">Light the stove</button></div>`;

export function mount(host) {
  const root = host.querySelector('.op-dark'), q = (s) => root.querySelector(s), who = [...root.querySelectorAll('.op-dark__p')], b1 = q('.op-dark__b'), b2 = q('.op-dark__c'), go = q('.wy-go'); let lit = STILL, since = -9, held = false, now = 0;
  const paint = () => { root.toggleAttribute('data-lit', lit); set(go, lit ? 'Put it out' : 'Light the stove'); }; paint();
  const turn = () => { lit = !lit; since = now; paint(); };
  go.onclick = () => { held = true; turn(); if (STILL) frame(now); };
  function frame(t) {
    now = t; const u = t - since, half = reach(root), near = half < 420; if (!held && !STILL && (lit ? u > 7 : u > 3.4 && t > 3.4)) turn();
    who.forEach((node, i) => { const side = COMING[i][2], spot = (near ? [-128, -196, 128, 196, 262] : [-150, -238, 250, 336, 420])[i], first = i === 0, k = first ? 1 : lit ? ease(clamp((u - 0.5 - i * 0.3) / 1.6)) : 1 - ease(clamp(u / 1.2)), x = lerp(side * (half + 80), spot, STILL ? 1 : k); put(node, first ? spot : x, 384, { r: k > 0 && k < 1 ? Math.sin(t * 16) * 2 : 0, s: near ? 0.86 : 1 }); });
    b1.style.setProperty('--x', near ? '-128px' : '-150px'); b2.style.setProperty('--x', near ? '-128px' : '-150px'); show(b1, !lit && (u > 0.8 || t < 9) ? 1 : 0); show(b2, lit && (STILL || (u > 2.2 && u < 6.4)) ? 1 : 0);
  }
  timeline({ el: root, frame });
}
