// A jukebox: one box with every model in it. Everybody picks what they like, everybody can see who put that one on again, and the key to the back
// goes round the landlady's finger. That is a team on one gateway: one account pays, each pick is somebody's.
import { STILL, hash, press, set, timeline } from '../scene.js';
import { mark } from '../markup.js';
import { actor, at, isAgent, line, logo, n1, on, put, quote, rig, say, stage } from '../shared-access/parts.js';

const H = 500, FLOOR = 462;
/** Every song is a maker's model: [logo, name, its colour, how they dance to it]. */
const SONGS = [['gemini', 'Gemini', '#4f8cff', 'sway'], ['claude', 'Claude', '#e58a63', 'hop'], ['openai', 'GPT', '#4fc3a1', 'twist'], ['grok', 'Grok', '#b7a6d8', 'stomp'], ['deepseek', 'DeepSeek', '#5f7dff', 'wave']];
const FOLK = [['sam', -214, 1, FLOOR + 18], ['codex', 216, 1.22, FLOOR + 20], ['jules', 330, 1, FLOOR + 14], ['antigravity', -336, 1.2, FLOOR + 14], ['ben', 566, 0.98, FLOOR + 18], ['kimi', 450, 1.16, FLOOR + 20], ['priya', 690, 0.98, FLOOR + 16]], NAME = { sam: 'Sam', codex: 'Codex', jules: 'Jules', antigravity: 'Antigravity', ben: 'Ben' };
const tube = (d, i) => `<path class="jb-tu" style="--i:${i}" d="${d}" fill="none" stroke-width="13" stroke-linecap="round"/>`;
const BOX = `<ellipse cx="0" cy="${FLOOR + 6}" rx="150" ry="13" fill="#000" opacity=".3"/><path d="M-122 ${FLOOR}V212a122 122 0 0 1 244 0V${FLOOR}z" fill="#7b2b2a"/><path d="M-108 ${FLOOR - 12}V212a108 108 0 0 1 216 0V${FLOOR - 12}z" fill="#a8423a"/>${tube(`M-90 ${FLOOR - 34}V212a90 90 0 0 1 180 0V${FLOOR - 34}`, 0)}${tube(`M-70 ${FLOOR - 34}V214a70 70 0 0 1 140 0V${FLOOR - 34}`, 1)}
  <path d="M-54 288V214a54 54 0 0 1 108 0v74z" fill="#241318"/><g transform="translate(0 226)"><g class="jb-disc"><circle r="45" fill="#15151b"/><circle r="35" fill="none" stroke="#3a3a46" stroke-width="2"/><circle r="28" fill="none" stroke="#3a3a46" stroke-width="2"/><path d="M-42-9A44 44 0 0 1-22-37" stroke="#fff" stroke-opacity=".35" stroke-width="5" fill="none"/></g><circle class="jb-lab" r="20"/>${SONGS.map(([id], i) => `<g class="jb-l" data-l="${i}">${logo(id, 0, 0, 25, '#fff')}</g>`).join('')}</g><path class="jb-pick" d="M60 262L44 232l-14 2" fill="none" stroke="#e9e4d8" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M-54 294h108v44h-108z" fill="#fff3d6"/>${SONGS.map(([id], i) => logo(id, -40 + i * 20, 305, 13, '#7b2b2a')).join('')}${Array.from({ length: 10 }, (_, i) => `<rect class="jb-key" data-i="${i}" x="${-49 + (i % 5) * 20}" y="${315 + (i > 4 ? 11 : 0)}" width="17" height="8" rx="3" fill="#d9a441"/>`).join('')}<path d="M-54 346h108v76h-108z" fill="#5d1f22"/>${[0, 1, 2, 3, 4].map((i) => `<path d="M${-42 + i * 21} 354v60" stroke="#d9a441" stroke-width="5" stroke-linecap="round"/>`).join('')}`;
