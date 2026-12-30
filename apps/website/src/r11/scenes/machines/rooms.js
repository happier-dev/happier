// The five places a session can run, as five rooms side by side: your desk, the same desk with a sealed box on it, a server room,
// somewhere in the sky, and somebody else's office. Press a room and it opens with what works there.
import { logo } from '../markup.js';
import { STILL } from '../scene.js';
import { bindComputeTopologyLinks } from '../../engines/compute-topology.js';

const LAPTOP = (x) => `<path class="a2" d="M${x} 176h148a8 8 0 0 1 8 8v0h-164v0a8 8 0 0 1 8-8z"/><rect class="a3" x="${x + 6}" y="86" width="136" height="90" rx="8"/><rect class="al" x="${x + 14}" y="94" width="120" height="76" rx="3" opacity=".22"/>`;
const LINES = (x, y) => `<rect class="al" x="${x}" y="${y}" width="62" height="6" rx="3"/><rect class="a1 go1" x="${x}" y="${y + 14}" width="86" height="6" rx="3"/><rect class="a1 go2" x="${x}" y="${y + 28}" width="48" height="6" rx="3"/><rect class="al go1" x="${x}" y="${y + 42}" width="70" height="6" rx="3"/>`;
const DESK = '<rect class="a2 x" x="-6" y="184" width="412" height="10" rx="3"/><rect class="a3 x" x="26" y="194" width="10" height="46"/><rect class="a3 x" x="364" y="194" width="10" height="46"/><rect class="a2" x="112" y="184" width="176" height="10" rx="3"/>';
const ART = {
  direct: `<g class="x"><path class="ag" d="M330 74 268 184h148L354 74z"/></g>${DESK}<g class="x"><rect class="a3" x="338" y="84" width="6" height="100"/><rect class="a3" x="322" y="180" width="38" height="5" rx="2"/><path class="a1" d="M324 82l8-26h18l8 26z"/><path class="a1" d="M46 156h26v22a6 6 0 0 1-6 6H52a6 6 0 0 1-6-6z"/><path class="as" d="M72 162h6a6 6 0 0 1 0 14h-6"/></g>${LAPTOP(126)}${LINES(150, 108)}`,
  local: `${DESK}<g class="x"><rect class="a3" x="12" y="172" width="104" height="12" rx="4"/><rect class="a3" x="18" y="106" width="92" height="66" rx="6"/><rect class="al" x="25" y="113" width="78" height="53" rx="2" opacity=".2"/></g>
    <rect class="al" x="140" y="72" width="120" height="112" rx="6" opacity=".16"/>${LINES(158, 104)}<rect class="as" x="140" y="72" width="120" height="112" rx="6"/><path class="as" d="M140 90h120" opacity=".5"/><rect class="a1" x="186" y="62" width="28" height="12" rx="4"/><path class="as x" d="M110 140h30" stroke-dasharray="3 5"/>`,
  compute: `${[-6, 160, 326].map((x, r) => `<g${r === 1 ? '' : ' class="x"'}><rect class="a3" x="${x}" y="30" width="80" height="210" rx="6"/>${Array.from({ length: 9 }, (_, i) => `<rect class="a2" x="${x + 8}" y="${40 + i * 22}" width="64" height="15" rx="3" opacity=".55"/><circle class="al go${1 + ((i + r) % 2)}" cx="${x + 18}" cy="${47.5 + i * 22}" r="2.6"/><circle class="a1" cx="${x + 27}" cy="${47.5 + i * 22}" r="2.6"/>`).join('')}</g>`).join('')}<g class="x"><circle class="a1" cx="116" cy="160" r="13"/><path class="a1" d="M94 240v-34a22 22 0 0 1 44 0v34z"/><circle class="a1" cx="284" cy="166" r="12"/><path class="a1" d="M264 240v-32a20 20 0 0 1 40 0v32z"/></g>`,
  cloud: `<g class="x"><path class="a3 drift" d="M10 96h72a16 16 0 0 0 2-32 24 24 0 0 0-46-6 19 19 0 0 0-28 38z" opacity=".6"/><path class="a3 drift" style="animation-delay:-4s" d="M314 180h78a16 16 0 0 0 2-32 26 26 0 0 0-50-6 19 19 0 0 0-30 38z" opacity=".6"/></g>
    <g class="drift"><ellipse class="a1" cx="200" cy="70" rx="50" ry="56"/><path class="a2" d="M200 14c18 0 26 26 26 56s-8 56-26 56-26-26-26-56 8-56 26-56z" opacity=".5"/><path class="as" d="M168 112l12 44M232 112l-12 44" opacity=".7"/><rect class="a3" x="164" y="154" width="72" height="52" rx="7"/><rect class="al" x="174" y="166" width="38" height="5" rx="2.5"/><rect class="a1 go1" x="174" y="177" width="50" height="5" rx="2.5"/><rect class="a1 go2" x="174" y="188" width="28" height="5" rx="2.5"/></g>`,
  temp: `${DESK}<g class="x"><path class="a3" d="M300 136h76a8 8 0 0 1 8 8v40H292v-40a8 8 0 0 1 8-8z"/><rect class="a1" x="312" y="106" width="52" height="32" rx="2"/><rect class="a1 go1" x="312" y="160" width="52" height="16" rx="2"/><rect class="a2" x="36" y="96" width="34" height="88" rx="4"/><circle class="al go1" cx="53" cy="110" r="3"/><path class="a3" d="M44 126h18v4H44zM44 134h18v4H44z"/></g><rect class="a3" x="134" y="78" width="132" height="84" rx="7"/><rect class="al" x="142" y="86" width="116" height="68" rx="2" opacity=".2"/>${LINES(156, 98)}<path class="a3" d="M188 162h24v16h14v6h-52v-6h14z"/>`,
};

