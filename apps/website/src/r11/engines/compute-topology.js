// Compute topology: one interactive map of where sessions run. Your phone at the top, wired to every computer a workspace uses, each
// drawn with the agents that work on it at this moment: your laptop, your own server with its sandboxes, a cloud sandbox several agents
// share, and a team server where each member's sessions run in their own sandbox. In the drawing a box is always a sandbox. Pick a computer
// to read what runs there.
//
// Reusable: any feature page renders `computeTopologyHTML(opts)` inside a custom section and calls
// `mountComputeTopology(sec)` from that section's `mount`. The markup links its own stylesheet, so no page CSS is needed.
//   opts.id       unique id prefix when a page shows the map more than once (default 'ctp')
//   opts.nodes    which computers to show, in order: any of 'laptop', 'server', 'cloud', 'team' (default all four)
//   opts.initial  the computer selected at first (default the first in `nodes`)
//   opts.label    accessible name of the picker (default 'Where your sessions run')
//   opts.detail   per-node overrides for the words under the map, e.g. { team: { text, link: { href, label } } }; the text is one short line
// Other code can select a computer: `root.dispatchEvent(new CustomEvent('ctp:pick', { detail: 'server' }))`, or give any
// link `data-ctp-pick="server"` plus `href="#<section id>"` and call `bindComputeTopologyLinks(scope)`.
import { treeMark } from './tree-mark.js';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const logo = (id) => `<i class="ctp-logo" data-who="${esc(id)}">${treeMark(id)}</i>`;

const SVG = {
  laptop:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2 19h20"/></svg>',
  phone:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 18h2"/></svg>',
  browser:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 9h18"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  arrow:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
};
const svg = (n) => `<span class="ctp-svg">${SVG[n]}</span>`;

const STATE = {
  run: 'Running',
  wait: 'Waiting for you',
  boot: 'Starting…',
  sched: 'Tonight 02:00',
};

// Each computer: what it is, the sandboxes on it, the sessions inside them, and the one line and link under the map.
export const TOPOLOGY_NODES = {
  laptop: {
    kind: 'Your laptop',
    name: 'maya-mbp',
    meta: 'macOS · online',
    groups: [
      { sessions: [['claude', 'Fix the login redirect', 'run']] },
      {
        box: 'Docker sandbox',
        sessions: [['codex', 'Try the new billing flow', 'wait']],
      },
    ],
    detail: {
      text: 'Everyday work uses your own tools, and risky work a sandbox on the same laptop.',
      link: {
        href: '/features/machines#handoff',
        label: 'Hand a session to a server',
      },
    },
  },
  server: {
    kind: 'Your server',
    name: 'hz-build',
    meta: 'Hetzner CX42 · Docker',
    groups: [
      {
        box: 'Sandbox, kept',
        sessions: [
          ['claude', 'Run the end-to-end suite', 'run'],
          ['codex', 'Fix what it finds', 'run'],
        ],
      },
      { box: 'Sandbox', sessions: [['codex', 'Upgrade to React 19', 'run']] },
      {
        box: 'Sandbox',
        sessions: [['opencode', 'Nightly dependency check', 'sched']],
      },
    ],
    detail: {
      text: 'Long test runs and builds keep going while your laptop sleeps.',
      link: { href: '/features/servers', label: 'Set up and harden a server' },
    },
  },
  cloud: {
    kind: 'Cloud sandbox',
    name: 'Vercel Sandbox',
    meta: 'Created on Send',
    groups: [
      {
        box: 'Sandbox',
        sessions: [
          ['claude', 'Try the Postgres 17 migration', 'boot'],
          ['codex', 'Compare the query plans', 'run'],
          ['opencode', 'Write the way back', 'run'],
        ],
      },
    ],
    detail: {
      text: 'Nothing exists while you write. Then several agents can work in it side by side.',
      link: {
        href: '/features/machines#lazy-start',
        label: 'See how a cloud sandbox starts',
      },
    },
  },
  team: {
    kind: 'Team server',
    name: 'acme-shared',
    meta: 'Shared with Acme · Docker',
    groups: [
      {
        box: 'Ana',
        person: true,
        sessions: [['claude', 'Review the checkout PR', 'run']],
      },
      {
        box: 'Ben',
        person: true,
        sessions: [['codex', 'Fix the flaky upload test', 'run']],
      },
      {
        box: 'You',
        person: true,
        sessions: [['claude', 'Draft the release notes', 'wait']],
      },
    ],
    detail: {
      text: 'Your team shares one server, and members never see each other’s files.',
      link: { href: '/features/teams', label: 'Share compute with your team' },
    },
  },
};
const ORDER = ['laptop', 'server', 'cloud', 'team'];

