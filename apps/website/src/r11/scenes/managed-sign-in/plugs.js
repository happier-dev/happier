// One wall socket that takes every plug. Each sign-in your company may already have hangs there on its own cable. Plug one in, and the
// small lamp beside the socket tests it, for you alone. Only the switch turns the light on for everybody, from one side of the wall to the
// other.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import * as A from '../../engines/aui.js';

const PLUGS = [
  { mark: 'okta', name: 'Okta', c: '#3f59e4', pins: 'M-9 0v13M9 0v13' }, { mark: 'azure', name: 'Entra ID', c: '#1f7fd1', pins: 'M-10 0v10M10 0v10M0 0v15' }, { mark: 'auth0', name: 'Auth0', c: '#d9532c', pins: 'M-11 0l3 12M11 0l-3 12' },
  { mark: 'keycloak', name: 'Keycloak', c: '#4d5b6b', pins: 'M-9 0v12M9 0v12M0 2v6' }, { mark: 'workos', name: 'SAML, with WorkOS', c: '#6a5be2', pins: 'M-12 0v12M0 0v12M12 0v12' }, { mark: 'github', name: 'GitHub', c: '#24292f', pins: 'M-7 0v14M7 0v14' }, { icon: true, name: 'A certificate', c: '#2f8a63', pins: 'M0 0v14M-10 0v8M10 0v8' },
];
const N = PLUGS.length, GAP = 172, HANG = 128, SOCKET = 300, x0 = (i) => (i - (N - 1) / 2) * GAP, hang = (i) => (i === (N - 1) / 2 ? 48 : HANG + (i % 2) * 26);
const CARD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="11" r="2"/><path d="M5.5 16c.6-2 5.4-2 6 0M14.5 10h4M14.5 14h3"/></svg>';
const plug = (p, i) => `<button type="button" class="mi-plug__p" data-i="${i}" style="--c:${p.c};transform:translate(${x0(i)}px, ${hang(i)}px)" aria-label="Plug in ${p.name}"><svg viewBox="-34 -14 68 112" aria-hidden="true"><path d="M-6-12h12V6H-6z" fill="${p.c}"/><path d="M-6-7H6M-6-2H6" stroke="#fff" stroke-width="2" opacity=".35"/><path d="M-30 18C-30 6-20 4-10 4h20c10 0 20 2 20 14v40c0 12-6 18-14 18h-32c-8 0-14-6-14-18z" fill="${p.c}"/><path d="M-30 18C-30 6-20 4-10 4H0v72h-16c-8 0-14-6-14-18z" fill="#fff" opacity=".12"/><g transform="translate(0 77)"><path d="${p.pins}" stroke="#e8c67c" stroke-width="5" stroke-linecap="round"/></g></svg><i>${p.icon ? CARD : A.mark(p.mark, 34)}</i><b>${p.name}</b></button>`;
const test = (p) => `${p.name}: the test recognised you. Nothing has changed for anyone else.`, on = (p) => (p.icon ? 'A certificate signs people in. They open Happier, and they are in.' : `${p.name.replace('SAML, with WorkOS', 'WorkOS')} signs everybody in. Nobody gets a second password.`);
const BULBS = 34;

