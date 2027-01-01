// You never leave Grandma's empty-handed. She stands in the door and puts one more box on the pile, and another one: every chat, as Markdown, as JSON, the
// helpers' chats too. The pot stays on her stove, as your agents' own files stay where they are.
import { arm, arms, figure } from './people.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { T, keys, line, n, on, put, quote, speak, stage } from './parts.js';

const H = 580, G = 520;
const GRANDMA = { hair: 'bun', tint: 5, skin: 1, cloth: '#c05f8a', extra: 'glasses' };
const BOXES = [['Every chat', '#8fdcd6', '#e2734b'], ['Markdown', '#ffd98c', '#8d6bd1'], ['Subagents, too', '#f7a8bd', '#5a9a52'], ['JSON', '#a9c4ff', '#d8443a'], ['Your themes', '#c9e6a2', '#c98a1c'], ['For the freezer', '#e3d3f7', '#4f86d9']];
const box = ([word, lid, food]) => `<path d="M-78-44H78l-7 44H-71z" fill="#f6fbff" opacity=".9"/><path d="M-72-26H72l-4 24H-68z" fill="${food}" opacity=".85"/><path d="M-84-54H84v13H-84z" fill="${lid}"/>${T(0, -10, word, { size: 17, fill: '#fff' })}`;
const SAYS = ['<b>Take it all with you.</b> Every conversation, as files anybody can read, whenever you like.', '<b>Enough for one trip.</b> Take one chat, or only the messages you choose.', '<b>One more for the road.</b> And what your agents saved themselves was never locked in.'];
const g = arms(GRANDMA), m = arms('maya');
/** Her arms, from holding a box (0) to putting it on the pile (1). */
const reaches = (k) => [arm(g.dx, g.dy, 88 + k * 42, -150 - k * 60, g.long, -1), arm(-g.dx, g.dy, -40, -62, g.long, -1), 88 + k * 42, -150 - k * 60], REST = reaches(0.4);

export const html = `<div class="bx">${stage(H, `<path d="M-1000 0H1000V${G}H-1000z" fill="var(--brick)"/><path d="${Array.from({ length: 12 }, (_, r) => `M-1000 ${20 + r * 42}H1000`).join('')}${Array.from({ length: 12 }, (_, r) => Array.from({ length: 24 }, (_, c) => `M${-1000 + c * 88 + (r % 2) * 44} ${20 + r * 42}v42`).join('')).join('')}" stroke="var(--joint)" stroke-width="3" opacity=".6"/><path d="M-1000 ${G}H1000V${H}H-1000z" fill="var(--path)"/><path d="M-470 ${G}V96q0-30 30-30h240q30 0 30 30v424z" fill="var(--frame)"/><path d="M-446 ${G}V112q0-22 22-22h208q22 0 22 22v408z" fill="var(--room)"/>
    <path d="M-446 372h150v148h-150z" fill="#e9e3da"/><path d="M-446 362h158v14h-158z" fill="#3a3440"/><g transform="translate(-374 362)"><path d="M-44-56h88V0h-88z" fill="#d8443a"/><path d="M-52-62h104v11h-104zM-10-74h20v12h-20z" fill="#b5342b"/><path class="bx-steam" d="M-22-84q-9-14 0-26M0-88q-9-14 0-26M22-84q-9-14 0-26" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7"/></g><path d="M-300 150h84M-290 150v-34h18v34M-262 150v-44h14v44" stroke="#8a5a3a" stroke-width="7" fill="#7fbd63"/>
    <path d="M60 170h230v170H60zM620 170h230v170H620z" fill="var(--pane)"/><path d="M60 255h230M175 170v170M620 255h230M735 170v170" stroke="var(--frame)" stroke-width="12"/><path d="M50 340h250v22H50zM610 340h250v22H610z" fill="var(--frame)"/><path d="M-500 ${G - 4}h360v24h-360z" fill="var(--step)"/>
    <g transform="translate(-250 ${G})">${figure(GRANDMA)}<path d="M-26-112h52l10 74q-36 14-72 0z" fill="#fff4e2"/><path class="bx-g" d="${REST[0]}" fill="none" stroke="${g.sleeve}" stroke-width="${g.w}" stroke-linecap="round"/><path class="bx-g" d="${REST[1]}" fill="none" stroke="${g.sleeve}" stroke-width="${g.w}" stroke-linecap="round"/><circle class="bx-h" cx="${REST[2]}" cy="${REST[3]}" r="8" fill="${g.hand}"/></g>
    <g class="bx__me" transform="translate(40 ${G + 10})">${figure('maya')}<path d="M${-m.dx} ${m.dy}Q-92-116-68-88M${m.dx} ${m.dy}Q86-116 60-88" fill="none" stroke="${m.sleeve}" stroke-width="${m.w}" stroke-linecap="round"/><g class="bx__pile">${BOXES.map((b, i) => `<g class="bx__b" transform="translate(-4 ${-98 - i * 56})"><g>${box(b)}</g></g>`).join('')}</g><path d="M-66-88h26M58-88h-26" stroke="${m.hand}" stroke-width="13" stroke-linecap="round"/></g>`,
  `${quote('bx__q', -240, 262, 'And one for the freezer!')}`)}
  ${keys('At the door', ['Take it all', 'That’s enough, thank you!', 'One more'])}${line(SAYS)}</div>`;

