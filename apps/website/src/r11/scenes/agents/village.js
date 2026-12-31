// The smallest village there is: one long house with four windows, and the same agent behind all of them. You ring at one with a crooked birdhouse; it
// runs along inside, you see it go by behind the small round windows, and at yours it has the right hat on. The lead points and hands out the work, the
// scout looks, the builder hammers, and the reviewer keeps its window shut: it looks through the glass and touches nothing.
// Truth: builtInRolesV1.ts. Lead, Scout and Reviewer are not allowed to change files, the Builder is; a role is instructions, an agent and a model.
import { AGENTS, arm, arms, at, figure, stage } from '../../home/scenes/crew/parts.js';
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { keys, line, reach, speak } from './parts.js';

const COAT = AGENTS.claude[0];
/** What each wears and holds, drawn on an agent 175 tall with its feet on (0, 0). `arms` are its hands. */
const ROLES = [
  { id: 'lead', name: 'Lead', x: -375, may: false, says: 'Scout first. Then the builder.', line: '<b>The lead hands out the work.</b> It writes no code itself and reports to you.',
    wears: '<path d="M-48-154q4-30 48-30t48 30z" fill="#2f4b7a"/><path d="M-54-156h108v12h-108z" fill="#1d3154"/><circle cy="-166" r="6" fill="#ffd34d"/>', holds: `${reach(-30, -62, -36, COAT)}${reach(30, 46, -92, COAT)}<path d="M40-100l38-22v48L40-86z" fill="#f4efe4"/><path d="M30-102h13v18H30z" fill="#e5594d"/>` },
  { id: 'scout', name: 'Scout', x: -125, may: false, says: 'A blue tit. It’s on your roof.', line: '<b>The scout only looks.</b> It searches, reads and tells you where things are.',
    wears: '<path d="M-68-148q68-22 136 0 0 11-68 9t-68-9z" fill="#b99a5b"/><path d="M-36-152q0-34 36-34t36 34q-36-9-72 0z" fill="#cdb072"/><path d="M-37-157q37-9 74 0v9q-37-9-74 0z" fill="#7a5a2c"/>', holds: `${reach(-30, -44, -110, COAT)}${reach(30, 44, -110, COAT)}<path d="M-36-128h30v26h-30zM6-128h30v26H6zM-8-122H8v11H-8z" fill="#2a2a33"/><circle cx="-21" cy="-115" r="9" fill="#8fdcd6"/><circle cx="21" cy="-115" r="9" fill="#8fdcd6"/>` },
  { id: 'builder', name: 'Builder', x: 125, may: true, says: 'Straight now.', line: '<b>The builder changes the files.</b> And checks its work before it says it’s done.',
    wears: '<path d="M-44-150q0-40 44-40t44 40z" fill="#ffc93d"/><path d="M-7-190h14v40H-7z" fill="#f0b21f"/><path d="M-56-152h112v11h-112z" fill="#f0b21f"/>', holds: `${reach(-30, -60, -40, COAT)}<g class="vil__arm">${reach(30, 62, -92, COAT)}<path d="M58-66l10-64" stroke="#a8703a" stroke-width="9" stroke-linecap="round"/><path d="M46-142l44 8-4 20-44-8z" fill="#5d6673"/></g>` },
  { id: 'reviewer', name: 'Reviewer', x: 375, may: false, says: 'One nail is missing. On the left.', line: '<b>The reviewer looks and doesn’t touch.</b> It says what is wrong and where, and changes nothing.',
    wears: '<path d="M-46-150q6-34 46-34t46 34q-46-12-92 0z" fill="#6b7a5a"/><path d="M-60-146q14-9 24-6l-4 13q-14 2-20-7zM60-146q-14-9-24-6l4 13q14 2 20-7z" fill="#56643f"/><circle cy="-184" r="6" fill="#56643f"/>', holds: `${reach(-30, -14, -22, COAT)}${reach(30, 40, -104, COAT)}<circle cx="24" cy="-124" r="25" fill="#d8f1f5" fill-opacity=".34"/><circle cx="24" cy="-124" r="25" fill="none" stroke="#e8c15a" stroke-width="7"/><path d="M42-106l10 12" stroke="#8a5a34" stroke-width="10" stroke-linecap="round"/>` },
];
const NAMES = ROLES.map((r) => r.name), LINES = ROLES.map((r) => r.line);
const TOP = 150, SILL = 296, HOLES = [-250, 0, 250];
const windowAt = ({ x, id, name }) => `<g transform="translate(${x} 0)"><path d="M-82 ${TOP - 6}h164v${SILL - TOP + 6}H-82z" fill="none" stroke="#fff6e4" stroke-width="13"/>${id === 'reviewer' ? `<path d="M-76 ${TOP}h152v${SILL - TOP}H-76z" fill="#d8f1f5" opacity=".07"/><path d="M-58 ${SILL - 18}L16 ${TOP + 10}M-26 ${SILL - 18}L48 ${TOP + 10}" stroke="#fff" stroke-width="7" opacity=".2"/><path d="M0 ${TOP}v${SILL - TOP}" stroke="#fff6e4" stroke-width="7"/>` : ''}<path d="M-98 ${SILL}h196v15H-98z" fill="#8f5f38"/><path d="M-64 88h128v36H-64z" fill="#fffaf0"/><path d="M-64 88h128v36H-64z" fill="none" stroke="#8f5f38" stroke-width="5"/><text y="112">${name}</text><path d="M0 124v14" stroke="#8f5f38" stroke-width="5"/></g>`;
/** The birdhouse, its foot at (0, 0): crooked, or straight with one nail missing. */
const birdhouse = '<g class="vil__bh"><path d="M-30-6h60v-64h-60z" fill="#e58ab0"/><circle cy="-40" r="11" fill="#3a2430"/><path d="M0-22v12" stroke="#8a5a34" stroke-width="5" stroke-linecap="round"/><g class="vil__roof"><path d="M0-108L50-66l-9 10L0-90l-41 34-9-10z" fill="#4fa3a5"/><circle cx="26" cy="-76" r="3" fill="#fff"/></g></g>';
const maya = arms('maya');