const NOTE = '<path d="M-6 8V-16l18-5V3" fill="none" stroke-width="5" stroke-linejoin="round"/><ellipse cx="-12" cy="9" rx="8" ry="6" stroke="none"/><ellipse cx="6" cy="4" rx="8" ry="6" stroke="none"/>';
const bottle = (x, y, c, h) => `<path d="M${x - 9} ${y}v-${h}q0-8 5-11v-12h8v12q5 3 5 11v${h}z" fill="${c}"/>`;
const BAR = `<path d="M-1300 0h2600v${FLOOR - 26}h-2600z" fill="var(--wall)"/>${Array.from({ length: 27 }, (_, i) => `<path d="M${-1300 + i * 100} 0v${FLOOR - 26}" stroke="var(--plank)" stroke-width="3"/>`).join('')}<path d="M-1300 ${FLOOR - 30}h2600v110h-2600z" fill="var(--floor)"/>${Array.from({ length: 26 }, (_, i) => `<path d="M${-1300 + i * 104} ${FLOOR - 24}h52v18h-52zM${-1248 + i * 104} ${FLOOR - 6}h52v22h-52zM${-1300 + i * 104} ${FLOOR + 16}h52v30h-52z" fill="var(--tile)"/>`).join('')}
  ${[-880, -560].map((x) => `<path d="M${x - 130} 196h260v9h-260zM${x - 130} 286h260v9h-260z" fill="var(--wood)"/>${Array.from({ length: 7 }, (_, i) => bottle(x - 102 + i * 34, 196, ['#e2654a', '#f0c04a', '#6fb5a0', '#8fb8e8', '#d98bb0'][(i + (x < -700 ? 2 : 0)) % 5], 24 + (i * 7) % 15)).join('')}${Array.from({ length: 6 }, (_, i) => `<path d="M${x - 100 + i * 38} 286v-26h20v26z" fill="#fff" opacity=".5"/>`).join('')}`).join('')}
  <g class="jb-neon" fill="none" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M330 92h210q22 0 22 22v36q0 22-22 22H330q-22 0-22-22v-36q0-22 22-22z"/></g><text class="jb-open" x="435" y="145" text-anchor="middle" font-size="38" font-weight="700" font-family="Inter, sans-serif">All on us</text>
  ${[180, 760, -280, 1060].map((x) => `<path d="M${x} 0v44" stroke="#1b1014" stroke-width="4"/><path d="M${x - 34} 74q4-32 34-32t34 32z" fill="#d9a441"/><path d="M${x - 34} 74h68l70 ${FLOOR - 100}H${x - 104}z" fill="#ffd98a" opacity=".06"/>`).join('')}`;
