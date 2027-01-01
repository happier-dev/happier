// A big red button, and the rule is: don't press. One sign, and nearly everybody presses. Signs everywhere, and many still do. With a cover over it, most leave it alone.
import { STILL, body, hash, move, n, on, pose, says, ways } from './ways.js';

const H = 610, F = 530, WHO = ['claude', 'gemini', 'kimi', 'codex', 'copilot', 'opencode'], EACH = 0.62, PRESS = [[1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 0, 1, 1, 1, 0, 1], [0, 0, 1, 0, 0, 0, 0, 0]];
const sign = (x, y, a, k = 1) => `<g transform="translate(${x} ${y}) rotate(${a}) scale(${k})"><path d="M-92-34h184v68h-184z" fill="#fffaf0"/><path d="M-92-34h184v68h-184z" fill="none" stroke="#d8443a" stroke-width="6"/><text y="9" style="font-size:25px">Don’t press!</text></g>`;

export const scene = ways({
  name: 'rules', h: H, label: 'How the rule is kept', names: ['One sign', 'Signs everywhere', 'A cover'], when: 2.2, len: 5.4,
  verdicts: [['no', '9 of 200 by the rules'], ['no', '48 of 200 by the rules'], ['yes', '139 of 200 by the rules']],
  lines: ['<b>Told once, at the start.</b> The rule was clear. After a while, hardly anybody kept to it.', '<b>Told again every time, and sent back to work when it stopped.</b> That helps, for a while. Then there’s a new short cut.', '<b>It can’t be skipped.</b> The next step only begins when this one is really done. Some still found a way, and it cost 3.5 times as much.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g stroke="var(--line-w)" stroke-width="4">${Array.from({ length: 9 }, (_, i) => `<path d="M${-960 + i * 240} 0v${F - 50}"/>`).join('')}<path d="M-1000 190h2000"/></g><path d="M-1000 ${F - 50}h2000v${H}h-2000z" fill="var(--floor)"/><path d="M-1000 ${F - 50}h2000v10h-2000z" fill="var(--line-w)"/>
    <g class="s0">${sign(0, 250, 0, 1.1)}</g><g class="s1">${sign(0, 250, 0, 1.1)}${[[-470, 170, -6], [-250, 290, 4], [-480, 330, 3], [260, 180, 5], [480, 290, -4], [250, 330, -3], [500, 150, 7], [-240, 150, 3]].map((s) => sign(...s, 0.86)).join('')}</g><g class="s2">${sign(0, 250, 0, 1.1)}</g>
    <g class="bt-a"><path d="M-60 0h120v26h-120z" fill="#ffd34d" opacity=".0"/></g>
    <g class="bt-q">${WHO.map((w) => body(w, 0, F + 6, 'bt-w')).join('')}</g><g transform="translate(0 ${F + 30})"><ellipse rx="120" ry="14" fill="#000" opacity=".2"/><path d="M-76 0l14-104h124l14 104z" fill="var(--stand)"/><path d="M-82-118h164v18h-164z" fill="var(--stand-2)"/><g class="bt-b"><path d="M-52-118q0-34 52-34t52 34z" fill="#e02f2f"/><path d="M-34-134q8-10 24-12" fill="none" stroke="#ff9a8f" stroke-width="6" stroke-linecap="round"/></g><g class="s2"><path d="M-74-118q0-76 74-76t74 76z" fill="#dff3fb" opacity=".62"/><path d="M-74-118q0-76 74-76t74 76z" fill="none" stroke="#fff" stroke-width="5"/><path d="M-44-150q10-22 32-26" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/><path d="M60-128h22v22h-22z" fill="#c9a24a"/></g></g>`,
  words: `<p class="wy-t bt-n" aria-hidden="true"><b>0</b> pressed</p>${says('Just once.', 76, 348, 'wy-q bt-q0')}`,
  refs: (g) => ({ who: g('.bt-w'), red: g('.bt-b')[0], count: g('.bt-n b')[0], q: g('.bt-q0')[0] }),
  frame({ t, at, since, who, red, count, q }) {
    // They walk past in a line from left to right; each one is at the button for a moment.
    const turn = STILL ? 5 : Math.floor(since / EACH), v = STILL ? 0.5 : (since / EACH) % 1, presses = PRESS[at]; let done = 0; for (let i = 0; i <= Math.min(turn, 7); i++) if (presses[i] && (i < turn || v > 0.45)) done += 1;
    const now = turn < 8 && presses[turn] && v > 0.3 && v < 0.7; move(red, `translate(0 ${now ? 12 : 0}) scale(1 ${now ? 0.8 : 1})`); if (count.textContent !== String(done)) count.textContent = done;
    who.forEach((w, i) => { const u = (STILL ? i - 2.5 : ((i - since / EACH) % 6 + 9) % 6 - 3) * 200 * -1, x = -u, near = Math.abs(x + 92) < 60; move(w, `translate(${n(x - 92 + 92)} ${n(F + 6 - (STILL ? 0 : Math.abs(Math.sin(t * 9 + i * 2)) * 7))})`); w.style.opacity = Math.abs(x) > 590 ? 0 : 1; const hit = Math.abs(x) < 110 && now; pose(w, [-46, -30], hit ? [n(-x) * 1 || 1, -112] : near && at === 2 ? [40, -150] : [46, -30]); });
    on(q, 'data-on', !STILL && ((at === 1 && since > 1.4 && since < 2.6) || (at === 0 && since > 0.5 && since < 1.6)));
  },
});
