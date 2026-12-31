// An iceberg, as wide as the sea. On the tip sits one agent in a deckchair and says that it's nearly done. Under the water sit the helpers it called in
// itself, each at a job of its own. The water is dark until you look; then you can press any of them and see what it does.
// Its own subagents: rows of their own in Work, with their transcript, their model when the agent names it, also when they work on after the answer.
import { at, figure, stage } from '../../home/scenes/crew/parts.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { keys, line, speak } from './parts.js';

/** [where it sits, its job, its kind, its model, what it does, done?] */
const HELPERS = [
  [-236, 316, 'Find every order form', 'Explore', 'Haiku 5.5', 'Reading 31 files'], [-78, 292, 'Plan the calendar', 'Plan', 'Opus 5.5', 'Thinking it through'], [84, 300, 'Sort the photos', 'Explore', 'Haiku 5.5', '214 of 340 seen'], [244, 324, 'Test it on a phone', 'General', 'Sonnet 5.5', 'Running 12 tests'],
  [-166, 424, 'Read the old notes', 'Explore', 'Haiku 5.5', 'Back with the answer', 1], [4, 408, 'Check every price', 'General', 'Sonnet 5.5', 'Comparing two lists'], [172, 432, 'Try three layouts', 'General', 'Sonnet 5.5', 'On the second one'], [10, 516, 'Look for typos', 'Explore', 'Haiku 5.5', 'Works on after the answer'],
];
const KEYS = ['From above', 'Below the water'];
const LINES = ['<b>One agent, one answer.</b> From above it looks as if it does all of it alone.', '<b>Eight helpers of its own.</b> Press one, and you see what it’s doing.'];
const ICE = 'M-120 214L-330 262L-396 342L-322 430L-250 470L-196 548L-88 566L8 604L122 562L214 540L268 470L356 420L410 330L330 250L140 214z';
const hole = ([x, y]) => `<g transform="translate(${x} ${y})"><path d="M-58 40q-8-78 58-78t58 78z" class="brg__in"/><path d="M-58 40h116v9h-116z" class="brg__sill"/></g>`;
const fish = (k) => `<g class="brg__fish" data-k="${k}"><path d="M-26 0c12-16 34-16 46 0-12 16-34 16-46 0zM16 0l18-13v26z" fill="${['#ffb347', '#f08aa6', '#ffd34d', '#8fdcd6'][k % 4]}"/><circle cx="-14" cy="-3" r="2.600" fill="#1c2433"/></g>`;
const row = ([, , job, kind, model, does, done]) => `${mark('claude')}<span><b>${job}</b><small>${kind} · ${model}</small></span><em${done ? ' data-done' : ''}>${does}</em>`;

export const html = `<div class="brg" data-at="below">${stage('brg__st', 650, `<path d="M-1000 0h2000v214h-2000z" class="brg__sky"/><circle cx="430" cy="74" r="36" class="brg__sun"/><path d="M-1000 214v-26q90-26 190-10t170-14 160 26 120-6v30zM420 214v-18q120-34 250-14t330-18v50z" class="brg__shore"/>
    <path d="M-1000 214h2000v436h-2000z" class="brg__sea"/>${Array.from({ length: 6 }, (_, k) => fish(k)).join('')}<path d="${ICE}" class="brg__ice"/><path d="M-120 214L-60 330L-196 548M140 214L96 360L214 540M-60 330L96 360L8 604M-330 262L-60 330M330 250L96 360" class="brg__cut"/>
    ${HELPERS.map(hole).join('')}${HELPERS.map(([x, y], i) => `<g class="brg__a" transform="translate(${x} ${y + 42}) scale(.5)"><g>${figure('claude')}${i === 4 ? '<path d="M-20-190l14 14 28-32" fill="none" stroke="#7fd66b" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>' : ''}</g></g>`).join('')}
    <path d="M-1000 214h2000v436h-2000z" class="brg__dark"/>
    <path d="M-168 222L-122 150L-66 128L-30 92L60 96L92 146L150 170L196 222z" class="brg__tip"/><path d="M-66 128L-20 160L-52 222M60 96L40 170L92 222" class="brg__cut"/><path class="brg__wave" d="M-1040 218${'q20-13 40 0t40 0'.repeat(26)}v14h-2080z"/>
    <g transform="translate(-4 118)"><path d="M-52-6L36-4M-46-8l-22-62M34-4l-12 14M-34-6l-12 16" stroke="#8a5a34" stroke-width="7" stroke-linecap="round"/><path d="M-66-68L-42-8L34-6" fill="none" stroke="#e5594d" stroke-width="11" stroke-linejoin="round"/><g transform="translate(-26 6) rotate(-16) scale(.56)">${figure('claude', { legs: false })}<path d="M22-20h52M12-16h50" stroke="#2c2f45" stroke-width="16" stroke-linecap="round"/></g><path d="M52 6V-14M44-30h16l-3 18h-10z" stroke="#8a5a34" stroke-width="4" fill="#ffd34d"/></g>`,
  `<p class="brg__say" style="${at(30, 62)}">Nearly done.</p>${HELPERS.map(([x, y, job], i) => `<button type="button" class="brg__h" style="${at(x, y + 4)}" aria-label="${job}" aria-pressed="${i === 2}"></button>`).join('')}<div class="aui brg__card"><p>Work <i>${HELPERS.filter((h) => !h[6]).length} working</i></p><div class="brg__row" aria-live="polite">${row(HELPERS[2])}</div></div>`)}
  <div class="ag-f">${keys('Where you look', KEYS, 1)}${line(LINES, 1)}</div></div>`;

