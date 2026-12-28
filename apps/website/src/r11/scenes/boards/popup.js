// A pop-up book. You ask a question, and the agent's answer stands up out of the page: six houses for the six files it changed, two
// towers that grow with the load, and stairs up to the goal. Press a house to read a file; when all six are lit, you can merge.
import { mark } from '../markup.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';

/** x and y are the middle of a house's doorstep, in hundredths of the book. */
const FILES = [
  { name: 'docs/money.md', add: 4, del: 0, x: 25, y: 33, wall: '#e8d2a6', roof: '#b9864a' }, { name: 'cart/round.ts', add: 41, del: 0, x: 50, y: 31, wall: '#cfe0b8', roof: '#5f9a57', isNew: true }, { name: 'totals.test.ts', add: 44, del: 0, x: 75, y: 33, wall: '#cfe0b8', roof: '#5f9a57', isNew: true },
  { name: 'cart/totals.ts', add: 96, del: 31, x: 50, y: 78, wall: '#f2c1a4', roof: '#cf5f3c' }, { name: 'invoices/render.ts', add: 18, del: 11, x: 21, y: 75, wall: '#bfd8e6', roof: '#4a86a8' }, { name: 'receipts/email.ts', add: 9, del: 6, x: 79, y: 75, wall: '#efcf7a', roof: '#c9922a' },
];
const LOAD = [50, 100, 150, 200, 250, 300, 350, 400], MAIN = [96, 112, 140, 182, 236, 298, 371, 452], BRANCH = [92, 98, 108, 121, 138, 160, 187, 219], COVER = [81.2, 81.9, 82.4, 82.1, 84.0, 85.3, 86.1, 88.4], FIRST = 3;
const house = (f) => `<svg viewBox="0 0 120 112" aria-hidden="true"><path d="M20 50h80v60H20z" fill="${f.wall}"/><path d="M78 50h22v60H78z" fill="#000" opacity=".1"/><path d="M8 54 60 10l52 44z" fill="${f.roof}"/><path d="M60 10l52 44H84z" fill="#000" opacity=".12"/><path d="M52 82h16v28H52z" fill="${f.roof}"/><g class="pb__l"><path d="M29 62h16v14H29zM75 62h16v14H75zM54 34h12v10H54z"/></g><g class="pb__v"><path d="M60 12v-30" stroke="#7a5a3a" stroke-width="3"/><path d="M61-18h28l-7 8 7 8H61z" fill="#2f9e64"/><path d="M66-10l4 4 7-7" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`;
const BOOK = '<svg class="pb__b" viewBox="0 0 1200 400" preserveAspectRatio="none" aria-hidden="true"><path d="M150 26 20 384q290-22 580 2 290-24 580-2L1050 26q-226-14-450 0-224-14-450 0z" fill="#274a5e"/><path d="M160 20 34 368q284-22 566 2V22q-220-16-440-2z" fill="var(--page)"/><path d="M1040 20l126 348q-284-22-566 2V22q220-16 440-2z" fill="var(--page)"/><defs><linearGradient id="pb-f"><stop offset="0" stop-opacity="0"/><stop offset=".5" stop-opacity=".2"/><stop offset=".5" stop-opacity=".08"/><stop offset="1" stop-opacity="0"/></linearGradient></defs><path d="M600 22v348q-30-10-70-13V17q40 0 70 5zM600 22v348q30-10 70-13V17q-40 0-70 5z" fill="url(#pb-f)"/></svg>';
const TABS = [['What changed', '6 files, <i class="wg__a">+212</i> <i class="wg__x">−48</i>'], ['Under load', 'p95 412 ms, −12%'], ['Well tested', '142 / 142, 88.4%']];
const TELL = ['<b>0 of 6 read.</b> Press a house to read its file.', '<b>Pull the slider.</b> The more visitors, the taller the wait.', '<b>88.4% covered,</b> 7.2 points more than before. The goal was 85%.'], DONE = '<b>All six read.</b> Your turn.', MERGED = '<b>Approved.</b> Claude merged #2476 into main and removed the worktree.', BACK = '<b>Sent back.</b> Claude keeps the branch open and asks what should change.';

