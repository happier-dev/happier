// Dinner, and somebody picks out the peas. What is good goes into the lunch box, the peas stay on the plate: you choose whole files or single lines for a
// commit, and what you leave out is still in your folder. Every pea is a line you only wrote to look for a mistake.
import { STILL, clamp, ease, hash, lerp, outExpo, press, timeline } from '../scene.js';
import { at, keys, line, n, stage, tell } from './parts.js';

const H = 500, PLATE = [-150, 300], BOX = [214, 330];
/** What is good: [its drawing, where on the plate, where in the box]. */
const GOOD = [
  ['<ellipse rx="66" ry="46" fill="#f3dc9a"/><path d="M-44-8q20-22 44-6t40-8" fill="none" stroke="#dfc274" stroke-width="7" stroke-linecap="round"/><path d="M-10-22h18v13h-18z" fill="#ffe98f" stroke="#e8c850" stroke-width="2"/>', [-52, -32], [-62, 6]],
  ['<path d="M-62 10c-14-26 20-40 60-34s70 6 62 28-46 22-76 20-40-2-46-14z" fill="#b5612f"/><path d="M-34-8l12 22M-6-12l12 24M24-10l10 22" stroke="#8a431d" stroke-width="5" stroke-linecap="round"/>', [62, -22], [44, -22]],
  ['<g fill="#ef7d32"><path d="M-50-10l70-10q14 2 12 12l-70 12q-14-4-12-14z"/><path d="M-36 12l66-6q12 4 10 13l-66 6q-14-4-10-13z"/><path d="M-10-28l44 6q8 6 4 12l-46-6q-6-6-2-12z"/></g>', [16, 46], [50, 34]],
];
const PEAS = Array.from({ length: 11 }, (_, i) => [lerp(-104, 108, hash(i, 1)), lerp(-58, 62, hash(i, 2))]);
/** Where a pea ends up at the rim. */
const rim = (i) => { const a = Math.PI * (0.62 + i * 0.062); return [PLATE[0] + Math.cos(a) * 176, PLATE[1] + Math.sin(a) * 128]; };
const NOTES = ['console.log("here")', 'console.log("why??")', 'price = 1 // test'];
const gingham = `<pattern id="gp-cloth" width="80" height="80" patternUnits="userSpaceOnUse"><path d="M0 0h80v80H0z" fill="var(--cloth)"/><path d="M0 0h40v80H0z" fill="var(--red)" opacity=".5"/><path d="M0 0h80v40H0z" fill="var(--red)" opacity=".5"/></pattern>`;

const OUT = '<b>The good part is packed.</b> What you leave out stays in your folder, as it was.', ALL = '<b>Debug lines and all.</b> Everything goes into one commit. Sometimes that is right.';
export const html = `<div class="gp" data-peas>${stage('gp__s', H, `<defs>${gingham}</defs><path d="M-1000 0h2000v${H}h-2000z" fill="url(#gp-cloth)"/>
    <ellipse cx="${PLATE[0]}" cy="${PLATE[1] + 12}" rx="216" ry="164" fill="#000" opacity=".14"/><ellipse cx="${PLATE[0]}" cy="${PLATE[1]}" rx="212" ry="160" fill="#fffdf8"/><ellipse cx="${PLATE[0]}" cy="${PLATE[1]}" rx="156" ry="114" fill="#f4eee2"/><ellipse cx="${PLATE[0]}" cy="${PLATE[1]}" rx="212" ry="160" fill="none" stroke="#5a7be0" stroke-width="5"/>
    <g transform="translate(${BOX[0]} ${BOX[1]})"><path d="M-140-78h280q16 0 16 16v132q0 22-22 22h-268q-22 0-22-22v-132q0-16 16-16z" fill="#2f8f83"/><path d="M-128-64h256v132h-256z" fill="#1f6b62"/></g>
    ${PEAS.map((_, i) => `<g class="gp-pea" transform="translate(${rim(i).map(n).join(' ')})"><circle r="14.5" fill="#6fb04a"/><circle cx="-4" cy="-5" r="4.500" fill="#a5d67f"/></g>`).join('')}${GOOD.map(([d, , [x, y]]) => `<g class="gp-good" transform="translate(${BOX[0] + x} ${BOX[1] + y}) scale(.86)">${d}</g>`).join('')}
    <g class="gp-lid" transform="translate(${BOX[0]} ${BOX[1] - 4})"><path d="M-150-90h300q14 0 14 14v150q0 24-24 24h-280q-24 0-24-24v-150q0-14 14-14z" fill="#3aa598"/><path d="M-34-96h68v18h-68z" fill="#1f6b62"/><rect x="-116" y="-30" width="232" height="62" rx="8" fill="#fffaf0"/><text y="9">Winter sale</text></g>
    <g class="gp-fork" style="opacity:0"><path d="M0-6v-190" stroke="#aeb6c2" stroke-width="13" stroke-linecap="round"/><path d="M-20 44V8q0-16 20-16t20 16v36M-7 44V6M7 44V6" fill="none" stroke="#c9d0da" stroke-width="7" stroke-linecap="round"/></g>`,
  NOTES.map((t, i) => `<p class="gp__n" ${at(PLATE[0] - 206 + i * 8, PLATE[1] + 60 + i * 36)} aria-hidden="true">${t}</p>`).join(''))}
  ${keys('What goes into the commit', ['Leave the peas', 'Everything'], 0)}${line([OUT, ALL])}</div>`;

