// Cats who have kept every tin of fish they ever found, because one day somebody would bring a tin opener. That day is here: lid after lid flies
// off. Under the lid of the shared one is a second one, of another kind, and the opener slips. "A second lid?!" The shelf and the opener say what they stand for.
// That tin is the copy of a Session key for somebody you invite, and only that one: the opener is a quantum computer, the lids are X25519 and
// ML-KEM-768 (X-Wing). Whoever you invited has the key, so both open. Your own copy has no exchange, so it isn't in this picture.
// Never write that somebody tried and failed: this is a picture of two kinds of lids, not a test result.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, outExpo, press, set, timeline } from '../../scenes/scene.js';
import { at, stage } from './crew/parts.js';

const COATS = [['#d98a45', '#f3cf9f'], ['#2b2b33', '#4a4a56'], ['#9aa3b0', '#d9dfe6'], ['#f1e6d2', '#ffffff'], ['#8a6a4c', '#d7bd9b'], ['#5d6573', '#aab3c0']];
/** A cat that sits, its feet on 0,0 and 165 tall. */
const cat = ([coat, light], extra = '') => `<path class="nqt__t" d="M30-12c46 6 58-34 36-58" fill="none" stroke="${coat}" stroke-width="14" stroke-linecap="round"/><path d="M-42 0c-10-62 14-98 42-98s52 36 42 98z" fill="${coat}"/><path d="M-20-4c-4-34 6-58 20-58s24 24 20 58z" fill="${light}"/><ellipse cx="-19" cy="-4" rx="16" ry="10" fill="${light}"/><ellipse cx="19" cy="-4" rx="16" ry="10" fill="${light}"/>
  <g class="nqt__h"><path d="M-40-118l-2-46 30 20zM40-118l2-46-30 20z" fill="${coat}"/><path d="M-34-126l-2-24 17 12zM34-126l2-24-17 12z" fill="#f0a6a0"/><ellipse cy="-114" rx="44" ry="37" fill="${coat}"/><ellipse cy="-101" rx="19" ry="14" fill="${light}"/><g><ellipse cx="-18" cy="-120" rx="11" ry="12.500" fill="#e6f38c"/><ellipse cx="18" cy="-120" rx="11" ry="12.500" fill="#e6f38c"/><g class="nqt__e" fill="#17140f"><ellipse cx="-18" cy="-120" rx="5" ry="9"/><ellipse cx="18" cy="-120" rx="5" ry="9"/></g></g><path d="M-5-107h10l-5 6z" fill="#d9706c"/><path d="M0-101q-5 7-11 3M0-101q5 7 11 3M-28-104l-24-4M-28-98l-23 4M28-104l24-4M28-98l23 4" fill="none" stroke="#17140f" stroke-opacity=".55" stroke-width="2" stroke-linecap="round"/>${extra}</g>`;