const FIRST = 0.25, EACH = 0.68, END = 9;
export function mount(host) {
  const el = host.querySelector('.bx'), boxes = [...el.querySelectorAll('.bx__b')], limbs = [...el.querySelectorAll('.bx-g')], hand = el.querySelector('.bx-h'), me = el.querySelector('.bx__me'), pile = el.querySelector('.bx__pile'), ask = el.querySelector('.bx__q'), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')];
  let want = STILL ? 6 : 0, t = 0, held = false; const has = boxes.map(() => (STILL ? 1 : 0));
  const tell = (i) => { buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); speak(says, SAYS[i], true); };
  const show = () => boxes.forEach((b, i) => { const v = has[i], e = 1 - (1 - v) ** 3; on(b, 'data-off', v <= 0); put(b.firstElementChild, `translate(${n(-(1 - e) * 200)} ${n(-(1 - e) * 60 - Math.sin(v * Math.PI) * 60)}) rotate(${n((1 - e) * -14)})`); });
  const count = (k) => { want = k; if (STILL) { has.forEach((_, i) => { has[i] = i < k ? 1 : 0; }); show(); } };
  buttons.forEach((b, i) => { b.onclick = () => { const was = want; held = true; tell(i); count(i === 0 ? 6 : i === 1 ? 2 : Math.min(6, was + 1)); }; });
  const reach = (k) => { const [a, b, x, y] = reaches(k); limbs[0].setAttribute('d', a); limbs[1].setAttribute('d', b); hand.setAttribute('cx', n(x)); hand.setAttribute('cy', n(y)); };
  reach(0.4); show(); if (STILL) return;
  timeline({ el, frame(now, dt) {
    t += dt; if (!held) { if (t > END) t = 0; want = t > END - 0.45 ? 0 : clamp(Math.floor((t - FIRST) / EACH) + 1, 0, 6); }
    let moving = 0; has.forEach((v, i) => { has[i] = clamp(v + (i < want && (i === 0 || has[i - 1] > 0.5) ? dt / 0.45 : i >= want ? -dt / 0.22 : 0)); if (has[i] > 0 && has[i] < 1 && i < want) moving = Math.sin(has[i] * Math.PI); }); show();
    reach(0.25 + moving * 0.75); const tall = has.reduce((a, b) => a + b, 0), wob = Math.sin(now * 2.6) * tall * 0.28; put(me, `translate(40 ${n(G + 10 + moving * 4)}) rotate(${n(wob * 0.35)})`); put(pile, `rotate(${n(wob)} 0 -90)`); on(ask, 'data-on', held ? want === 6 && has[5] < 1 : t > FIRST + 4.6 * EACH && t < FIRST + 8 * EACH);
  } });
}
