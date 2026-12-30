// Always-On (/features/always-on): your laptop sleeps, and messages, webhooks, schedules and checks are answered all the same, by a machine you
// keep on or by Happier Cloud. A live scene opens each chapter (../scenes/always-on): the night porter, the goalkeeper, the bouncy castles, the
// mower, the reflex hammer, the neighbour's key and the moths.
// What the page may say: .project/plans/2026-12-02-always-on-vertical-slice/PLAN.md (F1 a Telegram message while the machine is stopped: verified,
// deduplicated by update_id, a server-written "Waking…" notice, a wake on the person's own cloud account, the reply comes from the daemon; F3 the
// five kinds of check; F4 two equal choices; M7 one secret at a time, revoked at the next job) and apps/docs extras/automations, apps/control-panel
// (what wakes a machine, When unused, who pays) and apps/daemon (Sessions outlive a restart of the background service). After a restart a Run is
// "interrupted" until somebody presses Resume (data/workflows.js): the page never says that a Run goes on by itself. No prices.
import { run as auiRun, event as auiEvent, group as auiGroup, row as auiRow, state as auiState } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as castle from '../scenes/always-on/castle.js';
import * as castles from '../scenes/always-on/castles.js';
import * as keeper from '../scenes/always-on/keeper.js';
import * as lawn from '../scenes/always-on/lawn.js';
import * as lobby from '../scenes/always-on/lobby.js';
import * as moths from '../scenes/always-on/moths.js';
import * as neighbour from '../scenes/always-on/neighbour.js';
import * as reflex from '../scenes/always-on/reflex.js';

/* A cloud machine when none is ready (#fresh-sandbox), as the Run shows it: who pays, and when the machine stops. */
const FRESH_HTML = `<div class="aui aui--sheet" role="img" aria-label="Triage new issue, a Run started by a GitHub webhook at 02:14: no machine was ready, so Happier started a new machine from the Node 22 preset on Happier Cloud, the daemon connected, the Run finished, and the machine stops after an hour unused. Paid from the Team's Happier Cloud hours.">
  ${auiRun({ m: 'workflow', title: 'Triage new issue', sub: 'GitHub webhook · 02:14', st: auiState({ fixed: 'done', done: 'Finished in 3 min' }) })}
  <div class="aui-body">
    <div class="ao-fresh">
      ${auiEvent({ g: 'circleCheck', text: 'No machine ready', detail: 'build-box is busy' })}
      ${auiEvent({ g: 'circleCheck', text: 'Started a machine from the Node 22 preset', detail: 'Happier Cloud · 38 s' })}
      ${auiEvent({ g: 'circleCheck', text: 'Run finished', detail: 'Labelled bug · reply drafted' })}
    </div>
    ${auiGroup({ rows: [
      auiRow({ g: 'user', title: 'Paid by', sub: 'Team Cloud hours', meta: '0.1 h' }),
      auiRow({ g: 'clock', title: 'When unused', sub: 'Then the next Run wakes it', meta: 'Stop after 1 h' }),
    ] })}
  </div>
</div>`;

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });

