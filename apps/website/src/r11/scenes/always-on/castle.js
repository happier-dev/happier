// Sleeping Beauty's castle. Everybody has nodded off where they stood, every computer too, and the roses grow. Three jobs are done all the
// same: a new flag goes up (a deploy on Vercel, Railway or Cloudflare), somebody looks into every window (the crawl after it), and the letter
// you had signed is posted on time. The one you haven't signed stays on your blanket.
// Truth: plans/2026-12-04-growth-pack-v2/02 F2c, F3b and plans/2026-12-02-always-on-vertical-slice F2: these three need no computer of yours.
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { LAPTOP, keys, robot } from './parts.js';

const JOBS = [
  { key: '02:14 A release', says: '<b>02:14, the new version goes live.</b> Vercel builds it, and it is followed to the end.', focus: 330 },
  { key: '02:16 A check', says: '<b>02:16, every page of it is looked at.</b> 48 pages, and one has lost its title.', focus: 0 },
  { key: '09:00 A post', says: '<b>09:00, the post you approved goes out.</b> The other one waits until you have read it.', focus: 300 },
];
/** Another drawing inside this one, w wide, its feet at y. */
const put = (svg, x, y, w, h, cls = '') => svg.replace(/<svg class="([^"]*)"/, `<svg class="$1 ${cls}" x="${x - w / 2}" y="${y - h}" width="${w}" height="${h}" overflow="visible"`);
const SHUT = '<path d="M45 52q6 5 12 0M63 52q6 5 12 0" fill="none" stroke="#2a1a14" stroke-width="2.6" stroke-linecap="round"/>';
const asleep = (who, x, y, w, full, lean, hat = '') => `<g transform="rotate(${lean} ${x} ${y})">${put(person(who, { full }).replace('</svg>', `${SHUT}${hat}</svg>`), x, y, w, full ? w * 2 : w * 1.1, 'eo-s')}</g>`;
const HELMET = '<path d="M34 46c-4-44 56-44 52 0l-6-6H40z" fill="#aeb6c6"/><path d="M60 6c14-14 26-2 20 8-8-6-14-4-20-2z" fill="#d8483b"/>', TOQUE = '<path d="M38 36h44v-10c16-4 8-26-8-22-6-12-24-12-28 0-16-4-24 18-8 22z" fill="#fffaf0" stroke="#e2d6c4" stroke-width="2"/>';
const zz = (x, y, late = 0) => `<g class="eo-z" transform="translate(${x} ${y})"><text style="animation-delay:${late}s">z</text><text style="animation-delay:${late + 1.2}s">z</text><text style="animation-delay:${late + 2.4}s">z</text></g>`;
const WIN = Array.from({ length: 21 }, (_, i) => -1200 + i * 120), BAD = 13;
const windows = WIN.map((x, i) => `<g class="eo-w" data-i="${i}"><path d="M${x - 22} 262v-44c0-32 44-32 44 0v44z"/><path d="M${x} 196v66M${x - 22} 228h44" stroke="var(--stone-3)" stroke-width="4"/></g>`).join('');
const merlons = (from, to, y) => { let d = ''; for (let x = from; x < to; x += 48) d += `M${x} ${y}h28v22h-28z`; return `<path d="${d}" fill="var(--stone)"/>`; };
const arches = Array.from({ length: 12 }, (_, i) => -1210 + i * 220).map((x) => `<path d="M${x - 88} 446v-62c0-92 176-92 176 0v62z" fill="var(--hall)"/>`).join('');
const rose = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#e0476b"/><path d="M${x - r * 0.5} ${y}q${r * 0.5} ${-r * 0.8} ${r} 0q-${r * 0.5} ${r * 0.7} -${r} 0" fill="none" stroke="#a82848" stroke-width="2.4"/>`;
const roses = (() => { let vine = 'M-1300 462', out = ''; for (let i = 0; i < 52; i++) { const x = -1300 + i * 50; vine += `q25 ${i % 2 ? -26 : 14} 50 0`; out += `<path d="M${x + 18} ${456 - (i % 3) * 6}q12-14 24-2-12 10-24 2z" fill="#3f8a4d"/>${i % 2 ? rose(x + 34, 450 - ((i * 7) % 4) * 6, 9 + (i % 3)) : ''}`; } for (const x of [-990, -330, 550, 1210]) { out += `<path d="M${x} 466c-30-40 26-70 0-112s22-66 2-104" fill="none" stroke="#3f8a4d" stroke-width="7"/>`; [430, 392, 350, 312, 270].forEach((y, k) => { out += rose(x + (k % 2 ? 14 : -12), y, 9 + (k % 2) * 2); }); } return `<path d="${vine}" fill="none" stroke="#3f8a4d" stroke-width="8"/>${out}`; })();
const flag = (n, c, cls) => `<g class="${cls}"><path d="M332 0c26-10 40 10 78-2v44c-38 12-52-8-78 2z" fill="${c}"/><text x="371" y="30" text-anchor="middle" font-size="23" font-weight="700" fill="#fff">${n}</text></g>`;
const letter = (seal) => `<path d="M0 0h54v36H0z" fill="#fffaf0" stroke="#d8c8ae" stroke-width="2"/><path d="M0 0l27 20L54 0" fill="none" stroke="#d8c8ae" stroke-width="2.5"/>${seal ? '<circle cx="27" cy="21" r="9" fill="#2f9e64"/><path d="M22.500 21l3.500 3.500 6-7" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' : ''}`;

