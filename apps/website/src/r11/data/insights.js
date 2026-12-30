// Insights (/features/insights): what people do on your website, where they leave, which release changed it, and an agent that finds out
// why. A live scene opens each chapter (../scenes/insights), each one familiar thing: a department store, paper bags, a school gym, an
// obstacle course, a street with post boxes, a squirrel. The week, the investigation and the agent's access are drawn as the app has them.
// Truth: .project/plans/2026-12-02-native-analytics/PLAN.md (flows F1 to F5) and packages/plugins/telemetry: Product events on an
// Environment, browser and server ingest with a cookieless visitor hash that changes every day, live over the last 30 minutes, trends with
// deploy markers from deployment receipts, breakdowns that filter, named funnels, and the live release compared with the one before it on
// equal windows. SQLite by default, one ClickHouse node if you like.
// Experiments and feature flags have pages of their own (ab-testing.js, feature-flags.js). Not claimed on purpose: session replays, recognising somebody on another day without your own actorId.
import { agentData, investigate, mountInvestigate, mountWeek, week } from '../scenes/insights/app.js';
import * as gym from '../scenes/insights/gym.js';
import * as paper from '../scenes/insights/paper.js';
import * as pool from '../scenes/insights/pool.js';
import * as posts from '../scenes/insights/posts.js';
import * as squirrel from '../scenes/insights/squirrel.js';
import * as store from '../scenes/insights/store.js';
import { facts } from '../scenes/markup.js';
import { bellLink } from '../scenes/tell-me-when/count.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

