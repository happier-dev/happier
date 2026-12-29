// A kindergarten group on its walking rope. Everybody has a loop and nobody gets lost, although no two of them are alike. Now and then one stops for
// a snail, the rope goes taut, and the whole line waits. The last loop is free: somebody nobody knows comes running and takes it.
import { AGENT_ROSTER, CUSTOM_ACP_AGENT, NAMED_AGENTS, agentHref } from '../../agentRoster';
import { person } from '../teams/people.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { hueOf, kid, short } from './kids.js';

/** What each of them says about itself. The ones with a guide show there what they mean. */
export const SAYS = {
  claude: 'I brought my own terminal.', codex: 'I’ve got spare batteries.', antigravity: 'I came with my Google account.', opencode: 'I’ve got keys to four doors.', cursor: 'I left my window at home.', copilot: 'I’ve got two passes.', grok: 'I never lose my page.',
  devin: 'I can work at Cognition’s, too.', droid: 'My maker has a whole factory.', kiro: 'I kept all my old notebooks.', qwen: 'My eraser has two ends.', kimi: 'I brought a dictionary.', kilo: 'My pen has four colours.', auggie: 'I ask about every single tool.', pi: 'My lunch box is empty.',
  ohmypi: 'Pi? That’s somebody else.', codebuddy: 'First I plan. Then I build.', muse: 'I share my accounts.', fx: 'Just talk to me while I work.', 'custom-acp': 'Is this one free?',
};
/** Two ropes, each led by somebody tall on the right, each in two halves that stand below each other on a phone. */
const FRONT = NAMED_AGENTS.slice(0, 9), BACK = NAMED_AGENTS.slice(9), GROUPS = [[...BACK.slice(5), CUSTOM_ACP_AGENT].reverse(), [...BACK.slice(0, 5).reverse(), 'jonas'], FRONT.slice(4).reverse(), [...FRONT.slice(0, 4).reverse(), 'maya']];
const child = (a, i, n) => `<button type="button" class="wr__k" data-id="${a.id}" style="--x:${(((i + 0.5) / n) * 100).toFixed(2)}%;--c:${hueOf(a.id)}" aria-label="${a.name}: ${SAYS[a.id]}">${kid(a)}<span>${short(a.name)}</span></button>`;
const tall = (who, i, n) => `<i class="wr__t" style="--x:${(((i + 0.5) / n) * 100).toFixed(2)}%">${person(who, { full: true, arm: 'down' })}</i>`;
/** The rope hangs a little between two hands; 100 units are the width of a group. */
const sag = (pts, taut = () => 0) => pts.slice(1).reduce((d, [x, y], i) => { const [a, b] = pts[i]; return `${d}Q${((a + x) / 2).toFixed(2)} ${(Math.max(b, y) + 13 * (1 - taut(i)) + 1).toFixed(1)} ${x.toFixed(2)} ${y.toFixed(1)}`; }, `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(1)}`);
const REST = (n) => [[-50 / n, 20], ...Array.from({ length: n }, (_, i) => [((i + 0.5) / n) * 100, 20]), [100 + 50 / n, 20]];
const first = AGENT_ROSTER[0];

export const html = `<div class="wr"><div class="wr__s"><div class="wr__far" aria-hidden="true"></div>${GROUPS.map((g, k) => `<div class="wr__g wr__g--${k} wr__g--${k < 2 ? 'back' : 'front'}"><svg class="wr__r" viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden="true"><path d="${sag(REST(g.length))}" vector-effect="non-scaling-stroke"/></svg>${g.map((a, i) => (typeof a === 'string' ? tall(a, i, g.length) : child(a, i, g.length))).join('')}</div>`).join('')}
    <svg class="wr__n" viewBox="0 0 60 34" aria-hidden="true"><path d="M2 32q24 4 50-1c6-2 4-12 0-13" fill="#d9b98a"/><path d="M50 19l-2-9M55 19l3-8" stroke="#d9b98a" stroke-width="3" stroke-linecap="round"/><circle cx="25" cy="18" r="14" fill="#a5623f"/><path d="M25 18m-8 0a8 8 0 1 1 8 8M25 18m-3 0a3 3 0 1 1 3 3" fill="none" stroke="#e8c39a" stroke-width="3"/></svg><p class="wr__b">${SAYS.claude}</p></div>
  <p class="wr__w"><span aria-live="polite"><b>${first.name}</b> ${first.hint}</span><a href="${agentHref(first)}">Read its guide</a></p></div>`;

/** Seconds from the moment one of them stops: it drifts back, the rope is taut, it says something, and it runs to catch up. */
const STOP = { drift: 0.7, wait: 3.6, back: 4.3 }, NEXT = 5.4, RUN = [1.1, 2.7];

