// One yes, typed where the conversation already is. Choose the chat: somebody asks, the Bot answers and stops at the step you kept, and
// the reply writes itself into the box. Where a chat can't approve, the same question waits in Happier.
import { facts, logo } from '../markup.js';
import { STILL, ease, press, set, timeline, typed } from '../scene.js';

const SMOKE = 'Smoke tests pass on the iPhone 15 and Pixel 8. Send rc.2 to the 38 TestFlight testers?', SENT = 'Sent. rc.2 is on TestFlight for 38 testers.';
const CHATS = [
  { id: 'slack', name: 'Slack', where: '#releases', asks: '@Scout is the rc.2 build healthy?', says: SMOKE, done: SENT },
  { id: 'discord', name: 'Discord', where: '#release-0-3', asks: '@Scout is the rc.2 build healthy?', says: SMOKE, done: SENT },
  { id: 'telegram', name: 'Telegram', where: 'Ops on-call', asks: '@Scout is the rc.2 build healthy?', says: SMOKE, done: SENT },
  { id: 'email', name: 'Email', where: 'releases@rye.example.com', asks: 'Is the rc.2 build healthy? Can it go to testers?', says: SMOKE, done: SENT, app: true },
  { id: 'github', name: 'GitHub', where: 'rye/shop · PR #212', asks: '@scout why did CI fail on this PR?', says: 'test:e2e failed on a flaky retry in checkout.spec.ts. I have a one-line fix ready. Push it to this branch?', done: 'Pushed the fix. CI is green on #212.', app: true },
];
const YES = '/allow 3f2a', ANSWER = 1.1, TYPE = 2.7, SEND = 6.4, DONE = 7.2, NEXT = 11.5;

export const html = `<div class="ct"><div class="ct__k" role="group" aria-label="Where you say yes">${CHATS.map((c, i) => `<button type="button" aria-pressed="${!i}">${logo(c.id)}<span>${c.name}</span></button>`).join('')}</div>
  <div class="ct__w"><p class="ct__h">${CHATS[0].where}</p><p class="ct__m"><i>M</i><span><b>Maya</b>${CHATS[0].asks}</span></p><p class="ct__m ct__m--bot"><canvas width="1" height="1" aria-hidden="true"></canvas><span><b>Scout</b><span>${CHATS[0].says}</span></span></p>
  <div class="ct__c"><p class="ct__y"><code>${YES}</code><b>Waits in Needs you, on every device</b></p><button type="button" class="go"><span>Send</span><span>Approve in Happier</span></button><p class="ct__d" role="status">${CHATS[0].done}</p></div></div>
  ${facts([['Six commands in the thread', ['allow', 'deny', 'answer', 'stop', 'new', 'resume'].map((c) => `<code>/${c}</code>`).join(' ')], ['Off until you turn it on', 'Approving from the chat is opt-in, for one request or the whole session.'], ['Who may ask, and how far', 'An allowlist of people, and a permission ceiling for each conversation.'], ['Replies only, or Mirror Session', 'You choose what goes back. Pause a link and nothing is deleted.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.ct'), keys = [...el.querySelectorAll('.ct__k button')], where = el.querySelector('.ct__h'), [ask, reply] = el.querySelectorAll('.ct__m'), asks = ask.querySelector('span').lastChild, says = reply.querySelector('span > span'), code = el.querySelector('code'), send = el.querySelector('.go'), done = el.querySelector('.ct__d'), box = el.querySelector('.ct__c'), face = reply.querySelector('canvas');
  let chat = 0, since = 0, sent = -1, held = false;
  const scene = timeline({ el, still: 6, frame(t) {
    const u = STILL ? 6 : t - since, c = CHATS[chat]; ask.style.opacity = ease(u / 0.35); reply.style.opacity = ease((u - ANSWER) / 0.35); const ready = u > TYPE + 1.4;
    if (!c.app) typed(code, YES, (u - TYPE) / 1.1); box.toggleAttribute('data-app', !!c.app); box.toggleAttribute('data-ready', ready && sent < 0); box.style.opacity = c.app ? ease((u - TYPE) / 0.4) : 1;
    if (!STILL && !held && sent < 0 && u > SEND) sent = t; box.toggleAttribute('data-sent', sent >= 0 && (STILL || t - sent > 0.15)); done.style.opacity = sent < 0 ? 0 : STILL ? 1 : ease((t - sent - 0.5) / 0.35); send.disabled = !ready || sent >= 0;
    if (!STILL && u > NEXT && sent >= 0 && !held) go((chat + 1) % CHATS.length);
  } });
  function go(i) { chat = i; since = scene.t; sent = -1; const c = CHATS[i]; press(keys, i); set(where, c.where); asks.textContent = c.asks; set(says, c.says); set(done, c.done); scene.redraw(); }
  keys.forEach((k, i) => { k.onclick = () => { held = false; go(i); }; }); send.onclick = () => { held = true; sent = scene.t; scene.redraw(); };
  import('../../engines/cast.js').then(({ paintBot }) => paintBot(face, 'scout', { size: 44, theme: 'dark' }));
}
