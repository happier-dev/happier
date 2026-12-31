// Holiday photos from ten years, and one person is in none of them: the one who takes them. You can go through a pile of photos for ever and not notice who is
// missing, just as a list of green tests never says what nobody tests. You see it as soon as the family stands beside it.
import { STILL, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, line, n, on, stage, tell, look, says } from './parts.js';

const H = 640, WHO = ['ana', 'priya', 'sam', 'dog'], NAMES = { ana: 'Ana', priya: 'Priya', sam: 'Sam', dog: 'Biscuit', jonas: 'Jonas' };
const bust = (id, x, y, k) => `<g transform="translate(${x} ${y}) scale(${k}) translate(-60 -132)">${person(id).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</g>`;
const DOG = '<path d="M-34 0q-4-52 34-52t34 52z" fill="#c9945c"/><path d="M-30-70q0-30 30-30t30 30q2 34-30 34t-30-34z" fill="#c9945c"/><path d="M-28-92q-22 4-20 38 14 4 22-20zM28-92q22 4 20 38-14 4-22-20z" fill="#8d5e34"/><ellipse cy="-56" rx="17" ry="13" fill="#f3dcbc"/><ellipse cy="-62" rx="7" ry="5" fill="#2a1d18"/><circle cx="-12" cy="-76" r="4" fill="#2a1d18"/><circle cx="12" cy="-76" r="4" fill="#2a1d18"/><path d="M-4-50q4 14 8 0z" fill="#e2707a"/>';
const dog = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})">${DOG}</g>`;
/** Places, 200 × 140. */
const PLACE = {
  beach: '<path d="M0 0h200v140H0z" fill="#9fd4ea"/><path d="M0 74h200v30H0z" fill="#3f9ec2"/><path d="M0 100q60-12 200 0v40H0z" fill="#f0d9a4"/><circle cx="166" cy="26" r="14" fill="#ffd34d"/>',
  snow: '<path d="M0 0h200v140H0z" fill="#bcd6ee"/><path d="M0 100L52 34l34 40 32-52 82 78v40H0z" fill="#fff"/><path d="M52 34l-14 18 12 6 12-10zM118 22l-15 24 15 7 14-12z" fill="#dbe7f2"/>',
  wood: '<path d="M0 0h200v140H0z" fill="#cfe5c0"/><path d="M20 0h14v110H20zM84 0h10v96H84zM150 0h16v112h-16z" fill="#8a6643"/><path d="M0 96q100-16 200 0v44H0z" fill="#6da35c"/>',
  city: '<path d="M0 0h200v140H0z" fill="#f4d6b8"/><path d="M10 40h34v100H10zM50 22h28v118H50zM126 46h30v94h-30zM162 28h32v112h-32z" fill="#c9785a"/><path d="M92 140V34l12-24 12 24v106z" fill="#a4552f"/>',
  tent: '<path d="M0 0h200v140H0z" fill="#33406a"/><path d="M0 100q90-14 200 0v40H0z" fill="#3f6b4a"/><path d="M118 104l34-56 34 56z" fill="#f0a33b"/><path d="M152 48v56l-12 0z" fill="#c97d1c"/><g fill="#fff"><circle cx="30" cy="22" r="2"/><circle cx="76" cy="14" r="2"/><circle cx="112" cy="34" r="2"/><circle cx="54" cy="44" r="2"/></g>',
  boat: '<path d="M0 0h200v140H0z" fill="#a8dbe6"/><path d="M0 84h200v56H0z" fill="#2f8aa3"/><path d="M96 14v72h-54z" fill="#fff"/><path d="M102 24v62h36z" fill="#e25b4a"/>',
  fair: '<path d="M0 0h200v140H0z" fill="#7a5ba6"/><circle cx="142" cy="58" r="44" fill="none" stroke="#ffd34d" stroke-width="5"/><path d="M142 14v88M98 58h88M111 27l62 62M173 27l-62 62" stroke="#ffd34d" stroke-width="3"/><path d="M0 104h200v36H0z" fill="#4d3a74"/>',
};
const SHOTS = [['beach', 'ana sam', 0], ['snow', 'priya sam dog', 4], ['city', 'ana priya', -3], ['wood', 'sam dog', 2], ['boat', 'ana priya', -2], ['tent', 'priya sam', 3], ['fair', 'ana sam', -4], ['beach', 'dog', 2], ['city', 'sam', -2], ['wood', 'ana priya dog', 3], ['snow', 'ana sam', -3], ['fair', 'priya dog', 2], ['boat', 'sam dog', 4], ['tent', 'ana dog', -2], ['beach', 'priya', 3], ['wood', 'ana sam', -4], ['city', 'priya sam dog', 2], ['snow', 'dog', -2], ['beach', 'ana priya sam', 3], ['tent', 'sam', -3], ['boat', 'priya dog', 2]];
const THUMB = [3, 15];
const crowd = (ids) => ids.split(' ').map((id, i, all) => { const x = 100 + (i - (all.length - 1) / 2) * 52; return id === 'dog' ? dog(x, 144, 0.78) : bust(id, x, 146, 0.66); }).join('');
const photo = ([place, who, tip], i) => { const col = i % 7, row = (i / 7) | 0, x = -870 + col * 290 + (row % 2) * 24 - 12, y = 112 + row * 194; return `<g transform="translate(${x} ${y}) rotate(${tip})"><path d="M-112-82h224v176h-224z" fill="#000" opacity=".18" transform="translate(4 7)"/><path d="M-112-82h224v176h-224z" fill="#fffdf6"/><svg x="-100" y="-70" width="200" height="140" viewBox="0 0 200 140">${PLACE[place]}${crowd(who)}${THUMB.includes(i) ? '<path class="ph-thumb" d="M206 146q-6-46-40-40-20 8-8 40z" fill="#f3b894"/>' : ''}</svg></g>`; };
const face = (id, i) => `<li data-who="${id}"><span>${id === 'dog' ? `<svg viewBox="-50 -106 100 106" aria-hidden="true">${DOG}</svg>` : person(id)}</span><b>${NAMES[id]}</b><small class="ph-a">${id === 'dog' ? 'In most of them' : 'In many of them'}</small><small class="ph-b">In none</small></li>`;
const SAYS = ['<b>Two hundred photos, and every one is fine.</b> Nobody looks at them and thinks that something is missing.', '<b>Jonas is in none of them.</b> He takes the photos. You only see it when the family stands beside them.', '<b>Now he’s in one, too.</b> Press Make a test, and the feature nobody thought of has somebody who looks after it.'];

