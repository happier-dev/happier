// Two halves of one thing: the file that starts a database, written out as you choose it, and the ways an app may reach it.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const SECRET = 'A Saved Secret, 32 random bytes', DISK = 'Your data, on a disk of its own';
/** The built-in templates, line by line, and what the lines that matter mean. */
const service = (name, image, env, disks, { more = [], check }) => ['services:', `  ${name}:`, [`    image: ${image}`, 'The version you see is the version you get'], '    restart: unless-stopped', '    environment:', ...env.map((e, i) => (/PASS/.test(e) && !env.slice(0, i).some((x) => /PASS/.test(x)) ? [`      ${e}`, SECRET] : `      ${e}`)), ...more, '    volumes:', ...disks.map((d, i) => (i ? `      - ${d}` : [`      - ${d}`, DISK])), '    healthcheck:', [`      test: ${check}`, 'Ready only when it answers']];
const LOCAL = ['    ports:', ['      - { target: 5432, host_ip: 127.0.0.1 }', 'Only this server itself can knock']];
const POOL = ['  pgbouncer:', ['    image: edoburu/pgbouncer:v1.25.2-p0', 'Many app connections share a few'], '    environment:', '      POOL_MODE: transaction'];
const ENGINES = [
  { id: 'postgres', name: 'PostgreSQL 17', file: service('database', 'postgres:17', ['POSTGRES_USER: ${DB_USER}', 'POSTGRES_PASSWORD: ${DB_PASSWORD}', 'POSTGRES_DB: ${DB_NAME}'], ['postgres-data:/var/lib/postgresql/data'], { more: LOCAL, check: 'pg_isready' }) },
  { id: 'mysql', name: 'MySQL 8.4', file: service('mysql', 'mysql:8.4', ['MYSQL_USER: ${MYSQL_APP_USER}', 'MYSQL_PASSWORD: ${MYSQL_APP_PASSWORD}', 'MYSQL_DATABASE: ${MYSQL_APP_DATABASE}', 'MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD}'], ['mysql-data:/var/lib/mysql'], { check: 'mysqladmin ping' }) },
  { id: 'mariadb', name: 'MariaDB 11.8', file: service('mariadb', 'mariadb:11.8', ['MARIADB_USER: ${MARIADB_APP_USER}', 'MARIADB_PASSWORD: ${MARIADB_APP_PASSWORD}', 'MARIADB_DATABASE: ${MARIADB_APP_DATABASE}', 'MARIADB_ROOT_PASSWORD: ${MARIADB_ROOT_PASSWORD}'], ['mariadb-data:/var/lib/mysql'], { check: 'healthcheck.sh --connect --innodb_initialized' }) },
  { id: 'mongodb', name: 'MongoDB 8.0', file: service('mongodb', 'mongo:8.0', ['MONGO_INITDB_ROOT_USERNAME: ${MONGO_USER}', 'MONGO_INITDB_ROOT_PASSWORD: ${MONGO_PASSWORD}', 'MONGO_INITDB_DATABASE: ${MONGO_DATABASE}'], ['mongodb-data:/data/db', 'mongodb-config:/data/configdb'], { check: 'mongosh --eval "db.adminCommand({ ping: 1 })"' }) },
  { id: 'redis', name: 'Redis 7', file: service('redis', 'redis:7', ['REDIS_PASSWORD: ${REDIS_PASSWORD}'], ['redis-data:/data'], { more: ['    command: redis-server --requirepass … --appendonly yes'], check: 'redis-cli ping' }) },
];
const paint = (line) => esc(line).replace(/(\$\{[^}]*\})/g, '<i class="q-s">$1</i>').replace(/^(\s*(?:- )?)([\w-]+)(:)/, '$1<i class="q-k">$2</i>$3');
const file = (lines, off = false) => lines.map((l) => { const [code, note] = Array.isArray(l) ? l : [l]; return `<span class="st-l"${off ? ' data-off' : ''}><code>${paint(code)}</code>${note ? `<small>${note}</small>` : ''}</span>`; }).join('');

const WAYS = [
  { name: 'On the same server', by: 'Docker’s internal network', says: 'They talk inside the server. Nothing leaves it.' },
  { name: 'On another server', by: 'Tailscale, private address only', says: 'The database answers on its private address and port, and nowhere else.' },
  { name: 'On another network', by: 'Happier’s Iroh forwarding', says: 'Encrypted from one Linux Docker server to the other, with no VPN to set up.' },
];
const SEES = [['Your app', 'The address, when it starts', 'DATABASE_URL · DIRECT_URL'], ['The Compose file', 'A reference to a Saved Secret', '${DATABASE_URL}'], ['Your coding agents', 'The name, never the value', 'DATABASE_URL'], ['The internet', 'Nothing. There is no open port', '']];

const text = (title, says, points) => `<div class="ed-spot__text" data-quiet><h3>${title}</h3><p>${says}</p><ul class="ed-spot__pts">${points.map((p) => `<li>${p}</li>`).join('')}</ul></div>`;