const EACH = 0.62, REST = 3.4;
export function mount(host) {
  const el = host.querySelector('.gp'), goods = [...el.querySelectorAll('.gp-good')], peas = [...el.querySelectorAll('.gp-pea')], fork = el.querySelector('.gp-fork'), lid = el.querySelector('.gp-lid'), text = el.querySelector('.gi-l > span'), buttons = [...el.querySelectorAll('.gi-k button')], lines = [OUT, ALL];
  let all = false, v = STILL ? 9 : 0.1, held = false;
  const len = () => GOOD.length * EACH + 1.1, choose = (i, by) => { all = i === 1; v = STILL ? 9 : 0; held ||= by; press(buttons, i); el.toggleAttribute('data-peas', !all); tell(text, lines[i], held); };
  buttons.forEach((b, i) => { b.onclick = () => { choose(i, true); scene.redraw(); }; });
  const scene = timeline({ el, still: 0, frame(t, dt) {
    v += dt; if (!STILL && !held && v > len() + REST) choose(all ? 0 : 1, false);
    let fx = PLATE[0] + 180, fy = 60;
    goods.forEach((g, i) => { const k = ease((v - 0.15 - i * EACH) / 0.5), [, [px, py], [bx, by]] = GOOD[i], x = lerp(PLATE[0] + px, BOX[0] + bx, k), y = lerp(PLATE[1] + py, BOX[1] + by, k) - Math.sin(k * Math.PI) * 120; g.setAttribute('transform', `translate(${n(x)} ${n(y)}) rotate(${n(Math.sin(k * Math.PI) * 10)}) scale(${n(lerp(1, 0.86, k) * 10) / 10})`); if (k > 0 && k < 1) { fx = x; fy = y - 40; } });
    // The peas are pushed to the rim first, or come along on the last fork.
    peas.forEach((g, i) => { const [px, py] = PEAS[i], k = all ? ease((v - 0.3 - EACH * 2 - i * 0.025) / 0.45) : outExpo((v - i * 0.045) / 0.4), to = all ? [BOX[0] - 60 + (i % 6) * 26, BOX[1] + 30 + Math.floor(i / 6) * 22] : rim(i); g.setAttribute('transform', `translate(${n(lerp(PLATE[0] + px, to[0], k))} ${n(lerp(PLATE[1] + py, to[1], k) - (all ? Math.sin(k * Math.PI) * 130 : 0))})`); });
    fork.setAttribute('transform', `translate(${n(fx)} ${n(fy)}) rotate(${n(18 + Math.sin(t * 2) * (STILL ? 0 : 2))})`); fork.style.opacity = v < len() ? 1 : 0;
    const shut = outExpo((v - len() + 0.45) / 0.4); lid.setAttribute('transform', `translate(${n(BOX[0] + (1 - shut) * 240)} ${n(BOX[1] - 4 - (1 - shut) * 210)}) rotate(${n((1 - shut) * 36)})`); lid.style.opacity = clamp(shut * 5);
    el.toggleAttribute('data-shut', shut > 0.8);
  } });
}
