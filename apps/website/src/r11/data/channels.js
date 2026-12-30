// Channels: your agents answer where you already talk. A live scene opens each chapter (../scenes/channels); the setup, real screenshots and
// facts follow it.
// What the page may say, from apps/docs extending/channels.mdx and packages/plugins/channels: /allow and /deny work in a linked Session thread
// once approvals are on for that room; thread routers keep chat approvals off; GitHub replies post only after you approve them; a link
// starts with "asks when needed" and its limit is the owner's choice, whoever joins the room; Slack alone shows status messages.
import { CHANNELS, wallOf } from '../engines/works-with.js';
import { facts } from '../scenes/markup.js';
import * as apps from '../scenes/channels/apps.js';
import * as chameleon from '../scenes/channels/chameleon.js';
import * as rooster from '../scenes/channels/rooster.js';
import * as crabs from '../scenes/channels/crabs.js';
import * as carwash from '../scenes/channels/carwash.js';
import * as treehouse from '../scenes/channels/treehouse.js';
import * as yoyo from '../scenes/channels/yoyo.js';
import * as setup from '../scenes/channels/setup.js';
import * as station from '../scenes/channels/station.js';

// The app's screens. Every crop ends in a gap of the app, with some of its own background around what it shows.
const LINKED = { r11: 'discussions/discussion-bridge', size: [2880, 2360] };
const BOT_PANEL = { ...LINKED, crop: [1080, 1100, 1370, 790] };
const SESSION_TAB = { lab: 'channels/session-S1', size: [2880, 1880], crop: [2196, 96, 664, 380] };
const whole = (real, w, h) => ({ real, size: [w, h], crop: [0, 0, w, h] });
const RECOVERY = whole('channels-delivery-recovery', 908, 428), PAUSE = whole('channels-pause', 1040, 466);

const CLI_ACTIONS_CODE = {
  title: 'Channels from the command line',
  copy: 'happier actions search channels',
  html: `<span class="c-dim"># Find every Channels Action: connect, link, pause, recover</span>
<span class="c-sun">$</span> happier actions search channels

<span class="c-dim"># The same Actions run from the app, the CLI, your agents and MCP.</span>
<span class="c-dim"># Each edit carries a revision check, so two edits never collide.</span>`,
};

const PROVIDERS_CODE = {
  title: 'Bundled channel providers',
  html: `<span class="c-dim"># Shipped with Happier 0.3, each one connects outward</span>
<span class="c-sun">channel-slack</span>      Slack channels, DMs, and threads
<span class="c-sun">channel-discord</span>    Discord channels and threads
<span class="c-sun">channel-telegram</span>   Telegram chats and forum topics
<span class="c-sun">channel-email</span>      IMAP/SMTP and Microsoft 365 mailboxes
<span class="c-sun">scm-github</span>         Pull request comments and CI

<span class="c-dim"># Add Matrix, Teams, or a Gmail API transport</span>
<span class="c-dim"># through the public provider contract.</span>`,
};

const WEBHOOK_CODE = {
  title: 'A brief that failed, as your systems get it',
  html: `<span class="c-dim"># The webhook you set on the Run notification</span>
<span class="c-sun">POST</span> https://ops.acme.dev/hooks/happier
topic: workflow_run_update

<span class="c-dim"># Signed, so you know it came from your Happier:</span>
<span class="c-dim"># HMAC-SHA256 of the body</span>
x-happier-signature-256: sha256=…`,
};

