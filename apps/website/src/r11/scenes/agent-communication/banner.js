// "Is it Anne or Anna?" One letter of the birthday banner is missing. The one who asks can sit there and wait, or chalk in what it thinks and get the rest of
// the party ready. Your answer changes one letter, not the afternoon.
import { STILL, clamp, ease, outExpo, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, round, says, shadow, stage, tell } from './parts.js';

const H = 690, F = 632, FLAG = ['#e5794e', '#f2c14e', '#5fb0b8', '#c05f8a', '#63b071', '#7a6fd0'];
const flag = (x, y, w, h, c, i) => `<g transform="translate(${n(x)} ${n(y)})"><path d="M${-w / 2} 0h${w}v${h}l-${w / 2}-${w * 0.24}-${w / 2} ${w * 0.24}z" fill="${FLAG[i % 6]}"/><text y="${h * 0.69}" font-size="${n(w * 0.72)}">${c}</text></g>`;
/** The first row hangs on a string that sags a little in the middle. */
const sag = (x) => 65 * (1 - (x / 1000) ** 2) - 1;
const TOP = [...'HAPPY BIRTHDAY'].map((c, i) => (c === ' ' ? '' : flag(-481 + i * 74, sag(-481 + i * 74), 64, 84, c, i))).join('');
const NAME = [...'ANN'].map((c, i) => flag(-180 + i * 120, 218, 106, 134, c, i + 2)).join('');
const BALLOONS = [[-560, 300, 0], [-500, 236, 3], [-440, 320, 1], [500, 260, 2], [566, 330, 5], [-820, 260, 4], [-760, 180, 1], [820, 210, 0], [880, 300, 3], [-900, 350, 2], [760, 330, 4]];
const balloon = ([x, y, c]) => `<g transform="translate(${x} ${y})"><g class="bn-ball"><path d="M0 52q12 60-4 ${F - y - 110}" fill="none" stroke="var(--string)" stroke-width="3"/><path d="M0 52C-34 40-46 10-44-10A44 46 0 0 1 44-10C46 10 34 40 0 52z" fill="${FLAG[c]}"/><path d="M-7 60l7-10 7 10z" fill="${FLAG[c]}"/><path d="M-26-16q4-20 20-24" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".55"/></g></g>`;
const CAKE = `<g class="bn-cake"><path d="${round(-78, -58, 156, 58, 10)}" fill="#a8623e"/><path d="M-78-46q0-14 14-14h128q14 0 14 14v8q-13 14-26 0-13 18-26 0-13 14-26 0-13 18-26 0-13 14-26 0-13 14-26 0z" fill="#ffe9ef"/><path d="${round(-50, -104, 100, 48, 9)}" fill="#a8623e"/><path d="M-50-92q0-14 14-14h72q14 0 14 14v6q-12 14-25 0-12 16-25 0-12 14-25 0-13 14-25 0z" fill="#ffe9ef"/>${[-28, 0, 28].map((x) => `<path d="M${x}-104v-22" stroke="#5fb0b8" stroke-width="6"/><path class="bn-fire" d="M${x}-128q-8-8 0-20 8 12 0 20z" fill="#f4a52c"/>`).join('')}</g>`;

const WAIT = '<b>It asks, and waits.</b> The right thing when it can’t do anything without you. Here, the cake is waiting, too.', GO = '<b>“I’ll go on with Anne.”</b> You see what it assumes, and everything else gets done in the meantime.', DONE = '<b>One letter changes.</b> The balloons, the cake and the garlands were right all along.';
export const html = `<div class="bn" data-at="done">${stage('bn__s', H, `<path d="M-1000 0h2000v${F - 40}h-2000z" fill="var(--wall)"/><g fill="var(--dot)">${Array.from({ length: 60 }, (_, i) => `<circle cx="${-960 + (i % 15) * 137 + (Math.floor(i / 15) % 2) * 68}" cy="${70 + Math.floor(i / 15) * 140}" r="7"/>`).join('')}</g><path d="M-1000 ${F - 40}h2000v${H - F + 40}h-2000z" fill="var(--floor)"/><path d="M-1000 ${F - 52}h2000v14h-2000z" fill="var(--skirt)"/>
    <path d="M-1000 0Q0 130 1000 0" fill="none" stroke="var(--string)" stroke-width="4"/><g class="bn-tx">${TOP}<path d="M-1000 150Q0 280 1000 150" fill="none" stroke="var(--string)" stroke-width="4"/>${NAME}<g transform="translate(180 218)"><path class="bn-blank" d="M-53 0h106v134l-53-25-53 25z"/><text class="bn-last" y="93" font-size="76">A</text></g></g>
    ${BALLOONS.map(balloon).join('')}
    ${shadow(-150, F + 8, 250)}<path d="M-380 ${F - 108}h460l-12 24h-436z" fill="var(--table)"/><path d="M-352 ${F - 84}h22v92h-22zM30 ${F - 84}h22v92h-22z" fill="var(--leg)"/><g transform="translate(-60 ${F - 108})">${CAKE}</g>${[-330, -250, -180].map((x, i) => `<g class="bn-hat" transform="translate(${x} ${F - 108})"><path d="M-24 0l24-60 24 60z" fill="${FLAG[i * 2]}"/><circle cy="-62" r="8" fill="#fff"/></g>`).join('')}
    <g stroke="var(--ladder)" stroke-width="13" stroke-linecap="round" fill="none"><path d="M256 ${F}L300 ${F - 196}M416 ${F}L372 ${F - 196}M262 ${F - 32}h148M276 ${F - 84}h120M288 ${F - 136}h96"/></g><path d="${round(284, F - 212, 104, 20, 7)}" fill="var(--ladder)"/><g class="bn-up" transform="translate(336 ${F - 210})">${figure('opencode')}</g>${limbs('opencode', 336, F - 210, 'bn-a')}
    <g class="bn-help"><g transform="translate(-440 ${F + 6})">${figure('codex')}</g>${limbs('codex', -440, F + 6, 'bn-b')}</g>`,
  `${says('<i>Anne or </i>Anna?', 352, F - 384, 'bn-1')}${says('<i>I’ll go on with </i>Anne.', 352, F - 384, 'bn-2')}<p class="ac-q bn-3 bn-you" style="--x:0;--y:${H - 18}" aria-hidden="true">Anna. With an A.</p>`)}
  ${keys('What the agent does', ['Wait for me', 'Carry on', '“Anna, with an A”'], 2)}${line([DONE, WAIT, GO])}</div>`;