/** `rooms` are PLACES of data/machines.js: title, short line, text, facts, the computer, its sessions and where the link goes. */
export const html = (rooms, icon) => `<div class="rm">${rooms.map((r, i) => `<div class="rm__r"${i ? '' : ' data-on'}><h3><button type="button" aria-expanded="${!i}" aria-controls="rm-${r.id}">${r.title}<small>${r.short}</small></button></h3>
    <div class="rm__a" aria-hidden="true"><svg viewBox="0 0 400 240">${ART[r.id]}</svg></div>
    <div class="rm__p" id="rm-${r.id}"${i ? ' inert' : ''}><div class="rm__c"><p>${r.text}</p><ul>${r.facts.map((f) => `<li>${f}</li>`).join('')}</ul><a href="${r.href}"${r.pick ? ` data-ctp-pick="${r.pick}"` : ''}>${r.more} <i aria-hidden="true">${r.href.startsWith('#') ? '↓' : '→'}</i></a></div>
      <div class="rm__s"><p class="rm__h"><i${r.host.mark ? '' : ' class="rm__l"'}>${r.host.mark ? logo(r.host.mark) : icon(r.host.icon)}</i><span><b>${r.host.name}</b>${r.host.sub}</span></p><ul>${r.sessions.map(([who, what, state]) => `<li><span>${who}</span><b>${what}</b><em>${state}</em></li>`).join('')}</ul><p class="rm__b">${r.box ? `${r.box}<br>` : ''}${r.where}</p></div></div></div>`).join('')}</div>`;

export function mount(host) {
  bindComputeTopologyLinks(host);
  const el = host.querySelector('.rm'), rooms = [...el.querySelectorAll('.rm__r')], buttons = rooms.map((r) => r.querySelector('h3 button'));
  buttons.forEach((b, i) => { b.onclick = () => rooms.forEach((r, k) => { r.toggleAttribute('data-on', k === i); buttons[k].setAttribute('aria-expanded', String(k === i)); r.querySelector('.rm__p').inert = k !== i; }); });
  if (!STILL) new IntersectionObserver((es) => el.toggleAttribute('data-live', es.at(-1).isIntersecting)).observe(el);
}
