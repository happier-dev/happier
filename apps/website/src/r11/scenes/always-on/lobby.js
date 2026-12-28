// A hotel lobby in the middle of the night. Your laptop sleeps in the armchair. Behind the desk an owl in a porter's cap is awake: whoever rings
// gets an answer, and tiptoes past the laptop to the lift. The guests are the four things that came in last night; press one to call it up.
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { FROM, LAPTOP, ZZZ, badge, glyph, keys } from './parts.js';

const NIGHT = [
  { t: '22:47', at: 'github', what: 'Pull request #482 opened on fathom/web', did: 'Claude reviewed it on build-box.' },
  { t: '02:14', at: 'telegram', what: '“Checkout returns 500s. Can you look?”', did: 'I woke build-box, and it replied at 02:19.' },
  { t: '04:12', at: 'monitor', what: 'api.fathom.dev failed 3 checks in a row', did: 'Codex started to investigate.' },
  { t: '06:00', at: 'schedule', what: 'Morning brief for the ops team', did: 'It’s in #ops on Slack.' },
];
/** A guest: the logo is the head, 90 by 170 with a suitcase. */
const HEAD = { schedule: '<path d="M22 14 12 24M68 14l10 10" stroke="#7a4c10" stroke-width="5" stroke-linecap="round"/><circle cx="22" cy="13" r="9" fill="#f4c14f"/><circle cx="68" cy="13" r="9" fill="#f4c14f"/>', monitor: '<path d="M45 8V0" stroke="#7d2219" stroke-width="4"/><circle cx="45" cy="0" r="4" fill="#ffb3a8"/>' };
const COATS = { github: '#6b7383', telegram: '#1c6f9f', monitor: '#7f3a52', schedule: '#5a4a86' };
const guest = (id) => `<svg viewBox="0 -8 90 178" aria-hidden="true"><g class="hl-l"><path d="M37 122v40" stroke="#33262b" stroke-width="13" stroke-linecap="round"/><path d="M28 169c0-10 20-10 20 0z" fill="#1c1418"/></g><g class="hl-l hl-l--2"><path d="M54 122v40" stroke="#33262b" stroke-width="13" stroke-linecap="round"/><path d="M45 169c0-10 20-10 20 0z" fill="#1c1418"/></g>
  <path d="M20 134V92c0-15 13-22 25-22s25 7 25 22v42q-25 9-50 0z" fill="${COATS[id]}"/><path d="M45 74v60" stroke="#000" stroke-opacity=".18" stroke-width="2"/><path d="M34 70l11 12 11-12z" fill="#fff"/>
  ${HEAD[id] || ''}<circle cx="45" cy="38" r="31" fill="${FROM[id].tint}"/><circle cx="45" cy="38" r="31" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="2"/>${glyph(id, 28, 21, 34)}
  <path d="M69 92q12 10 9 26" fill="none" stroke="${COATS[id]}" stroke-width="11" stroke-linecap="round"/><path d="M71 122h14" stroke="#4b2e1c" stroke-width="4"/><rect x="60" y="126" width="34" height="27" rx="4" fill="#a8693c"/><path d="M68 126v27M86 126v27" stroke="#7d4a27" stroke-width="3"/></svg>`;

const OWL = `<svg class="hl-owl" viewBox="0 0 180 200" aria-hidden="true"><path d="M26 200V122c0-40 128-40 128 0v78z" fill="#7a4a33"/><path d="M50 200v-60c0-26 80-26 80 0v60z" fill="#eed8b4"/>${[0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c) => `<path d="M${60 + c * 16 + (r % 2) * 8} ${146 + r * 17}q5 8 10 0" fill="none" stroke="#c9a573" stroke-width="3" stroke-linecap="round"/>`)).join('')}
  <path d="M28 128c-18 22-16 54-2 72h26c-8-30-8-56-2-80zM152 128c18 22 16 54 2 72h-26c8-30 8-56 2-80z" fill="#5f3726"/><path d="M78 118l12 8 12-8v16l-12-6-12 6z" fill="#b8323f"/>
  <g class="hl-head"><path d="M28 62c-6-16-8-30-4-42 14 4 24 10 32 18h68c8-8 18-14 32-18 4 12 2 26-4 42 6 40-22 62-62 62S22 102 28 62z" fill="#8a5a3f"/>
    <g class="hl-face"><circle cx="62" cy="74" r="30" fill="#f3dfbd"/><circle cx="118" cy="74" r="30" fill="#f3dfbd"/><circle cx="62" cy="74" r="20" fill="#f7b733"/><circle cx="118" cy="74" r="20" fill="#f7b733"/><g class="hl-pup"><circle cx="62" cy="74" r="11.500" fill="#1d1512"/><circle cx="118" cy="74" r="11.500" fill="#1d1512"/><circle cx="66" cy="69" r="4" fill="#fff"/><circle cx="122" cy="69" r="4" fill="#fff"/></g><g class="hl-lid"><path d="M32 74a30 30 0 0 1 60 0zM88 74a30 30 0 0 1 60 0z" fill="#8a5a3f"/></g><path d="M90 78l9 11-9 13-9-13z" fill="#e08a2e"/></g>
    <path d="M52 32h76l-5-26q-33-10-66 0z" fill="#b8323f"/><path d="M50 28h80v10q-40 8-80 0z" fill="#f0c04c"/><text x="90" y="23" text-anchor="middle" font-size="13" font-weight="600" fill="#ffe9b0" font-family="Inter,sans-serif">24 h</text></g></svg>`;

