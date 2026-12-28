// One sentence, a drawing with the size, the place and the price, your yes, and the server rises from the ground.
import { mark } from '../markup.js';
import { STILL, clamp, ease, set, timeline, typed } from '../scene.js';

const ASK = 'A Hetzner server for the shop. Small is fine.', T = { drawn: 3, auto: 8.5, rise: 2.4, again: 12 };
const STEPS = ['Created in your own Hetzner account', 'Happier runs as its own user, without administrator rights', 'Connected to your Home. SSH is no longer used'];
const SAYS = { plan: ['Nothing exists until you say yes.', 'shop-prod, as Claude drew it'], no: ['Nothing was created, and nothing is billed.', 'Only a drawing'], ready: ['shop-prod is ready.', 'shop-prod runs here'] };
const BAYS = Array.from({ length: 6 }, (_, i) => `<g class="nw__bay" style="--i:${i}"><rect x="22" y="${26 + i * 40}" width="256" height="30" rx="5"/>${Array.from({ length: 11 }, (_, n) => `<path d="M${40 + n * 13} ${34 + i * 40}v14"/>`).join('')}<circle cx="226" cy="${41 + i * 40}" r="3.5"/><circle cx="242" cy="${41 + i * 40}" r="3.5"/><circle cx="258" cy="${41 + i * 40}" r="3.5"/></g>`).join('');

/** The servers that already stand there, small, on either side. */
const beside = (side, tall) => `<div class="nw__a nw__a--${side}" aria-hidden="true">${tall.map((h) => `<i style="--h:${h}px"></i>`).join('')}</div>`;

export const html = `<div class="nw" data-s="ready">${beside('l', [74, 52, 92])}${beside('r', [58, 86, 46])}<div class="nw__l"><p class="nw__q">${ASK}</p>
    <p class="nw__w">${mark('claude')}<b>Claude</b><span>wants to create shop-prod</span></p>
    <div class="nw__b"><button type="button" class="go">Create it</button><button type="button">Not this one</button></div>
    <p class="nw__n" aria-live="polite">${SAYS.ready[0]}</p><ol>${STEPS.map((s) => `<li>${s}</li>`).join('')}</ol></div>
  <div class="nw__s"><p class="nw__t"><b>CX32</b><span>4 vCPU, 8 GB of memory</span></p><p class="nw__h"><b>80 GB</b><span>disk</span></p>
    <div class="nw__v" aria-hidden="true"><svg class="nw__p" viewBox="0 0 300 280"><rect x="1" y="1" width="298" height="279" rx="16"/>${BAYS}</svg><svg class="nw__r" viewBox="0 0 300 280"><rect class="nw__o" x="0" y="0" width="300" height="300" rx="16"/>${BAYS}</svg></div>
    <p class="nw__e"><b>€7.49</b><span>a month, billed by Hetzner</span></p></div>
  <p class="nw__g"><b>Falkenstein, Germany</b><span>${SAYS.ready[1]}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.nw'), ask = el.querySelector('.nw__q'), [yes, no] = el.querySelectorAll('button'), say = el.querySelector('.nw__n'), place = el.querySelector('.nw__g span'), steps = [...el.querySelectorAll('li')]; let answered = STILL ? 1 : 0, how = 'ready';
  const scene = timeline({ el, still: 20, frame(t) {
    if (!STILL) { if (!answered && t > T.auto) { answered = t; how = 'ready'; } else if (answered && t > answered + (how === 'no' ? 4 : T.again)) { answered = 0; scene.t = 0; t = 0; } }
    const up = answered && how === 'ready' ? ease((t - answered) / T.rise) : 0, ready = up > 0.98, s = !answered ? 'plan' : how === 'no' ? 'no' : ready ? 'ready' : 'plan', drawn = clamp((t - T.drawn) / 1.8);
    typed(ask, ASK, (t - 0.4) / 2); el.dataset.s = answered && s === 'plan' ? 'up' : s; el.style.setProperty('--d', drawn.toFixed(3)); el.style.setProperty('--u', up.toFixed(4));
    set(say, answered && s === 'plan' ? 'Creating it…' : SAYS[s][0]); set(place, SAYS[s][1]); yes.inert = no.inert = !!answered;
    steps.forEach((step, i) => step.style.setProperty('--k', answered && how === 'ready' ? ease((t - answered - T.rise * 0.5 - i * 0.7) / 0.5).toFixed(3) : 0));
  } });
  const answer = (choice) => { how = choice; answered = Math.max(scene.t, T.drawn + 2); scene.t = STILL ? answered + 9 : answered; scene.redraw(); };
  yes.onclick = () => answer('ready'); no.onclick = () => answer('no');
}
