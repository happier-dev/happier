// The dog groomer's, seen from the street. You hand over the lead with an enormous ball of fluff on it, and it is up to Priya: she takes it with the
// blind down, and all you get to see is hair flying out of the chimney; or the blind stays up, and everybody stands on tiptoe at the window; or she can't,
// because there is a soapy Saint Bernard in the tub. Taken either way, a very small dog comes back, and you say that it's done.
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { INK, somebody } from '../teams/people.js';
import { bubble, keys, say, sign, tell, whole } from './parts.js';

const FUR = '#f6ecda', SHADE = '#dccdb2';
/** The fluff as it arrives: 200 wide, its feet at 0, 0. Somewhere in there is a nose. */
const ring = (n, rx, ry, r, from = 0) => Array.from({ length: n }, (_, i) => { const a = from + (i / n) * Math.PI * 2; return `<circle cx="${(Math.cos(a) * rx).toFixed(1)}" cy="${(-86 + Math.sin(a) * ry).toFixed(1)}" r="${r}"/>`; }).join('');
const FLUFF = `<path d="M-34-14v10M34-14v10" stroke="${SHADE}" stroke-width="20" stroke-linecap="round"/><g fill="${FUR}">${ring(15, 74, 64, 23)}<ellipse cy="-86" rx="80" ry="70"/></g><g fill="none" stroke="${SHADE}" stroke-width="4.5" stroke-linecap="round"><path d="M-62-104q10 14 24 4M-30-138q8 14 24 6M22-140q14 10 26-2M48-92q12 12 26 0M-66-62q12 14 26 4M36-44q14 8 24-6M-16-34q12 10 26 0"/></g><ellipse cx="6" cy="-88" rx="11" ry="8.5" fill="#2a2018"/><path d="M0-76c0 20 13 20 13 0z" fill="#ef7f8d"/>`;
/** What was under it: a very small poodle, 100 wide, its feet at 0, 0. */
const POODLE = `<g fill="none" stroke="#efc9b4" stroke-width="7" stroke-linecap="round"><path d="M-18-34v26M-6-34v26M20-34v26M32-34v26M36-48c10-4 14-12 15-20"/></g><g fill="${FUR}"><circle cx="-18" cy="-8" r="8"/><circle cx="-6" cy="-7" r="8"/><circle cx="20" cy="-8" r="8"/><circle cx="32" cy="-7" r="8"/><circle cx="53" cy="-74" r="11"/><circle cx="-10" cy="-48" r="18"/><circle cx="-4" cy="-38" r="13"/></g><path d="M-6-52h34c12 0 14 20 2 21H-4z" fill="#efc9b4"/>
  <g class="gr__face"><path d="M-46-78c-2-12 34-14 36 0 1 14-36 16-36 0z" fill="#efc9b4"/><g fill="${FUR}"><circle cx="-22" cy="-94" r="15"/><circle cx="-10" cy="-96" r="12"/><circle cx="-32" cy="-98" r="11"/><ellipse cx="-4" cy="-76" rx="8.5" ry="14"/></g><circle cx="-46" cy="-79" r="4.6" fill="#2a2018"/><g fill="#2a2018"><circle cx="-33" cy="-82" r="4.4"/><circle cx="-19" cy="-82" r="4.4"/></g><g fill="#fff"><circle cx="-31.6" cy="-83.4" r="1.5"/><circle cx="-17.6" cy="-83.4" r="1.5"/></g><path d="M-42-71q7 5 13 0" fill="none" stroke="#2a2018" stroke-width="2.2" stroke-linecap="round"/><path d="M-6-104l-15-9v17zM-6-104l15-9v17z" fill="#ec5f86"/><circle cx="-6" cy="-104" r="4" fill="#c93f68"/></g>`;
