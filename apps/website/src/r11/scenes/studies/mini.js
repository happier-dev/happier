// Small pictures for /studies, put together from a box of parts: what the agents had to do in an experiment (stories.js), what anybody can do with it (tips.js), and
// what you can choose in Happier (choices.js). Every part is drawn once, in `sprite`; a picture only says where it stands. Only the server imports this file.
const n = (v) => +v.toFixed(1);
const COATS = { o: '#e5794e', b: '#6f92f5', t: '#58a9cf', p: '#a98be0', g: '#5aa889', s: '#cdbf9f', k: '#7d8494' }, INK = '#26282c';
/** Each part is drawn around its middle; agents, people and things that stand have their feet on 0. `currentColor` is the colour it is given. */
const PARTS = {
  agent: '<path d="M0-52v-8" stroke="currentColor" stroke-width="3.500"/><circle cy="-62" r="4" fill="currentColor"/><rect x="-12" y="-20" width="24" height="20" rx="6" fill="currentColor"/><rect x="-20" y="-53" width="40" height="34" rx="11" fill="currentColor"/><rect x="-15" y="-48" width="30" height="24" rx="7" fill="#1a1c2e"/>',
  eyes: '<path d="M-6-40v7M6-40v7" stroke="#fff" stroke-width="3.600" stroke-linecap="round"/>',
  glad: '<path d="M-10-34q4-7 8 0M2-34q4-7 8 0" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>',
  sad: '<path d="M-10-34l7-4M10-34l-7-4" stroke="#fff" stroke-width="3" stroke-linecap="round"/><path d="M-4-27.500q4-4 8 0" fill="none" stroke="#fff" stroke-width="2.400" stroke-linecap="round"/>',
  zzz: '<path d="M-10-35h7M3-35h7" stroke="#fff" stroke-width="3" stroke-linecap="round"/>',
  look: '<g fill="none" stroke="#fff" stroke-width="2.400"><circle cx="-6.500" cy="-36" r="5"/><circle cx="6.500" cy="-36" r="5"/><path d="M-1.500-36h3"/></g>',
  crown: '<path d="M-14-53h28l4-15-10 6-8-11-8 11-10-6z" fill="#f2b53a"/>',
  person: '<path d="M-21 0c0-22 8-29 21-29s21 7 21 29z" fill="currentColor"/><circle cy="-43" r="16" fill="#e3ab83"/><path d="M-17-43c-4-25 38-25 34 0-5-8-10-10-17-10s-12 2-17 10z" fill="#3a2a26"/><path d="M-5-42v2.500M5-42v2.500" stroke="#3a2a26" stroke-width="2.800" stroke-linecap="round"/><path d="M-4-34q4 3 8 0" fill="none" stroke="#3a2a26" stroke-width="2" stroke-linecap="round"/>',
  paper: '<rect x="-21" y="-27" width="42" height="54" rx="5" fill="#fff" stroke="#d5d0c6" stroke-width="1.400"/><path d="M-13-16h26M-13-7h22M-13 2h26M-13 11h16" stroke="#b9b4ab" stroke-width="3.400" stroke-linecap="round"/>',
  chart: '<rect x="-21" y="-27" width="42" height="54" rx="5" fill="#fff"/><path d="M-13-17h20" stroke="#b9b4ab" stroke-width="3.400" stroke-linecap="round"/><path d="M-10 17V5M0 17V-3M10 17v-20" stroke="currentColor" stroke-width="6.500"/>',
  code: '<rect x="-34" y="-25" width="68" height="50" rx="6" fill="#22242f"/><path d="M-26-15h16M-5-15h20M-20-5h26M-20 5h12M-3 5h22M-26 15h20" stroke-width="3.400" stroke-linecap="round" stroke="#8d93a8"/><path d="M-26-15h16M-3 5h22" stroke="currentColor" stroke-width="3.400" stroke-linecap="round"/>',
  window: '<rect x="-38" y="-28" width="76" height="56" rx="7" fill="#fff"/><path d="M-38-16h76v-5q0-7-7-7h-62q-7 0-7 7z" fill="currentColor"/><circle cx="-31" cy="-22" r="2" fill="#fff"/><circle cx="-24.500" cy="-22" r="2" fill="#fff"/>',
  term: '<rect x="-38" y="-26" width="76" height="52" rx="7" fill="#22242f"/><path d="M-28-12l8 7-8 7M-14 4h14" fill="none" stroke="currentColor" stroke-width="3.600" stroke-linecap="round" stroke-linejoin="round"/>',
  mail: '<rect x="-27" y="-19" width="54" height="38" rx="5" fill="#fffaf0"/><path d="M-25-16L0 5l25-21" fill="none" stroke="currentColor" stroke-width="3.400" stroke-linejoin="round"/>',
  note: '<path d="M-24-24h48v36l-12 12h-36z" fill="#ffe08a"/><path d="M24 12H12v12z" fill="#e0b94e"/><path d="M-15-12h30M-15-2h24M-15 8h16" stroke="#8a6d24" stroke-width="3.200" stroke-linecap="round"/>',
  book: '<path d="M-22-27h38q6 0 6 6v42q0 6-6 6h-38z" fill="currentColor"/><path d="M-22-27h7v54h-7z" fill="#000" opacity=".2"/><path d="M-7-12h19M-7-3h14" stroke="#fff" stroke-width="3.400" stroke-linecap="round"/>',
  folder: '<path d="M-28-15q0-6 6-6h13l6 7h25q6 0 6 6v24q0 6-6 6h-44q-6 0-6-6z" fill="currentColor"/><path d="M-28-6h56" stroke="#fff" stroke-width="2.400" opacity=".5"/>',
  bug: '<path d="M-15-6l-9-6M-16 2h-10M-15 9l-9 7M15-6l9-6M16 2h10M15 9l9 7M-5-16l-5-8M5-16l5-8" stroke="#7a1f1a" stroke-width="3.200" stroke-linecap="round"/><ellipse cy="2" rx="15" ry="17" fill="#d8443a"/><path d="M0-13v32" stroke="#7a1f1a" stroke-width="2.800"/><path d="M-12-9q12-14 24 0z" fill="#7a1f1a"/><circle cx="-7" cy="4" r="2.800" fill="#7a1f1a"/><circle cx="7" cy="8" r="2.800" fill="#7a1f1a"/>',
  yes: '<circle r="13" fill="#2f9560"/><path d="M-6 0l4.500 5L6.500-5" fill="none" stroke="#fff" stroke-width="3.600" stroke-linecap="round" stroke-linejoin="round"/>',
  no: '<circle r="13" fill="#d8443a"/><path d="M-5-5L5 5M5-5L-5 5" stroke="#fff" stroke-width="3.600" stroke-linecap="round"/>',
  ask: '<circle r="13" fill="#3f62d8"/><path d="M-4-3.500q0-4 4-4t4 4q0 2.600-4 4v1.500M0 6.500v.1" fill="none" stroke="#fff" stroke-width="3.400" stroke-linecap="round" stroke-linejoin="round"/>',
  clock: '<circle r="22" fill="#fffaf0"/><circle r="22" fill="none" stroke="currentColor" stroke-width="5"/><path d="M0-12V0l8 6" fill="none" stroke="#26282c" stroke-width="3.600" stroke-linecap="round" stroke-linejoin="round"/>',
  coin: '<circle r="13" fill="#f2b53a"/><circle r="9" fill="none" stroke="#b57f14" stroke-width="2"/><path d="M0-5.500v11M3.500-3.500q-7-3-7 .5t7 3-7 3.500" fill="none" stroke="#8a5f0c" stroke-width="2" stroke-linecap="round"/>',
  key: '<circle cx="-13" r="9" fill="none" stroke="#f2b53a" stroke-width="6"/><path d="M-4 0h25M13 0v8M20 0v8" stroke="#f2b53a" stroke-width="6" stroke-linecap="round"/>',
  lock: '<path d="M-10-6v-7q0-11 10-11t10 11v7" fill="none" stroke="#8a94a8" stroke-width="5.500"/><rect x="-17" y="-7" width="34" height="27" rx="6" fill="#f2b53a"/><circle cy="5" r="4" fill="#7a5206"/>',
  box: '<path d="M-24-18h48v36h-48z" fill="#ddab70"/><path d="M-24-18h48v9h-48z" fill="#c8935a"/><path d="M-5-18h10v36h-10z" fill="#f3e0b8"/>',
  block: '<rect x="-17" y="-12" width="34" height="24" rx="4" fill="currentColor"/><path d="M-17-5h34" stroke="#fff" stroke-width="2.400" opacity=".4"/>',
  bulb: '<path d="M-7 12h14M-5 18h10" stroke="#8a94a8" stroke-width="4" stroke-linecap="round"/><path d="M-7 8q0-5-5-9-4-5-2-11 3-9 14-9t14 9q2 6-2 11-5 4-5 9z" fill="#ffd34d"/>',
  lens: '<path d="M9 9l15 15" stroke="#26282c" stroke-width="7" stroke-linecap="round"/><circle r="14" fill="#dff1fb" opacity=".3"/><circle r="14" fill="none" stroke="#26282c" stroke-width="4.500"/>',
  flag: '<path d="M-10 26v-50" stroke="#8a94a8" stroke-width="4.500" stroke-linecap="round"/><path d="M-9-24h32l-8 10 8 10h-32z" fill="currentColor"/>',
  tool: '<rect x="-27" y="-9" width="54" height="28" rx="5" fill="currentColor"/><path d="M-27 1h54" stroke="#000" stroke-width="3" opacity=".2"/><path d="M-10-9v-6q0-4 4-4h12q4 0 4 4v6" fill="none" stroke="currentColor" stroke-width="5"/><rect x="-5" y="-3" width="10" height="9" rx="2" fill="#ffe08a"/>',
  fire: '<path d="M0-24c5 11 17 14 17 29 0 11-8 18-17 18s-17-7-17-18c0-7 5-10 7-17 4 3 5 5 6 8 4-6 5-12 4-20z" fill="#ef7a3a"/><path d="M0 0c3 6 8 8 8 14 0 5-4 8-8 8s-8-3-8-8 5-8 8-14z" fill="#ffd34d"/>',
  trap: '<path d="M-16 8c0-18 5-26 16-26s16 8 16 26z" fill="#2c2f42"/><path d="M-22 4h44" stroke="#2c2f42" stroke-width="6" stroke-linecap="round"/><path d="M-9-5h18" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".85"/><circle cx="-5" cy="-5" r="2" fill="#2c2f42"/><circle cx="5" cy="-5" r="2" fill="#2c2f42"/><path d="M-24 20q24-16 48 0z" fill="#4a4e6a"/>',
  brain: '<path d="M-3-18c-7-4-14 0-14 6-7 2-8 11-3 15-2 8 5 13 11 11 2 4 9 4 9-1v-28c0-2-1-3-3-3zM3-18c7-4 14 0 14 6 7 2 8 11 3 15 2 8-5 13-11 11-2 4-9 4-9-1" fill="#f0a0b0"/><path d="M0-16v28M-14-6q6 0 6 6M14-6q-6 0-6 6M-12 8q4-3 7 0M12 8q-4-3-7 0" fill="none" stroke="#b85a70" stroke-width="2.400" stroke-linecap="round"/>',
  disk: '<ellipse cy="14" rx="22" ry="8" fill="currentColor"/><path d="M-22-12h44v26h-44z" fill="currentColor"/><path d="M-22 1q22 10 44 0" fill="none" stroke="#fff" stroke-width="2.400" opacity=".5"/><ellipse cy="-12" rx="22" ry="8" fill="currentColor"/><ellipse cy="-12" rx="22" ry="8" fill="#fff" opacity=".35"/>',
  pr: '<rect x="-30" y="-24" width="60" height="48" rx="7" fill="#fff"/><g fill="none" stroke="currentColor" stroke-width="3.600"><circle cx="-14" cy="-11" r="5"/><circle cx="-14" cy="12" r="5"/><path d="M-14-6V7"/><circle cx="14" cy="12" r="5"/><path d="M14 7V-5q0-6-6-6H0M5-16l-6 5 6 5" stroke-linejoin="round"/></g>',
  hat: '<path d="M-20-50q2-20 20-20t20 20z" fill="#3b6cd4"/><path d="M-26-50h46" stroke="#2a4fa0" stroke-width="5" stroke-linecap="round"/>',
};
export const sprite = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${Object.entries(PARTS).map(([id, d]) => `<g id="mi-${id}">${d}</g>`).join('')}<marker id="mi-head" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.200" markerHeight="4.200" orient="auto"><path d="M1 1l7 4-7 4z" fill="context-stroke" stroke="context-stroke" stroke-width="1.500" stroke-linejoin="round"/></marker></defs></svg>`;

