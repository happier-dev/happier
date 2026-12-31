// Fairy lights along a whole street at dusk, and everybody knows them: one bulb goes, and everything is dark from the first house to the last. One new bulb, and the
// street is back. (Work shows pieces that one thing stopped as one card: a sign-in, a limit, a computer that is off, a question.)
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { at, bot, keys, kind, line, on, put, quote, say, stage } from './parts.js';

const HOUSES = Array.from({ length: 11 }, (_, i) => ({ x: -1250 + i * 250, h: [188, 226, 170, 208, 240, 196, 218, 176, 232, 200, 184][i], c: `var(--h${i % 4})` })), GROUND = 486;
/** The string hangs from gable to gable; its bulbs in order. */
const TOPS = HOUSES.map(({ x, h }) => [x, GROUND - h - 74]), COLOURS = ['#ffd45a', '#ff7a6b', '#7fe0b0', '#8fb6ff', '#ffa94d', '#f3a5ff'];
const BULBS = TOPS.slice(1).flatMap(([x, y], i) => { const [a, b] = TOPS[i]; return Array.from({ length: 11 }, (_, k) => { const u = (k + 0.5) / 11; return [a + (x - a) * u, b + (y - b) * u + Math.sin(u * Math.PI) * 58]; }); });
const BAD = Math.floor(BULBS.length / 2) - 1, [BX, BY] = BULBS[BAD];
const WHY = [
  ['Signed out', '<b>Codex is signed out.</b> 84 pieces wait for that one thing. You sign in once.'],
  ['A limit', '<b>The Codex account has reached its limit.</b> 61 pieces wait for that one account.'],
  ['A computer is off', '<b>build-1 is off.</b> 48 pieces wait until it’s back.'],
  ['A question', '<b>“Which date format?”</b> 30 pages wait for that one answer.'],
], ON = '<b>And everybody goes on.</b> Where they had stopped.', SAYS = [...WHY.map((w) => w[1]), ON];
const windows = (x, h, i) => Array.from({ length: 6 }, (_, k) => (k === 4 ? '' : `<path class="bb-w" style="--d:${(Math.abs(x + (k % 3) * 50 - 50) / 900).toFixed(2)}s" d="M${x - 78 + (k % 3) * 58} ${GROUND - h + 26 + Math.floor(k / 3) * 74}h40v44h-40z"/>`)).join('') + `<path d="M${x - 22} ${GROUND}v-66h44v66z" fill="var(--door)"/>${i % 3 === 1 ? `<path d="M${x + 50} ${GROUND - h - 40}v-46h24v62z" fill="var(--door)"/>` : ''}`;
const BACK = `<path d="M-1300-80h2600v700h-2600z" fill="var(--sky)"/>${Array.from({ length: 46 }, (_, i) => `<circle cx="${(hash(i, 1) * 2600 - 1300).toFixed(0)}" cy="${(hash(i, 2) * 200 - 10).toFixed(0)}" r="${(0.8 + hash(i, 3) * 1.4).toFixed(1)}" fill="#fff" opacity=".8"/>`).join('')}<path d="M-1300 330q200-90 460-30t520-40 560 50 480-50 580 40v240h-2600z" fill="var(--far)"/>
  ${HOUSES.map(({ x, h, c }, i) => `<path d="M${x - 104} ${GROUND}v-${h}h208v${h}z" fill="${c}"/><path d="M${x - 122} ${GROUND - h + 4}L${x} ${GROUND - h - 74}l122 78z" fill="var(--roof)"/>${windows(x, h, i)}`).join('')}<path d="M-1300 ${GROUND}h2600v140h-2600z" fill="var(--snow)"/><path d="M-1300 ${GROUND + 34}q650-20 1300 0t1300 0v90h-2600z" fill="var(--snow-2)"/>`;
