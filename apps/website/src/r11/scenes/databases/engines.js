import { paintDotIcon, DOT_ICONS } from '../../engines/doticon.js';
import { paintMarks } from '../../engines/marks-r11.js';
import { theme } from '../../engines/runtime.ts';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── Engines and sources (#engines): what the Workbench does per engine, and where databases come from ───────────────
   Engines: PostgreSQL 14–18, MySQL 8.0/8.4 and MariaDB through the MySQL connection type, and SQLite.
   Plans: postgresql/mysql/sqlite operations.ts. Stats: pg_stat_statements, performance_schema digests,
   SQLite dbstat. Activity cancel: PostgreSQL; lock waits: PostgreSQL & MySQL (InnoDB + metadata locks). Index advice:
   PostgreSQL 16+ with hypopg. Capture proxy: PostgreSQL. Logical backups: PostgreSQL, MySQL, MariaDB (SQLite helper not
   yet published; volume backups cover other services). Targets: databaseTargetIdentityV1.ts. */
const DB_SOURCES = [
  ['terminal', 'Dev databases in your worktrees', 'Found from your running dev servers and Project Setup'],
  ['file', 'SQLite files in worktrees or on your machine', 'Open .sqlite, .db or .sqlite3 from Files read-only, or connect a local file'],
  ['server', 'Databases on your own servers', 'Every Environment you deploy with Happier'],
  ['cloud', 'Neon and Supabase', 'PostgreSQL, with preview branches per pull request'],
  ['rocket', 'Railway', 'PostgreSQL and MySQL'],
  ['key', 'Any connection string', 'Saved as a secret, or used once and never stored; tested before it connects'],
  ['apps', 'More engines from plugins', 'Optional ClickHouse, DuckDB and BigQuery plugins add read-only SQL. Estimate BigQuery cost in Console and set automatic work limits in Account settings.'],
];
const Y = '<span class="dbm__y">Yes</span>';
const N = '<span class="dbm__n">No</span>';
const DB_MATRIX = [
  ['Browse, filter, follow foreign keys', Y, Y, Y],
  ['SQL console with history (desktop, web, iOS, Android)', Y, Y, Y],
  ['Query plans', 'Explain and analyze', 'Explain and analyze', 'Plan'],
  ['Staged edits, reviewed first', Y, Y, Y],
  ['Export rows as CSV or JSON', Y, Y, Y],
  ['Slow statements', Y, 'With Performance Schema', N],
  ['Table and index health', 'Paged, size-ordered', Y, Y],
  ['Live activity & locks', 'See, locks & cancel', 'See & locks (InnoDB on MariaDB)', N],
  ['Index advice', '16+ with hypopg', N, N],
  ['N+1 capture while you build', Y, N, N],
  ['Encrypted backups', 'Logical + volume', 'Logical + volume', 'Volume'],
];

export const html = `<div class="dbm">
  <div class="dbm__src">
    <p class="dbm__k">Where your databases come from</p>
    <ul class="ed-rail">${DB_SOURCES.map(([ic, t, s]) => `<li>${dotIcon(ic, 24)}<span><b>${esc(t)}</b><small>${esc(s)}</small></span></li>`).join('')}</ul>
  </div>
  <div class="dbm__tbl">
    <div class="dbm__tr dbm__tr--head" role="row"><span role="columnheader">What you can do</span><span role="columnheader"><canvas data-mark="postgres" data-size="18" aria-hidden="true"></canvas>PostgreSQL 14–18</span><span role="columnheader">MySQL 8.0 / 8.4 and MariaDB</span><span role="columnheader">SQLite</span></div>
    ${DB_MATRIX.map(([t, ...c]) => `<div class="dbm__tr" role="row"><span role="rowheader">${esc(t)}</span>${c.map((v) => `<span role="cell">${v}</span>`).join('')}</div>`).join('')}
  </div>
</div>`;

export function mount(sec) {
  const el = sec.querySelector('.dbm');
  if (!el) return;
  const paint = () => {
    el.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
      const size = +c.dataset.size;
      paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: 1.8, depth: 0.9, accent: 0.5 });
    });
    paintMarks(el, theme());
  };
  paint();
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