export default {
  look: 'scenes',
  styles: ['scenes'],
  hero: {
    layout: 'center',
    title: 'See what people do<br>on your website.',
    lede: 'Product analytics for your website and your app, on your own Home. Where people come from, where they leave, which release changed it, and an agent that finds out why.',
    scene: store.html,
    mount: store.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'live',
      title: 'You see how many came.<br>Not who they are.',
      lede: 'Pageviews, sources and live traffic without cookies. A visitor is a hash that changes every day. Lift a bag.',
      html: paper.html + facts([
        ['No cookie banner', 'Visitors are counted with a cookieless hash that rotates daily. Raw IP addresses are never stored.'],
        ['Where they come from', 'Pageviews, referrers, UTM campaigns, devices, browsers and your own named events. Switch on Product events on any deployed Environment.'],
        ['Live, minute by minute', 'The last 30 minutes as a bar graph. New visits are pushed straight to your screen, without polling: 142 active visitors, 38 events/min.'],
        ['Beside your errors', 'All of it sits in the Insights view, next to your <a href="/features/telemetry">Telemetry</a> traces, logs and exceptions.'],
      ]),
      mount: paper.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'breakdowns',
      title: 'Ask a question.<br>They line up.',
      lede: 'Trends and breakdowns by page, source, event or any property of yours. Press one line, and everything else counts only those people.',
      html: gym.html + facts([
        ['Press to filter', 'Any path, referrer, event name or custom property. One filter for each dimension; press another row to swap it.'],
        ['Send what you see', 'Filters live in the link, so a teammate opens the same view.'],
        ['Ask an agent about it', 'It knows exactly what you are looking at.'],
        ['Keep it in sight', 'Put the view on a Board, or pin an event count or a conversion as a Home widget. Any chart can become <a href="/features/data-views">a number your whole team shares</a>.'],
      ]),
      mount: gym.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'trends',
      title: 'A week of visitors.<br>Every release on the line.',
      lede: 'Look at an hour, a day, a week or a month, as events or as people. Happier draws the release markers from your deployment receipts.',
      html: `<div class="ins-week">${week}</div>`,
      mount: mountWeek,
    },

    {
      type: 'custom',
      id: 'funnel',
      title: 'See the jump<br>where you lose them.',
      lede: 'Named funnels follow a journey such as signup or checkout, one step after another, and show how many people drop out at each.',
      html: pool.html + facts([
        ['As many funnels as you have journeys', 'Two or more ordered events each, with property filters on any step if you want them.'],
        ['What it works out', 'People at each step, conversion from step one, drop-off at every transition, and the median time to convert, beside the period before.'],
        ['The same person at every step', 'Send an optional <code>actorId</code> with your events to count unique people across steps. No separate identity-tracking database to build.'],
      ]),
      mount: pool.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'deploy-impact',
      title: 'Did the release help?<br>Pull the line and see.',
      lede: 'Happier compares the live release with the one before it, on equal windows.',
      html: posts.html + facts([
        ['Rates, not only totals', 'Conversion fell from 4.8% to 3.9%, −0.9 pts, with almost as many visitors: 1,187 after 1,204, −1%.'],
        ['The biggest shifts', '<code>checkout_started</code> −22%, <code>/checkout</code> −14%, both in the 14 min since v1.4.2.'],
        ['What went live', '4 commits, 11 files. <code>8a3f9c1</code> Validate postcodes on the address step, <code>2be41d0</code> Move delivery dates under the plan picker, <code>c91e7a2</code> Cache the shipping estimate, <code>5d03f88</code> Update the cold brew photography.'],
        ['The commit diff', 'Open it when both releases came from the same repository and you have a checkout.'],
      ]) + more(['/features/ab-testing', 'Not sure it helped? Show both at once'], ['/features/growth', 'What a release did to your search results']),
      mount: posts.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'investigate',
      title: 'Ask why.<br>Get the reason and a fix.',
      lede: 'You press once, or a Workflow does it when a release makes a route slower or a number fall. Claude Code, Codex or Antigravity starts with everything already attached.',
      html: `<div class="ins-ask">${investigate}</div>${facts([
        ['Nothing to copy into a chat', 'The windows before and after, the release receipt, the event shifts, the commits and the <a href="/features/telemetry">Telemetry</a> errors come attached.'],
        ['The same numbers you see', 'Agents read them through the same Actions as you.'],
        ['An alert that starts it', 'Try it on past data before you switch it on. Or send a snapshot on a schedule. ' + bellLink('See when it would have told you', '#look-back') + '.'],
        ['You decide what goes live', 'Any code change, rollback or deploy waits for your review and approval. <a href="/features/feature-flags">Or switch only the new part off</a>.'],
      ])}`,
      mount: mountInvestigate,
    },

    {
      type: 'custom',
      id: 'agent-data',
      label: 'Data your agents can use',
      html: `<div class="ed-spot ed-spot--flip"><div class="ed-spot__text" data-quiet><h3 id="agent-data-h">Data your agents can use, without separate MCP wiring</h3><p>Connect product analytics, funnels, SEO audits and Search Console once. Coding agents read what you allow through built-in Actions, and ask before doing the rest.</p><ul class="ed-spot__pts">
        <li>An agent working on a feature or a bug can query your named funnels, deploy comparisons, crawl diffs and Search Console history. No MCP server or API key for each session.</li>
        <li>Access follows the policy you have: the metrics and views you permit can be read, while writes, outward posts and production changes pause for your approval.</li>
        <li>Keep the stack you already use. Connect PostHog or Sentry alongside Insights, or turn off the built-in Growth and Analytics plugins whenever you do not need them.</li>
      </ul><p class="ins-links"><a class="ed-quiet" href="/features/growth">Explore Growth &amp; Search Console <span class="arrow" aria-hidden="true">→</span></a><a class="ed-quiet" href="/features/data-views">Share one checked number <span class="arrow" aria-hidden="true">→</span></a></p></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage">${agentData}</div></figure></div>`,
    },

    {
      type: 'custom',
      id: 'storage',
      title: 'Your numbers stay<br>in your own tree.',
      lede: 'Product events live in a database of their own on your collector machine, apart from OTLP traces and logs. Want them somewhere else? You choose.',
      html: squirrel.html + facts([
        ['SQLite, the default', 'A dedicated database on your collector machine, for example <b>vps-ams</b>. 0 extra containers.'],
        ['ClickHouse, when an app grows', '1 self-hosted node, 1 container you run. The same views, funnels and deploy impact; traces and logs stay where they are.'],
        ['Hosted on Happier Cloud', 'Opt a supported Environment in when you’d rather not run a collector: 250,000 events/month on Pro, 500,000 pooled on paid Team, 90-day retention. <a href="/plans">Plans</a>'],
        ['PostHog and Sentry', 'Both stay first-class alongside Insights.'],
      ]),
      mount: squirrel.mount,
      bleed: true,
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Insights',
      items: [
        [
          'How does Insights relate to Telemetry and Errors?',
          'Insights lives inside Happier’s bundled Telemetry plugin. Product events, errors, traces, logs, and metrics share the same Environment. When your plan includes Hosted Analytics, you can enable Product events on their own and see them in Insights as they arrive. Collector-backed signals are available from the same Insights rail and <a href="/features/telemetry">Telemetry</a> page.',
        ],
        [
          'Does Insights require cookies or a third-party analytics account?',
          'No. Pageviews use a cookieless daily-rotating hash, and events are collected on your own Home or collector machine—or in a supported Happier Cloud Environment when you opt in.',
        ],
        [
          'Can I send events from a browser, a React Native app, and my backend?',
          'Browsers use an events-only public write key scoped to your Environment domains, and React Native apps can use the same key with the example in Telemetry setup. Backend services use the server-side Bearer token. The public write key is scoped to product events.',
        ],
        [
          'Does Insights replace PostHog or record session replays?',
          'No. Insights focuses on lightweight, deploy-aware product analytics without session replays or person-profile databases. Happier’s PostHog and Sentry integrations remain first-class if you want them.',
        ],
        [
          'Do I need to run ClickHouse to use Insights?',
          'A collector stores Product events in SQLite by default and can use single-node ClickHouse. Collectorless Hosted Analytics uses the Home’s configured ClickHouse store.',
        ],
      ],
    },
  ],
  close: {
    title: 'Find out what your<br>visitors came for.',
    text: 'Join the Happier 0.3 Alpha and compare signup conversion around your next release. Visits, funnels and deploy impact stay next to your traces, on your own Home.',
  },
};