/** Seconds from above, then below, where one helper after the other is looked at. */
const ABOVE = 1.5, EACH = 1.9;
export function mount(host) {
  const el = host.querySelector('.brg'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], dark = q('.brg__dark'), helpers = all('.brg__a > g'), spots = all('.brg__h'), card = q('.brg__row'), says = q('.ag-s > span'), buttons = all('.ag-k button'), fishes = all('.brg__fish'), wave = q('.brg__wave');
  let below = true, on = 2, deep = STILL ? 1 : 0, s = 0, held = false, scene;
  const look = (down) => { below = down; el.dataset.at = down ? 'below' : 'above'; buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === Number(down)))); spots.forEach((b) => { b.disabled = !down; }); speak(says, LINES[Number(down)], held); };
  const pick = (i) => { on = i; spots.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); card.innerHTML = row(HELPERS[i]); };
  if (!STILL) look(false);
  scene = timeline({ el: q('.brg__st'), frame(t, dt) {
    s += dt;
    if (!held && !STILL) { const v = s % (ABOVE + EACH * 4 + 0.6), n = Math.floor((v - ABOVE) / EACH); if (v < ABOVE ? below : !below) look(v >= ABOVE); if (n >= 0 && n < 4 && on !== [2, 3, 1, 7][n]) pick([2, 3, 1, 7][n]); }
    deep = STILL ? Number(below) : lerp(deep, Number(below), 1 - Math.exp(-dt * 6)); dark.style.opacity = (0.97 * (1 - deep)).toFixed(3); el.style.setProperty('--deep', deep.toFixed(3));
    helpers.forEach((g, i) => { const busy = i === 4 ? 0.3 : 1; g.setAttribute('transform', STILL ? '' : `translate(0 ${(-Math.abs(Math.sin(t * (2.2 + hash(i) * 1.6) + i)) * 9 * busy - (i === on ? 6 : 0)).toFixed(1)}) rotate(${(Math.sin(t * 1.7 + i * 1.3) * 3 * busy).toFixed(1)})`); });
    fishes.forEach((f, i) => { const dir = i % 2 ? 1 : -1, x = ((hash(i, 2) * 2300 + t * (26 + i * 7)) % 2300) - 1150; f.setAttribute('transform', `translate(${(-dir * x).toFixed(1)} ${(270 + hash(i, 5) * 340 + Math.sin(t * 1.5 + i) * 8).toFixed(1)}) scale(${dir * (0.7 + hash(i, 7) * 0.5)} ${(0.7 + hash(i, 7) * 0.5).toFixed(2)})`); });
    wave.setAttribute('transform', STILL ? '' : `translate(${((t * 14) % 80 - 40).toFixed(1)} ${(Math.sin(t * 1.3) * 2).toFixed(1)})`);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; look(Boolean(i)); scene.redraw(); }; }); spots.forEach((b, i) => { b.onclick = () => { held = true; if (!below) look(true); pick(i); scene.redraw(); }; });
}
