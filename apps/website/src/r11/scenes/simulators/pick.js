// The app itself: a session with its Simulator tab. Start a device, take control, and use the bakery's app on it. The words and the order of the controls are the
// app's own (SimulatorViewerBar, SimulatorToolbar, simulatorPreview translations): the picker, the status, Take control, the rail beside the screen.
import { composer, head, icon } from '../../engines/aui.js';
import { deviceHTML } from '../../engines/phone.js';
import { STILL, timeline } from '../scene.js';
import { LOAF, keys, line, tell } from './parts.js';

const glyph = (d) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const HOME = glyph('<path d="M4 11.500L12 4.500l8 7V20h-5.500v-5.500h-5V20H4z"/>'), BACK = glyph('<path d="M20 12H4.500M11 5l-7 7 7 7"/>'), RECENT = glyph('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4.500H6.500a2 2 0 0 0-2 2V16"/>'), CAMERA = glyph('<path d="M3.500 8.500a2 2 0 0 1 2-2H8l1.500-2h5l1.500 2h2.500a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.500" r="3.300"/>'), RECORD = glyph('<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="3.600" fill="currentColor"/>'), REFRESH = glyph('<path d="M19.500 12a7.500 7.500 0 1 1-2.200-5.300L19.500 9M19.500 4.500V9H15"/>');
const DEVICES = [['iPhone 17 Pro', 'iOS', 'ios'], ['iPhone 17', 'iOS', 'ios'], ['Pixel 9', 'Android', 'android']];
const loaf = `<svg viewBox="-60 -66 120 70" aria-hidden="true">${LOAF}</svg>`;
const APP = `<div class="sv__app"><div class="sv__shop"><p class="sv__top"><b>Rye &amp; Co.</b><span class="sv__bag">${glyph('<path d="M5 8.500h14l-1 11.500H6zM9 8.500a3 3 0 0 1 6 0"/>')}<i class="sv__count">0</i></span></p><p class="sv__pic">${loaf}</p><p class="sv__name"><b>Sourdough</b><span>4.20</span></p><p class="sv__sub">Baked at five this morning</p><button type="button" class="sv__add">Add to basket</button></div><div class="sv__home" aria-hidden="true"><button type="button" class="sv__icon" tabindex="-1">${loaf}</button><small>Rye &amp; Co.</small></div></div>`;
const phone = (os) => deviceHTML({ ar: os === 'android' ? 1080 / 2424 : 1179 / 2556 }, APP, 'sv__dev', { os });
const rail = (cls, label, art) => `<button type="button" class="${cls}" aria-label="${label}" title="${label}">${art}</button>`;

const LIST = '<b>What’s on this computer.</b> Start one, and it boots there, not on the thing you’re holding.', BOOT = '<b>It’s starting.</b> The picture comes to wherever you are.', WATCH = '<b>You’re watching.</b> Take control, and your taps go through.', MINE = '<b>Yours now.</b> Add a loaf. It’s the real app, only without the phone.', SHOT = '<b>The picture is in your message.</b> Say what’s wrong with it, and send.';
export const html = `<div class="sv" data-at="view" data-os="ios" data-mine><div class="sv__w aui">
    <div class="sv__chat">${head({ mark: 'm:codex', title: 'A basket for the bakery', sub: 'shop · studio-mac' })}<div class="sv__feed"><p class="sv__you">Put the basket at the top right, with the number of loaves in it.</p><p class="sv__say">Done, and it’s running on the simulator. Try it: the number should go up with every loaf.</p></div><div class="sv__shot" aria-hidden="true"><i>${loaf}</i><span><b>Screenshot</b><small data-shot>iPhone 17 Pro</small></span></div>${composer({ chips: [{ g: 'm:codex', label: 'Codex' }, { g: 'shield', label: 'Ask first' }] })}</div>
    <div class="sv__sim"><div class="sv__bar"><span class="sv__g">${icon('phone', 17)}</span><p class="sv__t"><b data-name>iPhone 17 Pro</b><small data-os-name>iOS</small></p><span class="sv__st"><i></i><span data-st>Controlling</span></span><button type="button" class="sv__ctl">Release control</button><span class="sv__more">${icon('more', 18)}</span></div>
      <div class="sv__body"><div class="sv__list"><p>Choose a device</p><ul>${DEVICES.map(([name, os], i) => `<li>${icon('phone', 18)}<span><b>${name}</b><small>${os} · Stopped</small></span><button type="button" class="sv__start" data-i="${i}" aria-label="Start ${name}">Start</button></li>`).join('')}</ul></div>
        <div class="sv__view"><div class="sv__stage">${phone('ios')}</div><div class="sv__rail">${rail('sv__r-home', 'Home', HOME)}${rail('sv__r-back', 'Back', BACK)}${rail('sv__r-recent', 'Recents', RECENT)}${rail('sv__r-shot', 'Take screenshot', CAMERA)}${rail('sv__r-rec', 'Start recording', RECORD)}<hr>${rail('sv__r-fresh', 'Refresh frame', REFRESH)}</div></div></div></div></div>
  ${keys('The example', ['Choose a device', 'Light or dark'])}${line([MINE, LIST, BOOT, WATCH, SHOT])}</div>`;

