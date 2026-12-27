// Your words cross our server as noise and come out readable on your phone.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, hash, ink, isDark, run } from '../../scenes/scene.js';

const LINES = ['const total = cart.items.reduce(sum, 0)   ', 'Move the login to the new Home, but keep the old one for a week.   ', 'if (!session) return redirect("/sign-in")   ', 'The customer list is in customers.csv. Don’t share it.   ', 'await payments.refund(order.id)   ', 'What did we decide about the pricing page?   ', 'export const secret = await vault.read("stripe")   '];
const NOISE = '#%&*+=?/<>{}[]$@01x7Kq9ZvRw3mB', FONT = '"JetBrains Mono", monospace';

export const html = ({ id, more }) => `${head({ id, more, h2: 'We can’t read your code. By design.', p: 'With end-to-end encryption, your sessions are locked on your computer and opened on your devices. In between, our server only carries noise.' })}
  <div class="pv"><canvas class="sc__c" aria-hidden="true"></canvas><span>Your computer</span><span class="pv__m">Our server</span><span>Your phone</span></div>`;

export function mount(el) {
  const canvas = el.querySelector('canvas'); let W, H, small, size, step;
  return run({
    el, canvas, still: 12,
    async layout(w, h, phone) { W = w; H = h; small = phone; size = small ? 13 : 19; await document.fonts.load(`400 ${size}px ${FONT}`); const c = canvas.getContext('2d'); c.font = `400 ${size}px ${FONT}`; step = c.measureText('0').width; },
    frame(c, t) {
      const a = W * 0.33, b = W * 0.67, top = 24, gap = (H - top - 60) / (LINES.length - 1), cols = Math.ceil(W / step) + 2, side = W * 0.08;
      c.font = `400 ${size}px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'center'; c.fillStyle = ink(isDark() ? 0.035 : 0.03); c.beginPath(); c.roundRect(a, 0, b - a, H - 34, 24); c.fill();
      LINES.forEach((line, r) => {
        const y = top + r * gap, moved = t * (small ? 22 : 34) * (0.8 + hash(r, 9) * 0.5) + hash(r, 3) * 900, whole = Math.floor(moved / step), rest = moved - whole * step;
        for (let i = -1; i < cols; i++) {
          const x = i * step + rest, id = i - whole, char = line[((id % line.length) + line.length) % line.length], edge = Math.min(1, x / side, (W - x) / side); if (char === ' ' || edge <= 0) continue;
          const j = (hash(id, r) - 0.5) * W * 0.05, sealed = clamp((x - a + j) / 26) * clamp((b - x + j) / 26) > 0.5; // each letter turns at its own moment
          c.globalAlpha = sealed ? edge * 0.42 : edge; c.fillStyle = ink(sealed ? 0.8 : 0.92); c.fillText(sealed ? NOISE[Math.floor(hash(id * 3 + Math.floor((STILL ? 12 : t) * 6 + hash(id, 5) * 9), r) * NOISE.length)] : char, x, y);
        }
      });
      c.globalAlpha = 1;
    },
  });
}