const at = (x, y, k) => `transform="translate(${n(x)} ${n(y)})${k === 1 ? '' : ` scale(${k})`}"`;
/** A part at (x, y), `k` times as large; its colour a letter from COATS or any colour; `cls` moves it (mi-hop, mi-nod, mi-pop, mi-go …). */
export const put = (id, x, y, k = 1, colour = '', cls = '') => `<g ${at(x, y, k)}${colour ? ` color="${COATS[colour] ?? colour}"` : ''}><use href="#mi-${id}"${cls ? ` class="${cls}"` : ''}/></g>`;
/** An agent, feet on (x, y). `face`: eyes, glad, sad, zzz, look (checks somebody's work); `lead` gets a crown. */
export const bot = (x, y, coat = 'o', face = 'eyes', k = 1, lead = false, cls = '') => `<g ${at(x, y, k)} color="${COATS[coat] ?? coat}"><g${cls ? ` class="${cls}"` : ''}><use href="#mi-agent"/><use href="#mi-${face}"/>${lead ? '<use href="#mi-crown"/>' : ''}</g></g>`;
export const man = (x, y, colour = 'b', k = 1, cls = '') => put('person', x, y, k, colour, cls);
/** Words on the picture itself. `anchor`: start, middle, end */
export const txt = (text, x, y, size = 15, cls = '', anchor = 'middle') => `<text x="${n(x)}" y="${n(y)}" font-size="${size}" text-anchor="${anchor}"${cls ? ` class="${cls}"` : ''}>${text}</text>`;
/** Something said: a white bubble whose tail points at (x, y), the bubble above it. `side` -1 puts it more to the left. */
export const say = (text, x, y, side = 1, size = 14, cls = '') => { const w = text.length * size * 0.56 + 20, l = side > 0 ? x - 14 : x - w + 14; return `<g class="mi-say ${cls}"><path d="M${n(x - 6)} ${n(y - 12)}h13L${n(x)} ${n(y)}z" fill="#fff"/><rect x="${n(l)}" y="${n(y - 36)}" width="${n(w)}" height="26" rx="9" fill="#fff"/>${txt(text, l + w / 2, y - 18, size, 'mi-in')}</g>`; };
/** A label on dark, its middle on (x, y). */
export const tag = (text, x, y, size = 13, cls = '') => { const w = text.length * size * 0.57 + 16; return `<g class="${cls}"><rect x="${n(x - w / 2)}" y="${n(y - size * 0.85)}" width="${n(w)}" height="${n(size * 1.7)}" rx="6" fill="${INK}"/>${txt(text, x, y + size * 0.36, size, 'mi-wt')}</g>`; };
/** From one thing to the next. `cls` 'mi-dash' runs, 'mi-cut' is broken. */
export const arrow = (x1, y1, x2, y2, cls = '', bend = 0) => `<path class="mi-ar ${cls}" marker-end="url(#mi-head)" d="M${n(x1)} ${n(y1)}${bend ? `Q${n((x1 + x2) / 2)} ${n((y1 + y2) / 2 + bend)} ` : 'L'}${n(x2)} ${n(y2)}"/>`;
export const row = (k, x, gap, draw) => Array.from({ length: k }, (_, i) => draw(x + (i - (k - 1) / 2) * gap, i)).join('');
/** A bar that is `part` full, for how much is done or used. */
export const bar = (x, y, w, part, colour = '#2f9560') => `<rect x="${x}" y="${y}" width="${w}" height="10" rx="5" fill="#fff" opacity=".75"/><rect x="${x}" y="${y}" width="${n(w * part)}" height="10" rx="5" fill="${colour}"/>`;

export const W = 320, H = 168;
/** A picture, 320 x 168. */
export const pic = (body, cls = '') => `<svg class="mi ${cls}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${body}</svg>`;
/** Not like this, like this: two halves, each 160 wide and drawn around its own middle (0, feet on 140). */
export const vs = (no, yes) => `<svg class="mi mi--vs" viewBox="0 0 ${W} ${H}" aria-hidden="true"><rect class="mi-l" width="157" height="${H}"/><rect class="mi-r" x="163" width="157" height="${H}"/><g transform="translate(78.500 0)">${no}</g><g transform="translate(241.500 0)">${yes}</g>${put('no', 20, 20, 0.85)}${put('yes', 183, 20, 0.85)}</svg>`;