const LABELS = ['#d8443a', '#2f8f86', '#e0a02c', '#8d6bd1'], FISH = 'M-24 0c10-15 30-15 40 0-10 15-30 15-40 0zM12 0l17-12v24z';
/** A tin with its foot on 0,0: 132 wide, its rim at -92. */
const tin = (label, words = '') => `<path d="M-66-92v84c0 20 132 20 132 0v-84c0 23-132 23-132 0z" fill="#c9d0d8"/><path d="M-66-76v58c0 20 132 20 132 0v-58c0 20-132 20-132 0z" fill="${label}"/>${words ? `<text y="-25">${words}</text>` : `<path d="${FISH}" transform="translate(-2 -32)" fill="#fff"/>`}`;
const RIM = '<ellipse cy="-92" rx="66" ry="17" fill="#eef1f4"/><ellipse cy="-91" rx="57" ry="12.500" fill="#3a3f49"/>', LID = '<ellipse rx="60" ry="14" fill="#dfe4e9"/><ellipse rx="44" ry="9" fill="none" stroke="#aeb6c0" stroke-width="3"/>';
const SECOND = '<ellipse cy="-93" rx="58" ry="14" fill="#f2b53a"/><path d="M-18-94c-10-14 8-20 18-12 10-8 28-2 18 12 8 12-10 18-18 8-8 10-26 4-18-8z" fill="#a96c12"/>';
const jumper = '<g transform="rotate(-84)"><path d="M-46 0c20-28 60-28 80 0-20 28-60 28-80 0zM26 0l32-22v44z" fill="#8fb7d6"/><circle cx="-26" cy="-4" r="4" fill="#17140f"/></g>';
/** What is in the shared one, and the key of whoever you invited, its bit at 0,0. */
const GOLD = '<g transform="rotate(-84)"><path d="M-46 0c20-30 60-30 82 0-22 30-62 30-82 0zM28 0l32-24v48z" fill="#f2b53a"/><path d="M-6-14q14 14 0 28M8-12q12 12 0 24" fill="none" stroke="#c98a1c" stroke-width="3" stroke-linecap="round"/><circle cx="-28" cy="-4" r="4" fill="#17140f"/></g>';
const KEY = '<g transform="rotate(38)"><path d="M0-6v-86" stroke="#f2b53a" stroke-width="13" stroke-linecap="round"/><path d="M0-8h24M0-30h18" stroke="#f2b53a" stroke-width="11" stroke-linecap="round"/><circle cy="-122" r="28" fill="none" stroke="#f2b53a" stroke-width="13"/></g>';
const HAT = '<path d="M-34-142c6-30 62-30 68 0z" fill="#3f6cae"/><path d="M-40-142h80" stroke="#2c5088" stroke-width="9" stroke-linecap="round"/>';
/** The opener lies on the rim: its wheel cuts, its handle turns. */
const OPENER = '<g class="nqt__q" transform="translate(-122 40)"><rect x="-92" y="-17" width="184" height="34" rx="10"/><text y="6">Quantum computer</text></g><path d="M-4-4l-96-30" stroke="#d8443a" stroke-width="17" stroke-linecap="round"/><path d="M-6 4l-96-6" stroke="#b5342b" stroke-width="13" stroke-linecap="round"/><circle r="17" fill="#8b95a3"/><circle r="6" fill="#eef1f4"/><g class="nqt__cr"><rect x="-32" y="-6" width="64" height="12" rx="6" fill="#4b535f"/></g>';

/** Who sits where: [x, y, size, coat, side]. The back row first. */
const CROWD = [[-930, 372, 0.72, 4], [-770, 366, 0.7, 2], [-590, 372, 0.74, 0], [-450, 364, 0.68, 5], [452, 364, 0.7, 3], [600, 372, 0.74, 1], [760, 366, 0.7, 4], [920, 372, 0.72, 0], [-856, 440, 0.98, 3], [-680, 446, 1, 1], [-520, 440, 0.96, 4], [-352, 446, 0.94, 2], [360, 446, 0.96, 0], [524, 440, 1, 5], [690, 446, 0.96, 2], [860, 440, 1, 3]];
/** What they have kept: two long shelves full, for one day. */
const SHELVES = [[158, 0.62], [262, 0.62]].map(([y, z], row) => `<path d="M-1000 ${y}h2000" stroke="#a97b50" stroke-width="9"/>${Array.from({ length: 23 }, (_, i) => { const k = hash(i, row + 3); return k < 0.12 ? '' : `<g transform="translate(${(-968 + i * 88 + (hash(i, row) - 0.5) * 12).toFixed(0)} ${y - 4}) scale(${z})">${RIM}${tin(LABELS[Math.floor(k * 40) % 4])}<g transform="translate(0 -92)">${LID}</g></g>`; }).join('')}`).join('');
const BENCH = 392, OPENED = [[214, 440], [300, 452], [128, 458]];

