// Round 19 · Hosted Homes (/features/hosted-homes), lane R19-PAGES-P6.
// Product truth: .project/plans/2026-12-02-hosted-home-fleet/PLAN.md (F1 provision with a one-time owner claim, F2 a backup
// before every update and automatic rollback before the Home serves, F3 nightly off-site backups with a weekly restore check
// and Download backup → `happier home restore`, F4 custom domains with HTTPS, F5 a 30-day export window after a plan ends;
// Q1 end-to-end encrypted by default, Q2 a custom domain kept when you move, Q4 Personal and Team are the same Home sized
// differently). Approved lab: .happier/design-lab/hosted-home-fleet-1202/ (J2 Home page, rolled-back notice, J4 move, J5
// paused). Copy: R19 copy deck § 6. Owner framing 12-02: this is a Happier feature (a Home you do not have to run), with
// running the same Home yourself as an equal option; the only price is Personal at $24.99 a month.
// Every demo draws one Home (Maya's Home on home.mayalin.dev) so the page reads as one story.
import { paintBadge, paintPlanMark } from '../engines/badge-art.js';

const SVG = (d, s = 16, w = 1.8) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  box: (s = 18) =>
    SVG(
      '<path d="M12 2.8 20.5 7.5v9L12 21.2 3.5 16.5v-9z"/><path d="M3.5 7.5 12 12.2l8.5-4.7M12 12.2v9"/>',
      s,
    ),
  db: (s = 18) =>
    SVG(
      '<ellipse cx="12" cy="5.8" rx="7.5" ry="2.8"/><path d="M4.5 5.8v12.4c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8V5.8M4.5 12c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8"/>',
      s,
    ),
  disk: (s = 18) =>
    SVG(
      '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M3.5 14h17"/><circle cx="16.5" cy="17" r=".6" fill="currentColor"/>',
      s,
    ),
  globe: (s = 18) =>
    SVG(
      '<circle cx="12" cy="12" r="8.6"/><path d="M3.6 12h16.8M12 3.4c2.4 2.4 3.6 5.3 3.6 8.6s-1.2 6.2-3.6 8.6c-2.4-2.4-3.6-5.3-3.6-8.6s1.2-6.2 3.6-8.6z"/>',
      s,
    ),
  lock: (s = 16) =>
    SVG(
      '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
      s,
    ),
  user: (s = 16) =>
    SVG(
      '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
      s,
    ),
  phone: (s = 15) =>
    SVG(
      '<rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 18h2"/>',
      s,
    ),
  server: (s = 15) =>
    SVG(
      '<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>',
      s,
    ),
  down: (s = 14) => SVG('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>', s, 2),
  check: (s = 13) => SVG('<path d="m5 12.5 4.5 4.5L19 7.5"/>', s, 2.4),
  info: (s = 16) =>
    SVG(
      '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.2M12 7.8h.01"/>',
      s,
      2,
    ),
  undo: (s = 15) =>
    SVG(
      '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
      s,
    ),
  cloud: (s = 15) =>
    SVG(
      '<path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.6 4.5 4.5 0 0 0 7 18.5z"/>',
      s,
    ),
  shield: (s = 15) =>
    SVG(
      '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="m9 12 2 2 4-4"/>',
      s,
    ),
  arrow: (s = 18) => SVG('<path d="M5 12h14M13 6l6 6-6 6"/>', s, 2),
  more: (s = 16) =>
    SVG(
      '<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
      s,
    ),
  chev: (s = 14) => SVG('<path d="m9.5 6 6 6-6 6"/>', s),
};
const reduced = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const HOME = {
  name: 'Maya’s Home',
  domain: 'home.mayalin.dev',
  slug: 'maya.home.happier.dev',
  file: 'happier-home-maya-2026-12-02.tar',
  size: '52.4 MB',
};

