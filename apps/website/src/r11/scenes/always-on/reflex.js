// At the doctor's: five things you run sit on one long bench with their legs hanging down. A tap on every knee, again and again: the leg kicks,
// so it's fine. Take one down, and its leg stays where it is. After the third tap the bell rings, and Codex comes running with its bag.
import { robot } from './parts.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';

const CHECKS = [
  { kind: 'HTTP', target: 'api.fathom.dev/health', ok: '200 · 84 ms', c: '#e5794e', d: '<text x="65" y="60" text-anchor="middle" font-size="24" font-weight="700" fill="#fff" font-family="Inter,sans-serif">200</text>' },
  { kind: 'TLS cert', target: 'fathom.dev', ok: 'Expires in 41 days', c: '#4a9d8a', d: '<path d="M65 34l19 7v14c0 14-10 20-19 24-9-4-19-10-19-24V41z" fill="#fff"/><path d="M57 56l6 6 11-12" fill="none" stroke="#4a9d8a" stroke-width="4"/>' },
  { kind: 'TCP', target: 'db.fathom.dev:5432', ok: 'Open · 12 ms', c: '#4f7fc0', d: '<ellipse cx="65" cy="40" rx="20" ry="7" fill="#fff"/><path d="M45 46q20 11 40 0v9q-20 11-40 0zM45 61q20 11 40 0v9q-20 11-40 0z" fill="#fff"/>' },
  { kind: 'DNS', target: 'fathom.dev · A record', ok: 'Resolves', c: '#8a6bbd', d: '<g fill="none" stroke="#fff" stroke-width="3.500"><circle cx="65" cy="54" r="20"/><path d="M45 54h40M65 34c-13 12-13 28 0 40 13-12 13-28 0-40z"/></g>' },
  { kind: 'Heartbeat', target: 'nightly-backup', ok: 'Pinged at 02:00', c: '#d85a72', d: '<path d="M65 76C38 58 42 36 55 36c6 0 10 6 10 9 0-3 4-9 10-9 13 0 17 22-10 40z" fill="#fff"/>' },
];
const patient = (p) => `<svg viewBox="0 0 130 250" aria-hidden="true"><g class="rx-leg"><path d="M44 128v52" stroke="${p.c}" stroke-width="17" stroke-linecap="round"/><path d="M34 196c0-15 34-15 40 0z" fill="#2b2f3a"/></g><g class="rx-leg rx-leg--k"><path d="M86 128v52" stroke="${p.c}" stroke-width="17" stroke-linecap="round"/><path d="M76 196c0-15 34-15 40 0z" fill="#2b2f3a"/></g>
  <path d="M30 116h26v18H40q-10-4-10-18zM72 116h28q0 14-10 18H72z" fill="${p.c}"/><rect x="14" y="10" width="102" height="114" rx="17" fill="${p.c}"/><rect x="14" y="98" width="102" height="26" rx="13" fill="#000" opacity=".12"/>${p.d}
  <g class="rx-eyes"><circle cx="50" cy="92" r="8" fill="#fff"/><circle cx="80" cy="92" r="8" fill="#fff"/><g class="rx-pup"><circle cx="50" cy="93" r="4" fill="#1d1a1c"/><circle cx="80" cy="93" r="4" fill="#1d1a1c"/></g></g><path class="rx-shut" d="M42 93q8 6 16 0M72 93q8 6 16 0" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path class="rx-smile" d="M59 108q6 6 12 0" fill="none" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/><circle class="rx-lamp" cx="65" cy="2" r="6"/></svg>`;
const DOCTOR = `<svg class="rx-doc" viewBox="0 0 150 170" aria-hidden="true"><ellipse cx="56" cy="164" rx="44" ry="5" fill="#000" opacity=".16"/><path d="M42 132v24M66 132v24" stroke="#2c2f45" stroke-width="13" stroke-linecap="round"/><path d="M24 142V98c0-13 10-18 18-18h24c8 0 18 5 18 18v44z" fill="#fff"/><path d="M54 84v58" stroke="#c7cfda" stroke-width="2.500"/><path d="M40 82q-4 24 12 26M68 82q2 14-4 20" fill="none" stroke="#3a4150" stroke-width="3.500"/><circle cx="54" cy="110" r="6" fill="#aab3c2"/><path d="M27 98q-12 10-8 26" fill="none" stroke="#f3f5f9" stroke-width="13" stroke-linecap="round"/>
  <rect x="16" y="22" width="76" height="58" rx="18" fill="#e8ebf1"/><rect x="23" y="29" width="62" height="44" rx="12" fill="#1a1c2e"/><svg x="40" y="37" width="28" height="28" viewBox="0 0 96 96" ><image href="/r11/assets/logo-light.png" width="440" height="96"/></svg><path d="M16 34q38-16 76 0" fill="none" stroke="#3a4150" stroke-width="5"/><circle cx="76" cy="26" r="12" fill="#cfe6f5" stroke="#8fa3b8" stroke-width="3"/>
  <g class="rx-arm"><path d="M80 98L106 92" stroke="#f3f5f9" stroke-width="13" stroke-linecap="round"/><circle cx="108" cy="92" r="7" fill="#1a1c2e"/><path d="M108 94l22-34" stroke="#a0a8b5" stroke-width="5"/><path d="M118 46l28 18-9 12-28-18z" fill="#d8483b"/></g></svg>`;
