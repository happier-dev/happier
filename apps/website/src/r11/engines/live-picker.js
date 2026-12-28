// The machine picker, live: a composer with its open menu and every provider around it. Pick a row and the line under the composer says
// where the session will run. Machines and Agents show the same one; its look is in /r11/styles/components/machine-picker.css.
import { theme } from './runtime.ts';
import { paintMarks } from './marks-r11.js';
import { providerOrbitHTML } from './machine-picker.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/** Line icons for places a session can run; they take the text colour. */
export const SVG = {
  laptop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2 19h20"/></svg>',
  server: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="17" height="7" rx="1.6"/><rect x="3.5" y="13" width="17" height="7" rx="1.6"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  sandbox: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.5 4.5 0 0 0 7 18z"/></svg>',
  key: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.5 2.5"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  layers: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>',
  again: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>',
};
export const ico = (n) => SVG[n] || SVG.server;

const PICK_ROWS = [
  { id: 'mac', group: 'Yours', icon: 'laptop', name: 'maya-mbp', sub: 'Online · macOS · runs directly', on: true,
    out: 'Runs directly on maya-mbp, with your own tools and Git setup' },
  { id: 'devbox', group: 'Yours', icon: 'server', name: 'devbox', sub: 'Online · Ubuntu · new sessions run in a fresh Node 22 sandbox', on: true,
    out: 'Runs in a fresh <b>Node 22</b> sandbox on devbox' },
  { id: 'pool', group: 'This Home · Machine pools', icon: 'layers', name: 'ci-pool', sub: '3 enrolled machines + preset · Least busy',
    out: 'Runs on the least busy eligible machine in ci-pool, or starts preset capacity when needed' },
  { id: 'hetzner', group: 'Shared with you · Acme', icon: 'server', name: 'build-01', sub: 'Online · Mara’s · Linux', on: true,
    out: 'Runs on build-01, the server Mara shares with Acme' },
  { id: 'lima', group: 'New machine', icon: 'sandbox', text: 'Lima', name: 'Ubuntu VM', sub: 'Lima on maya-mbp · 8 CPU · 16 GB',
    out: 'Runs in an Ubuntu VM that Lima starts on your Mac, with a copy of your files' },
  { id: 'vercel', group: 'New machine', mark: 'vercel', name: 'Vercel Sandbox · Node 22', sub: 'Created when you send · removed once unused',
    out: 'Nothing starts until you send. Then more sessions can join the same <b>Vercel Sandbox</b>' },
  { id: 'hetzner-new', for: 'hetzner', group: 'New machine', mark: 'hetzner', name: 'Hetzner CX32', sub: 'Hetzner · CX32 · Falkenstein', meta: '€7.49/month',
    out: 'Creates a <b>Hetzner CX32</b> for you at €7.49 a month, shown before you confirm' },
];
const PICK_DEFAULT = 'devbox';
const pickRowGlyph = (r) => (r.mark ? dotMark(r.mark, 18) : r.text ? `<b class="ms-txtmark">${esc(r.text)}</b>` : `<span class="ms-svg">${ico(r.icon)}</span>`);

export const livePickerHTML = () => {
  const groups = [...new Set(PICK_ROWS.map((r) => r.group))];
  const def = PICK_ROWS.find((r) => r.id === PICK_DEFAULT);
  return `<div class="ms-pk" data-pk>
  <div class="ed-plate ms-pk__plate" data-palette="moss" data-disc="0.5,0.5,1.15">
    <canvas class="art" aria-hidden="true"></canvas>
    ${providerOrbitHTML('Providers that appear in the picker')}
    <div class="ms-pk__app">
      <div class="ms-pk__composer">
        <p class="ms-pk__prompt">Fix the flaky checkout test and open a PR</p>
        <div class="ms-pk__chips" aria-hidden="true">
          <span class="ms-pk__plus">+</span>
          <span class="ms-pk__chip">${dotMark('claude', 14)}Claude<i>⌄</i></span>
          <span class="ms-pk__chip is-open"><span class="ms-svg">${ico('server')}</span><span data-pk-chip>${esc(def.name)}</span><i class="ms-pk__live"></i><i>⌄</i></span>
          <span class="ms-pk__chip"><span class="ms-svg">${ico('folder')}</span><span class="ms-pk__folder">happier</span><i>⌄</i></span>
          <span class="ms-pk__send">${SVG.send}</span>
        </div>
      </div>
      <p class="ms-pk__hint" aria-live="polite">${dotMark('docker', 14)}<span data-pk-out>${def.out}</span></p>
      <div class="ms-pk__menu" role="radiogroup" aria-label="Where should this session run?">
        <p class="ms-pk__search"><span class="ms-svg">${ico('search')}</span>Search machines and presets</p>
        ${groups.map((g) => `<p class="ms-pk__grp">${esc(g)}${g === 'New machine' ? '<span>Presets</span>' : ''}</p>${PICK_ROWS.filter((r) => r.group === g).map((r) => `
        <button type="button" class="ms-pk__row" role="radio" data-pk-row="${r.id}" aria-checked="${r.id === PICK_DEFAULT}" tabindex="${r.id === PICK_DEFAULT ? 0 : -1}">
          <span class="ms-pk__ico">${pickRowGlyph(r)}</span>
          <span class="ms-pk__who"><b>${esc(r.name)}</b><small>${r.on ? '<i class="ms-pk__on" aria-hidden="true"></i>' : ''}${esc(r.sub)}</small></span>
          <span class="ms-pk__meta">${r.meta ? esc(r.meta) : ''}<span class="ms-pk__tick">${SVG.check}</span></span>
        </button>`).join('')}`).join('')}
      </div>
    </div>
  </div>
</div>`;
};

export function mountLivePicker(sec) {
  paintMarks(sec, theme());
  const rows = [...sec.querySelectorAll('[data-pk-row]')];
  const logos = [...sec.querySelectorAll('.mp-orbit__logo[data-for]')];
  const out = sec.querySelector('[data-pk-out]');
  const chip = sec.querySelector('[data-pk-chip]');
  const pick = (id, focus = false) => {
    rows.forEach((r) => {
      const on = r.dataset.pkRow === id;
      r.setAttribute('aria-checked', String(on));
      r.tabIndex = on ? 0 : -1;
      if (on && focus) r.focus({ preventScroll: true });
    });
    const row = PICK_ROWS.find((r) => r.id === id);
    logos.forEach((l) => l.toggleAttribute('data-on', l.dataset.for === (row?.for || id)));
    if (out && row) out.innerHTML = row.out;
    if (chip && row) chip.textContent = row.name.split(' · ')[0];
  };
  rows.forEach((r, i) => {
    r.addEventListener('click', () => pick(r.dataset.pkRow));
    r.addEventListener('keydown', (e) => {
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      pick(rows[(i + d + rows.length) % rows.length].dataset.pkRow, true);
    });
  });
  pick(PICK_DEFAULT);
}