export const html = `<div class="eo" data-job="2"><div class="eo__s"><svg class="eo__w" viewBox="-1300 -10 2600 484" aria-hidden="true" font-family="Inter,sans-serif">
  <path d="M246 40h176v240H246z" fill="var(--stone-2)"/>${merlons(238, 430, 22).replace('var(--stone)', 'var(--stone-2)')}<path d="M238 40h192v14H238z" fill="var(--stone-3)"/><path d="M330-96V24" stroke="#8a6a45" stroke-width="6"/>
  ${flag(42, '#8d93a5', 'eo-old')}${flag(43, '#d8483b', 'eo-new')}<g class="eo-r1">${put(robot('codex'), 296, 42, 62, 80)}</g>
  <path d="M-660 90h130v190h-130z" fill="var(--stone-2)"/><path d="M-680 92l85-98 85 98z" fill="var(--roof)"/><path d="M-612 176v-26c0-22 34-22 34 0v26z" fill="var(--pane)"/>
  <path d="M790 110h120v170H790z" fill="var(--stone-2)"/><path d="M772 112l78-86 78 86z" fill="var(--roof)"/><path d="M834 186v-24c0-20 32-20 32 0v24z" fill="var(--pane)"/>
  <path d="M-1300 172h2600v290h-2600z" fill="var(--stone)"/>${merlons(-1300, 1300, 152)}<path d="M-1300 276h2600v13h-2600z" fill="var(--stone-3)"/><g fill="none" stroke="var(--stone-3)" stroke-width="3" opacity=".5"><path d="M-1160 300h40M-880 192h46M-480 300h40M-150 188h44M80 300h36M480 190h44M700 300h40M1010 190h40"/></g>
  ${windows}<g class="eo-r2">${put(robot('claude', { arm: '<path d="M83 95v16" stroke="#8a6a45" stroke-width="4"/><rect x="72" y="108" width="22" height="24" rx="5" fill="#ffd76a"/>' }), 0, 278, 58, 75)}</g>
  <g class="eo-tag"><path d="M${WIN[BAD] - 52} 164h104v28h-44l-8 9-8-9h-44z" fill="#fff"/><text x="${WIN[BAD]}" y="183" text-anchor="middle" font-size="14.500" font-weight="600" fill="#8c2438">No title</text></g>
  ${arches}<path d="M-1300 446h2600v30h-2600z" fill="var(--floor)"/>
  ${asleep('jules', -1010, 452, 74, true, -7)}${zz(-980, 306, 0.8)}
  <g transform="translate(-690 0)"><path d="M-6 414h86v26c0 16-86 16-86 0z" fill="#4a4f60"/><path d="M-14 406h102v12h-102z" fill="#646a7d"/><path d="M42 408l26-60" stroke="#c08a52" stroke-width="8" stroke-linecap="round"/></g>${asleep('ben', -724, 452, 78, true, 9, TOQUE)}${zz(-690, 294)}
  <path d="M-398 214V452" stroke="#8a6a45" stroke-width="7"/><path d="M-398 186l11 34h-22z" fill="#aeb6c6"/>${asleep('jonas', -430, 452, 78, true, 8, HELMET)}${zz(-404, 292, 1.6)}
  <g class="eo-dog"><path d="M-280 452c-8-40 30-54 64-50 40 2 62 26 54 50z" fill="#c98a52"/><path d="M-300 452c-4-30 26-40 46-28 16 10 12 28 2 28z" fill="#dba06a"/><path d="M-268 420c12 0 16 14 10 26-10 0-18-12-10-26z" fill="#a86c3a"/><path d="M-292 440q6 4 11 0" fill="none" stroke="#4a2a12" stroke-width="2.6" stroke-linecap="round"/><circle cx="-300" cy="444" r="4" fill="#4a2a12"/></g>
  <g><path d="M-116 330h14v124h-14zM190 330h14v124h-14z" fill="#7a4a2a"/><path d="M-130 318h348l-16 26h-316z" fill="#b8325c"/><path d="M-112 392h310v52h-310z" fill="#8f2348"/><path d="M-92 378h84v28h-84z" fill="#fff"/>${asleep('maya', -46, 414, 74, false, -76)}<path d="M-58 384c60-22 186-18 252 2v40H-58z" fill="#f0b4c6"/><path d="M-58 402q126-24 252 0v44H-58z" fill="#e593ac"/></g>${zz(-60, 340, 0.4)}
  <g transform="translate(58 308) scale(.62)">${LAPTOP}</g><g transform="translate(142 372) rotate(-8) scale(.8)">${letter(false)}</g><text class="eo-wait" x="168" y="366" text-anchor="middle" font-size="14.500" font-weight="600">Not read</text>
  <g><path d="M520 364h64v88h-64z" fill="#d8a52c"/><path d="M514 364c0-32 76-32 76 0z" fill="#e9bd4a"/><path d="M532 378h40v7h-40z" fill="#5a4210"/></g><g class="eo-r3">${put(robot('antigravity'), 0, 452, 68, 88)}<g class="eo-let" transform="translate(20 392) scale(.8)">${letter(true)}</g></g>
  ${asleep('alex', 790, 452, 78, true, -8, HELMET)}${zz(806, 292, 2)}${asleep('ana', 1060, 452, 74, true, 8)}${zz(1090, 306, 1)}
  ${roses}</svg></div>
  ${keys('What gets done', JOBS.map((j) => j.key), 2)}<p class="ao-t ed-reserve"><span aria-live="polite">${JOBS[2].says}</span>${reserveHTML(JOBS.map((j) => j.says))}</p></div>`;

