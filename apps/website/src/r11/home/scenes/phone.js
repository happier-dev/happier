// Six real screens of the phone app in one strip you can throw; the middle one is the one you are holding.
import { onTheme, theme } from '../../engines/runtime.ts';
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../../scenes/scene.js';

const SCREENS = [['home.phone-phone', 'See what needs you'], ['workflow-run.hero-phone', 'Follow every step of a workflow'], ['review.detail-phone', 'Review the code, leave your notes'], ['deployments.hero-phone', 'Watch it go live'], ['browser.session-phone', 'Keep the conversation going'], ['computer.hero-phone', 'Take over your computer']];
const src = (file, t) => `/r11/real/${file}-${t}.webp`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'The whole app. In your pocket.', p: 'Not a viewer. Start agents, review their code, ship it, even control your computer, from the phone in your hand.' })}
  <div class="po" tabindex="0" role="group" aria-label="Screens of the phone app. Use the arrow keys.">${SCREENS.map(([file, text], i) => `<img data-file="${file}" style="--i:${i}" alt="${text}" width="1179" height="2556" loading="lazy" decoding="async" draggable="false" src="${src(file, 'dark')}">`).join('')}</div>
  <p class="po__c">${SCREENS[0][1]}</p>`;

export function mount(el) {
  const box = el.querySelector('.po'), screens = [...box.querySelectorAll('img')], caption = el.querySelector('.po__c'), n = screens.length;
  const paint = (t) => screens.forEach((im) => { const s = src(im.dataset.file, t); if (im.getAttribute('src') !== s) im.src = s; }); paint(theme()); onTheme(paint);
  let at = STILL ? 0 : -0.6, to = 0, next = 3.4, drag = null;
  const width = () => screens[0].offsetWidth;
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL && !drag && t > next) { to++; next = t + 3.2; }
    if (!drag && !STILL) at = lerp(at, to, 1 - Math.exp(-dt * 6));
    const w = width(), W = box.offsetWidth;
    screens.forEach((im, i) => {
      let d = (((i - at) % n) + n) % n; if (d > n / 2) d -= n;
      const a = Math.abs(d), x = W / 2 - w / 2 + Math.sign(d) * (Math.min(1, a) * w * 1.08 + Math.max(0, a - 1) * w * 0.94), scale = 1 - 0.14 * Math.min(1, a) - 0.05 * Math.max(0, a - 1);
      im.style.transform = `translate3d(${x.toFixed(1)}px, ${(Math.min(a, 3) * 10).toFixed(1)}px, 0) scale(${scale.toFixed(4)})`; im.style.opacity = clamp(lerp(1, 0.62, Math.min(1, a)) * clamp(3 - a)); im.style.zIndex = 9 - Math.round(a);
    });
    set(caption, SCREENS[((Math.round(at) % n) + n) % n][1]); caption.style.opacity = 1 - ease(Math.abs(at - Math.round(at)) * 2.6);
  } });
  const go = (k) => { to = k; next = scene.t + 5; if (STILL) { at = to; scene.redraw(); } };
  box.onpointerdown = (e) => { drag = { x: e.clientX, at, moved: 0 }; box.setPointerCapture(e.pointerId); };
  box.onpointermove = (e) => { if (!drag) return; drag.moved = e.clientX - drag.x; at = drag.at - drag.moved / (width() * 1.05); if (STILL) scene.redraw(); };
  box.onpointerup = box.onpointercancel = (e) => {
    if (!drag) return; const d = drag; drag = null; if (Math.abs(d.moved) > 8) { go(Math.round(at - Math.sign(d.moved) * 0.25)); return; }
    const r = box.getBoundingClientRect(), off = e.clientX - r.left - r.width / 2; go(Math.round(d.at) + (Math.abs(off) < width() / 2 ? 0 : Math.sign(off))); // a press on a neighbour brings it to the middle
  };
  box.onkeydown = (e) => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (step) { e.preventDefault(); go(Math.round(to) + step); } };
}
