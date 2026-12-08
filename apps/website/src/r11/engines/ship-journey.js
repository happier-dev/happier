// A steppable journey: the site's step rail (engines/step-rail.js) over one panel per stop, each with its copy and one
// real screen on a plate. Used by /features/servers
// (#ship, #server-story) and /features/deployments (#journey). The markup links its own stylesheet
// (components/ship-journey.css), so no page CSS is needed.
//
// Usage in a page data file:
//   import { journeyHTML, mountJourney, journeyShot, SHIP_STOPS } from '../engines/ship-journey.js';
//   { type: 'custom', id: 'ship', ..., html: journeyHTML('ship', SHIP_STOPS, 'From idea to live app'),
//     mount: (sec) => mountJourney(sec, SHIP_STOPS, { gate: '…', end: '…' }) }
// A stop: { id, label, icon, title, text, points?, gate?, vis: () => html }. `icon` is a DOT_ICONS key for the rail. A `gate`
// stop waits for you: it pauses auto-advance and carries an "Allow once" button that moves to the next stop.

import { fitted } from '../editorialRenderer.ts';
import { theme } from './runtime.ts';
import { paintMarks } from './marks-r11.js';
import { stepRailHTML, armStepRail, stepTabIds } from './step-rail.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const SVG = {
  check:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
};
const ico = (n) => `<i class="sv-ico" aria-hidden="true">${SVG[n]}</i>`;

/** One capture, cropped and fitted by the editorial `fitted` owner like the page's other figures (dark + light),
 *  including its `mcrop` phone crop. */
export const journeyShot = (p) => fitted(p);

/* ── The describe-to-live journey (servers #ship, deployments #journey). Crops are in source px of 2x lab frames:
      newapp-describe modal x 1148–2428 · newapp-building conversation + browser · d5d-pr PR detail ·
      agent-deploy approval card · agent-live: the three allowed Actions, "It's live", the live card and the next ask. ── */
const DESCRIBE = { lab: 'deployments/newapp-describe', size: [2880, 1880] };
const BUILDING = { lab: 'deployments/newapp-building', size: [2880, 1880] };
const PR = { lab: 'deployments/d5d-pr', size: [2880, 1880] };
// agent-deploy and agent-live with the cards' internal Action ids covered by the card surface (owner rule: no internal ids).
const DEPLOY_ASK = { lab: 'deployments/agent-deploy-noid', size: [2880, 1880] };
const DEPLOY_LIVE = { lab: 'deployments/agent-live-noid', size: [2880, 1880] };
// The real Describe your app result: three checked setups for a bakery site (a 1x export, 1600 x 1000).
const SETUPS = { real: 'deploy-suggested-setups', size: [1600, 1000], density: 1 };

export const SHIP_STOPS = [
  {
    id: 'describe',
    icon: 'chat',
    label: 'Describe',
    title: 'Describe the app in a few sentences',
    text: 'Who it is for and what they should be able to do. Pick where the code lives and which computer builds it. The agent asks if something is unclear.',
    vis: () =>
      journeyShot({
        ...DESCRIBE,
        crop: [1148, 208, 1280, 1546],
        alt: 'New app, Describe: an order page for a bakery, Rye & Co., with pickup tomorrow, online payment and an email confirmation; the code lives in a private GitHub repository and Claude builds it on a MacBook Pro.',
      }),
  },
  {
    id: 'setup',
    icon: 'plan',
    label: 'Pick a setup',
    title: 'Pick one of up to three checked setups',
    text: 'Happier looks at your Store’s starters, the computers and platforms you can run on, and each platform’s published plans, then suggests up to three setups. Each says what it starts from, where it runs and where its data lives. Adjust any part before you use it.',
    vis: () =>
      journeyShot({
        ...SETUPS,
        crop: [360, 230, 935, 652],
        // Phones: the three setups' names and what each starts from, runs on and stores (cut at the cards' right edge).
        mcrop: [376, 300, 530, 590],
        alt: 'Describe your app, from a description of a bakery website with a seasonal menu and a preorder form: Simple preorder site, recommended and selected, starts from a static website on Vercel with no database; Managed ordering app, Next.js on Railway with Postgres; Self-hosted ordering app, Node.js on your own server with SQLite.',
      }),
  },
  {
    id: 'build',
    icon: 'agent',
    label: 'Agent builds it',
    title: 'An agent builds it while you watch',
    text: 'The agent starts from the starter, writes the pages, runs the app and opens it in the browser panel beside the conversation, so you can try it and steer as it takes shape.',
    vis: () =>
      journeyShot({
        ...BUILDING,
        crop: [720, 86, 2052, 1555],
        // Phones: one rectangle can't hold the conversation and the preview beside it at a readable size, so the same
        // capture shows as two crops, the steps the agent ran and then the browser panel running the app.
        narrow: {
          pair: [
            { ...BUILDING, crop: [730, 930, 1265, 600], alt: 'Claude reads the starter, edits the order page, creates the confirmation email and runs pnpm dev.' },
            { ...BUILDING, crop: [2005, 115, 795, 760], alt: 'The browser panel beside the conversation shows the bakery order page running at localhost:3000.' },
          ],
        },
        alt: 'Session Build the Rye & Co. order page: Claude edits the order page, creates the confirmation email and runs pnpm dev, while the browser panel shows the working bakery order page at localhost:3000.',
      }),
  },
  {
    id: 'preview',
    icon: 'branch',
    label: 'Preview',
    title: 'A preview for the app, and for every pull request',
    text: 'Each pull request gets its own preview with its own database, redeployed on every push and removed when it closes. Its health shows right on the pull request.',
    vis: () =>
      journeyShot({
        ...PR,
        crop: [1166, 230, 1440, 965],
        alt: 'Pull request #142: all 5 checks passed, and its preview at pr-142.preview.happier.dev on vps-1 is passing its health check; every push redeploys it, and it is removed when #142 closes.',
      }),
  },
  {
    id: 'production',
    icon: 'rocket',
    label: 'Production',
    gate: true,
    title: 'Production waits for your approval',
    text: 'The agent asks before it publishes: which code, where to, which secrets (by name only, never their values), the address and any downtime. Nothing goes live until you allow it, from your desk or your phone.',
    vis: () =>
      journeyShot({
        ...DEPLOY_ASK,
        crop: [1005, 960, 1460, 600],
        alt: 'Publish main to Production: code main at 4c1e9a2, to rye-orders Production, secrets STRIPE_SECRET_KEY and RESEND_API_KEY by name only, address rye-orders.vercel.app, no downtime; Deny or Allow once.',
      }),
  },
  {
    id: 'live',
    icon: 'browser',
    label: 'Live',
    title: 'Live at its own address',
    text: 'Every step you allowed stays in the session, followed by the live app and its address. On your own server Caddy gets the HTTPS certificate for your domain; on a platform you get its address and can add your own.',
    vis: () =>
      journeyShot({
        ...DEPLOY_LIVE,
        crop: [1010, 236, 1470, 1360],
        mcrop: [1010, 770, 1470, 640],
        alt: 'Put the order page online: Create rye-orders on Vercel, two saved secrets chosen without sharing their values with Claude, and Publish main to Production, each allowed by you; then It is live, the bakery order page at rye-orders.vercel.app with Copy and Open, and an offer to set up orders.ryeandco.com.',
      }),
  },
];

