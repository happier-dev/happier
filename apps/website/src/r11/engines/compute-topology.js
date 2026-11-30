// Compute topology: one interactive map of where sessions run. You (phone, laptop, browser) at the top, wired to every
// computer a workspace uses: your laptop (direct sessions plus a local Docker sandbox), your own Hetzner server running
// Docker with one sandbox per session, a Vercel Sandbox created on Send, and a team server where each member's sessions
// run in their own sandbox. Pick a computer to see what runs there.
//
// Reusable: any feature page renders `computeTopologyHTML(opts)` inside a custom section and calls
// `mountComputeTopology(sec)` from that section's `mount`. The markup links its own stylesheet, so no page CSS is needed.
//   opts.id       unique id prefix when a page shows the map more than once (default 'ctp')
//   opts.nodes    which computers to show, in order: any of 'laptop', 'server', 'cloud', 'team' (default all four)
//   opts.initial  the computer selected at first (default the first in `nodes`)
//   opts.label    accessible name of the picker (default 'Where your sessions run')
//   opts.detail   per-node overrides for the side panel, e.g. { team: { title, text, facts: [..], link: { href, label } } }
// Other code can select a computer: `root.dispatchEvent(new CustomEvent('ctp:pick', { detail: 'server' }))`, or give any
// link `data-ctp-pick="server"` plus `href="#<section id>"` and call `bindComputeTopologyLinks(scope)`.
import { theme } from './runtime.ts';
import { paintMarks } from './marks-r11.js';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotMark = (id, size) =>
  `<canvas data-mark="${esc(id)}" data-size="${size}" aria-hidden="true"></canvas>`;

const SVG = {
  laptop:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2 19h20"/></svg>',
  phone:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 18h2"/></svg>',
  browser:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 9h18"/></svg>',
  server:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="17" height="7" rx="1.6"/><rect x="3.5" y="13" width="17" height="7" rx="1.6"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  cube: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>',
  person:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  arrow:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
};
const svg = (n) => `<span class="ctp-svg">${SVG[n] || SVG.server}</span>`;

const STATE = {
  run: 'Running',
  wait: 'Waiting for you',
  boot: 'Starting…',
  sched: 'Tonight 02:00',
};

// Each computer: what it is, the sandboxes on it, the sessions inside them, and what the side panel explains.
export const TOPOLOGY_NODES = {
  laptop: {
    kind: 'Your laptop',
    icon: 'laptop',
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
      title: 'Your laptop',
      text: 'Everyday sessions run straight on your Mac, with your own tools, simulators and Git setup. Risky or unattended work goes into a Docker or Lima sandbox on the same laptop.',
      facts: [
        'Direct sessions use the setup you already have',
        'Local sandboxes get a copy of your files, never your folders',
        'Leaving? Hand a live session to a server and close the lid',
      ],
      link: {
        href: '/features/machines#handoff',
        label: 'Hand a session to a server',
      },
    },
  },
  server: {
    kind: 'Your server',
    mark: 'hetzner',
    name: 'hz-build',
    meta: 'Hetzner CX42 · Docker',
    groups: [
      {
        box: 'Sandbox',
        sessions: [['claude', 'Run the end-to-end suite', 'run']],
      },
      { box: 'Sandbox', sessions: [['codex', 'Upgrade to React 19', 'run']] },
      {
        box: 'Sandbox',
        sessions: [['opencode', 'Nightly dependency check', 'sched']],
      },
    ],
    detail: {
      title: 'A server you own or rent',
      text: 'A Hetzner or DigitalOcean server, or your own hardware, runs Docker. Each session gets its own sandbox on it, so long test runs and builds keep going while your laptop sleeps.',
      facts: [
        'Always on: sessions keep running when you close the lid',
        'One sandbox per session, removed on archive or kept warm',
        'The provider bills the server; Happier shows the price before you confirm',
      ],
      link: { href: '/features/servers', label: 'Set up and harden a server' },
    },
  },
  cloud: {
    kind: 'Cloud sandbox',
    mark: 'vercel',
    name: 'Vercel Sandbox',
    meta: 'Created on Send · deleted on archive',
    groups: [
      {
        box: 'Sandbox for this session',
        sessions: [['claude', 'Try the Postgres 17 migration', 'boot']],
      },
    ],
    detail: {
      title: 'A cloud sandbox for one session',
      text: 'Nothing exists while you write. Press Send and a Vercel Sandbox is created for this session, then deleted when you archive it.',
      facts: [
        'Costs nothing while you draft',
        'Start one from your phone or browser, no laptop needed',
        'Also E2B, Daytona, Upstash Box, Modal and more',
      ],
      link: {
        href: '/features/machines#lazy-start',
        label: 'See how a cloud sandbox starts',
      },
    },
  },
  team: {
    kind: 'Team server',
    icon: 'server',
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
      title: 'One server for the whole team',
      text: 'Your team shares one server. Every session runs in its own sandbox, so members never see each other’s files, and the cloud keys stay with the team instead of being handed out.',
      facts: [
        'Members start sandboxes from presets the team approved',
        'The team sets how many each person can create and how long they live',
        'Nobody needs the cloud account’s keys to use it',
      ],
      link: { href: '/features/teams', label: 'Share compute with your team' },
    },
  },
};
const ORDER = ['laptop', 'server', 'cloud', 'team'];

