// From empty to production-ready, as stairs across the screen. The server climbs, and every step leaves something on it; at the top it
// becomes the pattern for the next ones.
import { STILL, timeline } from '../scene.js';
import { keysHTML, steps, wordsHTML } from './steps.js';

const STOPS = [
  { icon: 'server', label: 'Create', says: 'Created', title: 'Ask for a server, or create one yourself', href: ['#create', 'A server from one sentence'],
    text: 'Tell an agent what you need, or pick a size and region yourself. Hetzner and DigitalOcean servers show their size, location and monthly price before anything exists. Already have one? Enroll any Linux server over SSH once.',
    points: ['Hetzner, DigitalOcean or any Linux server over SSH', 'Price and location before you approve', 'Start from a preset, like the last server you set up'] },
  { icon: 'lock', label: 'Secure and install', says: 'Locked and filled', title: 'Harden it and install what it needs', href: ['#secure', 'The doors, and the grade'],
    text: 'Pick checked recipes: SSH hardening, fail2ban, a firewall, automatic security updates and audit logging, then Docker, Caddy, Tailscale or a Cloudflare tunnel. Happier checks the server first and shows every package, file, port and command before anything changes.',
    points: ['Key sign-in only, root login off', 'A firewall that keeps only the ports you choose open', 'Warns you when a change would break something already running', 'A security grade from A to F, each fix one review away'] },
  { icon: 'pulse', label: 'Watch', says: 'All healthy', title: 'Watch every server from your phone', href: ['#watching', 'Every server at once'],
    text: 'Health checks, services, CPU, memory and disk in one place. An outage becomes one Inbox item, and Guard can stop idle work before a server runs out of memory.',
    points: ['Health checks with 30 days of history', 'Logs with secrets removed before an agent reads them', 'Guard: opt-in protection under memory pressure'] },
  { icon: 'cube', label: 'Keep updated', says: 'Up to date', title: 'Keep it up to date without surprises', href: ['#updates', 'Update them all'],
    text: 'Each update says what it installs and what restarts before it runs. Hold a package so updates skip it, and update Happier on every machine while your apps keep serving. Happier never restarts a server on its own.',
    points: ['Security updates shown before they install', 'Hold a package until you release it', 'Update every machine from one screen'] },
  { icon: 'bookmark', label: 'Reuse', says: 'And the next ones', title: 'Save it as a preset for the next one', href: ['#ops', 'Presets'],
    text: 'Save the whole setup as a preset: the size, the recipes and your apps. Use it for the next server, or share it with your team so members create the same server without ever seeing your cloud keys.',
    points: ['One preset: creation, recipes and apps', 'Shared with your team, keys stay with you', 'Review what Use, Stop using and Update would change'] },
];
const RACK = `<svg viewBox="0 0 64 92" aria-hidden="true"><rect class="o" x="1" y="1" width="62" height="90" rx="8"/>${[0, 1, 2, 3].map((i) => `<g class="r r${i}"><rect x="8" y="${10 + i * 19}" width="48" height="14" rx="3.5"/><circle cx="16" cy="${17 + i * 19}" r="2"/><circle cx="23" cy="${17 + i * 19}" r="2"/></g>`).join('')}</svg>`;

export const html = `<div class="up" data-at="0"><div class="up__s">${keysHTML(STOPS, 'From a new server to production-ready', (s) => `<canvas data-dot-icon="${s.icon}" data-size="26" aria-hidden="true"></canvas><span>${s.label}</span>`)}
  <div class="up__m" aria-hidden="true"><b>${STOPS[0].says}</b><span class="up__b">${RACK}<i class="lock"></i><svg class="beat" viewBox="0 0 64 18"><path pathLength="1" d="M0 10h18l4-8 7 14 5-9 3 3h27"/></svg><i class="tag">0.3.4</i></span><span class="up__c">${RACK}${RACK}${RACK}</span></div></div>
  ${wordsHTML(STOPS.map((s) => ({ ...s, text: `${s.text} <a href="${s.href[0]}">${s.href[1]}</a>` })))}</div>`;

export function mount(host) {
  const el = host.querySelector('.up'), says = el.querySelector('.up__m b');
  const walk = steps({ el, every: 6.5, show(i) { el.dataset.at = i; el.style.setProperty('--at', i); says.textContent = STOPS[i].says; el.querySelector('.up__b').getAnimations?.().forEach((a) => a.cancel()); if (!STILL) el.querySelector('.up__b').animate?.([{ transform: 'none' }, { transform: 'translateY(-34px) rotate(3deg)', offset: 0.45 }, { transform: 'none' }], { duration: 760, easing: 'cubic-bezier(.4, 0, .3, 1)' }); } });
  timeline({ el, frame(t, dt) { if (!STILL) walk.tick(dt); } });
}