export const html = `<div class="pb" data-n="0" data-up><div class="pb__q"><p class="is-you">Is this ready? Show me what changed before I merge.</p><p>${mark('claude')}<span>Yes. Totals are rounded once on the server, so cart, invoice and receipt agree. Look for yourself:</span></p></div>
  <div class="pb__s">${BOOK}<div class="pb__t" aria-hidden="true">${'<i></i>'.repeat(14)}</div>
    <div class="pb__p" data-set="0">${FILES.map((f, i) => `<button type="button" aria-pressed="false" style="--x:${f.x};--y:${f.y};--i:${i}" aria-label="${f.name}, ${f.add} lines added, ${f.del} removed. Read it"><span>${house(f)}</span><b>${f.name}</b><small><i class="wg__a">+${f.add}</i>${f.del ? ` <i class="wg__x">−${f.del}</i>` : ''}${f.isNew ? ' new' : ''}</small></button>`).join('')}</div>
    <div class="pb__p" data-set="1" role="group" aria-label="p95 latency by load: main climbs to 452 ms at 400 requests a second, this branch stays under 220 ms.">${[['main', MAIN, '#cf5f3c'], ['this branch', BRANCH, '#5f9a57']].map(([n, v, c], i) => `<div class="pb__w" style="--x:${i ? 65 : 35};--c:${c};--h:${v[FIRST]}"><span></span><p><b>${v[FIRST]}</b> ms</p><em>${n}</em></div>`).join('')}<label><span><b>${LOAD[FIRST]}</b> requests a second</span><input type="range" min="0" max="7" step="1" value="${FIRST}" aria-label="Requests a second"></label></div>
    <div class="pb__p" data-set="2" role="group" aria-label="Line coverage of the last 8 commits: from 81.2% to 88.4%, 7.2 points more. The team goal is 85%."><div class="pb__g"><em>Goal 85%</em></div><ol>${COVER.map((v, i) => `<li style="--h:${((v - 78) * 17).toFixed(0)};--i:${i}"${v >= 85 ? ' data-ok' : ''}><b>${i === 0 || i === 7 ? `${v}%` : ''}</b></li>`).join('')}</ol><ul>${[['src/cart', 96], ['src/invoices', 84], ['src/receipts', 79]].map(([n, v]) => `<li>${n} <b>${v}%</b></li>`).join('')}</ul></div>
    <div class="pb__k" role="group" aria-label="Pages of the answer">${TABS.map(([n, s], i) => `<button type="button" aria-pressed="${!i}"><b>${n}</b><small>${s}</small></button>`).join('')}</div></div>
  <div class="pb__a"><p aria-live="polite">${TELL[0]}</p><div><button type="button">Ask for changes</button><button type="button" class="go" disabled>Approve &amp; merge</button></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pb'), keys = [...el.querySelectorAll('.pb__k button')], houses = [...el.querySelectorAll('[data-set="0"] button')], towers = [...el.querySelectorAll('.pb__w')], pull = el.querySelector('input'), says = el.querySelector('.pb__a p'), [back, merge] = el.querySelectorAll('.pb__a button'); let at = 0, touched = false, over = '', turning = 0, now = 0, from = 0;
  const read = () => houses.filter((h) => h.getAttribute('aria-pressed') === 'true').length;
  const tell = () => { const n = read(), text = over || (at ? TELL[at] : n === 6 ? DONE : TELL[0].replace('0 of', `${n} of`)); if (says.innerHTML !== text) says.innerHTML = text; merge.disabled = n < 6 || !!over; back.disabled = !!over; };
  const load = (i) => { pull.value = i; pull.style.setProperty('--p', i / 7); set(el.querySelector('label b'), String(LOAD[i])); [MAIN, BRANCH].forEach((v, k) => { towers[k].style.setProperty('--h', v[i]); set(towers[k].querySelector('p b'), String(v[i])); }); };
  const turn = (i) => { if (i === at && el.hasAttribute('data-up')) return; press(keys, i); at = i; from = now; el.removeAttribute('data-up'); clearTimeout(turning); turning = setTimeout(() => { el.dataset.n = i; void el.offsetWidth; el.setAttribute('data-up', ''); }, STILL ? 0 : 280); tell(); };
  keys.forEach((k, i) => { k.onclick = () => { touched = true; turn(i); }; });
  houses.forEach((h) => { h.onclick = () => { touched = true; if (over) return; h.setAttribute('aria-pressed', String(h.getAttribute('aria-pressed') !== 'true')); tell(); }; });
  pull.oninput = () => { touched = true; load(+pull.value); }; load(FIRST);
  merge.onclick = () => { over = MERGED; tell(); el.dataset.over = 'yes'; }; back.onclick = () => { touched = true; over = BACK; tell(); setTimeout(() => { over = ''; tell(); }, 4200); };
  if (!STILL) el.removeAttribute('data-up'); let open = STILL;
  timeline({ el, frame(t) {
    now = t; if (STILL) return; if (!open && t > 0.5) { open = true; el.setAttribute('data-up', ''); from = t; } if (touched || !open) return; const u = t - from;
    if (at === 0) { houses.forEach((h, i) => { if (i < 3 && u > 1.6 + i * 0.7 && h.getAttribute('aria-pressed') !== 'true') { h.setAttribute('aria-pressed', 'true'); tell(); } }); if (u > 5.2) turn(1); }
    else if (at === 1) { load(Math.round(clamp(ease((u - 0.9) / 2.4)) * 7)); if (u > 5.4) turn(2); } else if (u > 4.4) turn(0);
  } });
}