/** The one who came first, in the tub, covered in foam. */
const TUB = `<path d="M-46-78c-4-60 98-62 96 0z" fill="#b2683a"/><path d="M-20-118c4-14 42-14 46 0l-6 40h-34z" fill="#fff"/><path d="M-46-112c-16 6-22 30-14 46 12 0 20-14 22-34zM50-112c16 6 22 30 14 46-12 0-20-14-22-34z" fill="#7c4526"/><circle cx="-14" cy="-98" r="4.4" fill="#2a2018"/><circle cx="20" cy="-98" r="4.4" fill="#2a2018"/><ellipse cx="3" cy="-86" rx="10" ry="7" fill="#2a2018"/><path d="M-8-76q11 9 22 0" fill="none" stroke="#2a2018" stroke-width="3" stroke-linecap="round"/><path d="M-104-62h208l-14 62h-180z" fill="#5fb3c9"/><path d="M-108-68h216v13h-216z" fill="#7fcbdd"/><g fill="#fff"><circle cx="-76" cy="-74" r="19"/><circle cx="-48" cy="-68" r="16"/><circle cx="66" cy="-72" r="20"/><circle cx="90" cy="-66" r="14"/><circle cx="-2" cy="-62" r="14"/><circle cx="26" cy="-64" r="13"/><circle cx="-6" cy="-128" r="13"/><circle cx="12" cy="-132" r="15"/></g>`;
/** Somebody small on tiptoe, from behind. */
const HAIR = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a', '#8d8a88', '#59382a'];
const behind = (n) => { const p = somebody(n); return `<path d="M50 150v76M71 150v76" stroke="#2c3242" stroke-width="18" stroke-linecap="round"/><path d="M31 106c-8 8-8 26 2 34M90 106c8 8 8 26-2 34" fill="none" stroke="${p.cloth}" stroke-width="15" stroke-linecap="round"/><path d="M26 150v-36c0-14 14-19 26-19h16c12 0 26 5 26 19v36c0 14-68 14-68 0z" fill="${p.cloth}"/><path d="M36 52c-3-42 51-42 48 0l3 32c-10 8-44 8-54 0z" fill="${HAIR[p.tint]}"/>`; };
const behindAgent = (id) => `<path d="M60 24V12" stroke="#8b857c" stroke-width="3"/><circle cx="60" cy="10" r="4.5" fill="${INK[id]}"/><path d="M50 132v92M71 132v92" stroke="#26241f" stroke-width="15" stroke-linecap="round"/><path d="M32 140v-34c0-12 10-17 18-17h20c8 0 18 5 18 17v34z" fill="#3b3833"/><rect x="29" y="24" width="62" height="56" rx="18" fill="#48443e"/>${sign(id, 48, 40, 24, INK[id])}`;
const SMALL = [behind(3), behindAgent('codex'), behind(8), behind(12), behindAgent('antigravity')];
const TUFT = `<g fill="${FUR}"><circle r="10"/><circle cx="11" cy="-3" r="8"/><circle cx="4" cy="-9" r="8"/></g>`;
const cut = (x, w) => Array.from({ length: Math.round(w / 40) }, (_, i) => `<path d="M${x + i * 40} 150h40v40a20 20 0 0 1-40 0z" fill="${i % 2 ? '#fff6ea' : '#e2506f'}"/>`).join('');

/** The rest of the street, 620 wide, again and again from edge to edge. */
const panes = (x, y, cols, rows) => Array.from({ length: cols * rows }, (_, i) => `<path d="M${x + (i % cols) * 46} ${y + Math.floor(i / cols) * 62}h24v36h-24z" fill="${hash(i + x, 3) > 0.6 ? '#ffe2a6' : '#1a3565'}"/>`).join('');
const STREET = `<svg class="gr__row" aria-hidden="true"><defs><pattern id="gr-street" width="620" height="330" patternUnits="userSpaceOnUse"><path d="M0 74h206v256H0z" fill="#6f8fc9"/><path d="M-6 66h218v12H-6z" fill="#93aede"/>${panes(24, 104, 4, 2)}<path d="M80 250h46v80H80z" fill="#1a3565"/><path d="M212 330V120L306 46l94 74v210z" fill="#5679b8"/><path d="M204 126L306 44l102 82" fill="none" stroke="#93aede" stroke-width="11"/>${panes(248, 146, 3, 2)}<path d="M284 266h46v64h-46z" fill="#1a3565"/><path d="M414 98h200v232H414z" fill="#83a0d4"/><path d="M408 90h212v12H408z" fill="#a5bce5"/>${panes(440, 126, 4, 3)}</pattern></defs><rect width="100%" height="330" fill="url(#gr-street)"/></svg>`;