export const html = `<div class="mi mi-plug" data-s="on" data-at="0"><div class="mi-plug__s"><ol class="mi-plug__g" aria-hidden="true">${Array.from({ length: BULBS }, (_, i) => `<li style="--d:${Math.abs(i - (BULBS - 1) / 2)};--y:${(Math.abs(Math.sin((i + 0.5) * 0.52)) * 20).toFixed(1)}px"></li>`).join('')}</ol>
    <div class="mi-plug__w"><svg class="mi-plug__c" viewBox="-900 0 1800 420" aria-hidden="true">${PLUGS.map((p, i) => `<path data-c="${i}" d="M${x0(i)} -20V${hang(i)}" fill="none" stroke="${p.c}" stroke-width="7" stroke-linecap="round"/>`).join('')}</svg>
      <div class="mi-plug__o"><svg viewBox="0 0 150 120" aria-hidden="true"><rect width="150" height="120" rx="20" fill="#fbfaf6"/><rect x="5" y="5" width="140" height="110" rx="16" fill="none" stroke="#dedacf" stroke-width="2"/><circle cx="75" cy="60" r="41" fill="#ece8dd"/><circle cx="75" cy="60" r="34" fill="#ddd8ca"/><path d="M66 52v14M84 52v14M75 49v20M63 60h0M87 60h0M57 54l3 12M93 54l-3 12" stroke="#4a463d" stroke-width="5.5" stroke-linecap="round"/></svg><i class="mi-plug__l"></i></div>
      <button type="button" class="mi-plug__k" aria-pressed="true"><span aria-hidden="true"><i></i></span><b>For everyone</b></button>${PLUGS.map(plug).join('')}</div></div>
  <p class="mi-say ed-reserve"><span aria-live="polite">${on(PLUGS[0])}</span>${reserveHTML(PLUGS.flatMap((p) => [test(p), on(p)]))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mi-plug'), plugs = [...el.querySelectorAll('.mi-plug__p')], cables = [...el.querySelectorAll('[data-c]')], knob = el.querySelector('.mi-plug__k'), told = el.querySelector('.mi-say span');
  const pos = PLUGS.map((_, i) => ({ k: i ? 0 : STILL ? 1 : 0 })); let at = 0, since = STILL ? -99 : 0, now = 0, lit = STILL, held = false;
  const show = () => { el.dataset.s = lit ? 'on' : STILL || now - since > 0.75 ? 'ok' : 'wait'; knob.setAttribute('aria-pressed', String(lit)); set(told, lit ? on(PLUGS[at]) : test(PLUGS[at])); };
  const pick = (i) => { at = i; since = STILL ? -99 : now; lit = false; press(plugs, i); show(); }, flip = () => { lit = !lit; show(); };
  press(plugs, 0); show();
  const scene = timeline({ el, frame(t, dt) {
    now = t; const u = t - since, wide = innerWidth >= 820;
    if (!STILL) { if (!lit && u > 1.9 && !held) { lit = true; show(); } else if (lit && !held && u > 4.4) pick([4, 5, 1, 6, 2, 3, 0][Math.max(0, [0, 4, 5, 1, 6, 2, 3].indexOf(at))]); if (el.dataset.s === 'wait' && u > 0.75) show(); }
    PLUGS.forEach((p, i) => {
      const s = pos[i], want = i === at ? 1 : 0; s.k = STILL ? want : clamp(s.k + Math.sign(want - s.k) * dt * 2.1); const k = ease(s.k), rest = wide ? x0(i) : [-300, 300, -200, 200, -100, 100, 0][i] * 0.62, up = wide ? hang(i) : [40, 40, 92, 92, 40, 40, 92][i], swing = STILL ? 0 : Math.sin(t * 1.4 + i * 1.7) * 3 * (1 - k), x = rest * (1 - k) + swing, y = up + (SOCKET - 88 - up) * k + (k > 0.98 ? 8 : 0);
      plugs[i].style.transform = `translate(${(x - swing).toFixed(1)}px, ${y.toFixed(1)}px)`; plugs[i].style.setProperty('--swing', `${swing.toFixed(1)}px`); plugs[i].style.zIndex = i === at ? 3 : 2; const top = rest * (1 - 0.35 * k); cables[i].setAttribute('d', `M${rest.toFixed(1)} -20C${top.toFixed(1)} ${(y * 0.45).toFixed(1)} ${(x + (rest - x) * 0.12).toFixed(1)} ${(y * 0.55).toFixed(1)} ${x.toFixed(1)} ${(y - 8).toFixed(1)}`);
    });
  } });
  plugs.forEach((b, i) => { b.onclick = () => { held = true; pick(i); scene.redraw(); }; }); knob.onclick = () => { held = true; flip(); };
}