const glyph = (n, size) => (n.mark ? dotMark(n.mark, size) : svg(n.icon));

const sceneHTML = (n) =>
  `<span class="ctp-scene">${n.groups
    .map(
      (g) =>
        `<span class="ctp-grp${g.box ? ' is-box' : ''}${g.person ? ' is-person' : ''}">${
          g.box
            ? `<span class="ctp-grp__label">${svg(g.person ? 'person' : 'cube')}${esc(g.box)}</span>`
            : ''
        }${g.sessions
          .map(
            ([agent, title, st]) =>
              `<span class="ctp-sess" data-st="${st}"${st === 'boot' ? ' data-ctp-boot' : ''}><span class="ctp-sess__mark">${dotMark(agent, 16)}</span><span class="ctp-sess__t">${esc(
                title,
              )}</span><span class="ctp-sess__st" data-ctp-st>${esc(STATE[st])}</span></span>`,
          )
          .join('')}</span>`,
    )
    .join('')}</span>`;

const headHTML = (n) =>
  `<span class="ctp-head"><span class="ctp-head__ico">${glyph(n, 20)}</span><span class="ctp-head__who"><b>${esc(n.name)}</b><small>${esc(
    n.meta,
  )}</small></span></span>`;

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
  <div class="ctp-hub">
    <span class="ctp-hub__card"><span class="ctp-hub__devs">${svg('phone')}${svg('laptop')}${svg('browser')}</span><span><b>You</b><small>From your phone, laptop or browser</small></span></span>
    <span class="ctp-hub__lock">${svg('lock')}End-to-end encrypted</span>
  </div>
  <svg class="ctp-wires" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${wires}</svg>
  <div class="ctp-nodes" role="radiogroup" aria-label="${esc(opts.label || 'Where your sessions run')}">${keys
    .map((k) => {
      const nd = node(k);
      return `<button type="button" class="ctp-node" role="radio" id="${id}-n-${k}" data-ctp-node="${k}" aria-checked="${k === initial}" tabindex="${k === initial ? 0 : -1}">
      <span class="ctp-node__kind">${esc(nd.kind)}</span>${headHTML(nd)}${sceneHTML(nd)}</button>`;
    })
    .join('')}
  </div>
  <div class="ctp-detail" aria-live="polite">${keys
    .map((k) => {
      const nd = node(k);
      const d = nd.detail;
      return `<div class="ctp-detail__panel" data-ctp-panel="${k}"${k === initial ? ' data-on' : ' hidden'}>
      <div class="ctp-detail__scene" aria-hidden="true">${headHTML(nd)}${sceneHTML(nd)}</div>
      <div class="ctp-detail__copy"><p class="ctp-detail__kind">${esc(nd.kind)}</p><h3>${esc(d.title)}</h3><p>${esc(d.text)}</p>
        <ul>${d.facts.map((f) => `<li>${svg('check')}${esc(f)}</li>`).join('')}</ul>
        ${d.link ? `<a class="ctp-detail__link" href="${esc(d.link.href)}">${esc(d.link.label)}${svg('arrow')}</a>` : ''}</div>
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
  paintMarks(root, theme());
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
      p.hidden = !on;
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
      b.querySelector('[data-ctp-st]').textContent = starting
        ? STATE.run
        : STATE.boot;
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