export const html = `<div class="ph" data-at="2">${stage('ph__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/>${SHOTS.map(photo).join('')}
    <g class="ph-new"><path d="M-226-164h452v350h-452z" fill="#000" opacity=".24" transform="translate(7 12)"/><path d="M-226-164h452v350h-452z" fill="#fffdf6"/><svg x="-206" y="-144" width="412" height="288" viewBox="0 0 200 140">${PLACE.beach}${bust('ana', 40, 146, 0.62)}${bust('jonas', 100, 146, 0.76)}${bust('priya', 156, 146, 0.62)}${dog(186, 142, 0.5)}</svg></g><path class="ph-flash" d="M-1000 0h2000v${H}h-2000z" fill="#fff"/>`,
  `<ul class="ph-fam">${[...WHO, 'jonas'].map(face).join('')}</ul>${says('That’s his thumb.', 84, 152, 'ph-th')}`)}
  ${keys('The photos', ['Look at the photos', 'Who’s missing?', 'Take one of him'], 2)}${line(SAYS, 2)}</div>`;

export function mount(host) {
  const el = host.querySelector('.ph'), ks = [...el.querySelectorAll('.am-k button')], text = el.querySelector('.am-l > span'), fresh = el.querySelector('.ph-new'), flash = el.querySelector('.ph-flash'), th = el.querySelector('.ph-th'), st = el.querySelector('.am-s'); let at = 2, since = 0, held = false, scene;
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = i; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); look(st, 0); put(STILL ? 2 : 0);
  scene = timeline({ el, frame(_, dt) {
    since += dt; if (!held && !STILL && since > [1.5, 3.6, 1e9][at]) put(at + 1);
    const k = at === 2 ? Math.min(1, Math.max(0, (since - 0.35) / 0.45)) : 0, back = 1 + 1.9 * (k - 1) ** 3 + 0.9 * (k - 1) ** 2; fresh.setAttribute('transform', `translate(0 ${n(316 + (1 - k) * 60)}) rotate(${n(-3 - (1 - k) * 12)}) scale(${n(k ? Math.max(0.01, back) : 0)})`);
    flash.style.opacity = at === 2 && !STILL ? Math.max(0, 0.9 - Math.abs(since - 0.3) * 5).toFixed(2) : 0; on(th, 'data-on', at === 1 && since > 1.7);
  } });
}
