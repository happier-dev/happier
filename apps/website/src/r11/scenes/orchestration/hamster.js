// The hamster is loose in the living room. Four look for it. If nobody says a word, everybody looks under the sofa. If they call out where it isn't, nobody looks
// there twice, and all of them come to the biscuit tin.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from '../agent-communication/parts.js';

const H = 650, F = 560, WHO = ['claude', 'codex', 'gemini', 'kimi'], SPOT = [-430, -150, 84, 480], TIN = 268;
const NOT = ['Not under the sofa!', 'Not in the boots!', 'Not behind the plant!', 'Not in the books!'];
const SAYS = ['<b>Sixteen looks, no hamster.</b> Everybody has checked every place, one after the other, and nobody knew.', '<b>Five looks.</b> What one of them has ruled out, the others needn’t try. That leaves the biscuit tin.'];
const SOFA = '<path d="M-150-20v-92q0-26 26-26h248q26 0 26 26v92z" fill="var(--sofa)"/><path d="M-138-20v-62h138v62zM4-20v-62h134v62z" fill="var(--sofa-2)"/><path d="M-178-14v-78q0-20 20-20t20 20v78zM138-14v-78q0-20 20-20t20 20v78z" fill="var(--sofa)"/><path d="M-150-8v14M150-8v14" stroke="var(--wood)" stroke-width="14"/>';
const BOOTS = '<path d="M-40 0v-86h34v52q30 4 34 34z" fill="#e0a02c"/><path d="M14-4v-86h34v52q30 4 34 34z" fill="#e0a02c"/><path d="M-40-74h34M14-78h34" stroke="#fff6d8" stroke-width="7"/>';
const PLANT = '<path d="M0-60q-70-30-76-124q66 14 76 100q4-110 60-150q24 80-46 152q40-54 92-44q-26 62-92 66z" fill="var(--leaf)"/><path d="M-40-64h80L30 0h-60z" fill="#c8643f"/>';
const BOOKS = `<path d="M-120-330h240V0h-240z" fill="var(--wood)"/>${[0, 1, 2, 3].map((r) => `<path d="M-108-${318 - r * 80}h216v66h-216z" fill="var(--shade)"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${-104 + i * 23}-${252 - r * 80}v-${44 + ((i * 7 + r * 5) % 16)}h18v${44 + ((i * 7 + r * 5) % 16)}z" fill="${['#d8443a', '#3f7d9a', '#e0a02c', '#5aa889', '#8f7ae6'][(i + r * 2) % 5]}"/>`).join('')}`).join('')}`;
const HAMSTER = '<ellipse cy="-26" rx="34" ry="28" fill="#e2a25c"/><ellipse cy="-18" rx="20" ry="18" fill="#fff1dc"/><circle cx="-20" cy="-52" r="9" fill="#e2a25c"/><circle cx="20" cy="-52" r="9" fill="#e2a25c"/><ellipse cx="-20" cy="-34" rx="14" ry="12" fill="#f5c894"/><ellipse cx="20" cy="-34" rx="14" ry="12" fill="#f5c894"/><circle cx="-9" cy="-44" r="4" fill="#2a1d18"/><circle cx="9" cy="-44" r="4" fill="#2a1d18"/><path d="M-4-35h8l-4 5z" fill="#c9605f"/><g transform="translate(0 -20)"><circle r="12" fill="#c98a45"/><circle cx="-3" cy="-3" r="2" fill="#6b3f24"/><circle cx="4" cy="2" r="2" fill="#6b3f24"/></g>';

