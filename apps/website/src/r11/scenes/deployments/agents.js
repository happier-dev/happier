// Agents carry the work along the line. It stops at one gate, and only you open it.
import { mark } from '../markup.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const BEFORE = [['claude', 'Claude', '22:04', 'Writes the setup', 'No Dockerfile? It writes one, adds a health check and opens a pull request.'], ['codex', 'Codex', '22:19', 'Tries the preview', 'It builds the app, opens the page and orders a loaf.'], ['antigravity', 'Antigravity', '22:26', 'Reads the logs', 'Two warnings, both known. Nothing in the way.']];
const AFTER = ['claude', 'Claude', '22:41', 'Stays and watches', 'It compares the new version with the last one and tells you if anything changed.'];
const GATE = 6.2, WAITING = 'Waiting for you';
const step = ([id, name, time, title, text]) => `<li><p class="ag__w">${mark(id)}<b>${name}</b><time>${time}</time></p><h3>${title}</h3><p>${text}</p></li>`;

export const html = `<div class="ag"><div class="ag__t" aria-hidden="true"><i></i></div><ol>${BEFORE.map(step).join('')}<li class="ag__g" data-s="wait"><h3>Put it live?</h3><p>Rye &amp; Co. version 43, on your own server</p><div><button type="button" class="go">Deploy</button><button type="button">Not yet</button></div><span aria-live="polite">${WAITING}</span></li>${step(AFTER)}</ol></div>`;

export function mount(host) {
  const el = host.querySelector('.ag'), items = [...el.querySelectorAll('li')], line = el.querySelector('.ag__t i'), gate = el.querySelector('.ag__g'), [yes, no] = gate.querySelectorAll('button'), says = gate.querySelector('span'); let opened = 0, stopped = 0, stop = 0.7;
  const scene = timeline({ el, still: GATE + 1, frame(t, dt) {
    if (!dt) { const down = line.parentElement.offsetHeight > 20; stop = down ? (gate.offsetTop + 24) / el.offsetHeight : (gate.offsetLeft + 24) / el.offsetWidth; } // after a resize too: the light stops at the gate itself
    if (!STILL) { if (!opened && !stopped && t > 11) opened = t; if ((opened && t > opened + 7) || (stopped && t > stopped + 4)) { opened = 0; stopped = 0; scene.t = 0; t = 0; } }
    items.forEach((item, i) => { const from = i < 3 ? 0.5 + i * 1.7 : i === 3 ? GATE - 0.6 : opened ? opened + 1.1 : Infinity; item.style.setProperty('--k', ease((t - from) / 0.5).toFixed(3)); });
    line.style.setProperty('--u', (clamp(t / GATE) * stop + (opened ? ease((t - opened) / 1.2) * (1 - stop) : 0)).toFixed(4));
    gate.dataset.s = opened ? 'open' : stopped ? 'stop' : t > GATE ? 'wait' : ''; set(says, opened ? 'Live. You approved it at 22:40' : stopped ? 'Nothing was deployed' : WAITING); yes.inert = no.inert = !!(opened || stopped);
  } });
  yes.onclick = () => { opened = Math.max(scene.t, GATE); if (STILL) scene.t = opened + 3; scene.redraw(); };
  no.onclick = () => { stopped = Math.max(scene.t, GATE); scene.redraw(); };
}
