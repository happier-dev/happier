// The session as a tape, printed without a break and as wide as the screen. The computer under the printer changes: your uncommitted files
// fly over, the laptop goes to sleep, the server takes over, and the next message comes out as if nothing had happened.
import { mark } from '../markup.js';
import { STILL, ease, lerp, set, timeline } from '../scene.js';

const HOSTS = { mac: { name: 'MacBook Pro', path: '~/code/storefront', gone: 'Lid can close' }, vps: { name: 'Hetzner CX42', path: '/srv/code/storefront', gone: 'Ready' } };
const MESSAGES = 142, SPEED = 62, FILES = 3, T = STILL ? { prep: 0.01, move: 0.01 } : { prep: 1.1, move: 1.9 };
const SAYS = {
  idle: { mac: 'Halfway through, and you have to leave.' }, prep: { vps: 'Preparing the cloud box.', mac: 'Waking your MacBook Pro.' }, move: { vps: 'Moving the live session, and your 3 uncommitted changes.', mac: 'Moving the live session back.' },
  ready: { vps: `Running there. Same session ID, all ${MESSAGES} messages, your 3 uncommitted changes.`, mac: `Back on your MacBook Pro. Same session ID, all ${MESSAGES} messages.` },
};
const ASKS = { vps: 'Hand it off to the server', mac: 'Hand it back to the laptop' };
/** What comes out of the printer, again and again; the first ones are on the page before a script runs. */
const LINES = [
  ['you', 'You', 'After signing in with GitHub I land back on <code>/login</code>.'], ['say', 'Claude', 'Found it: the callback drops the return path. Patching <code>redirect.ts</code>, then I’ll run the end-to-end suite.'],
  ['tool', 'Edit', '<code>src/auth/redirect.ts</code>'], ['tool', 'Run', '<code>pnpm e2e --project=chromium</code>'], ['say', 'Claude', 'The first 12 pass. Sign-in now returns to the cart.'], ['tool', 'Read', '<code>src/auth/callback.ts</code>'],
  ['say', 'Claude', 'One more place does the same. Fixing it with a small helper.'], ['tool', 'Edit', '<code>src/auth/callback.ts</code>'], ['tool', 'Run', '<code>pnpm e2e --project=firefox</code>'], ['say', 'Claude', 'All green there too. Writing a test that would have caught this.'],
  ['tool', 'Edit', '<code>tests/login.spec.ts</code>'], ['tool', 'Run', '<code>pnpm test login</code>'], ['say', 'Claude', 'The new test fails without the fix and passes with it.'],
];
const itemHTML = ([kind, who, text]) => `<span>${who === 'Claude' ? mark('claude') : ''}${who}</span><p>${text}</p>`;
const moved = (to) => ['moved', 'Session', `Moved to ${HOSTS[to].name} · all ${MESSAGES} messages kept`];
const DRAWN = {
  mac: '<rect class="c1" x="0" y="122" width="200" height="12" rx="6"/><g class="tp__lid"><rect class="c2" x="16" y="6" width="168" height="116" rx="9"/><rect class="c3" x="23" y="13" width="154" height="102" rx="4"/><rect class="w" x="38" y="32" width="66" height="6" rx="3"/><rect class="w2" x="38" y="48" width="104" height="6" rx="3"/><rect class="w2" x="38" y="64" width="80" height="6" rx="3"/><rect class="w" x="38" y="80" width="48" height="6" rx="3"/></g>',
  vps: Array.from({ length: 3 }, (_, i) => `<rect class="c2" x="10" y="${6 + i * 44}" width="180" height="38" rx="7"/><rect class="c3" x="84" y="${16 + i * 44}" width="92" height="18" rx="4"/><rect class="w" x="92" y="${22 + i * 44}" width="${[58, 34, 70][i]}" height="6" rx="3"/><circle class="c1" cx="28" cy="${25 + i * 44}" r="4"/><circle class="w" cx="28" cy="${25 + i * 44}" r="4"/><circle class="c1" cx="42" cy="${25 + i * 44}" r="4"/>`).join(''),
};
const hostHTML = (id, i) => { const h = HOSTS[id], on = id === 'vps'; return `<div class="tp__c" style="--i:${i}" data-host="${id}"${on ? ' data-on' : ' data-rest'}><svg viewBox="0 0 200 138" aria-hidden="true">${DRAWN[id]}</svg><p class="tp__i"><b>${h.name}</b><em${on ? ' data-tone="live"' : ''}>${on ? 'Running' : h.gone}</em><code>${h.path}</code></p></div>`; };