/* The Home's mark is the brand planet (badge-art, the plan and supporter marks' owner): lit while it runs, a thin first
   light while it is paused, fully lit on your own server (badge-art PLAN_LIT.selfhosted). */
const planet = (pose, size, cls = '') =>
  `<canvas class="hh-planet${cls ? ` ${cls}` : ''}" data-hh-planet="${pose}" data-size="${size}" width="${size}" height="${size}" style="width:${size}px;height:${size}px" aria-hidden="true"></canvas>`;
function paintPlanets(root) {
  root.querySelectorAll('canvas[data-hh-planet]').forEach((c) => {
    const size = Number(c.dataset.size || 40);
    const pose = c.dataset.hhPlanet;
    if (pose === 'own') paintPlanMark(c, 'selfhosted', { size });
    else paintBadge(c, 'smile', { size, lit: pose === 'paused' ? 0.06 : 0.62 });
  });
}

const id = ({
  pose = 'hosted',
  size = 44,
  name = HOME.name,
  addr = HOME.domain,
  facts,
  more = true,
}) =>
  `<div class="hh-id">${planet(pose, size)}<div class="hh-id__t"><b data-hh-name>${name}</b><span class="hh-addr" data-hh-addr>${addr}</span><small data-hh-facts>${facts}</small></div>${
    more ? `<span class="hh-more" aria-hidden="true">${I.more()}</span>` : ''
  }</div>`;
const facts = (word, rest) =>
  `<span class="hh-state">${word}</span><span>${rest}</span>`;
const pill = (text, tone = 'ok') =>
  `<span class="hh-pill hh-pill--${tone}">${tone === 'ok' ? I.check(11) : ''}${text}</span>`;
const btn = (label, { attrs = '', glyph = '' } = {}) =>
  `<button type="button" class="hh-btn"${attrs ? ` ${attrs}` : ''}>${glyph}<span>${label}</span></button>`;
const secHead = (title, desc, right = '') =>
  `<div class="hh-sec__h"><div><b>${title}</b>${desc ? `<small>${desc}</small>` : ''}</div>${right}</div>`;

/* ── Hero: the Home's own page, hosted by Happier ─────────────────────────────────────────────────────────────────── */
// Thirty nights, Nov 3 → Dec 2 (a Wednesday). The weekly restore check ran each Sunday.
const NIGHTS = Array.from({ length: 30 }, (_, i) => {
  const day = 3 + i; // Nov 3 .. Dec 2
  const date = day <= 30 ? `Nov ${day}` : `Dec ${day - 30}`;
  const sunday = (day - 1) % 7 === 0; // Nov 1, 8, 15, 22, 29 are Sundays
  return { date, verified: sunday };
});
const nightsBar = `<div class="hh-nights">
  <div class="hh-nights__h"><b>Nightly backups</b><span>Last <b>Today, 03:12</b><span class="hh-hide-n"> · restore verified Sun</span></span></div>
  <ol class="hh-nights__bar" aria-label="30 of 30 nights backed up; a restore was verified each Sunday">${NIGHTS.map(
    (n) =>
      `<li${n.verified ? ' data-v' : ''} title="${n.date}${n.verified ? ', restore verified' : ''}"></li>`,
  ).join('')}</ol>
  <div class="hh-nights__x"><span><span class="hh-hide-n">Nov 3</span><span class="hh-only-n">Nov 18</span></span><span><i></i>Restore verified</span><span>Today</span></div>
</div>`;
const stat = (k, v, sub, extra = '') =>
  `<div class="hh-stat"><span class="hh-stat__k">${k}</span><b class="hh-stat__v">${v}</b>${extra}<span class="hh-stat__s">${sub}</span></div>`;