const BAG = '<g transform="translate(66 92)"><path d="M10 0q8-12 16 0" fill="none" stroke="#7d2219" stroke-width="4"/><rect width="36" height="26" rx="5" fill="#d8483b"/><path d="M18 6v14M11 13h14" stroke="#fff" stroke-width="5"/></g>';
const CHART = `<svg class="rx-chart" viewBox="0 0 110 150" aria-hidden="true"><rect width="110" height="150" rx="4" fill="#fff"/>${[[34, 34, 1], [22, 62, 2], [16, 84, 3], [11, 102, 4], [8, 117, 5], [5.5, 130, 7]].map(([s, y, n]) => `<text x="55" y="${y}" text-anchor="middle" font-size="${s}" font-weight="700" fill="#262a33" font-family="Inter,sans-serif">${Array(n).fill('200').join(' ')}</text>`).join('')}</svg>`;
const PLANT = '<svg viewBox="0 0 120 200" aria-hidden="true"><path d="M60 130Q20 100 14 40 60 60 60 130 58 50 92 14 112 74 60 130 70 86 114 74 108 118 60 130" fill="#4a9d6b"/><path d="M32 128h56l-9 70H41z" fill="#c8704a"/></svg>';

export const html = `<div class="rx" data-down="false"><div class="rx__s"><div class="rx__w"><div class="rx__wall" aria-hidden="true"><i style="--x:-700px">${CHART}</i><i style="--x:590px">${CHART}</i></div><i class="rx__bench"></i><i class="rx__floor"></i>
    <i class="rx__pl" style="--x:-905px" aria-hidden="true">${PLANT}</i><i class="rx__pl" style="--x:785px" aria-hidden="true">${PLANT}</i>
    <ol>${CHECKS.map((p, i) => `<li data-n="${i}" data-ok>${patient(p)}<p><b>${p.kind}</b><code>${p.target}</code><span class="ed-reserve"><em data-say>${p.ok}</em>${reserveHTML(i ? [p.ok] : [p.ok, 'No answer · 3 failed'])}</span></p></li>`).join('')}</ol>
    <i class="rx__d" aria-hidden="true">${DOCTOR}</i><p class="rx__n" aria-hidden="true"></p><i class="rx__c" aria-hidden="true">${robot('codex', { arm: BAG })}</i>
    <div class="rx__a"><p><b>api.fathom.dev is down</b>3 failed · 04:12 · to Inbox and Telegram</p><p><b>Investigate an outage</b>Codex on build-box</p></div></div></div>
  <p class="lw__k"><button type="button" class="go" aria-pressed="false"><span class="ed-reserve"><span>Take api.fathom.dev down</span>${reserveHTML(['Take api.fathom.dev down', 'Bring it back up'])}</span></button></p><p class="ao-t">Checked from outside your servers, every minute.</p></div>`;

