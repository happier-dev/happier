// A metro station with one campaign in every frame it has: the posters across the tracks, the side of the train that comes in, the phone
// in somebody's hand. You write the headline once and pick a picture; each frame lays them out for its own shape.
import { STILL, press, set, timeline } from '../scene.js';

const PICTURES = {
  Lemon: ['#ffd21f', '#0a6b52', '<g><circle r="46" fill="#fff6c9"/><circle r="40" fill="#ffe14a"/><g fill="#fff6c9"><path id="s" d="M0-3 11-31a34 34 0 0 0-22 0z"/><path d="M0-3 11-31a34 34 0 0 0-22 0z" transform="rotate(60)"/><path d="M0-3 11-31a34 34 0 0 0-22 0z" transform="rotate(120)"/><path d="M0-3 11-31a34 34 0 0 0-22 0z" transform="rotate(180)"/><path d="M0-3 11-31a34 34 0 0 0-22 0z" transform="rotate(240)"/><path d="M0-3 11-31a34 34 0 0 0-22 0z" transform="rotate(300)"/></g></g>'.replace(' id="s"', '')],
  Cherry: ['#ffc2d4', '#a3123c', '<g><path d="M-20 14Q-8-26 24-44Q22-10 26 18" fill="none" stroke="#2f6b3a" stroke-width="5" stroke-linecap="round"/><path d="M24-44Q48-52 50-28 30-22 24-44z" fill="#3f8f4d"/><circle cx="-22" cy="24" r="22" fill="#d3163f"/><circle cx="26" cy="26" r="22" fill="#ec2f55"/><path d="M-34 18q3-9 11-11M14 20q3-9 11-11" stroke="#fff" stroke-opacity=".8" stroke-width="4" fill="none" stroke-linecap="round"/></g>'],
  Mint: ['#bff0d4', '#0c4a5e', '<g><path d="M0 46V-6" stroke="#17714d" stroke-width="5" stroke-linecap="round"/><path d="M0 6C-44 10-52-14-50-34-18-38 0-24 0 6z" fill="#23a06b"/><path d="M0-4C44 0 50-26 46-48 16-48 0-32 0-4z" fill="#37c587"/><path d="M0 34C-30 40-40 22-40 10-14 6 0 16 0 34zM0 28C30 32 38 14 36 2 12 0 0 10 0 28z" fill="#1c8559"/></g>'],
};
const art = () => Object.entries(PICTURES).map(([n, p]) => `<svg data-art="${n}" viewBox="-54 -54 108 108">${p[2]}</svg>`).join('');
const FIRST = 'Squeeze the day';
/** One frame. The class says its shape; everything inside is measured in the frame's own size (container units). */
const ad = (shape) => `<div class="ad ad--${shape}"><b data-head>${FIRST}</b><span class="ad__a">${art()}</span><i>Lemonade, cold until May</i></div>`;
const WALL = [['tall', 'Story and Reel', '1080 × 1920'], ['land', 'X and LinkedIn', '1600 × 900'], ['port', 'Instagram portrait', '1080 × 1350'], ['card', 'Link card', '1200 × 630'], ['sq', 'Square slide', '1080 × 1080'], ['land', 'Video cover', '1280 × 720'], ['tall', 'Story and Reel', '1080 × 1920']];
/** Somebody waiting, from behind: height, coat, hair, trousers, and what they carry. */
const person = (h, coat, hair, legs, more = '') => `<svg class="mt__m" viewBox="0 0 80 210" style="height:${h}px" aria-hidden="true"><path d="M22 128h36l-3 76H43l-3-58-3 58H25z" fill="${legs}"/><path d="M40 46c24 0 28 18 28 42v50H12V88c0-24 4-42 28-42z" fill="${coat}"/><circle cx="40" cy="28" r="20" fill="#e6a988"/>${hair}${more}</svg>`;
const HAIR = { short: (c) => `<path d="M19 30a21 21 0 1 1 42 0q-4 12-21 12T19 30z" fill="${c}"/>`, long: (c) => `<path d="M18 30a22 22 0 1 1 44 0v34H18z" fill="${c}"/>`, bun: (c) => `<circle cx="40" cy="5" r="9" fill="${c}"/><path d="M19 30a21 21 0 1 1 42 0q-4 12-21 12T19 30z" fill="${c}"/>`, hat: (c) => `<path d="M20 26a20 20 0 0 1 40 0v6H20z" fill="${c}"/><circle cx="40" cy="4" r="6" fill="#fff"/>` };
const CROWD = [[-40, person(150, '#2f4bd8', HAIR.short('#2b1712'), '#1b2340')], [-31, person(136, '#ff7a4d', HAIR.bun('#6b3a1e'), '#40211a', '<path d="M8 92h20v44H8z" fill="#ffd84a"/>')], [-12, person(154, '#f1ece2', HAIR.long('#111'), '#5a4a3a')], [27, person(108, '#ffd84a', HAIR.hat('#d9486e'), '#2f4bd8')], [32, person(152, '#1f8a70', HAIR.long('#c26b2e'), '#16382f')], [43, person(146, '#8145d6', HAIR.short('#ddd'), '#241340')]];