const START = [0, 4, 9.6], END = [3.6, 9.2, 13.4], OVER = 15.4;
export function mount(host) {
  const el = host.querySelector('.eo'), $ = (s) => el.querySelector(s), svg = $('.eo__w'), buttons = [...el.querySelectorAll('.ao-keys button')], says = $('.ao-t span'), panes = [...el.querySelectorAll('.eo-w')], oldFlag = $('.eo-old'), newFlag = $('.eo-new'), r1 = $('.eo-r1'), r2 = $('.eo-r2'), r3 = $('.eo-r3'), note = $('.eo-let'), tag = $('.eo-tag');
  let job = -1, only = -1, began = 0, pan = 0;
  const go = (j) => { if (j === job) return; job = j; el.dataset.job = j; press(buttons, j); says.innerHTML = JOBS[j].says; };
  const scene = timeline({ el, frame(t, dt) {
    let u = STILL ? (only < 0 ? OVER - 0.1 : END[only]) : t - began; if (only >= 0) u = Math.min(u, END[only]); else if (u > OVER) { began = t; u = 0; }
    go(u < START[1] ? 0 : u < START[2] ? 1 : 2);
    const down = ease((u - 0.5) / 1), up = ease((u - 1.6) / 1.1), pull = u > 0.5 && u < 2.8; oldFlag.style.transform = `translateY(${(-92 + down * 112).toFixed(1)}px)`; oldFlag.style.opacity = 1 - clamp((down - 0.8) * 5); newFlag.style.transform = `translateY(${(20 - up * 112).toFixed(1)}px)`; newFlag.style.opacity = clamp(up * 6); r1.style.transform = `translateY(${pull ? (-Math.abs(Math.sin(t * 9)) * 7).toFixed(1) : 0}px)`;
    // The check walks along the ledge with a lantern; a window it has looked into stays lit for a while.
    const walk = clamp((u - START[1]) / (END[1] - START[1] - 0.6)), wide = innerWidth < 820 ? 420 : Math.min(1100, innerWidth / 2 + 40), x = -wide + walk * (wide + Math.min(wide, 620)); r2.style.transform = `translate(${x.toFixed(1)}px, ${walk > 0 && walk < 1 ? (-Math.abs(Math.sin(t * 11)) * 4).toFixed(1) : 0}px)`; r2.style.opacity = u < START[1] - 0.2 ? 0 : 1;
    panes.forEach((p, i) => { p.toggleAttribute('data-lit', u >= START[1] && x > WIN[i] - 26); p.toggleAttribute('data-bad', i === BAD && x > WIN[i]); }); tag.style.opacity = x > WIN[BAD] && u >= START[1] ? 1 : 0;
    const post = ease((u - START[2] - 0.7) / 1.7), drop = clamp((u - START[2] - 2.6) / 0.5); r3.style.transform = `translate(${(268 + post * 198).toFixed(1)}px, ${post > 0 && post < 1 ? (-Math.abs(Math.sin(t * 10)) * 5).toFixed(1) : 0}px)`; note.style.transform = `translate(${(20 + drop * 46).toFixed(1)}px, ${(392 - Math.sin(drop * Math.PI) * 34 - drop * 12).toFixed(1)}px) scale(${(0.8 - drop * 0.35).toFixed(2)})`; note.style.opacity = drop < 1 ? 1 : 0;
    // A phone shows a part of the castle and moves along to where something is being done.
    if (innerWidth < 820) { const goal = -(job === 1 ? clamp(x, -240, 460) : JOBS[job].focus); pan = STILL ? goal : pan + (goal - pan) * clamp(dt * 4); svg.style.translate = `${(pan * svg.clientWidth / 2600).toFixed(1)}px 0`; } else svg.style.translate = '';
  } });
  buttons.forEach((b, j) => { b.onclick = () => { only = j; began = scene.t - START[j]; scene.redraw(); }; }); scene.redraw();
}