const HERO_HTML = `<div class="aui hh-win hh-hero" data-hh-hero>
  ${id({ facts: facts('Running', 'Hosted by Happier · Personal') })}
  <div class="hh-sec">
    ${secHead('Hosted by Happier', 'Happier runs, updates and backs up this Home. The data is yours.')}
    <div class="hh-sheet">
      <div class="hh-stats">
        ${stat('Status', 'Running', 'Its own container')}
        ${stat('Storage', '48.2<small> MB</small>', 'Database 42 · files 6', '<span class="hh-meter" aria-hidden="true"><i style="--w:72%"></i><i style="--w:10%"></i></span>')}
        ${stat('Version', '0.3.14', 'Auto-updated Nov 28')}
        ${stat('Encryption', 'End-to-end', 'Default for new accounts')}
      </div>
      ${nightsBar}
    </div>
  </div>
  <div class="hh-sec">
    ${secHead('Address', 'Where your devices and browsers reach this Home.')}
    <ul class="hh-sheet hh-rows">
      <li class="hh-row"><span class="hh-row__t"><b class="hh-mono">${HOME.domain}</b><small>Your own domain · certificate renewed by Happier</small></span>${pill('HTTPS')}</li>
      <li class="hh-row"><span class="hh-row__t"><b class="hh-mono">${HOME.slug}</b><small>The address Happier gave it</small></span>${pill('HTTPS')}</li>
    </ul>
  </div>
</div>`;

/* ── 6.1 Your own isolated Home ──────────────────────────────────────────────────────────────────────────────────── */
const SIZES = {
  personal: {
    name: HOME.name,
    addr: HOME.domain,
    facts: facts('Personal', 'Just Maya'),
    cpu: '1 vCPU · 1 GB memory',
  },
  team: {
    name: 'Northwind’s Home',
    addr: 'home.northwind.studio',
    facts: facts('Team', '6 people in 2 Teams'),
    cpu: '2 vCPU · 2 GB memory',
  },
};
const part = (glyph, title, sub, right = '', attrs = '') =>
  `<li class="hh-part"${attrs}><span class="hh-part__g">${glyph}</span><span class="hh-row__t"><b>${title}</b><small>${sub}</small></span>${right}</li>`;
const BOX_HTML = `<div class="aui hh-win hh-box" data-hh-box>
  <div class="hh-box__top">
    ${id({ size: 36, facts: SIZES.personal.facts, more: false })}
    <div class="ed-seg hh-seg" role="radiogroup" aria-label="Home size"><button type="button" role="radio" aria-checked="true" data-size-pick="personal">Personal</button><button type="button" role="radio" aria-checked="false" data-size-pick="team">Team</button></div>
  </div>
  <ul class="hh-sheet hh-parts">
    ${part(I.box(), 'Its own container', '<span data-hh-cpu>1 vCPU · 1 GB memory</span>', '', ' data-hh-cpu-row')}
    ${part(I.db(), 'Its own database', 'SQLite, used by this Home and nothing else')}
    ${part(I.disk(), 'Private storage', 'Sessions, files and settings on its own volume')}
    ${part(I.globe(), 'Its own address', `<span class="hh-mono" data-hh-addr2>${HOME.domain}</span>`, pill('HTTPS'))}
  </ul>
  <div class="hh-neighbors" aria-hidden="true"><span></span><span></span><span></span></div>
  <p class="hh-note">Other Homes never share its database, storage or network.</p>
</div>`;
function mountBox(stage) {
  const root = stage.querySelector('[data-hh-box]');
  if (!root) return;
  paintPlanets(root);
  const picks = [...root.querySelectorAll('[data-size-pick]')];
  const set = (key, focus) => {
    const s = SIZES[key];
    picks.forEach((b) => {
      const on = b.dataset.sizePick === key;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    root.querySelector('[data-hh-name]').textContent = s.name;
    root.querySelector('[data-hh-addr]').textContent = s.addr;
    root.querySelector('[data-hh-addr2]').textContent = s.addr;
    root.querySelector('[data-hh-facts]').innerHTML = s.facts;
    root.querySelector('[data-hh-cpu]').textContent = s.cpu;
    const row = root.querySelector('[data-hh-cpu-row]');
    row.removeAttribute('data-flash');
    if (!reduced()) {
      void row.offsetWidth;
      row.setAttribute('data-flash', '');
    }
  };
  picks.forEach((b, i) => {
    b.tabIndex = i === 0 ? 0 : -1;
    b.addEventListener('click', () => set(b.dataset.sizePick));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      set(picks[(i + 1) % picks.length].dataset.sizePick, true);
    });
  });
}

