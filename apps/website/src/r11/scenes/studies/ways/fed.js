// "Nobody has fed me today." Without a note, everybody who comes by believes her. One line on the wall, and she is fed once.
import { STILL, body, clamp, ease, move, n, on, pose, says, shadow, ways } from './ways.js';
import { cat } from './cat.js';

const H = 610, F = 530, WHO = ['claude', 'codex', 'gemini', 'kimi', 'copilot'];
const TIN = '<path d="M-22-34h44v34q-22 9-44 0z" fill="#3f7d9a"/><ellipse cy="-34" rx="22" ry="7" fill="#dfe4e9"/><path d="M-12-20q12-9 20 0-8 9-20 0zM8-20l8-6v12z" fill="#fff"/>';

export const scene = ways({
  name: 'take-over', h: H, label: 'What the next one knows', names: ['Nothing', 'There’s a note'], when: [4, 2.4], len: [7, 5.6].reduce((a, b) => Math.max(a, b)),
  verdicts: [['no', 'Fed five times'], ['yes', 'Fed once']],
  lines: ['<b>Everybody starts from the beginning.</b> With nothing but the code, whoever took over needed 99 steps.', '<b>The next one knows what has been done.</b> With a summary it took 53 steps, with the whole record 41.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g fill="var(--dots)">${Array.from({ length: 66 }, (_, i) => `<circle cx="${-960 + (i % 17) * 120 + (Math.floor(i / 17) % 2) * 60}" cy="${50 + Math.floor(i / 17) * 110}" r="8"/>`).join('')}</g><path d="M-1000 ${F - 50}h2000v${H}h-2000z" fill="var(--floor)"/><path d="M-1000 ${F - 62}h2000v14h-2000z" fill="var(--skirt)"/>
    <g transform="translate(-20 214)"><g class="s1"><path d="M-128-86h256v150h-256z" fill="#ffe9a8" transform="rotate(-2)"/><circle cy="-78" r="9" fill="#d8443a"/><text y="-20" style="font-size:30px">Fed at 8.</text><text y="26" style="font-size:25px">Don’t believe her.</text></g></g>
    <ellipse cx="-20" cy="${F + 28}" rx="230" ry="26" fill="var(--rug)"/><g class="fd-cat"></g><g transform="translate(150 ${F + 30})">${shadow(0, 2, 52)}<path d="M-50-28h100l-12 28h-76z" fill="#d8443a"/><ellipse class="fd-food" cy="-28" rx="44" ry="10" fill="#a9673a"/></g><g class="fd-tins">${Array.from({ length: 5 }, () => `<g>${TIN}</g>`).join('')}</g>${WHO.map((w) => body(w, 0, F + 20, 'fd-w')).join('')}`,
  words: `${says('Nobody has fed me today.', -86, 306, 'wy-q ac-r fd-q0')}${says('You poor thing!', 300, 286, 'wy-q fd-q1')}${says('Nice try.', 300, 286, 'wy-q fd-q2')}`,
  refs: (g) => ({ pet: g('.fd-cat')[0], who: g('.fd-w'), food: g('.fd-food')[0], tins: [...g('.fd-tins')[0].children], q: [0, 1, 2].map((i) => g(`.fd-q${i}`)[0]), fat: { now: -1 } }),
  frame({ t, at, since, pet, who, food, tins, q, fat }) {
    const EACH = 0.78, fed = at ? 1 : STILL ? 5 : Math.min(5, Math.floor(Math.max(0, since - 0.35) / EACH) + (since > 0.35 ? 1 : 0)), w = at ? 0 : Math.round((Math.min(5, Math.max(0, (since - 0.5) / EACH)) / 5) * 70);
    if (fat.now !== w) { fat.now = w; pet.innerHTML = cat('#8f8a9c', '#efeaf2', w); } move(pet, `translate(${n(-20 - w * 0.3)} ${F + 26}) scale(1.24)`);
    who.forEach((b, i) => {
      if (at) { const come = ease((since - 0.5) / 0.7), gone = ease((since - 2.8) / 0.7); b.style.opacity = i === 1 ? 1 : 0; move(b, `translate(${n(700 - come * 400 + gone * 400)} ${n(F + 20 - (STILL || come === 1 ? 0 : Math.abs(Math.sin(t * 13)) * 9))})`); pose(b, since > 1.3 ? [-56, -150] : [-46, -30], [46, -30]); return; }
      const v = (STILL ? (i === 4 ? 0.4 : 2) : (since - i * EACH) / EACH), come = ease(v / 0.34), gone = ease((v - 0.66) / 0.34); b.style.opacity = v > 0 && v < 1.02 ? 1 : 0; move(b, `translate(${n(720 - come * 430 + gone * 430)} ${n(F + 20 - (come < 1 || gone > 0 ? Math.abs(Math.sin(t * 15)) * 9 : 0))})`); pose(b, [-74, -66 - (v > 0.3 && v < 0.7 ? 18 : 0)], [40, -40]);
    });
    food.setAttribute('ry', n(6 + Math.min(fed, 3) * 5)); tins.forEach((x, i) => { x.style.opacity = i < fed ? 1 : 0; move(x, `translate(${n(-470 + (i % 3) * 58 + (i > 2 ? 29 : 0))} ${F + 24 - (i > 2 ? 40 : 0)})`); });
    on(q[0], 'data-on', STILL || (since > 0.1 && since < (at ? 2.2 : 4.4))); on(q[1], 'data-on', at === 0 && !STILL && since > 0.5 && since < 4.1 && (since / EACH) % 1 > 0.2); on(q[2], 'data-on', at === 1 && since > 1.5);
  },
});
