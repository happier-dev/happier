// The app is the material: ask for a page and it slides in; press a colour or switch things off and it changes under your hand.
import { onTheme } from '../../engines/runtime.ts';
import { head } from '../../scenes/markup.js';
import { STILL, dotIcon, ease, fadeUp, isDark, press, rgb, timeline, typed } from '../../scenes/scene.js';

const ASK = 'Add a page for my podcast.';
const PAGES = [['chat', 'Sessions'], ['folder', 'Projects'], ['rocket', 'Deployments', true], ['database', 'Databases', true], ['chart', 'Growth', true]]; // true: can be switched off here
const EPISODES = [['Why we rewrote the editor', '42 min'], ['A week with a hundred agents', '38 min'], ['What we learned in Lisbon', '51 min'], ['The smallest useful feature', '29 min']];
const LOOKS = [['Night', '#171614', '#211f1c', '#f2efe9', '#e58a63'], ['Paper', '#fbfaf7', '#efede7', '#1b1a17', '#b4512a'], ['Sea', '#0d2230', '#143243', '#e3f3f7', '#5fd0c5'], ['Plum', '#2a1830', '#3a2342', '#f7e9f5', '#f09ac0'], ['Moss', '#e6ecdc', '#d6dfc8', '#1d2a18', '#3f7a3c']];
const page = (icon, name, cls = '') => `<p data-page="${name}"${cls && ` class="${cls}"`}><canvas data-icon="${icon}" width="22" height="22" aria-hidden="true"></canvas>${name}</p>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Make it your app.', p: 'Ask for a page and it appears. Change how it looks. Turn off what you don’t need. No waiting for us to build it.' })}
  <div class="ya"><div class="ya__w"><div class="ya__n">${PAGES.map(([icon, name]) => page(icon, name)).join('')}${page('voice', 'Podcast', 'is-on')}</div>
      <div class="ya__p"><h3>Podcast</h3><ul>${EPISODES.map(([title, long], i) => `<li><i>${EPISODES.length - i}</i><b>${title}</b><span>${long}</span></li>`).join('')}</ul></div><p class="ya__a"><span>${ASK}</span></p></div>
    <div class="ya__o"><div role="group" aria-label="Look">${LOOKS.map(([name, back, , , accent]) => `<button type="button" class="ya__s" aria-label="${name}" aria-pressed="false" style="--b:${back};--a:${accent}"></button>`).join('')}</div>
      <div role="group" aria-label="Turn on or off">${PAGES.filter((p) => p[2]).map(([, name]) => `<button type="button" class="ya__t" role="switch" aria-checked="true"><i></i>${name}</button>`).join('')}</div></div></div>`;

export function mount(el) {
  const win = el.querySelector('.ya__w'), ask = el.querySelector('.ya__a span'), podcast = el.querySelector('[data-page="Podcast"]'), content = el.querySelector('.ya__p'), episodes = [...content.querySelectorAll('li')], icons = [...win.querySelectorAll('[data-icon]')], looks = [...el.querySelectorAll('.ya__s')], switches = [...el.querySelectorAll('.ya__t')]; let mine = false, step = 0;
  function look(i) {
    const [, back, side, text, accent] = LOOKS[i]; Object.entries({ back, side, text, accent }).forEach(([k, v]) => win.style.setProperty(`--app-${k}`, v)); press(looks, i);
    icons.forEach((c) => dotIcon(c, 22, rgb(back)[0] > 120 ? 'light' : 'dark'));
  }
  const flip = (b, on) => { b.setAttribute('aria-checked', String(on)); el.querySelector(`[data-page="${b.textContent}"]`).classList.toggle('is-gone', !on); };
  const own = () => look(isDark() ? 0 : 1); own(); onTheme(() => { if (!mine) own(); }); if (STILL) flip(switches[2], false);
  looks.forEach((b, i) => { b.onclick = () => { mine = true; look(i); }; }); switches.forEach((b) => { b.onclick = () => { mine = true; flip(b, b.getAttribute('aria-checked') !== 'true'); }; });
  timeline({ el, still: 9, frame(t) {
    typed(ask, ASK, (t + 0.2) / 1.1); podcast.classList.toggle('is-gone', t < 1.1); content.style.opacity = ease((t - 1.2) / 0.4); episodes.forEach((x, i) => fadeUp(x, ease((t - 1.35 - i * 0.12) / 0.4)));
    const now = STILL || mine || t < 3.2 ? 0 : 1 + Math.floor((t - 3.2) / 1.9); if (!now || now === step) return; // untouched, it tries every look and switches one page off and on
    step = now; const k = (now - 1) % 7; if (k < 5) look([2, 3, 4, 1, 0][k]); else flip(switches[2], k === 6);
  } });
}