const LADDER = '<svg viewBox="0 0 60 330" aria-hidden="true"><path d="M10 0L4 330M50 0l6 330" stroke="#a8763f" stroke-width="8" stroke-linecap="round"/><path d="M10 26h40M10 66h41M9 106h42M9 146h43M8 186h45M8 226h46M7 266h47M7 306h48" stroke="#c69254" stroke-width="7"/></svg>';
const FOLK = Array.from({ length: 34 }, (_, i) => [(i - 16.5) * 76 + (hash(i, 8) - 0.5) * 30, 520 + (i % 3) * 22]).filter(([x]) => Math.abs(x - BX) > 74);

export const html = `<div class="bb" data-on>${stage(580, BACK, `${FOLK.map(([x, y], i) => put('bb__a', x, y, 62, bot(kind(i * 7 + 1)), ` data-i="${i}"`)).join('')}${put('bb__l', BX, 540, 60, LADDER)}${put('bb__h', BX - 4, 362, 80, bot('claude'))}
    ${quote('bb__q', -330, 398, 'Was that me?')}${quote('bb__q', 300, 398, 'Hello?')}${quote('bb__q', BX + 34, 214, 'It’s this one.')}
    <button type="button" class="bb__b" style="left:${(BX - 30).toFixed(1)}px;bottom:calc(var(--h) * 1px - ${(BY + 36).toFixed(1)}px)" aria-label="Put in a new bulb"></button>`,
    `<path d="${TOPS.map(([x, y], i) => (i ? `Q${(x + TOPS[i - 1][0]) / 2} ${((y + TOPS[i - 1][1]) / 2 + 116).toFixed(0)} ${x} ${y}` : `M${x} ${y}`)).join('')}" fill="none" stroke="var(--wire)" stroke-width="3"/>${BULBS.map(([x, y], i) => `<g class="bb-b${i === BAD ? ' bb-b--bad' : ''}" style="--c:${COLOURS[i % 6]};--d:${(Math.abs(i - BAD) * 0.012).toFixed(3)}s" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><circle class="bb-g" r="19"/><path d="M-4-2h8v6h-8z" fill="#39415c"/><path class="bb-c" d="M-6 4q0-2 6-2t6 2c4 7-2 15-6 17-4-2-10-10-6-17z"/></g>`).join('')}`)}
  ${keys('What stopped them', WHY.map((w) => w[0]))}${line(ON, SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.bb'), all = (s) => [...el.querySelectorAll(s)], folk = all('.bb__a'), hero = el.querySelector('.bb__h'), quotes = all('.bb__q'), buttons = all('.pa-k button'), bulb = el.querySelector('.bb__b'), text = el.querySelector('.pa-say > span');
  let why = 0, since = STILL ? 5 : 0, dark = !STILL, hold = 0;
  const show = () => { on(el, 'data-on', !dark); press(buttons, why); say(text, dark ? WHY[why][1] : ON); bulb.disabled = !dark; };
  const fail = (n, mine) => { why = n; dark = true; since = 0; hold = mine ? 3.4 : 0; show(); if (STILL) frame(0, 0); }, repair = () => { if (!dark) return; dark = false; since = 0; show(); if (STILL) frame(0, 0); };
  buttons.forEach((b, i) => { b.onclick = () => fail(i, true); }); bulb.onclick = repair;
  function frame(t, dt) {
    since += dt; if (!STILL) { if (dark && since > 2.9 + hold) repair(); else if (!dark && since > 2.6) fail((why + 1) % 4); }
    folk.forEach((g, i) => { const late = clamp(since * 3 - Math.abs(FOLK[i][0]) / 500); at(g, dark || STILL ? `rotate(${(Math.sin(t * 1.4 + i) * 2).toFixed(1)}deg)` : `translateY(${(-Math.abs(Math.sin(t * 7 + i * 1.3)) * 17 * late * clamp((2.4 - since) * 2)).toFixed(1)}px)`); });
    at(hero, `rotate(${(dark ? Math.sin(t * 3) * 3 : Math.sin(t * 1.4) * 2).toFixed(1)}deg)`);
    const q = STILL ? [0, 0, dark] : [dark && since > 0.5 && since < 2.3, dark && since > 0.9 && since < 2.3, dark && since > 1.6]; quotes.forEach((g, i) => on(g, 'data-on', q[i]));
  }
  show(); frame(0, 0); timeline({ el, frame });
}
