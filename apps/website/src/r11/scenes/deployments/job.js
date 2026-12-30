// The whole job as six lists of chores that tick themselves off. Press one, and it shows how that part gets done.
import { STILL, timeline } from '../scene.js';
import { SCREENS } from './job-parts.js';

const PARTS = [
  { id: 'domains', icon: 'browser', label: 'Domains', chores: ['HTTPS certificates', 'DNS checks', 'Redirects', 'Path routing', 'Password protection', 'Wildcards'],
    title: 'Your own address, with HTTPS set up for you', text: 'Add your own domain and Happier sets up HTTPS: Caddy on your server when ports 80 and 443 are open, or a Cloudflare Tunnel with no open ports at all.', more: 'Custom domains need a Linux server.' },
  { id: 'secrets', icon: 'key', label: 'Secrets', chores: ['Build secrets', 'Runtime secrets', 'Migration secrets', 'Sealed per machine', 'Reveals recorded'],
    title: 'Secrets your agents never read', text: 'Choose which saved secrets an app gets at build time, at runtime, or both. Agents see each secret’s name, never its value.', more: 'Only people can reveal or copy a value in the app, and every reveal is recorded on the device.' },
  { id: 'databases', icon: 'database', label: 'Backups', chores: ['A database', 'Nightly backups', 'Encryption', 'Checks', 'Restores', 'Volume backups'],
    title: 'Databases with backups you can restore', text: 'Deploy PostgreSQL, MySQL, MariaDB, MongoDB or Redis on your server, or link Neon, Supabase (pooled + direct URLs) or Railway.', more: 'PostgreSQL restores in two phases, MySQL and MariaDB into a new private database. Happier Backup Vault leaves the password on your Machine and gives you a recovery phrase. People with access see the schedule an Environment manager sets.' },
  { id: 'telemetry', icon: 'pulse', label: 'Telemetry', chores: ['Traces', 'Logs', 'Metrics', 'Errors', 'Key flow checks', 'AI costs'],
    title: 'See how it behaves after a deploy', text: 'An opt-in OpenTelemetry collector on Linux with Docker catches traces, logs, HTTP, heap and GC metrics, exceptions, marked Regressed when they return, Canary Key Flow checks and App LLM spend.', more: 'For search, <a href="/features/growth">Growth</a> crawls the site and flags new <code>noindex</code> tags, 404s and broken canonicals. Every receipt also feeds <a href="/features/insights#deploy-impact">Insights deploy comparisons</a> and <a href="/features/growth#deploy-crawls">Growth SEO crawls</a>. See <a href="/features/telemetry">Telemetry</a> and <a href="/features/monitoring#otlp-collector">Monitoring</a>.' },
  { id: 'prepare', icon: 'file', label: 'First setup', chores: ['Dockerfile', 'Compose file', 'Health check', 'List of variables', 'Pull request'],
    title: 'No Dockerfile yet? An agent writes it', text: 'Point Claude Code, Codex or Antigravity at a repository with no deploy setup. It writes the Dockerfile, a compose file, a health check and the list of variables the app reads.', more: 'Then it opens a pull request. Nothing deploys until you merge it.' },
  { id: 'logs', icon: 'terminal', label: 'Logs and history', chores: ['Release history', 'Live logs', 'Who deployed', 'One-step rollback', 'Failed deploys'],
    title: 'Every release, its logs, and Investigate', text: 'Every deploy is kept with its commit, who started it, how long it took and its logs. Follow live logs, and return to any kept release in one step.', more: 'Press Investigate on a failed deploy to open an agent session with the failure already attached.' },
];

export const html = `<div class="jb"><div class="jb__l" role="group" aria-label="The parts of the job">${PARTS.map((p, i) => `<div class="jb__c"${i ? '' : ' data-on'}><button type="button" aria-pressed="${!i}" aria-controls="job-${p.id}"><canvas data-dot-icon="${p.icon}" data-size="22" aria-hidden="true"></canvas>${p.label}</button><ul>${p.chores.map((c) => `<li data-ok>${c}</li>`).join('')}</ul></div>`).join('')}</div>
  <div class="jb__s">${PARTS.map((p, i) => `<div class="jb__p" id="job-${p.id}"${i ? ' inert' : ' data-on'}><div class="jb__w"><h3>${p.title}</h3><p>${p.text}</p><p class="jb__q">${p.more}</p></div><div class="jb__d card">${SCREENS[p.id].html}</div></div>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.jb'), lists = [...el.querySelectorAll('.jb__c')], panels = [...el.querySelectorAll('.jb__p')], screens = PARTS.map((p, i) => SCREENS[p.id].mount(panels[i].querySelector('.jb__d')));
  // When a list starts ticking, and how fast: one after the other on the way in, a little slower for the one you press.
  const ticks = PARTS.map((_, i) => ({ from: 0.4 + i * 0.4, step: 0.07 })); let part = 0, since = 0;
  screens.forEach((s) => s.start());
  const scene = timeline({ el, still: 60, frame(t) {
    lists.forEach((list, i) => [...list.lastElementChild.children].forEach((li, n) => li.toggleAttribute('data-ok', t > ticks[i].from + n * ticks[i].step)));
    screens[part].frame(t - since, STILL);
  } });
  lists.forEach((list, i) => { list.firstElementChild.onclick = () => {
    part = i; since = scene.t; ticks[i] = STILL ? ticks[i] : { from: scene.t + 0.05, step: 0.11 };
    lists.forEach((l, k) => { l.toggleAttribute('data-on', k === i); l.firstElementChild.setAttribute('aria-pressed', String(k === i)); }); panels.forEach((p, k) => { p.toggleAttribute('data-on', k === i); p.inert = k !== i; });
    const strip = list.parentElement, at = list.getBoundingClientRect(); strip.scrollBy?.({ left: at.left + at.width / 2 - innerWidth / 2, behavior: STILL ? 'auto' : 'smooth' }); // on narrow screens the lists are a strip
    screens[i].start(); scene.redraw();
  }; });
  if (STILL) el.addEventListener('click', () => scene.redraw());
}