export const html = `<div class="vil" data-at="reviewer" data-files="never">${stage('vil__st', 590, `<defs><clipPath id="vil-w">${ROLES.map(({ x }) => `<path d="M${x - 76} ${TOP}h152v${SILL - TOP}h-152z"/>`).join('')}${HOLES.map((x) => `<circle cx="${x}" cy="206" r="21"/>`).join('')}</clipPath></defs>
    <path d="M-1000 0h2000v500h-2000z" class="vil__sky"/><g transform="translate(0 70)"><path d="M-1000 430V330q180-70 420-24t580-30 560 24 440-6v136z" class="vil__hill"/><path d="M-1000 410h2000v110h-2000z" class="vil__road"/>
    <path d="M330-46h50v60h-50z" fill="#b98a6a"/><path d="M322-54h66v13h-66z" fill="#8f5f48"/><path d="M-520 70h1040v346H-520z" class="vil__wall"/><path d="M-520 372h1040v44H-520z" class="vil__foot"/><path d="M-478-14H478L578 70q0 10-10 10H-568q-10 0-10-10z" class="vil__top"/><g class="vil__bird" transform="translate(-40 -14)"><g><path d="M-4 0v-8M6 0v-8" stroke="#5a4a3a" stroke-width="3"/><path d="M-20-22q2-22 24-20 18 2 14 18-4 16-20 16-12 0-18-14z" fill="#ffd94a"/><path d="M-20-22l-22-6 4 12z" fill="#3f78c9"/><path d="M-18-24q8-16 24-10-2 16-24 10z" fill="#4c8df0"/><circle cx="12" cy="-42" r="12" fill="#fff"/><path d="M1-46q4-12 14-10 8 2 9 10z" fill="#4c8df0"/><path d="M2-41h22" stroke="#22305a" stroke-width="3"/><circle cx="15" cy="-41" r="2" fill="#22305a"/><path d="M23-40l8 2-8 3z" fill="#5a4a3a"/></g></g>
    <g>${ROLES.map(({ x }) => `<path d="M${x - 76} ${TOP}h152v${SILL - TOP}h-152z" class="vil__room"/>`).join('')}${HOLES.map((x) => `<circle cx="${x}" cy="206" r="21" class="vil__room"/>`).join('')}</g>
    <g clip-path="url(#vil-w)"><g class="vil__me">${figure('claude')}${ROLES.map((r, i) => `<g class="vil__o" data-o="${r.id}"${i === 3 ? '' : ' style="opacity:0"'}>${r.wears}${r.holds}</g>`).join('')}</g></g>
    ${ROLES.map(windowAt).join('')}${HOLES.map((x) => `<circle cx="${x}" cy="206" r="24" fill="none" stroke="#fff6e4" stroke-width="9"/>`).join('')}
    <g class="vil__you"><path d="M24 0v-54M92 0v-54" stroke="#8a5a34" stroke-width="9"/><path d="M12-62h92v12H12z" fill="#b98450"/><g transform="translate(58 -62)">${birdhouse}</g><g transform="translate(-34 4) scale(.84)">${figure('maya')}<path d="M${-maya.dx} ${maya.dy}q-10 32-6 64" fill="none" stroke="${maya.sleeve}" stroke-width="${maya.w}" stroke-linecap="round"/><path class="vil__ring" d="${arm(maya.dx, maya.dy, 62, -112, 78, 1)}" fill="none" stroke="${maya.sleeve}" stroke-width="${maya.w}" stroke-linecap="round"/><circle cx="62" cy="-112" r="8" fill="${maya.hand}"/></g></g></g>`,
  ROLES.map((r, i) => `<p class="vil__say${i === 3 ? ' is-on' : ''}" style="${at(r.x, 146)}">${r.says}</p>`).join(''))}
  <div class="ag-f">${keys('Where you ring', NAMES, 3)}${line(LINES, 3)}</div></div>`;

