// Somebody tries to explain in words what is wrong on a page, from one edge of the screen to the other. Then there is a flash: one
// instant photo comes out, develops, and says it all. Rub over the address while the picture is fresh, and it is gone from the picture.
import { mark } from '../markup.js';
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';

const WORDS = 'So there’s this button on the order page, the brown one, under the bread, not the one at the top. The words in it are too long, or the button is too short, and on my screen the last part just runs out of it on the right. But only when the window is about half as wide as normal. If you make it wider it’s fine, and if you make it narrower it’s fine too, I think. The address is above it, that part is OK. It says “Order for tomorrow”, but you can’t really read the end of it, because it’s white on white there. Do you see what I mean? It’s the second button. No, the other one.';
const STEPS = [['shoot', '<kbd>⇧</kbd><kbd>⌘</kbd><kbd>2</kbd>Take the picture'], ['blur', 'Blur the address'], ['send', 'Send it']];

const loaf = '<svg viewBox="0 0 120 62" aria-hidden="true"><path d="M8 40C8 18 28 6 60 6s52 12 52 34c0 11-8 16-18 16H26C16 56 8 51 8 40Z" fill="#c97b35"/><path d="M34 16l10 18M56 11l9 20M78 14l8 18" stroke="#f3d9ab" stroke-width="5" stroke-linecap="round"/></svg>';
export const html = `<div class="ph" data-blur data-sent>
  <p class="ph__w">${WORDS}</p>
  <figure class="ph__p" role="img" aria-label="A photo of the order page: the words Order for tomorrow run out of the button and are ringed in red, and the customer’s address is blurred."><div class="ph__i" aria-hidden="true"><b>Rye &amp; Co.</b>${loaf}<p>Pick up tomorrow, 8:00</p><p class="ph__a">maya@example.com</p><span class="ph__b">Order for tomorrow</span><svg class="ph__m" viewBox="0 0 220 90"><path d="M112 78C54 82 14 66 16 44S62 10 118 10s92 14 88 38-44 32-104 28" pathLength="1"/></svg><i class="ph__d"></i></div><figcaption aria-hidden="true">This one.</figcaption></figure>
  <p class="ph__r">${mark('claude')}<span>The words are wider than the button. I’ll let it grow with them.</span></p>
  <i class="ph__f" aria-hidden="true"></i>
  <div class="ph__k" role="group" aria-label="Capture">${STEPS.map(([id, text]) => `<button type="button" data-ph="${id}">${text}</button>`).join('')}</div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.ph'), photo = el.querySelector('.ph__p'), flash = el.querySelector('.ph__f'), ink = el.querySelector('.ph__m path'), words = el.querySelector('.ph__w'), keys = [...el.querySelectorAll('.ph__k button')];
  let used = false, shot = -9, clock = 1.7 /* the flash comes soon after you arrive */;
  const on = (name, v) => { if (el.hasAttribute(name) !== v) el.toggleAttribute(name, v); };
  /** `s` seconds after the flash. */
  const draw = (s) => {
    const out = ease(s / 0.9), dev = clamp((s - 0.5) / 2.2); flash.style.opacity = s >= 0 ? clamp(0.92 - s * 2.2) : 0; on('data-shot', s >= 0);
    photo.style.opacity = s >= 0 ? 1 : 0; photo.style.transform = `translate(-50%, ${lerp(-130, 0, out).toFixed(1)}px) rotate(${lerp(2, -3.2, out).toFixed(2)}deg)`; photo.style.setProperty('--dev', dev.toFixed(3)); ink.style.strokeDashoffset = 1 - ease((s - 2.8) / 0.8);
    words.style.setProperty('--w', s < 0 ? 1 : lerp(1, 0.16, clamp(s / 0.7)).toFixed(3));
  };
  const act = { shoot: () => { shot = clock; on('data-blur', false); on('data-sent', false); }, blur: () => { if (clock - shot > 40 || shot < 0) shot = clock - 4; on('data-blur', !el.hasAttribute('data-blur')); }, send: () => { on('data-sent', true); } };
  keys.forEach((b) => { b.onclick = () => { used = true; act[b.dataset.ph](); if (STILL) draw(9); }; });
  if (STILL) return draw(9);
  el.toggleAttribute('data-blur', false); el.toggleAttribute('data-sent', false);
  timeline({ el, frame(_, dt) {
    clock += dt; const s = clock - shot;
    if (!used) { const t = clock % 14; if (t < 2.4) { shot = 1e9; on('data-blur', false); on('data-sent', false); } else if (shot > 1e8) shot = clock; on('data-blur', t > 6.4); on('data-sent', t > 8.4); }
    draw(clock - shot > 1e8 || shot > 1e8 ? -1 : used && s < 0 ? -1 : clock - shot);
  } });
}