export const html = `<div class="hm" data-at="quiet">${stage('hm__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><g fill="var(--dots)">${Array.from({ length: 60 }, (_, i) => `<circle cx="${-960 + (i % 15) * 138 + (Math.floor(i / 15) % 2) * 69}" cy="${50 + Math.floor(i / 15) * 108}" r="9"/>`).join('')}</g><path d="M-1000 ${F - 60}h2000v${H - F + 60}h-2000z" fill="var(--floor)"/><ellipse cx="0" cy="${F + 34}" rx="520" ry="46" fill="var(--rug)"/>
    <path d="M-330 60h190v150h-190z" fill="var(--frame)"/><path d="M-318 72h166v126h-166z" fill="var(--sky)"/><circle cx="-190" cy="104" r="17" fill="#ffd34d"/><path d="M-318 198q50-60 90-26t76-22v48z" fill="var(--leaf)"/>
    <g transform="translate(${SPOT[3]} ${F - 40})">${BOOKS}</g><g transform="translate(${SPOT[0]} ${F - 20})"><g class="hm-0">${SOFA}</g></g><g transform="translate(${SPOT[1]} ${F - 10})"><g class="hm-1">${BOOTS}</g></g><g transform="translate(${SPOT[2]} ${F - 14})"><g class="hm-2">${PLANT}</g></g>
    <g transform="translate(${TIN} ${F - 12})"><path d="M-58 0v-96M58 0v-96" stroke="var(--wood)" stroke-width="12"/><path d="M-76-108h152v15h-152z" fill="var(--wood)"/><g transform="translate(0 -108)"><g class="hm-pet">${HAMSTER}</g><path d="M-44 0v-54h88V0z" fill="#3f7d9a"/><path d="M-44-34h88v15h-88z" fill="#fff6d8"/><g class="hm-lid"><path d="M-50-54h100v-13h-100z" fill="#2f6480"/><circle cy="-73" r="8" fill="#2f6480"/></g></g></g>
    ${WHO.map((w) => `<g class="hm-a">${shadow(0, 4, 50)}<g class="hm-m">${figure(w)}</g>${limbs(w, 0, 0, 'hm-l')}</g>`).join('')}`,
  `${NOT.map((x, i) => says(x, SPOT[i] - 20 + (i === 3 ? 20 : 0), F - 196 - (i === 1 ? 74 : 0), `hm-q hm-q${i}${i === 3 ? ' ac-r' : ''}`)).join('')}${says('Mmh?', TIN + 24, F - 214, 'hm-q hm-q4')}${says('Sofa, anybody?', -400, F - 210, 'hm-q hm-q5')}`)}
  ${keys('While they look', ['Nobody says a word', '“Not under the sofa!”'], 0)}${line(SAYS, 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.hm'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), crew = g('.hm-a'), body = g('.hm-m'), arms = g('.hm-l').map((x) => x.children), sofa = el.querySelector('.hm-0'), boots = el.querySelector('.hm-1'), plant = el.querySelector('.hm-2'), pet = el.querySelector('.hm-pet'), lid = el.querySelector('.hm-lid'), q = [0, 1, 2, 3, 4, 5].map((i) => el.querySelector(`.hm-q${i}`));
  let at = 0, since = STILL ? 9 : 0.3, held = false, scene; const x = SPOT.map((s) => s + 40), y = [0, 0, 0, 0];
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = i ? 'told' : 'quiet'; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0); if (!STILL) since = 0.3;
  const STEP = 1.05, OFF = [52, -66, 40, -100];
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [4 * STEP + 1.4, 5.2][at]) put(1 - at);
    const step = Math.min(3, Math.floor(since / STEP)), into = STILL ? 0.6 : (since % STEP) / STEP, tin = at === 1 && since > 1.7, found = at === 1 && since > 2.5; const looked = [0, 0, 0, 0];
    crew.forEach((c, i) => {
      const spot = at ? i : (step + [0, 3, 2, 1][i]) % 4, side = at ? OFF[i] : OFF[i], to = tin ? TIN + [-196, -112, 108, 186][i] : SPOT[spot] + side, ty = tin ? [6, 30, 34, 10][i] : [18, 26, 22, 30][i], k = STILL ? 1 : 1 - Math.exp(-dt * 10); x[i] += (to - x[i]) * k; y[i] += (ty - y[i]) * k; const near = Math.abs(to - x[i]) < 40, bend = near && !tin && !(since > 4 * STEP && !at) ? Math.sin(clamp(into * 1.15) * Math.PI) : 0, toward = tin ? Math.sign(TIN - x[i]) : -Math.sign(side); if (near && !tin) looked[spot] = Math.max(looked[spot], bend);
      const joy = found && !STILL ? Math.abs(Math.sin(t * 8 + i)) * 12 : 0; move(c, `translate(${n(x[i])} ${n(F + y[i] - joy)})`); move(body[i], `rotate(${n(toward * bend * 15)})`); const h = found ? [[-46, -162], [46, -162]] : bend > 0.05 ? (toward > 0 ? [[-26, -40], [66, -46 - bend * 14]] : [[-66, -46 - bend * 14], [26, -40]]) : [[-44, -22], [44, -22]]; reach(arms[i][0], WHO[i], 0, 0, -1, ...h[0]); reach(arms[i][1], WHO[i], 0, 0, 1, ...h[1]);
    });
    move(sofa, `rotate(${n(looked[0] * -9)} -170 0)`); move(boots, `rotate(${n(looked[1] * 24)} 20 0)`); move(plant, `translate(${n(looked[2] * 26)} 0) rotate(${n(looked[2] * 7)})`);
    const up = found ? ease((since - 2.5) / 0.3) : 0, hop = found && !STILL ? Math.abs(Math.sin(t * 3)) * 3 : 0; move(lid, `translate(${n(up * 66)} ${n(-up * 46)}) rotate(${n(up * 34)})`); move(pet, `translate(0 ${n(lerp(-4, -34, up) - hop)}) scale(${n(lerp(0.6, 1, up) * 100) / 100})`); pet.style.opacity = up > 0.05 ? 1 : 0;
    [0, 1, 2, 3].forEach((i) => on(q[i], 'data-on', at === 1 && (STILL ? i === 0 : since > 0.5 + i * 0.16 && since < 2))); on(q[4], 'data-on', found); on(q[5], 'data-on', !at && since > 2.2 && since < 4.4);
  } });
}
