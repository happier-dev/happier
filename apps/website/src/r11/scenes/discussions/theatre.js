// A theatre, just before the line is spoken. The agent stands behind the curtain and everybody can see its feet, but only you have read
// what it wants to say. Post, and the curtain opens. Decline, and the hook takes it away; the audience never learns what it was.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { CAST, stand } from './cast.js';

/** [who, the draft, what happens when nobody presses]. */
const DRAFTS = [['release', 'Croissants are in two places at once. We checked: that’s fine.', 'post'], ['claude', 'Oops.', 'decline'], ['release', 'Checkout is back. Nobody has paid twice.', 'post'], ['codex', 'Version 43 is our best version since version 42.', 'decline']];
const NOTE = { wait: 'Draft · Only you see this', post: 'Posted by you. The agent stays the author.', decline: 'Declined. Nobody else ever saw it.' };
const HEADS = ['M0 60V34c0-22 30-22 30 0v26z', 'M2 60V24q0-10 10-10h12q10 0 10 10v36z', 'M0 60V30c0-20 34-20 34 0v6l5 24z', 'M4 60V34C4 8 32 8 32 34v26z'];
const hall = `<div class="dth__h" aria-hidden="true">${Array.from({ length: 26 }, (_, i) => `<i><svg viewBox="-14 0 62 60"><path d="${HEADS[(i * 3 + (i % 5)) % 4]}"/><path d="M-14 60c2-14 12-18 30-18s28 4 30 18z"/></svg></i>`).join('')}</div>`;
export const html = `<div class="dth" data-s="wait"><div class="dth__s"><i class="dth__o" aria-hidden="true"></i><div class="dth__a">${[...new Set(DRAFTS.map((d) => d[0]))].map((id, i) => `<div data-who="${id}"${i ? ' hidden' : ''}>${stand(id, { tie: true })}</div>`).join('')}<p class="dth__b"><b>${CAST.release.name}</b><span>${DRAFTS[0][1]}</span><small>${NOTE.post}</small></p></div>
    <i class="dth__c" data-side="l" aria-hidden="true"></i><i class="dth__c" data-side="r" aria-hidden="true"></i><i class="dth__p" aria-hidden="true"></i><p class="dth__n"><span>${CAST.release.name}</span> is drafting an answer</p>
    <svg class="dth__k" viewBox="0 0 900 60" aria-hidden="true"><g fill="none" stroke-linecap="round"><path d="M900 14H40C2 14 2 48 34 48" stroke="#2a1408" stroke-width="17"/><path d="M900 14H40C2 14 2 48 34 48" stroke="#ffe7b0" stroke-width="10"/></g></svg>
    <div class="dth__y"><i aria-hidden="true"></i>${stand('maya')}</div>${hall}</div>
  <div class="dth__d"><p><b>${CAST.release.name}</b><small>${NOTE.wait}</small></p><p class="ed-reserve"><span>${DRAFTS[0][1]}</span>${reserveHTML(DRAFTS.map((d) => d[1]))}</p><div><button type="button">Decline</button><button type="button" class="go">Post</button></div></div></div>`;

const ENTER = 1, WAIT = 3.4, PLAY = { post: 3.6, decline: 2.3 };
export function mount(host) {
  const el = host.querySelector('.dth'), actor = el.querySelector('.dth__a'), dolls = [...actor.querySelectorAll('[data-who]')], hook = el.querySelector('.dth__k'), sides = [...el.querySelectorAll('.dth__c')], line = actor.querySelector('.dth__b'), card = el.querySelector('.dth__d'), note = card.querySelector('small'), draft = card.querySelector('.ed-reserve > span'), sign = el.querySelector('.dth__n'), crowd = [...el.querySelectorAll('.dth__h i')], [no, yes] = card.querySelectorAll('button');
  let n = 0, state = 'wait', from = 0, now = 0;
  const load = (i) => { n = i; const [id, text] = DRAFTS[i], name = CAST[id].name; state = el.dataset.s = 'wait'; from = now; dolls.forEach((d) => { d.hidden = d.dataset.who !== id; }); set(card.querySelector('b'), name); set(sign.firstElementChild, name); set(line.firstElementChild, name); set(line.children[1], text); set(draft, text); set(note, NOTE.wait); no.disabled = yes.disabled = false; };
  const act = (what) => { if (state !== 'wait') return; state = el.dataset.s = what; from = now; set(note, NOTE[what]); no.disabled = yes.disabled = true; actor.toggleAttribute('data-talk', what === 'post'); if (STILL) { draw(1.6); setTimeout(() => { load((n + 1) % DRAFTS.length); draw(9); }, 2600); } };
  function draw(u) {
    const open = state === 'post' ? ease((u - 0.05) / 0.55) * (1 - ease((u - PLAY.post + 0.7) / 0.6)) : 0, walk = state === 'wait' && u < ENTER, x = state === 'wait' ? (1 - ease(u / ENTER)) * -420 : state === 'decline' ? ease((u - 0.95) / 0.75) * innerWidth - Math.sin(clamp((u - 0.6) / 0.35) * Math.PI) * 14 : 0;
    sides.forEach((s, i) => { s.style.transform = `translateX(${(i ? 1 : -1) * open * 82}%)`; }); actor.style.transform = `translateX(${x.toFixed(1)}px)`; actor.toggleAttribute('data-walks', walk); actor.toggleAttribute('data-taps', state === 'wait' && !walk);
    line.style.opacity = open > 0.7 ? 1 : 0; card.toggleAttribute('data-away', state === 'post'); sign.style.opacity = state === 'wait' ? clamp(u * 3) : 0;
    hook.style.transform = `translateX(${(state === 'decline' ? x + (1 - ease(u / 0.6)) * innerWidth : innerWidth).toFixed(1)}px)`; hook.style.opacity = state === 'decline' ? 1 : 0;
    crowd.forEach((h, i) => { h.style.transform = open > 0.8 ? `translateY(${(-Math.abs(Math.sin(u * 9 + i * 1.7)) * 9).toFixed(1)}px)` : 'none'; });
  }
  no.onclick = () => act('decline'); yes.onclick = () => act('post');
  timeline({ el, still: 2, frame(t) { now = t; const u = t - from; if (STILL) { draw(2); return; } if (state === 'wait' && u > ENTER + WAIT) { act(DRAFTS[n][2]); return; } if (state !== 'wait' && u > PLAY[state]) { actor.removeAttribute('data-talk'); load((n + 1) % DRAFTS.length); draw(0); return; } draw(u); } });
}
