// Usage and limits (/features/usage-limits). Ten live scenes (../scenes/usage) tell it, each one familiar thing: a wall of paper rolls (the
// opening), a rider who changes horses (#pools), a boat on a lake that runs dry (#whole-crew), a harvest before the rain (#soonest-first), a price gun (#work-autopsy), a peephole (#outside-sources), a vacuum bag (#compaction), dripping
// pipes (#coach) and a pet feeder (#limits), bananas (#expiring), the app's own Coach (#never-finished), a motorway at night (#flow), a piñata (#what-it-bought) and a catwalk (#month-card). Prices, plans, recaps and the technical details follow in the app's own pictures.
// Truth: apps/docs/content/docs/accounts/connected-services.mdx (Usage, Continuing after a usage limit, Choosing accounts on a swap, Prices and
// plan fit); packages/protocol connectedServiceSchemas (a pool switches at 15% left) and usage/coach/coachDetectorIds.ts (fifteen checks);
// createSessionIdleCompactionScheduler.ts (one compaction per idle period at 0.9 of the prompt cache window). Zero Gemini CLI, zero live CO₂.
import { facts, mark } from '../scenes/markup.js';
import { bellLink } from '../scenes/tell-me-when/count.js';
import * as bag from '../scenes/usage/bag.js';
import * as bananas from '../scenes/usage/bananas.js';
import * as boat from '../scenes/usage/boat.js';
import * as catwalk from '../scenes/usage/catwalk.js';
import * as door from '../scenes/usage/door.js';
import * as drips from '../scenes/usage/drips.js';
import * as feeders from '../scenes/usage/feeders.js';
import * as gun from '../scenes/usage/gun.js';
import * as harvest from '../scenes/usage/harvest.js';
import * as horses from '../scenes/usage/horses.js';
import * as minibar from '../scenes/usage/minibar.js';
import * as motorway from '../scenes/usage/motorway.js';
import * as pinata from '../scenes/usage/pinata.js';
import * as rolls from '../scenes/usage/rolls.js';
import * as unfinished from '../scenes/usage/unfinished.js';

