// A repository as a flat-pack shop without a manual. The parts lie on the floor with their file names on them; Happier reads them, finds
// out what belongs where, and the shop puts itself together and opens. Choose who may visit it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';

const SERVER = 'hetzner-fsn1';
const DOORS = [
  { label: 'Public link', url: 'bakery-menu.203-0-113-24.sslip.io', note: '<b>Anyone with the link can open it.</b> The name shows the server’s IP. Add your own domain whenever you’re ready.' },
  { label: 'Quick tunnel', url: 'calm-otter-river.trycloudflare.com', note: '<b>Works behind a home router, for a test.</b> No open ports and no Cloudflare account. The link ends when the tunnel stops.' },
  { label: 'Tailnet only', url: `${SERVER}.tail4c2e.ts.net`, note: '<b>Only devices on your tailnet can open it.</b> Nothing is exposed to the internet.' },
];
const STEPS = ['<b>Read the repo.</b> No Dockerfile, no compose file, just your code.', '<b>Plan the build.</b> Railpack writes the build plan for you.', '<b>Build the image.</b> The exact plan is kept in the deploy receipt.', `<b>Start and check health.</b> Healthy on ${SERVER}.`, '<b>Open the address.</b> HTTPS ready.'];
/** Each part: its file, where it lies before the build (from the middle, in px on a wide screen), how it is turned, and when it goes up. */
const PARTS = [
  { file: 'src/', at: [-262, 0, -5], go: 2.2, tag: [0, -86], art: '<rect x="-140" y="-164" width="280" height="154" rx="4" fill="#8f5f3c"/><path d="M-140-126H140M-140-88H140M-140-50H140" stroke="#7a4e30" stroke-width="2"/><rect x="-150" y="-12" width="300" height="12" rx="2" fill="#5d3b24"/>' },
  { file: 'public/', at: [52, 38, -7], go: 2.9, tag: [-52, -84], art: '<rect x="-122" y="-124" width="140" height="82" rx="4" fill="#fbf3e2"/><rect x="-115" y="-117" width="126" height="68" rx="2" fill="#ffcf7a"/><path d="M-100-60c0-13 7-20 17-20s17 7 17 20zM-58-60c0-13 7-20 17-20s17 7 17 20z" fill="#a8652f"/><path d="M-20-60c0-10 5-16 13-16s13 6 13 16z" fill="#c78140"/><rect x="-128" y="-46" width="152" height="8" rx="2" fill="#fbf3e2"/>' },
  { file: 'package.json', at: [92, 10, 7], go: 3.5, tag: [76, -64], art: '<rect x="40" y="-120" width="72" height="110" rx="4" fill="#2f5d50"/><rect x="50" y="-110" width="52" height="46" rx="2" fill="#ffcf7a"/><circle cx="101" cy="-52" r="3.6" fill="#ffd36e"/>' },
  { file: 'next.config.js', at: [382, 134, -3], go: 4.1, tag: [0, -152], art: `<path d="M-146-182H146L160-138H-160z" fill="#fbf3e2"/><path d="${[-146, -87.6, -29.2, 29.2, 87.6].map((x) => `M${x}-182h29.2l2.8 44H${(x * 1.0959).toFixed(1)}z`).join('')}" fill="#d9603b"/>` },
  { file: 'package-lock.json', at: [372, 128, 5], go: 4.7, tag: [0, -208], art: '<rect x="-96" y="-230" width="192" height="42" rx="6" fill="#33241a"/><text x="0" y="-202" text-anchor="middle" class="kt__n">Rye &amp; Co.</text>' },
];
const OPEN = 5.6, LAP = 11;

export const html = `<div class="kt" data-s="open"><svg class="kt__v" viewBox="-600 -262 1200 296" aria-hidden="true"><path d="M-2000 0H2000" stroke="var(--line-2)" stroke-width="2"/>
    <g class="kt__box"><path d="M-590 0v-62h118V0z" fill="#b98a55"/><path d="M-590-62l-24-22h116l26 22zM-472-62l26-20" fill="#d1a56e" stroke="#d1a56e" stroke-width="4" stroke-linejoin="round"/><text x="-531" y="-26" text-anchor="middle">bakery-menu</text></g>
    <g class="kt__no"><rect x="-620" y="-206" width="92" height="106" rx="4" transform="rotate(-6 -574 -153)"/><path d="M-604-180h50M-603-164h50M-602-148h30"/><text x="-574" y="-118" text-anchor="middle">Dockerfile?</text></g>
    ${PARTS.map((p) => `<g class="kt__p" data-up style="--x:${p.at[0]};--y:${p.at[1]};--r:${p.at[2]}deg">${p.art}<g class="kt__t" transform="translate(${p.tag.join(' ')})"><rect x="${-p.file.length * 4.4 - 10}" y="-14" width="${p.file.length * 8.8 + 20}" height="27" rx="6"/><text y="5" text-anchor="middle">${p.file}</text></g></g>`).join('')}
    <g class="kt__o"><rect x="50" y="-104" width="52" height="24" rx="5" fill="#fbf3e2"/><text x="76" y="-87" text-anchor="middle">Open</text></g></svg>
  <p class="kt__u"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.6" rx="1.8" fill="currentColor"/><path d="M5.4 7V5.2a2.6 2.6 0 015.2 0V7" fill="none" stroke="currentColor" stroke-width="1.6"/></svg><span class="ed-reserve"><span>https://${DOORS[0].url}</span>${reserveHTML(DOORS.map((d) => `https://${d.url}`))}</span></p>
  <div class="kt__k"><button type="button" class="go">Build again</button><div role="group" aria-label="Who may open it">${DOORS.map((d, i) => `<button type="button" aria-pressed="${!i}">${d.label}</button>`).join('')}</div></div>
  <p class="kt__s ed-reserve"><span aria-live="polite">${DOORS[0].note}</span>${reserveHTML([...STEPS, ...DOORS.map((d) => d.note)])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.kt'), parts = [...el.querySelectorAll('.kt__p')], [again, ...doors] = el.querySelectorAll('button'), url = el.querySelector('.kt__u span > span'), line = el.querySelector('.kt__s > span'); let door = 0, start = 0, held = false, said = '', scene;
  const draw = (t) => {
    const u = STILL ? 99 : (t - start) * 1.7 + 0.5, open = u > OPEN; parts.forEach((p, i) => p.toggleAttribute('data-up', u > PARTS[i].go)); if ((el.dataset.s === 'open') !== open) el.dataset.s = open ? 'open' : 'build';
    const text = open ? DOORS[door].note : STEPS[u < 1.1 ? 0 : u < 2.2 ? 1 : u < 4.2 ? 2 : u < 5 ? 3 : 4]; if (text !== said) { said = text; line.innerHTML = text; }
  };
  scene = timeline({ el, still: 0, frame(t) { if (!STILL && !held && t - start > LAP) start = t; draw(t); } });
  again.hidden = STILL; again.onclick = () => { held = true; start = scene.t; draw(scene.t); };
  doors.forEach((b, i) => { b.onclick = () => { held = true; door = i; press(doors, i); set(url, `https://${DOORS[i].url}`); draw(scene.t); }; });
}