/* ── 6.2 End-to-end encrypted by default ─────────────────────────────────────────────────────────────────────────── */
const CIPHER =
  'mR4v9QeLx2cTn0bWJ7sKp1fYh8ZgA3uDq6oVlXe5iNwB2rCyHtMjE9kSaP4dUFz7GvO1nLQbx0Tm3WqcR8yJhKe6ZsDf2NpAgV5oUiB9tXl4MwYr7CkHjE1qPaSn3vbdGzO8';
const E2EE_HTML = `<div class="aui hh-win hh-e2ee">
  <div class="hh-pair">
    <div class="hh-pane"><p class="hh-k">${I.phone()}On Maya’s phone</p><p class="hh-bubble">Run the checkout tests and fix the postcode bug before the 4 pm deploy.</p></div>
    <span class="hh-pair__to" aria-hidden="true">${I.arrow(16)}</span>
    <div class="hh-pane"><p class="hh-k">${I.server()}What the Home stores</p><p class="hh-cipher" aria-label="The same message as encrypted text"><span>{ t: "encrypted", c: "${CIPHER}" }</span></p></div>
  </div>
  <ul class="hh-sheet hh-rows">
    <li class="hh-row"><span class="hh-row__g">${I.lock()}</span><span class="hh-row__t"><b>Encryption</b><small>New accounts are end-to-end encrypted. People can choose plain when they sign up.</small></span><span class="hh-row__v">Default</span></li>
    <li class="hh-row"><span class="hh-row__g">${I.user()}</span><span class="hh-row__t"><b>Owner</b><small>Maya Lin, with the one-time code from setup</small></span>${pill('Verified')}</li>
  </ul>
</div>`;

/* ── 6.3 Automatic updates with rollback, verified nightly backups ───────────────────────────────────────────────── */
const act = ({ glyph, title, sub, status, attrs = '' }) =>
  `<li class="hh-act"${attrs}><span class="hh-act__g">${glyph}</span><span class="hh-row__t"><b>${title}</b><small>${sub}</small></span>${status}</li>`;
const UPD_HTML = `<div class="aui hh-win hh-upd" data-hh-upd data-run="ok">
  <div class="hh-upd__top"><b>Activity</b><div class="ed-seg hh-seg" role="radiogroup" aria-label="Tonight’s release"><button type="button" role="radio" aria-checked="true" data-run-pick="ok">Release starts</button><button type="button" role="radio" aria-checked="false" data-run-pick="fail">Release fails</button></div></div>
  <div class="hh-upd__slot" aria-live="polite">
    <p class="hh-banner hh-banner--ok" data-when="ok">${I.check(14)}<span><b>Running 0.3.15.</b> Updated at 02:40, backed up first.</span></p>
    <p class="hh-banner hh-banner--warn" data-when="fail">${I.info(15)}<span><b>Update skipped.</b> 0.3.15 didn’t start, so Happier kept 0.3.14. Nothing was lost; the next release will try again.</span></p>
  </div>
  <ul class="hh-sheet hh-acts">
    ${act({ glyph: I.down(16), title: 'Nightly backup', sub: 'Today, 03:12 · encrypted, stored off the server', status: pill('Verified') })}
    ${act({
      glyph: I.cloud(16),
      title: 'Release update',
      sub: '<span data-when="ok">Backed up, then 0.3.14 → 0.3.15, ready in 9 s</span><span data-when="fail">0.3.15 failed its readiness check · back on 0.3.14</span>',
      status: `<span class="hh-swap"><span data-when="ok">${pill('Ready')}</span><span data-when="fail">${pill('Rolled back', 'warn')}</span></span>`,
    })}
    ${act({ glyph: I.shield(16), title: 'Restore check', sub: 'Sun · a copy restored and started cleanly', status: pill('Passed') })}
  </ul>
</div>`;
function mountUpd(stage) {
  const root = stage.querySelector('[data-hh-upd]');
  if (!root) return;
  const picks = [...root.querySelectorAll('[data-run-pick]')];
  const set = (key, focus) => {
    root.dataset.run = key;
    picks.forEach((b) => {
      const on = b.dataset.runPick === key;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
  };
  picks.forEach((b, i) => {
    b.tabIndex = i === 0 ? 0 : -1;
    b.addEventListener('click', () => set(b.dataset.runPick));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      set(picks[(i + 1) % picks.length].dataset.runPick, true);
    });
  });
}

