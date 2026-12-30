// The six small screens of the job (job.js), all with the same anatomy: a head with its choice, rows, and a foot that says what happened.
// Each is { html, mount(el) → frame(k, still) }: `k` is the time since its part was opened, `still` shows it settled.
import { logo, mark } from '../markup.js';
import { set } from '../scene.js';
import { LOCK } from './bakery.js';

const seg = (name, options, on) => `<div class="jb__seg" role="group" aria-label="${name}">${options.map((o, i) => `<button type="button" aria-pressed="${i === on}">${o}</button>`).join('')}</div>`;
const row = (title, detail, state = 'ok', says = '') => `<li data-s="${state}"><i></i><p><b>${title}</b><span>${detail}</span></p><em>${says}</em></li>`;
const screen = (head, choice, body, foot) => `<div class="jb__h"><p>${head}</p>${choice}</div>${body}<div class="jb__f"><p aria-live="polite">${foot[0]}</p>${foot[1] ? `<button type="button"${foot[2] ? ' inert' : ''}>${foot[1]}</button>` : ''}</div>`;
/** The choice in a head: `pick` is called with the pressed one, and `show(i)` moves the mark. */
const chooser = (el, pick) => { const all = [...el.querySelectorAll('.jb__seg button')]; const show = (i) => all.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); all.forEach((b, i) => { b.onclick = () => { show(i); pick(i); }; }); return show; };
const paintRow = (li, state, detail, says) => { if (li.dataset.s !== state) li.dataset.s = state; set(li.querySelector('span'), detail); set(li.querySelector('em'), says); };
const press = (button, label, live) => { set(button, label); button.inert = !live; };

/* An address: what stands between a name and the app, for each way in. */
const WAYS = [
  { name: 'Your server', route: 'Caddy, through ports 80 and 443', wrong: 'Points to an old server. Change the A record to 203.0.113.24.', right: 'Points to your server, 203.0.113.24', tls: 'A certificate from Caddy', act: 'Check again' },
  { name: 'Cloudflare Tunnel', route: 'Through a tunnel, with no open ports', wrong: 'The name isn’t connected to the tunnel.', right: 'Points to the tunnel. Cloudflare keeps the record', tls: 'HTTPS at Cloudflare’s edge', act: 'Connect it' },
  { name: 'Vercel', route: 'Straight to your Vercel project', wrong: 'Vercel is waiting for two records.', right: 'Happier added both records in Cloudflare', tls: 'A certificate from Vercel', act: 'Add the records' },
];
const domains = {
  html: screen(`${LOCK}<b>rye.example.com</b>`, seg('Where the address leads', WAYS.map((w) => w.name), 0), `<ul class="jb__r">${row('Route', WAYS[0].route, 'ok', 'Open')}${row('DNS', WAYS[0].right, 'ok', 'Correct')}${row('HTTPS', WAYS[0].tls, 'ok', 'Ready')}</ul>`, ['Live at https://rye.example.com', WAYS[0].act, true]),
  mount(el) {
    const [, dns, tls] = el.querySelectorAll('.jb__r li'), route = el.querySelector('.jb__r li'), foot = el.querySelector('.jb__f p'), button = el.querySelector('.jb__f button'); let way = 0, from = 0, fixed = Infinity, now = 0;
    const show = chooser(el, (i) => { way = i; from = now; fixed = Infinity; paint(false); });
    const paint = (still) => {
      const w = WAYS[way], t = now - from, right = still || now >= fixed, ready = still || now >= fixed + 1.1; if (!right && t > 5) fixed = now;
      paintRow(route, 'ok', w.route, 'Open'); paintRow(dns, right ? 'ok' : 'bad', right ? w.right : w.wrong, right ? 'Correct' : 'Not right'); paintRow(tls, ready ? 'ok' : '', ready ? w.tls : right ? 'Asking for the certificate…' : 'Waits for DNS', ready ? 'Ready' : '');
      set(foot, ready ? 'Live at https://rye.example.com' : right ? 'Nearly there' : 'One thing to change'); press(button, w.act, !right);
    };
    button.onclick = () => { fixed = now; paint(false); };
    return { start() { way = 0; from = 0; fixed = Infinity; show(0); }, frame(k, still) { now = k; paint(still); } };
  },
};

