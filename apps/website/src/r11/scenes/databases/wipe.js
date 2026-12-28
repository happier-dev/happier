// The worst query there is, sent into a sea of orders. In production the rule holds and the rows only shiver; in staging it waits for
// you; on your own laptop it goes through, and the rows come back.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, press, run } from '../scene.js';
import { sql } from './shop.js';

const RULES = [['prod', 'Production', 'Agents read'], ['staging', 'Staging', 'Agents ask first'], ['laptop', 'Your laptop', 'No approval']];
const SAYS = {
  send: '<b>Claude sends it.</b><span>Your Home looks up the rule for this database.</span>',
  refused: '<b>Refused.</b><span>Agents can read this database and never change it. Every order is still here.</span>',
  ask: '<b>It waits for you.</b><span>You see the exact SQL, and nothing runs until you say yes.</span>',
  no: '<b>You said no.</b><span>Nothing ran. Every order is still here.</span>',
  yes: '<b>You said yes, so it ran.</b><span>Good that there is a copy from last night.</span>',
  gone: '<b>It ran.</b><span>This is your own copy on your own laptop. Nobody else will miss it.</span>',
};
/** What stands where the two buttons are while there is nothing to decide. */
const FOOT = { send: '', refused: 'The same answer for every agent, on any machine.', ask: '', no: 'Claude is told, and goes on without it.', yes: '<a href="#backups">See how it comes back ↓</a>', gone: 'No approval there, because you chose that.' };
const SEND = 1.5;

export const html = `<div class="wi" data-s="refused"><canvas aria-hidden="true"></canvas>
  <div class="wi__c card"><p class="wi__q">${mark('claude')}<code>${sql('DELETE FROM orders;')}</code></p><p class="wi__s ed-reserve"><span aria-live="polite">${SAYS.refused}</span>${reserveHTML(Object.values(SAYS))}</p>
    <div class="wi__x"><p>${FOOT.refused}</p><div class="wi__b" data-away><button type="button" class="go">Allow once</button><button type="button">Refuse</button></div></div></div>
  <div class="wi__k" role="group" aria-label="Which database">${RULES.map(([, name, rule], i) => `<button type="button" aria-pressed="${!i}"><b>${name}</b><span>${rule}</span></button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.wi'), canvas = el.querySelector('canvas'), says = el.querySelector('.wi__s > span'), bar = el.querySelector('.wi__b'), foot = el.querySelector('.wi__x p'), [yes, no] = bar.querySelectorAll('button'), keys = [...el.querySelectorAll('.wi__k button')], layer = document.createElement('canvas'); let W, H, rows, cw, ch, far, dpr1, rule = 0, state = 'refused', since = 0, held = false, now = 0;
  const show = (next) => { if (state === next && next !== 'send') return; state = el.dataset.s = next; since = now; says.innerHTML = SAYS[next]; foot.innerHTML = FOOT[next]; bar.toggleAttribute('data-away', next !== 'ask'); };
  const pick = (i) => { rule = i; press(keys, i); show('send'); if (STILL) { show(['refused', 'ask', 'gone'][i]); since = -9; } };
  const scene = {
    el, canvas, still: 9, threshold: 0.3,
    layout(w, h, phone, dpr) {
      W = w; H = h; dpr1 = dpr; cw = phone ? 98 : 122; ch = phone ? 24 : 27; far = Math.hypot(W, H) / 2; rows = []; layer.width = canvas.width; layer.height = canvas.height; const c = layer.getContext('2d'), columns = Math.ceil(W / cw) + 1, x0 = (W - columns * cw) / 2;
      c.scale(dpr, dpr); c.font = `${phone ? 11.5 : 13.5}px ${getComputedStyle(el).getPropertyValue('--mono')}`; c.textBaseline = 'middle'; c.fillStyle = '#fff';
      for (let y = 0, id = 4801; (y + 1) * ch <= H; y++) for (let x = 0; x < columns; x++, id++) { const left = x0 + x * cw, top = y * ch; c.globalAlpha = 0.5; c.fillText(id, left + 8, top + ch / 2); c.globalAlpha = 0.92; c.fillText(`€${(3 + hash(id, 4) * 70).toFixed(2)}`, left + (phone ? 42 : 50), top + ch / 2); rows.push({ x: Math.max(0, left), y: top, w: Math.min(cw, W - left, left + cw), d: Math.hypot(left + cw / 2 - W / 2, (top + ch / 2 - H / 2) * 1.25), k: hash(id, 7) }); }
    },
    frame(c, t) {
      now = t; const u = t - since;
      if (!STILL) {
        if (state === 'send' && u > SEND) show(['refused', 'ask', 'gone'][rule]);
        else if (!held && ((state === 'ask' && u > 4.5))) show('no');
        else if (!held && state !== 'send' && state !== 'ask' && u > (state === 'gone' ? 7.5 : 5.5)) pick((rule + 1) % 3);
      }
      // One ring leaves the statement. Where the rule holds it runs into it and comes back; where it may pass, the rows go with it.
      const wall = Math.min(330, W * 0.42), runs = state === 'gone' || state === 'yes', back = runs ? clamp((u - 3.4) / 1.8) : 0, hit = state === 'refused' && !STILL ? u : 9;
      const ring = state === 'send' ? ease(u / SEND) * wall : state === 'ask' ? wall + Math.sin(t * 2.4) * 7 : runs ? wall + ease(u / 1.7) * (far * 1.35 - wall) : hit < 1.4 ? wall * (1 - ease(hit / 1.4)) : -999, r = dpr1;
      for (const b of rows) {
        const near = Math.exp(-(((b.d - ring) / 70) ** 2)), after = hit < 3 ? Math.exp(-(((b.d - wall - hit * 420) / 150) ** 2)) * (1 - hit / 3) : 0, gone = runs ? clamp((ring - b.d) / 160 + (b.k - 0.5) * 0.5) * (1 - ease(back * 1.6 - b.k * 0.6)) : 0; if (gone >= 1) continue;
        const push = near * (state === 'send' ? 13 : 9) + after * 16, dx = ((b.x + b.w / 2 - W / 2) / (b.d || 1)) * push, dy = ((b.y + ch / 2 - H / 2) / (b.d || 1)) * push + gone * (30 + b.k * 60);
        c.globalAlpha = clamp((0.5 + near * 0.5 + after * 0.5) * (1 - gone)); c.drawImage(layer, b.x * r, b.y * r, b.w * r, ch * r, b.x + dx, b.y + dy, b.w, ch);
      }
      c.globalAlpha = 1; if (ring > 0 && ring < far * 1.3) { c.strokeStyle = state === 'ask' ? '#ffcf70' : '#fff'; c.globalAlpha = state === 'ask' ? 0.8 : 0.34; c.lineWidth = 1.5; c.beginPath(); c.ellipse(W / 2, H / 2, ring, ring / 1.25, 0, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1; }
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { held = true; pick(i); scene.redraw(); }; });
  yes.onclick = () => { held = true; show('yes'); scene.redraw(); }; no.onclick = () => { held = true; show('no'); scene.redraw(); };
  return run(scene);
}