export const html = `<div class="tp" data-phase="ready"><p class="tp__h">${mark('claude')}<b>Fix the login redirect loop</b><span>Claude Code · storefront</span></p>
  <div class="tp__b" aria-hidden="true"><div class="tp__m"><ol class="tp__s">${[...LINES.slice(0, 5), moved('vps'), LINES[5]].map((l) => `<li data-k="${l[0]}">${itemHTML(l)}</li>`).join('')}</ol></div><i class="tp__o"></i></div>
  <div class="tp__r">${hostHTML('mac', 0)}${hostHTML('vps', 1)}${Array.from({ length: FILES }, () => '<i class="tp__f"></i>').join('')}</div>
  <div class="tp__x"><button type="button" class="go">${ASKS.mac}</button><p role="status">${SAYS.ready.vps}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.tp'), strip = el.querySelector('.tp__s'), files = [...el.querySelectorAll('.tp__f')], go = el.querySelector('.tp__x button'), say = el.querySelector('.tp__x p');
  const node = Object.fromEntries(['mac', 'vps'].map((id) => [id, el.querySelector(`[data-host="${id}"]`)]));
  let from = 'mac', to = 'vps', phase = '', at = STILL ? -99 : Infinity, hidden = 0, line = 6, said = false, seen = false, gap = 0;
  /** The tape hangs on its right end. A new line starts hidden behind the printer and is pushed out. */
  const print = (l) => { const li = document.createElement('li'); li.dataset.k = l[0]; li.innerHTML = itemHTML(l); strip.append(li); hidden += li.offsetWidth; while (strip.childElementCount > 16) strip.firstElementChild.remove(); };
  function show(next) {
    if (phase === next) return; phase = next; el.dataset.phase = next; const on = next === 'ready' ? to : from;
    for (const id of ['mac', 'vps']) {
      const pill = node[id].querySelector('em'), busy = next === 'move' || (next === 'prep' && id === to); node[id].toggleAttribute('data-on', id === on); node[id].toggleAttribute('data-rest', id === 'mac' && id !== on && next !== 'move' && next !== 'prep');
      set(pill, next === 'move' ? (id === from ? 'Handing off' : 'Receiving') : next === 'prep' && id === to ? 'Preparing' : id === on ? 'Running' : HOSTS[id].gone); pill.dataset.tone = busy ? 'busy' : id === on ? 'live' : '';
    }
    set(say, SAYS[next][next === 'idle' ? from : to]); go.disabled = next === 'prep' || next === 'move'; set(go, ASKS[next === 'ready' ? from : to]);
  }
  /** Where the files stand: beside the computer that has them, on the side of the other one. */
  const rest = (id, i, under) => ((id === 'vps') - under) * gap + (id === 'mac' ? 112 + i * 14 : -134 - i * 14);
  const scene = timeline({ el, still: 60, frame(t, dt) {
    if (!seen && !STILL) { seen = true; strip.querySelector('[data-k="moved"]').remove(); at = t + 3; }
    const v = t - at; show(v < 0 ? 'idle' : v < T.prep ? 'prep' : v < T.prep + T.move ? 'move' : 'ready');
    if (phase === 'ready' && !said) { said = true; if (!STILL) print(moved(to)); }
    if (!STILL) { hidden -= dt * SPEED * (phase === 'move' ? 0.55 : 1); while (hidden <= 0) { print(LINES[line % LINES.length]); line += 1; } strip.style.transform = `translateX(${hidden.toFixed(1)}px)`; }
    if (!dt) gap = node.vps.offsetLeft - node.mac.offsetLeft;
    // `under` says which computer stands under the printer: 0 the laptop, 1 the server.
    const over = ease((v - T.prep) / 1.2), under = to === 'vps' ? over : 1 - over; if (el.under !== under) { el.under = under; el.style.setProperty('--ho-p', under.toFixed(4)); }
    files.forEach((f, i) => { const u = ease((v - T.prep - 0.15 - i * 0.22) / 1.05), x = lerp(rest(from, i, under), rest(to, i, under), u), key = `translate(${x.toFixed(1)}px, ${(-Math.sin(Math.PI * u) * 96).toFixed(1)}px) rotate(${(Math.sin(Math.PI * 2 * u) * 12).toFixed(1)}deg)`; if (f.at !== key) { f.at = key; f.style.transform = key; } });
  } });
  go.onclick = () => { if (phase === 'ready') [from, to] = [to, from]; said = false; at = STILL ? -99 : scene.t; if (STILL) phase = ''; scene.redraw(); };
}
