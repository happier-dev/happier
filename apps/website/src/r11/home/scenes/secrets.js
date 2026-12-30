// Grandma’s secret ingredient. The sauce needs it, everybody wants it in there, and nobody gets to see it: “Turn round!”, all the cooks look at
// the wall, she seasons the pot, “Now look”, and it tastes right. One of them always peeks. What is in the tin, the tin doesn't say either.
import { head } from '../../scenes/markup.js';
import { STILL, ease, hash, lerp, set, timeline } from '../../scenes/scene.js';
import { AGENTS, arm, arms, at, figure, stage } from './crew/parts.js';

const COOKS = [['codex', -400], ['claude', -196], ['antigravity', 196], ['opencode', 400]], K = 1.12, FLOOR = 420, POT = 330;
const HAT = '<path d="M-34-172q-26-34 6-44 6-26 28-20 22-14 34 12 30 4 10 38l-4 22h-68z" fill="#fff"/><path d="M-34-166h72v14h-72z" fill="#e9e4da"/>';
/** The same cook from behind: no face, the bow of the apron, and the hat. */
const back = (id) => { const [coat] = AGENTS[id]; return `<path d="M0-155v-12" stroke="#2c2f45" stroke-width="4"/><rect x="-35" y="-86" width="70" height="70" rx="19" fill="${coat}"/><rect x="-10" y="-96" width="20" height="14" fill="#2c2f45"/><rect x="-43" y="-157" width="86" height="66" rx="21" fill="${coat}"/><path d="M-22-132h44M-22-120h44" stroke="#000" stroke-opacity=".14" stroke-width="5" stroke-linecap="round"/><path d="M-35-52h70" stroke="#fff" stroke-width="7"/><path d="M0-52c-24-18-28 14 0 0 28 14 24-18 0 0l-10 26M0-52l10 26" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`; };
const APRON = '<path d="M-22-62h44v46q0 8-8 8h-28q-8 0-8-8z" fill="#fff"/><path d="M-22-60l-9-14M22-60l9-14" stroke="#fff" stroke-width="5"/>';
const cook = ([id, x]) => `<g class="ngm__c" transform="translate(${x} ${FLOOR}) scale(${K})"><g class="ngm__front">${figure(id, { legs: false })}${APRON}${HAT}</g><g class="ngm__back" style="display:none">${back(id)}${HAT}</g><path class="ngm__arm" fill="none" stroke="${arms(id).sleeve}" stroke-width="12.600" stroke-linecap="round"/><g class="ngm__spoon"><path d="M0 0v-52" stroke="#a5683a" stroke-width="7" stroke-linecap="round"/><ellipse cx="0" cy="-60" rx="11" ry="14" fill="#a5683a"/></g></g>`;
const GX = 44, GRAN = { hair: 'bun', tint: 5, skin: 0, cloth: '#8a5fb0', extra: 'glasses' };
const TIN = '<g class="ngm__tin"><rect x="-30" y="-22" width="60" height="50" rx="7" fill="#d8443a"/><rect x="-30" y="-10" width="60" height="22" fill="#fff4dc"/><path d="M-20 1h0M-12 1h0M-4 1h0M4 1h0M12 1h0M20 1h0" stroke="#2c1c16" stroke-width="6" stroke-linecap="round"/><rect x="-33" y="-31" width="66" height="13" rx="5" fill="#b8352c"/></g>';
const JARS = ['Salt', 'Pepper', 'Basil', 'Bay', 'Thyme', 'Chilli', 'Cumin'], TINTS = ['#fff', '#5c5348', '#5fa05a', '#7d9a4a', '#8fae7a', '#d8573d', '#c9953a'];
const shelf = (x0, list) => `<path d="M${x0 - 46} 56h${list.length * 78 + 14}v12h-${list.length * 78 + 14}z" fill="var(--wood)"/>${list.map((j, i) => `<g transform="translate(${x0 + i * 78} 56)"><path d="M-24-58h48v52q0 6-6 6h-36q-6 0-6-6z" fill="${TINTS[j]}"/><rect x="-26" y="-70" width="52" height="14" rx="4" fill="var(--wood)"/><rect x="-24" y="-42" width="48" height="20" fill="#fffaf0"/><text y="-27">${JARS[j]}</text></g>`).join('')}`;
const KITCHEN = `<g fill="none" stroke="var(--joint)" stroke-width="3">${Array.from({ length: 26 }, (_, i) => `<path d="M${-1000 + i * 80} -400V420"/>`).join('')}${Array.from({ length: 11 }, (_, i) => `<path d="M-1000 ${-380 + i * 80}h2000"/>`).join('')}</g>${shelf(-506, [0, 1, 2])}${shelf(-870, [5, 6, 0])}${shelf(352, [3, 4, 5])}${shelf(716, [1, 2, 6])}`;
const STOVE = `<path d="M-1000 408h2000v200h-2000z" fill="var(--top)"/><path d="M-1000 408h2000v16h-2000z" fill="var(--edge)"/>`;
const POTS = `<g class="ngm__pot"><ellipse cx="0" cy="${POT}" rx="118" ry="24" fill="#b9bec8"/><ellipse class="ngm__sauce" cx="0" cy="${POT + 2}" rx="104" ry="17"/><path d="M-118 ${POT}q118 48 236 0v84q0 22-26 22h-184q-26 0-26-22z" fill="#d5d9e0"/><path d="M-118 ${POT}q118 48 236 0v14q-118 46-236 0z" fill="#eef0f4"/><path d="M-118 ${POT + 22}h-26M118 ${POT + 22}h26" stroke="#8f95a1" stroke-width="13" stroke-linecap="round"/><path d="M-84 ${POT + 98}h168" stroke="#fff" stroke-opacity=".5" stroke-width="6" stroke-linecap="round"/></g>`;
const CAT = '<g class="ngm__cat"><path d="M34 0c26-6 30-34 14-48" fill="none" stroke="#e79a3c" stroke-width="10" stroke-linecap="round"/><path d="M-34 0c-4-44 14-62 34-62S38-44 34 0z" fill="#e79a3c"/><path d="M-26-54l-4-32 18 14h20l18-14-4 32c0 22-48 22-48 0z" fill="#e79a3c"/><g class="ngm__eyes" fill="#1d1a1c"><circle cx="-13" cy="-54" r="4"/><circle cx="9" cy="-54" r="4"/></g><path d="M-5-46h6l-3 4z" fill="#8a4a2a"/></g>';

