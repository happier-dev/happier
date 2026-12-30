// Two friends on a bench open the same page on their phones, in its real seconds. The one with the old release is done; the one with the new
// release waits, and his beard grows until the page is there. Choose who held the stopwatch, and the seconds change.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { NORTH, bust, reserveHTML } from './parts.js';

/** One route, /subscriptions, before and after v1.4.2. A lab run has no taps, so its third row is Total Blocking Time. */
const SOURCES = [
  { id: 'Real visitors', tag: 'RUM', src: 'Happier Telemetry in your site · p75, 7 days each side', rows: [['LCP', '2.0 s', '3.6 s', 'warn'], ['CLS', '0.03', '0.04', 'ok'], ['INP', '150 ms', '170 ms', 'ok']] },
  { id: 'Field', tag: 'CrUX', src: 'Chrome UX Report · p75 of real Chrome visits, 28 days', rows: [['LCP', '2.1 s', '3.4 s', 'warn'], ['CLS', '0.04', '0.05', 'ok'], ['INP', '160 ms', '180 ms', 'ok']] },
  { id: 'Lab', tag: 'Lighthouse', src: 'Local Lighthouse on vps-ams · median of 3 runs, mobile', rows: [['LCP', '2.4 s', '4.3 s', 'crit'], ['CLS', '0.02', '0.02', 'ok'], ['TBT', '120 ms', '340 ms', 'warn']] },
];
const WORD = { ok: 'Good', warn: 'Needs work', crit: 'Poor' }, WHAT = { LCP: 'until the main thing is there', CLS: 'how much things jump', INP: 'until it reacts to a tap', TBT: 'how long the page is busy' };
const secs = (s, side) => parseFloat(s.rows[0][side + 1]);
const table = (s, i) => `<ul class="gbn__t"${i ? '' : ' data-on'}>${s.rows.map(([k, a, b, tone]) => `<li><b>${k}</b><small>${WHAT[k]}</small><span><s>${a}</s> → ${b}</span><em class="is-${tone}">${WORD[tone]}</em></li>`).join('')}</ul>`;
const GUY = { hair: 'short', tint: 6, skin: 0, cloth: '#4f7fae' }, PAL = { hair: 'curls', tint: 1, skin: 2, cloth: '#3f9b74' };
const sitter = (who, x, hair) => `<g transform="translate(${x} 0)"><path d="M-22 262v70q0 8 -8 8M22 262v70q0 8 8 8" fill="none" stroke="#2c3242" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><path d="M-46 346c0-14 32-14 32 0zM14 346c0-14 32-14 32 0z" fill="#17161a"/>${bust(who, 0, 270, 168)}${hair ? '<path class="beard" d=""/>' : '<g class="cup"><path d="M40 222h28l-4 34H44z" fill="#fff"/><path d="M41 230h26l-1 10H42z" fill="#b5744a"/></g>'}<path d="M${hair ? 34 : -34} 226l${hair ? 34 : -34} 6" stroke="${who.cloth}" stroke-width="18" stroke-linecap="round"/></g>`;
const phone = (x, i) => `<g class="gbn__p" data-side="${i}" transform="translate(${x} 78)"><rect width="122" height="206" rx="20" fill="#111"/><rect x="6" y="6" width="110" height="194" rx="15" fill="#fbf7ef"/><rect x="44" y="11" width="34" height="8" rx="4" fill="#111"/>${NORTH(22, 34, 0.85)}<rect x="38" y="30" width="34" height="7" rx="3.500" fill="#d9cfbd"/><g class="text"><rect x="14" y="138" width="80" height="9" rx="4.500" fill="#4b443d"/><rect x="14" y="154" width="62" height="7" rx="3.500" fill="#cfc4b0"/><rect x="14" y="172" width="52" height="17" rx="8.500" fill="#c94f3d"/></g><rect class="grey" x="14" y="54" width="94" height="74" rx="9" fill="#e8dfce"/><g class="pic"><rect x="14" y="54" width="94" height="74" rx="9" fill="#a9d8c9"/><path d="M44 120V74l7-9h20l7 9v46z" fill="#c94f3d"/><path d="M48 84h26v20H48z" fill="#fff8e8"/></g></g>`;

