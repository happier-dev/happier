// MCP servers & Skills, set up once: what you add in Happier on the left, the Happier hub in the middle, the agents on your
// laptop, VPS and sandbox on the right, on dotted wires. Shared by /features/agents (#tools-skills) and /features/plugins
// (#configure-once), so both pages render this one component. Usage in a custom section:
//   html: toolsHubHTML(), mount: mountToolsHub
// The dotted-wire stage (`wireStage`) also carries /features/agents #providers-hub; that markup links TOOLS_HUB_CSS too.
// The markup links its own stylesheet (/r11/styles/components/tools-hub.css).
import { paintDotIcon, DOT_ICONS } from './doticon.js';
import { paintMarks } from './marks-r11.js';
import { theme } from './runtime.ts';
import { reserveHTML } from './reserve.js';

export const TOOLS_HUB_CSS =
  '<link rel="stylesheet" href="/r11/styles/components/tools-hub.css">';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) =>
  `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) =>
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], {
      size,
      theme: theme(),
      pitch: size < 40 ? 1.8 : 2.4,
      depth: 0.9,
      accent: 0.5,
    });
  });
const CHECK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Three tabs over one stage, each a genuinely different set: MCP servers (per-tool Off / Ask / Allow, keys from saved
   secrets), Skills, and what Happier found in your agents' own configs (each with Adopt). The "Where it's on" rule under
   the hub decides what each session gets; a session the rule leaves something out of says so, which is the "why". */
const TS = {
  mcp: {
    tab: 'MCP servers',
    icon: 'server',
    head: 'MCP servers · set up once',
    items: [
      {
        mark: 'github',
        name: 'GitHub',
        meta: 'merge_pull_request',
        perm: 'ask',
      },
      {
        mark: 'postgres',
        name: 'Postgres',
        meta: 'query · key from your saved secrets',
        perm: 'allow',
      },
      {
        mark: 'linear',
        name: 'Linear',
        meta: 'signed in once, on every machine',
      },
      { mark: 'sentry', name: 'Sentry', meta: 'errors and traces' },
      { icon: 'browser', name: 'Playwright', meta: 'drives a real browser' },
      {
        icon: 'server',
        name: 'Your own MCP',
        meta: 'any HTTP or stdio server',
      },
    ],
    hub: '6 MCP servers',
    hubSub:
      'On 3 machines. Keys come from your saved secrets, never a config file.',
    rule: 'every agent · Postgres only in acme-web',
    got: '6 MCP servers',
    gets: {
      antigravity: {
        got: '5 MCP servers',
        why: 'No Postgres in billing',
      },
    },
    status:
      'Six MCP servers, set up once. Each tool can be Off, Ask or Allow, and each session shows what it gets and why.',
  },
  skills: {
    tab: 'Skills',
    icon: 'bookmark',
    head: 'Skills · set up once',
    items: [
      { icon: 'review', name: 'PR review checklist', meta: '$pr-review' },
      { icon: 'rocket', name: 'Release prep', meta: '$release-prep' },
      { icon: 'database', name: 'Database migrations', meta: '$db-migrations' },
      {
        icon: 'markdown',
        name: 'Team code style',
        meta: 'attached to every session',
      },
    ],
    hub: '4 Skills',
    hubSub: 'Attached to every session, or run one with $ in any agent.',
    rule: 'every agent · Release prep only on your own machines',
    got: '4 Skills',
    gets: {
      opencode: { got: '3 Skills', why: 'No Release prep here' },
    },
    status:
      'Four Skills, written once. Team code style rides along with every session; type $ in any agent to run the others.',
  },
  found: {
    tab: 'Found on your machines',
    icon: 'search',
    head: 'Found in your agents’ own configs',
    items: [
      {
        icon: 'browser',
        name: 'Playwright',
        meta: 'MCP · in Claude Code, mac-studio',
        adopt: true,
      },
      {
        icon: 'folder',
        name: 'Filesystem',
        meta: 'MCP · in Codex, vps-fra',
        adopt: true,
      },
      {
        mark: 'sentry',
        name: 'Sentry',
        meta: 'MCP · in Cursor, MacBook Pro',
        adopt: true,
      },
      {
        icon: 'palette',
        name: 'frontend-design',
        meta: 'skill · in ~/.claude/skills',
        adopt: true,
      },
      {
        icon: 'markdown',
        name: 'changelog',
        meta: 'skill · in ~/.codex/skills',
        adopt: true,
      },
    ],
    hub: '5 found',
    hubSub:
      'Detected on your 3 machines, nothing changed. Adopt one and every agent gets it.',
    rule: 'set once you adopt it',
    got: 'what you adopt',
    status:
      'Happier found three MCP servers and two skills you already use. Adopt one and Claude Code, Codex, Antigravity and OpenCode all get it.',
  },
};
const TS_AGENTS = [
  { id: 'claude', name: 'Claude Code', where: 'MacBook Pro · acme-web' },
  { id: 'codex', name: 'Codex', where: 'MacBook Pro · acme-web' },
  { id: 'antigravity', name: 'Antigravity', where: 'vps-fra · billing' },
  { id: 'opencode', name: 'OpenCode', where: 'Sandbox · acme-web' },
];
const tsGot = (k, a) =>
  (TS[k].gets && TS[k].gets[a.id]) || { got: TS[k].got, why: '' };
const tsPerm = (p, name) =>
  `<span class="ts__perm" role="group" aria-label="${esc(name)} tool permission">${['off', 'ask', 'allow'].map((v) => `<button type="button" aria-pressed="${v === p}" data-ts-perm="${v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</span>`;
const tsSourcesHTML = (k) =>
  TS[k].items
    .map(
      (it, i) =>
        `<li class="ts__item${it.perm ? ' ts__item--perm' : ''}" data-ts-src style="--i:${i}">${it.mark ? dotMark(it.mark, 22) : dotIcon(it.icon, 22)}<span><b>${esc(it.name)}</b><small>${esc(it.meta)}</small></span>${it.perm ? tsPerm(it.perm, `${it.name} ${it.meta.split(' ')[0]}`) : ''}${it.adopt ? `<button type="button" class="ts__adopt" data-ts-adopt aria-pressed="false" aria-label="Adopt ${esc(it.name)}">Adopt</button>` : ''}</li>`,
    )
    .join('');
const tsAgentsHTML = (k) =>
  TS_AGENTS.map((a, i) => {
    const g = tsGot(k, a);
    return `<li class="ts__item ts__agent" data-ts-dst${g.why ? ' data-ts-why' : ''} style="--i:${i}">${dotMark(a.id, 22)}<span><b>${a.name}</b><small>${esc(g.why || a.where)}</small></span><em class="ts__got" data-ts-got>${esc(g.got)}</em></li>`;
  }).join('');

/* The stage keeps the height of its tallest tab: the live tab's set (`data-ts-set`) sits over invisible copies of every
   tab's set (engines/reserve.js), and so do the hub's counts and the status line. Ghost rows carry no `data-ts-src`, so
   wires reach only the live rows. `setHTML(k)` is one tab's heading and list. */
export const srcColHTML = (keys, live, setHTML) =>
  `<div class="ts__col ts__src ed-reserve"><div class="ts__set" data-ts-set data-k="${live}">${setHTML(live)}</div>${reserveHTML(
    keys.map((k) => `<div class="ts__set" data-k="${k}">${setHTML(k).replaceAll(' data-ts-src', '')}</div>`),
    'div',
  )}</div>`;
const reserved = (attr, now, all, tag = 'span') =>
  `<${tag} class="ed-reserve"><span ${attr}>${now}</span>${reserveHTML(all)}</${tag}>`;
const tsSetHTML = (k) =>
  `<p class="ts__h">${TS[k].head}</p><ul class="ts__list">${tsSourcesHTML(k)}</ul>`;
const TS_KEYS = Object.keys(TS);
// Every status line: each tab's, then each tool permission's and each Adopt's (see the list's click handler).
const permSay = (name, tool, v) =>
  ({
    off: `${name} ${tool} is Off: no agent sees it.`,
    ask: `${name} ${tool} asks first: every agent waits for your tap before it runs.`,
    allow: `${name} ${tool} is allowed: it runs without asking, in every agent.`,
  })[v];
const adoptSay = (name) =>
  `${name} adopted. Claude Code, Codex, Antigravity and OpenCode get it on every machine.`;
const TS_SAYS = TS_KEYS.flatMap((k) => [
  TS[k].status,
  ...TS[k].items.flatMap((it) => [
    ...(it.perm ? ['off', 'ask', 'allow'].map((v) => permSay(it.name, it.meta.split(' ')[0], v)) : []),
    ...(it.adopt ? [adoptSay(it.name)] : []),
  ]),
]).map(esc);

export const toolsHubHTML =
  () => `${TOOLS_HUB_CSS}<div class="ts" data-ts data-tab="mcp">
    <div class="ts__top" data-quiet>
      <div class="ed-seg ts__tabs" role="tablist" aria-label="What you set up once">
        ${Object.entries(TS)
          .map(
            ([k, T], i) =>
              `<button type="button" role="tab" id="ts-tab-${k}" aria-selected="${i === 0}" aria-controls="ts-panel"${i ? ' tabindex="-1"' : ''} data-ts-tab="${k}">${dotIcon(T.icon, 16)}${esc(T.tab)}</button>`,
          )
          .join('')}
      </div>
    </div>
    <div class="ed-plate ts__stage" id="ts-panel" role="tabpanel" aria-labelledby="ts-tab-mcp" data-palette="lagoon" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <svg class="ts__wires" aria-hidden="true" data-ts-wires></svg>
      ${srcColHTML(TS_KEYS, 'mcp', tsSetHTML)}
      <div class="ts__hub" data-ts-hub>${dotIcon('homes', 34)}<b>Happier</b>${reserved('data-ts-hubn', TS.mcp.hub, TS_KEYS.map((k) => TS[k].hub), 'strong')}${reserved('data-ts-hubsub', TS.mcp.hubSub, TS_KEYS.map((k) => TS[k].hubSub), 'small')}<p class="ts__rule"><b>Where it’s on</b>${reserved('data-ts-rule', TS.mcp.rule, TS_KEYS.map((k) => TS[k].rule))}</p></div>
      <div class="ts__col ts__dst"><p class="ts__h">What each session gets</p><ul class="ts__list" data-ts-dsts>${tsAgentsHTML('mcp')}</ul></div>
    </div>
    <p class="ts__status ed-reserve" data-quiet><span aria-live="polite" data-ts-status>${TS.mcp.status}</span>${reserveHTML(TS_SAYS)}</p>
  </div>`;

/* The dotted-wire stage: sources (`.ts__src [data-ts-src]`) → hub (`.ts__hub`) → destinations (`.ts__dst [data-ts-dst]`),
   on `.ts__wires`. It redraws on resize and pulses once when first on screen; callers redraw and pulse again after swapping
   the sources. */
export function wireStage(root) {
  const q = (s) => root.querySelector(s),
    qa = (s) => [...root.querySelectorAll(s)];
  const stage = q('.ts__stage'),
    svg = q('.ts__wires'),
    hub = q('.ts__hub'),
    list = q('.ts__src .ts__list');
  const NS = 'http://www.w3.org/2000/svg';
  let timers = [];

  // Wires: from each source to the hub and from the hub to each agent, measured from the live layout. Side by side they
  // are horizontal curves; stacked (phone width) they run top to bottom.
  const draw = () => {
    const S = stage.getBoundingClientRect();
    if (!S.width) return;
    const rel = (r) => ({
      l: r.left - S.left,
      r: r.right - S.left,
      t: r.top - S.top,
      b: r.bottom - S.top,
      cx: r.left - S.left + r.width / 2,
      cy: r.top - S.top + r.height / 2,
    });
    const H = rel(hub.getBoundingClientRect());
    const srcs = qa('[data-ts-src]').map((n) => rel(n.getBoundingClientRect()));
    const dsts = qa('[data-ts-dst]').map((n) => rel(n.getBoundingClientRect()));
    const side = srcs.length && H.l >= srcs[0].r - 2;
    const curve = (a, b) =>
      side
        ? `M${a.x} ${a.y}C${a.x + (b.x - a.x) * 0.5} ${a.y} ${a.x + (b.x - a.x) * 0.5} ${b.y} ${b.x} ${b.y}`
        : `M${a.x} ${a.y}C${a.x} ${a.y + (b.y - a.y) * 0.5} ${b.x} ${a.y + (b.y - a.y) * 0.5} ${b.x} ${b.y}`;
    const wires = [];
    if (side) {
      srcs.forEach((s, i) =>
        wires.push({
          d: curve(
            { x: s.r + 6, y: s.cy },
            { x: H.l - 6, y: H.cy + (i - (srcs.length - 1) / 2) * 6 },
          ),
          leg: 'in',
          i,
        }),
      );
      dsts.forEach((t, i) =>
        wires.push({
          d: curve(
            { x: H.r + 6, y: H.cy + (i - (dsts.length - 1) / 2) * 6 },
            { x: t.l - 6, y: t.cy },
          ),
          leg: 'out',
          i,
        }),
      );
    } else {
      // Stacked, one wire in and one wire out: per-agent wires would run behind the stacked agent rows.
      const L = rel(list.getBoundingClientRect()),
        D = rel(q('.ts__dst').getBoundingClientRect());
      wires.push({
        d: curve({ x: L.cx, y: L.b + 6 }, { x: H.cx, y: H.t - 6 }),
        leg: 'in',
        i: 0,
      });
      wires.push({
        d: curve({ x: H.cx, y: H.b + 6 }, { x: D.cx, y: D.t - 6 }),
        leg: 'out',
        i: 0,
      });
    }
    svg.setAttribute('viewBox', `0 0 ${S.width} ${S.height}`);
    // Per wire: a soft band (keeps it legible over the plate art), the drifting dots, and the pulse.
    svg.replaceChildren(
      ...wires.flatMap((w) =>
        ['ts__u', 'ts__w', 'ts__p'].map((cls) => {
          const p = document.createElementNS(NS, 'path');
          p.setAttribute('d', w.d);
          p.setAttribute('class', `${cls} ${cls}--${w.leg}`);
          p.style.setProperty('--i', w.i);
          if (cls === 'ts__p') p.setAttribute('pathLength', '100');
          return p;
        }),
      ),
    );
  };

  // One pass of the pulse: into the hub, then out to every agent, then each agent shows the new set.
  const pulse = () => {
    timers.forEach(clearTimeout);
    timers = [];
    if (reduced()) {
      root.dataset.flow = 'done';
      return;
    }
    root.dataset.flow = '';
    void root.offsetWidth;
    root.dataset.flow = 'run';
    timers.push(
      setTimeout(() => {
        root.dataset.flow = 'done';
      }, 1900),
    );
  };

  new ResizeObserver(() => draw()).observe(stage);
  let seen = false;
  new IntersectionObserver(
    ([e]) => {
      if (e.isIntersecting && !seen) {
        seen = true;
        draw();
        pulse();
      }
    },
    { threshold: 0.3 },
  ).observe(stage);
  draw();
  return { draw, pulse };
}

/** Arrow keys, Home and End move between a tablist's tabs; `pick(tab)` selects and focuses one. */
export const armTabKeys = (tabs, pick) =>
  tabs.forEach((b, i) =>
    b.addEventListener('keydown', (e) => {
      const n = tabs.length,
        j = {
          ArrowLeft: (i - 1 + n) % n,
          ArrowRight: (i + 1) % n,
          Home: 0,
          End: n - 1,
        }[e.key];
      if (j === undefined) return;
      e.preventDefault();
      pick(tabs[j]);
    }),
  );

export function mountToolsHub(sec) {
  const root = sec.querySelector('[data-ts]');
  if (!root) return;
  const q = (s) => root.querySelector(s),
    qa = (s) => [...root.querySelectorAll(s)];
  const stage = q('.ts__stage'),
    set = q('[data-ts-set]'),
    list = set.querySelector('.ts__list'),
    dsts = q('[data-ts-dsts]');
  const tabs = qa('[data-ts-tab]');
  const { draw, pulse } = wireStage(root);
  let tab = 'mcp';

  const select = (k, focus = false) => {
    if (k === tab && !focus) return;
    tab = k;
    const T = TS[k];
    tabs.forEach((b) => {
      const on = b.dataset.tsTab === k;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    stage.setAttribute('aria-labelledby', `ts-tab-${k}`);
    root.dataset.tab = k;
    set.dataset.k = k;
    set.querySelector('.ts__h').textContent = T.head;
    list.innerHTML = tsSourcesHTML(k);
    dsts.innerHTML = tsAgentsHTML(k);
    q('[data-ts-hubn]').textContent = T.hub;
    q('[data-ts-hubsub]').textContent = T.hubSub;
    q('[data-ts-rule]').textContent = T.rule;
    q('[data-ts-status]').textContent = T.status;
    // The new rows carry fresh canvases: paint them here. Later theme repaints find them in the DOM.
    [list, dsts].forEach((el) => {
      paintMarks(el, theme());
      paintIcons(el);
    });
    requestAnimationFrame(() => {
      draw();
      pulse();
    });
  };

  // Per-tool permission and Adopt, both live in the list (rebuilt on every tab change, so one delegated listener).
  list.addEventListener('click', (e) => {
    const p = e.target.closest('[data-ts-perm]');
    if (p) {
      p.parentElement
        .querySelectorAll('[data-ts-perm]')
        .forEach((b) => b.setAttribute('aria-pressed', String(b === p)));
      const name = p.closest('.ts__item').querySelector('b').textContent,
        tool = p
          .closest('.ts__item')
          .querySelector('small')
          .textContent.split(' ')[0];
      q('[data-ts-status]').textContent = permSay(name, tool, p.dataset.tsPerm);
      return;
    }
    const a = e.target.closest('[data-ts-adopt]');
    if (a && a.getAttribute('aria-pressed') !== 'true') {
      a.setAttribute('aria-pressed', 'true');
      a.innerHTML = `${CHECK}Adopted`;
      const n = qa('[data-ts-adopt][aria-pressed="true"]').length;
      qa('[data-ts-got]').forEach((g) => {
        g.textContent = `${n} adopted`;
      });
      q('[data-ts-status]').textContent = adoptSay(
        a.closest('.ts__item').querySelector('b').textContent,
      );
      pulse();
    }
  });

  tabs.forEach((b) =>
    b.addEventListener('click', () => select(b.dataset.tsTab)),
  );
  armTabKeys(tabs, (b) => select(b.dataset.tsTab, true));
}