export function mount(host) {
  const el = host.querySelector('.bn'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), last = el.querySelector('.bn-last'), balls = g('.bn-ball'), hats = g('.bn-hat'), cake = el.querySelector('.bn-cake'), fires = g('.bn-fire'), arms = el.querySelector('.bn-a'), help = el.querySelector('.bn-b'), q = [1, 2, 3].map((k) => el.querySelector(`.bn-${k}`)), body = el.querySelector('.bn-up');
  let at = 0, since = 0, held = false, party = 0, scene;
  const put = (i, by) => { at = i; since = 0; if (by) held = true; el.dataset.at = ['wait', 'go', 'done'][i]; last.textContent = ['?', 'E', 'A'][i]; press(ks, i); tell(text, [WAIT, GO, DONE][i], held); if (STILL) { party = i ? 1 : 0; scene?.redraw(); } };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(STILL ? 2 : 0);
  const X = 336, Y = F - 210;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [1.7, 3.4, 4][at]) put((at + 1) % 3);
    if (!STILL) party = clamp(party + (at ? dt / 1.9 : -dt / 0.3));
    const pop = (i, m) => outExpo((party * m - i) / 1.4);
    balls.forEach((b, i) => { const k = STILL ? party : pop(i * 0.6, 8); b.setAttribute('transform', `translate(${n(STILL ? 0 : Math.sin(t * 1.3 + i * 1.7) * 7)} ${n((1 - k) * (F - BALLOONS[i][1] + 40))}) scale(${n(Math.max(0.01, k))})`); });
    hats.forEach((h, i) => { h.style.opacity = party > 0.25 + i * 0.12 ? 1 : 0; }); const c = ease((party - 0.45) / 0.3); cake.setAttribute('transform', `translate(0 ${n((c - 1) * 60)})`); cake.style.opacity = c; if (!STILL) fires.forEach((f, i) => { f.setAttribute('transform', `translate(${n(Math.sin(t * 14 + i) * 1.4)} 0)`); });
    const [l, r] = arms.children, fix = at > 0 && (STILL || since < 0.8); move(body, `translate(${X} ${Y}) rotate(${n(at === 0 && !STILL ? Math.sin(t * 2) * 2 : fix ? -5 : 0)})`); reach(l, 'opencode', X, Y, -1, ...(fix ? [X - 84, Y - 100] : at ? [X - 62, Y - 78] : [X - 24, Y - 28])); reach(r, 'opencode', X, Y, 1, ...(at === 0 ? [X + 24, Y - 28] : [X + 40, Y - 24]));
    const [hl, hr] = help.children, lift = STILL ? 0 : Math.sin(t * 7) * 10; if (party > 0.05 && party < 1 && !STILL) { reach(hl, 'codex', -440, F + 6, -1, -492, F - 104 + lift); reach(hr, 'codex', -440, F + 6, 1, -388, F - 104 - lift); } else { reach(hl, 'codex', -440, F + 6, -1, -480, F - 16); reach(hr, 'codex', -440, F + 6, 1, ...(party ? [-394, F - 124] : [-400, F - 16])); }
    [at === 0, at === 1, at === 2].forEach((v, i) => on(q[i], 'data-on', v && (STILL || since > 0.12)));
  } });
}