const WAYS = ['On my own', 'Everybody can follow', 'Not now'], AT = ['own', 'open', 'no'];
const LINES = {
  ask: '<b>You’ve asked Priya.</b> Nothing starts until she answers.', own: '<b>Priya is on it.</b> You see that, and then the result. Nothing else.',
  open: '<b>Everybody on the task can read along.</b> Priya and her Claude do the work.', no: '<b>Priya can’t take it now.</b> The task is with you again, and you ask somebody else.',
  back: '<b>It’s back, ready for review.</b> One press, and it’s done.', done: '<b>Done.</b> Out as a hairball, back as a dog.',
};
const TALK = { ask: ['Could you take him?', 236, 262], own: ['', 0, 0], open: ['Is that a dog?', 826, 378], open2: ['There’s a dog in there!', 826, 378], no: ['Not now. He’s all soapy.', 512, 226], back: ['You’ve got eyes!', 236, 262], done: ['Good boy.', 236, 262] };
/** On a phone nobody has room to speak at the window: you say it, beside the shop. */
const PHONE_TALK = { open: ['Is it a dog?', 236, 262], open2: ['It is a dog!', 236, 262], back: ['You’ve got eyes!', 226, 244] };

export const html = `<div class="gr" data-at="open">${STREET}<div class="gr__s"><svg class="gr__v" viewBox="0 0 1240 540" role="img" aria-label="A dog groomer’s shop seen from the street. You hand over a huge ball of fluff on a lead, and a small poodle comes back.">
    <defs><clipPath id="gr-w"><path d="M474 178h372v262H474z"/></clipPath></defs>
    <path d="M776 96V46h34v50z" fill="#b9596c"/><path d="M768 40h50v14h-50z" fill="#d57488"/><g class="gr__tufts">${Array.from({ length: 9 }, () => `<g opacity="0">${TUFT}</g>`).join('')}</g>
    <path d="M430 92h460v410H430z" fill="#f0a3b2"/><path d="M420 84h480v14H420z" fill="#fff6ea"/><path d="M430 470h460v32H430z" fill="#d57f91"/><text x="660" y="136" text-anchor="middle" class="gr__name">Priya’s Dog Salon</text>
    <path d="M464 168h392v282H464z" fill="#fff6ea"/><g clip-path="url(#gr-w)"><path d="M474 178h372v262H474z" fill="#ffe2b0"/><path d="M474 178h372v262H474z" fill="none"/><path d="M700 232h120M700 236h120" stroke="#b98246" stroke-width="7"/><path d="M712 228v-26h16v26zM736 228v-34h12v34zM758 228v-22h20v22zM788 228v-30h14v30z" fill="#5fb3c9"/><path d="M736 206h12v8h-12zM788 210h14v7h-14z" fill="#fff"/>
      <g class="gr__priya" transform="translate(478 222)">${whole('priya')}<path d="M40 104h42l5 70H35z" fill="#fff6ea"/></g><g class="gr__hers" transform="translate(716 222)">${whole('claude')}</g>
      <path d="M560 398h190v60H560z" fill="#8f5a34"/><path d="M546 386h218v15H546z" fill="#b57a48"/>
      <g class="gr__tub" transform="translate(655 388) scale(.92)">${TUB}</g><g class="gr__heap" transform="translate(655 388)"><g fill="${FUR}"><ellipse cx="0" cy="-12" rx="66" ry="17"/><circle cx="-34" cy="-22" r="17"/><circle cx="4" cy="-30" r="21"/><circle cx="38" cy="-21" r="16"/></g><path d="M-30-22q8 9 18 2M6-32q10 8 18-2" fill="none" stroke="${SHADE}" stroke-width="4" stroke-linecap="round"/></g>
      <g class="gr__in"></g><g class="gr__clip"><path d="M0 0l30-9 5 14-31 8z" fill="#5d6673"/><path d="M0 0l-9 4 1 7 12 2z" fill="#dfe6ee"/></g>
      <g class="gr__blind"><path d="M474-84h372v262H474z" fill="#fbf3e4"/><path d="${Array.from({ length: 11 }, (_, i) => `M474 ${-62 + i * 24}h372`).join('')}" stroke="#dccfb8" stroke-width="3"/><path d="M474 168h372v10H474z" fill="#c9b997"/><path d="M660 178v16" stroke="#c9b997" stroke-width="3"/><circle cx="660" cy="199" r="6" fill="#e2506f"/><rect x="556" y="14" width="208" height="62" rx="16" fill="#fff"/><rect x="556" y="14" width="208" height="62" rx="16" fill="none" stroke="#dccfb8" stroke-width="2"/><text x="660" y="54" text-anchor="middle" class="gr__card">Priya is on it</text></g></g>
    ${cut(440, 440)}<path d="M456 440h408v16H456z" fill="#fff6ea"/>
    <g class="gr__small">${SMALL.map((art, i) => `<g class="gr__k" data-x="${472 + i * 78}">${art}</g>`).join('')}</g>
    <g transform="translate(958 262)">${whole('opencode')}<g class="gr__wig" fill="${FUR}"><circle cx="34" cy="36" r="17"/><circle cx="44" cy="17" r="18"/><circle cx="64" cy="8" r="19"/><circle cx="82" cy="20" r="17"/><circle cx="90" cy="40" r="15"/><circle cx="26" cy="60" r="13"/><circle cx="96" cy="62" r="13"/></g></g>
    <path class="gr__lead" fill="none" stroke="#e2506f" stroke-width="5" stroke-linecap="round"/><g class="gr__dog"><g class="gr__little">${POODLE}</g><g class="gr__big">${FLUFF}</g></g><g transform="translate(136 262)">${whole('maya')}</g></svg>
    <p class="gr__b" aria-hidden="true">${bubble(TALK.open[0])}</p><button type="button" class="gr__go" disabled>Mark as done</button></div><i class="gr__fl" aria-hidden="true"></i>
  <div class="tk-f">${keys('What Priya answers', WAYS, 1)}${say(LINES.open, Object.values(LINES))}</div></div>`;