export const html = `<div class="ed-spots"><article class="ed-spot" id="deploy-selfhosted">${text('Deploy on your own servers.', 'Start from declarative templates for PostgreSQL 17 (with optional PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0, and Redis 7, plus private pgweb and Adminer consoles. Prefer managed hosting? Link Neon or Supabase (PostgreSQL with PR preview branches) or Railway (PostgreSQL and MySQL) beside your own servers and open them in the exact same Workbench.', [
  '<strong>Review every line upfront.</strong> Inert declarative templates show exact Compose files, persistent volumes, ports, and capacity warnings before a container starts.',
  '<strong>Pooled + direct URLs.</strong> Automatically pairs pooled DATABASE_URL for app traffic with DIRECT_URL for migrations across PgBouncer, Neon, and Supabase.',
  '<strong>Composable in Machine Presets.</strong> Bundle your standard database stack into reusable server presets or graduate a UI-created database into Git via PR.',
])}
  <div class="st"><div class="st__k" role="group" aria-label="Which database">${ENGINES.map((e, i) => `<button type="button" aria-pressed="${!i}">${logo(e.id)}${e.name}</button>`).join('')}</div>
    <div class="st__f card"><p class="st__h"><b>compose.yaml</b><button type="button" class="st__p" role="switch" aria-checked="false"><i></i>Add PgBouncer</button></p><pre>${file(ENGINES[0].file)}${file(POOL, true)}</pre></div></div></article>
  <article class="ed-spot ed-spot--flip" id="private-networking"><div class="pn card"><div class="pn__k" role="group" aria-label="Where your app runs"><span>Your app runs</span>${WAYS.map((w, i) => `<button type="button" aria-pressed="${!i}">${w.name}</button>`).join('')}</div>
    <div class="pn__l"><p><canvas data-dot-icon="apps" data-size="40" aria-hidden="true"></canvas><b>Your app</b></p><p class="pn__w"><i></i><span class="ed-reserve"><b>${WAYS[0].by}</b>${reserveHTML(WAYS.map((w) => w.by))}</span></p><p><canvas data-dot-icon="database" data-size="40" aria-hidden="true"></canvas><b>Your database</b></p></div>
    <p class="pn__s ed-reserve"><span aria-live="polite">${WAYS[0].says}</span>${reserveHTML(WAYS.map((w) => w.says))}</p>
    <dl>${SEES.map(([who, what, code]) => `<div><dt>${who}</dt><dd>${what}${code ? `<code>${code}</code>` : ''}</dd></div>`).join('')}</dl></div>
  ${text('Connect apps and servers. Open no database port.', 'Wire a database directly to hosted services on the same Machine over Docker’s internal network, or connect services on separate servers over your joined Tailscale private network, locked to the private IP or Happier’s built-in Iroh forwarding.', [
    '<strong>Zero plaintext passwords.</strong> Connect injects Saved Secret references via Compose interpolation; coding agents never see raw database credentials.',
    '<strong>Tailscale, private IP only.</strong> Databases on a joined Tailscale network accept traffic strictly on the private IP and port, staying unreachable from the public internet.',
    '<strong>Cross-network Iroh forwarding.</strong> Forward loopback database access across separate Linux Docker servers through Happier’s encrypted network without setting up a VPN.',
  ]).replace('</div>', `<ul class="ed-spot__marks">${[['docker', 'Docker'], ['tailscale', 'Tailscale']].map(([id, name]) => `<li><canvas data-mark="${id}" data-size="22" aria-hidden="true"></canvas><span>${name}</span></li>`).join('')}</ul></div>`)}</article></div>`;

export function mount(host) {
  const keys = [...host.querySelectorAll('.st__k button')], pool = host.querySelector('.st__p'), pre = host.querySelector('.st pre'), ways = [...host.querySelectorAll('.pn__k button')], by = host.querySelector('.pn__w b'), says = host.querySelector('.pn__s > span'), line = host.querySelector('.pn'); let engine = 0;
  const write = () => { const e = ENGINES[engine], on = pool.getAttribute('aria-checked') === 'true' && !engine; pool.toggleAttribute('data-away', engine > 0); pre.innerHTML = file(e.file) + (engine ? '' : file(POOL, !on)); pre.classList.remove('is-new'); void pre.offsetWidth; pre.classList.add('is-new'); };
  keys.forEach((b, i) => { b.onclick = () => { engine = i; press(keys, i); write(); }; });
  pool.onclick = () => { const on = pool.getAttribute('aria-checked') !== 'true'; pool.setAttribute('aria-checked', String(on)); pre.querySelectorAll('.st-l').forEach((l, i) => l.toggleAttribute('data-off', !on && i >= ENGINES[0].file.length)); };
  const way = (i) => { press(ways, i); set(by, WAYS[i].by); set(says, WAYS[i].says); line.dataset.w = i; };
  // One way after the other, until somebody chooses.
  let used = STILL, due = 0.4; ['pointerdown', 'focusin'].forEach((name) => line.addEventListener(name, () => { used = true; says.setAttribute('aria-live', 'polite'); })); if (!STILL) says.setAttribute('aria-live', 'off');
  ways.forEach((b, i) => { b.onclick = () => way(i); });
  timeline({ el: line, frame(t) { if (used || t < due) return; way((ways.findIndex((b) => b.getAttribute('aria-pressed') === 'true') + 1) % ways.length); due = t + 3; } });
}