const COUNTER = `<path d="M-1300 326h850q18 0 18 14v12h-868z" fill="var(--wood-2)"/><path d="M-1300 352h842v${FLOOR - 340}h-842z" fill="var(--wood)"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${-1270 + i * 92} 372h68v72h-68z" fill="#000" opacity=".13"/>`).join('')}<path d="M-690 326v-26h24v26zM-650 326v-22h22v22z" fill="#fff" opacity=".85"/><path d="M-687 326v-14h18v14zM-648 326v-12h18v12z" fill="#f0c04a"/>`;
const RING = '<g class="jb-ring"><circle r="9" fill="none" stroke="#ffd34d" stroke-width="4"/><path d="M-3 9l-7 25M2 9l1 30M6 7l11 23" stroke="#ffd34d" stroke-width="5" stroke-linecap="round"/><path d="M-10 32h7M3 37h8M17 29h7" stroke="#ffd34d" stroke-width="5" stroke-linecap="round"/></g>';
const tell = (song, who) => `<b>${NAME[who]} picked ${SONGS[song][1]}.</b> It counts for ${NAME[who]}, and your one account&nbsp;pays.`;
const ALL = Object.keys(NAME).flatMap((w) => [tell(4, w)]), WHO = ['sam', 'jules', 'codex', 'sam', 'ben', 'antigravity', 'sam'];

export const html = `<div class="jb" data-song="0">${stage(H, `${BAR}${actor('maya', { x: -540, y: 452, k: 1.04, cls: 'jb-boss', held: RING, r: [48, -176], l: [-44, -92] })}${COUNTER}${BOX}${FOLK.slice(1).map(([id, x, k, y], i) => actor(id, { x, y, k, cls: `jb-p jb-p--${i + 1}` })).join('')}${actor('sam', { x: FOLK[0][1], y: FOLK[0][3], k: 1, cls: 'jb-p jb-p--0' })}<g class="jb-notes" fill="none">${[0, 1, 2, 3, 4, 5].map(() => `<g>${NOTE}</g>`).join('')}</g>`,
  `<p class="sa-at jb-now" style="${at(0, 80)}"><small>picked by</small><b>Sam</b></p>${quote('jb-q1', -214, 222, 'My song!')}${quote('jb-q2', -540, 206, 'Sam. Again.', 'r')}`)}
  <div class="sa-k" role="group" aria-label="Pick a model">${SONGS.map(([id, name], i) => `<button type="button" aria-pressed="${!i}">${mark(id)}${name}</button>`).join('')}</div>${line(tell(0, 'sam'), ALL)}</div>`;

const EACH = 2.5;
export function mount(host) {
  const el = host.querySelector('.jb'), $ = (s) => el.querySelector(s), folk = FOLK.map(([id], i) => rig($(`.jb-p--${i}`), id)), boss = rig($('.jb-boss'), 'maya'), ring = $('.jb-ring'), disc = $('.jb-disc'), notes = [...$('.jb-notes').children], keys = [...el.querySelectorAll('.jb-key')], buttons = [...el.querySelectorAll('.sa-k button')], now = $('.jb-now b'), text = $('.sa-say > span'), mine = $('.jb-q1'), again = $('.jb-q2');
  let song = 0, turn = 0, since = STILL ? 1 : 0, hold = 0, sams = 1;
  const play = (k, byHand) => { song = k; since = STILL ? 1 : 0; hold = byHand ? 3 : 0; const who = WHO[turn % WHO.length]; if (who === 'sam') sams += 1; el.dataset.song = k; press(buttons, k); set(now, NAME[who]); say(text, tell(k, who)); const f = FOLK.findIndex((x) => x[0] === who); mine.style.setProperty('--x', FOLK[f][1]); mine.style.setProperty('--y', FOLK[f][3] - (isAgent(who) ? 218 : 240)); };
  buttons.forEach((b, k) => { b.onclick = () => { turn += 1; play(k, true); if (STILL) frame(0, 0); }; });
  function frame(t, dt) {
    if (!STILL) { since += dt; if (since > EACH + hold) { turn += 1; play((song + 1) % 5); } }
    const who = WHO[turn % WHO.length], how = SONGS[song][3], beat = t * 7.4;
    folk.forEach((p, i) => {
      const [id, x, k, y] = FOLK[i], bot = isAgent(id), top = bot ? -128 : -196, low = bot ? -20 : -58, mid = bot ? -60 : -112, b = beat + i * 0.5, picks = id === who && since < 0.7; let to;
      if (how === 'sway') to = { x: x + Math.sin(b / 2) * 13, y, turn: Math.sin(b / 2) * 8, l: [-46, mid + Math.sin(b / 2) * 22], r: [46, mid - Math.sin(b / 2) * 22] };
      else if (how === 'hop') to = { x, y: y - Math.abs(Math.sin(b / 2)) * 24, turn: 0, l: [-44, top + 20], r: [44, top + 20] };
      else if (how === 'twist') to = { x: x + Math.sin(b) * 5, y: y + 2, turn: Math.sin(b) * 5, l: [-20 + Math.sin(b) * 34, mid], r: [20 + Math.sin(b) * 34, mid] };
      else if (how === 'stomp') to = { x, y: y - Math.max(0, Math.sin(b / 2)) * 9, turn: Math.sign(Math.sin(b / 2)) * 6, l: [-42, Math.sin(b / 2) > 0 ? top : low], r: [42, Math.sin(b / 2) > 0 ? low : top] };
      else to = { x, y: y - Math.abs(Math.sin(b / 2)) * 7, turn: Math.sin(b / 4) * 4, l: [-48, mid + Math.sin(beat / 2 + i) * 60], r: [48, mid + Math.sin(beat / 2 + i + 1.4) * 60] };
      if (picks) { to.r = [44, top]; to.y = y - Math.sin(since / 0.7 * Math.PI) * 26; } if (STILL) to.y = y; p.pose({ ...to, k });
    });
    boss.pose({ x: -540, y: 452 - Math.abs(Math.sin(beat / 2)) * 4, k: 1.04, turn: Math.sin(beat / 4) * 2.4, r: [48 + Math.cos(beat) * 5, -176 + Math.sin(beat) * 5], l: [-44, -92] }); put(ring, `rotate(${n1(beat * 57.3 % 360)})`);
    put(disc, `rotate(${n1(t * 190 % 360)})`); keys.forEach((k, i) => k.setAttribute('fill', since < 0.32 && i % 5 === song ? '#fff' : '#d9a441'));
    notes.forEach((g, i) => { const u = (t * 0.38 + i / 6) % 1, s = i % 2 ? 1 : -1; g.style.opacity = n1(Math.sin(u * Math.PI)); put(g, `translate(${n1(s * (90 + u * 130 + hash(i) * 40))} ${n1(250 - u * 190 + Math.sin(u * 9 + i) * 12)}) rotate(${n1(Math.sin(u * 8 + i) * 18)}) scale(${n1(0.7 + u * 0.4)})`); });
    on(mine, 'data-on', since > 0.04 && since < 1.05); on(again, 'data-on', who === 'sam' && sams > 1 && since > 0.7 && since < 2.2);
  }
  play(0); frame(0, 0); timeline({ el, frame });
}