/** The computers, 220 by 140, seen from the front. The agents are placed over them. */
const DRAWN = {
  laptop:
    '<rect class="b" x="30" y="6" width="160" height="112" rx="10"/><rect class="s" x="38" y="14" width="144" height="96" rx="4"/><path class="k" d="M10 118h200v5a9 9 0 0 1-9 9H19a9 9 0 0 1-9-9z"/>',
  server:
    '<rect class="b" x="40" y="0" width="140" height="132" rx="10"/><rect class="s" x="48" y="8" width="124" height="116" rx="4"/>',
  cloud:
    '<path class="b" d="M58 132h112a40 40 0 0 0 8-79A56 56 0 0 0 72 40a47 47 0 0 0-14 92z"/>',
};
const FIGURE = { laptop: 'laptop', cloud: 'cloud' };

const figHTML = (k, n) =>
  `<span class="ctp-fig" data-fig="${FIGURE[k] || 'server'}" aria-hidden="true"><svg viewBox="0 0 220 140">${DRAWN[FIGURE[k] || 'server']}</svg><span class="ctp-fig__in">${n.groups
    .map(
      (g) =>
        `<span class="ctp-fig__g${g.box ? ' is-box' : ''}">${g.person ? `<i>${esc(g.box[0])}</i>` : ''}${g.sessions.map(([agent, , st]) => `<span class="ctp-fig__a" data-st="${st}"${st === 'boot' ? ' data-ctp-boot' : ''}>${logo(agent)}</span>`).join('')}</span>`,
    )
    .join('')}</span></span>`;

/** What runs on a computer, as a plain list: where, what, and how it is doing. */
const listHTML = (n) =>
  `<ul class="ctp-list">${n.groups
    .flatMap((g) =>
      g.sessions.map(
        ([agent, title, st], i) =>
          `<li class="ctp-row" data-st="${st}"${st === 'boot' ? ' data-ctp-boot' : ''}>${logo(agent)}<span>${esc(title)}${i ? '' : g.box ? `<small>${esc(g.box)}</small>` : ''}</span><em data-ctp-st>${esc(STATE[st])}</em></li>`,
      ),
    )
    .join('')}</ul>`;

