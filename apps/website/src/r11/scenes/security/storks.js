// The opening. A stork carries your message over the roofs, tied up in a cloth. It knows when it left and what it weighs, as whoever carries
// something always does. It can't untie it: it has no hands. The words were tied up on your phone, and your computer opens them.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { WORDS, balloon, guy, put, range, reach, show, speak, stage } from './parts.js';

const CLOTH = ['#5a78d8', '#d8654f', '#3f9b84', '#c98b2f', '#8d6bd1'];
const bundle = (hue, tag = '') => `<path d="M-13-9L0 6L15-10" fill="none" stroke="${hue}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M-33 31C-38 68 38 68 33 31C29 14 9 12 0 4C-9 12-29 14-33 31z" fill="${hue}"/><path d="M-3 9C-9 24-14 30-22 35M4 9C6 24 13 31 22 34" fill="none" stroke="#000" stroke-opacity=".18" stroke-width="3" stroke-linecap="round"/><g fill="#fff" opacity=".8"><circle cx="-15" cy="46" r="3"/><circle cx="1" cy="36" r="3"/><circle cx="16" cy="47" r="3"/><circle cx="1" cy="54" r="3"/></g>${tag ? `<path d="M2 6L34 16" stroke="#8a7a66" stroke-width="2"/><g transform="translate(34 5) rotate(5)"><path d="M0 12L10 0H160a5 5 0 0 1 5 5V21a5 5 0 0 1-5 5H10z" fill="#fff8e8"/><circle cx="12" cy="13" r="2.6" fill="#b5a68c"/><text class="se-sto__tag" x="22" y="18.5">${tag}</text></g>` : ''}`;
const wing = (main, tip) => `<path d="M-40-2C-74-46-70-122-26-160C-18-140-8-122 4-112C-12-70-14-34 2-2z" fill="${tip}"/><path d="M-26-2C-50-44-42-104-8-136C4-98 36-64 34-2z" fill="${main}"/>`;
const stork = (hue, tag) => `<g class="se-far" transform="translate(16 -8)">${wing('#cdd3da', '#33353c')}</g><path d="M-48 8L-132 26M-48 13L-128 38" stroke="#e2573a" stroke-width="5" stroke-linecap="round"/><path d="M-84 2C-60-24 30-30 60-10C48 22-30 34-84 2z" fill="#fff"/><path d="M-94 0C-78-12-52-12-36-4C-52 10-76 12-94 0z" fill="#1d1e23"/><path d="M42-6C78-8 74-40 112-40" fill="none" stroke="#fff" stroke-width="17" stroke-linecap="round"/><circle cx="116" cy="-41" r="14" fill="#fff"/><circle cx="120" cy="-44" r="2.8" fill="#17181c"/><path d="M127-50L186-32L127-33z" fill="#e2573a"/><g class="se-load" transform="translate(178 -26)">${bundle(hue, tag)}</g><g class="se-near" transform="translate(6 -8)">${wing('#fff', '#1d1e23')}</g>`;
const nest = '<path d="M-44 62h88v300h-88z" class="se-sto__c"/><path d="M-52 54h104v16H-52z" class="se-sto__c2"/><path d="M-78 30C-70 66 70 66 78 30z" fill="#7a5836"/><path d="M-84 34L-20 48M-70 26L-6 56M84 34L22 50M70 24L8 54M-52 58L40 40M58 56L-30 38" stroke="#a37c4e" stroke-width="5" stroke-linecap="round"/>';
const phone = '<g transform="rotate(-7)"><rect x="-29" y="-62" width="58" height="104" rx="11" fill="#17161a"/><rect x="-24.500" y="-57.500" width="49" height="95" rx="7" fill="#f7f4ee"/><rect x="-14" y="-46" width="32" height="13" rx="6.500" fill="#5a78d8"/><path d="M-17-22h26M-17-13h18M-17-4h23" stroke="#c9c3b7" stroke-width="4" stroke-linecap="round"/><rect x="-18" y="18" width="36" height="12" rx="6" fill="#e6e1d6"/></g>';
const laptop = '<rect x="-62" y="-52" width="124" height="84" rx="8" fill="#17161a"/><rect x="-56" y="-46" width="112" height="70" rx="4" fill="#24222a"/><path d="M-44-30h34M-44-18h60M-44-6h46" stroke="#6f6a78" stroke-width="4" stroke-linecap="round"/><path class="se-sto__on" d="M-44 8h72" stroke="#7fd6a4" stroke-width="4" stroke-linecap="round"/><path d="M-76 32H76l-8 11H-68z" fill="#d3d0ca"/>';
const house = (i) => { const x = -1560 + i * 156, h = 70 + ((i * 37) % 5) * 13, dark = i % 3; return `<g transform="translate(${x} ${430 - h})"><path d="M0 40h156v160H0z" class="se-sto__h${dark}"/><path d="M-10 42L78-22L166 42z" class="se-sto__r${dark}"/>${i % 2 ? '<path d="M62 62h12v18H62zM82 62h12v18H82z" class="se-sto__l"/>' : ''}</g>`; };
const cloud = (x, y, s) => `<g class="se-sto__cl" transform="translate(${x} ${y}) scale(${s})"><path d="M-70 20a24 24 0 0 1 14-44a36 36 0 0 1 66-10a28 28 0 0 1 50 16a20 20 0 0 1 4 38z"/></g>`;