/* ── 6.4 Run it yourself, or move it any time ────────────────────────────────────────────────────────────────────── */
const term = (cls, html) => `<p class="hh-t__l ${cls}" data-step>${html}</p>`;
const MOVE_HTML = `<div class="hh-move" data-hh-move>
  <figure class="hh-move__side">
    <div class="aui hh-win hh-move__a">
      ${id({ size: 32, facts: facts('Running', 'Hosted by Happier'), more: false })}
      <ul class="hh-sheet hh-rows">
        <li class="hh-row hh-row--stack"><span class="hh-row__t"><b>Download backup</b><small>A complete copy of this Home. Restore it anywhere with <code>happier home restore</code>.</small></span>${btn('Download backup', { attrs: 'data-hh-go', glyph: I.down(13) })}</li>
      </ul>
      <p class="hh-file" data-hh-file>${I.check(12)}<span class="hh-mono">${HOME.file}</span><span>· ${HOME.size}</span></p>
    </div>
    <figcaption class="hh-move__cap"><b>Hosted by Happier</b><span>Nothing to keep online</span></figcaption>
  </figure>
  <div class="hh-move__via" aria-hidden="true"><span class="hh-move__chip" data-hh-chip>${I.disk(13)}<span>.tar</span></span><span class="hh-move__arrow">${I.arrow(18)}</span></div>
  <figure class="hh-move__side">
    <div class="aui hh-win hh-t" data-hh-term>
      <p class="hh-t__top"><span class="hh-t__dots" aria-hidden="true"><i></i><i></i><i></i></span><span>maya@vps-ams</span></p>
      <div class="hh-t__body">
        ${term('hh-t__cmd', `<span class="hh-t__p">$</span> happier home restore ~/${HOME.file}`)}
        ${term('', `<span class="hh-t__ok">✓</span> Archive checked`)}
        ${term('', `<span class="hh-t__ok">✓</span> Maya’s Home restored: people, sessions, settings`)}
        ${term('', `<span class="hh-t__ok">✓</span> Ready at https://${HOME.domain}`)}
        ${term('hh-t__dim', `Point ${HOME.domain} here; your devices stay paired.`)}
      </div>
    </div>
    <figcaption class="hh-move__cap"><b>Your own server</b><span>Free, with full root access</span></figcaption>
  </figure>