/** Seconds: it runs, it is there and speaks, the next one. */
const RUN = 0.55, EACH = 2.9;
export function mount(host) {
  const el = host.querySelector('.vil'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], me = q('.vil__me'), you = q('.vil__you'), roof = q('.vil__roof'), outfits = all('.vil__o'), says = all('.vil__say'), tells = q('.ag-s > span'), buttons = all('.ag-k button'), hammer = q('.vil__arm'), bird = q('.vil__bird > g'), stand = q('.vil__st');
  let i = STILL ? 3 : 0, s = STILL ? 2 : 0.3, x0 = ROLES[STILL ? 3 : 0].x, walk = x0, straight = STILL ? 1 : 0, held = false, scene;
  const go = (n, x = me.x ?? x0) => { i = n; s = STILL ? 2 : 0; x0 = x; const r = ROLES[n]; el.dataset.at = r.id; el.dataset.files = r.may ? 'may' : 'never'; if (n === 0) straight = 0; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === n))); speak(tells, r.line, held); };
  scene = timeline({ el: q('.vil__st'), frame(t, dt) {
    s += dt; if (!STILL && !held && s > EACH) go((i + 1) % 4);
    const r = ROLES[i], k = STILL ? 1 : ease(s / RUN), x = lerp(x0, r.x, k), runs = k < 1 && x0 !== r.x, there = clamp((s - RUN) / 0.2), bob = STILL ? 0 : runs ? Math.abs(Math.sin(s * 22)) * 8 : Math.sin(t * 2.2) * 2; me.x = x;
    me.setAttribute('transform', `translate(${x.toFixed(1)} ${(SILL + 30 - bob).toFixed(1)}) rotate(${(runs ? Math.sign(r.x - x0) * 9 : Math.sin(t * 1.7) * 1.4).toFixed(1)}) scale(.96)`);
    outfits.forEach((o, n) => { o.style.opacity = n === i && (k > 0.55 || !runs) ? 1 : 0; }); says.forEach((p, n) => p.classList.toggle('is-on', n === i && there > 0.5));
    // The builder makes it straight; for everybody else it stays as it is.
    const hits = i === 2 && !STILL && s > RUN && s < RUN + 1; if (i === 2 && s > RUN + 0.8) straight = 1; hammer.setAttribute('transform', `rotate(${hits ? (Math.sin(s * 26) * 24).toFixed(1) : 0} 30 -74)`);
    const lean = straight ? 0 : 1; roof.setAttribute('transform', `translate(${lean * 9} ${(lean * 3 - (hits ? Math.abs(Math.sin(s * 26)) * 4 : 0)).toFixed(1)}) rotate(${lean * 17} 0 -80)`);
    walk = STILL ? r.x : lerp(walk, r.x, 1 - Math.exp(-dt * 7)); stand.style.setProperty('--cx', innerWidth < 820 ? walk.toFixed(1) : 0); bird.setAttribute('transform', STILL ? '' : `translate(${(Math.floor(t / 1.7) % 2) * 26} ${(-Math.max(0, Math.sin((t % 1.7) * 9)) * (t % 1.7 < 0.35 ? 10 : 0)).toFixed(1)}) scale(${Math.floor(t / 3.4) % 2 ? -1 : 1} 1)`); const step = Math.abs(walk - r.x) > 4 ? Math.abs(Math.sin(t * 13)) * 6 : 0; you.setAttribute('transform', `translate(${(walk - 34).toFixed(1)} ${(486 - step).toFixed(1)})`);
  } });
  if (!STILL) go(0, ROLES[0].x);
  buttons.forEach((b, n) => { b.onclick = () => { held = true; go(n); scene.redraw(); }; });
}
