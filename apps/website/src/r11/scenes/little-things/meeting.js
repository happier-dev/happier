// "Can everybody see my screen?" A meeting room from the back row. While there are clients' names on the wall, every head leans towards them.
// Hide the names, and there is nothing to see: the heads sink back. The window is the App's list, and both switches are the App's own.
import { icon, mark, spin } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, timeline } from '../scene.js';

const row = (m, title, end = '', cls = '') => `<li${cls ? ` class="${cls}"` : ''}>${mark(m, 16)}<span>${title}</span>${end}</li>`;
const LINES = ['Can everybody see my screen?', 'Accounts covered. Two private sessions still on the wall.', 'Private sessions gone. Whose addresses are those?', 'Nothing to see. The meeting may begin.'];
/** Two rows of heads from behind, from edge to edge. */
const heads = (n, back) => Array.from({ length: n }, (_, i) => { const w = 0.86 + hash(i, back) * 0.3, tone = 1 + Math.floor(hash(i, back + 3) * 4), hair = hash(i, back + 6); return `<g class="mt__h" data-tone="${tone}" style="--i:${i};--late:${(hash(i, back + 8) * 0.35).toFixed(2)}s;--side:${i < n / 2 ? 1 : -1}" transform="translate(${((i + 0.5) * 1920 / n + (back ? 44 : 0)).toFixed(0)} ${back ? 118 : 176}) scale(${(w * (back ? 0.82 : 1)).toFixed(2)})"><g><path d="M-78 190c0-74 34-96 78-96s78 22 78 96z"/><path class="n" d="M-17 62h34v44h-34z"/><ellipse class="n" cx="0" cy="26" rx="37" ry="44"/>${hair > 0.62 ? '<path class="r" d="M-42 40C-54-34 54-34 42 40 50 86 30 74 0 74S-50 86-42 40z"/><circle class="r" cx="0" cy="-30" r="17"/>' : hair > 0.28 ? '<path class="r" d="M-40 40C-50-36 50-36 40 40 30 62-30 62-40 40z"/>' : '<path class="r" d="M-39 38c-3-14 1-26 6-26 8 26 58 26 66 0 5 0 9 12 6 26C30 62-30 62-39 38z"/>'}</g></g>`; }).join('');

export const html = `<div class="mt"><div class="mt__wall"><div class="aui mt__w">
  <div class="mt__bar"><i></i><b>My work</b>${icon('search', 16)}</div>
  <ul class="mt__u" aria-label="Accounts"><li>${mark('claude', 16)}<span>Claude</span><em data-plain="maya@halden-foods.example" data-hid="ma•••@h•••.example">maya@halden-foods.example</em></li><li>${mark('codex', 16)}<span>Codex</span><em data-plain="studio@rye.example.com" data-hid="st•••@r•••.com">studio@rye.example.com</em></li></ul>
  <ul class="mt__l"><li class="mt__c">Working</li>${row('claude', 'Make webhook retries idempotent', spin)}<li class="mt__c">Sessions</li>${row('codex', 'Halden Foods: the unpaid invoices', '<small>12m</small>', 'mt__priv')}${row('claude', 'Dark mode for the billing page', '<small>42m</small>')}${row('claude', 'Brightwater: answer their lawyer', '<small>2h</small>', 'mt__priv')}${row('opencode', 'Release notes for 1.8', '<small>1d</small>')}</ul>
</div></div>
  <svg class="mt__a" viewBox="0 0 1920 300" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g class="mt__back">${heads(13, 1)}</g><g>${heads(11, 0)}</g></svg><q class="mt__q" aria-hidden="true">Halden is a client?</q>
  <div class="mt__k"><button type="button" role="switch" aria-checked="false">${icon('eye', 17)}Hide account emails and IDs</button><button type="button" role="switch" aria-checked="false">${icon('tag', 17)}Hide private sessions</button></div>
  <p class="mt__t ed-reserve"><span aria-live="polite">${LINES[0]}</span>${reserveHTML(LINES)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mt'), keys = [...el.querySelectorAll('.mt__k button')], text = el.querySelector('.mt__t > span'), whisper = el.querySelector('.mt__q'), mails = [...el.querySelectorAll('.mt__u em')];
  const on = [false, false]; let held = false, step = -1;
  const show = () => {
    keys.forEach((k, i) => k.setAttribute('aria-checked', String(on[i]))); el.toggleAttribute('data-mail', on[0]); el.toggleAttribute('data-tags', on[1]); el.dataset.lean = String(2 - on[0] - on[1]);
    mails.forEach((m) => { m.textContent = on[0] ? m.dataset.hid : m.dataset.plain; }); text.textContent = LINES[on[0] + on[1] * 2]; whisper.textContent = on[1] ? (on[0] ? 'Is there any coffee?' : 'Whose address is that?') : 'Halden is a client?';
  };
  keys.forEach((k, i) => { k.onclick = () => { held = true; on[i] = !on[i]; show(); }; });
  if (STILL) on.fill(true); show(); if (STILL) return;
  timeline({ el, len: 11, frame(t) { if (held) return; const n = t < 2.6 ? 0 : t < 5.2 ? 1 : 2; if (n !== step) { step = n; on[1] = n > 0; on[0] = n > 1; show(); } } });
}
