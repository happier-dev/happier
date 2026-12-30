// No picture: a terminal from one edge of the screen to the other, and a phone on the desk in front of it. You type happier claude, the
// phone wakes up in the same session, and what you send from it arrives at the prompt. The words are Claude Code's own (version 2.1.358, as
// recorded for the command line app's tests: header, prompt, rules, tool lines, the line when it's finished, the mode line).
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { head, logo } from '../../scenes/markup.js';
import { STILL, clamp, timeline, typed } from '../../scenes/scene.js';

const CMD = 'happier claude', ASK = 'the cake photos load too slowly', MORE = 'and on my old phone?';
/** Its little figure, from the quarter blocks the terminal prints: each letter is two by two. */
const QUARTERS = { '▐': '0101', '▛': '1110', '█': '1111', '▝': '0100', '▜': '1101', '▀': '1100' };
const CRAB = `<svg class="tl__o" viewBox="0 0 18 12" preserveAspectRatio="none" aria-hidden="true"><path fill="currentColor" d="${[' ▐▛███▛█ ', '▝▜██████▀', ' ▝▝   ▝▝ '].map((row, y) => [...row].map((q, x) => [...(QUARTERS[q] ?? '')].map((on, i) => (on === '1' ? `M${x * 2 + (i % 2)} ${y * 4 + (i > 1 ? 2 : 0)}h1.04v2.04h-1.04z` : '')).join('')).join('')).join('')}"/></svg>`;
const dot = '⏺', under = '  <i class="tl__d">⎿  ';
const you = (text) => `<span class="tl__you"><i>❯</i> ${text}</span>`;
/** What the terminal shows, [the second it appears, its lines]; the prompt itself stands below them all. */
const OUT = [
  [3.1, `${you(ASK)}`], [3.8, '<i class="tl__d">  Read 3 files (ctrl+o to expand)</i>'], [4.5, `<i class="tl__g">⏺</i> <b>Update</b>(src/CakePhotos.tsx)\n${under}Added 4 lines, removed 1 line</i>`],
  [5.3, `<i class="tl__g">⏺</i> <b>Bash</b>(pnpm test photos)\n${under}9 passed</i>`], [6.1, `${dot} Each photo loads when you scroll to it, not all sixty at once.`], [6.2, '<i class="tl__d">✻ Sautéed for 1m 12s</i>'],
];
const AFTER = [[1.1, `${you(MORE)}`], [2.3, `${dot} There too. It gets the small ones first.`]];
const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const LAYERS = icon('<path d="M12 3.5 21 8l-9 4.5L3 8z"/><path d="m3 12 9 4.5 9-4.5M3 16l9 4.5 9-4.5"/>');
/** The same turn, as the app draws it. */
const APP = [[3.1, `<p class="tl-p__you">${ASK}</p>`], [3.8, `<p class="tl-p__tool">${LAYERS}<b>Read 3 files</b></p>`], [4.5, `<p class="tl-p__tool">${LAYERS}<b>Edited CakePhotos.tsx</b><em>+4 −1</em></p>`], [6.1, '<p>Each photo loads when you scroll to it, not all sixty at once.</p>']], APP_AFTER = [[0, `<p class="tl-p__you">${MORE}</p>`], [2.3, '<p>There too. It gets the small ones first.</p>']];
const rows = (list, tag, from = '') => list.map(([t, inner]) => `<${tag} data-${from}t="${t}">${inner}</${tag}>`).join('');

const phone = deviceHTML(screenOf('session-view-phone'), `<div class="tl-p"><header>${icon('<path d="M19 12H5m6-6-6 6 6 6"/>')}<i>${logo('claude')}</i><span><b>Slow cake photos</b><small>shop · studio-mac</small></span></header>
  <div class="tl-p__feed">${rows(APP, 'div')}${rows(APP_AFTER, 'div', 'a')}</div>
  <div class="tl-p__in"><p><span>${MORE}</span></p><div>${icon('<path d="M12 5v14M5 12h14"/>')}<i>${logo('claude')}</i><b>Claude</b><button type="button" aria-label="Send from the phone: ${MORE}">${icon('<path d="M12 19V5m-6 6 6-6 6 6"/>')}</button></div></div></div>`);

export const html = ({ id, more }) => `${head({ id, more, h2: 'Love your terminal? Stay&nbsp;in&nbsp;it.', p: 'Type happier claude, and the same session is on your phone.' })}
  <div class="tl"><div class="tl__w"><p class="tl__bar" aria-hidden="true"><i></i><i></i><i></i><span>shop — happier claude</span></p>
    <pre class="tl__s"><span class="tl__ps"><i>~/shop</i> <i>❯</i> <span data-cmd>${CMD}</span><u></u></span>
<span data-t="1.7" class="tl__hi">${CRAB}<span><b>Claude Code</b> <i class="tl__d">v2.1.358</i>
<i class="tl__d">Opus 5.6 · Claude Max</i>
<i class="tl__d">~/shop</i></span></span>${rows(OUT, 'span')}${rows(AFTER, 'span', 'a')}<span class="tl__c" data-t="1.7"><i class="tl__r"></i>❯ <span data-ask></span><u></u><i class="tl__r"></i><i class="tl__y">  ⏵⏵ auto mode on</i> <i class="tl__d">(shift+tab to cycle) · ← for agents</i></span></pre></div>
    <div class="tl__ph">${phone}</div></div>`;

/** The command is typed when you arrive, and Claude opens. */
const SOON = 1.5;

export function mount(el) {
  const root = el.querySelector('.tl'), cmd = el.querySelector('[data-cmd]'), ask = el.querySelector('[data-ask]'), draft = el.querySelector('.tl-p__in p'), send = el.querySelector('button'), feed = el.querySelector('.tl-p__feed'), screen = el.querySelector('.tl__s');
  const first = [...el.querySelectorAll('[data-t]')], after = [...el.querySelectorAll('[data-at]')]; let t = STILL ? 9 : SOON, sent = STILL ? -1 : 0, waits = 0;
  const show = (node, on) => { if (node.hidden === on) { node.hidden = !on; if (on) { feed.scrollTop = feed.scrollHeight; screen.scrollTop = screen.scrollHeight; } } };
  function paint() {
    const s = sent > 0 ? t - sent : -1; typed(cmd, CMD, (t - 0.4) / 0.9);
    first.forEach((n) => show(n, t >= +n.dataset.t)); after.forEach((n) => show(n, s >= +n.dataset.at));
    // The prompt: what you type, and later what your phone types for you.
    if (s < 0) typed(ask, t < 3.1 ? ASK : '', (t - 1.8) / 1); else typed(ask, s < 1.1 ? MORE : '', (s - 0.15) / 0.6);
    typed(draft, s < 0 ? MORE : '', (t - 6.6) / 0.7); root.dataset.on = t < 1.7 ? 'cmd' : 'claude'; root.toggleAttribute('data-ready', t > 7.4 && s < 0); send.disabled = t < 7.4 || s >= 0;
  }
  send.onclick = () => { sent = t; if (STILL) t += 9; paint(); };
  timeline({ el: root, frame(_, dt) {
    t += dt; if (!STILL && !sent && t > 7.4) { waits += dt; if (waits > 3.2 && !root.querySelector('.tl__ph:hover')) sent = t; }
    if (sent > 0 && t - sent > 10 && !STILL) { t = SOON; sent = waits = 0; feed.scrollTop = screen.scrollTop = 0; }
    paint();
  } });
  if (STILL) screen.scrollTop = screen.scrollHeight;
}