// Verified 2x WebP lab assets in r11/assets/lab/usage/ and r11/media/usage/
const D2_VIEWS_OV = { lab: 'usage/d2views-OV', size: [2880, 3602], crop: [0, 0, 2880, 1880] };
const D2_SRC_A    = { lab: 'usage/d2src-A',    size: [2880, 2160] };
const P2_RESET    = { r11: 'usage/p2reset',              size: [2160, 982] };
const S2_CARD_C   = { r11: 'usage/s2card-C',             size: [1560, 1004] };
const TEAM_CRED   = { r11: 'usage/team-credential-usage', size: [1600, 1000], crop: [176, 124, 1248, 780] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/* ── Usage where you work (#where-you-see-it): the composer ring's popover (real capture), Usage scoped to one session (UsageWidgetPage with a
   sessionId), and a Team's shared-credential usage. ── */
const WY_CATS = [
  ['Input', 9, 'in'],
  ['Output', 7, 'out'],
  ['Cache read', 71, 'cr'],
  ['Cache write', 9, 'cw'],
  ['Reasoning', 4, 'rs'],
];
const WY_TEAM = [
  ['Maya Park', '1.9M', '$21.40', 74],
  ['Sam Ortiz', '1.2M', '$13.10', 46],
  ['Priya Nair', '0.6M', '$6.80', 24],
];
const SESSION_CARD = `<div class="usg-wy__card">
  <p class="usg-wy__h">Usage <span>Refactor the billing module</span></p>
  <div class="usg-wy__kpis"><span><small>Tokens</small><b class="tnum">4.2M</b></span><span><small>API-equivalent</small><b class="tnum">$6.80</b></span><span><small>Cache hit</small><b class="tnum">88%</b></span></div>
  <p class="usg-wy__sub">Where the tokens went</p>
  <p class="usg-wy__cats" aria-hidden="true">${WY_CATS.map(([, p, k]) => `<i class="is-${k}" style="flex:${p}"></i>`).join('')}</p>
  <p class="usg-wy__legend">${WY_CATS.map(([l, p, k]) => `<span><i class="is-${k}"></i>${esc(l)} <b class="tnum">${p}%</b></span>`).join('')}</p>
  <p class="usg-wy__sub">By model</p>
  <ul class="usg-wy__models"><li><span>Opus 5.5</span><span class="tnum">3.1M</span><span class="tnum">$5.60</span></li><li><span>Sonnet 5.5</span><span class="tnum">1.1M</span><span class="tnum">$1.20</span></li></ul>
</div>`;
const TEAM_CARD = `<div class="usg-wy__card">
  <p class="usg-wy__h">Usage <span>Acme · Anthropic team key</span></p>
  <div class="usg-wy__limit"><span><b>Daily limit</b><small>5M tokens · resets at midnight UTC</small></span><span class="usg-wy__bar" aria-hidden="true"><i style="width:74%"></i></span><span class="tnum usg-wy__pct">74% used</span></div>
  <p class="usg-wy__sub">By person · 24h</p>
  <ul class="usg-wy__team">${WY_TEAM.map(([n, tok, cost, w]) => `<li><span class="usg-wy__who">${esc(n)}</span><span class="usg-wy__tbar" aria-hidden="true"><i style="width:${w}%"></i></span><span class="tnum">${tok}</span><span class="tnum usg-wy__c">${cost}</span></li>`).join('')}</ul>
  <p class="usg-wy__foot"><span>Also by model, session and API key</span><span class="usg-wy__btn">Export CSV</span></p>
</div>`;

/* What a pool shows about its order (#pool-order): "Used first", as UsagePoolOrder.tsx draws it. The account in use stays in use while it lasts, wherever
   the rule ranks it. */
const ORDER = [[1, 'Personal', 'next · long allowance resets or ends Wed 9:00 AM', 60], [2, 'Work', 'long allowance resets or ends Jun 9', 80], [3, 'Studio', 'kept while it lasts · long allowance resets or ends Jun 12', 34, true]];
const ORDER_CARD = `<div class="usg-wy__card usg-po">
  <p class="usg-po__h"><b>Used first · ChatGPT pool</b><span>Expiring first</span><em><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 7.2v3.6M8 5v.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>Why this account?</em></p>
  <p class="usg-po__r">Uses the account that resets or ends soonest first.</p>
  <ul>${ORDER.map(([n, name, why, left, used]) => `<li${used ? ' data-used' : ''}><i>${n}</i><span><b>${mark('codex')}${name}${used ? '<u>in use</u>' : ''}</b><small>${why}</small></span><strong class="tnum">${left}% left</strong></li>`).join('')}</ul>
</div>`;

const scene = (one, list) => ({ html: `${one.html}${facts(list)}`, mount: one.mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev/usage',
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Know what’s left<br>before it’s gone.',
    lede: 'See what your agents used, what the work cost, and how much is left of every plan, on all your accounts and computers.',
    scene: rolls.html,
    mount: rolls.mount,
  },

  sections: [
    /* 1. Ecosystem Strip */
    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Tracks sessions, live quotas, and app LLM calls',
      groups: [
        {
          label: 'Live subscription quotas',
          items: [
            { mark: 'codex', label: 'ChatGPT' },
            { mark: 'claude', label: 'Claude' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'grok', label: 'Grok' },
            { mark: 'kimi', label: 'Kimi Code', note: 'and Moonshot' },
            { mark: 'cursor', label: 'Cursor' },
            { mark: 'muse', label: 'Muse' },
          ],
        },
        {
          label: 'Sessions started outside Happier',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'pi', label: 'Pi' },
            { mark: 'opencode', label: 'OpenCode' },
          ],
        },
        {
          label: 'Your apps and pull requests',
          items: [
            { mark: 'opentelemetry', label: 'OpenTelemetry', note: 'app LLM calls' },
            { mark: 'github', label: 'GitHub', note: 'PR attribution' },
          ],
        },
      ],
    },

    {
      type: 'custom',
      id: 'pools',
      title: 'It changes horses<br>and keeps riding.',
      lede: 'Before an account hits its limit, Happier moves a running Claude Code or Codex session to a fresh one in your pool, without stopping the turn. New pools do it on their own, at 15% left.',
      ...scene(horses, [
        ['Expiring first, the default', 'Next comes the account whose long window resets sooner or whose non-renewing subscription ends sooner, so as little as possible of what you paid for is lost. <a href="#soonest-first">See what that saves</a>'],
        ['Least limited', 'Next comes the account with the most headroom across all tracked limits, or only the model-family allowance you filtered the pool to track.'],
        ['In order, then credits', 'Your own order, #1 to #3. Included quota comes first, then credit-backed accounts (“Included limits used · credits available”), without ever buying credits automatically.'],
        ['Failover, never load balancing', 'Happier stays on one account until it runs low, so your usage never spreads thinly across every plan.'],
      ]),
    },

    {
      type: 'extras',
      id: 'how-it-switches',
      title: 'What happens at 15%',
      items: [
        { icon: 'pulse', title: 'The request in flight finishes', text: 'The next one goes out on the next account, in the same turn and the same conversation. No restart, no new sign-in, nothing to press.' },
        { icon: 'agent', title: 'Which agents switch when', text: 'Claude Code subscription pools and Codex ChatGPT pools can switch mid-turn. Pi can switch its Claude subscription and ChatGPT pools between turns, and Antigravity switches between turns.' },
        { icon: 'clock', title: 'When every account is out', text: 'If an account hits a limit anyway, the pool can switch to another eligible one. When all are out, a session set to wait can continue after a known reset. For each job you choose before what happens: ask you, wait for the reset, or use another account from the pool. While it waits, you read “goes on at 14:00”, with <b>Check now</b> beside it.' },
      ],
    },

    {
      type: 'custom',
      id: 'whole-crew',
      title: 'One limit stops twelve agents.<br>One press, and all go on.',
      lede: 'When an account is used up, a lead and all its helpers can stand still at once. Put them all on another account in one go, or let them wait for the reset.',
      ...scene(boat, [
        ['An account that fits everyone', 'Happier offers the accounts every one of them can use, and says how much each has left where the provider reports it. The one with the most left is suggested, and you can take another.'],
        ['Or everybody waits', 'They go on by themselves when the account is free again, with everything they made. If the provider names no time, Happier tells you when it is free.'],
        ['You see who is back', 'Each one shows its own change, and whether it was seen at work again. If one couldn’t change, the others go on and you try again for that one alone.'],
        ['In a pool, often without you', 'A session that uses a pool can move to the next account <a href="#pools">before the limit</a>. This is for the moment when a limit stops everybody anyway.'],
      ]),
    },

    {
      type: 'custom',
      id: 'soonest-first',
      title: 'The account that resets<br>soonest goes first.',
      lede: 'One account has 60% left and resets tomorrow. Another has 80% left and six days to go. When it is time to change, Happier takes the first one, because what is left there would be gone tomorrow.',
      ...scene(harvest, [
        ['The dates pick the next one', 'An account in use stays in use while it has enough left, also for a new session. When a change is due, the reset dates decide. New pools do this from the start.'],
        ['Which date counts', 'The reset of the long allowance, usually the week, not the five hours. Or the end of a subscription that you don’t renew. An account without a known date gets no preference.'],
        ['Enough left', 'An account goes first only if it has more than 15% left, and you can change that number. If none has, the one with the most left is used.'],
        ['Or by another rule', 'Choose Least limited, In order or Manual for each pool. This one is called Expiring first in the app.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'pool-order-in-the-app',
      label: 'The order of a pool, in the app',
      items: [
        {
          id: 'pool-order',
          flip: true,
          title: 'You see who is next, and why',
          text: 'Every pool lists its accounts in the order of its rule, with the date that decides.',
          points: [
            'The one in use is marked, and stays until it runs low',
            '<b>Why this account?</b> gives the reason for each of them, also for one that is skipped',
            'Compare another rule or another moment there first. Your pool stays as it is',
          ],
          pic: { html: ORDER_CARD, ar: 1.7, w: 540, alt: 'Used first, ChatGPT pool, Expiring first: 1 Personal, next, resets Wednesday at 9:00 AM, 60% left. 2 Work, resets June 9, 80% left. 3 Studio, in use, kept while it lasts, 34% left.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'expiring',
      title: 'You paid for the week.<br>Use all of it.',
      lede: 'What is left of an allowance ends at the reset, used or not. The Coach sees it coming, so work that was left lying gets done.',
      ...scene(bananas, [
        ['Seen in time', '<a href="#coach">The Coach</a> compares your pace with the reset, and says how much would go unused and by which day.'],
        ['You choose the work', 'Open something unfinished on that account, straight from there. Nothing starts without you. <a href="/use-cases/after-work">A week with one free hour a day</a>'],
        ['Told days before', 'A saved reset that expires, or a subscription that ends: say how many days before you want to hear of it.'],
        ['Ends first, used first', 'When a pool changes accounts, it takes the one whose allowance ends sooner, all by itself. <a href="#soonest-first">How it chooses</a>'],
      ]),
    },

    {
      type: 'custom',
      id: 'never-finished',
      title: 'Room left this week?<br>Finish what you began.',
      lede: 'When part of a plan would go unused, the Coach shows you which of your sessions on that account are still open. Press one, and you’re back in&nbsp;it.',
      ...scene(unfinished, [
        ['Up to three, all yours', 'Unfinished sessions that sign in with that account. The ones that wait for you come first.'],
        ['Why it is on the list', 'It asked you something, it has open steps, or it hasn’t reached its goal.'],
        ['When you begin something, too', 'Where you choose the model and account, you see how much would go unused, and by which day.'],
        ['Only a suggestion', 'No session starts by itself, and nothing is sent. <a href="#coach">What else the Coach sees</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'work-autopsy',
      title: 'What did that PR cost?<br>It says so on the tag.',
      lede: 'Tokens and cost are traced from the turn to the checkpoint, the commit and the pull request. No guessing from matching branch names.',
      ...scene(gun, [
        ['Nothing is lost on the way', 'Many-to-many allocation conserves the total, and exploration that no commit links to stays visible.'],
        ['Open any row', 'A full Session autopsy shows where the tokens went: input, output, cache read, cache write and reasoning.'],
        ['Counted once', 'Pre-range baseline reconciliation prevents double-counting when you switch periods.'],
        ['Three things kept apart', 'Accounting, live quotas and how full the current context window is.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'where-you-see-it',
      label: 'What is left, where you work',
      items: [
        {
          id: 'composer-ring',
          flip: false,
          title: 'One tap from what you’re writing',
          text: 'Tap the ring in the composer for the limits of the account this session uses, and what happens when it runs low.',
          points: [
            'The same gauges sit in the sidebar’s Usage popover',
            'A red badge only ever means an account needs you to sign in again, never that a limit is low',
            'Quota of a brokered Team share shows when the share makes it visible',
          ],
          pic: { real: 'session-usage-popover', crop: [1115, 635, 746, 640], alt: 'Usage, This session: Claude signs in through Work pool. Work, Max: 5-hour 42% left, Weekly 64%, Weekly Opus 88%, Weekly Sonnet 91%, Extra usage 76%. When Work runs out, the next turn moves to the account with the most left. All accounts, 3 more.' },
        },
        {
          id: 'one-session',
          flip: true,
          title: 'What one session used',
          text: 'Open Usage on any session for its tokens, its cache hits and its cost, by category and by model.',
          pic: { html: SESSION_CARD, ar: 1.16, w: 520, alt: 'Usage of one session: 4.2M tokens, $6.80 at API prices, 88% cache hit, the tokens by category and by model.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'outside-sources',
      title: 'It looks through the peephole.<br>You open the door.',
      lede: 'Still run Claude Code, Codex, Pi, OpenCode or Qwen Code in a plain terminal or an IDE? Happier sees that they are there, and reads their usage only after you say yes.',
      ...scene(door, [
        ['Seen, not read', 'Finding a source uses metadata only. Before a single log file is read you get a plain privacy note, and you decide for each machine.'],
        ['In, and out again', 'Captured accounting survives vendor log rotation. Stop keeps the history, Delete removes only that source.'],
        ['Moved your folders?', 'Point Happier at custom Claude Code or Codex config folders. Sources shows the Session count and date range of the latest import.'],
        ['Not all or nothing', 'Continue one outside session in Happier without opting into machine-wide capture. External Antigravity logs say “unknown” instead of a made-up zero.'],
      ]),
    },

    {
      type: 'custom',
      id: 'compaction',
      title: 'Go for lunch.<br>Come back to a small bag.',
      lede: 'Step away from a big conversation and Happier compacts it just before the prompt cache expires, so your next message doesn’t re-read everything at full price. Or type <code>/compact</code> and say what to keep.',
      ...scene(bag, [
        ['Only long conversations', 'You pick the minimum size. This one is over 150K.'],
        ['Once, and quietly', 'One compaction for each time you are away, with no work running. The session stays read, and your phone stays silent.'],
        ['What stays', 'Decisions, the plan, open tasks and a summary of the code. What folds away is tool output and back-and-forth.'],
        ['Say it yourself', '<code>/compact</code> queues behind the current turn and keeps what you name. Your agents can ask for it the same way.'],
      ]),
    },

    {
      type: 'custom',
      id: 'coach',
      title: 'Find where it drips.<br>Mend it.',
      lede: 'The Coach checks your last weeks for habits that cost money, shows the proof and offers the repair. If you don’t like it, undo it.',
      ...scene(drips, [
        ['Fifteen fixed checks', 'Duplicated instructions, model misfit, idle re-caching, approval friction, MCP overhead, repeated file reads, compaction storms, subagent fanout and more. They are rules: no prompt is sent to an LLM.'],
        ['The proof is on the card', '<b>Why?</b> shows the evidence behind every suggestion, and what it would save. <a href="/use-cases/cut-the-cloud-bill">Follow a bill until it’s small</a>.'],
        ['Use the allowance you have', 'When a plan is on pace to have room at reset, open unfinished work on that account from Coach.'],
        ['Undo means undo', 'A repair is applied through an ordinary Action. Undo takes back exactly that, and never overwrites what you changed later.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'three-truths',
      label: 'Prices and plan fit',
      items: [
        {
          id: 'prices',
          flip: true,
          title: 'Prices you can check, change and apply again',
          text: 'Happier pulls the LiteLLM catalog (~2,769 text-token models), says when the prices are from, and brings an offline snapshot for air-gapped Homes. Vendor-reported costs, API-equivalent estimates, the monthly price you entered and dated list prices are never blended, and unpriced tokens stay unpriced instead of turning into $0.',
          points: [
            'Set custom input, output, cache-read, and cache-write rates or map custom endpoints via <code>Price as…</code>',
            'Editing a rate re-prices historical API-equivalent charts at query time without altering vendor invoices',
            'Enter your monthly price (stored encrypted) to see an honest Plan-fit multiple against API-equivalent value',
          ],
          pic: {
            ...D2_VIEWS_OV,
            crop: [1480, 1640, 1110, 600],
            alt: 'Efficiency for the last 30 days: 91% cache hit, $2.16 per million tokens, $65 per merged PR, $386 spent on work that was not kept, and tokens split into input, output, cache and reasoning.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'flow',
      title: 'Where did it all go?<br>Follow the tail lights.',
      lede: 'One picture of the whole month: from each agent, through your projects, to what became of it.',
      ...scene(motorway, [
        ['Money or tokens', 'Look at what it cost or how much was used. Choose another period, and the roads change with it.'],
        ['Down to the pull request', 'Go on from any of them to the sessions, branches and pull requests behind it.'],
        ['Nothing is hidden', 'Work that no pull request belongs to gets a road of its own. If a price is missing, it says so.'],
        ['What is merged work?', 'It comes from your pull requests: merged, open, draft or closed. Not from a guess.'],
      ]),
    },

    {
      type: 'custom',
      id: 'what-it-bought',
      title: 'What did all those<br>tokens buy?',
      lede: 'Merged pull requests, branches that shipped and commits, for a month, a week or one project. And what one of each has&nbsp;cost.',
      ...scene(pinata, [
        ['The answer first', 'The Work view opens with what the period bought. Under it stand the projects and branches.'],
        ['Branch by branch', 'What one session cost, which agents worked on it, how many lines were kept, and the pull request it became.'],
        ['The busiest week', 'The Score draws every hour your agents were at work, and marks the week with the most.'],
        ['Only what is proven', 'A merge counts when recorded work leads to it, not because a name matches. If a price is missing, it says “at least”.'],
      ]),
    },

    {
      type: 'custom',
      id: 'limits',
      title: 'Share the account.<br>Everybody gets a bowl.',
      lede: 'Set a daily, weekly or monthly limit for a shared key, a Group or one person. An empty bowl stops one of them, and nobody else.',
      ...scene(feeders, [
        ['Requests, tokens or cost', 'Limits hold for admitted brokered traffic and for supported external keys. Requests that are already running can finish.'],
        ['For yourself, only a nudge', 'A personal pace target tells you when the week runs ahead of an even pace. It never blocks your own sessions. ' + bellLink('Other bills: say when it’s too much', '#ideas') + '.'],
        ['Raise it while they work', 'Change the maximum whenever you like. Running sessions go on, and the next request is checked against it.'],
        ['Private stays private', 'Managers see what shared credentials used. Separately supplied accounts and private sessions stay out of it.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'limits-in-the-app',
      label: 'Shared usage in the app',
      items: [
        {
          id: 'by-person',
          flip: false,
          title: 'Who used what, on one card',
          text: 'Team managers see shared-credential usage by person, model and session, with the limit and what is left of it. Beside each agent stands its use against the week before, and how much of the Team’s input came from cache. Private accounts stay private.',
          pic: { html: TEAM_CARD, ar: 1.24, w: 520, alt: 'Usage of a shared Anthropic key: daily limit of 5M tokens, 74% used, and three people with their tokens and cost.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'job-limit',
      title: 'Leave them alone.<br>Not with the minibar.',
      lede: 'Set an amount for one job or one report, and choose what happens there: Happier tells you, asks you, or starts nothing new.',
      ...scene(minibar, [
        ['Count it your way', 'In tokens, in money billed or in value at API prices. It begins with the one that fits who pays for the job.'],
        ['What’s under way may finish', 'Work that has already started can go past the amount. The form says so before you save it. When you allow more, it is held again once more has been used. <a href="/features/agent-swarms#spending">With hundreds of agents</a>.'],
        ['Nothing is made up', 'If something can’t be counted yet, it says so and calls the amount a minimum. It is never shown as zero, and a job isn’t paused on a guess.'],
        ['One report, one limit', 'The Monday report used to cost 40 cents, and last week it was nine euros? Give it a monthly limit of its own, and the schedule pauses until the next month. Computer time is counted separately. <a href="/features/bots">Bots and reports</a>'],
      ]),
    },

    {
      type: 'custom',
      id: 'month-card',
      title: 'Your month on a card.<br>Dressed to be seen.',
      lede: 'What you and your agents got done, as a picture you like to show. Seven styles, and always your own numbers.',
      ...scene(catwalk, [
        ['The dollars stay backstage', 'Money and project names are off until you switch them on. You choose every line that shows.'],
        ['For every place', 'A square, a story for the phone, a link preview or a badge.'],
        ['A month, a quarter, a year', 'Or everything so far. The numbers are the ones Usage shows, never rounded up for the picture.'],
        ['Shown when you say so', 'Nobody sees it before you share it. Copy it, save it or send it.'],
      ]),
    },

    {
      type: 'tabs',
      id: 'more-views',
      title: 'More ways to look at it',
      railLabel: 'Reset planner, Recaps, App LLM costs, and Team usage',
      items: [
        {
          id: 'reset-planner',
          label: 'Reset planner',
          icon: 'clock',
          title: 'Queue work for the next reset',
          text: 'Export upcoming reset and renewal windows to your calendar (.ics), hold a pending Session start until the next fresh window (even if your laptop sleeps), and manage banked reset credits on eligible Claude OAuth accounts or opt-in Codex pools.',
          pic: {
            ...P2_RESET,
            alt: 'Reset planner timeline showing queued work, upcoming 5-hour and weekly resets, and per-account defaults.',
          },
        },
        {
          id: 'recaps',
          label: 'Recaps',
          icon: 'palette',
          title: 'Your month on a card',
          text: 'See how you work in Sky of days, Steering tide, A day in agents, Run length, Orbit, Constellation, and Agent river, all backed by the same exact-value query model. The Recap view reads a month or a year as one report: a sentence of what you measured, your best day and fastest merge, the period’s figures and the period by agent. Personal records can show your best-used week when past allowance readings support it. Compose private recaps across 7 styles (Daybreak, Sigil, Editorial, Glass, Holo, Skyline, Terminal) with dollars and project names off by default.',
          pic: {
            ...S2_CARD_C,
            alt: 'Private recap card composer with seven visual styles, format selector, and per-field privacy switches.',
          },
        },
        {
          id: 'your-apps',
          label: 'App LLM costs',
          icon: 'server',
          title: 'What your own apps spend',
          text: 'Switch the Sources chooser from Agents to Your apps to inspect OpenTelemetry (OTLP) GenAI spans from your deployed services, grouped by Environment, service, HTTP route, model, and operation, priced with your catalog and overrides, and never blended into coding-agent totals. <a class="usg-inline-link" href="/features/monitoring">See App Monitoring →</a>',
          pic: {
            real: 'usage-your-apps',
            crop: [464, 344, 2040, 660],
            alt: 'Usage with Sources set to Your apps for billing-api, last 30 days at API prices: Production $166.00 (88%), Staging $21.00 (11%) and Preview #212 $2.00 (1%), API-equivalent, not your bill.',
          },
        },
        {
          id: 'team-usage',
          label: 'Team usage',
          icon: 'team',
          title: 'Charge it back to the right team',
          text: 'Managers see rollups for admitted brokered traffic and supported external-key request metrics across 8 dimensions (person, external API key, model, session, source account, worker, broker, delivery mode) with formula-safe CSV export and daily, weekly, or monthly limits. Already-running requests can finish; separately supplied accounts and private sessions stay private. <a class="usg-inline-link" href="/features/teams">Explore Teams →</a>',
          pic: {
            ...TEAM_CRED,
            alt: 'Shared Team credential usage rollup showing requests, tokens, reported cost, and daily usage bars.',
          },
        },
      ],
    },

    {
      type: 'extras',
      id: 'gets',
      title: 'Cost, quota and usage, never mashed into one chart',
      items: [
        {
          icon: 'gauge',
          href: '#more-views',
          title: '10 presets &amp; 31 composable widgets',
          text: 'Switch between Overview, Costs, Work, Usage, Plans, Coach, How you work, Sources, Agents, and Recap, or build custom views.',
        },
        {
          icon: 'pulse',
          href: '#pools',
          title: 'Switch to a fresh account before the limit',
          text: 'See every 5-hour and weekly limit live. A running Claude Code or Codex session moves to another account in your pool with quota left before it hits one.',
        },
        {
          icon: 'cube',
          href: '#prices',
          title: 'Auto-updated prices &amp; overrides',
          text: '~2,769-model LiteLLM catalog with offline fallback, per-model overrides, <code>Price as…</code> mapping, and historical re-pricing.',
        },
        {
          icon: 'branch',
          href: '#work-autopsy',
          title: 'Evidence-linked PR &amp; session autopsy',
          text: 'Trace tokens through exact <code>turn → checkpoint → commit → PR</code> evidence without faking authorship from branch names.',
        },
        {
          icon: 'server',
          href: '#more-views',
          title: 'App LLM costs, separate from agents',
          text: 'Inspect OTLP GenAI API calls made by your own deployed apps in the same surface, kept strictly separate from Agent totals.',
        },
        {
          icon: 'team',
          href: '#coach',
          title: '15-check Coach &amp; Team limits',
          text: 'Fix cache-busting and model misfit with atomic Undo, and enforce daily/weekly/monthly caps on shared Team credentials.',
        },
      ],
    },

    /* 6. More Capabilities Grid (#everything-else) */
    {
      type: 'extras',
      id: 'everything-else',
      title: 'Made for a quick look on desktop, phone and CLI',
      items: [
        {
          icon: 'bookmark',
          title: 'Custom views &amp; per-field Pin',
          text: 'Create named views, pin one widget to “This month” while the page follows “Last 7 days”, or add any widget to Home or Project.',
        },
        {
          icon: 'sessions',
          title: 'Session Usage drill-down',
          text: 'Open Usage on any session to inspect its exact token flow, cache hit rate, and cost breakdown.',
        },
        {
          icon: 'pulse',
          title: 'Progressive batched queries',
          text: 'Deduplicates requests and keeps prior values on refresh errors with Retry, never flashing fake <code>$0</code> totals.',
        },
        {
          icon: 'target',
          title: 'Advisory personal pace targets',
          text: 'Get nudged when your weekly burn runs ahead of even pace without hard-blocking your own sessions.',
        },
        {
          icon: 'clock',
          title: 'Quota history that stays',
          text: 'Your Home keeps quota readings in full until its owner sets an age. Older days then keep a daily summary (encrypted on E2EE accounts).',
        },
        {
          icon: 'check',
          title: 'Zero fabricated carbon numbers',
          text: 'Happier refuses to invent CO₂ or energy numbers from raw token counts when serving hardware and grid facts are missing.',
        },
        {
          icon: 'file',
          title: 'JSON, CSV &amp; text export',
          text: 'Export personal analytics or formula-safe Team credential CSV receipts straight from the UI or CLI.',
        },
        {
          icon: 'terminal',
          href: '/features/cli-sdk',
          title: 'Query usage from scripts',
          text: 'Pull spend and quota numbers into your own tooling with the Happier CLI and SDK.',
        },
        {
          icon: 'workflow',
          href: '/features/actions',
          title: 'Usage Actions for agents',
          text: 'Agents, MCP, and the CLI can read the same usage and limit data you see in the app through Actions.',
        },
        {
          icon: 'cube',
          href: '/features/plugins',
          title: 'Plugin-extensible Coach &amp; charts',
          text: 'External agents can report usage and plugins can subscribe to live usage updates.',
        },
      ],
    },

    /* 7. Technical Proof Ledger (#under-hood) */
    {
      type: 'ledger',
      id: 'under-hood',
      title: 'Privacy, precision, retention and Actions',
      rows: [
        {
          title: 'Honest E2EE privacy boundary',
          claim: 'Numbers queryable, prompts never sent',
          body: 'Token counts, models, agents, timestamps, and costs are server-queryable so phone and multi-machine dashboards work while laptops sleep. Prompts, replies, tool arguments, and file paths are never sent.',
          specs: [
            ['Server-queryable', 'numbers, models, timestamps, costs'],
            ['Never sent', 'prompts, replies, paths'],
            ['E2EE-sealed on encrypted accounts', 'credentials, quota snapshots &amp; history, project labels, entered subscription prices'],
          ],
          pic: {
            ...D2_SRC_A,
            alt: 'Consented outside-Happier sources and privacy disclosure before any local log is read.',
          },
          cap: 'Explicit E2EE boundary: server-queryable numbers only, zero prompt or file-path upload.',
        },
        {
          title: 'Five cost facts & minor-unit math',
          claim: 'Five separate facts, no penny drift',
          body: 'Decimal minor-unit arithmetic avoids floating-point penny drift. Vendor-reported cost, API-equivalent estimate, You entered, dated list price, and You paid are stored and displayed as separate facts.',
          specs: [
            ['Unknowns', 'Unknown values stay unknown, never <code>$0</code>'],
            ['Catalog', 'LiteLLM ~2,769-model catalog + bundled offline snapshot'],
            ['Separation', '<code>Agents / Your apps</code> strictly exclusive (never summed)'],
          ],
          pic: {
            ...D2_VIEWS_OV,
            alt: 'Usage Overview separating API-equivalent estimates from subscription capacity and vendor costs.',
          },
          cap: 'Decimal minor-unit accounting, unknowns kept unknown, and strict Agents / Your apps separation.',
        },
        {
          title: 'Retention & self-hosted controls',
          claim: 'Full history until you set an age',
          body: 'A Home keeps Usage and quota detail until its owner sets an age. Quota readings past that age leave a daily UTC summary that stays end-to-end encrypted on E2EE accounts. Self-hosted Homes can also turn off outbound LiteLLM catalog fetches. If a Home sets an age limit for Usage events, personal analytics flags periods that overlap deleted history.',
          specs: [
            ['Default', 'Nothing is deleted by age'],
            ['With an age', 'Older quota detail becomes daily UTC summaries'],
            ['Air-gapped Homes', 'Offline price catalog snapshot'],
          ],
          code: {
            title: 'Retention & offline pricing',
            html: `<span class="c-sun">Quota detail</span>      Kept until the Home sets an age
<span class="c-sun">Past that age</span>     Daily UTC summaries
<span class="c-sun">Encryption</span>        Summaries stay end-to-end encrypted on E2EE accounts
<span class="c-sun">Price catalog</span>     Bundled offline LiteLLM snapshot (~2,769 models)
<span class="c-sun">Outbound fetch</span>    Can be turned off for air-gapped Homes`,
          },
          cap: 'Full history by default. With an age set, older quota detail becomes encrypted daily summaries.',
        },
        {
          title: 'Actions, CLI & MCP parity',
          claim: 'One Action surface for app, CLI, and MCP',
          body: 'Every personal and team usage query, price override, source consent, and CSV export is a typed Action, so the app, the CLI, and MCP clients all run the same operation.',
          specs: [
            ['Analytics', 'Query any view, period or breakdown'],
            ['Pricing', 'Read prices and refresh the catalog'],
            ['Sources', 'Find outside sources, give or withdraw consent'],
            ['Quotas &amp; Teams', 'Read live limits, export Team usage'],
          ],
          code: {
            title: 'Typed Actions (CLI / MCP)',
            copy: 'happier usage query --period 30d --format json',
            html: `<span class="c-sun">$</span> happier usage query --period 30d --format json
<span class="c-sun">$</span> happier usage prices refresh
<span class="c-sun">$</span> happier usage sources discover
<span class="c-sun">$</span> happier teams credentials usage export --format csv`,
          },
          cap: 'Every usage query, price override, source consent, and team CSV export shares one Action surface.',
        },
      ],
    },

    /* 8. FAQ (#faq) */
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about usage, pricing, quotas, and teams',
      items: [
        [
          'Are my usage numbers end-to-end encrypted?',
          'On an E2EE account, your connected-account credentials, quota snapshots, quota history, readable project labels, and entered subscription prices are end-to-end encrypted. Numeric usage accounting (token counts, models, agents, timestamps, and costs) is stored server-queryable so phone and multi-machine views work while your machines sleep; prompts, replies, and file paths are never sent.',
        ],
        [
          'Does Happier scan my terminal or VS Code agent logs automatically?',
          'No. Discovery checks metadata only and shows inline found-source cards. Happier reads outside-Happier logs for Claude Code, Codex, Pi, OpenCode, or Qwen Code only after your explicit per-machine consent, and you can stop or delete that source\'s history anytime.',
        ],
        [
          'How does Happier price custom or newly listed models and internal endpoints?',
          'The server tracks the LiteLLM model price catalog (~2,769 models) with an offline bundled fallback and visible prices-as-of provenance. You can set custom input/output/cache rates or map any model via <code>Price as…</code> to re-price historical API-equivalent charts immediately without altering vendor-reported invoices.',
        ],
        [
          'Can I track LLM calls made by my own apps, not just coding agents?',
          'Yes. Switch the Sources chooser to Your apps to view OpenTelemetry (OTLP) GenAI spans from your deployed environments, services, and HTTP routes, priced with your catalog and overrides, and kept strictly separate from coding-agent totals.',
        ],
        [
          'Will my session stop when an account hits its usage limit?',
          'New pools can switch accounts at 15% quota remaining. Claude Code subscription pools and Codex ChatGPT pools can switch during the same turn, and background Runs can also recover after a usage limit. Pi can switch its Claude subscription and ChatGPT pools between turns. A switch requires another eligible account. Expiring first, the default, uses the account whose allowance resets or expires sooner, and provider credits are used only after included quota runs out.',
        ],
        [
          'Can I see how my agents, projects and outcomes connect?',
          'Yes. On desktop, open the Agent–Project–outcome <a href="#flow">flow chart in Usage</a> to trace work and cost across agents, projects, sessions, branches and PRs, and jump straight to any item.',
        ],
        [
          'Will Happier warn me when part of my subscription is about to go unused?',
          'Yes. The Coach says how much of an allowance would go unused and by which day, and opens unfinished work on that account; you decide what runs. Alerts can also reach you days before a saved reset expires or a subscription ends, and tell you at the reset if something was left over.',
        ],
        [
          'Can a Team have a monthly budget?',
          'Yes. Set one for the whole Team, for a member or for a project, and see at once whether the month will last. A budget only informs; <a href="#limits">limits for each shared key</a> are what stops a request.',
        ],
        [
          'Can a Team admin see my personal Claude or Codex usage?',
          'Only if you choose to share it. You pick what a Team’s owners and admins see: nothing, which is the default, your totals, your projects, or your projects and session titles. A preview shows exactly what they would see, and you can take it back at any time. Your use of shared Team credentials is separate: managers see it across 8 dimensions, and you see your own part.',
        ],
        [
          'How do Team spending limits work?',
          'Managers can set daily, weekly, or monthly limits by request count, tokens, or cost across a credential, Group, or member. Limits enforce on admitted brokered traffic and supported external-key request counts (already-running requests can finish); separately supplied accounts and direct delivery bypass broker enforcement.',
        ],
        [
          'What about Claude and Codex reset credits?',
          'Eligible Claude subscription OAuth accounts support manual reset-credit checks and redemption (using an undocumented provider endpoint, irreversible once spent), and Codex pools offer opt-in automatic reset recovery (off by default) only when no ready pool account remains.',
        ],
      ],
    },
  ],

  /* 9. Close CTA */
  close: {
    title: 'Keep every turn running.<br>See where every token went.',
    text: 'Automatic account hand-off before limits hit, live subscription quotas, and honest token and cost accounting across every agent and app.',
    gaTitle: 'Keep every turn running, and see where every token went.',
    gaText: 'Automatic account hand-off before limits hit, live subscription quotas, and honest token and cost accounting across every agent and app.',
  },
};
