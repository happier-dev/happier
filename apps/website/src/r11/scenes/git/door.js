// The swing door between kitchen and restaurant, with a round window in it, because behind it somebody may be coming with a tray. A force push with a lease
// looks through that window: has anybody pushed since you last looked? Then it stops. If nobody has, it goes through.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { arm, arms, figure, keys, line, n, says, stage, tell } from './parts.js';

const H = 540, F = 470, me = arms('codex'), her = arms('priya');
const CAKE = '<path d="M-76 0h152v9h-152z" fill="#c9d0da"/><path d="M-56-48h112V0h-112z" fill="#f7c7d4"/><path d="M-56-48h112v14q-9 12-18 0t-19 0-19 0-19 0-19 0-18 0z" fill="#fffaf0"/><path d="M-40-92h80v44h-80z" fill="#fffaf0"/><path d="M-40-92h80v12q-8 10-16 0t-16 0-16 0-16 0-16 0z" fill="#e58ab0"/><path d="M-24-128h48v36h-48z" fill="#f7c7d4"/><circle cy="-134" r="8" fill="#d8443a"/>';
const SOUP = '<path d="M-70 0h140v8h-140z" fill="#c9d0da"/><path d="M-56-24h50q0 24-25 24t-25-24zM8-24h50q0 24-25 24T8-24z" fill="#fffaf0"/><path d="M-52-24h42M12-24h42" stroke="#e58b4a" stroke-width="6"/>';
const tiles = Array.from({ length: 6 }, (_, r) => Array.from({ length: 13 }, (_, i) => `<path d="M${-990 + i * 72 + (r % 2) * 36} ${20 + r * 74}h66v68h-66z"/>`).join('')).join('');

const STOP = '<b>It stops.</b> Somebody has pushed since you last looked. Fetch, see what it is, and nobody’s work is lost.', GO = '<b>The coast is clear, so it goes through.</b> It asked you first, and nobody was in the way.';
export const html = `<div class="gn" data-way="stop">${stage('gn__s', H, `<defs><clipPath id="gn-win"><circle cx="-54" cy="196" r="27"/></clipPath></defs><path d="M-1000 0H0v${F}h-1000z" fill="var(--kitchen)"/><g fill="var(--tile)">${tiles}</g><path d="M0 0h1000v${F}H0z" fill="var(--hall)"/><path d="M0 300h1000v170H0z" fill="var(--panel)"/><path d="M0 296h1000v9H0z" fill="var(--gold)"/><g transform="translate(560 90)"><path d="M-70-54h140V54h-140z" fill="var(--gold)"/><path d="M-60-44H60v88H-60z" fill="#5b8fb0"/><path d="M-60 20q40-30 70-6t50-10v40H-60z" fill="#3f7d5a"/></g>
    <path d="M-1000 ${F}H0v70h-1000z" fill="var(--floor)"/><path d="M0 ${F}h1000v70H0z" fill="var(--carpet)"/><path d="M-22 30h44v${F - 30}h-44z" fill="var(--wall)"/><g class="gn-her" transform="translate(210 ${F + 8}) scale(.98)"><g>${figure('priya')}</g><path fill="none" stroke="${her.sleeve}" stroke-width="${her.w}" stroke-linecap="round" d="${arm(-her.dx, her.dy, -66, -156, her.long, -1)}"/><g transform="translate(-74 -160)">${SOUP}</g></g>
    <g class="gn-door"><path d="M-14 96h28v${F - 96}h-28z" fill="#c4774a"/></g><g class="gn-face"><path d="M-104 96h100v${F - 96}h-100z" fill="#c4774a"/><path d="M-96 104h84v${F - 112}h-84z" fill="#d18755"/><path d="M-86 356h64v64h-64z" fill="#b9c2cc"/><circle cx="-54" cy="196" r="35" fill="#b9c2cc"/><circle cx="-54" cy="196" r="27" fill="#ffe7b0"/><g clip-path="url(#gn-win)"><g class="gn-peek"><circle cx="-54" cy="204" r="15" fill="#cf946a"/><path d="M-70 200c0-22 32-22 32 0-10-6-22-6-32 0z" fill="#1d1a1c"/><circle cx="-59" cy="204" r="2.200" fill="#1d1a1c"/><circle cx="-49" cy="204" r="2.200" fill="#1d1a1c"/></g></g><g><rect x="-88" y="262" width="68" height="28" rx="5" fill="#fffaf0"/><text x="-54" y="282">PUSH</text></g></g>
    <g class="gn-me" transform="translate(-218 ${F + 6}) scale(1.12)"><g>${figure('codex')}</g><path class="gn-arm" d="${arm(me.dx, me.dy, 34, -168, me.long, 1)}" fill="none" stroke="${me.sleeve}" stroke-width="${me.w}" stroke-linecap="round"/><g class="gn-cake" transform="translate(34 -176)">${CAKE}</g></g>`,
  `${says('Wait. Somebody’s there.', -330, 132)}${says('All clear!', -330, 132, 'gn__go')}`)}
  ${keys('Since you last looked', ['Somebody pushed', 'Nobody did'], 0)}${line([STOP, GO])}</div>`;

