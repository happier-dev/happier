// Nora is ill, and somebody has to take her shifts. A pointer that is not yours drags them over the week plan while you talk; say "not Jonas"
// and it turns round in mid-air. Take a shift yourself and the mouse is yours; hand back, and it goes on from what you did. The message to
// the team says who really took what, and waits for your yes.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, ease, set, timeline } from '../scene.js';
import { paintVoice } from './parts.js';
import { bar, menubar, pointer } from './shell.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], CREW = ['Nora', 'Jonas', 'Priya', 'Sam'], FRI = 4, SAT = 5;
const JOBS = { o: ['Oven', '5 to 12'], c: ['Counter', '7 to 14'], d: ['Delivery', '6 to 10'] };
/** Who works when, Monday to Sunday. Nora's Friday and Saturday are the two that move. */
const WEEK = ['oo..oo.', 'c.oc.dc', '.cd...o', 'd..oc..'];
const block = (job, c, r, id = '') => `<${id ? 'button type="button"' : 'div'} class="vmo__b" data-j="${job}" data-c="${c}" data-r="${r}"${id ? ` data-move="${id}" aria-label="Nora’s ${DAYS[c]} shift"` : ''}><b>${JOBS[job][0]}</b><small>${JOBS[job][1]}</small></${id ? 'button' : 'div'}>`;
const SAID = { ask: 'Nora is ill. Find somebody for her Friday and Saturday.', wait: 'Wait, not Jonas. He worked last Saturday.' };
const SAYS = { work: 'Moving Nora’s shifts', turn: 'Then I’ll give it to Sam.', write: 'Telling the team', yours: 'You have the mouse. I’m watching.', ask: 'Send this to the team?', sent: 'Sent. They all know.', kept: 'Not sent. It stays a draft.' };
const news = (fri, sat) => (fri === sat ? `Nora is ill. ${CREW[fri]} takes her Friday and Saturday. Thank you!` : `Nora is ill. ${CREW[fri]} takes Friday, ${CREW[sat]} takes Saturday. Thank you!`);

