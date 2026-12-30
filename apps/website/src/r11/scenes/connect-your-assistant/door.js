// A revolving door in a street. Assistants walk in on the left. Your own agents come out on the right, go to the shops, and bring back what
// you sent them for. Press a shop, and somebody goes.
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { mark } from '../../engines/aui.js';
import { WHO, buddy } from './parts.js';

const SHOPS = [
  { id: 'github', name: 'GitHub', c: '#5f6bd8', brings: 'Three open pull requests' }, { id: 'linear', name: 'Linear', c: '#d9674f', brings: 'The next issue' }, { id: 'sentry', name: 'Sentry', c: '#8a5bc4', brings: 'One new error' },
  { id: 'posthog', name: 'PostHog', c: '#2f9a72', brings: 'Yesterday’s visitors' }, { id: 'mcp', name: 'Any MCP server', c: '#c98a2d', brings: 'Whatever it offers' },
];
const RUNNERS = [['claude', '#dd7b56', '#fff'], ['codex', '#8290a8', '#14161b']];
const HOUSE = '<svg viewBox="0 0 260 300" aria-hidden="true"><path d="M6 40h248v260H6z" fill="var(--wall)"/><path d="M0 28h260v16H0z" fill="var(--wall2)"/><path d="M36 74h40v44H36zM110 74h40v44h-40zM184 74h40v44h-40z" fill="#ffd98a" opacity=".85"/><path d="M60 142h140v158H60z" fill="#1c222c"/><path d="M50 132h160v14H50z" fill="var(--wall2)"/></svg>';
const shop = (s, i) => `<button type="button" class="crd__p" style="--i:${i};--c:${s.c}" aria-pressed="${!i}" aria-label="Send an agent to ${s.name}"><i></i><span>${mark(s.id, 26)}</span><b>${s.name}</b></button>`;

export const html = `<div class="crd"><div class="crd__s"><i class="crd__g" aria-hidden="true"></i>
    <div class="crd__w" aria-hidden="true">${WHO.map((a) => `<div style="--c:${a.hue};color:${a.ink}">${buddy(a.mark)}</div>`).join('')}</div>
    <div class="crd__h"><b>Happier</b>${HOUSE}<div class="crd__d" aria-hidden="true"><i></i><i></i><i></i><i></i></div></div>
    <div class="crd__l">${SHOPS.map(shop).join('')}</div>
    ${RUNNERS.map(([id, c, ink]) => `<div class="crd__r" style="--c:${c};color:${ink}">${buddy(id)}<em></em><q>${SHOPS[0].brings}</q></div>`).join('')}</div></div>`;

const TRIP = 6.3;
export function mount(host) {
  const el = host.querySelector('.crd'), walkers = [...el.querySelectorAll('.crd__w > div')], house = el.querySelector('.crd__h'), glass = el.querySelector('.crd__d'), leaves = [...el.querySelectorAll('.crd__d i')], shops = [...el.querySelectorAll('.crd__p')], runners = [...el.querySelectorAll('.crd__r')], says = runners.map((r) => r.querySelector('q'));
  const trip = runners.map((_, i) => ({ to: i, at: STILL ? 0 : -i * (TRIP / 2) })); let next = 1, scene;
  const send = (i, to, t) => { trip[i] = { to, at: t }; says[i].textContent = SHOPS[to].brings; };
  trip.forEach((x, i) => { says[i].textContent = SHOPS[x.to].brings; });
  scene = timeline({ el, still: 0, frame(t) {
    const door = house.offsetLeft + glass.offsetLeft + glass.offsetWidth / 2, queue = innerWidth < 820 ? 4 : walkers.length, seen = shops.map((s) => s.offsetWidth && s.offsetLeft + s.parentNode.offsetLeft + s.offsetWidth / 2), step = (v, i) => `translateY(${(-Math.abs(Math.sin(v * 9 + i)) * 5).toFixed(1)}px) rotate(${(Math.sin(v * 9 + i) * 4).toFixed(1)}deg)`;
    leaves.forEach((l, i) => { const a = t * 1.5 + (i * Math.PI) / 2, x = Math.cos(a); l.style.transform = `translateX(${(x * glass.offsetWidth * 0.44).toFixed(1)}px) scaleX(${(0.25 + Math.abs(Math.sin(a)) * 0.75).toFixed(2)})`; l.style.opacity = Math.sin(a) > 0 ? 0.9 : 0.35; });
    // The way in, one after another.
    walkers.forEach((w, i) => { const k = STILL ? 0.12 + i * 0.12 : (t / 13 + i / queue) % 1, x = -60 + (door + 20) * k; w.style.transform = `translateX(${x.toFixed(1)}px) ${STILL ? '' : step(t, i)}`; w.style.opacity = clamp((1 - k) * 14).toFixed(2); });
    // The way out, and back with something in the bag.
    runners.forEach((r, i) => {
      let u = STILL ? TRIP * 0.68 : t - trip[i].at; if (!STILL && u > TRIP + 0.3) { do { next = (next + 1) % SHOPS.length; } while (!seen[next]); send(i, next, t); u = 0; }
      const far = seen[trip[i].to] || seen[0], out = ease(clamp(u / (TRIP * 0.4))), back = ease(clamp((u - TRIP * 0.52) / (TRIP * 0.48))), x = door + (far - door) * (out - back), full = u > TRIP * 0.5;
      r.style.transform = `translateX(${x.toFixed(1)}px)`; r.firstElementChild.style.transform = out < 1 || full ? step(t * 1.2, i) : ''; r.toggleAttribute('data-full', full); r.toggleAttribute('data-says', full && back < 0.82 && (STILL ? i === 1 : true)); r.style.opacity = clamp(Math.min(u * 5, (TRIP - u) * 5)).toFixed(2);
    });
    shops.forEach((s, i) => s.toggleAttribute('data-busy', trip.some((x) => x.to === i && t - x.at > TRIP * 0.36 && t - x.at < TRIP * 0.54)));
  } });
  shops.forEach((b, i) => { b.onclick = () => { press(shops, i); let k = 0; trip.forEach((x, n) => { if (x.at < trip[k].at) k = n; }); send(k, i, STILL ? 0 : scene.t); scene.redraw(); }; });
}