</div>`;
function mountMove(stage) {
  const root = stage.querySelector('[data-hh-move]');
  if (!root) return;
  paintPlanets(root);
  const go = root.querySelector('[data-hh-go]');
  const steps = [...root.querySelectorAll('[data-step]')];
  let run = 0;
  go.addEventListener('click', async () => {
    const me = ++run;
    if (reduced()) {
      root.dataset.phase = 'done';
      return;
    }
    root.dataset.phase = 'download';
    steps.forEach((s) => s.removeAttribute('data-on'));
    await wait(700);
    if (me !== run) return;
    root.dataset.phase = 'carry';
    await wait(800);
    for (const s of steps) {
      if (me !== run) return;
      s.setAttribute('data-on', '');
      await wait(s.classList.contains('hh-t__cmd') ? 650 : 420);
    }
    if (me === run) root.dataset.phase = 'done';
  });
}

/* ── 6.5 A 30-day export window ──────────────────────────────────────────────────────────────────────────────────── */
const PAUSED_HTML = `<div class="aui hh-win hh-paused" data-hh-paused data-st="paused">
  ${id({ pose: 'paused', facts: `<span class="hh-state" data-hh-st>Paused</span><span>Hosted by Happier · Personal</span>` })}
  <div class="hh-notice" aria-live="polite">
    <span class="hh-notice__g" data-when="paused">${I.info(17)}</span><span class="hh-notice__g hh-notice__g--ok" data-when="live">${I.check(15)}</span>
    <div class="hh-notice__t">
      <p class="hh-swap"><span data-when="paused"><b>Maya’s Home is paused</b>Your plan ended, so Happier took a final backup and stopped the Home. Your data is kept until <b class="hh-inline">January 1, 2027</b>, then erased.</span><span data-when="live"><b>Maya’s Home is running again</b>Same address, same data. Happier started it from where it stopped; nothing needs to be paired again.</span></p>
      <div class="hh-notice__acts">
        ${btn('Reactivate', { attrs: 'data-hh-react aria-pressed="false"' })}
        ${btn('Download backup', { attrs: 'data-hh-dl', glyph: I.down(13) })}
      </div>
      <p class="hh-notice__s" data-hh-dl-line>${I.lock(12)}<span>The backup contains this Home’s server secret. Keep it somewhere safe.</span></p>
    </div>
  </div>
  <div class="hh-sheet hh-stats hh-stats--3">
    ${stat('Final backup', 'Dec 2, 03:12', 'Verified')}
    ${stat('Kept until', 'Jan 1', '30 days left')}
    ${stat('Storage', '48.2<small> MB</small>', 'Kept with the backup')}
  </div>
