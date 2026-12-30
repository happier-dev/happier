// Reading at arm's length. With small letters the arm has to be as long as the page is wide; make them larger, and it may rest.
// The nine steps are the App's own (settings, Appearance, Text size). Everybody over forty has met this arm.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, lerp, timeline } from '../scene.js';

const SIZES = [['Extra extra small', 9], ['Extra small', 10.5], ['Small', 12], ['Default', 14], ['Large', 16.5], ['Extra large', 19.5], ['Extra extra large', 23], ['Huge', 27], ['Giant', 32]];
export const html = `<div class="am"><div class="am__s"><svg class="am__a" aria-hidden="true"><path class="am__sk"/><path class="am__sl"/></svg>
  <svg class="am__f" viewBox="0 0 220 300" aria-hidden="true"><path d="M-40 300c0-60 40-84 96-88l62 0c30 6 44 40 44 88z" fill="var(--shirt)"/><path d="M56 160h60v70q-30 26-60 0z" fill="var(--skin-2)"/><path d="M34 98c0-60 38-78 78-78 44 0 60 30 60 62 0 10 16 28 18 34 1 5-12 6-13 8-3 6 1 12-1 18-3 6-2 8-1 14 2 22-26 26-52 22-52-4-89-24-89-80z" fill="var(--skin)"/><path d="M28 120C10 40 70 4 116 10c36 4 52 22 54 44-34 6-60-2-76-14 2 26-14 40-20 62-4 16 2 30-6 40-20 0-36-6-40-22z" fill="var(--hair)"/><path d="M76 112c-12-10-24 0-20 14 3 12 16 16 22 8z" fill="var(--skin-2)"/>
    <g class="am__eye"><path class="open" d="M146 88a5.5 7 0 1 0 .1 0z"/><path class="shut" d="M136 94q10 5 20-2M138 100l-7 4M158 86l8-4"/></g><path class="am__brow" d="M132 74q14-9 28-1"/><path class="am__mo" d="M152 152q12 4 22-2"/><g class="am__gl" fill="none" stroke="#2a2522" stroke-width="5"><path d="M112 40l-44 10"/><rect x="112" y="24" width="44" height="28" rx="12" fill="rgba(255,255,255,.4)"/></g></svg>
  <div class="am__p"><i></i><div class="am__x"><small>Checkout</small><p>All tests pass.</p><p>Shall I merge it?</p><div><b>Yes</b><b>No</b></div></div><u aria-hidden="true"></u></div></div>
  <div class="am__k"><span aria-hidden="true">A</span><input type="range" min="0" max="8" step="1" value="6" aria-label="Text size" aria-valuetext="Extra extra large"><span aria-hidden="true">A</span></div>
  <p class="am__t ed-reserve"><span>${SIZES[6][0]}</span>${reserveHTML(SIZES.map((s) => s[0]))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.am'), stage = el.querySelector('.am__s'), svg = el.querySelector('.am__a'), sleeve = svg.querySelector('.am__sl'), skin = svg.querySelector('.am__sk'), phone = el.querySelector('.am__p'), slider = el.querySelector('input'), text = el.querySelector('.am__t > span');
  let W = 0, H = 0, at = STILL ? 6 : 0, now = at, held = false, wide = 230;
  const fit = () => { W = stage.clientWidth; H = stage.clientHeight; svg.setAttribute('viewBox', `0 0 ${W} ${H}`); wide = phone.offsetWidth; draw(); };
  const draw = () => {
    const k = 1 - now / 8, small = W < 820, x0 = small ? 26 : W * 0.5 - Math.min(W * 0.44, 760) + 120, y0 = H - (small ? 54 : 70), far = W - wide - (small ? 10 : Math.max(24, W * 0.05)), near = x0 + (small ? 78 : 190), px = lerp(near, far, k ** 0.85), py = H * 0.5 - phone.offsetHeight * 0.5 + (small ? -30 : -6);
    phone.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) rotate(${lerp(-3, 4, k).toFixed(2)}deg)`;
    const hx = px + 12, hy = py + phone.offsetHeight * 0.66, bend = lerp(small ? 60 : 120, 10, k), mx = (x0 + hx) / 2, my = (y0 + hy) / 2 + bend, thick = small ? 30 : 46, cut = 0.42;
    sleeve.setAttribute('stroke-width', thick + 12); skin.setAttribute('stroke-width', thick - 8);
    skin.setAttribute('d', `M${x0} ${y0}Q${mx} ${my} ${hx} ${hy}`); const q = (t) => [(1 - t) ** 2 * x0 + 2 * t * (1 - t) * mx + t * t * hx, (1 - t) ** 2 * y0 + 2 * t * (1 - t) * my + t * t * hy], e = q(cut);
    sleeve.setAttribute('d', `M${x0} ${y0}Q${lerp(x0, mx, cut)} ${lerp(y0, my, cut)} ${e[0]} ${e[1]}`);
    stage.style.setProperty('--type', `${lerp(SIZES[Math.floor(now)][1], SIZES[Math.min(8, Math.ceil(now))][1], now % 1).toFixed(2)}px`); el.toggleAttribute('data-ok', now > 4.4);
  };
  const set = (n) => { at = clamp(n, 0, 8); slider.value = String(Math.round(at)); slider.setAttribute('aria-valuetext', SIZES[Math.round(at)][0]); text.textContent = SIZES[Math.round(at)][0]; };
  slider.addEventListener('input', () => { held = true; set(+slider.value); if (STILL) { now = at; draw(); } });
  set(at); new ResizeObserver(fit).observe(stage); fit(); if (STILL) return;
  timeline({ el, len: 12.6, frame(t, dt) { if (!held) { const n = t < 0.3 ? 0 : t < 7.6 ? Math.min(7, Math.floor((t - 0.3) / 0.6) + 1) : Math.max(0, 7 - Math.floor((t - 7.6) / 0.4)); if (n !== at) set(n); } const was = now; now += (at - now) * Math.min(1, dt * 7); if (Math.abs(now - was) > 0.0005) draw(); } });
}