export default {
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Your laptop sleeps.<br>Your automations answer.',
    lede: 'Keep webhooks, Telegram, Slack, schedules and server monitors running around the clock. Run the listener on your own machine, or let Happier Cloud handle it, so nothing on your desk has to stay&nbsp;awake.',
    scene: lobby.html,
    mount: lobby.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'receive',
      title: 'Every message is caught.<br>And counted once.',
      lede: 'Connect your chat channels and repository triggers once. Happier receives messages and triggers while your computer is&nbsp;closed.',
      ...scene(keeper, [
        ['Checked on arrival', 'Happier verifies the signature, deduplicates retries and queues the work reliably.'],
        ['What can come in', 'A Telegram message, from you, a group or one topic in it, a Slack mention, a mail to an address of your own, a GitHub webhook, a Linear issue assignment or comment mention, or a scheduled automation.'],
        ['Nothing to set up at home', 'Happier Cloud can catch every event for you, with nothing to keep online and no port forwarding to configure.'],
        ['Or on your own hardware', 'Run the same listener on your own home server or VPS.'],
      ]),
    },

    {
      type: 'custom',
      id: 'wake',
      title: 'Up when there’s work.<br>Flat when there isn’t.',
      lede: 'When a message, webhook or schedule needs a stopped cloud machine, Happier starts it on your cloud account, waits for it to connect, runs the job and reports the&nbsp;result.',
      ...scene(castles, [
        ['It stays on your side', 'The agent runs on your machine, with your code and transcript, and the answer comes from there. Always-On only routes the work and posts a short status, nothing from your code.'],
        ['You see who pays', 'It says so before anything starts. On your own cloud account, Hetzner bills you directly with no markup. It’s started with the Hetzner key you chose to share.'],
        ['A chat has its machine', 'It answers on the machine you connect it to. A closed personal laptop is never woken; a trigger aimed at it says it is offline.'],
        ['More places', 'SSH remote hosts join Machines with power control following their real capabilities, separate from cloud compute provisioning. See how <a href="/features/machines#pools">Machine Pools place work</a>, and <a href="#fresh-sandbox">what happens when no machine is ready</a>.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'fresh-sandbox',
      label: 'A cloud machine when none is ready',
      items: [
        {
          flip: true,
          title: 'No machine ready? A&nbsp;fresh one starts.',
          text: 'Run an eligible deployment, check or Workflow with every computer of yours off. Happier wakes an existing target, starts a fresh sandbox when none is free, or lets you enroll a Machine for continued use.',
          points: [
            '<b>You see who pays.</b> Your own cloud account or the hours in your plan, named on the machine’s page. How many cloud hours are included is a preview and may change.',
            '<b>You choose when it sleeps.</b> After an hour unused by default, after another time, or never.',
          ],
          link: { href: '/features/machines#pools', label: 'Send work to a Machine Pool →' },
          pic: { html: FRESH_HTML, ar: 1.05, w: 460 },
          cap: 'A webhook at 02:14, a machine started for it, asleep again after an hour unused.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'everything-off',
      title: 'Switch everything off.<br>The work goes on.',
      lede: 'Close every computer you have. The release still goes live, its pages are still checked, and the post you approved still goes out on&nbsp;time.',
      ...scene(castle, [
        ['No computer of yours needed', 'Deploys on Vercel, Railway and Cloudflare, the crawl after a release, Search Console numbers and approved posts run at Happier Cloud, or at a Home of your own.'],
        ['What still needs one', 'Building from files on your computer, and anything an agent does in your code. For that, <a href="#wake">a machine is started</a>.'],
        ['Only with keys you gave', 'Each of these jobs reads the one key you chose for it. <a href="#secrets">How that works</a>'],
        ['In the morning', 'You see what ran, when, and what it found. <a href="/use-cases/two-weeks-off">Go away for two weeks</a> · <a href="/features/growth#deploy-crawls">More on the crawl after a release</a>'],
      ]),
    },

    {
      type: 'custom',
      id: 'restart',
      title: 'A restart?<br>It goes on from there.',
      lede: 'What is done stays done. When a computer restarts in the middle of a Workflow, the Run waits where it was cut short, and Resume goes on from&nbsp;there.',
      ...scene(lawn, [
        ['Interrupted says so', 'The Run tells you that a restart cut it short. Resume it, or retry the one step.'],
        ['The schedule keeps its time', 'An interrupted Run doesn’t hold it: the next one starts at its usual time, and you can still continue the interrupted one.'],
        ['Sessions carry on', 'A restart of Happier’s background service keeps your sessions.'],
        ['Not sure? It says so', 'When it’s unclear whether a step had an effect, the Run says so, and you check before retrying. <a href="/features/workflows">More on Workflows</a>'],
      ]),
    },

    {
      type: 'custom',
      id: 'monitors',
      title: 'It can’t tell you it’s down.<br>So somebody checks.',
      lede: 'A server that goes down cannot run its own health checks. Always-On does around-the-clock monitoring for your live servers, from&nbsp;outside.',
      ...scene(reflex, [
        ['Five kinds of check', 'HTTP endpoints, TLS certificates, TCP ports, DNS records and heartbeats, probed continuously.'],
        ['Not at the first hiccup', 'You set how many checks have to fail. Here it’s three: alert after 3 failed checks, to Inbox and the ops chat on Telegram.'],
        ['Somebody starts looking', 'When a check crosses its failure threshold, Happier fires your alert or kicks off an investigation Workflow automatically. <a href="/features/servers#restart">Restart a server from your phone</a>'],
        ['The whole picture', 'Uptime, logs and incidents have <a href="/features/monitoring">a page of their own</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'secrets',
      title: 'Leave one key next door.<br>Not the whole ring.',
      lede: 'Waking a cloud machine or posting a short wake notice requires the listener to read specific provider or bot credentials. You decide, secret by secret, which ones it&nbsp;gets.',
      ...scene(neighbour, [
        ['Said plainly', 'When Happier Cloud runs that listener for you, you opt in per secret as Home-managed. Those chosen secrets are readable by the server rather than end-to-end encrypted.'],
        ['One choice per secret', 'Never a blanket grant. The worker reads a key only for the job it was admitted for.'],
        ['Take it back', 'Your repositories, other secrets and agent transcripts remain end-to-end encrypted, and revoking a secret back to E2EE takes effect on the next job.'],
        ['Or keep them all', 'Running the listener yourself keeps every secret on your machine.'],
      ]),
    },

    {
      type: 'custom',
      id: 'where',
      title: 'Leave your own light on.<br>Or use the street lamp.',
      lede: 'Run it on your own machine, or let Happier Cloud run it. The same webhooks, monitors and automations come either way, and you can switch whenever you&nbsp;like.',
      ...scene(moths, [
        ['Your own always-on machine', 'A Mac mini, home server or VPS you keep on. It listens while that machine is on, at no cost and with no limits. <a href="/use-cases/old-computers">What an old computer can do</a>'],
        ['Everything stays with you', 'Run Happier there and keep every trigger, monitor and credential on your own hardware, tokens and secrets too.'],
        ['Let Happier Cloud run it', 'Happier keeps listening around the clock, even while every machine sleeps, and wakes the cloud machine you choose.'],
        ['Nothing to maintain', 'No box to keep online, no ports to open and no ingress to maintain. Your Workflows stay the same.'],
      ]),
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Always-On',
      items: [
        [
          'Do I need Happier Cloud to use Always-On?',
          'No. Every channel, webhook, schedule, and server monitor runs on your own always-on computer, home server, or VPS at no cost. Letting Happier Cloud run it is a convenience when you do not want to keep a machine online or manage inbound webhooks yourself.',
        ],
        [
          'Can Happier read my code or agent transcripts when a cloud worker wakes a machine?',
          'The agent and your code run on your machine, not on the worker. The worker routes the trigger, posts a short wake notice and asks your cloud provider to start the machine. An incoming webhook, such as a new pull request, passes through it on the way. On an end-to-end encrypted Account, your transcripts stay encrypted. The exception is a Workflow you choose to have held by Happier: the Home can read what that Workflow needs in order to run it.',
        ],
        [
          'Do I need a computer of my own?',
          'No. Save a machine preset for a provider such as E2B, Vercel or Daytona and turn on Allow cloud runs. Your Home then makes the machine when a Workflow is due or you press Run now, installs the Agent if it is missing, and starts the machine again for the next Run. You sign in to the Agent as usual.',
        ],
        [
          'What happens when a cloud machine can’t be made?',
          'If the provider refuses to make it, or the provider key was removed, the Run ends and says why on its page and in your list. A Run waiting for a new or sleeping machine says what that machine is doing.',
        ],
        [
          'Can GitHub start a Workflow without a webhook address and secret to copy?',
          'Yes, once your Home’s operator has set up its GitHub App. Choose the repository and “Home app” in the trigger, then approve the app on GitHub. Pushes, issues and pull requests then reach your trigger, even while your own computers are off. You need to own that GitHub account or be an owner of the organization. On any other Home, the trigger gives you an address and a secret to paste into GitHub.',
        ],
        [
          'What happens to a scheduled run when its computer is off?',
          'It waits. A daily run starts once when the computer is back, and a monthly report is made for each month that was missed. You can also run it somewhere else or skip it. A sleeping cloud computer is woken for it, if you allowed that.',
        ],
        [
          'Can an email wake my cloud computer?',
          'Yes. Write to an address of your own, connected through Resend, and the sleeping computer it belongs to starts. Only senders you allowed count, and only when the mail is really from them. If there is any doubt, the mail waits and nothing starts.',
        ],
        [
          'Who pays for the cloud machine or sandbox compute?',
          'You see who pays before anything starts: the cloud computer hours in your Happier Cloud plan or your Team’s seats, an eligible Team provider, or your own cloud provider account directly. How many cloud hours are included is a preview and may change. Hours count while a computer from your plan runs, and Happier adds no markup on your own cloud account or AI model usage. A stopped machine can still cost money: most providers charge for its storage, and Hetzner and DigitalOcean charge for the whole server until you delete it.',
        ],
        [
          'Can Always-On wake my personal laptop while the lid is closed?',
          'No. Always-On wakes configured cloud machines or starts sandboxes on your cloud provider account. If a trigger targets a closed personal laptop with no cloud fallback, Happier reports clearly that the machine is offline.',
        ],
        [
          'Can I switch between running it myself and letting Happier Cloud run it?',
          'Yes. Your workflows, channels, and provider connections follow the same Happier configuration. You can move the listener onto your own machine or hand it to Happier Cloud without rebuilding your automations. Your own Slack app or Discord bot is the exception: it only hears messages while a computer of yours is on. To have messages wake a cloud machine, connect Slack or Discord through your Home’s app, or Telegram with a bot.',
        ],
      ],
    },
  ],
  close: {
    title: 'Let your automations answer while you sleep.',
    text: 'Join the Happier 0.3 Alpha to keep channels, triggers and monitors running on your own always-on machine, or let Happier Cloud run them for you.',
  },
};