/** Seconds: the question, the way in, the work alone or with everybody watching, the way out. */
const ASK = 0.75, IN = 0.55, WORK = [2.6, 4.2], OUT = 0.6, REST = 2.6, DOOR = [655, 388], HOME = [350, 500];
export function mount(host) {
  const el = host.querySelector('.gr'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], dog = q('.gr__dog'), little = q('.gr__little'), big = q('.gr__big'), lead = q('.gr__lead'), inside = q('.gr__in'), outside = dog.parentNode, blind = q('.gr__blind'), clipper = q('.gr__clip'), kids = all('.gr__k'), tufts = all('.gr__tufts > g'), talk = q('.gr__b'), words = talk.firstElementChild, finish = q('.gr__go'), buttons = all('.tk-keys button'), says = q('.tk-say span'), wig = q('.gr__wig'), tub = q('.gr__tub'), heap = q('.gr__heap'), hers = q('.gr__hers');
  let way = 1, s = STILL ? 2.6 : -ASK + 0.3, held = false, done = false, since = 9, down = 0, peek = STILL ? 1 : 0, timer = 0, scene;
  const long = () => IN + WORK[way === 0 ? 0 : 1];
  const at = () => (s < 0 ? 'ask' : way === 2 ? 'no' : s < long() + OUT ? AT[way] : done ? 'done' : 'back');
  const answer = (n) => { way = n; done = false; since = 9; s = STILL ? (n === 2 ? 1 : IN + 1.2) : -0.12; clearTimeout(timer); if (STILL && n !== 2) timer = setTimeout(() => { s = long() + OUT + 1; scene.redraw(); }, 2500); buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === n))); };
  const accept = () => { done = true; since = 0; };
  const put = (g, x, y, k = 1) => g.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${k.toFixed(3)})`);
  scene = timeline({ el, still: 0, frame(t, dt) {
    s += dt; since += dt;
    if (!held && !STILL) { const end = way === 2 ? 3.6 : long() + OUT + REST; if (way !== 2 && !done && s > long() + OUT + 1.3) accept(); if (s > end) { answer((way + 1) % 3); s = -ASK; } }
    const now = at(), end = long(), busy = way !== 2 && s >= 0 && s < end, k = way === 2 ? 0 : clamp((s - IN) / (end - IN - 0.25)), into = way === 2 || s < 0 ? 0 : ease(s / IN), out = way === 2 ? 0 : ease((s - end) / OUT);
    // The dog: in at the window, less and less of it, and out again.
    const go = into * (1 - out), within = go > 0.62, host2 = within ? inside : outside; if (dog.parentNode !== host2) { if (within) inside.append(dog); else outside.insertBefore(dog, lead.nextSibling); }
    const hop = Math.sin(clamp(out > 0 ? out : into) * Math.PI) * 74 + (now === 'done' && !STILL ? Math.abs(Math.sin(since * 9)) * 26 * clamp(1.5 - since) : 0), x = lerp(HOME[0], DOOR[0], go), y = lerp(HOME[1], DOOR[1], go) - hop;
    put(dog, x, y, within ? 0.86 : 1.06); const left = clamp(1 - k * 1.05), shake = busy && k > 0 && k < 1 && !STILL ? Math.sin(t * 46) * 2.2 * left : 0; big.style.opacity = left > 0.04 ? 1 : 0; big.setAttribute('transform', `translate(${shake.toFixed(1)} 0) scale(${(0.42 + 0.58 * left).toFixed(3)})`); little.style.opacity = k > 0.2 ? 1 : 0;
    // The lead: in your hand as long as the dog is with you.
    const held1 = go < 0.3, neck = k > 0.9 ? [x - 6, y - 60] : [x - 60, y - 88]; lead.style.opacity = held1 ? 1 : 0; lead.setAttribute('d', `M231 416Q${((231 + neck[0]) / 2).toFixed(0)} ${(Math.max(416, neck[1]) + 26).toFixed(0)} ${neck.map((v) => v.toFixed(0)).join(' ')}`);
    // The blind, whoever looks in, and the hair.
    const shut = busy && way === 0 && s > IN * 0.8 ? 1 : 0, look = busy && way === 1 && s > 0.35 ? 1 : 0; down = STILL ? shut : lerp(down, shut, 1 - Math.exp(-dt * 13)); peek = STILL ? look : lerp(peek, look, 1 - Math.exp(-dt * 8)); blind.setAttribute('transform', `translate(0 ${(down * 262).toFixed(1)})`);
    kids.forEach((g, i) => { const tip = look && !STILL ? Math.max(0, Math.sin(t * 5 + i * 1.9)) * 7 : 0; put(g, +g.dataset.x, 540 - 148 + (1 - clamp(peek * 1.3 - i * 0.06)) * 190 - tip, 0.62); g.style.opacity = peek > 0.02 ? 1 : 0; });
    const cutting = busy && k > 0.01 && k < 1; tufts.forEach((g, i) => { const u = (t * 0.75 + i / tufts.length) % 1, on = cutting && (STILL || s - IN > u * 1.1); put(g, 793 + (0.3 + hash(i, 2)) * 210 * u + Math.sin(t * 3 + i) * 6 * u, 40 - u * 58, 0.7 + hash(i, 5) * 0.9); g.setAttribute('opacity', on ? clamp((1 - u) * 2.4).toFixed(2) : 0); });
    const bite = 74 * (0.42 + 0.58 * left) * 0.86; clipper.style.opacity = cutting ? 1 : 0; clipper.setAttribute('transform', `translate(${(DOOR[0] + bite + (STILL ? 0 : Math.sin(t * 38) * 1.6)).toFixed(1)} ${(DOOR[1] - 70 + (STILL ? 0 : Math.sin(t * 4) * 44 * left)).toFixed(1)}) scale(1.15)`);
    tub.style.opacity = way === 2 ? 1 : 0; heap.style.opacity = way !== 2 && s > end ? 1 : 0; hers.style.opacity = way === 2 ? 0 : 1; wig.style.opacity = way !== 2 && s > end + OUT + 0.35 ? 1 : 0;
    // Words, and the one thing to press.
    if (el.dataset.at !== now) el.dataset.at = now; tell(says, LINES[now]); const what = now === 'open' && k > 0.72 ? 'open2' : now, [text, bx, by] = (innerWidth < 820 && PHONE_TALK[what]) || TALK[what]; if (text && words.textContent !== text) words.textContent = text; talk.toggleAttribute('data-on', Boolean(text) && (now !== 'open' || k > 0.16)); if (text) { talk.style.left = `${(bx / 12.4).toFixed(2)}%`; talk.style.bottom = `${(100 - by / 5.4).toFixed(2)}%`; const over = Math.max(0, talk.offsetParent ? talk.offsetParent.offsetLeft + talk.offsetLeft + words.offsetWidth + 10 - el.offsetWidth : 0); words.style.marginLeft = `${-over}px`; words.style.setProperty('--tail', `${Math.min(22 + over, words.offsetWidth - 34)}px`); } // whole at the right edge of a phone, its tail still at whoever speaks
    finish.disabled = now !== 'back';
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; answer(i); scene.redraw(); }; }); finish.onclick = () => { held = true; accept(); scene.redraw(); };
}