/* Secrets, seen by you and by an agent. */
const SECRETS = [['STRIPE_SECRET_KEY', 'Used at runtime', 'flour-water-salt'], ['SENTRY_AUTH_TOKEN', 'Used at build time', 'proof-it-overnight'], ['DATABASE_URL', 'Used at both', 'bake-until-golden']];
const HIDDEN = '••••••••••••';
const secrets = {
  html: screen('<b>Secrets for Production</b>', seg('Who is looking', ['What you see', 'What agents see'], 1), `<ul class="jb__r jb__r--k">${SECRETS.map(([name, at]) => `<li data-s="lock"><i></i><p><b>${name}</b><span>${at}</span></p><em>The name, never the value</em><button type="button" aria-label="Reveal ${name}" inert>Reveal</button></li>`).join('')}</ul>`, ['The agent knows which secrets the app needs. That’s all it knows.']),
  mount(el) {
    const rows = [...el.querySelectorAll('.jb__r li')], foot = el.querySelector('.jb__f p'); let agent = false, held = false, open = -1;
    const paint = () => {
      el.toggleAttribute('data-agent', agent);
      rows.forEach((li, i) => { const [name, , value] = SECRETS[i], button = li.querySelector('button'); set(li.querySelector('em'), agent ? 'The name, never the value' : open === i ? value : HIDDEN); set(button, open === i ? 'Hide' : 'Reveal'); button.setAttribute('aria-label', `${open === i ? 'Hide' : 'Reveal'} ${name}`); button.inert = agent; });
      set(foot, agent ? 'The agent knows which secrets the app needs. That’s all it knows.' : open < 0 ? 'Only people can reveal a value, here in the app.' : `You revealed ${SECRETS[open][0]}. That’s recorded on this device.`);
    };
    const show = chooser(el, (i) => { held = true; agent = i === 1; open = -1; paint(); });
    rows.forEach((li, i) => { li.querySelector('button').onclick = () => { held = true; open = open === i ? -1 : i; paint(); }; });
    return { start() { held = false; }, frame(k, still) { if (held) return; const wasAgent = agent, wasOpen = open; agent = still || k > 5; open = !agent && k > 2 ? 0 : -1; if (agent !== wasAgent || open !== wasOpen || k < 0.1) { show(agent ? 1 : 0); paint(); } } };
  },
};

/* A backup: made every night, kept where you choose, and really brought back. */
const PLACES = ['Cloudflare R2', 'Backblaze B2', 'Wasabi', 'Hetzner', 'MinIO', 'SFTP', 'Another machine', 'Backup Vault'];
const RESTORE = ['Putting a copy of what you have aside…', 'Bringing back last night, 3:00…', 'Starting the app and checking it…'];
const backups = {
  html: screen(`<span class="jb__m">${logo('postgres')}</span><b>Orders, PostgreSQL</b>`, '', `<ul class="jb__r">${row('Copied at 3:00', 'Every night, with restic', 'ok', '2.1 GB')}</ul><div class="jb__places" role="group" aria-label="Where backups are kept">${PLACES.map((p, i) => `<button type="button" aria-pressed="${!i}">${p}</button>`).join('')}</div><ul class="jb__r">${row('Encrypted, sent and read back', `Kept at ${PLACES[0]}`, 'ok', 'Checked')}</ul>`, ['Every backup can be brought back. Try it.', 'Restore last night']),
  mount(el) {
    const places = [...el.querySelectorAll('.jb__places button')], [copied, kept] = el.querySelectorAll('.jb__r li'), foot = el.querySelector('.jb__f p'), button = el.querySelector('.jb__f button'); let place = 0, moved = -1, from = Infinity, now = 0;
    const paint = (still) => {
      const nightly = still ? 9 : now, sent = still ? 9 : moved >= 0 ? now - moved : nightly - 1.2, back = now - from;
      paintRow(copied, nightly > 0.9 ? 'ok' : '', 'Every night, with restic', nightly > 0.9 ? '2.1 GB' : 'Copying…');
      paintRow(kept, sent > 1 ? 'ok' : '', `Kept at ${PLACES[place]}`, sent > 1 ? 'Checked' : 'Sending…'); places.forEach((b, i) => b.setAttribute('aria-pressed', String(i === place)));
      set(foot, back >= 0 ? RESTORE[Math.floor(back / 1.3)] || 'Restored, and the app is healthy. The copy is still there.' : 'Every backup can be brought back. Try it.'); press(button, 'Restore last night', back < 0 || back > 8);
    };
    places.forEach((b, i) => { b.onclick = () => { place = i; moved = now; paint(false); }; }); button.onclick = () => { from = now; paint(false); };
    return { start() { place = 0; moved = -1; from = Infinity; }, frame(k, still) { now = k; if (still && from <= k) { from = k - 9; } paint(still); } };
  },
};

