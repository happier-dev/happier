// A cat asleep on its cushion, and an agent bending over it with its hands behind its back: looking is free, for touching it wants a yes.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { arm, arms, figure, keys, limbs, line, n, reach, rest, says, stage, tell } from './parts.js';

const H = 540, F = 496, AX = -214, MX = 306, CX = 60, codex = arms('codex');
const CAT = `<g class="sc-tail"><path d="M118-26q52 2 40-30t-58-26" fill="none" stroke="#e08a3e" stroke-width="24" stroke-linecap="round"/></g><path d="M-128-18c-14-78 52-112 126-112s138 30 128 100c-3 22-24 32-60 32h-132c-36 0-58-2-62-20z" fill="#e89a4c"/><path d="M-12-130c-4 20 0 36 8 46M34-126c-2 20 2 34 12 44M78-110c-4 16 0 28 10 38" fill="none" stroke="#c97430" stroke-width="11" stroke-linecap="round"/>
  <g class="sc-head"><path d="M-128-84l4-44 34 22zM-56-108l32-24 6 42z" fill="#e89a4c"/><path d="M-120-92l3-22 17 12zM-46-104l17-13 3 21z" fill="#f6c9c0"/><ellipse cx="-74" cy="-64" rx="62" ry="50" fill="#f0a85c"/><path d="M-112-66q10 10 22 0M-62-66q10 10 22 0" fill="none" stroke="#3b2416" stroke-width="5" stroke-linecap="round"/><path d="M-82-50h14l-7 8z" fill="#b8423a"/><path d="M-75-42q-8 10-16 4M-75-42q8 10 16 4" fill="none" stroke="#3b2416" stroke-width="4" stroke-linecap="round"/><path d="M-104-48l-40-8M-104-40l-38 6M-46-48l36-8M-46-40l36 6" stroke="#fff3df" stroke-width="3" stroke-linecap="round"/></g><path d="M-40-4q-26-26 6-30h36q18 14 0 30z" fill="#f6bd7c"/>`;

const LOOK = '<b>Looking is free.</b> Which devices there are, the picture on the screen, the elements on it: your agent just looks.', YES = '<b>This once.</b> You said yes to one tap. For the next one it asks again, unless you’ve told it that it may.', NO = '<b>It keeps its hands to itself.</b> It can go on looking, and tell you what it would have pressed.';
export const html = `<div class="sc">${stage('sc__s', H, `<path d="M-1000 0h2000v${F - 40}h-2000z" fill="var(--wall)"/><g fill="var(--stripe)">${Array.from({ length: 17 }, (_, i) => `<path d="M${-980 + i * 120} 0h44v${F - 40}h-44z"/>`).join('')}</g><path d="M-1000 ${F - 52}h2000v14h-2000z" fill="var(--skirt)"/><path d="M-1000 ${F - 38}h2000v${H - F + 38}h-2000z" fill="var(--floor)"/>
    <g transform="translate(-640 90)"><path d="M-90 0h180v220h-180z" fill="var(--glass)"/><path d="M-90 0h180v220h-180zM0 0v220M-90 104h180" fill="none" stroke="var(--frame)" stroke-width="12"/><path d="M-116 220h232v14h-232z" fill="var(--frame)"/><g transform="translate(44 220)"><path d="M-24-38h48l-7 38h-34z" fill="#d9785a"/><path d="M0-38q-26-40 0-66 26 26 0 66" fill="#4f9a5f"/></g></g>
    <g transform="translate(640 ${F})"><path d="M-150-180h300v116h-300z" fill="#4f7fd6"/><path d="M-176-110q0-26 26-26t26 26v46h248v-46q0-26 26-26t26 26v104h-352z" fill="#5f8fe2"/><path d="M-150 0v-14M150 0v-14" stroke="#5c3820" stroke-width="16"/></g>
    <ellipse cx="${CX}" cy="${F + 8}" rx="236" ry="26" fill="var(--rug)"/><g transform="translate(${CX} ${F})"><path d="M-172-6q-18-58 14-62 160 26 316 0 32 6 14 62-170 30-344 0z" fill="#b8423a"/><path d="M-160-62q160 30 320 0" fill="none" stroke="#8f2f2a" stroke-width="7" stroke-linecap="round"/><g transform="translate(0 -46)"><g class="sc-cat">${CAT}</g></g></g>
    <g class="sc-back" fill="none" stroke="${codex.sleeve}" stroke-width="${codex.w}" stroke-linecap="round"><path/><path/></g><g class="sc-agent" transform="translate(${AX} ${F})">${figure('codex')}</g><g class="sc-touch" fill="none" stroke="${codex.sleeve}" stroke-width="${codex.w}" stroke-linecap="round"><path/><circle r="7.5" fill="${codex.hand}" stroke="none"/></g>
    <g transform="translate(${MX} ${F})"><g class="sc-maya">${figure('maya')}</g></g>${limbs('maya', MX, F, 'sc-ma')}`,
  `${says('I’m only looking.', AX - 66, 270)}${says('May I stroke her?', AX - 66, 270)}${says('Go ahead.', MX + 66, 226, 'si-r')}${says('Not now. She’s asleep.', MX + 66, 226, 'si-r')}${says('Prrrrrr', CX - 50, 320, 'sc__z')}${says('Zzz', CX - 50, 320, 'sc__z')}`)}
  ${keys('What the agent may do', ['Let it look', 'Say yes', 'Say no'], 1)}${line([YES, LOOK, NO])}</div>`;

