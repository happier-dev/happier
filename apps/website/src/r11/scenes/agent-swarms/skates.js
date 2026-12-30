// A roller disco, and new skates for all eight at once. You say it one time. Six put them on and roll; the snake and the fish have no feet,
// and that was said before anybody started. The centipede is still busy.
import { treeMark } from '../../engines/tree-mark.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { PAINT } from './crowd.js';

const S = (d, w, hue, more = '') => `<path d="${d}" fill="none" stroke="${hue}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${more}/>`, F = (d, hue, more = '') => `<path d="${d}" fill="${hue}" ${more}/>`, O = (x, y, r, hue, ry = r) => `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${ry}" fill="${hue}"/>`;
const eye = (x, y, r = 6) => `${O(x, y, r, '#fff')}${O(x + r * 0.3, y, r * 0.55, '#1b1512')}`, logo = (id, x, y, s) => `<g transform="translate(${x - s / 2} ${y - s / 2})" color="#fff" fill="#fff"><svg width="${s}" height="${s}" style="overflow:visible">${treeMark(id).replace('<svg', `<svg width="${s}" height="${s}"`)}</svg></g>`;
const LEGS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => 26 + i * 21);
/** Each stands on y = 230 in a field of 240 x 240, looking to the right. `feet` is where a skate goes. */
const CREW = [
  { name: 'Flamingo', e: 'claude', feet: [104, 136], draw: () => { const c = PAINT.claude; return `${S('M106 150V226', 7, '#c65f38')}${S('M136 150V226', 7, '#c65f38')}${F('M56 118c0-32 34-48 74-46 38 2 52 22 48 44-4 28-34 42-64 42-32 0-58-12-58-40z', c)}${F('M60 112L22 96l14 30z', c)}${S('M162 100c34-14 34-46 14-58-14-8-22 6-16 16', 15, c)}${O(166, 40, 15, c)}${F('M176 34c18 0 24 10 20 26-6-8-14-10-22-12z', '#2b2926')}${eye(168, 36, 5)}${logo('claude', 116, 114, 42)}`; } },
  { name: 'Hedgehog', e: 'opencode', feet: [82, 158], draw: () => `${F('M32 200l-14-20 16-4-8-24 20 2 0-26 20 10 8-26 18 16 14-24 14 22 20-16 6 24 22-8 0 24 22 4-10 60z', '#6d665d')}${F('M150 150c22-8 48 8 66 32 4 8-4 14-14 14h-60z', '#e9cfae')}${O(214, 182, 7, '#1b1512')}${eye(178, 168, 5.5)}${S('M84 200v26M158 200v26', 11, '#cdae88')}${logo('opencode', 96, 166, 40)}` },
  { name: 'Snake', e: 'codex', feet: [], no: true, draw: () => { const c = '#3b8f5a'; return `${S('M20 214c30 14 56-18 84-6s44 18 74 4c26-12 28-44 8-62s-14-44 8-52', 30, c)}${F('M176 92c0-22 18-34 34-30 16 2 24 16 20 28-4 14-22 16-34 14z', c)}${S('M230 84l16 3m0 0l8-6m-8 6l7 6', 3, '#d8404a')}${eye(212, 76, 6.5)}${logo('codex', 58, 212, 24)}`; } },
  { name: 'Ostrich', e: 'antigravity', feet: [98, 142], draw: () => { const c = PAINT.antigravity; return `${S('M100 146L92 188l8 38M138 146l8 40-6 40', 8, '#e8b48f')}${O(112, 118, 62, c, 40)}${F('M52 118c-26-6-36-24-34-42 12 10 24 12 36 14-10-10-14-20-12-34 16 18 34 24 42 34z', '#fff8ec')}${S('M164 104c18-14 14-46 18-66', 11, '#e8b48f')}${O(184, 32, 15, '#e8b48f', 13)}${F('M196 28l22 6-22 8z', '#e58f4f')}${eye(186, 28, 7)}${logo('antigravity', 112, 118, 40)}`; } },
  { name: 'Centipede', e: 'cursor', feet: LEGS, many: true, draw: () => { const c = '#9a6bd0'; return `${LEGS.map((x) => S(`M${x} 186v40`, 6, '#74489f')).join('')}${LEGS.map((x, i) => O(x + 2, 182 - (i === 9 ? 12 : 0), i === 9 ? 25 : 18, i % 2 ? c : '#aa7fdc')).join('')}${S('M212 148c2-14 8-20 16-24M224 150c6-10 12-12 20-12', 4, '#74489f')}${eye(224, 166, 7)}${S('M220 182q8 6 14-1', 3, '#4a2a6c')}${logo('cursor', 122, 182, 22)}`; } },
  { name: 'Crocodile', e: 'codex', feet: [66, 104, 150], draw: () => { const c = '#2f9c7c'; return `${F('M4 206c22-4 30-40 62-46 40-8 80-4 104 8 26 0 54 4 66 16 0 8-8 10-18 10h-60c-20 10-120 12-154 12z', c)}${F('M60 162l12-14 10 13 12-14 10 13 12-14 10 13 12-13 8 14z', '#23806a')}${S('M176 194h50', 3, '#16594a')}${F('M182 194l5 8 5-8 5 8 5-8 5 8 5-8 5 8 5-8z', '#fff')}${O(172, 164, 12, c)}${eye(174, 161, 7)}${S('M66 204v22M104 204v22M150 200v26', 13, '#268469')}${logo('codex', 106, 182, 32)}`; } },
  { name: 'Fish', e: 'grok', feet: [], no: true, draw: () => `${F('M40 128c-18 60 14 102 80 102s98-42 80-102z', 'rgba(190,236,244,.75)')}${F('M46 150c-8 46 20 72 74 72s82-26 74-72c-20 8-34-6-52 0s-34 6-52 0-28 6-44 0z', '#5cc0d3')}${S('M36 128h168', 9, '#fff')}<g class="sw-sk__fish">${F('M76 186c12-22 54-26 74 0-20 26-62 22-74 0z', '#e2562f')}${F('M80 186l-24-16v32z', '#e2562f')}${eye(136, 181, 5.5)}${logo('grok', 110, 186, 18)}</g>` },
  { name: 'Sheep', e: 'claude', feet: [84, 152], draw: () => `${S('M86 180v46M152 180v46', 11, '#38302c')}${[[70, 150, 30], [98, 128, 32], [134, 124, 32], [164, 146, 30], [148, 170, 30], [88, 172, 28], [118, 152, 44]].map(([x, y, r]) => O(x, y, r, '#fff8ec')).join('')}${O(194, 122, 21, '#38302c', 25)}${F('M176 104l-20-8 8 18z', '#38302c')}${O(190, 98, 17, '#fff8ec', 12)}${eye(198, 118, 6)}<g style="--w:1">${logo('claude', 116, 150, 42).replaceAll('#fff', PAINT.claude)}</g>` },
];
const SKATE = `<path d="M-13-24h16l3 9 13 5v9h-34z" fill="#e23b4e"/><path d="M-12-13h13" stroke="#fff" stroke-width="2.6"/><rect x="-16" y="-3" width="37" height="5" rx="2" fill="#fff"/><circle cx="-9" cy="6" r="6.4" fill="#ffd23f"/><circle cx="13" cy="6" r="6.4" fill="#ffd23f"/><circle cx="-9" cy="6" r="2" fill="#7a5510"/><circle cx="13" cy="6" r="2" fill="#7a5510"/>`;
const SAY = ['<b>6 of 8.</b> Two can’t change, and you hear it before you press.', '<b>Done, all at once.</b> The centipede still has a few to go.', '<b>All six have changed.</b> The other two go on as they are.'];