const AT = [-496, -248, 0, 248, 496], STEP = 0.92, REACH = -96;
export function mount(host) {
  const el = host.querySelector('.rx'), $ = (s) => el.querySelector(s), folk = [...el.querySelectorAll('[data-n]')].map((n) => ({ n, body: n.querySelector('svg'), leg: n.querySelector('.rx-leg--k'), pup: n.querySelector('.rx-pup'), say: n.querySelector('[data-say]') })), doc = $('.rx__d'), arm = $('.rx-arm'), note = $('.rx__n'), codex = $('.rx__c'), world = $('.rx__w'), key = $('.rx button'), label = key.querySelector('span > span');
  let down = false, used = false, at = STILL ? 0 : 3, began = 0, taps = 0, x = AT[at] + REACH, rang = null, cx = 1500, cam = 0, hit = false; const kicks = folk.map(() => -9);
  const setDown = (v) => { down = v; taps = 0; rang = null; el.dataset.down = v; el.removeAttribute('data-rang'); key.setAttribute('aria-pressed', v); set(label, v ? 'Bring it back up' : 'Take api.fathom.dev down'); folk[0].n.toggleAttribute('data-ok', !v); folk[0].n.toggleAttribute('data-dead', v); set(folk[0].say, v ? 'Checking' : CHECKS[0].ok); at = 0; began = scene ? scene.t : 0; hit = false; };
  const ring = (t) => { rang = t; el.setAttribute('data-rang', ''); set(folk[0].say, 'No answer · 3 failed'); };
  let scene;
  const frame = (t, dt) => {
    const phone = innerWidth < 1024, sp = phone ? 248 : Math.min(248, innerWidth / 4 - 86); AT.forEach((_, i) => { AT[i] = (i - 2) * sp; }); let u = t - began; const who = at, stuck = down && who === 0;
    if (!STILL && u > STEP && !(stuck && taps < 3)) { if (stuck && rang !== null && t - rang < 5.5) u = STEP - 0.01; else { at = (at + 1) % 5; began = t; u = 0; hit = false; if (at === 0 && !used) setDown(!down); } } else if (!STILL && u > STEP) { began = t - 0.3; u = 0.3; hit = false; }
    const goal = AT[at] + REACH, dx = goal - x; x += STILL ? dx : dx * clamp(dt * 13); const walks = Math.abs(dx) > 6, sw = clamp((u - 0.36) / 0.14), back = clamp((u - 0.52) / 0.2), a = ease(sw) * (1 - back);
    if (u > 0.5 && !hit) { hit = true; if (stuck) { taps += 1; if (taps === 3 && rang === null) ring(t); } else kicks[at] = t; }
    doc.style.transform = `translate(${x.toFixed(1)}px, ${(walks ? -Math.abs(Math.sin(t * 16)) * 7 : 0).toFixed(1)}px) rotate(${(walks ? Math.sin(t * 16) * 2.5 : 0).toFixed(1)}deg)`; arm.style.transform = `rotate(${(-34 + a * 62).toFixed(1)}deg)`;
    folk.forEach((f, i) => { const s = t - kicks[i], k = s < 0 || s > 1.1 ? 0 : Math.sin(clamp(s / 0.16) * Math.PI * 0.5) * Math.exp(-Math.max(0, s - 0.16) * 4.4) * Math.cos(Math.max(0, s - 0.16) * 9); const dead = i === 0 && down; f.leg.style.transform = `rotate(${(dead ? 0 : -k * 66 + Math.sin(t * 1.5 + i) * 3).toFixed(1)}deg)`; f.body.style.transform = `translateY(${(k > 0 ? -k * 9 : 0).toFixed(1)}px) rotate(${dead ? -5 : 0}deg)`; f.pup.style.transform = `translateX(${clamp((x - AT[i]) / 90, -3.5, 3.5).toFixed(1)}px)`; });
    const say = stuck && u > 0.5 ? `${taps} of 3` : ''; if (say) set(note, say); note.toggleAttribute('data-on', !!say); note.style.transform = `translate(${AT[0]}px, 0) translate(-50%, 0)`;
    const beside = innerWidth < 1500, run = rang !== null ? AT[0] + (beside ? 116 : -190) : 1500; if (rang !== null && cx > 1400) cx = beside ? innerWidth / 2 + (phone ? AT[0] : 0) + 60 : -1100; cx = STILL ? run : rang === null ? (cx > 1400 ? cx : cx - 700 * dt < -1300 ? 1500 : cx - 700 * dt) : cx + clamp(run - cx, -560 * dt, 560 * dt); codex.style.transform = `translate(${cx.toFixed(1)}px, ${(Math.abs((rang === null ? -1300 : run) - cx) > 4 ? -Math.abs(Math.sin(t * 15)) * 8 : 0).toFixed(1)}px)`; codex.style.opacity = cx > 1400 ? 0 : 1;
    // On a phone the picture follows the doctor.
    const to = phone ? -AT[at] : 0; cam += (to - cam) * (STILL ? 1 : clamp(dt * 7)); world.style.setProperty('--cam', `${cam.toFixed(1)}px`);
  };
  scene = timeline({ el, frame: (t, dt) => frame(t, dt) });
  key.onclick = () => { used = true; setDown(!down); if (STILL && down) { taps = 3; ring(0); } scene.redraw(); };
}
