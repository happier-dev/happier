// A server with a star on its hat looks into a crystal ball. Ask when you wrote, how much, or who is waiting: it knows, to the byte. Ask what you
// wrote and it sees fog. In plaintext mode the fog is gone, and the page says so here and not only in the small print.
import { STILL, ease, press, timeline } from '../scene.js';
import { CIPHER, WORDS, keys, line, put, range, show, stage, tell } from './parts.js';

const ASK = [
  { name: 'When did I write?', ball: '09:41', clear: 1, say: '<b>It knows.</b> Times are stored in the open.' },
  { name: 'How much?', ball: '112 bytes', clear: 1, say: '<b>It knows, to the byte.</b> A long message is a long row.' },
  { name: 'What did I write?', ball: `${CIPHER}…`, clear: 0, say: '<b>Fog.</b> It has the row, and nothing to open it with.' },
  { name: 'Is somebody waiting for me?', ball: '1 approval', clear: 1, say: '<b>It knows.</b> Pending approvals and unread status are counters, so your app can show a badge.' },
  { name: 'In which folder?', ball: `${CIPHER.slice(8)}Zp0a7fKe…`, clear: 0, say: '<b>Fog again.</b> A session’s project path, hostname and home directory are sealed first.' },
  { name: 'And in plaintext mode?', ball: WORDS, clear: 1, plain: true, say: '<b>Then it reads every word.</b> A Home can offer that mode, and this is what it is for.' },
];
const drape = (i) => `<path d="M${-1500 + i * 100} -4h100v52a50 26 0 0 1-100 0z" fill="${i % 2 ? '#f4e2c4' : '#c5505a'}"/>`;
const star = (x, y, r) => `<path transform="translate(${x} ${y}) scale(${r})" d="M0-1L.24-.3L1-.3L.4.14L.6.86L0 .42L-.6.86L-.4.14L-1-.3L-.24-.3z"/>`;

export const html = `<div class="se se-see">${stage(478, `<g class="se-see__st">${range(26, (i) => star(-1240 + i * 100, 104 + ((i * 71) % 170), 5 + (i % 3) * 2.5))}</g>${range(30, drape)}
  <g class="se-see__m"><path d="M-104 124h208a12 12 0 0 1 12 12v164h-232V136a12 12 0 0 1 12-12z" fill="#cfd5dd"/><rect x="-96" y="140" width="192" height="66" rx="14" fill="#22202a"/>
    <g class="se-see__e"><g class="se-see__o"><ellipse cx="-36" cy="172" rx="10" ry="13" fill="#9fe6ff"/><ellipse cx="36" cy="172" rx="10" ry="13" fill="#9fe6ff"/></g><path class="se-see__q" d="M-50 166l20 7l-20 8M50 166l-20 7l20 8" fill="none" stroke="#9fe6ff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g>
    <path d="M-92 222h184M-92 236h184M-92 250h184" stroke="#aab3bf" stroke-width="5" stroke-linecap="round"/>
    <path d="M-78 124C-40 96-14 50 16 14C28 48 48 98 80 124z" fill="#4c3bb0"/><path d="M-96 118c40-16 152-16 192 0c8 14-200 14-192 0z" fill="#3b2d90"/><g fill="#ffd35c">${star(6, 74, 15)}${star(-26, 104, 7)}${star(40, 102, 8)}</g></g>
  <path d="M-1500 420h3000v80h-3000z" class="se-see__g"/><path d="M-250 392c60-22 440-22 500 0l34 90h-568z" fill="#9c3f63"/><path d="M-250 392c60-22 440-22 500 0c-60 20-440 20-500 0z" fill="#b9527a"/>
  <path d="M-60 392l14-34h92l14 34z" fill="#d9a441"/>
  <g class="se-see__b"><circle cy="286" r="92" fill="#dff2fa"/><circle class="se-see__fg" cy="286" r="92" fill="#8b86a8"/><svg x="-92" y="194" width="184" height="184" viewBox="-92 -92 184 184"><defs><clipPath id="se-ball"><circle r="92"/></clipPath></defs><g clip-path="url(#se-ball)" class="se-see__fo">${range(6, () => '<ellipse rx="70" ry="24" fill="#c9c5dc"/>')}</g></svg>
    <text class="se-see__x" y="297" font-size="32">09:41</text><path d="M-62 238a76 76 0 0 1 40-34" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" opacity=".85"/></g>
  <g class="se-see__h"><path d="M-112 232C-168 250-166 300-122 304" fill="none" stroke="#cfd5dd" stroke-width="20" stroke-linecap="round"/><path d="M-122 304l22-14M-122 304l28 0M-122 304l22 13" stroke="#cfd5dd" stroke-width="9" stroke-linecap="round"/></g>
  <g class="se-see__h"><path d="M112 232C168 250 166 300 122 304" fill="none" stroke="#cfd5dd" stroke-width="20" stroke-linecap="round"/><path d="M122 304l-22-14M122 304l-28 0M122 304l-22 13" stroke="#cfd5dd" stroke-width="9" stroke-linecap="round"/></g>`)}
  ${keys('Ask the relay', ASK.map((a) => a.name))}${line(ASK.map((a) => a.say))}</div>`;

export function mount(host) {
  const el = host.querySelector('.se-see'), q = (s) => el.querySelector(s), buttons = [...el.querySelectorAll('.se-keys button')], say = q('.se-say span'), word = q('.se-see__x'), fog = [...el.querySelectorAll('.se-see__fo ellipse')], fogs = [q('.se-see__fo'), q('.se-see__fg')], hands = [...el.querySelectorAll('.se-see__h')], man = q('.se-see__m'), open = q('.se-see__o'), shut = q('.se-see__q');
  let i = 0, since = 0, held = false, now = 0;
  const ask = (k) => { i = k; since = now; press(buttons, k); tell(say, ASK[k].say); word.textContent = ASK[k].ball; word.setAttribute('font-size', ASK[k].ball.length > 12 ? 16 : 32); el.toggleAttribute('data-plain', !!ASK[k].plain); };
  const api = timeline({ el, still: 1, frame(t) {
    now = t; if (!STILL && !held && t - since > 3.4) ask((i + 1) % ASK.length);
    const a = ASK[i], u = STILL ? 1 : t - since, seen = a.clear ? ease((u - 0.25) / 0.4) : 0.28 + 0.1 * Math.sin(t * 3), mist = a.clear ? 1 - ease((u - 0.1) / 0.5) : 1;
    fogs.forEach((f) => show(f, mist * 0.92)); show(word, a.clear ? seen : 0.62); fog.forEach((f, k) => put(f, Math.sin(t * 0.7 + k * 1.9) * 44, -62 + k * 25 + Math.cos(t * 0.9 + k) * 9));
    show(open, a.clear ? 1 : 0); show(shut, a.clear ? 0 : 1); put(man, 0, a.clear ? Math.sin(t * 1.6) * 2 : 8 + Math.sin(t * 1.6) * 2, a.clear ? 0 : Math.sin(t * 5) * 0.8);
    hands.forEach((h, k) => put(h, Math.sin(t * (a.clear ? 2 : 7) + k * 2) * (a.clear ? 4 : 8), Math.cos(t * (a.clear ? 1.7 : 6) + k * 2) * (a.clear ? 5 : 9)));
  } });
  buttons.forEach((b, k) => { b.onclick = () => { held = true; ask(k); if (STILL) api.redraw(); }; });
}