/** The key rack: every used room keeps its light on. */
const ROOMS = Array.from({ length: 24 }, (_, i) => i), LIT = [3, 13, 20, 9];
const rack = `<ol class="hl-rack">${ROOMS.map((i) => `<li${LIT.includes(i) ? ` data-room="${LIT.indexOf(i)}"` : ''}><svg viewBox="0 0 20 26"><path d="M10 2v5" stroke="#d9a94a" stroke-width="2"/><path d="M5 8h10v14q-5 4-10 0z" fill="#d9a94a"/></svg></li>`).join('')}</ol>`;
const sconce = (x) => `<g transform="translate(${x} 128)"><path d="M0 44v-14M-13 30h26" stroke="#c99a3e" stroke-width="4"/><path d="M-17 28L-10 2h20l7 26z" fill="#ffe3a0"/><ellipse cy="4" rx="66" ry="74" fill="#ffdf96" opacity=".16"/></g>`;
const palm = (x) => `<g transform="translate(${x} 400)">${[-58, -34, -12, 14, 38, 60].map((d, i) => `<path d="M0-58q${d * 0.5}-${84 - Math.abs(d) * 0.4} ${d * 1.25}-${46 - i % 2 * 12 + (60 - Math.abs(d)) * 0.9}" fill="none" stroke="${i % 2 ? '#3f7d58' : '#2f6748'}" stroke-width="11" stroke-linecap="round"/>`).join('')}<path d="M-24-58h48l-7 58h-34z" fill="#c99a3e"/><path d="M-27-64h54v12h-54z" fill="#e2b558"/></g>`;
const frame = (x, y, w, h, fill, d) => `<g transform="translate(${x} ${y})"><rect width="${w}" height="${h}" fill="#c99a3e"/><rect x="7" y="7" width="${w - 14}" height="${h - 14}" fill="${fill}"/>${d}</g>`;
const ROOM = `<svg class="hl-bg" viewBox="-1300 0 2600 470" aria-hidden="true"><defs><pattern id="hl-w" width="46" height="46" patternUnits="userSpaceOnUse"><path d="M23 6l7 9-7 9-7-9zM0 29l7 9-7 9-7-9zM46 29l7 9-7 9-7-9z" fill="var(--damask)"/></pattern></defs>
  <rect x="-1300" width="2600" height="300" fill="url(#hl-w)"/><rect x="-1300" width="2600" height="16" fill="var(--trim)"/><rect x="-1300" y="16" width="2600" height="5" fill="#c99a3e"/>
  <rect x="-1300" y="292" width="2600" height="108" fill="var(--panel)"/><rect x="-1300" y="286" width="2600" height="9" fill="var(--trim)"/>${Array.from({ length: 22 }, (_, i) => `<rect x="${-1290 + i * 120}" y="312" width="100" height="70" fill="none" stroke="#000" stroke-opacity=".16" stroke-width="4"/>`).join('')}
  <rect x="-1300" y="400" width="2600" height="70" fill="var(--floor)"/>${Array.from({ length: 33 }, (_, i) => `<path d="M${-1300 + i * 80} 400h40l${(i - 16) * 2.4} 70h-44z" fill="var(--floor-2)"/>`).join('')}<path d="M-1300 418h2600v34h-2600z" fill="#b8323f"/><path d="M-1300 422h2600M-1300 448h2600" stroke="#f0c04c" stroke-width="2.500"/>
  ${[-1100, -430, 430, 650, 1100].map(sconce).join('')}${palm(-352)}${palm(970)}${palm(-1010)}
  ${frame(-700, 74, 130, 96, '#24406b', '<path d="M7 66l34-26 24 18 30-32 28 34v29H7z" fill="#3b629b"/><circle cx="98" cy="28" r="9" fill="#fff3cf"/>')}${frame(-548, 92, 74, 78, '#e9d9b5', '<path d="M22 60q0-28 15-28t15 28z" fill="#8a5a3f"/><circle cx="31" cy="42" r="4" fill="#f7b733"/><circle cx="43" cy="42" r="4" fill="#f7b733"/>')}
  <g transform="translate(-890 120)"><rect x="-68" y="-20" width="136" height="300" fill="#c99a3e"/><rect x="-54" y="-2" width="108" height="282" fill="#3a2a30"/><g class="hl-lift"><rect x="-54" y="-2" width="53" height="282" fill="#d8b36a"/><rect x="1" y="-2" width="53" height="282" fill="#d8b36a"/><path d="M-42 14h30v250h-30zM12 14h30v250H12z" fill="none" stroke="#a87f38" stroke-width="3"/></g><rect x="-40" y="-52" width="80" height="26" rx="13" fill="#2a1d22"/><path class="hl-up" d="M-7-34l7-10 7 10z" fill="#ffcf5c"/></g>
  <g transform="translate(800 96)"><rect x="-92" y="-14" width="184" height="318" fill="#c99a3e"/><rect x="-78" width="156" height="304" fill="#16204a"/><circle cx="34" cy="54" r="19" fill="#fff0c4"/><g fill="#fff">${[[-54, 30], [-30, 74], [-60, 120], [52, 116], [6, 26], [60, 22], [-10, 128]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.900"/>`).join('')}</g><path d="M-78 236q40-34 70-14t86-18v100H-78z" fill="#0e1532"/><path d="M0 0v304M-78 176H78" stroke="#c99a3e" stroke-width="8"/></g></svg>`;
const CHAIR = `<svg class="hl-chair" viewBox="0 0 220 230" aria-hidden="true"><path d="M30 210v18M190 210v18" stroke="#3a2417" stroke-width="12" stroke-linecap="round"/><path d="M34 120C24 30 58 20 110 20s86 10 76 100z" fill="#2f6f73"/><path d="M34 120C24 30 58 20 110 20s86 10 76 100l-14 0c6-68-14-84-62-84s-68 16-62 84z" fill="#255a5e"/><g transform="translate(35 48)">${LAPTOP}</g><path d="M36 128q74-18 148 0v50H36z" fill="#e9c46a"/><path d="M36 146q74-18 148 0M36 164q74-18 148 0" stroke="#d59b3c" stroke-width="6" fill="none"/><path d="M12 134c0-24 36-24 36 0v82H20q-8 0-8-8zM208 134c0-24-36-24-36 0v82h28q8 0 8-8z" fill="#37858a"/><path d="M40 176h140v40H40z" fill="#2f6f73"/></svg>`;

export const html = `<div class="hl"><div class="hl__s"><div class="hl__w">${ROOM}
    ${rack}<p class="hl__c"><b>02:14</b></p>${OWL}
    <div class="hl__d"><i class="hl__lamp"></i><i class="hl__bell"></i><p><img src="/r11/assets/logotype-light.png" alt="Happier" width="86" height="20" decoding="async">Always-On</p></div>
    <div class="hl__l">${CHAIR}${ZZZ}<p>MacBook Pro, asleep since 19:10</p></div>
    ${[...NIGHT, ...NIGHT].map((g, i) => `<i class="hl__g" data-n="${i}" aria-hidden="true">${guest(g.at)}</i>`).join('')}</div>
    <div class="hl__t"><p class="hl__a"><span>${NIGHT[1].did}</span></p><p class="hl__q"><small>${badge(NIGHT[1].at)}<span>${FROM[NIGHT[1].at].name} · 02:14</span></small><span>${NIGHT[1].what}</span></p></div></div>
  ${keys('Who rang last night', NIGHT.map((g) => `${badge(g.at)}<span>${g.t}<small>${FROM[g.at].name}</small></span>`), 1)}
  <ol class="hl__list">${NIGHT.map((g) => `<li>${g.t}, ${FROM[g.at].name}: ${g.what}. ${g.did}</li>`).join('')}</ol></div>`;

/** Where the queue stands, seen from the middle of the desk; a guest at the door, and where the lift is. */
const LINE = [212, 352, 462, 566], DOOR = 800, LIFT = -890, EVERY = 4.3, WALK = 0.8;
export function mount(host) {
  const el = host.querySelector('.hl'), guests = [...el.querySelectorAll('.hl__g')].map((n) => ({ n, l: n.querySelectorAll('.hl-l') })), buttons = [...el.querySelectorAll('.ao-keys button')], q = el.querySelector('.hl__q'), a = el.querySelector('.hl__a'), clock = el.querySelector('.hl__c b'), face = el.querySelector('.hl-face'), pup = el.querySelector('.hl-pup'), lid = el.querySelector('.hl-lid'), head = el.querySelector('.hl-head'), bell = el.querySelector('.hl__bell'), rooms = [...el.querySelectorAll('[data-room]')], lift = el.querySelector('.hl-lift');
  const N = guests.length, xs = guests.map(() => DOOR); let turn = 1, began = STILL ? -9 : -0.2, held = 0, shown = -1, look = 1;
  const tell = (i) => { if (i === shown) return; shown = i; const g = NIGHT[i]; press(buttons, i); q.innerHTML = `<small>${badge(g.at)}<span>${FROM[g.at].name} · ${g.t}</span></small><span>${g.what}</span>`; a.firstElementChild.textContent = g.did; set(clock, g.t); rooms.forEach((r) => r.toggleAttribute('data-lit', +r.dataset.room <= i)); };
  const place = (i) => (i - turn + N * 9) % N;
  // Everybody already stands in line when you arrive.
  guests.forEach((_, i) => { const p = place(i); xs[i] = p < 4 ? LINE[p] : p === N - 1 ? -300 : p === N - 2 ? LIFT : DOOR; });
  const scene = timeline({ el, frame(t, dt) {
    const u = STILL ? 99 : t - began; if (!STILL && u > EVERY + held) { turn = (turn + 1) % N; began = t; held = 0; }
    const now = STILL ? 99 : t - began, i = turn % 4; tell(i); let near = false;
    guests.forEach(({ n, l }, k) => {
      const p = place(k), to = p < 4 ? LINE[p] : p >= N - 2 ? LIFT : DOOR; if (p >= 4 && p < N - 2) xs[k] = DOOR;
      const step = p >= N - 2 ? (xs[k] < -430 && xs[k] > -760 ? 190 : 330) : 190, d = clamp(to - xs[k], -step * dt, step * dt); if (STILL) xs[k] = to; else xs[k] += d;
      const moves = Math.abs(d) > 0.05, tip = xs[k] < -430 && xs[k] > -760, gone = p >= N - 2 ? clamp((xs[k] - LIFT) / 40) : p >= 4 ? 0 : clamp((DOOR - xs[k]) / 36 + (STILL ? 1 : 0)), s = Math.sin(t * (tip ? 11 : 13) + k);
      if (p >= N - 2 && xs[k] < LIFT + 170 && xs[k] > LIFT + 1) near = true;
      n.style.opacity = gone.toFixed(2); n.style.zIndex = p >= N - 2 ? 3 : 5 - Math.min(p, 4); n.style.transform = `translate(${xs[k].toFixed(1)}px, ${(moves ? -Math.abs(s) * (tip ? 9 : 4) : 0).toFixed(1)}px) rotate(${moves && tip ? 5 : 0}deg)`;
      l.forEach((x, j) => { x.style.transform = moves ? `rotate(${(s * (j ? -17 : 17)).toFixed(1)}deg)` : ''; });
    });
    lift.toggleAttribute('data-open', near);
    // The bell rings, the head turns, the answer comes.
    const rung = now - WALK; bell.toggleAttribute('data-ring', rung > 0 && rung < 0.5); q.toggleAttribute('data-on', rung > 0.05); a.toggleAttribute('data-on', rung > 0.95);
    const aim = rung > 0 ? 1 : -0.5; look += (aim - look) * (STILL ? 1 : clamp(dt * 9)); face.style.transform = `translateX(${(look * 15).toFixed(1)}px)`; pup.style.transform = `translate(${(look * 5).toFixed(1)}px, ${(look * 3).toFixed(1)}px)`; head.style.transform = `rotate(${(look * 3 + Math.sin(t * 1.4) * 1).toFixed(2)}deg)`;
    const b = t % 3.7; lid.style.transform = `scaleY(${b > 3.55 ? 1 : 0})`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { while (turn % 4 !== i) turn = (turn + 1) % N; guests.forEach((_, k) => { const p = place(k); if (p < 4) xs[k] = Math.min(xs[k] < -100 ? DOOR : xs[k], LINE[p] + 130); }); began = scene.t - 0.1; held = 4; scene.redraw(); }; });
}
