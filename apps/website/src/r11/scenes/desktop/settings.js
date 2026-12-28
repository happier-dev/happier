// Settings, Desktop app, Notch, as the app draws it, and the edge of a screen above it. Every row works: change one and the notch up
// there does it, in one line of words.
import { esc, faceMark } from './faces.js';
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { facts } from '../markup.js';

const BOTS = [['Deploy Bot', 'robot', 'daybreak', 'needsYou'], ['Pip', 'crab', 'orchid', 'working'], ['Juniper', 'ghost', 'moss', 'quiet'], ['Wren', 'beetle', 'sand', 'quiet']].map(([name, body, colour, activity]) => ({ name, body, colour, activity }));
/** Each setting: its values, and what each one means on the screen above. The first set of values is how the page starts. */
const SAYS = {
  show: { on: 'The notch is on, on this computer only.', off: 'No notch on this computer. Notifications still reach you.' },
  dock: { Top: 'Docked at the top, round the camera on a MacBook.', Left: 'A slim column on the left edge.', Right: 'A slim column on the right edge.', Floating: 'Floating: drag it anywhere on the display.' },
  display: { 'Built-in display': 'On the screen of the laptop itself.', 'Display with the Happier window': 'It follows the Happier window to its screen.', Automatic: 'The built-in display while it’s open, otherwise your primary display.' },
  idle: { Tip: 'A small tip until something needs you. Hover it to look.', Full: 'Always at full size, also when all is quiet.', Hidden: 'Nothing on screen until something needs you.' },
  top: { on: 'It stays visible over full-screen apps.', off: 'It stays out of the way of full-screen apps.' },
  bots: { 'When they need you': 'Only a Bot that needs you shows its face.', 'While working': 'Every Bot at work shows its face, and any that needs you.', Always: 'All your pinned Bots, all the time.' },
  press: { 'Show it in the notch': 'Press a Bot and the conversation opens in place.', 'Open in Happier': 'Press a Bot and it opens in a window of its own.' },
  rail: { on: 'Switch Bots from the top of a Bot’s window.', off: 'A Bot’s window shows its title instead.' },
};
const START = { show: 'on', dock: 'Top', display: 'Built-in display', idle: 'Tip', top: 'on', bots: 'When they need you', press: 'Show it in the notch', rail: 'on' };
/** How many of the faces each choice shows. */
const SHOWN = { 'When they need you': 1, 'While working': 2, Always: 4 };

const seg = (key, label) => `<span class="ed-seg dk-ns__seg" role="group" aria-label="${label}">${Object.keys(SAYS[key]).map((v) => `<button type="button" data-ns="${key}" data-v="${v}" aria-pressed="${START[key] === v}"${START[key] === v ? ' data-on' : ''}>${v}</button>`).join('')}</span>`;
const flip = (key, label) => `<button type="button" class="dk-ns__flip" role="switch" aria-checked="true" aria-label="${label}" data-ns="${key}"><span class="aui-switch" data-on><i></i></span></button>`;
const value = (key, label) => `<button type="button" class="dk-ns__v" data-ns="${key}" aria-label="${label}"><span class="aui-row__meta">${esc(START[key])}</span><span class="aui-row__chev">${icon('chevR', 14)}</span></button>`;
const row = (title, sub, right, wide = false) => `<li class="aui-row${wide ? ' dk-ns__row--wide' : ''}"><span class="aui-row__t"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span>${right}</li>`;

const FIRST = SAYS.idle.Tip;
const panel = `<div class="aui dk-ns" role="group" aria-label="Settings, Desktop app, Notch"><div class="aui-body">
  <div class="aui-group"><p class="aui-group__t">Notch</p><p class="aui-group__d">How the notch looks on this computer.</p><ul class="aui-group__sheet">
    ${row('Show the notch', '', flip('show', 'Show the notch'))}
    ${row('Dock', '', seg('dock', 'Dock'), true)}
    ${row('Display', '', value('display', 'Display'))}
    ${row('When idle', 'A small tip until something needs you', seg('idle', 'When idle'), true)}
    ${row('Keep on top of full-screen apps', '', flip('top', 'Keep on top of full-screen apps'))}
  </ul></div>
  <div class="aui-group"><p class="aui-group__t">Bots</p><ul class="aui-group__sheet">
    ${row('Show Bots', 'A Bot that needs you always appears', value('bots', 'Show Bots'), true)}
    ${row('When I press a conversation', '', value('press', 'When I press a conversation'), true)}
    ${row('Bot rail in Session windows', '', flip('rail', 'Bot rail in Session windows'))}
  </ul></div>
</div></div>`;

export const html = `<article id="notch-yours" class="ns">
  <div class="ns__t"><h3>Dock it where you look. Hide it when nothing needs you.</h3>
    <p>On a MacBook the notch wraps the camera. On any other screen, on Windows and Linux too, dock it at the top, on the left or right edge, or let it float. When nothing needs you it rests as a small tip, grows when you hover, and opens on a click.</p></div>
  <div class="ns__p"><div class="ns__s" data-dock="Top" data-idle="Tip" data-show="on" aria-hidden="true"><i class="ns__w"></i><div class="ns__is"><span>${BOTS.map((b) => faceMark(b, 20)).join('')}</span></div></div>
    <p class="ns__say ed-reserve"><span aria-live="polite">${FIRST}</span>${reserveHTML(Object.values(SAYS).flatMap((s) => Object.values(s)))}</p>
    ${panel}</div>
  ${facts([['Pick its screen.', 'The built-in display, or the one you work on.'], ['Choose which Bots show.', 'When they need you, while they work, or always.'], ['Glass that follows your theme.', 'The desktop blurs behind it on macOS.'], ['The same words everywhere.', 'It follows the privacy, mute and quiet-hours choices of your Home, like every other notification.']])}
</article>`;

export function mount(host) {
  const el = host.querySelector('.ns'), screen = el.querySelector('.ns__s'), faces = [...el.querySelectorAll('.ns__is .dk-face')], says = el.querySelector('.ns__say span'), now = { ...START };
  const show = (key) => {
    for (const k of ['dock', 'idle', 'show']) screen.dataset[k] = now[k];
    faces.forEach((f, i) => { f.hidden = i >= SHOWN[now.bots]; });
    // At rest a tip is all there is; choosing which Bots show brings them out so you can see the choice.
    screen.toggleAttribute('data-awake', key === 'bots'); says.textContent = SAYS[key][now[key]];
  };
  el.querySelectorAll('[data-ns]').forEach((b) => { b.onclick = () => {
    const key = b.dataset.ns;
    if (b.dataset.v) { now[key] = b.dataset.v; el.querySelectorAll(`[data-ns="${key}"]`).forEach((x) => { const on = x === b; x.setAttribute('aria-pressed', String(on)); x.toggleAttribute('data-on', on); }); }
    else if (b.getAttribute('role') === 'switch') { now[key] = now[key] === 'on' ? 'off' : 'on'; b.setAttribute('aria-checked', String(now[key] === 'on')); b.firstElementChild.toggleAttribute('data-on', now[key] === 'on'); }
    else { const all = Object.keys(SAYS[key]); now[key] = all[(all.indexOf(now[key]) + 1) % all.length]; b.firstElementChild.textContent = now[key]; }
    show(key);
  }; });
  faces.forEach((f, i) => { f.hidden = i >= 1; });
}