const LOOK = 0.75, REST = 4.6;
export function mount(host) {
  const el = host.querySelector('.gn'), mine = el.querySelector('.gn-me'), limb = el.querySelector('.gn-arm'), cake = el.querySelector('.gn-cake'), hers = el.querySelector('.gn-her'), face = el.querySelector('.gn-face'), edge = el.querySelector('.gn-door'), peek = el.querySelector('.gn-peek'), [wait, clear] = el.querySelectorAll('.gi-q'), text = el.querySelector('.gi-l > span'), buttons = [...el.querySelectorAll('.gi-k button')];
  let way = 0, v = STILL ? 2.4 : 0.1, held = false; const choose = (i, by) => { way = i; v = STILL ? 2.4 : 0; held ||= by; press(buttons, i); el.dataset.way = i ? 'go' : 'stop'; tell(text, i ? GO : STOP, held); };
  buttons.forEach((b, i) => { b.onclick = () => { choose(i, true); scene.redraw(); }; });
  const scene = timeline({ el, still: 0, frame(t, dt) {
    v += dt; if (!STILL && !held && v > REST) choose(way ? 0 : 1, false);
    const small = innerWidth < 820, start = small ? -380 : -640, stop = -218, come = ease(v / LOOK), through = way && !STILL ? ease((v - 1.55) / 1.5) : 0, x = lerp(lerp(start, stop, come), small ? 300 : 460, through), moving = (v < LOOK || (through > 0 && through < 1)) && !STILL, lean = way ? 0 : Math.sin(clamp((v - LOOK) / 0.5) * Math.PI) * -7;
    mine.setAttribute('transform', `translate(${n(x)} ${n(F + 6 - (moving ? Math.abs(Math.sin(t * 10)) * 6 : 0))}) scale(1.12) rotate(${n(lean)})`); const wob = STILL ? 0 : Math.sin(t * (moving ? 9 : 3)) * (moving ? 3.4 : 1.2) - lean * 0.8; cake.setAttribute('transform', `translate(34 -176) rotate(${n(wob)} 0 0)`); limb.setAttribute('d', arm(me.dx, me.dy, 34, -168, me.long, 1));
    // The door only swings when the look through its window was good.
    const swing = through ? Math.sin(clamp((v - 1.5) / 1.5) * Math.PI) : 0; face.setAttribute('transform', `translate(${n(swing * 8)} 0) scale(${n((1 - swing * 0.9) * 100) / 100} 1)`); edge.setAttribute('transform', `translate(${n(swing * 30)} 0)`); face.style.filter = swing > 0.02 ? `brightness(${n(1 - swing * 0.3)})` : '';
    const near = way ? 0 : ease((v - 0.15) / 0.7); hers.setAttribute('transform', `translate(${n(lerp(small ? 420 : 760, small ? 196 : 210, near))} ${n(F + 8 - (near < 1 && !STILL ? Math.abs(Math.sin(t * 9)) * 6 : 0))}) scale(.98)`); hers.style.opacity = way ? 0 : 1; peek.setAttribute('transform', `translate(${n((1 - ease((v - 0.45) / 0.3)) * 46)} 0)`); peek.style.opacity = way ? 0 : clamp((v - 0.45) * 6);
    wait.toggleAttribute('data-on', !way && v > LOOK && v < 4.2); clear.toggleAttribute('data-on', way === 1 && v > LOOK && v < 2);
  } });
}
