// Backup Vault as a birthday present that somebody keeps for you. Happier's planet may carry it, shake it and hold it to its ear: what is in it,
// it doesn't know. Then a mug of coffee ends the server. You say your phrase, the present opens, and everything moves into a new one.
// Truth: docs legal/terms 6.8, self-hosting/plans-and-limits "Backup Vault", extras/deploy-an-app: encrypted on the Machine before upload, only the
// recovery phrase opens it, it brings back the databases and volumes of an Environment as of the last backup, and without phrase and Machine nobody can.
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';

const INSIDE = [['Orders', '#ffd166'], ['Customers', '#7fd1ae'], ['Prices', '#8db7f5'], ['Photos', '#f79a86']];
const KEYS = ['Say your phrase', 'I’ve lost the phrase'], PHRASE = ['“········”', '“Something with… a plum?”'];
const GUESS = ['It rattles.', 'Rather heavy.', 'No idea what’s in it.'], OPEN = 'Oh! It was a shop.', SHUT = 'I can’t open it either.';
const SAYS = { fine: 'Every night a packed copy goes to the Vault.', wet: 'There goes the server.', back: '<b>Everything is back,</b> as it was at the last backup.', lost: '<b>Nobody can open it then.</b> We can’t either, so keep your phrase somewhere safe.' };
const PLANET = `<svg class="bv__pl" viewBox="0 0 240 250" aria-hidden="true"><defs><linearGradient id="bv-sky" x1=".2" y1="0" x2=".55" y2="1"><stop offset="0" stop-color="#ffe28a"/><stop offset=".28" stop-color="#fb9238"/><stop offset=".52" stop-color="#cc4259"/><stop offset=".76" stop-color="#4a3aa0"/><stop offset="1" stop-color="#1d4bb0"/></linearGradient></defs>
  <path d="M92 218v24M136 218v24" stroke="#23305f" stroke-width="13" stroke-linecap="round"/><circle cx="114" cy="132" r="92" fill="url(#bv-sky)"/><path d="M34 100c40 14 96 10 152-18M24 146c60 18 130 8 178-22" fill="none" stroke="#fff" stroke-opacity=".16" stroke-width="9" stroke-linecap="round"/>
  <g class="bv-look"><circle cx="92" cy="122" r="17" fill="#fff"/><circle cx="142" cy="122" r="17" fill="#fff"/><circle class="bv-eye" cx="96" cy="124" r="8" fill="#1f1830"/><circle class="bv-eye" cx="146" cy="124" r="8" fill="#1f1830"/></g><path class="bv-mouth" d="M104 158q14 10 28 0" fill="none" stroke="#1f1830" stroke-width="5" stroke-linecap="round"/></svg>`;
const GIFT = `<svg viewBox="0 0 190 190" aria-hidden="true"><path d="M16 70h158v112H16z" fill="#2f7fd8"/><g fill="#fff" opacity=".85"><circle cx="40" cy="96" r="7"/><circle cx="62" cy="132" r="7"/><circle cx="38" cy="162" r="7"/><circle cx="130" cy="98" r="7"/><circle cx="152" cy="130" r="7"/><circle cx="128" cy="162" r="7"/></g><path d="M82 70h26v112H82z" fill="#ffd166"/><g class="bv-lid"><path d="M8 44h174v32H8z" fill="#2469ba"/><path d="M82 44h26v32H82z" fill="#ffd166"/><path d="M95 44C70 44 38 34 46 14S90 14 95 44zM95 44c25 0 57-10 49-30S100 14 95 44z" fill="#ffd166" stroke="#d9a02f" stroke-width="4"/><circle cx="95" cy="42" r="9" fill="#ffe2a0" stroke="#d9a02f" stroke-width="4"/></g></svg>`;
const MUG = '<svg class="bv__mug" viewBox="0 0 150 120" aria-hidden="true"><path d="M104 40c42-8 42 52 2 48" fill="none" stroke="#fff6ea" stroke-width="13"/><path d="M14 18h94v62c0 34-94 34-94 0z" fill="#fff6ea"/><ellipse cx="61" cy="18" rx="47" ry="11" fill="#e7d8c3"/><ellipse cx="61" cy="19" rx="40" ry="8" fill="#5a2f17"/><path d="M50 52c-10-10-24 4 0 20 24-16 10-30 0-20z" transform="translate(11 0)" fill="#d8483b"/></svg>';
const server = (cls) => `<div class="bv__srv ${cls}"><ul>${INSIDE.map(([name, c]) => `<li style="--c:${c}"><b>${name}</b><i></i></li>`).join('')}</ul></div>`;

