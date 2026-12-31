// The app's own "Add an agent": goose is found in the public ACP Registry, you read who makes it and what it downloads, and only when you press
// Add agent do your computers fetch it, each for itself. The words are the app's (agentAddTranslations.ts); versions and files are the registry's.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, timeline, typed } from '../scene.js';
import { keys, line, speak } from './parts.js';
import { logo } from './registry-marks.js';

const LIST = [['cline', 'Cline', 'Cline Bot Inc. · 3.0.77 · npm package'], ['goose', 'goose', 'Block · 1.64.0 · Binary download'], ['junie', 'Junie', 'JetBrains · 4327.12.0 · Binary download'], ['vibe', 'Mistral Vibe', 'Mistral AI · 3.2.10 · Binary download']];
const KEYS = ['Find it', 'What you trust', 'On your computers'], AT = ['find', 'read', 'install'];
const LINES = ['<b>Search the ACP Registry.</b> Or start from a command of your own.', '<b>You read it before anything happens.</b> Who makes it, what it downloads and who checked it.', '<b>Each computer fetches it for itself.</b> Close this if you like. It goes on.'];
const item = (g, title, sub, right = '', attrs = '') => `<div class="adg__i"${attrs}>${icon(g, 18)}<span><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span>${right}</div>`;
const group = (title, text, rows) => `<div class="adg__g"><h4>${title}</h4>${text ? `<p>${text}</p>` : ''}${rows ? `<div>${rows}</div>` : ''}</div>`;

export const html = `<div class="adg" data-at="read"><div class="adg__w aui"><div class="adg__t"><span><b>Add an agent</b><small>From a registry, a Happier plugin, or your own command.</small></span><span class="adg__m" aria-hidden="true"><i data-on>${icon('search', 14)}Browse</i><i>${icon('terminal', 14)}From a command</i></span></div>
    <div class="adg__l"><p class="adg__q">${icon('search', 15)}<span>goose</span></p><h4>ACP Registry</h4><ul>${LIST.map(([id, name, facts]) => `<li data-l="${id}"${id === 'goose' ? ' data-on' : ''}>${logo(id, 20)}<span><b>${name}</b><small>${facts}</small></span></li>`).join('')}</ul><p class="adg__n">The ACP Registry checks that each agent starts and offers sign-in. It doesn’t review what an agent does. Nothing is downloaded until you add one.</p></div>
    <div class="adg__d"><div class="adg__h">${logo('goose', 30)}<span><b>goose</b><small>ACP Registry · Block · 1.64.0 · Apache-2.0</small></span></div>
      <div class="adg__read">${group('What you’re trusting', 'goose runs as a program on your machines, with your access to them. The ACP Registry checks that it starts and offers sign-in, not what it does.', item('shield', 'Checksum verified', 'Each machine checks its download before anything runs.'))}${group('What it installs', '', item('box', 'goose-aarch64-apple-darwin.tar.bz2', 'Into Happier’s own folder. Your terminal setup isn’t changed.'))}</div>
      <div class="adg__inst" hidden>${group('goose is in your agents.', 'It shows up for new sessions on a machine as soon as it’s installed there.', `${item('monitor', 'studio-mac', 'Downloaded and checked that it starts', `<em data-ok>${icon('check', 14)}Installed</em>`, ' data-c="0"')}${item('server', 'build-1', '<i class="adg__bar"><i></i></i>', '<em>Downloading</em>', ' data-c="1"')}${item('laptop', 'old-laptop', 'Installs when it’s back online.', '<em>Machine offline</em>', ' data-c="2"')}`)}</div>
      <div class="adg__f"><small>${icon('lock', 14)}Nothing runs until you start a session with it.</small><button type="button">Add agent</button></div></div></div>
  <div class="ag-f">${keys('Adding goose', KEYS, 1)}${line(LINES, 1)}</div></div>`;

/** Seconds: typed, found, read, added. */
const TYPE = 0.7, READ = 1.7, ADD = 5, END = 9.6;
export function mount(host) {
  const el = host.querySelector('.adg'), q = (s) => el.querySelector(s), typedIn = q('.adg__q span'), rows = [...el.querySelectorAll('.adg__l li')], install = q('.adg__inst'), read = q('.adg__read'), add = q('.adg__f button'), bar = q('.adg__bar i'), first = q('[data-c="0"] em'), second = q('[data-c="1"] em'), says = q('.ag-s > span'), buttons = [...el.querySelectorAll('.ag-k button')], OK = `${icon('check', 14)}Installed`;
  let now = 'read', s = 0, since = 9, held = false;
  const go = (at) => { if (now === at) return; now = at; since = STILL ? 9 : 0; el.dataset.at = at; install.hidden = at !== 'install'; read.hidden = at === 'install'; add.textContent = at === 'install' ? 'Open goose' : 'Add agent'; buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(AT[i] === at))); speak(says, LINES[AT.indexOf(at)], held); };
  const state = (node, done, waits) => { if ((node.dataset.ok !== undefined) === done) return; if (done) { node.dataset.ok = ''; node.innerHTML = OK; } else { delete node.dataset.ok; node.textContent = waits; } };
  function paint() {
    const word = now === 'find' ? clamp(since / TYPE) : 1; typed(typedIn, 'goose', word); rows.forEach((r) => r.toggleAttribute('data-off', word >= 1 && now === 'find' && r.dataset.l !== 'goose'));
    if (now === 'install') { state(first, since > 1.5, 'Checking that it starts'); bar.style.width = `${(clamp(since / 5) * 92).toFixed(1)}%`; state(second, since > 5.4 && !STILL, 'Downloading'); }
  }
  buttons.forEach((b, i) => { b.onclick = () => { held = true; if (now === AT[i]) since = 0; go(AT[i]); paint(); }; }); add.onclick = () => { held = true; go('install'); paint(); };
  if (!STILL) go('find');
  timeline({ el, frame(_, dt) {
    if (STILL) return; since += dt;
    if (!held) { s += dt; if (s > END) { s = 0; now = ''; } go(s < READ ? 'find' : s < ADD ? 'read' : 'install'); el.toggleAttribute('data-press', s > ADD - 0.3 && s < ADD); }
    paint();
  } });
}