export const html = `<div class="vmo" data-s="ask">${menubar('Browser', ['File', 'Edit', 'View', 'History', 'Window'], 'Thu 18:20')}<div class="vmo__d">
  <div class="vmo__w vmo__plan"><p class="vmo__t"><i></i><i></i><i></i><span>rye.example.com/shifts</span></p><div class="vmo__g"><span></span>${DAYS.map((d) => `<b>${d}</b>`).join('')}${CREW.map((n, r) => `<b>${n}</b>${DAYS.map((_, c) => `<i data-cell="${c},${r}"></i>`).join('')}`).join('')}${WEEK.flatMap((w, r) => [...w].map((j, c) => (j === '.' ? '' : r === 0 && c >= FRI ? block(j, c, c === FRI ? 2 : 3, c === FRI ? 'fri' : 'sat') : block(j, c, r)))).join('')}</div></div>
  <div class="vmo__w vmo__chat"><p class="vmo__t"><i></i><i></i><i></i><span>Team chat</span></p><div><p><b>Jonas</b> Anything I can do?</p><p class="vmo__m ed-reserve"><span>${news(2, 3)}</span>${reserveHTML([news(1, 1), news(2, 3)])}</p><em>Send</em></div></div>
  <p class="vmo__said" aria-hidden="true">Wait, not Jonas.</p>${pointer()}
  ${bar(SAID.ask, `<div class="vfi__a"><p class="ed-reserve"><span aria-live="polite">${SAYS.ask}</span>${reserveHTML(Object.values(SAYS))}</p><button type="button" data-no>Not yet</button><button type="button" class="is-on" data-yes>Send</button><button type="button" data-take>Take the mouse</button><button type="button" class="is-on" data-back>Hand back</button></div>`)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.vmo'), desk = el.querySelector('.vmo__d'), grid = el.querySelector('.vmo__g'), all = [...el.querySelectorAll('.vmo__b')], moves = { fri: el.querySelector('[data-move=fri]'), sat: el.querySelector('[data-move=sat]') }, me = el.querySelector('.vx-me'), label = me.querySelector('em'), text = el.querySelector('.vmo__m span'), send = el.querySelector('.vmo__chat em'), bubble = el.querySelector('.vmo__said');
  const you = el.querySelector('.vx-bar__you span'), says = el.querySelector('.vfi__a p span'), [no, yes, take, back] = el.querySelectorAll('.vfi__a button'); let play = null, at = [0, 0], left = 0; paintVoice(el);
  const cell = (c, r) => grid.querySelector(`[data-cell="${c},${r}"]`), put = (b) => { const i = cell(b.dataset.c, b.dataset.r); b.hidden = !i.offsetWidth; b.style.cssText = `left:${i.offsetLeft + 3}px;top:${i.offsetTop + 3}px;width:${i.offsetWidth - 6}px;height:${i.offsetHeight - 6}px`; }, row = (id) => +moves[id].dataset.r;
  const go = (s) => { el.dataset.s = s; set(says, SAYS[s]); for (const [b, on] of [[no, s === 'ask'], [yes, s === 'ask'], [take, ['work', 'turn', 'write'].includes(s)], [back, s === 'yours']]) b.hidden = !on; set(label, s === 'ask' ? 'Waiting for you' : s === 'yours' ? 'Watching' : 'Happier'); };
  const mid = (n, k = 0.5) => { const a = n.getBoundingClientRect(), b = desk.getBoundingClientRect(); return [a.left - b.left + a.width * k, a.top - b.top + a.height * 0.55]; }, show = () => { bubble.style.transform = me.style.transform = `translate(${at[0].toFixed(1)}px, ${at[1].toFixed(1)}px)`; };
  // A step runs until it returns; every frame hands it the time that passed.
  function* wait(s) { while (s > 0) s -= yield; }
  function* glide(to, s, held) { const from = at, base = held && [from[0] - (held.x || 0), from[1] - (held.y || 0)]; let u = 0; while (u < 1) { u = Math.min(1, u + (yield) / s); const k = ease(u); at = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k - Math.sin(Math.PI * k) * 14]; show(); if (held) { held.x = at[0] - base[0]; held.y = at[1] - base[1]; held.b.style.translate = `${held.x}px ${held.y}px`; } } }
  function* say(words, s) { let u = 0; while (u < 1) { u = Math.min(1, u + (yield) / s); set(you, words.slice(0, Math.round(words.length * u))); } }
  const drop = (b, r, c = b.dataset.c) => { b.dataset.r = r; b.dataset.c = c; b.removeAttribute('data-up'); b.style.translate = ''; put(b); };
  function* work() {
    go('work');
    for (const [id, first, then] of [['fri', 2, 2], ['sat', 1, 3]]) {
      const b = moves[id]; if (row(id) !== 0) continue; yield* glide(mid(b), 0.55); b.setAttribute('data-up', ''); yield* wait(0.18); const held = { b, x: 0, y: 0 }, c = b.dataset.c;
      if (first === then) yield* glide(mid(cell(c, then)), 0.8, held); else { const a = mid(b), z = mid(cell(c, first)); yield* glide([(a[0] + z[0]) / 2 + 26, a[1] + (z[1] - a[1]) * 0.82], 0.7, held); go('turn'); set(says, SAYS.work); yield* say(SAID.wait, 1.1); set(says, SAYS.turn); yield* wait(0.5); yield* glide(mid(cell(c, then)), 0.8, held); }
      drop(b, then); yield* wait(0.25);
    }
    go('write'); yield* glide(mid(text, 0.1), 0.6); const words = news(row('fri'), row('sat')); let u = 0; while (u < 1) { u = Math.min(1, u + (yield) / 1.3); set(text, words.slice(0, Math.round(words.length * u))); }
    yield* glide(mid(send, 0.6), 0.45); go('ask'); yield* wait(11); yield* again();
  }
  function* again() { drop(moves.fri, 0, FRI); drop(moves.sat, 0, SAT); set(text, ''); set(you, ''); go('work'); at = [desk.clientWidth * 0.62, desk.clientHeight * 0.7]; show(); yield* say(SAID.ask, 0.9); yield* work(); }
  const run = (g) => { play = g; play.next(); };
  const settle = (s = 'ask') => { at = mid(send, 0.6); show(); go(s); };
  const scene = timeline({ el, frame(t, dt) { all.forEach((b) => { if (!b.hasAttribute('data-up')) put(b); }); if (STILL) { if (!left++) settle(); else show(); return; } if (!dt) { if (!play) { run(again()); } return; } play?.next(dt); } });
  const end = (s) => { go(s); if (!STILL) run((function* () { yield* wait(3.2); yield* again(); })()); };
  const yours = () => { play = null; go('yours'); all.forEach((b) => { if (b.hasAttribute('data-up')) { b.removeAttribute('data-up'); b.style.translate = ''; put(b); } }); };
  yes.onclick = () => end('sent'); no.onclick = () => end('kept'); take.onclick = () => { yours(); back.focus({ preventScroll: true }); };
  back.onclick = () => { if (STILL) { for (const [id, r] of [['fri', 2], ['sat', 3]]) if (!row(id)) drop(moves[id], r); set(text, news(row('fri'), row('sat'))); settle(); } else { set(you, 'Go on.'); run(work()); } };
  // Your own hand on a shift.
  for (const b of Object.values(moves)) b.addEventListener('pointerdown', (e) => {
    if (e.button) return; e.preventDefault(); yours(); set(text, ''); b.setPointerCapture(e.pointerId); b.setAttribute('data-up', ''); const x = e.clientX, y = e.clientY, move = (m) => { b.style.translate = `${m.clientX - x}px ${m.clientY - y}px`; };
    const up = (m) => { b.removeEventListener('pointermove', move); b.removeEventListener('pointerup', up); b.removeEventListener('pointercancel', up); const o = grid.getBoundingClientRect(), hit = [...grid.querySelectorAll('[data-cell]')].filter((i) => i.offsetWidth).map((i) => [Math.hypot(o.left + i.offsetLeft + i.offsetWidth / 2 - m.clientX, o.top + i.offsetTop + i.offsetHeight / 2 - m.clientY), i.dataset.cell]).sort((p, q) => p[0] - q[0])[0][1].split(','); drop(b, hit[1], b.dataset.c); };
    b.addEventListener('pointermove', move); b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
  });
  scene.redraw();
}
