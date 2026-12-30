// One project as the app shows it. Every question people ask each other about it has its answer behind one of these pages. Press a page, or watch it look.
import { icon } from '../../engines/aui.js';
import { logo } from '../markup.js';
import { STILL, press, timeline } from '../scene.js';

const row = (mark, title, small, end = '') => `<li><i>${mark}</i><p><b>${title}</b><small>${small}</small></p>${end ? `<em>${end}</em>` : ''}</li>`, list = (rows) => `<ul class="wy-pj__l">${rows.map((r) => row(...r)).join('')}</ul>`;
/** [name, glyph, the question, the answer in words, the page] */
const PAGES = [
  ['Changes', 'branch', 'What changed?', 'Three files, and nobody has committed them.', list([[icon('pencil', 16), 'src/cart.ts', 'Prices are added up in cents', '+14 −6'], [icon('pencil', 16), 'src/checkout.tsx', 'The voucher field has a label', '+9 −2'], [icon('plus', 16), 'tests/voucher.test.ts', 'New file', '+31']])],
  ['Dev servers', 'monitor', 'Does it run?', 'It does, on your laptop. The email preview is off.', list([[icon('globe', 16), 'web', 'localhost:41873', 'Running'], [icon('server', 16), 'api', 'localhost:41874', 'Running'], [icon('stop', 16), 'emails', 'Start it when you need it', 'Stopped']])],
  ['Deployments', 'globe', 'What is live?', 'Version 214, since this morning.', list([[icon('check', 16), 'Production', 'rye.example.com · version 214', 'Live'], [icon('eye', 16), 'Preview', 'Voucher field · from Codex', 'Ready'], [icon('clock', 16), 'Version 213', 'Yesterday, 16:20', 'Go back']])],
  ['Sessions', 'chat', 'Who worked on the cart?', 'Codex did, on Tuesday, and you can ask it.', list([[logo('codex'), 'Vouchers in the cart', 'Codex · Mac Studio · Tuesday', 'Done'], [logo('claude'), 'Why is search slow?', 'Claude Code · laptop · 2 h ago', 'Working'], [logo('antigravity'), 'New product photos', 'Antigravity · devbox', 'Needs you']])],
  ['Memory', 'book', 'Why are prices in cents?', 'Because of the 0.1 + 0.2 thing. Jonas wrote it down.', list([[icon('pin', 16), 'Prices are whole cents', 'Rounding lost us 3 cents an order. Jonas, 3 May'], [icon('pin', 16), 'Don’t rename postcode', 'The parcel service reads it. Priya, in June'], [icon('pin', 16), 'Cakes don’t travel', 'Only bread goes by post. Maya']])],
  ['Code', 'folder', 'Can I just look?', 'Of course. Nothing starts, and no agent wakes up.', list([[icon('folder', 16), 'src', 'Prices are added up in cents · 2 h ago'], [icon('folder', 16), 'tests', 'Voucher tests · Tuesday'], [icon('book', 16), 'README.md', 'Bread by post, from Rye &amp; Co. · in May']])],
];
export const html = `<div class="wy-pj"><p class="wy-pj__q" aria-live="polite"><b>${PAGES[0][2]}</b><span>${PAGES[0][3]}</span></p><div class="aui wy-pj__w"><div class="wy-pj__t">${icon('folder', 17)}<b>rye-shop</b><span>${icon('laptop', 14)}laptop</span><span>${icon('branch', 14)}main</span></div>
  <div class="wy-pj__n" role="group" aria-label="The pages of a project">${PAGES.map(([name, g], i) => `<button type="button" aria-pressed="${i === 0}">${icon(g, 15)}${name}</button>`).join('')}</div><div class="wy-pj__b">${PAGES.map(([, , , , body], i) => `<div${i ? ' hidden' : ''}>${body}</div>`).join('')}</div></div></div>`;
export function mount(host) {
  const root = host.querySelector('.wy-pj'), tabs = [...root.querySelectorAll('.wy-pj__n button')], pages = [...root.querySelectorAll('.wy-pj__b > div')], [q, a] = root.querySelector('.wy-pj__q').children; let on = 0, held = false;
  const open = (i) => { on = i; press(tabs, i); pages.forEach((p, k) => { p.hidden = k !== i; }); q.textContent = PAGES[i][2]; a.textContent = PAGES[i][3]; };
  tabs.forEach((b, i) => { b.onclick = () => { held = true; open(i); }; }); if (STILL) return;
  timeline({ el: root, frame(t) { const i = Math.floor((t + 2.3) / 2.6) % PAGES.length; if (!held && i !== on) open(i); } });
}
