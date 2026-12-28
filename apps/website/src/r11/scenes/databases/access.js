import { paintDotIcon, DOT_ICONS } from '../../engines/doticon.js';
import { paintMarks } from '../../engines/marks-r11.js';
import { reserveHTML } from '../../engines/reserve.js';
import { theme } from '../../engines/runtime.ts';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── Living demo: who can change each database (#agent-access-sim) ──────────────────────────────────────────────────────
   Mirrors the one access decision in packages/databases/src/access.ts: a person writes when the target owner says so
   (Environment "Who can edit database rows": Off · Project managers · Everyone in the project · Chosen people, where
   Chosen people are accounts, Teams or Team groups); an agent (any agent session, Bots included) gets the lesser of its
   person's access and the database's agent level (None · Read · Read and write, asks first · Read and write, no approval).
   On your own laptop the worktree's runner can edit. Labels follow the UI translations; the people and the shop are examples. */
const DB_ENVS = {
  prod: {
    tab: 'Production', db: 'shop-db', engine: 'PostgreSQL 16 · shop',
    editing: true, mode: 'chosen', agents: 'read', changes: null,
    editors: ['maya', 'priya'],
    chosen: [
      ['MA', 'Maya', 'owner', 'Can always edit and change access'],
      ['PL', 'Platform', 'Team · 6 people', 'Everyone in the Team, as it changes'],
      ['OC', 'On-call', 'group · 3 people', 'Priya, Sam, Maya'],
    ],
  },
  staging: {
    tab: 'Staging', db: 'shop-db', engine: 'PostgreSQL 16 · shop',
    editing: true, mode: 'members', agents: 'write', changes: 'ask',
    editors: ['maya', 'priya', 'jonas'],
  },
  laptop: {
    tab: 'Your laptop', db: 'shop_dev', engine: 'PostgreSQL 16 · worktree fix-checkout',
    editing: true, mode: 'runner', agents: 'write', changes: 'none',
    editors: ['priya'],
  },
};
const DB_MODES = [['off', 'Off'], ['managers', 'Project managers'], ['members', 'Everyone in the project'], ['chosen', 'Chosen people']];
const DB_ASKERS = [
  { id: 'priya', label: 'Priya', sub: 'Platform Team', kind: 'person' },
  { id: 'jonas', label: 'Jonas', sub: 'Project member', kind: 'person' },
  { id: 'claude', label: 'Claude Code', sub: 'working for Priya', kind: 'agent', for: 'priya', mark: 'claude' },
  { id: 'bot', label: 'Release captain', sub: 'Jonas’s Bot', kind: 'agent', for: 'jonas', mark: 'codex' },
];
const DB_OPS = [
  { id: 'browse', icon: 'search', title: 'Browse rows and structure', op: 'read' },
  { id: 'explain', icon: 'gauge', title: 'Explain a slow query', op: 'read' },
  { id: 'edit', icon: 'review', title: 'Edit rows', op: 'write' },
  { id: 'sql', icon: 'terminal', title: 'Run SQL that changes data', op: 'write' },
  { id: 'cancel', icon: 'lock', title: 'Cancel a running query', op: 'write' },
];

function decideDb(env, asker, op) {
  const person = asker.kind === 'agent' ? asker.for : asker.id;
  const boss = DB_ASKERS.find((x) => x.id === person).label;
  const mayWrite = env.editing && env.editors.includes(person);
  if (asker.kind === 'agent' && env.agents === 'none') return ['block', 'No access', 'Agents can’t open this database at all.'];
  if (op === 'read') return ['ok', 'Allowed', asker.kind === 'agent' ? 'Results follow the Account’s encryption mode.' : 'Anyone with read access to this database can inspect it.'];
  if (!mayWrite) return ['block', 'Read only', asker.kind === 'agent' ? `Never more than ${boss} can do, and ${boss} isn’t an editor here.` : 'Not one of the people who can edit this database.'];
  if (asker.kind === 'agent' && env.agents === 'read') return ['block', 'Read only', 'Agents can read this database and never change it.'];
  if (asker.kind === 'agent' && env.changes === 'ask') return ['ask', 'Asks first', 'Waits on an approval card that shows the exact SQL.'];
  return ['ok', 'Allowed', asker.kind === 'agent' ? 'You chose no approval for this database.' : 'Changes are reviewed before they apply.'];
}

const segBtns = (items, cur, attr) => items.map(([id, label]) => `<button type="button" ${attr}="${id}" aria-pressed="${id === cur}">${esc(label)}</button>`).join('');

/** Everything render() draws for one database and one asker: the sheet's settings, each operation's verdict and the
 *  summary. The server HTML draws the first (prod, Claude), so the figure has its final height before the script runs. */
const dbaView = (env, asker) => {
  const e = DB_ENVS[env];
  const a = DB_ASKERS.find((x) => x.id === asker);
  const counts = { ok: 0, ask: 0, block: 0 };
  const ops = DB_OPS.map((op) => {
    const [tone, label, why] = decideDb(e, a, op.op);
    counts[tone] += 1;
    return { id: op.id, chip: `ed-chip ed-chip--${tone === 'ok' ? 'live' : tone === 'ask' ? 'needs' : 'fail'}`, label, why };
  });
  const parts = [[counts.ok, 'allowed'], [counts.ask, 'asks first'], [counts.block, 'refused']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
  return {
    e,
    runner: e.mode === 'runner',
    modes: segBtns(DB_MODES, e.mode, 'data-mode'),
    people: (e.chosen || []).map(([ini, name, meta, sub]) => `<li><i class="dba__av dba__av--sq">${ini}</i><span><b>${esc(name)}</b> <em>${esc(meta)}</em><small>${esc(sub)}</small></span></li>`).join('') + (e.chosen ? '<li class="dba__add"><span>+ Add people, groups or Teams</span></li>' : ''),
    agents: segBtns([['none', 'None'], ['read', 'Read'], ['write', 'Read and write']], e.agents, 'data-ag'),
    changes: segBtns([['ask', 'Ask first'], ['none', 'No approval']], e.changes, 'data-ch'),
    ops,
    sum: `${a.label} on ${e.tab.toLowerCase() === 'your laptop' ? 'your laptop' : e.tab}: ${parts.join(' · ')}.`,
  };
};
const DBA_FIRST = dbaView('prod', 'claude');
const dbaOpFirst = (id) => DBA_FIRST.ops.find((o) => o.id === id);
/* Every database × asker the reader can pick. The summary, each operation's reason and its result chip keep the height and
   width of their longest state (engines/reserve.js), and the access sheet draws all three databases in one grid cell with
   only the chosen one visible, so choosing a database or an asker never moves the page. */
const DBA_ALL = Object.keys(DB_ENVS).flatMap((env) => DB_ASKERS.map((a) => dbaView(env, a.id)));
const DBA_LABELS = [...new Set(DBA_ALL.flatMap((v) => v.ops.map((o) => o.label)))];
const dbaInert = (html) => html.replaceAll('<button type="button"', '<button type="button" tabindex="-1" aria-disabled="true"');
const dbaSheetHTML = (env) => {
  const v = dbaView(env, 'claude');
  return `<div class="dba__state" data-env-state="${env}"${env === 'prod' ? ' data-on' : ''}>
      <div class="dba__h">${dotIcon('database', 28)}<span><b>Access to ${esc(v.e.db)}</b><small>${esc(v.e.engine)}</small></span></div>
      <section class="dba__sec">
        <h4>Who can edit database rows</h4>
        ${v.runner ? '<p class="dba__note">Whoever runs this worktree can edit its database. Nobody else can reach it.</p>' : `<div class="ed-seg dba__modes" aria-label="Who can edit">${dbaInert(v.modes)}</div>`}
        ${v.e.mode === 'chosen' ? `<ul class="ed-rail dba__people">${v.people}</ul>` : ''}
      </section>
      <section class="dba__sec">
        <h4>Agents</h4>
        <p class="dba__sub">For every agent working in a session you can see, on any machine. An agent never does more than the person it works for.</p>
        <div class="ed-seg dba__modes" aria-label="Agents">${dbaInert(v.agents)}</div>
        ${v.e.agents === 'write' ? `<div class="dba__row"><span>Agent changes</span><div class="ed-seg">${dbaInert(v.changes)}</div></div>` : ''}
      </section>
    </div>`;
};

export const html = `<div class="dba" data-dba>
  <div class="dba__bar">
    <div class="ed-seg" role="radiogroup" aria-label="Database">${Object.entries(DB_ENVS).map(([id, e], i) => `<button type="button" role="radio" data-env="${id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(e.tab)}</button>`).join('')}</div>
    <p class="dba__hint">Your Home checks these rules on every request, for people, agents and Bots alike.</p>
  </div>
  <div class="dba__grid">
    <div class="dba__sheet card">${Object.keys(DB_ENVS).map(dbaSheetHTML).join('')}
    </div>
    <div class="dba__out">
      <p class="dba__k">Who is asking</p>
      <div class="dba__askers" role="radiogroup" aria-label="Who is asking">${DB_ASKERS.map((a, i) => `<button type="button" role="radio" class="dba__asker" data-asker="${a.id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${a.mark ? `<canvas data-mark="${a.mark}" data-size="22" aria-hidden="true"></canvas>` : `<i class="dba__av">${a.label[0]}</i>`}<span><b>${esc(a.label)}</b><small>${esc(a.sub)}</small></span></button>`).join('')}</div>
      <p class="dba__sum ed-reserve"><span data-dba-sum aria-live="polite">${esc(DBA_FIRST.sum)}</span>${reserveHTML(DBA_ALL.map((v) => esc(v.sum)))}</p>
      <ul class="dba__list">${DB_OPS.map((o) => `
        <li class="dba__op" data-op="${o.id}">${dotIcon(o.icon, 24)}<div class="dba__txt"><b>${esc(o.title)}</b><p class="ed-reserve"><span data-why>${esc(dbaOpFirst(o.id).why)}</span>${reserveHTML(DBA_ALL.map((v) => esc(v.ops.find((x) => x.id === o.id).why)))}</p></div><span class="${dbaOpFirst(o.id).chip}" data-badge><i aria-hidden="true"></i><span class="ed-reserve"><span data-badge-label>${esc(dbaOpFirst(o.id).label)}</span>${reserveHTML(DBA_LABELS.map(esc))}</span></span></li>`).join('')}
      </ul>
    </div>
  </div>
</div>`;

export function mount(sec) {
  const el = sec.querySelector('[data-dba]');
  if (!el) return;
  const envBtns = [...el.querySelectorAll('[data-env]')];
  const askBtns = [...el.querySelectorAll('[data-asker]')];
  let env = 'prod';
  let asker = 'claude';

  const paintIcons = () => {
    el.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
      const size = +c.dataset.size;
      paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 32 ? 1.8 : 2.2, depth: 0.9, accent: 0.5 });
    });
    paintMarks(el, theme());
  };
  const radio = (btns, attr, cur) => btns.forEach((b) => { const on = b.dataset[attr] === cur; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });

  const render = (animate) => {
    const v = dbaView(env, asker);
    radio(envBtns, 'env', env);
    radio(askBtns, 'asker', asker);
    el.querySelectorAll('[data-env-state]').forEach((st) => st.toggleAttribute('data-on', st.dataset.envState === env));

    el.querySelectorAll('[data-op]').forEach((row) => {
      const o = v.ops.find((x) => x.id === row.dataset.op);
      const badge = row.querySelector('[data-badge]');
      badge.className = o.chip;
      badge.querySelector('[data-badge-label]').textContent = o.label;
      row.querySelector('[data-why]').textContent = o.why;
      if (animate) { row.classList.remove('is-flip'); void row.offsetWidth; row.classList.add('is-flip'); }
    });
    el.querySelector('[data-dba-sum]').textContent = v.sum;
    paintIcons();
  };

  const wire = (btns, attr, set) => btns.forEach((b, i) => {
    b.addEventListener('click', () => { set(b.dataset[attr]); render(true); });
    b.addEventListener('keydown', (ev) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
      if (!d) return;
      ev.preventDefault();
      const nb = btns[(i + d + btns.length) % btns.length];
      set(nb.dataset[attr]); render(true); nb.focus();
    });
  });
  wire(envBtns, 'env', (v) => { env = v; });
  wire(askBtns, 'asker', (v) => { asker = v; });
  render(false);
  new MutationObserver(() => paintIcons()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