export function computeTopologyHTML(opts = {}) {
  const id = opts.id || 'ctp';
  const keys = (opts.nodes || ORDER).filter((k) => TOPOLOGY_NODES[k]);
  const initial = keys.includes(opts.initial) ? opts.initial : keys[0];
  const node = (k) => {
    const base = TOPOLOGY_NODES[k];
    return { ...base, detail: { ...base.detail, ...(opts.detail?.[k] || {}) } };
  };
  const n = keys.length;
  // Wires from the hub (top centre) to each computer, in a 1000×100 box stretched to the map's width.
  const wires = keys
    .map((k, i) => {
      const x = ((i + 0.5) / n) * 1000;
      return `<path data-ctp-wire="${k}" d="M500 0 C500 55 ${x.toFixed(1)} 45 ${x.toFixed(1)} 100"/>`;
    })
    .join('');
  return `<link rel="stylesheet" href="/r11/styles/components/compute-topology.css">
<div class="ctp" data-ctp data-pick="${initial}" style="--n:${n}">
  <div class="ctp-hub"><span class="ctp-hub__devs">${svg('phone')}${svg('laptop')}${svg('browser')}</span><b>You</b><small>From your phone, laptop or browser</small><span class="ctp-hub__lock">${svg('lock')}End-to-end encrypted</span></div>
  <svg class="ctp-wires" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${wires}</svg>
  <div class="ctp-nodes" role="radiogroup" aria-label="${esc(opts.label || 'Where your sessions run')}">${keys
    .map((k) => {
      const nd = node(k);
      return `<button type="button" class="ctp-node" role="radio" id="${id}-n-${k}" data-ctp-node="${k}" aria-checked="${k === initial}" tabindex="${k === initial ? 0 : -1}">${figHTML(k, nd)}<b>${esc(nd.kind)}</b><small>${esc(nd.name)} · ${esc(nd.meta)}</small></button>`;
    })
    .join('')}
  </div>
  <div class="ctp-detail" aria-live="polite">${keys
    .map((k) => {
      const nd = node(k);
      const d = nd.detail;
      return `<div class="ctp-detail__panel" data-ctp-panel="${k}"${k === initial ? ' data-on' : ' inert'}>
      <p>${esc(d.text)}</p>${listHTML(nd)}
      ${d.link ? `<a class="ctp-detail__link" href="${esc(d.link.href)}">${esc(d.link.label)}${svg('arrow')}</a>` : ''}
    </div>`;
    })
    .join('')}
  </div>
</div>`;
}

export function mountComputeTopology(scope) {
  const root = scope.matches?.('[data-ctp]')
    ? scope
    : scope.querySelector('[data-ctp]');
  if (!root || root.dataset.ctpMounted) return;
  root.dataset.ctpMounted = '1';
  const nodes = [...root.querySelectorAll('[data-ctp-node]')];
  const panels = [...root.querySelectorAll('[data-ctp-panel]')];
  const pick = (k, focus = false) => {
    if (!nodes.some((b) => b.dataset.ctpNode === k)) return;
    root.dataset.pick = k;
    nodes.forEach((b) => {
      const on = b.dataset.ctpNode === k;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus({ preventScroll: true });
    });
    panels.forEach((p) => {
      const on = p.dataset.ctpPanel === k;
      p.toggleAttribute('data-on', on);
      p.inert = !on;
    });
  };
  nodes.forEach((b, i) => {
    b.addEventListener('click', () => pick(b.dataset.ctpNode));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
        e.key
      ];
      if (!d) return;
      e.preventDefault();
      pick(nodes[(i + d + nodes.length) % nodes.length].dataset.ctpNode, true);
    });
  });
  root.addEventListener('ctp:pick', (e) => pick(e.detail));

  // The cloud sandbox boots while the map is on screen: Starting… → Running, then again a little later.
  const boots = [...root.querySelectorAll('[data-ctp-boot]')];
  if (
    !boots.length ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    !('IntersectionObserver' in window)
  )
    return;
  let t = 0;
  const cycle = () => {
    const starting = boots[0].dataset.st === 'boot';
    boots.forEach((b) => {
      b.dataset.st = starting ? 'run' : 'boot';
      const word = b.querySelector('[data-ctp-st]');
      if (word) word.textContent = starting ? STATE.run : STATE.boot;
    });
    t = setTimeout(cycle, starting ? 5200 : 2000);
  };
  new IntersectionObserver(
    (es) => {
      clearTimeout(t);
      if (es.some((e) => e.isIntersecting)) t = setTimeout(cycle, 2000);
    },
    { threshold: 0.25 },
  ).observe(root);
}

// Links elsewhere on a page that should open the map on one computer: `<a href="#topology" data-ctp-pick="server">`.
export function bindComputeTopologyLinks(scope) {
  scope.querySelectorAll('[data-ctp-pick]').forEach((a) => {
    a.addEventListener('click', () => {
      const target =
        document.querySelector(`${a.getAttribute('href') || ''} [data-ctp]`) ||
        document.querySelector('[data-ctp]');
      target?.dispatchEvent(
        new CustomEvent('ctp:pick', { detail: a.dataset.ctpPick }),
      );
    });
  });
}
