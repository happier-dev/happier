// Everybody pushes, and the van doesn't move. Then somebody walks past with an ice cream and says the one thing that helps: the handbrake is on.
// That is how it goes here, too: a good sentence in the right place often moves more than an evening of pushing.
import { STILL, clamp, ease, hash, timeline } from '../scene.js';
import { actor, guest, inside, keys, near, on, quote, range, rig, say, stage, tell } from './parts.js';

const H = 480, ROAD = 440, TILE = 1300;
/** Who pushes: [id, x, size]. */
const CREW = [['jonas', -330, 1.12], ['codex', -452, 1.16], ['priya', -575, 1.12], ['claude', -700, 1.16], ['sam', -820, 1.1]];
const wheel = (x) => `<g transform="translate(${x} -34)"><g class="vn-w"><circle r="36" fill="#23262f"/><circle r="19" fill="#e8ebf0"/><path d="M0-15V15M-15 0H15" stroke="#9aa3ad" stroke-width="5"/></g></g>`;
/** The van, its back at x -270, its nose at 270, standing on y 0. */
const VAN = `<g class="vn-body"><path d="M-270-52v-150q0-40 40-40h380q26 0 40 24l52 92q28 6 28 34v40z" fill="#ff7f50"/><path d="M-270-128h512l26 16q2 8 2 20v8h-540z" fill="#fff6e6"/><path d="M-246-222h120v74h-120zM-108-222H12v74h-120z" fill="var(--glass)"/><path d="M30-222h112q12 0 18 10l36 64H30z" fill="var(--glass)"/><g class="vn-driver" transform="translate(86 -36) scale(.72)">${guest(17)}</g><path d="M30-148h166l14 24H30z" fill="#ff7f50"/><path d="M-270-128h512l12 8h-524z" fill="#e2683c"/><rect x="-286" y="-72" width="574" height="18" rx="9" fill="#c9cfd8"/><circle cx="256" cy="-92" r="13" fill="#fff3b0"/><rect x="-270" y="-108" width="14" height="28" rx="5" fill="#d8443a"/><path d="M-250-242v-18q0-8 8-8h210q8 0 8 8v18" fill="none" stroke="#6b4a2c" stroke-width="8"/><path d="M-230-268h90v-34h-90zM-130-268h84v-22h-84z" fill="#3f9b74"/><path d="M-185-302v34" stroke="#ffd34d" stroke-width="7"/><circle cx="-88" cy="-302" r="17" fill="#ffd34d"/></g>${wheel(-160)}${wheel(170)}`;
const tile = (dx) => `<g transform="translate(${dx} 0)">${range(5, (i) => { const x = -520 + i * 260, k = 0.8 + hash(i, 3) * 0.5; return i % 2 ? `<g transform="translate(${x} 356) scale(${k.toFixed(2)})"><path d="M-6 0v-44h12V0z" fill="#8a5a34"/><circle cy="-84" r="48" fill="var(--tree)"/><circle cx="-30" cy="-58" r="30" fill="var(--tree)"/><circle cx="32" cy="-60" r="32" fill="var(--tree)"/></g>` : `<g transform="translate(${x} 356) scale(${k.toFixed(2)})"><path d="M-6 0v-30h12V0z" fill="#8a5a34"/><path d="M0-170L40-24H-40z" fill="var(--fir)"/></g>`; }).join('')}<g transform="translate(-20 356)"><path d="M-7 0h14v-104h-14z" fill="#b98a55"/><path d="M-70-104H56l22 20-22 20H-70z" fill="#fff6e6"/><text x="-4" y="-77" text-anchor="middle" font-size="20" font-weight="700" fill="#3a2a1a">The lake</text></g></g>`;
const dashes = range(29, (i) => `<path d="M${-1950 + i * 130} 462h70" stroke="var(--dash)" stroke-width="8" stroke-linecap="round"/>`).join('');
const ICE = '<path d="M-10 0h20L0 30z" fill="#d99a4a"/><circle cy="-7" r="14" fill="#ff9db4"/><circle cy="-24" r="11" fill="#fff6e6"/>';
const ART = `<path d="M-1300 0h2600v360h-2600z" fill="var(--sky)"/><path d="M-1300 300q220-150 520-70t520-60 560 50 460-70 540 90v160h-2600z" fill="var(--hill)"/><path d="M-1300 340q400-50 900-10t800-20 900 20v80h-2600z" fill="var(--grass)"/><g class="vn-land">${[-2, -1, 0, 1, 2].map((i) => tile(i * TILE)).join('')}</g><path d="M-1300 392h2600v100h-2600z" fill="var(--road)"/><path d="M-1300 386h2600v10h-2600z" fill="var(--edge)"/><g class="vn-dash">${dashes}</g>
  ${CREW.map(([id, x, k]) => actor(id, { x, y: ROAD, k, cls: 'vn-a', attrs: ` data-w="${id}"` })).join('')}<g class="vn" transform="translate(60 ${ROAD})">${VAN}</g>${actor('ana', { x: 560, y: ROAD + 24, k: 1.24, cls: 'vn-ana', held: ICE })}
  <g class="vn-puff" fill="var(--puff)">${range(9, () => '<circle r="8"/>').join('')}</g>`;