export function mount(host) {
  const el = host.querySelector('.sv'), q = (s) => el.querySelector(s), stageEl = q('.sv__stage'), ctl = q('.sv__ctl'), text = q('.si-l > span'), [choose, look] = el.querySelectorAll('.si-k button');
  let held = false, count = 0, t = 0, step = 0, timer = 0;
  const say = (html) => tell(text, html, held), mine = (v) => { el.toggleAttribute('data-mine', v); ctl.textContent = v ? 'Release control' : 'Take control'; q('[data-st]').textContent = v ? 'Controlling' : 'Live'; say(v ? MINE : WATCH); };
  const tally = (v) => { count = v; stageEl.querySelector('.sv__count').textContent = v; }, page = (p) => { el.toggleAttribute('data-home', p === 'home'); el.toggleAttribute('data-recent', p === 'recent'); };
  const list = () => { clearTimeout(timer); el.dataset.at = 'list'; el.removeAttribute('data-shot-on'); el.removeAttribute('data-rec'); page(''); el.removeAttribute('data-mine'); ctl.textContent = 'Take control'; say(LIST); };
  const view = () => { el.dataset.at = 'view'; mine(false); if (held) ctl.focus({ preventScroll: true }); };
  const start = (i) => { const [name, os, kind] = DEVICES[i]; q('[data-name]').textContent = name; q('[data-shot]').textContent = name; q('[data-os-name]').textContent = os; el.dataset.os = kind; el.dataset.dev = i; stageEl.innerHTML = phone(kind); count = 0; if (STILL) { view(); return; } el.dataset.at = 'boot'; el.removeAttribute('data-mine'); ctl.textContent = 'Take control'; q('[data-st]').textContent = 'Starting'; say(BOOT); clearTimeout(timer); timer = setTimeout(view, 1300); };
  const add = () => { if (el.hasAttribute('data-mine')) { tally(count + 1); say(MINE); } else say(WATCH); }, shot = () => { el.setAttribute('data-shot-on', ''); say(SHOT); };
  const hand = (fn) => () => { held = true; fn(); };
  el.querySelectorAll('.sv__start').forEach((b) => { b.onclick = hand(() => start(+b.dataset.i)); }); ctl.onclick = hand(() => mine(!el.hasAttribute('data-mine')));
  stageEl.onclick = (e) => { held = true; if (e.target.closest('.sv__add')) add(); else if (e.target.closest('.sv__icon')) page(''); else if (el.hasAttribute('data-recent')) page(''); else if (!el.hasAttribute('data-mine')) say(WATCH); };
  choose.onclick = hand(list); look.onclick = hand(() => el.toggleAttribute('data-night'));
  q('.sv__r-home').onclick = hand(() => page('home')); q('.sv__r-back').onclick = hand(() => page('home')); q('.sv__r-recent').onclick = hand(() => page('recent')); q('.sv__r-shot').onclick = hand(shot);
  q('.sv__r-rec').onclick = hand(() => { const on = el.toggleAttribute('data-rec'), label = on ? 'Stop recording' : 'Start recording'; q('.sv__r-rec').setAttribute('aria-label', label); q('.sv__r-rec').title = label; }); q('.sv__r-fresh').onclick = hand(() => { stageEl.style.opacity = 0.4; setTimeout(() => { stageEl.style.opacity = ''; }, 160); });
  if (STILL) { tally(2); return; }
  // By itself: choose, start, take control, two loaves in the basket, a picture for the message. The first press makes it yours.
  const PLAY = [[1.6, () => start(0)], [4.2, () => mine(true)], [5.3, add], [6.1, add], [7.4, shot], [11, () => { t = 0; step = 0; list(); }]], PRESS = [[1.35, 'start'], [3.95, 'ctl'], [5.05, 'add'], [5.85, 'add'], [7.15, 'shot']];
  list(); timeline({ el, frame(_, dt) { if (held) { el.removeAttribute('data-press'); return; } t += dt; const now = PRESS.find(([s]) => t > s && t < s + 0.25); if (now) el.dataset.press = now[1]; else el.removeAttribute('data-press'); if (step < PLAY.length && t > PLAY[step][0]) PLAY[step++][1](); } });
}
