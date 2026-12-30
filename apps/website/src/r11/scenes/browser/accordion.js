// The page sits in the middle of an accordion as wide as the screen. Squeeze it and the page gets as narrow as a phone, pull and it is a
// big display. At one size the button falls out; Claude picks it up, puts it back, and plays on. The knobs are the app's device sizes.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, isDark, lerp, press, run, set } from '../scene.js';
import { ICON, agentPointer, shop } from './parts.js';

const SIZES = [['Galaxy S5', 360, 640], ['Pixel 7', 412, 839], ['Galaxy Tab S4', 712, 1138], ['MacBook Air 13"', 1280, 800], ['Full HD', 1920, 1080]];
const SAYS = { play: 'The same page at five sizes, and at every size in between.', fall: '<b>At 360 pixels the button falls off.</b> Claude sees it.', back: '<b>Back where it belongs.</b> Claude checks the size again.' };
/** The tune it plays by itself: when, and which size. */
const TUNE = [[0.5, 3], [1.5, 2], [2.4, 0], [7, 1], [8.2, 2], [9.4, 4]], BAR = 11.4;
const W0 = 4;

export const html = `<div class="acn"><div class="acn__s"><canvas aria-hidden="true"></canvas><div class="acn__f"><div class="acn__z">${shop()}</div></div><p class="acn__l">${ICON.phone}<span>${SIZES[W0][1]} × ${SIZES[W0][2]}</span></p><span class="acn__b" aria-hidden="true">Order for tomorrow</span>${agentPointer}</div>
  <div class="acn__k" role="group" aria-label="Device size">${SIZES.map(([n, w, h], i) => `<button type="button" aria-pressed="${i === W0}"><b>${n}</b>${w} × ${h}</button>`).join('')}</div>
  <p class="acn__t ed-reserve"><span>${SAYS.play}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.acn'), stage = el.querySelector('.acn__s'), canvas = el.querySelector('canvas'), frame = el.querySelector('.acn__f'), inner = el.querySelector('.acn__z'), label = el.querySelector('.acn__l span'), keys = [...el.querySelectorAll('.acn__k button')], says = el.querySelector('.acn__t span'), loose = el.querySelector('.acn__b'), hand = el.querySelector('.az');
  let W = 0, H = 0, phone = false, w = SIZES[W0][1], speed = 0, goal = w, held = false, since = 0, note = 0, notes = [], broken = true, fall = null, grab = false, lastLabel = '';
  /** How wide a device is drawn, and back again. */
  const small = () => (phone ? 142 : 210), big = () => Math.min(900, W - (phone ? 108 : 420)), shown = (v) => lerp(small(), big(), clamp((v - 360) / 1560) ** 0.62), real = (px) => 360 + 1560 * clamp((px - small()) / (big() - small())) ** (1 / 0.62);
  const say = (k) => { if (says.innerHTML !== SAYS[k]) says.innerHTML = SAYS[k]; };
  const play = (i) => { goal = SIZES[i][1]; press(keys, i); for (let k = 0; k < 2; k++) notes.push({ x: W / 2 + (k ? 1 : -1) * (shown(goal) / 2 + 40 + 60 * k), t: -k * 0.25, up: 40 + 26 * k, sour: false }); };
  function drop() {
    const a = stage.getBoundingClientRect(), b = frame.querySelector('.sh__b').getBoundingClientRect(); loose.style.width = `${b.width}px`; loose.style.height = `${b.height}px`; loose.style.fontSize = getComputedStyle(frame.querySelector('.sh__b')).fontSize;
    fall = { t: 0, x: b.left - a.left, y: b.top - a.top, w: b.width, floor: H - 34 }; frame.dataset.gone = ''; loose.style.visibility = 'visible'; broken = false; say('fall'); notes.push({ x: W / 2 + 90, t: 0, up: 20, sour: true });
  }
  function moveLoose(dt) {
    fall.t += dt; const u = fall.t, down = clamp(u / 0.55), hop = Math.abs(Math.sin(clamp((u - 0.55) / 0.5) * Math.PI)) * 22 * (u > 0.55 ? 1 : 0), up = ease((u - 2.1) / 0.8), side = fall.w * 0.72 * ease(u / 0.6);
    const x = fall.x + side * (1 - up), y = lerp(fall.y + (fall.floor - fall.y) * down * down - hop, fall.y, up), turn = lerp(16 * ease(u / 0.6) + 6 * clamp((u - 0.55) / 0.4), 0, up);
    loose.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turn.toFixed(1)}deg)`;
    if (u > 1) { hand.dataset.on = ''; hand.style.transition = 'opacity .3s'; const come = ease((u - 1) / 0.9); hand.style.translate = `${(lerp(W * 0.74, x + fall.w * 0.7, come)).toFixed(1)}px ${(lerp(20, y + 12, come)).toFixed(1)}px`; }
    if (u > 2.95) { delete frame.dataset.gone; loose.style.visibility = 'hidden'; say('back'); } if (u > 3.7) { delete hand.dataset.on; fall = null; }
  }
  /** One side of the bellows between two edges, sagging a little while it moves. */
  function bellows(c, x0, x1, n, top, bottom) {
    const step = (x1 - x0) / n, tight = clamp(1 - Math.abs(step) / 62), sag = clamp(Math.abs(speed) / 2600) * 16, at = (i) => Math.sin((i / n) * Math.PI) * sag, d = 13;
    for (let i = 0; i < n; i++) for (let half = 0; half < 2; half++) {
      const a = x0 + step * (i + half / 2), b = x0 + step * (i + (half + 1) / 2), ya = half ? 0 : d, yb = half ? d : 0, s = at(i + half / 2), q = at(i + (half + 1) / 2);
      c.fillStyle = half ? `rgb(${lerp(178, 118, tight)},${lerp(34, 18, tight)},${lerp(30, 20, tight)})` : `rgb(${lerp(222, 172, tight)},${lerp(66, 40, tight)},${lerp(48, 34, tight)})`;
      c.beginPath(); c.moveTo(a, top + ya + s); c.lineTo(b, top + yb + q); c.lineTo(b, bottom - yb + q); c.lineTo(a, bottom - ya + s); c.closePath(); c.fill();
      if (!half) { c.strokeStyle = 'rgba(255,233,190,.5)'; c.lineWidth = 2; for (const f of [0.18, 0.82]) { c.beginPath(); c.moveTo(a, lerp(top + ya, bottom - ya, f) + s); c.lineTo(b, lerp(top, bottom, f) + q); c.stroke(); } }
      else { c.fillStyle = '#f1c65a'; c.beginPath(); c.arc(a, top + s + 2, 3.5, 0, TAU); c.arc(a, bottom + s - 2, 3.5, 0, TAU); c.fill(); }
    }
  }
  function box(c, x, y, bw, bh, right) {
    c.fillStyle = '#7c1717'; c.beginPath(); c.roundRect(x, y, bw, bh, 20); c.fill(); c.fillStyle = '#c62f2a'; c.beginPath(); c.roundRect(x + 6, y + 6, bw - 12, bh - 12, 15); c.fill();
    if (right) { const kw = bw * 0.5, kx = x + bw - kw - 6, n = 9, kh = (bh - 40) / n; c.fillStyle = '#fffaf0'; c.beginPath(); c.roundRect(kx, y + 20, kw, bh - 40, 6); c.fill(); c.fillStyle = '#2a1614'; for (let i = 1; i < n; i++) { c.fillRect(kx, y + 20 + i * kh - 0.7, kw, 1.4); if (i % 7 !== 3 && i % 7 !== 0) c.fillRect(kx, y + 20 + i * kh - kh * 0.28, kw * 0.6, kh * 0.56); } }
    else { c.fillStyle = '#fff3dc'; const cols = phone ? 1 : 3, r = phone ? 5 : 7.5, dx = bw / (cols + 1); for (let i = 0; i < cols; i++) for (let k = 0; k < 9; k++) { c.beginPath(); c.arc(x + dx * (i + 1), y + 34 + (k * (bh - 68)) / 8 + (i - 1) * 7, r, 0, TAU); c.fill(); } }
    if (!phone) { c.strokeStyle = '#f1c65a'; c.lineWidth = 2.5; c.beginPath(); c.roundRect(x + 13, y + 13, bw - 26, bh - 26, 10); c.stroke(); }
  }
  const scene = {
    el: stage, canvas, still: 0, threshold: 0.3,
    layout(width, height, isPhone) { W = width; H = height - 70; phone = isPhone; if (STILL) frameSize(); },
    frame(c, t, dt) {
      since += dt; if (!held) { if (note < TUNE.length && since > TUNE[note][0]) { play(TUNE[note][1]); note += 1; } if (since > BAR) { since = 0; note = 0; broken = true; say('play'); } }
      if (STILL) w = goal; else if (!grab) { speed += ((goal - w) * 46 - speed * 10.5) * dt; w += speed * dt; } else speed *= 0.9;
      const half = frameSize() / 2 + 7, top = 70 + 46, bottom = 70 + H - 56, bw = phone ? 30 : clamp(W * 0.068, 76, 124), n = phone ? 3 : Math.round(clamp(W / 190, 6, 11));
      bellows(c, bw - 4, W / 2 - half + 2, n, top + 10, bottom - 10); bellows(c, W - bw + 4, W / 2 + half - 2, n, top + 10, bottom - 10); box(c, -14, top - 12, bw + 14, bottom - top + 24, false); box(c, W - bw, top - 12, bw + 14, bottom - top + 24, true);
      if (broken && w < 385 && !STILL) drop(); if (fall) moveLoose(dt);
      c.font = '34px Georgia, serif'; c.textAlign = 'center'; notes = notes.filter((q) => { q.t += dt; if (q.t < 0) return true; const u = q.t / 1.9; c.globalAlpha = clamp(3 - u * 3); c.fillStyle = q.sour ? (isDark() ? '#ff9180' : '#b3201a') : isDark() ? '#ffd98a' : '#33200c'; c.save(); c.translate(q.x + Math.sin(q.t * 5) * 7, 70 + 40 - u * (56 + q.up)); c.rotate(q.sour ? 0.5 * Math.sin(q.t * 16) : Math.sin(q.t * 4) * 0.2); c.fillText(q.sour ? '♭' : q.up > 50 ? '♫' : '♪', 0, 0); c.restore(); c.globalAlpha = 1; return u < 1; });
    },
  };
  function frameSize() {
    const px = shown(w), z = phone ? 0.7 : 1; frame.style.width = `${px.toFixed(1)}px`; inner.style.cssText = `width:${(px / z).toFixed(1)}px;height:${(100 / z).toFixed(2)}%;transform:scale(${z})`;
    const known = SIZES.find((s) => Math.abs(s[1] - w) < 3), text = known ? `${known[1]} × ${known[2]}` : `${Math.round(w)} px`; if (text !== lastLabel) { lastLabel = text; set(label, text); } return px;
  }
  const hold = () => { held = true; if (!fall) say('play'); };
  keys.forEach((k, i) => { k.onclick = () => { hold(); play(i); if (STILL) { w = goal; scene.redraw(); } }; });
  const pull = (e) => { const a = stage.getBoundingClientRect(); w = goal = real(Math.abs(e.clientX - a.left - W / 2) * 2); press(keys, SIZES.findIndex((s) => Math.abs(s[1] - w) < 24)); if (STILL) scene.redraw(); };
  stage.addEventListener('pointerdown', (e) => { hold(); grab = true; stage.setPointerCapture(e.pointerId); pull(e); });
  stage.addEventListener('pointermove', (e) => { if (grab) pull(e); });
  for (const end of ['pointerup', 'pointercancel']) stage.addEventListener(end, () => { grab = false; });
  return run(scene);
}
