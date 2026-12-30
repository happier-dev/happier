// The longest desk drawer there is. The desk stands at your end; pull, and the drawer runs over hills and water to a server, the folder
// hops in, and when the drawer shuts, it's on your laptop. Press a server and the drawer goes there.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { FOLDER, rack } from './parts.js';

const PLACES = [
  { name: 'api-dev', by: 'Coder workspace', folder: 'api', rows: [['folder', 'cmd', '2 h'], ['folder', 'internal', '18 min'], ['folder', 'migrations', '2 h'], ['book', 'go.mod', '4 days']] },
  { name: 'web-1', by: 'Linux over SSH', folder: 'website', rows: [['folder', 'pages', '1 h'], ['folder', 'styles', '3 h'], ['book', 'package.json', '2 days'], ['book', 'README.md', '2 weeks']] },
  { name: 'gpu-box', by: 'Linux over SSH', folder: 'train', rows: [['folder', 'data', 'today'], ['folder', 'runs', '5 min'], ['book', 'train.py', '40 min'], ['book', 'config.yaml', 'yesterday']] },
];
const app = (p) => `<p><b>${p.folder}</b><small>${p.name} · main</small></p><ul>${p.rows.map(([g, n, t]) => `<li>${icon(g, 13)}<span>${n}</span><small>${t}</small></li>`).join('')}</ul>`;
const LAND = [
  '<svg viewBox="0 0 260 200" preserveAspectRatio="none" aria-hidden="true"><path d="M0 200C30 60 70 20 130 20s110 40 130 180z" class="isle"/><path d="M36 92c20-10 40 8 60-2s50 10 72 0 30 4 44 0" class="shore" fill="none"/></svg>',
  '<svg viewBox="0 0 260 200" preserveAspectRatio="none" aria-hidden="true"><path d="M0 200L70 70l24 30 40-80 44 70 22-24 60 134z" class="rock"/></svg>',
  '<svg viewBox="0 0 260 200" preserveAspectRatio="none" aria-hidden="true"><path d="M10 200V70h40V44h44V24h72v30h40v30h44v116z" class="town"/><g class="panes"><path d="M24 90h10v12H24zM24 116h10v12H24zM64 66h10v12H64zM64 92h10v12H64zM64 118h10v12H64zM186 76h10v12h-10zM186 102h10v12h-10zM222 104h10v12h-10zM222 130h10v12h-10z"/></g></svg>',
];
export const html = `<div class="rdr"><div class="rdr__w" aria-hidden="true"><i class="rdr__sun"></i><svg class="rdr__hills" viewBox="0 0 2400 160" preserveAspectRatio="none"><path d="M0 70c200-70 420-60 640 0s420 60 640 34v66H0z" class="a"/><path d="M0 110c260-60 520-20 800 10s300 40 420 40H0z" class="b"/></svg><i class="rdr__sea"></i><svg class="rdr__waves"><defs><pattern id="rdr-w" width="150" height="30" patternUnits="userSpaceOnUse"><path d="M0 12q19-12 38 0t38 0 37 0 37 0" fill="none" stroke="currentColor" stroke-width="3"/></pattern></defs><rect width="100%" height="60" fill="url(#rdr-w)"/></svg></div>
  ${PLACES.map((p, i) => `<div class="rdr__s is-${i}">${LAND[i]}<button type="button" aria-label="Open ${p.folder} on ${p.name}, ${p.by}">${rack(['#3d4657', '#54455f', '#3f5a52'][i])}</button><p><b>${p.name}</b><small>${p.by}</small></p></div>`).join('')}
  <div class="rdr__t" aria-hidden="true"><i class="rdr__f">${FOLDER}</i><i class="rdr__b"></i><i class="rdr__k"></i></div>
  <div class="rdr__d"><div class="rdr__l aui" data-on aria-live="polite">${app(PLACES[0])}</div><i class="rdr__base" aria-hidden="true"></i><i class="rdr__top" aria-hidden="true"></i><i class="rdr__leg" aria-hidden="true"></i><i class="rdr__leg is-b" aria-hidden="true"></i><i class="rdr__case" aria-hidden="true"></i><svg class="rdr__cup" viewBox="0 0 60 50" aria-hidden="true"><path d="M42 16c18-4 18 22-2 20" fill="none" stroke="#e8773a" stroke-width="6"/><path d="M4 8h40v28c0 8-6 12-12 12H16C10 48 4 44 4 36z" fill="#e8773a"/></svg></div></div>`;

/** Seconds: out, the hop, home again, and how long the folder stays open. */
const OUT = 0.95, HOP = 0.45, BACK = 0.85, REST = 3.2;
export function mount(host) {
  const el = host.querySelector('.rdr'), tray = el.querySelector('.rdr__t'), box = el.querySelector('.rdr__b'), knob = el.querySelector('.rdr__k'), folder = el.querySelector('.rdr__f'), lap = el.querySelector('.rdr__l'), places = [...el.querySelectorAll('.rdr__s')], shown = places.map((p) => p.querySelector('button'));
  let reach = null, at = 0, since = 0, on = -2;
  const measure = () => { const b = tray.getBoundingClientRect(); reach = shown.map((s) => { const r = s.getBoundingClientRect(); return r.width ? r.left - b.left + 4 : 0; }); };
  const open = (i) => { if (on === i) return; on = i; lap.innerHTML = i < 0 ? '' : app(PLACES[i]); lap.toggleAttribute('data-on', i >= 0); };
  const next = () => { let i = at; do i = (i + 1) % PLACES.length; while (!reach[i]); return i; };
  const scene = timeline({ el, frame(t) {
    if (!reach) { measure(); if (STILL) open(at); }
    const u = STILL ? 9 : t - since - 0.25, far = reach[at], c = OUT + HOP, d = c + BACK; if (!STILL && u > d + REST) { at = next(); since = t; open(-1); return; }
    const k = u < OUT ? ease(u / OUT) : u < c ? 1 : 1 - ease((u - c) / BACK), w = Math.max(0, far * k), h = clamp((u - OUT) / HOP);
    box.style.width = `${w.toFixed(1)}px`; knob.style.transform = `translateX(${w.toFixed(1)}px)`; el.style.setProperty('--to', at);
    folder.style.opacity = u > OUT && u < d - 0.04 ? 1 : 0; const fx = (h < 1 ? far + 40 - 100 * ease(h) : w - 60), fy = h < 1 ? -Math.sin(h * Math.PI) * 56 - (1 - h) * 34 : 0; folder.style.transform = `translate(${fx.toFixed(1)}px, ${fy.toFixed(1)}px) rotate(${((1 - h) * 24).toFixed(0)}deg)`;
    places.forEach((p, i) => p.toggleAttribute('data-to', i === at && u < d)); open(u >= d - 0.05 ? at : -1);
  } });
  shown.forEach((s, i) => { s.onclick = () => { at = i; since = scene.t; open(-1); if (STILL) open(i); scene.redraw(); }; });
  const again = () => { reach = null; scene.redraw(); };
  addEventListener('resize', () => setTimeout(again, 140)); document.fonts?.ready.then(again);
}