/* One request through the app, before and after a deploy. Each part is [name, start, length], in hundredths. */
const TRACES = [
  { says: 'Same as before the deploy.', all: '184 ms', act: '', parts: [['Order page', 0, 30], ['Orders API', 6, 22], ['INSERT orders', 11, 9], ['Send the email', 21, 6]] },
  { says: 'Slower since version 43, and one new error in PRs & Issues.', all: '1.2 s', act: 'Automate', parts: [['Order page', 0, 100], ['Orders API', 6, 91], ['INSERT orders', 11, 76], ['Send the email', 88, 6]] },
];
const telemetry = {
  html: screen('<b class="jb__mono">POST /orders</b><span class="jb__all tnum">1.2 s</span>', seg('Which version', ['Version 42', 'Version 43'], 1), `<ul class="jb__t2" aria-label="One request through the app">${TRACES[1].parts.map(([name, x, w], i) => `<li${i === 2 ? ' data-slow' : ''}><span>${name}</span><i style="--x:${x};--w:${w}"></i></li>`).join('')}</ul>`, [TRACES[1].says, 'Automate']),
  mount(el) {
    const bars = [...el.querySelectorAll('.jb__t2 li')], all = el.querySelector('.jb__all'), foot = el.querySelector('.jb__f p'), button = el.querySelector('.jb__f button'); let after = false, held = false, armed = false;
    const paint = () => { const trace = TRACES[+after]; set(all, trace.all); bars.forEach((li, i) => { const bar = li.querySelector('i'); bar.style.setProperty('--x', trace.parts[i][1]); bar.style.setProperty('--w', trace.parts[i][2]); li.toggleAttribute('data-slow', after && i === 2); }); set(foot, armed && after ? 'A Workflow checks this after every deploy. If it comes back, it’s marked Regressed.' : trace.says); press(button, armed && after ? 'Automated' : 'Automate', after && !armed); };
    const show = chooser(el, (i) => { held = true; after = i === 1; paint(); }); button.onclick = () => { held = armed = true; paint(); };
    return { start() { held = armed = false; }, frame(k, still) { if (held) return; const was = after; after = still || k > 2.6; if (after !== was || k < 0.1) { show(+after); paint(); } } };
  },
};

