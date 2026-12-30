// One jumper for everybody. For one it has one neck; for a team it is knitted wider and more heads come out; for a whole company it goes
// from edge to edge, with people and computers in it as far as you can see. The knitting never changes, only its size.
import { STILL, press, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { device, keys } from './parts.js';

const SIZES = [
  { name: 'For one', heads: 1, title: 'Personal Home', badge: 'One machine · SQLite', text: 'Everything on one machine with no outside services. Your devices connect through an encrypted tunnel, so no ports need to be opened.', run: 'happier home create --ssh user@my-vps', facts: [['Database', 'SQLite, built in'], ['Open ports', 'None'], ['Stored data', 'Unencrypted on disk, so search works locally'], ['Backups', 'One command']] },
  { name: 'For the team', heads: 7, title: 'Team Server', badge: 'Docker · PostgreSQL', text: 'One container with the web app built in, backed by your PostgreSQL and S3-compatible storage.', run: 'docker run -d --name happier -e HAPPIER_SERVER_FLAVOR=full -e HAPPIER_DB_PROVIDER=postgres -e DATABASE_URL=postgres://... happierdev/relay-server:stable', facts: [['Database', 'PostgreSQL (MySQL from source)'], ['Files', 'S3, MinIO, or local disk'], ['Runs as', 'Non-root user'], ['Sign-in', 'GitHub, OIDC, WorkOS, certificates']] },
  { name: 'For everyone', heads: 27, title: 'Scaled Cluster', badge: 'Kubernetes · Redis', text: 'Separate API and worker replicas share live traffic through Redis, deployed with plain Kubernetes manifests.', run: 'kubectl apply -f apps/server/deploy/config.yaml -f apps/server/deploy/migrate.yaml -f apps/server/deploy/server.yaml', facts: [['Measured', '6,000 machines on 2 API + 2 workers'], ['Migrations', 'Run as their own job before deploy'], ['Packaging', 'Plain manifests, no Helm needed'], ['Storage on AWS', 'IAM roles, no static keys']] },
];
const MANY = SIZES[2].heads, MID = (MANY - 1) / 2, NAMED = { 0: 'maya', [-1]: 'ben', 2: 'priya', [-3]: 'jules' };
/** A computer has a neck too. */
const computer = (k) => `<svg class="pp" viewBox="0 0 120 132" aria-hidden="true"><path d="M52 70h16v30H52z" fill="#8b8f9b"/><rect x="${k % 2 ? 24 : 32}" y="22" width="${k % 2 ? 72 : 56}" height="52" rx="8" fill="#3a3f4c"/><rect x="${k % 2 ? 29 : 37}" y="27" width="${k % 2 ? 62 : 46}" height="42" rx="4" fill="#8fd3c4"/><g class="pp__e"><circle cx="50" cy="44" r="3.4" fill="#14262a"/><circle cx="70" cy="44" r="3.4" fill="#14262a"/></g><path d="M53 55c3 4 11 4 14 0" fill="none" stroke="#14262a" stroke-width="2.6" stroke-linecap="round"/></svg>`;
const head = (n) => (NAMED[n] ? person(NAMED[n]) : n % 2 ? computer(Math.abs(n)) : person(somebody(n + 40)));
const row = (cls, count, from) => `<ol class="sh-jum__r ${cls}" aria-hidden="true">${Array.from({ length: count }, (_, i) => { const n = i - (count - 1) / 2 + from; return `<li style="--d:${Math.abs(n - from)}" data-n="${Math.abs(n)}">${from ? (i % 2 ? person(somebody(i + from)) : computer(i)) : head(n)}<i></i></li>`; }).join('')}</ol>`;
const KNIT = `<svg class="sh-jum__knit" aria-hidden="true"><defs><pattern id="sh-knit" width="16" height="12" patternUnits="userSpaceOnUse"><path d="M1 1l7 7 7-7" fill="none" stroke="var(--yarn-2)" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></pattern><pattern id="sh-band" width="96" height="64" patternUnits="userSpaceOnUse" x="0" y="58"><g fill="var(--yarn-3)"><path d="M44 0h8v6h-8zM38 6h20v6H38zM32 12h32v6H32zM26 18h44v6H26zM32 24h32v26H32z"/><path d="M0 56h8v8H0zM16 56h8v8h-8zM32 56h8v8h-8zM48 56h8v8h-8zM64 56h8v8h-8zM80 56h8v8h-8zM0 0h8v4H0zM80 0h8v4h-8z"/></g><g fill="var(--yarn)"><path d="M37 29h8v8h-8zM51 29h8v8h-8zM44 41h8v9h-8z"/></g></pattern></defs><rect width="100%" height="100%" fill="var(--yarn)"/><rect width="100%" height="100%" fill="url(#sh-knit)"/><rect y="58" width="100%" height="64" fill="url(#sh-band)"/><rect y="58" width="100%" height="64" fill="url(#sh-knit)" opacity=".22"/></svg>`;
const hand = (side) => `<div class="sh-jum__a sh-jum__a--${side}" aria-hidden="true"><b></b><i></i><div>${device(side === 'l' ? 'laptop' : 'phone')}</div></div>`;
const panel = (s, i) => `<div class="sh-jum__i"${i ? '' : ' data-on'}><h3>${s.title}<small>${s.badge}</small></h3><p>${s.text}</p><div class="sh-jum__c"><pre><code><span class="c-dim">$ </span>${s.run}</code></pre><button type="button" data-run="${s.run}" aria-label="Copy the command for ${s.title}">Copy</button></div>
    <dl>${s.facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></div>`;

export const html = `<div class="sh sh-jum" data-size="0"><div class="sh-jum__s">${row('sh-jum__r--b', 34, 61)}${row('sh-jum__r--f', MANY, 0)}<div class="sh-jum__b">${KNIT}${hand('l')}${hand('r')}</div><ol class="sh-jum__o" aria-hidden="true">${Array.from({ length: MANY }, (_, i) => `<li data-n="${Math.abs(i - MID)}" style="--d:${Math.abs(i - MID)}"></li>`).join('')}</ol></div>
  ${keys('How many it has to fit', SIZES.map((s) => s.name))}<div class="sh-jum__p">${SIZES.map(panel).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.sh-jum'), buttons = [...el.querySelectorAll('.sh-keys button')], panels = [...el.querySelectorAll('.sh-jum__i')], heads = [...el.querySelectorAll('.sh-jum__r--f li, .sh-jum__o li')]; let size = 0, held = false, next = 0.4;
  const wear = (i) => { size = i; el.dataset.size = i; press(buttons, i); const many = i === 1 && innerWidth < 820 ? 5 : SIZES[i].heads, half = (many - 1) / 2; heads.forEach((h) => h.toggleAttribute('data-in', +h.dataset.n <= half)); el.style.setProperty('--n', many); panels.forEach((p, k) => p.toggleAttribute('data-on', k === i)); };
  wear(0);
  buttons.forEach((b, i) => { b.onclick = () => { held = true; wear(i); }; });
  el.querySelectorAll('[data-run]').forEach((b) => { b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.run); b.textContent = 'Copied'; } catch { b.textContent = 'Not copied'; } setTimeout(() => { b.textContent = 'Copy'; }, 1800); }; });
  timeline({ el, frame(t) { if (STILL || held || t < next) return; wear((size + 1) % 3); next = t + (size === 2 ? 4.2 : 2.8); } });
}