const SAY = { first: 'Locked data that was copied long ago, and the computer that can open it.', second: 'The Session key you share in Happier has a second lid, made for exactly that day.', key: 'Their key opens both lids. Your own copy needs no exchange at all.' };
export const html = ({ id, more }) => `${head({ id, more, h2: 'Ready for the<br><span class="nqt__nb">post-quantum</span>&nbsp;era.', p: 'Locked data can be copied now and opened once quantum computers are strong enough. <a href="https://www.cisa.gov/resources-tools/resources/quantum-readiness-migration-post-quantum-cryptography" target="_blank" rel="noopener">Security agencies</a> say to prepare now. So on an encrypted Account, Happier protects Session keys with post-quantum-ready&nbsp;encryption.' })}
  ${stage('nqt', 480, `<g class="nqt__st">${SHELVES}</g><g class="nqt__q nqt__q--s" transform="translate(-292 180)"><path d="M-70-34v20M70-34v20" stroke="#a97b50" stroke-width="4"/><rect x="-104" y="-17" width="208" height="34" rx="6"/><text y="6">Copied, kept for later</text></g>
    <path d="M-1000 368h2000v112h-2000z" class="nqt__fl"/>${Array.from({ length: 21 }, (_, i) => `<path d="M${-1000 + i * 100} 368L${-1500 + i * 150} 480" class="nqt__li"/>`).join('')}<path d="M-1000 402h2000" class="nqt__li"/>
    ${CROWD.map(([x, y, z, c]) => `<g class="nqt__c" transform="translate(${x} ${y}) scale(${z})">${cat(COATS[c])}</g>`).join('')}
    <g class="nqt__c" transform="translate(-6 330) scale(1.12)">${cat(COATS[0], HAT)}</g><rect x="-150" y="${BENCH - 12}" width="300" height="70" rx="8" fill="#9a6a42"/><rect x="-164" y="${BENCH - 14}" width="328" height="16" rx="8" fill="#c08a58"/>
    ${[0, 1, 2].map((i) => `<g class="nqt__n">${RIM}<g class="nqt__in"><g transform="translate(0 -104)">${jumper}</g></g>${tin(LABELS[i])}<g class="nqt__l">${LID}</g></g>`).join('')}
    <g class="nqt__n">${RIM}<g class="nqt__in"><g transform="translate(0 -108)">${GOLD}</g></g>${tin('#3f62d8', 'Shared')}<g class="nqt__l2">${SECOND}</g><g class="nqt__l">${LID}</g></g>
    <path class="nqt__pw" fill="none" stroke="${COATS[0][0]}" stroke-width="24" stroke-linecap="round"/><g class="nqt__o">${OPENER}</g><g class="nqt__key">${KEY}</g>`,
  `<p class="nqt__w nqt__w--a" style="${at(-176, 250)}">X25519</p><p class="nqt__w nqt__w--b" style="${at(178, 292)}">ML-KEM-768</p><p class="nqt__say" style="${at(-6, 124)}">At last!</p>`)}
  <div class="nqt__do"><p aria-live="polite">${SAY.second}</p><div role="group" aria-label="How to open the tins"><button type="button" aria-pressed="true">Use the tin opener</button><button type="button" aria-pressed="false">Use their key</button></div></div>`;

