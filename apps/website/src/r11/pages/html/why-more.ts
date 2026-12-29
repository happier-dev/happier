// Why Happier, reasons 15 to 20: the big advantages that live on the feature pages (reviews, workflows, sharing, servers,
// voice, boards). Each reason uses the Why page's own anatomy (.r, .r__head, .plate, .attach, .also) and the feature page's
// focused 2x capture through why-caps.js (data-src + data-size), so the picture is the same one the feature page shows.
// WhyPage.tsx inserts this block before #taste.

type Point = { icon: string; title: string; body: string };
type Reason = {
  id: string;
  icon: string;
  p: string;
  title: string;
  say: string;
  shot: {
    src: string;
    size: [number, number];
    crop: [number, number, number, number];
    alt: string;
    art: string;
    seed: number;
    /** Phone (<=720 px) picture: the feature's own 390 capture, so the phone shows the app's phone layout legibly. */
    narrow?: { src: string; size: [number, number]; crop: [number, number, number, number]; alt: string };
  };
  points: Point[];
  also: string;
};

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export const MORE_REASONS: Reason[] = [
  {
    id: 'reviews',
    icon: 'review',
    p: '0.86',
    title: 'Agents, review engines and teammates check the same change.',
    say: 'Ask Claude Code, Codex, Antigravity, CodeRabbit and a teammate to review one diff before it reaches a pull request. Findings are verified and grouped, you question the ones you doubt, send the fixes you approve back to the session, and confirm them in round two.',
    // The Reviews page's "Fixes sent" state (data/reviews.js #loop, 14:18): the findings decided, the fixes sent back to the
    // session, and a reviewer's question still open in the same review.
    shot: {
      src: '/r11/assets/lab/reviews/detail-fixed',
      size: [2880, 3006],
      crop: [756, 80, 2003, 1572],
      alt: 'A review after you decide: 2 fixes sent to the coding session, 1 of 2 already fixed and checked by the session, 4 of 6 findings verified, and a question from Codex waiting for your answer.',
      art: 'orbit',
      seed: 51,
      narrow: {
        src: '/r11/assets/lab/reviews/detail-fixed-390',
        size: [780, 1688],
        crop: [16, 316, 748, 1160],
        alt: 'The same review on a phone: 2 fixes sent to the session, one blocker fixed in commit a5c09e2 and one still pending.',
      },
    },
    points: [
      {
        icon: 'agent',
        title: 'Any mix of reviewers',
        body: 'Coding agents, specialist engines, Bots and people, on the same diff.',
      },
      {
        icon: 'team',
        title: 'Teammates review in Happier',
        body: 'Line comments and a verdict, next to the agents’ findings.',
      },
      {
        icon: 'check',
        title: 'Fix what you approve',
        body: 'Approved findings go back to the session that can fix them.',
      },
      {
        icon: 'branch',
        title: 'Round two keeps history',
        body: 'See what was fixed, what is still there and what is new.',
      },
    ],
    also: 'See more in <a href="/features/reviews">Reviews</a> and <a href="/features/issues">PRs and Issues</a>: turn tickets and errors into reviewed fixes.',
  },
  {
    id: 'workflows',
    icon: 'workflow',
    p: '0.88',
    title:
      'Ask for a big job and get a team of agents working on it, live in your session.',
    say: 'Your agent drafts the stages and you approve them. Subagents on any engine, cross-engine reviews, parallel lanes and Happier actions then work together in your thread. Steer or pause any step, get one result back, and save the run as a workflow you can start again or put on a trigger.',
    shot: {
      src: '/r11/assets/lab/workflows/page-P1-read',
      size: [2880, 1880],
      crop: [880, 28, 1628, 1468],
      alt: 'Prepare a release running in Happier Workflows: Check the build finished, a branch ran Fix the failures, and Write the release notes is waiting for your review.',
      art: 'rise',
      seed: 53,
    },
    points: [
      {
        icon: 'subagents',
        title: 'Any agent on any step',
        body: 'Claude Code plans, Codex builds, Antigravity reviews.',
      },
      {
        icon: 'plan',
        title: 'Ten ready patterns',
        body: 'Parallel builds, review and converge, panels and debates, in one click.',
      },
      {
        icon: 'clock',
        title: 'On demand or on a trigger',
        body: 'Run it now, on a schedule, or when a pull request opens or a server alerts.',
      },
      {
        icon: 'check',
        title: 'Pauses where you want',
        body: 'A step can wait for your approval before the next one starts.',
      },
    ],
    also: 'See more in <a href="/features/workflows">Workflows</a>, <a href="/features/bots">Bots</a> and the <a href="/features/software-factory">Software factory</a>.',
  },
  {
    id: 'sharing',
    icon: 'team',
    p: '0.90',
    title:
      'Share sessions, machines and model accounts with your team, securely and on your terms.',
    say: 'Steer the same live session together while approvals stay with its owner. Lend a machine, or let teammates start their own sandboxes on a shared server or in the cloud. Share a model account through Happier’s broker so people run models with it while the key stays on your machine, with limits per person.',
    shot: {
      src: '/r11/media/teams/cred-share',
      size: [2880, 1880],
      crop: [880, 80, 1120, 800],
      alt: 'Share sheet for a connected model account: the owner, a friend and a Team at Can use it, with runs going through the owner’s machine.',
      art: 'eclipse',
      seed: 55,
    },
    points: [
      {
        icon: 'sessions',
        title: 'Live sessions',
        body: 'Can view, Can steer or Admin, and follow only what you care about.',
      },
      {
        icon: 'server',
        title: 'Machines and sandboxes',
        body: 'Members launch from Team presets without seeing a cloud token.',
      },
      {
        icon: 'key',
        title: 'Keys, if you choose',
        body: 'Brokered by default, or a saved secret encrypted end to end.',
      },
      {
        icon: 'gauge',
        title: 'Limits and usage',
        body: 'Caps per credential, member or Group, and who used what.',
      },
    ],
    also: 'See more in <a href="/features/teams">Teams and sharing</a> and <a href="/features/secrets">Credentials and secrets</a>.',
  },
  {
    id: 'ship',
    icon: 'server',
    p: '0.92',
    title:
      'Set up a secure server, deploy your app and keep it healthy, from the same app.',
    say: 'Create a server, harden it, install what it needs, deploy your app with previews, look after its database and watch it, with every change shown before it runs. Agents can fix staging on their own and ask you on your phone before they touch production.',
    shot: {
      src: '/r11/assets/lab/servers/setup-review-ok',
      size: [2880, 3162],
      crop: [740, 330, 1640, 1240],
      alt: 'Apply Secure web host to vps-1: SSH hardening, a firewall that lets in 22, 80 and 443, and Docker, each with its exact changes, before anything runs.',
      art: 'low',
      seed: 57,
    },
    points: [
      {
        icon: 'server',
        title: 'Servers',
        body: 'Provision and harden a VPS, then watch and update it.',
      },
      {
        icon: 'rocket',
        title: 'Deployments',
        body: 'Describe your app, review the plan, preview it, ship it.',
      },
      {
        icon: 'database',
        title: 'Databases',
        body: 'Browse, tune and back up; agents read, writes ask first.',
      },
      {
        icon: 'pulse',
        title: 'Monitoring',
        body: 'A failing check becomes a session with the evidence attached.',
      },
    ],
    also: 'See more in <a href="/features/servers">Servers</a>, <a href="/features/deployments">Deployments</a>, <a href="/features/databases">Databases</a> and <a href="/features/monitoring">Monitoring</a>.',
  },
  {
    id: 'hands-free',
    icon: 'voice',
    p: '0.94',
    title: 'Talk to your agents, and watch them test what they built.',
    say: 'Ask where things stand out loud and answer approvals by voice, with the same rules as tapping. Open the dev server in the browser pane beside the session, take control of a real desktop, and find any session, file or command in a keystroke.',
    shot: {
      src: '/r11/assets/lab/voice/island',
      size: [2880, 1880],
      crop: [680, 96, 2100, 1744],
      alt: 'A Happier session with Voice in the companion panel: you ask where the relay retry is, the voice agent answers that two of five tests pass, with Mute, Interrupt and End.',
      art: 'why-three',
      seed: 59,
    },
    points: [
      {
        icon: 'voice',
        title: 'Voice',
        body: 'Dictate, listen to replies and steer by voice, cloud or local.',
      },
      {
        icon: 'browser',
        title: 'Browser preview',
        body: 'The page it built, next to the session, from any device.',
      },
      {
        icon: 'pointer',
        title: 'Computer use',
        body: 'See and drive a real desktop, and take over when it is stuck.',
      },
      {
        icon: 'search',
        title: 'Search',
        body: 'Every session, file and command, from one box.',
      },
    ],
    also: 'See more in <a href="/features/voice">Voice</a>, <a href="/features/browser">Browser preview</a>, <a href="/features/desktop">Desktop notch and tray</a> and <a href="/features/search">Search</a>.',
  },
  {
    id: 'boards-widgets',
    icon: 'apps',
    p: '0.96',
    title: 'A workspace you and your agents can reshape.',
    say: 'Arrange sessions, machines and live widgets on boards, compose your own Home and Project pages, and let agents pin charts, tables and diagrams into the session or beside it. Share a board or a versioned document with your team.',
    shot: {
      src: '/r11/media/monitoring/widgets-home',
      size: [2880, 1920],
      crop: [652, 100, 2178, 1792],
      alt: 'A Home page arranged from widgets: workflow runs, machines, local services, app vitals for Rye & Co. with 99.9% of requests worked, p95 request time, the slowest routes and the Checkout key flow under its limit.',
      art: 'orbit',
      seed: 41,
    },
    points: [
      {
        icon: 'apps',
        title: 'Boards',
        body: 'Kanban columns or a free canvas of sessions and status.',
      },
      {
        icon: 'image',
        title: 'Agent-built widgets',
        body: 'Live charts, tables and diagrams, right in the transcript.',
      },
      {
        icon: 'homes',
        title: 'Your Home, your way',
        body: 'Pick the widgets on your Home and Project pages.',
      },
      {
        icon: 'bookmark',
        title: 'Artifacts',
        body: 'Versioned documents with comments, ready to share.',
      },
    ],
    also: 'See more in <a href="/features/boards">Boards and widgets</a> and <a href="/features/artifacts">Artifacts</a>.',
  },
];