/** The rail, the panels and the read line. `palette` picks the plate art. */
export const journeyHTML = (key, stops, label, palette = 'sand') => `<link rel="stylesheet" href="/r11/styles/components/ship-journey.css"><div class="sv-sh" data-ship data-at="0">
  ${stepRailHTML({ id: key, label, stops: stops.map((s) => ({ id: s.id, label: s.label, icon: s.icon, gate: s.gate })) })}
  <div class="sv-sh__stage">${stops
    .map((s, i) => {
      const ids = stepTabIds(key, s, i);
      return `
    <div class="sv-sh__panel" role="tabpanel" id="${ids.panel}" aria-labelledby="${ids.tab}"${i === 0 ? ' data-on' : ' inert'} data-ship-panel="${i}">
      <div class="sv-sh__copy">
        <h3>${esc(s.title)}</h3><p>${esc(s.text)}</p>
        ${s.points ? `<ul class="sv-sh__pts">${s.points.map((t) => `<li>${ico('check')}<span>${esc(t)}</span></li>`).join('')}</ul>` : ''}
        ${s.gate ? '<button type="button" class="sv-btn" data-ship-approve>Allow once</button>' : ''}
      </div>
      <figure class="sv-sh__fig"><div class="ed-plate sv-sh__plate" data-palette="${palette}" data-disc="0.5,0.3,1.05"><canvas class="art" aria-hidden="true"></canvas><div class="sv-sh__vis">${s.vis()}</div></div></figure>
    </div>`;
    })
    .join('')}
  </div>
  <p class="sv-sh__read" aria-live="polite" data-ship-read></p>
</div>`;

/** Arms the rail: tabs with arrow keys, auto-advance once in view (stops at the gate, off under reduced motion). */
export function mountJourney(sec, STOPS, say = {}) {
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-ship]');
  if (!root) return;
  const panels = [...root.querySelectorAll('[data-ship-panel]')];
  const read = root.querySelector('[data-ship-read]');
  const gate = STOPS.some((s) => s.gate) ? STOPS.findIndex((s) => s.gate) : STOPS.length - 1;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cur = 0;
  let timer = 0;
  let auto = !reduce;

  const show = (i) => {
    cur = (i + STOPS.length) % STOPS.length;
    root.dataset.at = String(cur);
    rail.select(cur);
    rail.walk(cur);
    panels.forEach((p, k) => {
      p.toggleAttribute('data-on', k === cur);
      p.inert = k !== cur;
    });
    read.textContent = (STOPS[cur].gate && say.gate) || (cur === STOPS.length - 1 && say.end) || '';
  };
  const tick = () => {
    clearTimeout(timer);
    if (!auto || cur >= gate) return;
    timer = setTimeout(() => {
      show(cur + 1);
      tick();
    }, 4200);
  };
  const stopAuto = () => {
    auto = false;
    clearTimeout(timer);
  };
  const rail = armStepRail(root.querySelector('[data-step-rail]'), {
    onPick: (i) => {
      stopAuto();
      show(i);
    },
  });

  root.querySelector('[data-ship-approve]')?.addEventListener('click', () => {
    stopAuto();
    show(gate + 1);
  });
  show(0);
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          io.disconnect();
          tick();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(root);
  }
}
