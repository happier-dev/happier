// Three computers on one desk: a MacBook, a Windows PC and a Linux PC. The same notch finds its place on each: round the camera, floating
// free, or slim along the edge. They take turns to open; answer on one, and the question is gone from all three.
import { STILL, timeline } from '../scene.js';
import { HAPPIER_TOP } from './faces.js';
import { countWaits, mountNotch, screenHTML, share } from './notch.js';

const PLACES = [
  { id: 'top', kind: 'mac', name: 'MacBook notch', note: 'Wraps the camera on a MacBook: your Bots on one side, and on the other how long the first request has waited. Click it to open, or right-click a Bot to open it in its own window.' },
  { id: 'floating', kind: 'pc', name: 'Floating', note: 'On Windows, Linux and external displays it floats as an island you can drag anywhere.' },
  { id: 'left', kind: 'linux', name: 'Side dock', note: 'Docked to the left or right edge it rests as a slim column of what needs you, and opens toward the middle of the screen.' },
];
const BARS = {
  mac: `<div class="dk-mb" aria-hidden="true"><span></span><div class="dk-mb__r"><span class="dk-mb__tray">${HAPPIER_TOP}</span><span class="tnum">14:28</span></div></div>`,
  pc: `<div class="dsk__task" aria-hidden="true"><i class="dsk__start"><b></b><b></b><b></b><b></b></i><i></i><i></i><i></i><span class="dk-mb__tray">${HAPPIER_TOP}</span><span class="tnum">14:28</span></div>`,
  linux: `<div class="dk-mb dsk__panel" aria-hidden="true"><span class="tnum">Tue 14:28</span><span class="dk-mb__tray">${HAPPIER_TOP}</span></div>`,
};
/** What is open on each: a photo, a table and a terminal, without words. */
const OPEN = {
  mac: '<svg class="dsk__open" viewBox="0 0 300 190" aria-hidden="true"><rect width="300" height="190" rx="9" fill="#f3e3c8"/><circle cx="226" cy="62" r="24" fill="#e58a4e"/><path d="M0 128 78 78l58 44 44-30 120 62v27a9 9 0 0 1-9 9H9a9 9 0 0 1-9-9Z" fill="#6d8f7a"/><path d="M0 158 96 122l92 34 112-26v51a9 9 0 0 1-9 9H9a9 9 0 0 1-9-9Z" fill="#41614f"/></svg>',
  pc: `<svg class="dsk__open" viewBox="0 0 300 190" aria-hidden="true"><rect width="300" height="190" rx="7" fill="#fbfaf7"/><path d="M0 26h300" stroke="#dcd8cf"/>${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M18 ${50 + i * 22}h${[64, 48, 72, 40, 60, 52][i]}M112 ${50 + i * 22}h${[40, 30, 36, 44, 26, 34][i]}M192 ${50 + i * 22}h28" stroke="#c4beb2" stroke-width="5" stroke-linecap="round"/><path d="M244 ${50 + i * 22}h${[34, 22, 38, 16, 30, 26][i]}" stroke="#5d9c86" stroke-width="7" stroke-linecap="round"/>`).join('')}</svg>`,
  linux: `<svg class="dsk__open" viewBox="0 0 300 190" aria-hidden="true"><rect width="300" height="190" rx="8" fill="#15171c"/>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<path d="M18 ${30 + i * 22}h8" stroke="#8bd48b" stroke-width="4" stroke-linecap="round"/><path d="M36 ${30 + i * 22}h${[92, 148, 60, 176, 112, 84, 24][i]}" stroke="#5a616e" stroke-width="4" stroke-linecap="round"/>`).join('')}</svg>`,
};

export const html = `<div class="dsk"><ul class="dsk__row">${PLACES.map((p) => `<li class="dsk__c dsk__c--${p.kind}"><div class="dsk__pc"><div class="dsk__lid">${screenHTML(p.id, OPEN[p.kind], BARS[p.kind])}</div><i class="dsk__base" aria-hidden="true"></i></div><b>${p.name}</b><span>${p.note}</span></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.dsk'), places = [...el.querySelectorAll('.dsk__c')], shared = share(); let used = STILL, turn = -1;
  const notches = places.map((place, i) => mountNotch(place, { dock: PLACES[i].id, shared, cap: 'first', width: 300, onUse: () => { used = true; } }));
  countWaits(shared, places);
  // Six seconds a turn: open for four, then the next one.
  timeline({ el: el.querySelector('.dsk__row'), len: 18, frame(t) { if (used) return; const at = Math.floor(t / 6), now = t % 6 > 0.3 && t % 6 < 5 ? at : -1; if (now === turn) return; turn = now; notches.forEach((n, i) => n.open(i === now)); } });
}