export default {
  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Your agents answer<br>where you already&nbsp;talk.',
    lede: 'Message a coding agent from Slack, Discord, Telegram, Email or GitHub. Happier routes it into a live Session on your own machine, asks you before anything risky, and answers in the very same&nbsp;thread.',
    scene: chameleon.html,
    mount: chameleon.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Slack, Discord, Telegram, Email, and GitHub, wired to the agents you already run',
      items: [...wallOf(CHANNELS), { mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { icon: 'chat', label: 'Discussions' }, { icon: 'workflow', label: 'Workflows' }, { icon: 'bell', label: 'Notifications' }],
    },

    {
      type: 'custom',
      id: 'thread-sync',
      title: 'Ask in the thread.<br>Say yes in the&nbsp;thread.',
      lede: 'The message goes into a live Session, the agent stops where it needs you, and the answer lands right&nbsp;there.',
      html: apps.html + facts([
        ['Six commands in the thread', 'Linked Sessions take <code>/allow</code>, <code>/deny</code>, <code>/answer</code>, <code>/stop</code>, <code>/new</code> and <code>/resume</code>.'],
        ['Off until you turn it on', 'Chat approvals stay off until you turn them on for a room. Your phone and desktop can always answer.'],
        ['Slack shows how far it is', 'Received, working, waiting for approval, finished: a status only, never your code.'],
        ['Email and GitHub ask you in Happier', 'A drafted GitHub reply posts only after your yes, and a mail thread’s approvals wait in Needs you.'],
      ]),
      mount: apps.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'how-a-message-travels',
      title: 'It comes back<br>to the same&nbsp;hand.',
      lede: 'Every message is checked against who may talk to the agent, then goes to the Session, Discussion, or fresh Session it belongs to. The reply goes back to the same thread,&nbsp;once.',
      html: yoyo.html + facts([
        ['Works on your machine', 'Your machine dials out to each app. There are no open ports, and the message travels end-to-end encrypted to your Session.'],
        ['Asks before anything risky', 'Approve in the thread or on your phone. Until then the agent stops there.'],
        ['The transcript names who asked', 'Every message says who wrote it, in which app and where.'],
        ['Split to fit', 'A long reply is split to what each app allows, and posted once.'],
      ]),
      mount: yoyo.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'who-may-write',
      title: 'You say who comes up.<br>And how&nbsp;high.',
      lede: 'Nobody reaches your agent unless you let them in. You choose the people, and the most the agent may do for them, for every conversation.',
      html: treehouse.html + facts([
        ['A code, a link or a QR', 'People prove who they are with <code>/pair</code> and a short code. A shared room starts paused until you review it.'],
        ['Everyone else', 'A stranger’s message in a room is dropped, and you can see that it was.'],
        ['Forwarded words stay words', 'Forwarded messages are plain text and can never run a command.'],
        ['You choose what goes back', 'Replies only, the whole conversation, or nothing at all.'],
      ]),
      mount: treehouse.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'link-flow',
      title: 'Five steps to the first&nbsp;message.',
      lede: 'Link a conversation, prove who can talk, and test it. A shared channel is safe before anybody writes in&nbsp;it.',
      html: setup.html,
      mount: setup.mount,
    },

    {
      type: 'custom',
      id: 'verified-email',
      title: 'Checked at the gate.<br>Washed before it’s&nbsp;read.',
      lede: 'Email from people you allow reaches your agent, verified and clean. Look-alike senders never do.',
      html: carwash.html + facts([
        ['Your mail server vouches for them', 'Only authenticated mail gets through (DMARC and DKIM, or Exchange internal mail), from the people and domains you allow.'],
        ['Only the message is left', 'Quoted history, signatures, scripts, hidden HTML, and tracking pixels go. Attachments stay, and a forward still says it is one.'],
        ['Answers like a colleague', 'Replies thread properly, go strictly to the verified sender, and never answer an auto-responder.'],
        ['Your team mailbox', 'Microsoft 365 without a user password, or your own mail server. <a href="/use-cases/answer-customers">Four complaints, answered the same day</a>.'],
      ]),
      mount: carwash.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'thread-router',
      title: 'Every new thread finds<br>a shell of its&nbsp;own.',
      lede: 'Turn on a thread router and every new email thread, Slack or Discord child thread, or Telegram forum topic gets its own clean Session, with only the tools you&nbsp;allow.',
      html: crabs.html + facts([
        ['Ordered routes, first match wins', 'Send forwarded mail, sales leads, or support questions to different agents (Claude Code, Codex, Antigravity), each with its permission mode and exact tool allowlist.'],
        ['Every thread stays isolated', 'Each Session admits only its original sender. Nobody else can steer it.'],
        ['Archived, not gone', 'An archived thread Session comes back when new mail arrives.'],
        ['Routers by code', 'Set up a Telegram forum or Discord router with a code, saved paused until you review it.'],
      ]),
      mount: crabs.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Honest delivery, Pause, and linked conversations',
      items: [
        {
          id: 'delivery-honesty',
          title: 'Did it arrive?<br>It never&nbsp;guesses.',
          text: 'If a network hiccup leaves a reply uncertain, Happier never posts it again on its own. In the connection’s Channels settings, open Resolve delivery outcome and choose: Accept as sent, or Discard delivery.',
          points: [
            '<b>One clear next step</b>. Retry the connection, retry a saved incoming message (after three attempts it waits for you, with Retry saved input), or send again once you unarchive a thread.',
            '<b>Automatic catch-up</b>. Backoff grows gently and honors each provider’s rate limits, and held replies go out on their own once the Session recovers.',
          ],
          pic: { ...RECOVERY, alt: 'An uncertain delivery in Channels settings, with Accept as sent and Discard delivery.' },
        },
        {
          id: 'pause',
          flip: true,
          title: 'Pause it.<br>Nothing is&nbsp;lost.',
          text: 'Pause a linked conversation from its own page. Messages stop in both directions, and every link stays as it&nbsp;is.',
          points: ['<b>Instant and reversible</b>. Resume, and it goes on with the same rules.', '<b>Whole routers too</b>. Pausing a router pauses every child thread.'],
          pic: { ...PAUSE, alt: 'The linked conversation offers Pause to stop taking messages in and sending replies.' },
        },
      ],
    },
    {
      type: 'custom',
      id: 'wake',
      title: 'A mail at night.<br>One computer gets&nbsp;up.',
      lede: 'Your cloud computer sleeps, and somebody writes to it. Your Home checks who it is, starts the computer, and the answer is there before the coffee.',
      html: station.html + facts([
        ['Mail to an address of your own', 'You connect it through Resend and say who may wake the computer. It counts only if the mail is really from them.'],
        ['From chats as well', 'Slack and Discord through your Home’s app, or a Telegram bot in a chat, a group or one topic of it.'],
        ['In doubt, it waits', 'A mail that isn’t clear starts nothing. It’s kept, and the computer looks at it the next time it’s on.'],
        ['Asleep again by itself', 'After an hour without work, or whenever you say. Your own laptop is never woken. <a href="/features/always-on#wake">How computers wake and sleep</a>.'],
      ]),
      mount: station.mount,
      bleed: true,
    },
    {
      type: 'spotlights',
      id: 'spotlights-session',
      label: 'Linked conversations inside Happier',
      items: [
        {
          id: 'session-side',
          wide: true,
          title: 'See and steer every linked&nbsp;conversation.',
          text: 'Each conversation shows which Session it talks to, who may talk to it, what it sends back, how approvals work, and whether its bot is healthy, with Pause and Unlink one tap away.',
          points: [
            '<b>External conversations tab</b>. Beside the transcript, every linked chat with its last reply status, like “Sending · 10:42” or “Not delivered”. Open one for Pause, Resume, Open in Channels or Unlink.',
            '<b>Composer chips</b>. A failed reply shows up right where you type, so it never goes unnoticed.',
            '<b>Inbox, Needs you & widgets</b>. Approvals name the exact conversation and person, and the Channels widget fits on any Work Board or your Home screen.',
          ],
          pic: { ...LINKED, crop: [112, 82, 2488, 1002], narrow: { phone: 'channels.hero-phone', alt: 'Channels on a phone showing linked Discord, Email, Slack, and Telegram conversations.' }, alt: 'Happier Channels: Telegram, Discord and GitHub conversations in the sidebar, and the Discord #happier-dev room linked to the Review #2481 Session on MacBook Pro, with what it listens to, who can talk to it, what it sends back and approvals.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'briefs',
      title: 'Seven o’clock.<br>Everybody knows.',
      lede: 'A schedule in your time zone starts the morning brief. An agent writes it, Happier posts it, and whoever answers talks to the agent that wrote&nbsp;it.',
      html: rooster.html + facts([
        ['The schedule fires', '07:00 on weekdays, Europe/Zurich, for example. It starts the brief <a href="/features/workflows">Workflow</a>.'],
        ['The agent writes it', 'Your Session gathers repo, deploy, or incident updates and formats clean text and HTML. Claude Code, Codex or Antigravity.'],
        ['Replies return to the Session', 'Anyone who answers the brief lands directly back in the Session that owns it, for follow-up.'],
        ['You hear when it fails', 'If a brief fails or its outcome is uncertain, Happier can send a signed webhook to your own systems.'],
      ]),
      mount: rooster.mount,
      bleed: true,
    },

    {
      type: 'extras',
      id: 'everywhere',
      title: 'More than a&nbsp;reply.',
      lede: 'Alerts, team Discussions, chat-triggered Workflows, and PR Watch go through the same&nbsp;bots.',
      items: [
        {
          icon: 'bell',
          title: 'Alerts to chat & push tools',
          text: 'Send health-check and deployment alerts to Slack, Discord, Telegram, or email through your existing bot, or push to ntfy, Teams Workflows, Mattermost, Gotify, and Pushover.',
        },
        {
          icon: 'chat',
          href: '/features/discussions',
          title: 'Discussions bridge',
          text: 'Point a channel at a Discussion so outside threads become root messages; each reply going back out waits for your approval.',
        },
        {
          icon: 'workflow',
          href: '/features/workflows',
          title: 'Chat-triggered Workflows',
          text: 'Watch a Slack conversation, Discord channel, or Telegram chat to start a Workflow; only the final encrypted result (or nothing) goes back.',
        },
        {
          icon: 'issue',
          title: 'GitHub PR comments & PR Watch',
          text: 'Wake a Session on PR comments from repository writers or on CI failures. PR Watch offers Off, Notify, Analyse, Address, and Auto-fix.',
        },
        {
          icon: 'bot',
          href: '/features/bots',
          title: 'Persistent Bots in your chat',
          text: 'Link a persistent Bot with its own instructions and memory to handle recurring questions in Slack, Discord, or Email.',
        },
        {
          icon: 'lock',
          title: 'Verified identity to your MCP',
          text: 'Your MCP backend learns who asked, from which message and Session, vouched for by Happier and impossible for a caller to forge.',
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything Channels can&nbsp;do.',
      lede: `${CHANNELS.length} providers, thread routers, verified email, and replies that land exactly once.`,
      items: [
        {
          icon: 'channels',
          href: '#thread-sync',
          title: `${CHANNELS.length} providers, zero open ports`,
          text: 'Default Channels connections reach their providers from your machine. GitHub Channels can use checkpointed polling.',
        },
        {
          icon: 'check',
          href: '#link-flow',
          title: 'Guided setup & missing-scope checks',
          text: 'Walk through provider setup, check exact Discord permissions, and catch a Telegram bot another app is already using.',
        },
        {
          icon: 'machines',
          href: '#under-the-hood',
          title: 'Pick the bot’s machine & move it',
          text: 'Run each bot on the machine you choose, transfer it with review, or stop channel intake on a machine instantly.',
        },
        {
          icon: 'workflow',
          href: '#everywhere',
          title: 'Link to Sessions, Discussions & Workflows',
          text: 'Point any channel at an active Session, a team Discussion, or a Workflow trigger.',
        },
        {
          icon: 'branch',
          href: '#thread-router',
          title: 'A fresh Session for every thread',
          text: 'Route each new email thread, Slack/Discord thread, or Telegram topic to its own clean Session.',
        },
        {
          icon: 'clock',
          href: '#wake',
          title: 'A message wakes a sleeping cloud computer',
          text: 'Mail from people you allow, Slack, Discord, or a Telegram chat, group or topic. In doubt, it waits.',
        },
        {
          icon: 'team',
          href: '#thread-router',
          title: 'Sender rules & ordered routes',
          text: 'Match senders and forwarded mail to locked-down agent routes like "Codex · No tools".',
        },
        {
          icon: 'key',
          href: '#who-may-write',
          title: 'Who may write & codes',
          text: 'Prove identity with an 8-character code and QR; shared rooms always land paused for review.',
        },
        {
          icon: 'lock',
          href: '#verified-email',
          title: 'Verified email (DMARC, DKIM, Exchange)',
          text: 'Verify sender headers before an agent reads a word; strip signatures, pixels, and quoted noise.',
        },
        {
          icon: 'gauge',
          href: '#who-may-write',
          title: 'Per-room permission ceiling',
          text: 'Set the most the agent may do for each chat, from Read-only to Auto. By default it asks when it needs to.',
        },
        {
          icon: 'terminal',
          href: '#thread-sync',
          title: 'Six chat commands right in the thread',
          text: 'Use /stop, /allow, /deny, /answer, /new, and /resume without leaving Slack, Discord, or Telegram.',
        },
        {
          icon: 'pulse',
          href: '#thread-sync',
          title: 'Live Slack status updates',
          text: 'Slack shows received, working, waiting for approval, and finished, never your code.',
        },
        {
          icon: 'review',
          href: '#delivery-honesty',
          title: 'Recover messages with unknown delivery status',
          text: 'When a delivery status is unknown, you choose Accept as sent or Discard. Happier never guesses or posts twice.',
        },
        {
          icon: 'clock',
          href: '#pause',
          title: 'One-tap Pause without unlinking',
          text: 'Pause messages in both directions without deleting anything; pausing a router pauses every thread.',
        },
        {
          icon: 'sessions',
          href: '#session-side',
          title: 'External conversations in your Session',
          text: 'See who can talk, what goes back, approvals, and last reply status right inside your coding Session.',
        },
        {
          icon: 'apps',
          href: '#session-side',
          title: 'Composer chips, Board & Home widgets',
          text: 'Spot failed replies where you type and keep an eye on linked chats from your dashboard.',
        },
        {
          icon: 'bell',
          href: '#everywhere',
          title: 'Alerts to Slack, Discord, Telegram & email',
          text: 'Route health-check and deployment alerts through your existing bots, zero agent setup required.',
        },
        {
          icon: 'issue',
          href: '#everywhere',
          title: 'Chat triggers & GitHub PR Watch',
          text: 'Trigger Workflows from Slack, Discord, or Telegram messages, and watch PR comments and CI.',
        },
        {
          icon: 'rocket',
          href: '#briefs',
          title: 'Scheduled briefs & new outreach',
          text: 'Post daily digests into existing chats or start new email, Discord, or Telegram threads.',
        },
        {
          icon: 'cube',
          href: '#everywhere',
          title: 'Verified sender identity for your MCP servers',
          text: 'Your MCP backend learns who really asked, vouched for by Happier and impossible for a caller to forge.',
        },
        {
          icon: 'file',
          href: '#under-the-hood',
          title: 'CLI Actions & custom channel plugins',
          text: 'Script every connection and link, or add Matrix, Teams, or Gmail API through the public provider contract.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Made for real chats,<br>and real&nbsp;inboxes.',
      lede: 'Practical safeguards built into Channels.',
      items: [
        {
          icon: 'bell',
          title: 'Telegram conflict detection',
          text: 'Spots another app using the same bot and removes an old webhook only with your confirmation.',
        },
        {
          icon: 'check',
          title: 'Discord exact-channel permissions',
          text: 'Checks permissions at the target channel and builds an invite with only missing scopes.',
        },
        {
          icon: 'key',
          title: 'Microsoft 365 app-only mail',
          text: 'Connect shared Exchange mailboxes with zero user passwords.',
        },
        {
          icon: 'lock',
          title: 'Custom TLS CA for mail',
          text: 'Supply a custom certificate authority for self-hosted IMAP and SMTP servers.',
        },
        {
          icon: 'server',
          href: '/features/servers',
          title: 'Stop channel intake per machine',
          text: 'Turn off channel intake on one machine to halt all incoming chat traffic there instantly.',
        },
        {
          icon: 'pulse',
          title: 'Survives CLI & plugin updates',
          text: 'Connections stay intact across updates, dev reloads, and same-identity reinstalls.',
        },
        {
          icon: 'branch',
          title: 'Exact thread links win',
          text: 'A link on a specific thread always overrides the parent channel link, even when paused.',
        },
        {
          icon: 'check',
          title: 'Pause, resume or unlink many at once',
          text: 'Select several conversations in Channels or a Session, then pause, resume or unlink them together. Each keeps its own result.',
        },
        {
          icon: 'bot',
          href: '/features/bots',
          title: 'Held while a Bot is paused',
          text: 'Messages wait while a Bot is paused, each sender gets one note, and the queue arrives oldest first on resume.',
        },
        {
          icon: 'sessions',
          title: 'Rotate target Session',
          text: 'Point the same Slack or Discord channel at a new Session without reconfiguring the bot.',
        },
        {
          icon: 'cloud',
          title: 'Visible while offline',
          text: 'Channel names and pause states remain visible from your account even when a machine is offline.',
        },
        {
          icon: 'clock',
          title: 'Message grouping delay',
          text: 'Combine three quick messages into one clean agent turn, and toggle link previews.',
        },
        {
          icon: 'file',
          title: 'Inbound files across providers',
          text: 'Receive Slack, Discord, Telegram, and email files; PDF and text reach Sessions on other machines inline.',
        },
        {
          icon: 'chat',
          title: 'Smart splitting & mention safety',
          text: 'Long replies split cleanly at real provider limits, and @mentions are neutralized so nobody gets pinged by accident.',
        },
        {
          icon: 'bookmark',
          title: 'Not a message archive',
          text: 'Message bodies are dropped once handed off; delivery records clear after 30 days.',
        },
        {
          icon: 'search',
          title: 'Content-free diagnostics',
          text: 'Delivery logs record IDs, counts, and reason codes, never message text or addresses.',
        },
        {
          icon: 'workflow',
          href: '/features/workflows',
          title: 'Scoped brief triggers',
          text: 'Trigger a scheduled brief from your own backend using an automation-scoped API token.',
        },
        {
          icon: 'palette',
          title: '12 languages included',
          text: 'The Channels interface ships localized across 12 languages out of the box.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'How it connects, delivers and stays&nbsp;private.',
      rows: [
        {
          title: 'The same Actions everywhere',
          claim: 'The same controls in the app, the CLI, MCP and your agents.',
          body: 'Every connection, link, pause, transfer, recovery step and new thread is the same Action wherever you start it, with the same approvals.',
          specs: [
            ['List', 'Every linked conversation, its target and its state'],
            ['Pause', 'Stops a link both ways; nothing is deleted'],
            [
              'Start a thread',
              'Email, Discord thread, or Telegram topic, recipients come from the link',
            ],
            [
              'Recover',
              'Retry the connection, retry saved input, or settle an uncertain reply',
            ],
          ],
          code: CLI_ACTIONS_CODE,
          cap: 'Every Channels control is an Action you can find and script.',
        },
        {
          title: 'No open ports for bundled providers',
          claim: 'Your machine dials out, so there is no webhook to expose.',
          body: `All ${CHANNELS.length} bundled providers connect outward. Credentials stay inside Connected Accounts and are never typed into link forms.`,
          specs: [
            [
              'Providers',
              'Slack, Discord, Telegram, Email (IMAP/SMTP), and GitHub',
            ],
            [
              'Inbound',
              'Your machine dials out; nothing listens on a public port',
            ],
            [
              'Machine control',
              'Transfer with review; per-machine Work intake switch',
            ],
            [
              'Confirmation',
              'The CLI stops with a clear message when a step needs you live',
            ],
          ],
          pic: {
            ...BOT_PANEL,
            alt: 'Bot panel showing Happier bot working on MacBook Pro, Manage bot for credential, machine, transfer and delete, and Pause or Unlink controls.',
          },
          cap: 'Each bot runs on a machine you pick; its credential lives in Settings, not in the link.',
        },
        {
          title: 'Honest delivery & history',
          claim: 'No old backlog on connect, clean backoff, and no double posts.',
          body: 'Connecting never floods your agent with old backlog, outages back off cleanly, and uncertain replies are never retried on their own.',
          specs: [
            ['Backoff', 'Grows from a second to a minute, and follows each provider’s own rate limits'],
            ['Outcome unknown', 'You choose Accept as sent or Discard delivery; never sent twice'],
            [
              'History gap',
              'Dismissible "History may be incomplete" note; new messages keep flowing',
            ],
            [
              'Retention',
              'Message bodies dropped at handoff; delivery records kept 30 days',
            ],
          ],
          pic: { ...SESSION_TAB, alt: 'The External conversations tab of the Review #2481 Session: the Discord #happier-dev room (shared conversation, replies only), and Maya on Telegram, flagged because her messages aren’t arriving.' },
          cap: 'A conversation that stops working is flagged in the Session, never hidden.',
        },
        {
          title: 'End-to-end encrypted & extensible',
          claim: 'Encrypted state, and an open door for new providers.',
          body: 'Channel state and delivery records sync end-to-end encrypted, and any plugin can register a new chat provider or email transport.',
          specs: [
            [
              'Encrypted state',
              'Links, pause states, and delivery records sync end-to-end encrypted',
            ],
            ['Workflow results', 'Sent back encrypted, never as plain text'],
            [
              'Provider contract',
              'Public plugin contract for new chat providers',
            ],
            [
              'Email transport',
              'Public contract for Gmail API, JMAP, or your own transport',
            ],
          ],
          code: PROVIDERS_CODE,
          cap: `${CHANNELS.length} bundled providers, and an open contract for the next one.`,
        },
        {
          title: 'Briefs, step by step',
          claim: 'A schedule starts it. A signed webhook tells you when it fails.',
          body: 'The brief is a <a href="/features/workflows">Workflow</a>: it gathers what happened, writes it, and posts it to the audience set on the link. Before it starts a new thread it can ask you: Deny, or Allow once.',
          specs: [
            ['Trigger', 'Schedule · weekdays at 07:00 · Europe/Zurich'],
            ['Destination', 'Release 0.3 · its linked #releases thread'],
            ['Reads', 'GitHub: merged pull requests since the last brief. Deployments: Staging and Production history. Monitoring: open incidents and slow checks'],
            ['Failure', 'Morning brief · Failed. Mail server unreachable, nothing was sent'],
          ],
          code: WEBHOOK_CODE,
          cap: 'Your own systems hear about a brief that didn’t go out.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Channels',
      items: [
        [
          'Which chat and email platforms are built in?',
          'Slack, Discord, Telegram, Email (IMAP/SMTP and Microsoft 365 app-only), and GitHub issues and pull requests are built in. You can also add custom providers or email transports through public plugin contracts.',
        ],
        [
          'Can Happier send server or deployment alerts to Slack, Discord, or Telegram?',
          'Yes. Pick any Slack channel or person, Discord channel, Telegram chat, or email address through your existing Channels bot, with zero agent setup. Happier also bundles ntfy, Teams Workflows, Mattermost, Gotify, and Pushover.',
        ],
        [
          'Do I need to expose a public webhook URL or open firewall ports?',
          `The default setup uses outbound connections from your machine. GitHub's optional App webhook needs a reachable Home endpoint. To keep a channel answering while your machine sleeps, use <a href="/features/always-on">Always-On</a> on your own always-on computer or with Happier Cloud.`,
        ],
        [
          'Can an email or a chat message start my cloud computer?',
          'Yes, a cloud computer you set to wake for messages. Mail wakes it when it comes to an address of your own connected through Resend, from a sender you allowed, and is really from them. In Slack and Discord it works through your Home’s own app. In Telegram it works for a private chat, a group or one forum topic you paired. A mail that leaves any doubt waits and starts nothing. A closed laptop of yours is never woken.',
        ],
        [
          'How do I control who is allowed to talk to my agent?',
          'Every conversation has an explicit allowed-senders list, optional 8-character codes (with QR), and per-room permission ceilings. Shared destinations always land paused until you review them, and email verifies DMARC, DKIM, or Exchange headers before routing.',
        ],
        [
          'Can linked conversations use different Approval Profiles?',
          'Choose a Home Approval Profile for a linked Session or thread router. Conversations use your approval settings by default. When you set up a trigger that can carry text from strangers, choose <b>Run by itself</b> or <b>Ask me before it changes something</b> under <b>How it runs</b>. Both choices start unselected. For a pull request from a fork you choose once whether work started by visitors’ text runs by itself or asks you first, and it asks until you choose. An explicit Session choice, including <b>Your approval settings</b>, takes precedence. Otherwise, a linked conversation’s choice applies to the turn started by that delivery. The Session transcript labels authenticated Channel messages <b>External input</b>. When External / Restricted holds a send for review, the approval card shows the profile.',
        ],
        [
          'Which commands can I send right inside a chat thread?',
          'On linked Sessions, you can send <code>/stop</code>, <code>/allow &lt;id&gt;</code>, <code>/deny &lt;id&gt;</code>, <code>/answer &lt;id&gt;</code>, <code>/new [prompt]</code>, and <code>/resume</code>. A room can allow one request at a time or the whole Session. Approvals from chat stay off until you turn them on for a room, while questions stay answerable. People prove who they are with <code>/pair</code> and the pairing code. Discussion and Workflow targets refuse Session commands, and forwarded messages stay plain text.',
        ],
        [
          'Can I approve agent actions from GitHub or email?',
          'Yes, from Happier. A GitHub reply drafted by the agent posts only after you approve it, and email threads handled by a thread router send their approvals to Needs you on your desktop or phone.',
        ],
        [
          'Can a Slack, Discord, or Telegram message start a Workflow?',
          'Yes. Link a conversation to a Workflow target, or watch a Slack, Discord, or Telegram channel as an event trigger. Only the final encrypted result (or nothing) is sent back.',
        ],
        [
          'Can a coding Session watch a GitHub pull request?',
          'Yes. PR comments from repository writers and CI failures can wake a Session, and PR Watch lets you choose Off, Notify, Analyse, Address, or Auto-fix.',
        ],
        [
          'Can people send files and screenshots?',
          'Yes. Slack, Discord, Telegram and email files reach a linked Session or Discussion. Workflow targets take text only, and a message with files is refused with a note back to the sender instead of running without them. Replies go back as text.',
        ],
        [
          'What happens to messages while a Bot is paused?',
          'Messages from allowed people are held, and each sender gets one note that the Bot is paused. When the Bot resumes, the held messages arrive oldest first.',
        ],
        [
          'Does Happier keep a copy of our chat messages?',
          'No. Channels is not a message archive; message bodies are dropped once handed off to the Session or Discussion. Only duplicate-detection metadata stays, and delivery records are kept for 30 days.',
        ],
        [
          'What happens if a reply fails or the network drops mid-send?',
          'A failed agent turn posts nothing. If a network error leaves a send uncertain, Happier marks it Outcome unknown so you can Accept as sent or Discard, never guessing and posting duplicates. You can also Retry saved input or send <code>/resume</code> in the thread.',
        ],
        [
          'Where does the bot run, and how do I stop it on one machine?',
          'You choose which machine runs each bot and can transfer it to another machine with review. To stop all channel intake on one machine immediately without restarting the daemon, turn off channel intake for that machine.',
        ],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/extending/channels',
    title: 'Meet your agents in the chats your team already uses',
    text: 'Join the 0.3 alpha for early access to Channels, thread routers, chat alerts, and #0-3-alpha on Discord.',
    gaTitle: 'Meet your agents in the chats your team already uses',
    gaText:
      'Connect Slack, Discord, Telegram, Email, and GitHub to coding agents on your own machines.',
  },
};
