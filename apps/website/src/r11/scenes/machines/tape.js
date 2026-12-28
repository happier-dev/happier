// The session as a tape, printed without a break and as wide as the screen. The computer under the printer changes: the laptop goes to
// sleep, the server takes over, and the next message comes out as if nothing had happened. Files go along if you want.
import { mark } from '../markup.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';

const HOSTS = {
  mac: { name: 'MacBook Pro', sub: 'Your laptop', path: '~/code/storefront' },
  vps: { name: 'Hetzner CX42', sub: 'Always-on server', path: '/srv/code/storefront' },
};
const BRANCH = 'fix/login-redirect', MESSAGES = 142, SPEED = 62, FILES = 3, T = STILL ? { prep: 0.01, move: 0.01 } : { prep: 1.1, move: 1.9 };
/** What comes out of the printer, again and again; the first ones are on the page before a script runs. */
const LINES = [
  ['you', 'You', 'After signing in with GitHub I land back on <code>/login</code>.'], ['say', 'Claude', 'Found it: the callback drops the return path. Patching <code>redirect.ts</code>, then I’ll run the end-to-end suite.'],
  ['tool', 'Edit', '<code>src/auth/redirect.ts</code>'], ['tool', 'Run', '<code>pnpm e2e --project=chromium</code>'], ['say', 'Claude', 'The first 12 pass. Sign-in now returns to the cart.'], ['tool', 'Read', '<code>src/auth/callback.ts</code>'],
  ['say', 'Claude', 'One more place does the same. Fixing it with a small helper.'], ['tool', 'Edit', '<code>src/auth/callback.ts</code>'], ['tool', 'Run', '<code>pnpm e2e --project=firefox</code>'], ['say', 'Claude', 'All green there too. Writing a test that would have caught this.'],
  ['tool', 'Edit', '<code>tests/login.spec.ts</code>'], ['tool', 'Run', '<code>pnpm test login</code>'], ['say', 'Claude', 'The new test fails without the fix and passes with it.'],
];
const itemHTML = ([kind, who, text]) => `<span>${who === 'Claude' ? mark('claude') : ''}${who}</span><p>${text}</p>`;
const moved = (to) => ['moved', 'Session', `Moved to ${HOSTS[to].name} · all ${MESSAGES} messages kept`];
const DISKS = ['3 uncommitted changes', 'Left as it was', 'Empty folder', 'Checking the folder', 'Copying 3 changed files', 'Left exactly as it is', `${BRANCH} · checked out`];
const DRAWN = {
  mac: '<rect class="c1" x="0" y="122" width="200" height="12" rx="6"/><g class="tp__lid"><rect class="c2" x="16" y="6" width="168" height="116" rx="9"/><rect class="c3" x="23" y="13" width="154" height="102" rx="4"/><rect class="w" x="38" y="32" width="66" height="6" rx="3"/><rect class="w2" x="38" y="48" width="104" height="6" rx="3"/><rect class="w2" x="38" y="64" width="80" height="6" rx="3"/><rect class="w" x="38" y="80" width="48" height="6" rx="3"/></g>',
  vps: Array.from({ length: 3 }, (_, i) => `<rect class="c2" x="10" y="${6 + i * 44}" width="180" height="38" rx="7"/><rect class="c3" x="84" y="${16 + i * 44}" width="92" height="18" rx="4"/><rect class="w" x="92" y="${22 + i * 44}" width="${[58, 34, 70][i]}" height="6" rx="3"/><circle class="c1" cx="28" cy="${25 + i * 44}" r="4"/><circle class="w" cx="28" cy="${25 + i * 44}" r="4"/><circle class="c1" cx="42" cy="${25 + i * 44}" r="4"/>`).join(''),
};
const hostHTML = (id, i) => { const h = HOSTS[id], now = id === 'vps'; return `<div class="tp__c" style="--i:${i}" data-host="${id}"${now ? ' data-on' : ' data-rest'}><svg viewBox="0 0 200 138" aria-hidden="true">${DRAWN[id]}</svg><p class="tp__i"><b>${h.name}</b><span>${h.sub}</span><em data-tone="${now ? 'live' : ''}">${now ? 'Running' : 'Lid can close'}</em><code>${h.path}</code><span class="ed-reserve"><span class="tp__d">${now ? DISKS[0] : DISKS[1]}</span>${reserveHTML(DISKS)}</span></p></div>`; };