export const html = `<div class="mt" data-pic="Lemon" style="--bg:${PICTURES.Lemon[0]};--fg-ad:${PICTURES.Lemon[1]};--len:${FIRST.length};--long:7">
  <div class="mt__in" aria-hidden="true">
    <div class="mt__lamps"></div>
    <div class="mt__wall">${WALL.map(([shape, name, px], i) => `<figure class="mt__f mt__f--${shape}" data-n="${i}">${ad(shape)}<figcaption><b>${name}</b>${px}</figcaption></figure>`).join('')}</div>
    <div class="mt__track"></div>
    <div class="mt__train"><div class="mt__body"><i class="mt__nose"></i>${[0, 1, 2].map(() => `<span class="mt__win"></span><span class="mt__door"></span><span class="mt__win"></span>`).join('')}<div class="mt__strip">${ad('strip')}</div><i class="mt__nose mt__nose--b"></i></div></div>
    <div class="mt__edge"></div>
    ${CROWD.map(([x, m]) => `<span class="mt__p" style="--x:${x}">${m}</span>`).join('')}
    <span class="mt__hand"><span>${ad('tall')}</span></span>
  </div>
  <div class="mt__k"><label><span>Headline</span><input type="text" value="${FIRST}" maxlength="26" spellcheck="false" autocomplete="off"></label><div role="group" aria-label="Picture">${Object.entries(PICTURES).map(([n, p], i) => `<button type="button" aria-pressed="${!i}" aria-label="${n}" title="${n}"><svg viewBox="-54 -54 108 108" aria-hidden="true">${p[2]}</svg></button>`).join('')}</div></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.mt'), heads = [...el.querySelectorAll('[data-head]')], input = el.querySelector('input'), buttons = [...el.querySelectorAll('.mt__k button')], train = el.querySelector('.mt__train');
  let used = false, step = 0, next = 0.3;
  const write = (text) => { const s = text.trim() || 'Your headline'; heads.forEach((h) => set(h, s)); el.style.setProperty('--len', String(s.length)); el.style.setProperty('--long', String(Math.max(...s.split(/\s+/).map((w) => w.length), 5))); };
  const pick = (i) => { const [name, p] = Object.entries(PICTURES)[i]; el.dataset.pic = name; el.style.setProperty('--bg', p[0]); el.style.setProperty('--fg-ad', p[1]); press(buttons, i); };
  input.addEventListener('input', () => { used = true; write(input.value); });
  buttons.forEach((b, i) => { b.onclick = () => { used = true; pick(i); }; });
  // By itself: another headline and another picture, everywhere at once; and now and then a train.
  const PLAY = [['Cherry season', 1], ['Mint condition', 2], [FIRST, 0]];
  timeline({ el, frame(t) {
    if (STILL) return;
    if (!used && t > next) { const [text, i] = PLAY[step++ % 3]; input.value = text; write(text); pick(i); next = t + 3.2; }
    const k = ((t + 4) % 15) - 5; train.style.transform = `translateX(${(k < 0 ? 130 : k < 1.6 ? 130 * (1 - k / 1.6) ** 3 : k < 5 ? 0 : k < 6.8 ? -130 * ((k - 5) / 1.8) ** 3 : -130).toFixed(2)}vw)`; train.style.visibility = k < 0 || k > 6.8 ? 'hidden' : 'visible';
  } });
}