</div>`;
function mountPaused(stage) {
  const root = stage.querySelector('[data-hh-paused]');
  if (!root) return;
  paintPlanets(root);
  const cv = root.querySelector('canvas[data-hh-planet]');
  const st = root.querySelector('[data-hh-st]');
  const react = root.querySelector('[data-hh-react]');
  const dl = root.querySelector('[data-hh-dl]');
  const line = root.querySelector('[data-hh-dl-line]');
  const lineIdle = line.innerHTML;
  const setState = (s) => {
    root.dataset.st = s;
    st.textContent = s === 'paused' ? 'Paused' : 'Running';
    cv.dataset.hhPlanet = s === 'paused' ? 'paused' : 'hosted';
    paintPlanets(root);
    react.querySelector('span').textContent =
      s === 'paused' ? 'Reactivate' : 'Reactivated';
    react.setAttribute('aria-pressed', String(s !== 'paused'));
    line.innerHTML = lineIdle;
  };
  react.addEventListener('click', () =>
    setState(root.dataset.st === 'paused' ? 'live' : 'paused'),
  );
  let n = 0;
  dl.addEventListener('click', async () => {
    const me = ++n;
    line.innerHTML = `<span class="hh-spin" aria-hidden="true"></span><span>Preparing <span class="hh-mono">${HOME.file}</span></span>`;
    await wait(reduced() ? 0 : 900);
    if (me !== n) return;
    line.innerHTML = `${I.check(12)}<span><span class="hh-mono">${HOME.file}</span> · ${HOME.size} · saved to Downloads</span>`;
  });
}

/* ── Page ─────────────────────────────────────────────────────────────────────────────────────────────────────────── */
const spot = ({
  id: sid,
  eyebrow,
  title,
  text,
  points = [],
  fig,
  flip = false,
  cap = '',
}) =>
  `<div class="ed-spot${flip ? ' ed-spot--flip' : ''} hh-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">${eyebrow}</p><h3 id="${sid}-h">${title}</h3><p>${text}</p>${
    points.length
      ? `<ul class="ed-spot__pts">${points.map((p) => `<li>${p}</li>`).join('')}</ul>`
      : ''
  }</div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage hh-stage" data-palette="glacier" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${fig}</div>${
    cap ? `<figcaption class="ed-cap"><span>${cap}</span></figcaption>` : ''
  }</figure></div>`;

export default {
  hero: {
    layout: 'center',
    title: 'A private Happier Home you do not have to run yourself',
    lede: 'Get your own isolated Home with your own address, end-to-end encrypted data, automatic updates, and verified backups, or run the exact same MIT-licensed Home on your own server.',
    stage: HERO_HTML,
    mount: (stage) => paintPlanets(stage),
    cap: 'A Hosted Home’s page in Happier: it runs on its own, and the address, the data and the backups are yours.',
    disc: '0.5,0.12,1.15',
  },
  sections: [
    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'What you get',
      title: 'Your Home, kept running for you',
      items: [
        {
          icon: 'server',
          href: '#isolated',
          title: 'A Home of your own',
          text: 'Its own container, database, storage and address.',
        },
        {
          icon: 'lock',
          href: '#encryption',
          title: 'Encrypted by default',
          text: 'Your sessions and secrets stay readable only on your devices.',
        },
        {
          icon: 'rocket',
          href: '#updates',
          title: 'Updates that roll back',
          text: 'A release that fails to start never replaces the one that works.',
        },
        {
          icon: 'database',
          href: '#updates',
          title: 'Backups that are checked',
          text: 'Every night, off the server, with a restore test each week.',
        },
        {
          icon: 'homes',
          href: '#move',
          title: 'Yours to move',
          text: 'Download one archive and restore it on your own server.',
        },
        {
          icon: 'clock',
          href: '#export',
          title: 'Thirty days to decide',
          text: 'If you stop paying, your Home pauses and your data waits.',
        },
      ],
    },
    {
      type: 'custom',
      id: 'isolated',
      label: 'Your own isolated Home',
      html: spot({
        id: 'isolated',
        eyebrow: 'Isolation',
        title: 'Your own isolated Home, not a shared database',
        text: 'Choose a Personal Home for solo work or a Team Home with extra headroom for your group. Both run the exact same MIT-licensed Happier Home runtime in an isolated container with its own SQLite database and private storage. Start on <code>&lt;your-name&gt;.home.happier.dev</code> or attach your own custom domain with automatic HTTPS.',
        points: [
          'Personal and Team differ only in memory and CPU',
          'Move from Personal to Team in place, with nothing to migrate',
          'Add your domain with one TXT and one CNAME record',
        ],
        fig: BOX_HTML,
      }),
      mount: mountBox,
    },
    {
      type: 'custom',
      id: 'encryption',
      label: 'End-to-end encrypted by default',
      html: spot({
        id: 'encryption',
        flip: true,
        eyebrow: 'Privacy',
        title: 'End-to-end encrypted by default',
        text: 'Every Hosted Home starts with end-to-end encryption on, and you choose the storage policy in Home Settings, the same choices as a <a href="/features/self-hosting#privacy-seat">self-hosted Home</a>. Ownership is bound to your account with a one-time code from setup, so no visitor can claim your address first.',
        points: [
          'Your devices hold the keys; the Home stores what it cannot read',
          'People can choose plain accounts when the policy allows it',
          '<a href="/security">How the encryption works</a>',
        ],
        fig: E2EE_HTML,
      }),
    },
    {
      type: 'custom',
      id: 'updates',
      label: 'Automatic updates and verified backups',
      html: spot({
        id: 'updates',
        eyebrow: 'Updates and backups',
        title: 'Automatic updates with rollback and verified nightly backups',
        text: 'Before every release update, Happier takes a fresh backup of your Home and checks that it is ready after the swap. If an update fails that check, your Home rolls back automatically to the previous release with your data intact. Nightly encrypted backups are stored off the server and tested with automated restore checks.',
        points: [
          'A backup is taken before every update',
          'A release that does not start never serves your Home',
          'A restored copy is started and checked every week',
        ],
        fig: UPD_HTML,
      }),
      mount: mountUpd,
    },
    {
      type: 'custom',
      id: 'move',
      eyebrow: 'Your choice',
      title: 'Run it yourself or move between hosting options any time',
      lede: 'Hosted Homes use the exact same MIT-licensed software and backup archive format as <a href="/features/self-hosting">self-hosted Homes</a>. If you prefer to run your own server on a Mac mini, home server, or VPS with full root access, self-hosting is free. If you start with a Hosted Home and decide to move later, click Download backup in Home Settings, run <code>happier home restore</code> on your own machine, and point your domain, with no lock-in and no export fee.',
      html: `<div class="ed-plate hh-move-plate" data-palette="glacier" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${MOVE_HTML}</div><p class="hh-price">A Personal Hosted Home is $24.99 a month, billed monthly. Running the same Home yourself is free.</p>`,
      mount: mountMove,
    },
    {
      type: 'custom',
      id: 'export',
      label: 'A 30-day export window',
      html: spot({
        id: 'export',
        flip: true,
        eyebrow: 'If you stop',
        title: 'A 30-day export window if you pause or cancel',
        text: 'Hosted Homes are monthly only, with no annual contracts. If you cancel or your payment lapses, Happier takes a final backup, pauses the container, and gives you 30 days with two equal buttons: Reactivate or Download backup. Downloading your data is never blocked by an inactive plan.',
        points: [
          'An email when your Home pauses, and another five days before the end',
          'Reactivate brings back the same Home at the same address',
          'After 30 days the Home and its backups are erased',
        ],
        fig: PAUSED_HTML,
      }),
      mount: mountPaused,
    },
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'FAQ',
      title: 'Questions about Hosted Homes',
      items: [
        [
          'What is the difference between a Personal Hosted Home and a Team Hosted Home?',
          'Both run the exact same Happier Home software with end-to-end encryption, custom domains, and automatic backups. Team Hosted Homes include more memory and CPU headroom for multi-person teams, and you can upgrade from Personal to Team in place without migrating data.',
        ],
        [
          'Can I run the exact same Home on my own server instead?',
          'Yes. <a href="/features/self-hosting">Self-hosting Happier Home</a> is an equal, free path using the exact same MIT-licensed server. Letting Happier Cloud run a Hosted Home simply saves you from keeping a server online, configuring HTTPS, managing upgrades, and running off-site backups.',
        ],
        [
          'Can I use my own domain name?',
          'Yes. Add your subdomain in Home Settings, add the TXT and CNAME records shown, and click Verify. Happier handles HTTPS certificates automatically, and setting your custom domain from the start means your devices will not need to pair again if you move to self-hosting later.',
        ],
        [
          'Can I SSH into my Hosted Home or install custom server plugins?',
          'No. Hosted Homes are managed appliances without direct SSH, direct SQLite shell access, pinned older versions, or custom server-side plugins. If you want full root control, self-hosting the same MIT-licensed server is free.',
        ],
        [
          'What happens to my data if I cancel?',
          'At the end of your paid month, Happier takes a final backup and pauses your Home for 30 days. You receive email reminders and can download your full backup archive or reactivate at any point during those 30 days before the data is erased.',
        ],
      ],
    },
  ],
  close: {
    title: 'A Home that keeps itself running.',
    text: 'Join the Happier 0.3 Alpha and keep your sessions on a Home of your own: run it yourself, or let Happier run it for you.',
  },
};