export const html = `<div class="bv" data-back><div class="bv__s">
    <div class="bv__a">${MUG}<i class="bv__pour" aria-hidden="true"></i>${server('bv__old')}<svg class="bv__drip" viewBox="0 0 220 120" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0h220v34c-8 0-8 40-18 40s-8-44-20-44-6 74-18 74-8-62-22-62-8 30-18 30-8-36-22-36-6 78-18 78-10-70-24-70-8 34-18 34S8 40 0 40z" fill="#5a2f17"/></svg><p>Old server</p></div>
    <div class="bv__b"><p class="bv__say ed-reserve"><span>${OPEN}</span>${reserveHTML([...GUESS, OPEN, SHUT])}</p>${PLANET}<div class="bv__g">${GIFT}</div></div>
    <div class="bv__c"><div class="bv__you"><p class="ed-reserve"><small>Your phrase</small><span>${PHRASE[0]}</span></p>${person('priya')}</div><div>${server('bv__new')}<p>New server</p></div></div>
    <ul class="bv__fly" aria-hidden="true">${INSIDE.map(([name, c]) => `<li style="--c:${c}">${name}</li>`).join('')}</ul></div>
  <div class="bv__k" role="group" aria-label="Your recovery phrase">${KEYS.map((k, i) => `<button type="button" aria-pressed="${!i}">${k}</button>`).join('')}</div>
  <p class="bv__t ed-reserve"><span aria-live="polite">${SAYS.back}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

/** Seconds: the mug tips, the server is wet, the guessing, the phrase, the lid, the last piece lands, over. */
const T = { tip: 0.6, wet: 1.3, guess: 1.7, phrase: 4, open: 5, land: 6.9, end: 11.5 };
export function mount(host) {
  const el = host.querySelector('.bv'), $ = (s) => el.querySelector(s), stage = $('.bv__s'), mug = $('.bv__mug'), pour = $('.bv__pour'), old = $('.bv__a'), say = $('.bv__say span'), gift = $('.bv__g'), lid = $('.bv-lid'), planet = $('.bv__pl'), you = $('.bv__you'), words = $('.bv__you span'), line = $('.bv__t span'), keys = [...el.querySelectorAll('.bv__k button')], fly = [...el.querySelectorAll('.bv__fly li')], slots = [...el.querySelectorAll('.bv__new li')];
  let lost = false, began = 0, held = false, now = '';
  const tell = (k) => { if (now !== k) { now = k; line.innerHTML = SAYS[k]; } };
  const at = (node) => { const s = stage.getBoundingClientRect(), r = node.getBoundingClientRect(); return [r.left - s.left + r.width / 2, r.top - s.top + r.height / 2]; };
  const scene = timeline({ el, frame(t) {
    let u = STILL ? T.end - 1 : t - began; if (u > T.end) { if (!held) { lost = !lost; press(keys, +lost); } began = t; u = 0; }
    const tip = ease((u - T.tip) / 0.6) * (1 - ease((u - T.wet - 1.1) / 0.5)); mug.style.transform = `rotate(${(-112 * tip).toFixed(1)}deg)`; pour.style.transform = `scaleY(${u < T.wet + 1.1 ? ease((u - T.tip - 0.45) / 0.3) : 0})`;
    old.toggleAttribute('data-wet', u > T.wet); const opened = !lost && u > T.open, shake = u > T.guess && u < T.phrase - 0.3 ? 1 : lost && u > T.open && u < T.open + 0.8 ? 0.6 : 0;
    gift.style.transform = `translateY(${opened ? 0 : (-16 - shake * 8).toFixed(1)}px) rotate(${(shake * Math.sin(t * 26) * 9 - (opened ? 0 : 5)).toFixed(1)}deg)`; planet.style.transform = `rotate(${(shake * Math.sin(t * 26 + 1) * 1.6 + (opened ? 0 : 5)).toFixed(1)}deg)`;
    const up = opened ? ease((u - T.open) / 0.35) : 0; lid.style.transform = `translate(${(up * 62).toFixed(0)}px, ${(-up * 78).toFixed(0)}px) rotate(${(up * 34).toFixed(0)}deg)`;
    const from = opened ? at(gift) : null; fly.forEach((n, i) => {
      const k = opened ? clamp((u - T.open - 0.25 - i * 0.26) / 0.8) : 0, [x, y] = k > 0 && k < 1 ? at(slots[i]) : [0, 0]; n.style.opacity = k > 0 && k < 1 ? 1 : 0;
      if (k > 0 && k < 1) { const e = ease(k); n.style.transform = `translate(${(from[0] + (x - from[0]) * e).toFixed(1)}px, ${(from[1] - 40 + (y - from[1] + 40) * e - Math.sin(k * Math.PI) * 120).toFixed(1)}px) translate(-50%, -50%) rotate(${((1 - k) * (i % 2 ? 22 : -22)).toFixed(0)}deg)`; }
      slots[i].toggleAttribute('data-in', k >= 1);
    });
    you.toggleAttribute('data-on', u > T.phrase); set(words, PHRASE[+lost]); el.toggleAttribute('data-back', opened && u > T.land); el.toggleAttribute('data-lost', lost && u > T.open);
    set(say, u < T.guess ? GUESS[0] : u > T.open ? (lost ? SHUT : OPEN) : GUESS[Math.min(2, Math.floor((u - T.guess) / 0.8))]); say.parentElement.toggleAttribute('data-on', u > T.guess);
    tell(u < T.wet ? 'fine' : u < T.open + (lost ? 0.2 : 1) ? 'wet' : lost ? 'lost' : 'back');
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; lost = !!i; press(keys, i); began = scene.t - T.phrase + 0.2; scene.redraw(); }; });
}