/** The flock behind: [where it starts, height, size, speed, cloth]. Answers fly the other way. */
const FLOCK = [[-1000, 60, 0.34, 46, 1], [-540, 128, 0.4, 54, 2], [380, 34, 0.32, 44, 3], [900, 110, 0.38, 52, 4], [-180, 22, 0.24, -38, 3], [560, 170, 0.3, -48, 1], [1050, 20, 0.26, -40, 2]];
const ASK = [['What’s in it?', ''], ['', 'No idea. 112 bytes, 09:41.'], ['Can’t you have a look?', ''], ['', 'With what hands?']];

export const html = `<div class="se se-sto">${stage(450, `<g class="se-sto__sky">${range(6, (i) => cloud(-1100 + i * 440, 70 + ((i * 53) % 90), 0.8 + (i % 3) * 0.3))}</g>
  <g class="se-sto__f">${FLOCK.map((f) => `<g><g class="se-one">${stork(CLOTH[f[4]])}</g></g>`).join('')}</g>
  ${range(21, house)}
  <g class="se-sto__w"><path d="M-64 402L0 350L64 402z" class="se-sto__c2"/><path d="M-50 398h100v60H-50z" class="se-sto__h1"/><rect x="-36" y="372" width="72" height="66" rx="4" fill="#ffd98a"/><svg x="-36" y="372" width="72" height="66" viewBox="-36 372 72 66" class="se-clip">${guy('jules', -34, 374, 68)}</svg><path d="M-42 436h84v8h-84z" class="se-sto__c2"/></g>
  <g class="se-sto__n" transform="translate(-440 262)">${nest}<g transform="translate(0 -4)">${phone}</g></g>
  <g class="se-sto__n" transform="translate(440 262)">${nest}<g transform="translate(0 -2)">${laptop}</g></g>
  ${balloon('se-b--you', WORDS)}${balloon('se-b--there', WORDS)}${balloon('se-b--it', 'On it.')}
  <g class="se-sto__m">${stork(CLOTH[0], '09:41 · 112 bytes')}</g>
  ${balloon('se-b--kid', ASK[0][0])}${balloon('se-b--bird', ASK[1][1])}`)}
  <button type="button" class="se-go">Ask the stork what’s in it</button></div>`;

/** Seconds: the words are tied up, it flies, it lands, the words are out again. */
const T = { tie: 0.5, up: 1.1, down: 6.4, open: 6.9, answer: 7.9, end: 10.6 };