/* What an agent writes when a repository has no deploy setup. */
const FILES = [
  ['Dockerfile', ['FROM node:22-slim', 'WORKDIR /app', 'COPY . .', 'RUN corepack enable && pnpm install', 'CMD ["node", "server.js"]']],
  ['compose.yaml', ['services:', '  shop: { build: ., expose: ["3000"] }', '  postgres:', '    image: postgres:17', '    volumes: [orders:/var/lib/postgresql/data]']],
  ['Health check', ['// So a deploy knows the shop has started', 'app.get("/healthz", async (req, res) => {', '  await db.query("select 1");', '  res.send("ok");', '});']],
  ['Variables', ['# What the app reads. Names only, never values', 'DATABASE_URL        secret', 'STRIPE_SECRET_KEY   secret', 'RESEND_API_KEY      secret', 'PUBLIC_ORIGIN       plain']],
];
const code = (lines) => lines.map((line) => `<span>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span>`).join('');
const prepare = {
  html: screen(`${mark('claude')}<b>Claude</b>`, seg('Files the agent wrote', FILES.map(([name]) => name), 0), `<div class="jb__files">${FILES.map(([name, lines], i) => `<pre aria-label="${name}"${i ? ' inert' : ' data-on'}>${code(lines)}</pre>`).join('')}</div>`, ['A pull request. Nothing deploys until you merge it.', 'Merge']),
  mount(el) {
    const files = [...el.querySelectorAll('pre')], foot = el.querySelector('.jb__f p'), button = el.querySelector('.jb__f button'); let file = 0, from = 0, held = false, merged = false, now = 0;
    const show = chooser(el, (i) => { held = true; file = i; from = now; });
    button.onclick = () => { merged = true; };
    return { start() { held = merged = false; from = 0; file = 0; show(0); }, frame(k, still) {
      now = k; if (!held && !still) { const next = Math.min(FILES.length - 1, Math.floor(k / 2.6)); if (next !== file) { file = next; from = k; show(file); } } else if (!held) file = 0;
      files.forEach((pre, i) => { pre.toggleAttribute('data-on', i === file); pre.inert = i !== file; }); [...files[file].children].forEach((line, i) => line.toggleAttribute('data-off', !still && k - from < 0.15 + i * 0.22));
      set(foot, merged ? 'Merged. The first deploy is building.' : 'A pull request. Nothing deploys until you merge it.'); press(button, merged ? 'Merged' : 'Merge', !merged);
    } };
  },
};

/* Releases that stay: why one failed, and the way back. */
const RELEASES = [['45', 'Load the menu faster', 'Maya, 1 min 26 s'], ['44', 'Make the note optional', 'Codex for Maya, 1 min 12 s'], ['43', 'Ask for a note with every order', 'Jonas, 1 min 18 s']];
const history = {
  html: screen('<b>Releases</b>', '', `<ul class="jb__r jb__r--h">${RELEASES.map(([n, title, by], i) => `<li data-s="${i ? (i === 1 ? 'ok' : 'old') : 'bad'}"><i></i><p><b>${n}. ${title}</b><span>${by}</span></p><em>${i ? (i === 1 ? 'Live' : '') : 'Health check failed'}</em><button type="button"${i === 1 ? ' inert' : ''} aria-label="${i ? `Go back to version ${n}` : `Investigate version ${n}`}">${i ? 'Go back' : 'Investigate'}</button></li>`).join('')}</ul>`, ['Version 45 never went live. Version 44 kept running.']),
  mount(el) {
    const rows = [...el.querySelectorAll('.jb__r li')], foot = el.querySelector('.jb__f p'); let live = 1, asked = false, moved = false;
    const paint = () => {
      rows.forEach((li, i) => { if (i) { li.dataset.s = i === live ? 'ok' : 'old'; set(li.querySelector('em'), i === live ? 'Live' : ''); li.querySelector('button').inert = i === live; } else press(li.querySelector('button'), asked ? 'Session open' : 'Investigate', !asked); });
      set(foot, moved ? `Version ${RELEASES[live][0]} is live again, without a new build.` : asked ? 'Codex has the failed check, the commit and the logs, and is looking.' : 'Version 45 never went live. Version 44 kept running.');
    };
    rows.forEach((li, i) => { li.querySelector('button').onclick = () => { if (i) { live = i; moved = true; } else { asked = true; moved = false; } paint(); }; });
    return { start() { live = 1; asked = moved = false; paint(); }, frame() {} };
  },
};

export const SCREENS = { domains, secrets, databases: backups, telemetry, prepare, logs: history };
