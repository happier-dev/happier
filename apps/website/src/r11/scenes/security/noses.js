// Our kitchen has a window as wide as the street, and people press their noses flat against it. You are behind the stove with the cook. Four pots
// stand on it, and each is a place in the public source: lift a lid, read what is in there, and follow the link to the file itself.
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { GITHUB_REPO_URL } from '../../../data/downloads';
import { somebody } from '../teams/people.js';
import { guy, keys, line, put, range, reach, show, stage, tell } from './parts.js';

const file = (path, text) => `<a href="${GITHUB_REPO_URL}/tree/main/${path}" target="_blank" rel="noreferrer">${text}</a>`;
const POTS = [
  { name: 'The recipes', hue: '#d8584c', up: ['AES-256-GCM', 'X25519', 'HMAC-SHA-512'], say: `<b>The primitives,</b> in ${file('packages/protocol/src/crypto', '<code>packages/protocol/src/crypto</code>')}.` },
  { name: 'Your sessions', hue: '#3f7fc4', up: ['nonce', 'ciphertext', 'auth tag'], say: `<b>How a session is encrypted,</b> in ${file('apps/cli/src/api/encryption.ts', '<code>apps/cli/src/api/encryption.ts</code>')}.` },
  { name: 'The house rules', hue: '#3c9c84', up: ['required_e2ee', 'optional', 'plaintext_only'], say: `<b>The storage policy a server announces</b> at <code>GET /v1/features</code>, in ${file('apps/server/sources/app/features/encryptionFeature.ts', '<code>encryptionFeature.ts</code>')}.` },
  { name: 'What we write down', hue: '#8b6cc7', up: ['createdAt', 'seq', 'pendingCount'], say: `<b>Every column we store,</b> and which ones are readable, in ${file('apps/server/prisma/schema.prisma', '<code>schema.prisma</code>')}.` },
];
const WHO = [3, 8, 12, 17, 22, 6, 27, 1, 14, 31, 19, 9, 25], WIDE = 184;
/** A face pressed against the glass: nose and one cheek go pale, the breath makes a cloud. No nostrils: with them it is a snout. */
const face = (n, i) => { const body = guy(somebody(n), -88, 40, 176), skin = body.match(/<rect x="52" y="68"[^>]*fill="(#\w+)"/)[1]; return `<g class="se-nos__f" transform="translate(${(i - 6) * WIDE} 0)"><g class="se-nos__p">${body}</g><ellipse class="se-nos__br" cy="150" rx="46" ry="30" fill="#fff"/><g class="se-nos__no" fill="#fff"><ellipse cx="${i % 2 ? 21 : -21}" cy="133" rx="9" ry="13" opacity=".2"/><ellipse cy="131" rx="6.5" ry="6" opacity=".3"/></g>${[-1, 1].map((d) => `<g transform="translate(${d * 66} ${196 + (i % 3) * 7}) rotate(${d * 9})" fill="${skin}"><ellipse rx="15" ry="17"/><path d="M-11-10v-17M-3.500-14v-21M4-14v-20M11.500-9v-15" stroke="${skin}" stroke-width="7" stroke-linecap="round"/><ellipse rx="10" ry="11" fill="#fff" opacity=".3"/></g>`).join('')}</g>`; };
const pot = (p, i) => `<g class="se-nos__o" data-i="${i}"><g class="se-nos__u">${p.up.map((w) => `<text>${w}</text>`).join('')}</g><path d="M-52 0h104v52a16 16 0 0 1-16 16h-72a16 16 0 0 1-16-16z" fill="${p.hue}"/><path d="M-52 0h104v12h-104z" fill="#000" opacity=".14"/><path d="M-52 18h-16M52 18h16" stroke="${p.hue}" stroke-width="11" stroke-linecap="round"/><g class="se-nos__li"><path d="M-57 0c0-24 114-24 114 0z" fill="${p.hue}"/><path d="M-57 0c0-24 114-24 114 0z" fill="#fff" opacity=".22"/><circle cy="-21" r="7" fill="#26201d"/></g></g>`;

