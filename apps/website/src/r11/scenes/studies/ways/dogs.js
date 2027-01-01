// A walk with five dogs: lively, but everybody goes the same way. With ten, you don't walk the dogs any more.
import { STILL, body, hash, move, n, on, pose, says, ways } from './ways.js';

const H = 600, F = 520, FUR = ['#c98f52', '#f3ead8', '#5d6573', '#e8b56b', '#8a6a4c', '#2b2b33', '#cfd5de', '#d98a45', '#a87c48', '#f6f0e2'];
const pup = (c) => `<g class="dg-l" stroke="${c}" stroke-width="11" stroke-linecap="round"><path d="M-30-22v22"/><path d="M-14-22v22"/><path d="M22-22v22"/><path d="M36-22v22"/></g><path d="M-44-52q-20-12-22-34" fill="none" stroke="${c}" stroke-width="10" stroke-linecap="round"/><rect x="-46" y="-62" width="92" height="44" rx="22" fill="${c}"/><circle cx="52" cy="-74" r="25" fill="${c}"/><path d="M40-94q-22 4-14 36 16 0 18-18z" fill="${c}"/><path d="M40-94q-22 4-14 36 16 0 18-18z" fill="#000" opacity=".2"/><ellipse cx="73" cy="-68" rx="14" ry="10" fill="${c}"/><circle cx="84" cy="-72" r="5" fill="#221c1a"/><circle cx="58" cy="-80" r="3.600" fill="#221c1a"/><path d="M34-56l18 9" stroke="#d8443a" stroke-width="7"/>`;

export const scene = ways({
  name: 'at-once', h: H, label: 'How many go for a walk', names: ['Five dogs', 'Ten dogs'], when: [1.3, 1.7],
  verdicts: [['yes', 'All of them had a walk'], ['no', 'Ten started, half as many finished']],
  lines: ['<b>Lively, but it works.</b> Asked for their limit, people named three in the middle. Most scored highest with five or ten.', '<b>Now they’re walking you.</b> With ten agents, people finished half as many tasks as with five. And they kept losing track.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sky)"/><path d="M-1000 330q240-90 520-40t560-30 480 20 440-30v${H}h-2000z" fill="var(--hill)"/><g class="dg-bg">${Array.from({ length: 11 }, (_, i) => `<g transform="translate(${-1000 + i * 230} ${390 + (i % 2) * 14})"><path d="M-9 0h18v-60h-18z" fill="#7a5233"/><circle cy="-96" r="${46 + (i % 3) * 8}" fill="var(--tree)"/></g>`).join('')}</g><path d="M-1000 420h2000v${H}h-2000z" fill="var(--grass)"/><path d="M-1000 462h2000v104h-2000z" fill="var(--path)"/>
    <g class="dg-r" fill="none" stroke="#d8443a" stroke-width="3.500">${FUR.map(() => '<path/>').join('')}</g>${body('priya', 0, 0, 'dg-w')}${FUR.map((c) => `<g class="dg-d">${pup(c)}</g>`).join('')}`,
  words: `${says('Heel! No, you! The other you!', -60, 196, 'wy-q dg-q')}`,
  refs: (g) => ({ me: g('.dg-w')[0], dogs: g('.dg-d'), legs: g('.dg-l'), ropes: g('.dg-r path'), bg: g('.dg-bg')[0], q: g('.dg-q')[0] }),
  frame({ t, at, since, me, dogs, legs, ropes, bg, q }) {
    const wild = at === 1, fly = wild ? Math.min(1, Math.max(0, (since - 0.4) / 0.5)) : 0, bob = STILL ? 0 : Math.sin(t * 9), px = wild ? -20 + (STILL ? 0 : Math.sin(t * 2.3) * 40) : -300, py = F + 24 - fly * 96 + (wild ? (STILL ? 0 : Math.sin(t * 5) * 14) : -Math.abs(bob) * 6), tilt = fly * (STILL ? 14 : 16 + Math.sin(t * 4) * 12);
    move(bg, `translate(${n(STILL ? 0 : -((t * (wild ? 20 : 60)) % 230))} 0)`); move(me, `translate(${n(px)} ${n(py)}) rotate(${n(tilt)})`); const hand = wild ? [82, -130] : [70, -96], hand2 = wild ? [-86, -136] : [48, -92]; pose(me, hand2, hand); const r = (tilt * Math.PI) / 180, at2 = (h) => [px + h[0] * Math.cos(r) - h[1] * Math.sin(r), py + h[0] * Math.sin(r) + h[1] * Math.cos(r)], [h1, h2] = [at2(hand), at2(hand2)];
    dogs.forEach((d, i) => {
      const on5 = i < 5 || wild; d.style.opacity = on5 ? 1 : 0; ropes[i].style.opacity = on5 ? 1 : 0; if (!on5) return;
      const left = wild && i % 2, x = wild ? (left ? -1 : 1) * (190 + hash(i, 3) * 320) + (STILL ? 0 : Math.sin(t * (2 + hash(i) * 2) + i) * 60) : -60 + i * 118, y = F + 16 + (wild ? (hash(i, 7) - 0.5) * 70 : (i % 2) * 22) - (STILL ? 0 : Math.abs(Math.sin(t * 10 + i * 1.3)) * (wild ? 24 : 9)), s = left ? -1 : 1;
      move(d, `translate(${n(x)} ${n(y)}) scale(${s * 0.92} .92)`); const [hx, hy] = left ? h2 : h1, sag = wild ? 0 : 34; ropes[i].setAttribute('d', `M${n(hx)} ${n(hy)}Q${n((hx + x + 38 * s) / 2)} ${n((hy + y - 50) / 2 + sag)} ${n(x + 38 * s)} ${n(y - 50)}`);
      [...legs[i].children].forEach((l, j) => l.setAttribute('transform', `rotate(${n(STILL ? 0 : Math.sin(t * 15 + i + j * 2) * 24)} ${[-30, -14, 22, 36][j]} -22)`));
    }); on(q, 'data-on', wild && since > 0.7);
  },
});