const EACH = 0.72, SHARED = 3 * EACH, END = 9.2;
export function mount(el) {
  const q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], box = q('.nqt'), tins = all('.nqt__n'), cats = all('.nqt__c'), heads = cats.map((c) => c.querySelector('.nqt__h')), eyes = cats.map((c) => c.querySelector('.nqt__e')), tails = cats.map((c) => c.querySelector('.nqt__t')), lids = tins.map((g) => g.querySelector('.nqt__l')), inside = tins.map((g) => g.querySelector('.nqt__in')), second = q('.nqt__l2'), opener = q('.nqt__o'), crank = q('.nqt__cr'), paw = q('.nqt__pw'), key = q('.nqt__key'), say = q('.nqt__say'), [one, two] = all('.nqt__w'), line = q('.nqt__do p'), buttons = all('.nqt__do button'), n = (v) => v.toFixed(1);
  let began = -0.12, mine = false, wide = innerWidth, scene; addEventListener('resize', () => { wide = innerWidth; });
  function frame(now) {
    let t = STILL ? SHARED + 3 : now - began; if (!STILL && t > END) { if (mine) { mine = false; press(buttons, 0); } began = now; t = 0; }
    const small = wide < 820, u = t - SHARED, off = clamp((t - END + 0.3) / 0.3), opened = mine ? clamp((t - 0.55) / 0.5) : 0;
    // Three tins of theirs: pushed in, turned, lid off, pushed on to whoever is hungry. Then the shared one.
    tins.forEach((g, i) => {
      const shared = i === 3, v = mine && shared ? t + 2 : t - i * EACH, come = ease((v + 0.3) / 0.28), lid = mine && shared ? clamp((t - 0.55) / 0.55) : clamp((v - 0.42) / 0.5), go = shared ? 0 : mine ? 1 : ease((v - 0.62) / 0.4), [ox, oy] = OPENED[i] ?? [0, 0], ex = small ? ox * 0.86 : ox;
      const x = lerp(lerp(-330, 0, come), ex, go), y = lerp(BENCH - 18, oy, go) - Math.sin(go * Math.PI) * 46, z = lerp(1, 0.86, go);
      g.style.opacity = shared ? clamp((v + 0.3) / 0.12) * (1 - off) : (mine ? 1 : clamp((v + 0.3) / 0.12)) * (1 - off); g.setAttribute('transform', `translate(${n(x)} ${n(y)}) scale(${z.toFixed(3)})`);
      const popped = lid > 0 || (mine && !shared); lids[i].style.opacity = popped ? clamp((1 - lid) * 3) * (mine && !shared ? 0 : 1) : 1; lids[i].setAttribute('transform', `translate(${n(outExpo(lid) * (i % 2 ? 70 : -80))} ${n(-93 - Math.sin(lid * 2.2) * 150)}) rotate(${n(lid * (i % 2 ? 300 : -260))})`);
      const up = shared ? (mine ? outExpo((t - 0.95) / 0.5) : 0) : mine ? 1 : outExpo((v - 0.45) / 0.4); inside[i].setAttribute('transform', `translate(0 ${n(74 - up * (shared ? 96 : 66) + (up === 1 && !STILL ? Math.sin(now * 5 + i) * 2 : 0))})`); inside[i].style.opacity = up > 0.02 ? 1 : 0;
    });
    // The opener turns on theirs and slips on the second lid of the shared one.
    const trying = !mine && u > 0.95 && u < 2.5, slip = trying ? Math.sin(now * 38) * (1 - Math.abs(((u - 0.95) % 0.52) / 0.52 - 0.5)) * 2.4 : 0, away = mine ? 1 : ease((u - 2.6) / 0.4) * (1 - ease((t - END + 0.5) / 0.4));
    opener.setAttribute('transform', `translate(${n(-58 + slip * 7 - away * 128)} ${n(BENCH - 114 - Math.abs(slip) * 5 + away * 96)}) rotate(${n(slip * 5 - away * 14)})`); crank.setAttribute('transform', `rotate(${n(away ? 20 : now * (trying ? 900 : 620) % 360)})`);
    paw.style.opacity = 1 - clamp(away * 4); paw.setAttribute('d', `M-42 250Q-118 238 ${n(-128 + slip * 7)} ${n(BENCH - 134 - Math.abs(slip) * 5)}`);
    second.style.opacity = opened > 0 ? clamp(1 - opened * 2.6) : 1; second.setAttribute('transform', `translate(${n(-opened * 60)} ${n(-opened * 120)}) rotate(${n(-opened * 40)})`);
    key.style.opacity = mine ? clamp(t / 0.12) * (1 - clamp((t - 1.05) / 0.25)) : 0; key.setAttribute('transform', `translate(${n((1 - ease(t / 0.35)) * 120 + 10)} ${n(BENCH - 104 - (1 - ease(t / 0.35)) * 90)}) rotate(${n(ease((t - 0.35) / 0.25) * -24)})`);
    // Everybody watches the tin on the bench; at the second lid the heads go to one side.
    const puzzled = !mine && u > 1.5 && u < 5.6 ? ease((u - 1.5) / 0.3) : 0, target = u < 0 && !mine ? 60 : 0;
    cats.forEach((c, i) => {
      const x = CROWD[i]?.[0] ?? -6, d = clamp((target - x) / 260, -1, 1), joy = mine ? clamp(1 - Math.abs(t - 1.3) * 1.6) : clamp(1 - Math.abs((t % EACH) - 0.5) * 6) * (u < 0 ? 1 : 0);
      eyes[i].setAttribute('transform', `translate(${n(d * 5)} ${n(i === CROWD.length ? 4 : 2)})`); heads[i].setAttribute('transform', `translate(0 ${n(-joy * 9 * (0.6 + hash(i) * 0.6))}) rotate(${n(puzzled * (i % 2 ? 15 : -13) + Math.sin(now * 1.3 + i * 2) * 1.6)} 0 -80)`); tails[i].setAttribute('transform', `rotate(${n(Math.sin(now * (puzzled ? 1.6 : 3.4) + i * 1.9) * 9)} 30 -12)`);
    });
    const early = !mine && !STILL && u < 0.6; set(say, early ? 'At last!' : 'A second lid?!'); say.classList.toggle('is-on', STILL ? !mine : !mine && (early ? t > 0.7 : u > 1.5) && t < END - 0.4); one.classList.toggle('is-on', STILL || (mine ? t > 0.6 : u > 0.5) && !off); one.toggleAttribute('data-off', !mine && (STILL || u > 0.5)); two.classList.toggle('is-on', STILL || (mine ? t > 0.6 : u > 0.8) && !off);
    set(line, mine ? SAY.key : STILL || u > 0.7 ? SAY.second : SAY.first);
  }
  scene = timeline({ el: box, frame });
  buttons.forEach((b, i) => { b.onclick = () => { mine = i === 1; press(buttons, i); began = scene.t; scene.redraw(); }; });
}
