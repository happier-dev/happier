// A jar of money, and everybody holds up another number. Then Nora counts it, once, and from that moment the board, the report, the phone and
// the agent all say what she found. Change the number on your own sign and nobody else's moves.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, set, timeline } from '../scene.js';
import { agent, person, somebody } from '../teams/people.js';

const NUMBER = '$48,210', MINE = '$51,640', TOTAL = 48210;
/** Who stands left and right of the jar, from the outside in. The named ones are who reads the number at work. */
const LEFT = [[3, '$39,900'], [8, '$61,000'], [11, '$44,020'], ['ben', '$52,300', 'The forecast'], ['maya', '$46,980', 'Business board'], ['jonas', '$50,100', 'Monday report']];
const RIGHT = [['claude', '$47,300', 'Claude’s answer'], ['sam', '$49,700', 'Sam’s phone'], ['priya', MINE, 'You'], [16, '$42,600'], [22, '$55,000'], [27, '$48,900']];
const SAYS = {
  guess: '<b>How much is it?</b> Ask five people and you get five numbers.',
  count: '<b>Nora counts it once.</b> Without trials or cancelled teams.',
  ok: '<b>Everyone reads the version Nora checked.</b> MRR by month, version 3.',
  draft: `<b>Your draft says ${MINE}.</b> Everyone else still reads Nora’s version.`,
};
const ACT = { guess: 'Count it once', count: 'Count it once', ok: 'Change it', draft: 'Discard it' };
const shield = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/></svg>';
const one = ([who, guess, label = ''], i) => `<li${who === 'priya' ? ' data-you' : ''}${label ? '' : ' data-extra'} style="--r:${((hash(i, 2) - 0.5) * 9).toFixed(1)}deg"><p class="jr__s" data-guess="${guess}"><b>${NUMBER}</b>${label ? `<span>${label}</span>` : ''}</p><i></i>${who === 'claude' ? agent('claude') : person(typeof who === 'number' ? somebody(who) : who)}</li>`;
const coins = Array.from({ length: 74 }, (_, i) => { const row = Math.floor(i / 8), y = 196 - row * 15 - hash(i, 3) * 6, x = 26 + (i % 8) * 17.4 + hash(i, 4) * 8, turn = Math.round((hash(i, 5) - 0.5) * 70); return `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) rotate(${turn})"><ellipse rx="13" ry="8.4" fill="#c98a1e"/><ellipse cy="-2.4" rx="13" ry="8" fill="${['#f7c948', '#fbd766', '#f0b93a'][i % 3]}"/><ellipse cy="-2.4" rx="8" ry="4.6" fill="none" stroke="#c98a1e" stroke-width="1.6"/></g>`; }).join('');
const jar = `<svg viewBox="0 0 186 226" aria-hidden="true"><path d="M20 46c0-10 8-14 16-18h114c8 4 16 8 16 18v150c0 14-9 20-20 20H40c-11 0-20-6-20-20z" fill="#cfe9ee" opacity=".35"/><clipPath id="jr-in"><rect x="23" y="30" width="140" height="184" rx="20"/></clipPath><g clip-path="url(#jr-in)">${coins}</g><path d="M20 46c0-10 8-14 16-18h114c8 4 16 8 16 18v150c0 14-9 20-20 20H40c-11 0-20-6-20-20z" fill="none" stroke="#dff3f6" stroke-width="5" opacity=".9"/><path d="M36 56v118" stroke="#fff" stroke-width="8" stroke-linecap="round" opacity=".55"/><rect x="28" y="8" width="130" height="22" rx="7" fill="#d2553f"/><rect x="28" y="22" width="130" height="8" rx="3" fill="#a93f2d"/></svg>`;
const coin = '<svg viewBox="0 0 30 30" aria-hidden="true"><circle cx="15" cy="15" r="13" fill="#c98a1e"/><circle cx="15" cy="13.6" r="12.4" fill="#fbd766"/><circle cx="15" cy="13.6" r="8" fill="none" stroke="#c98a1e" stroke-width="2"/></svg>';

export const html = `<div class="jr" data-s="ok"><div class="jr__r"><ul class="jr__a">${LEFT.map(one).join('')}</ul>
    <div class="jr__m"><p class="jr__s jr__n"><b>${NUMBER}</b><span>${shield}Verified by Nora Vance</span></p><div>${person({ hair: 'bob', tint: 4, skin: 0, cloth: '#2f8f83', extra: 'glasses' })}<div class="jr__j">${jar}<em>${coin}${coin}${coin}${coin}</em></div></div></div>
    <ul class="jr__b">${RIGHT.map((r, i) => one(r, i + 9)).join('')}</ul></div><div class="jr__t"></div>
  <div class="jr__k"><button type="button" class="go ed-reserve"><span>${ACT.ok}</span>${reserveHTML(['Count it once', 'Discard it'])}</button></div><p class="jr__l ed-reserve"><span aria-live="polite">${SAYS.ok}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.jr'), signs = [...el.querySelectorAll('ul .jr__s')], found = el.querySelector('.jr__n b'), act = el.querySelector('.go > span'), says = el.querySelector('.jr__l > span'), you = el.querySelector('[data-you] .jr__s'); let state = '', at = 0, now = 0, held = false; const order = signs.map((s, i) => ({ s, wait: Math.abs(i - 5.5) * 0.09 })), turned = new Set();
  const write = (sign, text) => { const b = sign.querySelector('b'); if (b.textContent === text) return; b.textContent = text; if (!STILL) sign.animate([{ transform: 'rotate(var(--r)) scaleY(.05)' }, { transform: 'rotate(var(--r)) scaleY(1.08)', offset: 0.7 }, { transform: 'rotate(var(--r)) scaleY(1)' }], { duration: 340, easing: 'ease-out' }); };
  const go = (next) => { const from = state; state = el.dataset.s = next; at = now; set(act, ACT[next]); says.innerHTML = SAYS[next]; turned.clear(); if (next === 'guess') { signs.forEach((s) => write(s, s.dataset.guess)); set(found, '?'); } if (next === 'draft') write(you, MINE); if (next === 'ok') { set(found, NUMBER); if (STILL || from === 'draft') signs.forEach((s) => write(s, NUMBER)); } if (STILL && next === 'count') go('ok'); };
  el.querySelector('.go').onclick = () => { held = true; go({ guess: 'count', count: 'ok', ok: 'draft', draft: 'ok' }[state]); };
  if (STILL) { go('ok'); return; } go('guess'); at = -0.9; // she begins to count soon after you arrive
  timeline({ el, frame(t) {
    now = t; const u = t - at; if (state === 'count') { set(found, `$${Math.round(TOTAL * clamp(u / 1.3) ** 0.8).toLocaleString('en-US')}`); if (u > 1.35) go('ok'); } else if (state === 'ok') order.forEach(({ s, wait }) => { if (u > wait + 0.1 && !turned.has(s)) { turned.add(s); write(s, NUMBER); } });
    if (held) return; if (state === 'guess' && u > 1.4) go('count'); else if (state === 'ok' && u > 5.5) go('draft'); else if (state === 'draft' && u > 5) go('guess');
  } });
}
