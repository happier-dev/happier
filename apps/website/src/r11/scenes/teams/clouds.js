// The Team's cloud computers, in the app's own list: whose they are, how long they ran, and Stop. Pause a provider, and the next one takes
// what is started from then on.
import * as A from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';

/** [name, who and what, hours this month, runs]. An example, not a price list. */
const COMPUTERS = [['checkout-fixes', 'Priya · Claude Code', 9, true], ['nightly-e2e', 'Jonas · Codex', 14, true], ['docs-search', 'Ana · OpenCode', 6, true], ['invoice-import', 'Ben · Claude Code', 21, false]];
const CLOUDS = [['hetzner', 'Hetzner'], ['fly', 'Fly.io']];
const total = COMPUTERS.reduce((n, [, , h]) => n + h, 0);
const says = (n) => `${n === 0 ? 'Nothing is' : n === 1 ? '1 computer is' : `${n} computers are`} running. ${total} of 160 hours used this month.`;
const next = (off) => (off.size === 2 ? 'Both are paused, so nobody can start one.' : off.has(0) ? 'New computers start at Fly.io. What runs at Hetzner goes on.' : 'New computers start at Hetzner.');

export const html = `<div class="cl"><div class="aui aui--sheet"><div class="aui-body"><div class="aui-sheet__h"><b>Cloud computers</b><small>Northstar Studio · paid by the Team’s own accounts</small></div>
  ${A.group({ rows: COMPUTERS.map(([name, who, h, on]) => A.row({ g: 'monitor', title: name, sub: `${who} · ${h} h`, attrs: on ? 'data-runs' : '', right: on ? '<button type="button" class="aui-btn aui-btn--quiet" data-stop>Stop</button>' : '<span class="aui-row__meta">Stopped, files kept</span>' })) })}
  <p class="aui-note" aria-live="polite" data-says>${says(3)}</p>
  ${A.group({ title: 'Where new ones start', rows: CLOUDS.map(([g, name], i) => A.row({ g: `m:${g}`, title: name, sub: i ? 'Second' : 'First', right: `<button type="button" class="aui-btn aui-btn--quiet" data-pause="${i}" aria-pressed="false">Pause</button>` })) })}
  <p class="aui-note ed-reserve"><span aria-live="polite" data-next>${next(new Set())}</span>${reserveHTML([new Set([0]), new Set([0, 1])].map(next))}</p></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cl'), off = new Set();
  for (const b of el.querySelectorAll('[data-stop]')) b.onclick = () => {
    const row = b.closest('li'); row.removeAttribute('data-runs'); b.outerHTML = '<span class="aui-row__meta" tabindex="-1">Stopped, files kept</span>'; row.querySelector('.aui-row__meta').focus({ preventScroll: true });
    el.querySelector('[data-says]').textContent = says(el.querySelectorAll('li[data-runs]').length);
  };
  for (const b of el.querySelectorAll('[data-pause]')) b.onclick = () => {
    const i = +b.dataset.pause, paused = !off.has(i); off[paused ? 'add' : 'delete'](i); b.setAttribute('aria-pressed', String(paused)); b.textContent = paused ? 'Resume' : 'Pause';
    b.closest('li').querySelector('small').textContent = `${i ? 'Second' : 'First'}${paused ? ' · paused' : ''}`; el.querySelector('[data-next]').textContent = next(off);
  };
}