export const html = `<div class="gbn"><div class="gbn__s"><svg viewBox="0 0 1000 380" aria-hidden="true"><path d="M150 268h700v16H150z" fill="var(--plank)"/><path d="M150 200h700v14H150zM150 228h700v14H150z" fill="var(--plank-2)"/><path d="M210 200v148M790 200v148M500 200v148" stroke="var(--iron)" stroke-width="12"/><path d="M0 350h1000" stroke="var(--line-2)" stroke-width="2"/>
      ${sitter(PAL, 370, false)}${sitter(GUY, 630, true)}${phone(180, 0)}${phone(698, 1)}</svg>
    <p class="gbn__n" data-side="0"><b class="tnum">2.0 s</b><span>v1.4.1</span></p><p class="gbn__n" data-side="1"><b class="tnum">3.6 s</b><span>v1.4.2</span></p></div>
  <div class="g-keys" role="group" aria-label="Who measured it">${SOURCES.map((s, i) => `<button type="button" aria-pressed="${!i}">${s.id}</button>`).join('')}</div>
  <p class="g-told ed-reserve"><span aria-live="polite">${SOURCES[0].src}</span>${reserveHTML(SOURCES.map((s) => s.src))}</p><div class="gbn__r">${SOURCES.map(table).join('')}</div></div>`;

const REST = 3.2, FACE = 186;
export function mount(host) {
  const el = host.querySelector('.gbn'), phones = [...el.querySelectorAll('.gbn__p')], times = [...el.querySelectorAll('.gbn__n')], beard = el.querySelector('.beard'), cup = el.querySelector('.cup'), buttons = [...el.querySelectorAll('.g-keys button')], tables = [...el.querySelectorAll('.gbn__t')], line = el.querySelector('.g-told span');
  let at = 0, began = 0;
  const scene = timeline({ el, still: 60, frame(t) {
    const s = SOURCES[at], due = [secs(s, 0), secs(s, 1)]; let u = STILL ? 60 : t - began; if (!STILL && u > due[1] + REST) { began = t; u = 0; }
    due.forEach((d, i) => { const there = u >= d; phones[i].toggleAttribute('data-there', there); phones[i].toggleAttribute('data-text', u > 0.5); set(times[i].firstChild, `${Math.min(u, d).toFixed(1)} s`); times[i].toggleAttribute('data-there', there); });
    // The beard grows for as long as he waits after his friend is done, and nearly reaches the ground.
    const k = clamp((u - 0.3) / (due[1] - 0.3)), L = 8 + 176 * ease(k) * (due[1] / 4.3), w = 34 + 10 * k, sway = Math.sin(t * 2.2) * 5 * k;
    beard.setAttribute('d', `M${-w * 0.82} ${FACE - 12}C${-w * 0.7} ${FACE + 10} ${-w} ${FACE + L * 0.5} ${(-w * 0.52 + sway).toFixed(1)} ${(FACE + L * 0.86).toFixed(1)}Q${(-w * 0.2 + sway).toFixed(1)} ${(FACE + L * 0.8).toFixed(1)} ${sway.toFixed(1)} ${(FACE + L).toFixed(1)}Q${(w * 0.3 + sway).toFixed(1)} ${(FACE + L * 0.8).toFixed(1)} ${(w * 0.52 + sway).toFixed(1)} ${(FACE + L * 0.84).toFixed(1)}C${w} ${FACE + L * 0.5} ${w * 0.7} ${FACE + 10} ${w * 0.82} ${FACE - 12}Q${w * 0.5} ${FACE + 2} 0 ${FACE + 1}Q${-w * 0.5} ${FACE + 2} ${-w * 0.82} ${FACE - 12}z`);
    const sip = u > due[0] + 0.3 ? Math.max(0, Math.sin((u - due[0] - 0.3) * 1.5)) : 0; cup.style.transform = `translate(${(-26 * sip).toFixed(1)}px, ${(-34 * sip).toFixed(1)}px) rotate(${(-22 * sip).toFixed(1)}deg)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { at = i; began = scene.t; press(buttons, i); set(line, SOURCES[i].src); tables.forEach((n, k) => n.toggleAttribute('data-on', k === i)); scene.redraw(); }; });
}
