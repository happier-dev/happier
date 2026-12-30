// The wrapped Session key itself, one dot for every byte, so nothing is out of proportion: 73 bytes for your own devices, 1,169 for somebody you
// invite, 105 for the form before. The sizes are the fixed ones of packages/protocol/src/crypto/encryptedDataKeyEnvelopeFormatV1.ts
// (ENCRYPTED_DATA_KEY_ENVELOPE_SUITES); their order is xWingBoxV1.ts and draft-connolly-cfrg-xwing-kem-11: ML-KEM first, then X25519.
import { STILL, clamp, hash, isDark, outExpo, press, run } from '../scene.js';
import { keys } from './parts.js';

const TAG = ['tag', 1, 'Which form it is'], KEY = ['key', 48, 'Your Session key, sealed, and its check'];
/** [button, bytes, the sentence, [colour, bytes, what it is, its name]…] */
export const WRAPS = [
  ['For your own devices', 'A key derived from your Account’s secret key locks it. There is no public-key exchange in it that somebody could record.', [[...TAG, 'Form 01'], ['nonce', 24, 'Different for every copy', 'Nonce'], [...KEY, 'Sealed key']]],
  ['For somebody you invite', 'X-Wing: a post-quantum exchange and a classical one, mixed into one key. For an eligible recipient.', [[...TAG, 'Form 02'], ['pq', 1088, 'The post-quantum exchange', 'ML-KEM-768'], ['ec', 32, 'The classical exchange', 'X25519'], [...KEY, 'Sealed key']]],
  ['The earlier form', 'One classical exchange. Copies sealed this way keep that protection, and Happier can still open them for you.', [[...TAG, 'Form 00'], ['ec', 32, 'The classical exchange', 'X25519'], ['nonce', 24, 'Different for every copy', 'Nonce'], [...KEY, 'Sealed key']]],
];
const total = (parts) => parts.reduce((n, [, bytes]) => n + bytes, 0), number = (n) => n.toLocaleString('en-US');
const legend = ([, words, parts], i) => `<div class="se-byt__l"${i === 1 ? '' : ' hidden'}><p><b>${number(total(parts))} bytes.</b> ${words}</p><ul>${parts.map(([hue, bytes, what, name]) => `<li data-c="${hue}"><b>${name}</b><em>${number(bytes)} ${bytes === 1 ? 'byte' : 'bytes'}</em><span>${what}</span></li>`).join('')}</ul></div>`;

export const html = `<div class="se se-byt">${keys('Whom the copy of the key is for', WRAPS.map(([name]) => name), 1)}<canvas aria-hidden="true"></canvas><div aria-live="polite">${WRAPS.map(legend).join('')}</div><p class="se-cap">One dot is one byte of the wrapped key, drawn in the order it is stored.</p></div>`;

const HUES = { dark: { tag: '#f3efe6', pq: '#f2b53a', ec: '#5fa8ff', nonce: '#7d8794', key: '#ff8f7a' }, light: { tag: '#1c1a17', pq: '#c98200', ec: '#2f6fd0', nonce: '#98a1ad', key: '#d8513b' } };
export function mount(host) {
  const el = host.querySelector('.se-byt'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], texts = [...el.querySelectorAll('.se-byt__l')];
  let at = 1, began = 0, held = false, cols = 80, cell = 13, x0 = 0;
  const choose = (i, t) => { at = i; began = t; press(buttons, i); texts.forEach((p, k) => { p.hidden = k !== i; }); };
  let clock = 0;
  const scene = {
    el, canvas, still: 9,
    layout(W, H) { cols = Math.max(1, Math.ceil(1169 / Math.floor(H / Math.sqrt((W * H) / 1190)))); cell = Math.min(W / cols, H / Math.ceil(1169 / cols)); x0 = (W - cols * cell) / 2; },
    frame(c, t) {
      clock = t; if (!STILL && !held && t - began > [3.6, 5.4, 3.6][at]) choose((at + 1) % 3, t);
      const hues = HUES[isDark() ? 'dark' : 'light'], u = STILL ? 9 : t - began; let i = 0;
      // They fall into their places row by row; then a glint runs through the exchange, from the first byte to the last.
      const all = total(WRAPS[at][2]), glint = ((u - 1) * 520) % (all + 500);
      for (const [hue, bytes] of WRAPS[at][2]) { c.fillStyle = hues[hue]; for (let k = 0; k < bytes; k++, i++) {
        const row = Math.floor(i / cols), v = outExpo((u + 0.12 - (i / all) * 0.45 - hash(i) * 0.1) / 0.4); if (v <= 0) continue;
        const near = u > 1 ? clamp(1 - Math.abs(i - glint) / 26) : 0, r = cell * (0.33 + near * 0.15) * clamp(v * 1.4), x = x0 + (i % cols + 0.5) * cell, y = (row + 0.5) * cell - (1 - v) * 40;
        c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      } }
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; choose(i, clock); scene.redraw(); }; });
  return run(scene);
}