export function mount(host) {
  const el = host.querySelector('.se-sto'), q = (s) => el.querySelector(s), main = q('.se-sto__m'), load = main.querySelector('.se-load'), nests = [...el.querySelectorAll('.se-sto__n')], flock = [...el.querySelectorAll('.se-sto__f > g')], one = flock.map((g) => g.firstElementChild), you = q('.se-b--you'), there = q('.se-b--there'), it = q('.se-b--it'), kid = q('.se-b--kid'), bird = q('.se-b--bird'), on = q('.se-sto__on');
  const wings = [main, ...one].map((g) => [g.querySelector('.se-near'), g.querySelector('.se-far')]);
  let t0 = 0, asked = -1, now = 0, wait = 0;
  const flap = (i, t, s) => { const v = 0.2 + 0.78 * Math.sin(t * s + i); put(wings[i][0], 6, -8, 0, 1, v || 0.01); put(wings[i][1], 16, -8, 0, 1, 0.2 + 0.78 * Math.sin(t * s + i - 0.5) || 0.01); };
  const draw = (t, dt) => {
    now = t; const half = Math.min(reach(el), 1000), near = half < 330, L = near ? half - 88 : Math.min(half - 180, 620), big = near ? 0.8 : 1;
    // Asked: it stays in the middle until it has answered.
    if (asked >= 0 && t - asked > 6.4) asked = -1;
    const middle = lerp(T.up, T.down, 0.5); if (asked >= 0) { const u = t - t0 - wait; if (u >= middle - 0.05 && u <= middle + 0.4) wait += dt; }
    let u = t - t0 - wait; if (u > T.end) { t0 = t; wait = 0; u = 0; } if (STILL) u = middle;
    nests.forEach((n, i) => put(n, i ? L : -L, 262));
    const go = ease((u - T.up) / (T.down - T.up)), away = clamp((u - T.down - 0.1) / 1.6), tied = ease((u - T.tie) / 0.45), x0 = -L - 178 * big, x1 = L - 178 * big;
    const x = u < T.down ? lerp(x0, x1, go) : x1 + away * (half + 500 - x1), y = (u < T.down ? 206 - Math.sin(go * Math.PI) * 62 : 206 - away * 190) + Math.sin(t * 2.4) * 5;
    put(main, x, y, Math.sin(t * 2.4) * 1.5, big); flap(0, t, 8.4); show(main, ease(u / 0.3)); put(load, 178, -26, Math.sin(t * 2.4 + 1) * 5); show(load, u < T.down ? tied : 0);
    speak(you, WORDS, near ? 0.7 : 0); speak(there, WORDS, near ? -0.7 : 0); put(you, -L + 8, 182, 0, Math.max(0.01, 1 - tied)); put(there, L, 192, 0, Math.max(0.01, ease((u - T.open) / 0.35))); show(there, 1 - ease((u - T.end + 0.4) / 0.4)); show(on, u > T.answer ? 1 : 0);
    put(it, L - 4, 118, 0, Math.max(0.01, ease((u - T.answer) / 0.3))); show(it, u > T.answer ? 1 - ease((u - T.end + 0.4) / 0.4) : 0);
    // By itself it is asked once, as it passes the window.
    const talk = asked >= 0 ? clamp((t - asked) / 1.55, 0, 3.99) | 0 : u > 2.1 && u < 5 ? (u < 3.1 && !STILL ? 0 : 1) : -1, [a, b] = ASK[talk] || ['', ''];
    if (a) speak(kid, a); if (b) speak(bird, b); show(kid, a || (STILL && talk === 1) ? 1 : 0); show(bird, b ? 1 : 0); put(kid, 0, 366); put(bird, clamp(x + 124 * big, -half + 130, half - 130), y - 58 * big);
    flock.forEach((g, i) => { const [fx, fy, s, v] = FLOCK[i], w = 1500; put(g, ((((fx + v * t + w) % (2 * w)) + 2 * w) % (2 * w)) - w, fy + 30 + Math.sin(t * 1.3 + i * 2) * 8, 0, v < 0 ? -s : s, s); flap(i + 1, t, 9 + (i % 3)); });
  };
  timeline({ el, still: 3, frame: draw });
  q('.se-go').onclick = () => { if (STILL) { speak(bird, 'No idea. And I have no hands.'); show(bird, 1); return; } if (asked < 0) { const u = now - t0 - wait, middle = lerp(T.up, T.down, 0.5); if (u < middle - 1.2 || u > middle) { t0 = now - middle + 1.1; wait = 0; } asked = now; } };
}