export const html = `<div class="tp" data-phase="ready"><p class="tp__h">${mark('claude')}<b>Fix the login redirect loop</b><span>Claude Code · storefront</span></p><p class="tp__w">Live session on ${HOSTS.vps.name}</p>
  <div class="tp__b" aria-hidden="true"><div class="tp__m"><ol class="tp__s">${[...LINES.slice(0, 5), moved('vps'), LINES[5]].map((l) => `<li data-k="${l[0]}">${itemHTML(l)}</li>`).join('')}</ol></div><i class="tp__o"></i></div>
  <div class="tp__r">${hostHTML('mac', 0)}${hostHTML('vps', 1)}${Array.from({ length: FILES }, () => '<i class="tp__f"></i>').join('')}</div>
  <div class="tp__x"><ol class="tp__t"><li data-state="done">Preparing the cloud box</li><li data-state="done">Moving the live session</li><li data-state="done">Running there · lid can close</li></ol>
    <fieldset><legend>Your files</legend><label><input type="radio" name="ho-files" value="copy" checked><span><b>Copy my files over</b><small>Uncommitted changes included</small></span></label><label><input type="radio" name="ho-files" value="leave"><span><b>Leave my files</b><small>The branch is already checked out there</small></span></label></fieldset>
    <p class="tp__a"><button type="button" class="go">Hand back to ${HOSTS.mac.name}</button><button type="button">Replay</button></p><p class="tp__e" role="status" aria-live="polite">Running on ${HOSTS.vps.name}. Same session ID, all ${MESSAGES} messages, and your 3 uncommitted changes. Close the lid; the agent keeps going.</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.tp'), strip = el.querySelector('.tp__s'), where = el.querySelector('.tp__w'), files = [...el.querySelectorAll('.tp__f')], steps = [...el.querySelectorAll('.tp__t li')], [go, replay] = el.querySelectorAll('.tp__a button'), read = el.querySelector('.tp__e'), inputs = [...el.querySelectorAll('input')];
  const box = Object.fromEntries(['mac', 'vps'].map((id) => { const node = el.querySelector(`[data-host="${id}"]`); return [id, { node, pill: node.querySelector('em'), disk: node.querySelector('.tp__d') }]; }));
  let from = 'mac', to = 'vps', phase = '', at = STILL ? -99 : Infinity, hidden = 0, line = 6, said = false, seen = false;
  const copying = () => inputs[0].checked;
  /** The tape hangs on its right end. A new line starts hidden behind the printer and is pushed out. */
  const print = (l) => { const li = document.createElement('li'); li.dataset.k = l[0]; li.innerHTML = itemHTML(l); strip.append(li); hidden += li.offsetWidth; while (strip.childElementCount > 16) strip.firstElementChild.remove(); };
  function show(next) {
    if (phase === next) return; phase = next; el.dataset.phase = next; const on = next === 'ready' ? to : from, copy = copying(), name = HOSTS[to].name;
    el.style.setProperty('--ho-p', (next === 'move' || next === 'ready' ? to : from) === 'vps' ? 1 : 0);
    const left = from === 'mac' ? 'Lid can close' : 'Idle', tone = (id, text, value) => { set(box[id].pill, text); box[id].pill.dataset.tone = value; };
    tone(from, { idle: 'Running', prep: 'Running', move: 'Handing off', ready: left }[next], { idle: 'live', prep: 'live', move: 'busy', ready: '' }[next]); tone(to, { idle: 'Ready', prep: 'Preparing', move: 'Receiving', ready: 'Running' }[next], { idle: '', prep: 'busy', move: 'busy', ready: 'live' }[next]);
    set(box[from].disk, !copy ? DISKS[5] : next === 'ready' ? DISKS[1] : DISKS[0]); set(box[to].disk, !copy ? DISKS[6] : { idle: DISKS[2], prep: DISKS[3], move: DISKS[4], ready: DISKS[0] }[next]);
    for (const id of ['mac', 'vps']) { box[id].node.toggleAttribute('data-on', id === on); box[id].node.toggleAttribute('data-rest', id === 'mac' && id !== on && next === 'ready'); }
    set(where, next === 'move' ? `Moving to ${name}` : `Live session on ${HOSTS[on].name}`); const k = ['prep', 'move', 'ready'].indexOf(next); steps.forEach((s, i) => { s.dataset.state = next === 'ready' || i < k ? 'done' : i === k ? 'on' : ''; });
    set(read, { idle: `Claude Code is working on your ${HOSTS[from].name}. Hand it off, then close the lid.`, prep: `Getting ${name} ready…`, move: `Moving the live session to ${name}…`, ready: to === 'vps' ? `Running on ${name}. Same session ID, all ${MESSAGES} messages${copy ? ', and your 3 uncommitted changes' : ''}. Close the lid; the agent keeps going.` : `Back on your ${name}. Same session ID, all ${MESSAGES} messages.` }[next]);
    go.disabled = next === 'prep' || next === 'move'; const aim = next === 'ready' ? from : to; set(go, go.disabled ? `Moving to ${name}…` : aim === 'mac' ? `Hand back to ${HOSTS.mac.name}` : `Hand off to ${HOSTS.vps.name}`);
  }
  const scene = timeline({ el, still: 60, frame(t, dt) {
    if (!seen && !STILL) { seen = true; strip.querySelector('[data-k="moved"]').remove(); at = t + 2.6; }
    const v = t - at; show(v < 0 ? 'idle' : v < T.prep ? 'prep' : v < T.prep + T.move ? 'move' : 'ready');
    if (phase === 'ready' && !said) { said = true; if (!STILL) print(moved(to)); }
    if (!STILL) { hidden -= dt * SPEED * (phase === 'move' ? 0.55 : 1); while (hidden <= 0) { print(LINES[line % LINES.length]); line += 1; } strip.style.transform = `translateX(${hidden.toFixed(1)}px)`; }
    files.forEach((f, i) => { const u = clamp((v - T.prep - 0.15 - i * 0.22) / 1.05), side = to === 'vps' ? -1 : 1; if (!copying() || u <= 0 || u >= 1) { if (f.style.opacity !== '0') f.style.opacity = 0; return; } f.style.opacity = Math.min(1, u * 6, (1 - u) * 6); f.style.transform = `translate(${(-11 + side * gapOf() * (1 - ease(u)) * 0.9).toFixed(1)}px, ${(-Math.sin(Math.PI * u) * 84).toFixed(1)}px) rotate(${((u - 0.5) * 16).toFixed(1)}deg)`; });
  } });
  function gapOf() { return box.vps.node.offsetLeft - box.mac.node.offsetLeft; }
  const start = (id) => { from = id; to = id === 'mac' ? 'vps' : 'mac'; said = false; phase = ''; el.toggleAttribute('data-snap', true); show('idle'); void el.offsetWidth; el.removeAttribute('data-snap'); at = STILL ? -99 : scene.t + 0.6; scene.redraw(); };
  go.onclick = () => { const id = phase === 'ready' ? to : from; from = id; to = id === 'mac' ? 'vps' : 'mac'; said = false; at = STILL ? -99 : scene.t; if (STILL) phase = ''; scene.redraw(); };
  replay.onclick = () => start(from); inputs.forEach((i) => { i.onchange = () => (phase === 'idle' ? (phase = '', show('idle')) : start(from)); });
}