export function mount(host) {
  const el = host.querySelector('.sc'), qs = [...el.querySelectorAll('.si-q')], text = el.querySelector('.si-l > span'), ks = [...el.querySelectorAll('.si-k button')], body = el.querySelector('.sc-agent'), back = [...el.querySelectorAll('.sc-back path')], [touch, hand] = el.querySelector('.sc-touch').children, cat = el.querySelector('.sc-cat'), tail = el.querySelector('.sc-tail'), ma = [...el.querySelector('.sc-ma').children];
  let at = STILL ? 1 : 0, since = STILL ? 9 : 0, held = false, k = STILL ? 1 : 0, scene;
  const put = (i) => { at = i; since = STILL ? 9 : 0; press(ks, i); tell(text, [LOOK, YES, NO][i], held); if (STILL) { k = i === 1 ? 1 : 0; scene?.redraw(); } };
  ks.forEach((key, i) => { key.onclick = () => { held = true; put(i); }; }); put(at);
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [3, 5.4, 4.4][at]) put((at + 1) % 3);
    const asking = at > 0 && since < 1.5, stroke = at === 1 && since > 2.1; if (!STILL) k = clamp(k + (stroke ? dt / 0.35 : -dt / 0.25));
    const e = ease(k), lean = at === 0 ? 13 + (STILL ? 0 : Math.sin(t * 2.2) * 5) : at === 1 ? 9 + e * 6 : since > 1.9 ? -4 : 9, now = body.lean = STILL ? lean : lerp(body.lean ?? lean, lean, clamp(dt * 7)), rad = now * Math.PI / 180;
    body.setAttribute('transform', `translate(${AX} ${F}) rotate(${n(now)})`); const sh = (s) => [AX + s * codex.dx * Math.cos(rad) - codex.dy * Math.sin(rad), F + s * codex.dx * Math.sin(rad) + codex.dy * Math.cos(rad)], [lx, ly] = sh(-1), [rx, ry] = sh(1);
    // The hands lie behind the back until somebody has said yes.
    back[0].setAttribute('d', arm(lx, ly, AX - 14, F - 34, codex.long, 1)); back[1].setAttribute('d', arm(rx, ry, AX - 4, F - 34, codex.long, -1)); back[1].style.opacity = k > 0.05 ? 0 : 1;
    const wave = STILL ? 0 : Math.sin(t * 4.2) * 12, hx = lerp(AX + 20, CX - 122 + wave, e), hy = lerp(F - 44, F - 152 - Math.abs(wave) * 0.3, e); touch.setAttribute('d', arm(rx, ry, hx, hy, codex.long * 1.5, -1)); hand.setAttribute('cx', n(hx)); hand.setAttribute('cy', n(hy)); touch.parentNode.style.opacity = k > 0.05 ? 1 : 0;
    const breath = STILL ? 0 : Math.sin(t * (k > 0.5 ? 9 : 1.6)) * (k > 0.5 ? 0.006 : 0.014); cat.setAttribute('transform', `scale(1 ${(1 + breath).toFixed(4)})`); tail.setAttribute('transform', `rotate(${n(STILL ? 0 : Math.sin(t * 2.2) * 5 * e)} 118 -26)`);
    const wag = at === 2 && since > 1.5 ? 1 : 0, [mx, my] = rest('maya', MX, F, -1); reach(ma[0], 'maya', MX, F, -1, wag ? MX - 62 : at === 1 && since > 1.4 && since < 3 ? MX - 78 : mx, wag ? F - 178 + (STILL ? 0 : Math.sin(t * 9) * 5) : at === 1 && since > 1.4 && since < 3 ? F - 120 : my);
    [at === 0 && since > 0.3, asking && since > 0.2, at === 1 && (STILL || (since > 1.4 && since < 3)), at === 2 && since > 1.5, stroke && !STILL && since > 3, !stroke && !asking && at !== 1].forEach((v, i) => qs[i].toggleAttribute('data-on', !!v));
  } });
}
