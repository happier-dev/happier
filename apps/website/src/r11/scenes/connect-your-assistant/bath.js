// You, in a bathtub as wide as the screen, and you stay in it. Your coding agents are the rubber ducks. You ask the assistant on the bath
// tray, and the ducks do it: one needs you, one is new in the water, one comes back with its result, one asks another.
import { group, head, row, say, tools, you } from '../../engines/aui.js';
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, logo, state } from './parts.js';

/** What you ask, in which assistant, and the ducks that belong to it: `x` from 55 (beside the tray) to 84 (at your feet), `y` how near they swim, `new` just let in, `far` only when there is room. */
const ASKS = [
  { tab: 'See what’s going on', who: ['openai', 'ChatGPT'], chat: `${you('What are my sessions working on?')}${say('Two are working and one needs you.')}${group({ rows: [row({ title: 'Checkout redesign', sub: 'devbox', meta: 'Working' }), row({ title: 'Release notes', sub: 'MacBook Pro', meta: 'Working' }), row({ title: 'Import speed-up', sub: 'Asks: keep the old CSV format?', meta: 'Needs you' })] })}`,
    ducks: [{ by: 'claude', name: 'Checkout redesign', s: 'work', x: 55, y: 0.05 }, { by: 'codex', name: 'Release notes', s: 'work', x: 84, y: 0.1, far: true }, { by: 'claude', name: 'Import speed-up', s: 'needs', x: 69, y: 0.95, says: 'Keep the old CSV format?' }] },
  { tab: 'Start work', who: ['grok', 'Grok Bot'], chat: `${you('Have Codex fix the flaky login test on devbox. Open a pull request when it passes.')}${say('Started. I’ll tell you when the pull request is up.')}${group({ rows: [row({ g: 'm:codex', title: 'Fix the flaky login test', sub: 'Codex · devbox · new branch', meta: 'Working' })] })}`,
    ducks: [{ by: 'claude', name: 'Checkout redesign', s: 'work', x: 57, y: 0 }, { by: 'codex', name: 'Release notes', s: 'work', x: 84, y: 0.1, far: true }, { by: 'codex', name: 'Fix the flaky login test', s: 'work', x: 70, y: 0.95, new: 0.9, says: 'On it!' }] },
  { tab: 'Follow up', who: ['claude', 'Claude'], chat: `${you('How did last night’s dependency run go?')}${say('It updated 9 packages and all 412 tests pass. One upgrade needs a code change, so it left that one out.')}${you('Start a session for that one.')}${say('Done. It’s working on your Mac Studio.')}`,
    ducks: [{ by: 'codex', name: 'Dependency run', s: 'done', x: 60, y: 0.85, says: '412 tests pass' }, { by: 'claude', name: 'The last upgrade', s: 'work', x: 80, y: 0.25, new: 1.9 }] },
  { tab: 'Ask another session', who: ['cursor', 'Cursor'], chat: `${you('Use whatever the API session named the new price field.')}${tools([{ g: 'chat', name: 'Asked Billing API', detail: 'Which field holds the price?' }], { status: '' })}${say('It’s <code>unit_price</code>, in cents. I’ve updated the checkout page to match.')}`,
    ducks: [{ by: 'cursor', name: 'Web app', s: 'work', x: 60, y: 0.6, says: 'Which field holds the price?' }, { by: 'codex', name: 'Billing API', s: 'work', x: 80, y: 0.6, back: true, says: 'It’s unit_price.', late: 1.2 }] },
];
const DUCK = '<svg viewBox="0 0 120 100" aria-hidden="true"><path d="M8 52c2-10 12-8 18 0 8 8 20 8 30 4l44 2c16 6 14 34-6 40H36C16 94 4 74 8 52z" fill="var(--dy)"/><path d="M30 66c4-12 22-14 38-8 6 14-6 26-20 26-12 0-20-8-18-18z" fill="var(--dy2)"/><circle cx="82" cy="34" r="25" fill="var(--dy)"/><path d="M102 34c8-4 16-3 18 2 2 6-6 11-18 10z" fill="#ef7d2d"/><path d="M102 40c6 1 11 0 16-3" stroke="#b9541a" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="89" cy="28" r="4.6" fill="#1d1a16"/><circle cx="90.6" cy="26.4" r="1.6" fill="#fff"/></svg>';
const duck = (d) => `<li data-x="${d.x}" data-y="${d.y}" data-new="${d.new ?? ''}" data-late="${d.late ?? 0}"${d.back ? ' data-back' : ''}${d.far ? ' data-far' : ''}>${d.says ? `<q>${d.says}</q>` : ''}<span class="cbt__d">${DUCK}<i>${logo(d.by)}</i></span><p>${state(d.s)}<b>${d.name}</b></p></li>`;
/** You, without your jacket: shoulders in the foam, and your feet at the far end. */
const ME = { hair: 'bun', tint: 1, skin: 5, cloth: '#cf946a' };
const foam = (n, w, s) => Array.from({ length: n }, (_, i) => `<circle cx="${(hash(i, s) * w).toFixed(0)}" cy="${(24 - Math.sin(hash(i, s) * Math.PI) * 14 + hash(i, s + 1) * 10).toFixed(0)}" r="${(9 + hash(i, s + 2) * 13).toFixed(0)}"/>`).join('');
const FOOT = '<path d="M20 96C14 70 10 50 14 34c4-16 26-20 34-6 8 16 2 44 0 68z" fill="#cf946a"/><g fill="#cf946a"><circle cx="13" cy="19" r="9"/><circle cx="27" cy="12" r="6.5"/><circle cx="38" cy="13" r="5.6"/><circle cx="47" cy="18" r="5"/><circle cx="54" cy="25" r="4.4"/></g>';