const SAYS = ['<b>All five push.</b> The van stays where it is.', '<b>“The handbrake’s on.”</b> You don’t have to push. Say what you&nbsp;see.', '<b>It rolls.</b> One good sentence did&nbsp;that.'];

export const html = `${stage('vnn', H, ART, `${quote('One, two, and …', -452, 138, 'vn-q')}${quote('Harder!', -700, 120, 'vn-q')}${quote('The handbrake’s on.', 560, 112, 'vn-q vn-tip')}${quote('Oh.', 150, 92, 'vn-q vn-oh')}${quote('Wait for us!', -575, 118, 'vn-q')}`)}
  ${keys('Help the van', ['Push harder', 'Say what you see'], -1).replaceAll(' aria-pressed="false"', '')}${say(SAYS)}`;

/** Seconds: they have been pushing for a while, she comes, she says it, the driver sees it, it rolls, and at the next stop it is on again. */
const T = { come: 0.2, stand: 1.3, tip: 1.6, oh: 2.6, roll: 3.1, stop: 6.6 };
export function mount(host) {
  const el = host.querySelector('.vnn'), $ = (s) => el.querySelector(s), van = $('.vn'), body = $('.vn-body'), wheels = [...el.querySelectorAll('.vn-w')], land = $('.vn-land'), dash = $('.vn-dash'), puff = [...$('.vn-puff').children], quotes = [...el.querySelectorAll('.vn-q')], [harder, tell_] = host.querySelectorAll('.sg-k button'), text = host.querySelector('.sg-say span');
  const crew = CREW.map(([id, x, k], i) => { const r = rig($(`.vn-a[data-w="${id}"]`), id); r.pose({ x, y: ROAD, k }); return { id, x, i, r, bot: id === 'claude' || id === 'codex' }; }), ana = rig($('.vn-ana'), 'ana'); ana.pose({ x: near(560, 292), y: ROAD + 24, k: 1.24 });
  /** Where she stops: beside the van, or in front of its lights on a phone. */
  const HERS = near(560, 292); $('.vn-tip').style.left = `${HERS}px`; inside(el);
  let now = STILL ? T.tip + 0.5 : 0, far = 0, speed = 0, hard = 0;
  function frame(t, dt) {
    now += dt; hard = Math.max(0, hard - dt); if (now > T.stop) now = 0;
    const rolls = now > T.roll, end = clamp((T.stop - now) / 0.35); speed = rolls ? 620 * ease((now - T.roll) / 0.9) * ease(end) : 0; far += speed * dt;
    const at = far % TILE; land.setAttribute('transform', `translate(${(-at * 1).toFixed(1)} 0)`); dash.setAttribute('transform', `translate(${(-(far % 130)).toFixed(1)} 0)`);
    const strain = rolls ? 0 : 1 + (hard > 0 ? 1.8 : 0), jig = Math.sin(t * 31) * strain * 1.3, brake = rolls && end < 1 && end > 0 ? 1 : 0; van.setAttribute('transform', `translate(${(60 + jig + (rolls ? 46 * ease((now - T.roll) / 0.6) * end : 0)).toFixed(1)} ${ROAD})`); body.setAttribute('transform', `rotate(${(brake * 1.6 - strain * 0.35 + (rolls ? Math.sin(t * 13) * 0.5 : Math.sin(t * 23) * strain * 0.3)).toFixed(2)})`); wheels.forEach((w) => w.setAttribute('transform', `rotate(${((far / 36) * 57.3).toFixed(1)})`));
    crew.forEach(({ x, i, r, bot }) => {
      const run = Math.sin(t * 15 + i * 1.3), push = Math.sin(t * 6.5 + i * 0.4), reach = bot ? 58 : 76, high = bot ? -84 : -128, back = rolls ? ease((now - T.roll) / 0.5) * end : 0;
      r.pose({ x: x + jig * 0.6 + (rolls ? 0 : push * 5) - back * (24 + i * 9), y: ROAD - (rolls ? Math.abs(run) * 26 * back : 0), turn: (1 - back) * (13 + push * 2 + strain) + back * 6, l: rolls ? [-20 - run * 34, high + 26] : [reach - 10, high - 4], r: rolls ? [30 + run * 34, high + 20] : [reach, high + 14], bend: rolls ? [-1, 1] : [1, 1] });
    });
    // She walks in from the right, and stays behind with the trees when it rolls.
    const come = ease((now - T.come) / (T.stand - T.come)), ax = HERS + (1 - come) * 620 - (rolls ? (now - T.roll) * 520 * ease((now - T.roll) / 0.9) : 0), walks = now < T.stand && !STILL; ana.node.style.visibility = ax < -1500 || now < T.come * 0.5 ? 'hidden' : '';
    ana.pose({ x: ax, y: ROAD + 24 - (walks ? Math.abs(Math.sin(now * 11)) * 12 : 0), turn: walks ? Math.sin(now * 11) * 3 : 0, l: now > T.tip && now < T.roll + 1 ? [-72, -150 + Math.sin(t * 7) * 4] : [-34, -66], r: [40, -112 - (now > T.oh ? Math.max(0, Math.sin(t * 2.4)) * 34 : 0)] });
    puff.forEach((c, i) => { const u = (t * (rolls ? 1.4 : 1.1) + i / 9) % 1, a = i % CREW.length; c.setAttribute('cx', (CREW[a][1] - 24 - u * (rolls ? 130 : 46)).toFixed(1)); c.setAttribute('cy', (ROAD + 4 - u * 22).toFixed(1)); c.setAttribute('r', (4 + u * (hard ? 16 : 10)).toFixed(1)); c.style.opacity = ((1 - u) * (STILL ? 0 : 0.8)).toFixed(2); });
    const q = [!rolls && now > 0.1 && now < 1.5 && !hard, !rolls && hard > 0, now > T.tip && now < T.roll + 0.35, now > T.oh && now < T.roll + 0.8, now > T.roll + 1 && now < T.stop - 0.5]; quotes.forEach((s, i) => on(s, 'data-on', q[i]));
    tell(text, SAYS[rolls ? 2 : now > T.tip ? 1 : 0]);
  }
  harder.onclick = () => { if (now > T.roll || now > T.tip) now = STILL ? 0.3 : 0.2; hard = STILL ? 0 : 1.6; now = Math.min(now, 0.35); if (STILL) frame(0, 0); };
  tell_.onclick = () => { hard = 0; now = STILL ? T.tip + 0.5 : T.tip; if (STILL) frame(0, 0); };
  frame(0, 0); timeline({ el, frame });
}