const SAYS = { turn: 'Turn round!', stir: 'Nobody look.', peek: 'I saw that.', look: 'Now look.', done: 'Never you mind.' };
export const html = ({ id, more }) => `${head({ id, more, h2: 'Agents use your keys. They&nbsp;never&nbsp;see&nbsp;them.', p: 'An agent says which key it needs, you say yes, and Happier puts it in. All the agent hears is that it&nbsp;worked.' })}
  ${stage('ngm', 520, `${KITCHEN}<g class="ngm__cooks">${COOKS.map(cook).join('')}</g><g class="ngm__gran"><g transform="translate(0 ${FLOOR + 6}) scale(1.16)">${figure(GRAN, { legs: false })}<path class="ngm__ga" fill="none" stroke="${GRAN.cloth}" stroke-width="15" stroke-linecap="round"/></g>${TIN}</g>${POTS}<g class="ngm__salt" fill="#ffd257">${'<circle r="4.500"/>'.repeat(22)}</g><g class="ngm__puff" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round">${'<path d="M0 0q-16-20 0-38t0-38"/>'.repeat(3)}</g>${STOVE}<g transform="translate(492 410)">${CAT}</g>`,
    `<p class="ngm__say is-on" style="${at(GX, 142)}">${SAYS.done}</p>${COOKS.map(([, x], i) => `<p class="ngm__t" style="${at(x, 146)}">${['Mmm!', 'It works!', 'Just right.', 'More!'][i]}</p>`).join('')}`)}
  <p class="ngm__do"><button type="button">Turn round!</button><span>The tin says ••••••, however long the secret is.</span></p>`;

/** Seconds: the tin is over the pot, one peeks, she has seen it, it is in, they may look, they taste, they ask. */
const T = { tin: 0.5, peek: 1.5, seen: 2, in: 2.8, look: 3.15, taste: 3.8, ask: 5.5, end: 8 };
export function mount(el) {
  const q = (s) => el.querySelector(s), box = q('.ngm'), cooks = [...el.querySelectorAll('.ngm__c')].map((g, i) => ({ g, i, x: COOKS[i][1], front: g.querySelector('.ngm__front'), back: g.querySelector('.ngm__back'), arm: g.querySelector('.ngm__arm'), spoon: g.querySelector('.ngm__spoon') })), gran = q('.ngm__gran'), hands = q('.ngm__ga'), tin = q('.ngm__tin'), sauce = q('.ngm__sauce'), grains = [...q('.ngm__salt').children], steam = [...q('.ngm__puff').children], eyes = q('.ngm__eyes'), say = q('.ngm__say'), tastes = [...el.querySelectorAll('.ngm__t')], button = q('.ngm__do button'), n = (v) => v.toFixed(1);
  let began = 0, rounds = 0, turned = false, scene; const own = arms(GRAN);
  function frame(now) {
    let t = STILL ? (turned ? T.tin + 0.6 : T.taste + 0.6) : now - began; if (!STILL && t > T.end) { began = now; t = 0; rounds++; }
    const peeks = rounds % COOKS.length, over = t > T.tin && t < T.in, seasoned = t > T.in - 0.5;
    cooks.forEach(({ g, i, x, front, back: behind, arm: path, spoon }) => {
      // Round they go, one after the other; the one that peeks comes half way back, and is sent round again.
      const away = ease((t - 0.03 - i * 0.05) / 0.26) * (1 - ease((t - T.look - i * 0.05) / 0.26)), peek = i === peeks ? ease((t - T.peek) / 0.2) * (1 - ease((t - T.seen - 0.15) / 0.14)) : 0, turn = Math.cos((away - peek * 0.66) * Math.PI), hidden = turn < 0, eats = t > T.taste + i * 0.12 && t < T.ask, bob = eats ? Math.abs(Math.sin(now * 7 + i)) * 7 : Math.sin(now * 2 + i) * 1.6;
      g.setAttribute('transform', `translate(${n(x + peek * (x < 0 ? 16 : -16))} ${n(FLOOR - bob)}) scale(${n(K * Math.sign(turn || 1) * (0.12 + 0.88 * Math.abs(turn)) * (hidden ? -1 : 1))} ${K})`);
      front.style.display = hidden ? 'none' : ''; behind.style.display = hidden ? '' : 'none'; spoon.style.display = hidden ? 'none' : '';
      const s = x < 0 ? 1 : -1, hx = s * (eats ? 26 : 62), hy = eats ? -98 + Math.sin(now * 7 + i) * 8 : -62 + Math.sin(now * 2.4 + i) * 4; path.setAttribute('d', hidden ? `${arm(-32, -74, -30, -124, 74, -1)}${arm(32, -74, 30, -124, 74, 1)}` : `${arm(-s * 32, -74, -s * 40, -20, 62, s)}${arm(s * 32, -74, hx, hy, 62, s)}`); spoon.setAttribute('transform', `translate(${n(hx)} ${n(hy)}) rotate(${eats ? -s * 34 : s * 8})`);
    });
    // The tin only comes out when nobody can see it, and she stays for the praise.
    const shake = over ? Math.sin(now * 34) : 0, lean = over ? -4 : Math.sin(now * 2) * 1.5; gran.setAttribute('transform', `translate(${GX} 0) rotate(${n(lean)} 0 460)`);
    const k = ease((t - T.tin) / 0.22) * (1 - ease((t - T.in) / 0.22)), tx = lerp(70, -52, k), ty = lerp(330, 236, k) + shake * 7; tin.setAttribute('transform', `translate(${n(tx)} ${n(ty)}) rotate(${n(-150 * k + shake * 6)}) scale(1.1)`); tin.style.opacity = k > 0.02 ? 1 : 0;
    const local = (x, y) => [x / 1.16, (y - FLOOR - 6) / 1.16], [ax, ay] = local(tx + 14, ty + 6); hands.setAttribute('d', `${arm(-own.dx, own.dy, ...(k > 0.02 ? [ax - 12, ay + 10] : [-14, -92]), 84, 1)}${arm(own.dx, own.dy, ...(k > 0.02 ? [ax + 10, ay] : [16, -90]), 88, -1)}`);
    grains.forEach((c, i) => { const p = (now * 2.2 + i / grains.length + hash(i, 1) * 0.1) % 1, on = over && t > T.tin + 0.22; c.style.opacity = on && p < 0.92 ? 1 : 0; if (on) { c.setAttribute('cx', n(GX + tx - 22 + (hash(i, 2) - 0.5) * 60)); c.setAttribute('cy', n(ty + 26 + p * p * (POT - ty - 22))); } });
    sauce.style.fill = seasoned ? '#d8442e' : '#a98a4e'; steam.forEach((w, i) => { const p = (now * 0.5 + i / 3) % 1; w.style.opacity = n((seasoned ? 0.75 : 0.25) * Math.sin(p * Math.PI)); w.setAttribute('transform', `translate(${[-62, -96, 100][i]} ${n(POT - 14 - p * 60)}) scale(${seasoned ? 1 : 0.7})`); });
    // The cat has seen everything, and says nothing.
    eyes.setAttribute('transform', `translate(${over ? -5 : 3} ${over ? -2 : 1})`);
    const line = t < T.tin ? 'turn' : t < T.seen ? 'stir' : t < T.in + 0.2 ? 'peek' : t < T.taste ? 'look' : t > T.ask + 0.7 ? 'done' : ''; if (line) set(say, SAYS[line]); say.classList.toggle('is-on', !!line);
    tastes.forEach((p, i) => { const asks = i === (peeks % 2 ? 0 : 3); p.classList.toggle('is-on', asks ? t > T.ask && t < T.end - 0.3 : t > T.taste + 0.1 + i * 0.16 && t < T.ask); set(p, asks ? 'What’s in it?' : ['Mmm!', 'It works!', 'Just right.', 'More!'][i]); });
  }
  scene = timeline({ el: box, frame });
  button.onclick = () => { if (STILL) { turned = !turned; scene.redraw(); return; } if (scene.t - began > 0.6) rounds++; began = scene.t; scene.redraw(); };
}
