// The sentence is the picture. Under it, somebody's own shop: the pointer does each step and stops before anything goes live.
import { cursor, head } from '../../scenes/markup.js';
import { STILL, clamp, colour, ease, lerp, run, set } from '../../scenes/scene.js';

const WORDS = 'Put the winter jacket on sale, twenty percent off. Show me before it goes live.'.split(' ');
const T = { said: 4.4, find: 5.2, off: 6.7, price: 8.3, ask: 9.8, end: 17 };
const ASK = ['Ready to go live', 'Say yes, or tap.'];
const JACKET = '<svg viewBox="0 0 200 200"><path d="M70 34 44 48 26 112l22 8 8-22v72h88V98l8 22 22-8-18-64-26-14-16 14H86z" fill="var(--jacket)"/><path d="M100 48v122M66 118h22M112 118h22" stroke="rgba(0,0,0,.35)" stroke-width="3" fill="none"/><path d="M84 34q16 22 32 0" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="4"/></svg>';

export const html = ({ id, more, hostedVoice }) => `${head({ id, h2: 'Say it. Watch it happen.' })}
  <p class="vo__q">${WORDS.map((w, i) => `<span>${i ? '' : '“'}${w}${i === WORDS.length - 1 ? '”' : ' '}</span>`).join('')}</p><canvas class="vo__w" aria-hidden="true"></canvas>
  <div class="vo card"><header><i></i><i></i><i></i><b>Your shop</b></header>
    <div class="vo__g"><div class="vo__pic is-on" aria-hidden="true">${JACKET}<em>−20%</em></div>
      <div class="vo__f"><h3>Winter jacket</h3><p>Price<span class="vo__p"><s>€180</s><b>€144</b></span></p><p>Discount<span class="vo__d">20%</span></p><span class="vo__b">Publish</span></div></div>
    <div class="vo__a is-on"><p><b>${ASK[0]}</b><span>${ASK[1]}</span></p><button type="button" data-no>Not yet</button><button type="button" class="act" data-yes>Yes, publish</button></div>
    <span class="vo__me" aria-hidden="true">${cursor()}<em>Happier</em></span></div>
  <p class="fn__f">Works in your own apps, on your own computer. ${hostedVoice ? 'Talk with any model you like, or with Happier Voice.' : 'Talk with your own agent, your own keys or a local model.'}</p><p class="sc__more">${more}</p>`;

export function mount(el) {
  const words = [...el.querySelectorAll('.vo__q span')], canvas = el.querySelector('.vo__w'), shop = el.querySelector('.vo'), pointer = el.querySelector('.vo__me'), price = el.querySelector('.vo__p b'), was = el.querySelector('.vo__p s'), discount = el.querySelector('.vo__d');
  const picture = el.querySelector('.vo__pic'), publish = el.querySelector('.vo__b'), ask = el.querySelector('.vo__a'), [title, line] = ask.querySelector('p').children;
  let W, H, stops, pos = null, sent = false, doneAt = 0;
  function answer(yes) { if (sent) return; sent = true; set(title, yes ? 'It’s live' : 'Nothing published'); set(line, yes ? 'It waited for your yes.' : 'The draft is saved.'); shop.classList.add('is-done'); if (STILL) scene.redraw(); }
  ask.querySelector('[data-yes]').onclick = () => answer(true); ask.querySelector('[data-no]').onclick = () => answer(false);
  function again() { scene.restart(); sent = false; doneAt = 0; pos = null; shop.classList.remove('is-done'); set(title, ASK[0]); set(line, ASK[1]); }
  const scene = {
    el, canvas, still: 11.5,
    layout(w, h) {
      W = w; H = h; const box = shop.getBoundingClientRect(), centre = (n, k = 0.6) => { const r = n.getBoundingClientRect(); return [r.left - box.left + r.width * k, r.top - box.top + r.height * k]; };
      stops = { start: [box.width * 0.9, box.height * 0.9], discount: centre(discount), publish: centre(publish, 0.7) };
    },
    frame(c, t, dt) {
      if ((!STILL && !sent && t > T.end) || (doneAt && t > doneAt + 3.4)) { again(); return; }
      if (sent && !doneAt && !STILL) doneAt = t;
      const talking = !STILL && t > 0.3 && t < T.said, said = ((t - 0.5) / (T.said - 0.9)) * words.length; words.forEach((w, i) => { w.style.opacity = lerp(0.16, 1, clamp(said - i)); });
      c.fillStyle = colour('claude'); const n = Math.min(64, Math.floor(W / 9));
      for (let i = 0; i < n; i++) {
        const u = (i / (n - 1)) * 2 - 1, env = (1 - u * u) ** 1.4, v = STILL ? 0.25 : talking ? 0.25 + 0.75 * Math.abs(Math.sin(t * 5.1 + i * 0.7) * Math.sin(t * 3.3 - i * 0.31)) : 0.06 + 0.04 * Math.sin(t * 2 + i * 0.3), h = Math.max(3, env * v * H);
        c.globalAlpha = 0.35 + 0.65 * env; c.beginPath(); c.roundRect(W / 2 + (i - (n - 1) / 2) * 9 - 2, H / 2 - h / 2, 4, h, 2); c.fill();
      }
      c.globalAlpha = 1;
      const goal = t < T.find ? stops.start : t < T.price ? stops.discount : stops.publish; pos = !pos || STILL ? [...goal] : pos.map((v, i) => lerp(v, goal[i], 1 - Math.exp(-dt * 5)));
      pointer.style.transform = `translate(${pos[0].toFixed(1)}px, ${pos[1].toFixed(1)}px)`; pointer.style.opacity = sent ? 0 : ease((t - T.find + 0.5) / 0.4);
      const chosen = t > T.off, priced = t > T.off + 0.5, asking = t > T.ask;
      set(discount, chosen ? '20%' : 'None'); set(price, priced ? '€144' : '€180'); set(was, priced ? '€180' : ''); discount.classList.toggle('is-on', chosen && t < T.price); picture.classList.toggle('is-on', priced);
      publish.classList.toggle('is-wait', asking); ask.classList.toggle('is-on', asking); ask.inert = !asking || sent;
    },
  };
  return run(scene);
}