export const html = `<div class="cbt"><div class="cbt__s"><div class="cbt__t"><i class="cbt__w"></i>
    <div class="cbt__me" aria-hidden="true">${person(ME)}<svg class="cbt__f" viewBox="0 0 200 50">${foam(22, 200, 3)}</svg></div>
    <svg class="cbt__k" viewBox="0 0 150 100" aria-hidden="true"><g class="foot">${FOOT}</g><g transform="translate(146 0) scale(-1 1)"><g class="foot">${FOOT}</g></g></svg><svg class="cbt__f cbt__f2" viewBox="0 0 200 50" aria-hidden="true">${foam(20, 200, 8)}</svg>
    ${ASKS.map((a, i) => `<ul data-a="${i}"${i ? '' : ' data-on'}>${a.ducks.map(duck).join('')}</ul>`).join('')}</div><i class="cbt__r" aria-hidden="true"></i>
    <div class="cbt__p"><div class="cbt__c aui">${ASKS.map((a, i) => `<div data-a="${i}"${i ? '' : ' data-on'}>${head({ mark: `m:${a.who[0]}`, title: a.who[1], sub: 'Connected to Happier', more: false })}<div class="aui-body">${a.chat}</div></div>`).join('')}</div><i aria-hidden="true"></i></div></div>
  ${keys('What you ask', ASKS.map((a) => a.tab))}</div>`;

const STAY = 5.6;
export function mount(host) {
  const el = host.querySelector('.cbt'), tub = el.querySelector('.cbt__t'), tray = el.querySelector('.cbt__p'), buttons = [...el.querySelectorAll('.ca-k button')], feet = [...el.querySelectorAll('.foot')], me = el.querySelector('.cbt__me .pp');
  const ponds = [...el.querySelectorAll('ul[data-a]')].map((ul) => [...ul.children].map((n) => ({ n, body: n.querySelector('.cbt__d'), x: +n.dataset.x, y: +n.dataset.y, fresh: n.dataset.new === '' ? null : +n.dataset.new, late: +n.dataset.late, back: 'back' in n.dataset, hop: -9 })));
  let at = 0, began = 0, held = false, scene;
  const go = (i) => { at = i; began = scene ? scene.t : 0; press(buttons, i); el.querySelectorAll('[data-a]').forEach((n) => n.toggleAttribute('data-on', +n.dataset.a === i)); };
  scene = timeline({ el, still: 0, frame(t) {
    if (!STILL && !held && t - began > STAY) go((at + 1) % ASKS.length);
    const u = STILL ? 9 : t - began, W = tub.clientWidth, phone = innerWidth < 820, from = phone ? 168 : tray.offsetLeft - tub.offsetLeft + tray.offsetWidth + 86, to = W - (phone ? 92 : 190);
    ponds[at].forEach((d, i) => {
      const k = d.fresh === null ? 1 : ease(clamp((u - d.fresh) / 1.3)), x = lerp(from - 150, lerp(from, to, (d.y > 0.9 && phone ? 17 : d.y > 0.9 && innerWidth < 1400 ? 27 : d.x - 55) / 29), k), up = d.fresh === null ? 0 : Math.sin(clamp((u - d.fresh) / 0.5) * Math.PI) * 60, hop = Math.sin(clamp((t - d.hop) / 0.5) * Math.PI) * 40;
      d.n.style.transform = `translate(${(x + Math.sin(t * 0.5 + i * 2) * 7).toFixed(1)}px, ${(d.y * 64 - up - hop).toFixed(1)}px)`; d.n.style.opacity = d.fresh === null || u > d.fresh ? 1 : 0; d.n.style.zIndex = Math.round(d.y * 10);
      d.body.style.transform = `translateY(${(Math.sin(t * 2.3 + i * 1.7) * 3).toFixed(1)}px) rotate(${(Math.sin(t * 1.9 + i) * 4 - up * 0.2).toFixed(1)}deg)${d.back ? ' scaleX(-1)' : ''}`;
      d.n.toggleAttribute('data-says', u > (d.fresh === null ? 0.5 + d.late : d.fresh + 1.2));
    });
    feet.forEach((f, i) => { f.style.transform = `rotate(${(Math.sin(t * 1.7 + i * 1.4) * 5).toFixed(1)}deg)`; }); me.style.transform = `translateY(${(Math.sin(t * 1.2) * 1.6).toFixed(1)}px)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  ponds.flat().forEach((d) => { d.body.onclick = () => { held = true; d.hop = scene.t; }; });
}