export const html = `<div class="sw-sk"><div class="sw-sk__v">
  <ul class="sw-sk__r">${CREW.map((a) => `<li${a.no ? ' data-no' : ''}><i class="sw-sk__c" aria-hidden="true">${a.no ? '–' : '✓'}</i><svg viewBox="0 0 250 262" role="img" aria-label="${a.name}${a.no ? ', has no feet' : ', on new roller skates'}"><g class="sw-sk__b">${a.draw()}${a.feet.map((x) => `<g class="sw-sk__s" transform="translate(${x} 240)${a.many ? ' scale(.56)' : ''}">${SKATE}</g>`).join('')}</g></svg><small>${a.no ? 'No feet' : ''}</small></li>`).join('')}</ul></div>
  <div class="sw-sk__f"><div class="sw-k"><button type="button" class="sw-go">Take them off</button></div><p class="sw-say ed-reserve"><span role="status">${SAY[2]}</span>${reserveHTML(SAY)}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-sk'), key = el.querySelector('button'), says = el.querySelector('.sw-say span'), all = [...el.querySelectorAll('li')].map((li, i) => ({ li, a: CREW[i], body: li.querySelector('.sw-sk__b'), skates: [...li.querySelectorAll('.sw-sk__s')], fish: li.querySelector('.sw-sk__fish') }));
  let on = STILL, since = STILL ? 20 : 0, held = false, line = 2; const tell = (i) => { if (i === line) return; line = i; says.innerHTML = SAY[i]; };
  const turn = (v) => { on = v; since = STILL ? 20 : 0; set(key, v ? 'Take them off' : 'New skates for all eight'); };
  /** How far one skate is on its foot: 0 still coming, 1 on. The centipede has ten to put on, one after the other. */
  const fit = (a, i, j) => (on ? ease((since - (a.many ? 0.3 + j * 0.42 : 0.12 + i * 0.07 + j * 0.12)) / 0.42) : 1 - ease((since - j * 0.03) / 0.3));
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL) { if (!on && since > 1.3) turn(true); else if (on && since > 11) turn(false); }
    tell(on ? (since > 4.7 ? 2 : since > 1 ? 1 : 0) : 0);
    all.forEach(({ a, body, skates, fish }, i) => {
      let up = 0; skates.forEach((s, j) => { const k = fit(a, i, j), size = a.many ? 0.56 : 1; up += k / skates.length; s.setAttribute('transform', `translate(${(a.feet[j] + (1 - k) * (90 + j * 14)).toFixed(1)} ${(240 - Math.sin(k * Math.PI) * 36).toFixed(1)}) rotate(${((1 - k) * 50).toFixed(1)}) scale(${size})`); s.style.opacity = clamp(k * 3); });
      const ride = on ? ease((since - (a.many ? 4.7 : 0.9 + i * 0.06)) / 0.7) : 0, beat = t * 4.2 + i * 0.7, way = STILL ? 0 : ride * Math.sin(t * 2.1 + i * 0.55) * 15, lean = STILL ? 0 : ride * Math.cos(t * 2.1 + i * 0.55) * 7;
      const idle = STILL ? 0 : a.no ? Math.sin(t * 2.1 + i) * 1.5 : 0; body.setAttribute('transform', `translate(${way.toFixed(1)} ${(-up * (a.many ? 9 : 16) + 16 - Math.abs(Math.sin(beat)) * 5 * ride * (STILL ? 0 : 1)).toFixed(1)}) rotate(${(lean + idle).toFixed(2)} 120 230)`);
      if (fish && !STILL) fish.setAttribute('transform', `translate(${(Math.sin(t * 1.3) * 16).toFixed(1)} ${(Math.sin(t * 2.3) * 5).toFixed(1)})`);
    });
  } });
  key.onclick = () => { held = true; turn(!on); scene.redraw(); };
  if (!STILL) turn(false); scene.redraw();
}