export function mount(host) {
  const el = host.querySelector('.wr'), stage = el.querySelector('.wr__s'), bubble = el.querySelector('.wr__b'), snail = el.querySelector('.wr__n'), says = el.querySelector('.wr__w span'), link = el.querySelector('.wr__w a'), far = el.querySelector('.wr__far');
  const groups = [...el.querySelectorAll('.wr__g')].map((n) => ({ n, rope: n.querySelector('path'), list: [...n.querySelectorAll('.wr__k, .wr__t')].map((e) => ({ e, id: e.dataset.id, l: e.querySelector('.kd__l'), r: e.querySelector('.kd__r') })) }));
  const kids = groups.flatMap((g, k) => g.list.map((c, i) => ({ ...c, g: k, i }))).filter((c) => c.id), of = (id) => kids.findIndex((c) => c.id === id), late = kids[of('custom-acp')], tour = ['claude', 'kimi', 'pi', 'cursor', 'kilo', 'auggie', 'ohmypi'].map(of);
  let who = of('claude'), from = STILL ? -1.6 : 0.2, held = false, step = 0, scene;
  const card = () => { const a = AGENT_ROSTER.find((x) => x.id === kids[who].id); set(bubble, SAYS[a.id]); says.innerHTML = `<b>${a.name}</b> ${a.hint}`; link.href = agentHref(a); set(link, a.page ? 'Read its guide' : 'See its card'); kids.forEach((c, i) => c.e.toggleAttribute('data-on', i === who)); };
  card();
  scene = timeline({ el, still: 0, frame(t) {
    if (!STILL && !held && t - from > NEXT) { step += 1; who = tour[step % tour.length]; from = t; card(); }
    const u = t - from, me = kids[who], drift = ease(u / STOP.drift) * (1 - ease((u - STOP.wait) / (STOP.back - STOP.wait))), wide = innerWidth >= 820, pull = wide ? 34 : 13, runs = STILL ? 1 : ease((t - RUN[0]) / (RUN[1] - RUN[0]));
    far.style.backgroundPositionX = STILL ? '' : `${(-t * 26 % 520).toFixed(1)}px, ${(-t * 26 % 520).toFixed(1)}px`;
    groups.forEach((g, k) => {
      const W = g.n.clientWidth, H = g.n.clientHeight, n = g.list.length, mine = me.g === k, pts = g.list.map((c, i) => {
        // The one that stops falls back; the one behind it runs into it, the one in front is held by the rope.
        const near = mine ? i - me.i : 9, dx = near === 0 ? -pull * drift : near === -1 ? -pull * 0.45 * drift : near === 1 ? -pull * 0.3 * drift : 0, waits = mine && near <= 0 && near >= -2 && drift > 0.3, walk = STILL || waits ? 0 : t * 7 + i * 1.7 + k, coming = c.id === 'custom-acp' ? (1 - runs) * -240 : 0, bob = STILL ? 0 : -Math.abs(Math.sin(walk)) * 4 * (c.id ? 1 : 0.6);
        c.e.style.transform = `translate(-50%, 0) translate(${(dx + coming).toFixed(1)}px, ${(bob - (near === 0 && drift > 0.6 && !STILL ? Math.abs(Math.sin(u * 5)) * 7 : 0)).toFixed(1)}px) rotate(${(near === 1 ? -5 * drift : near === 0 ? 4 * drift : 0).toFixed(1)}deg)`; c.e.style.opacity = c.id === 'custom-acp' && !STILL && t < RUN[0] ? 0 : 1;
        const swing = STILL || waits ? 0 : Math.sin(walk) * 7; if (c.l) { c.l.style.transform = `translateY(${Math.min(0, -swing).toFixed(1)}px)`; c.r.style.transform = `translateY(${Math.min(0, swing).toFixed(1)}px)`; }
        const w = c.e.clientWidth, h = c.e.querySelector('svg').clientHeight, y = c.id ? h * (1 - 98 / 146) : h * (1 - 150 / 240);
        return [((((i + 0.5) / n) * W + dx + (c.id ? w * 0.36 : -w * 0.28)) / W) * 100, ((H - y - 22) / H) * 60 + (bob / H) * 60];
      });
      const tail = k === 0 ? [[((pts[0][0] / 100) * W - (late && runs < 1 ? 8 : 40)) / W * 100, pts[0][1] + 6]] : [[pts[0][0] - 100 / n, pts[0][1] + 2]];
      g.rope.setAttribute('d', sag([...tail, ...pts, ...(k % 2 ? [] : [[pts.at(-1)[0] + 100 / n, pts.at(-1)[1] + 2]])], (i) => (mine && i === me.i + 1 ? drift : 0)));
    });
    // Its words above its head, and the snail that is to blame.
    const box = stage.getBoundingClientRect(), r = me.e.getBoundingClientRect(), half = bubble.offsetWidth / 2 + 10, x = clamp(r.left - box.left + r.width / 2, half, box.width - half); bubble.style.transform = `translate(${x.toFixed(1)}px, ${(r.top - box.top - 10).toFixed(1)}px) translate(-50%, -100%)`; bubble.toggleAttribute('data-off', !(u > 0.35 && u < STOP.back + 0.7) && !STILL);
    snail.style.transform = `translate(${(r.left - box.left - 34 + (STILL ? 0 : u * 2)).toFixed(1)}px, ${(r.top - box.top + me.e.querySelector('svg').clientHeight - 20).toFixed(1)}px)`; snail.style.opacity = drift;
  } });
  kids.forEach((c, i) => { c.e.onclick = () => { held = true; who = i; from = scene.t - (STILL ? 1.6 : 0); card(); scene.redraw(); }; });
  return scene;
}