export const html = `<div class="se se-nos">${stage(470, `<path d="M-3000 0h6000v262h-6000z" class="se-nos__gl"/>${range(9, (i) => `<path d="M${-1440 + i * 330} 262v-${120 + ((i * 53) % 90)}h190v${120 + ((i * 53) % 90)}h-190z" class="se-nos__ho"/>`)}
  ${WHO.map(face).join('')}
  <path d="M-3000-20h6000v22h-6000zM-3000 256h6000v26h-6000z" class="se-nos__fr"/>${range(9, (i) => `<path d="M${-1570 + i * 368} 0h13v262h-13z" class="se-nos__fr"/>`)}<path d="M-1010 6l-120 246M-960 6l-120 246M470 6l-120 246M1190 6l-120 246" stroke="#fff" stroke-width="16" opacity=".1"/>
  <g class="se-nos__c">${guy({ hair: 'short', tint: 1, skin: 5, cloth: '#ffffff', extra: '' }, -80, 0, 160)}<path d="M-34 32c-34-6-26-52 6-46c8-26 50-26 58 0c32-6 38 40 4 46z" fill="#fff"/><path d="M-34 28h68v18h-68z" fill="#e9e4da"/><path d="M-14 142q14 13 28 0" fill="none" stroke="#17161a" stroke-width="6" stroke-linecap="round"/></g>
  <path d="M-3000 372h6000v110h-6000z" class="se-nos__st"/><path d="M-3000 372h6000v13h-6000z" class="se-nos__s2"/>
  ${POTS.map(pot).join('')}`)}
  ${keys('Lift a lid', POTS.map((p) => p.name))}${line(POTS.map((p) => p.say))}</div>`;

export function mount(host) {
  const el = host.querySelector('.se-nos'), all = (s) => [...el.querySelectorAll(s)], buttons = all('.se-keys button'), say = el.querySelector('.se-say span'), pots = all('.se-nos__o'), lids = all('.se-nos__li'), steam = pots.map((p) => [...p.querySelectorAll('.se-nos__u text')]), faces = all('.se-nos__f'), heads = all('.se-nos__p'), eyes = faces.map((f) => f.querySelector('.pp__e')), noses = all('.se-nos__no'), breath = all('.se-nos__br'), cook = el.querySelector('.se-nos__c'), his = cook.querySelector('.pp__e');
  const up = pots.map(() => 0); let on = 0, since = 0, held = false, now = 0, look = 0, stand = 0;
  const pick = (i) => { on = i; since = now; press(buttons, i); tell(say, POTS[i].say); };
  const api = timeline({ el, still: 1, frame(t, dt) {
    now = t; if (!STILL && !held && t - since > 4.2) pick((on + 1) % POTS.length);
    const h = reach(el), gap = Math.min(240, (h * 2 - 20) / 4), small = gap < 150, size = small ? 0.8 : 1, at = (i) => (i - 1.5) * gap, goal = at(on), u = STILL ? 1.4 : t - since;
    look += (goal - look) * (STILL ? 1 : Math.min(1, dt * 6)); const side = Math.max(-h + 70, small ? at(goal < 0 ? 2.5 : 0.5) : goal - 118); stand = STILL ? side : stand + (side - stand) * Math.min(1, dt * 4);
    pots.forEach((p, i) => { up[i] = STILL ? +(i === on) : clamp(up[i] + (i === on ? dt : -dt) / 0.35); const k = ease(up[i]); put(p, at(i), 324, 0, size); put(lids[i], k * 74, k * 14, k * 62); steam[i].forEach((w, j) => { const r = ((u + j * 1.25) / 3.75) % 1; put(w, Math.sin(r * 5 + j * 2) * 14, -14 - r * 100); show(w, i === on ? k * Math.min(1, r * 6) * (1 - ease((r - 0.62) / 0.38)) : 0); }); });
    faces.forEach((f, i) => { const x = (i - 6) * WIDE, d = clamp((look - x) / 420, -1, 1), sway = STILL ? 0 : Math.sin(t * 1.1 + i * 2) * 3; heads[i].setAttribute('transform', `translate(${(d * 9 + sway).toFixed(1)} 0)`); noses[i].setAttribute('transform', `translate(${(d * 13 + sway).toFixed(1)} 0)`); eyes[i].setAttribute('transform', `translate(${(d * 3.5).toFixed(1)} 0)`); show(breath[i], 0.1 + 0.2 * (0.5 + 0.5 * Math.sin(t * 1.9 + i * 1.3))); });
    put(cook, stand, small ? 212 : 196 + Math.sin(t * 2) * 1.5, 0, small ? 0.72 : 1); his.setAttribute('transform', `translate(${clamp((goal - stand) / 20, -5, 5).toFixed(1)} 4)`);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i); if (STILL) api.redraw(); }; });
}