const reasonHTML = (r: Reason) => {
  const [, , w] = r.shot.crop;
  const n = r.shot.narrow;
  return `
  <section class="r" id="${r.id}" aria-labelledby="${r.id}-h">
    <div class="wrap">
      <div class="r__head" data-quiet>
        <canvas class="sign" data-sign="icon" data-icon="${r.icon}" data-p="${r.p}" aria-hidden="true"></canvas>
        <div>
          <h2 class="claim" id="${r.id}-h" data-reveal>${r.title}</h2>
          <p class="say" data-reveal>${r.say}</p>
        </div>
      </div>
      <figure class="plate w11-plate" data-reveal>
        <canvas class="plate__art" data-art="${r.shot.art}" data-seed="${r.shot.seed}" aria-hidden="true"></canvas>
        <div class="cap win w11-shot${n ? ' only-wide' : ''}" data-cap="feature" data-src="${r.shot.src}" data-size="${r.shot.size.join(',')}" data-crop="${r.shot.crop.join(',')}" data-alt="${attr(r.shot.alt)}" style="max-width:${Math.round(w / 2)}px"></div>${
          n
            ? `\n        <div class="cap win w11-shot only-narrow" data-cap="feature" data-src="${n.src}" data-size="${n.size.join(',')}" data-crop="${n.crop.join(',')}" data-alt="${attr(n.alt)}"></div>`
            : ''
        }
      </figure>
      <ul class="attach" data-quiet>${r.points
        .map(
          (pt, i) =>
            `\n        <li data-reveal${i ? ` style="--i:${i}"` : ''}><canvas data-dot-icon="${pt.icon}" data-size="32" data-pitch="1.8" aria-hidden="true"></canvas><h3>${pt.title}</h3><p>${pt.body}</p></li>`,
        )
        .join('')}
      </ul>
      <p class="also" data-quiet>${r.also}</p>
    </div>
  </section>`;
};

export const MORE_HTML = MORE_REASONS.map(reasonHTML).join('\n');
