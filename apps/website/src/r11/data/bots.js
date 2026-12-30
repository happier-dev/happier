// Bots: a colleague made of software. A live scene opens each chapter (../scenes/bots); the working demos, real screenshots and facts follow it.
//
// Copy sources for the demos below: one-time schedule copy from apps/ui/.../workflowTriggersTranslations.shared.ts ("Once at …", "Missed on …");
// PR watch modes from packages/plugins/channels/src/sessionPullRequestWatchPolicy.ts (Off, Notify, Analyse, Address, Auto-fix; fix attempts
// default 3); chat commands from packages/plugins/channels/src/commands.ts; what a link supports from apps/docs/.../extending/channels.mdx
// § Binding support and § Receipt and working feedback (Slack only); template fields from packages/protocol/src/bots/templates/botTemplateV1.ts;
// `pausedAt` (epoch ms) from sessions/identity/sessionBotV1.ts. Not on the page because it doesn't exist: a custom bot identity in Slack,
// @mentions, group rooms.
import R10_BOTS from '../engines/diagram/bots.data.js';
import { PARTICIPANTS_POLICY } from '../shared/discussionCaptures.js';
import * as bed from '../scenes/bots/bed.js';
import * as booth from '../scenes/bots/booth.js';
import * as box from '../scenes/bots/box.js';
import * as chat from '../scenes/bots/chat.js';
import * as crew from '../scenes/bots/crew.js';
import * as day from '../scenes/bots/day.js';
import * as gate from '../scenes/bots/gate.js';
import * as keep from '../scenes/bots/keep.js';
import * as leash from '../scenes/bots/leash.js';
import * as knows from '../scenes/bots/knows.js';
import * as line from '../scenes/bots/line.js';
import * as make from '../scenes/bots/make.js';
import * as menu from '../scenes/bots/menu.js';
import * as month from '../scenes/bots/month.js';
import * as once from '../scenes/bots/once.js';
import * as plates from '../scenes/bots/plates.js';
import * as wall from '../scenes/bots/wall.js';

const DESK = [2880, 1840];
const LAB = [2880, 1880];

/* ── The living diagram keeps r10's actors, links and flows; the words and the frames are Round 11's, corrected. ────── */
const STEPS = {
  identity: {
    label: 'Playbook', title: 'Start with rules, memory and skills',
    say: 'A Bot begins with standing instructions, a memory document you can read and reusable skills, so every run starts from your team’s standards instead of a blank prompt.',
    shot: { cap: 'bot-template', crop: [1876, 636, 660, 560], mcrop: [1885, 690, 645, 445], alt: 'Release captain as a Bot template: its instructions, the rules from its memory and the three skills a copy gets.' },
    cap: 'Release captain’s instructions, memory rules and skills.',
  },
  machine: {
    label: 'Machine', title: 'Run where your code already lives',
    say: 'Choose the Machine and Agent that fit the job. Scout runs Claude Code on your MacBook Pro, right beside your repositories, tools and display.',
    shot: { lab: 'bots/make-A', size: LAB, crop: [962, 512, 958, 612], mcrop: [962, 555, 740, 510], alt: 'Making a Bot: it runs on a MacBook Pro with Claude Code.' },
    cap: 'Pick the Machine and the Agent, then Create.',
  },
  job: {
    label: 'Work', title: 'Delegate once, and teach as you go',
    say: 'Kick off a task yourself or wake Scout from a schedule, a pull request or a failing check. When you correct it, the rule is saved to a memory document you can read and edit.',
    shot: { lab: 'bots/living-A', size: LAB, crop: [2028, 232, 830, 918], mcrop: [2045, 252, 790, 545], alt: 'What wakes Release captain: a release-branch trigger that is on, and three suggestions from its template that stay off until you turn them on.' },
    cap: 'What wakes it: one trigger on, template suggestions off until you say so.',
  },
  away: {
    label: 'Away', title: 'Finishes routine work while you’re away',
    say: 'Scout works through the checklist and coordinates worker sessions on your machine. When it wraps up, a concise summary is waiting on your phone.',
    shot: { r11: 'bots/work-W1-top', size: DESK, crop: [1900, 186, 874, 404], mcrop: [1900, 120, 874, 603], alt: 'The Bot’s goal for the day, three of five steps done.' },
    cap: 'Its goal for the day, three of five steps done.',
    ask: {
      title: 'Pauses before anything risky ships',
      say: 'Because sending a build to testers is set to Ask first, Scout stops right there. The decision lands on your phone, and one tap lets it finish.',
      shot: { lab: 'bots/roster-A', size: LAB, crop: [118, 178, 800, 696], mcrop: [86, 230, 860, 593], alt: 'Needs you: send rc.2 to the 38 TestFlight testers, with Send to testers and Not yet.' },
      cap: 'The decision you kept for yourself, answerable in place.',
    },
  },
  reach: {
    label: 'Team', title: 'Answers in Discussions and Slack',
    say: 'Bring Scout into a team Discussion or link it to #releases. Teammates get answers backed by the same memory, within your sender and approval rules.',
    shot: { cap: 'discussion.hero', crop: [326, 600, 1500, 800], mcrop: [400, 760, 900, 620], alt: 'A Discussion where a Bot’s draft waits for you: only you see it until you press Post or Decline.' },
    cap: 'A Bot’s draft in a Discussion waits for you.',
  },
  copy: {
    label: 'Template', title: 'Hand teammates a clean copy',
    say: 'Jules makes a copy of Scout’s setup on their own Machine and connects their own accounts. Your credentials, private history and personal facts stay with you.',
    shot: { phone: 'bots.hero-phone', mcrop: [0, 820, 1179, 813], alt: 'Scout as a template on a phone: what a copy carries, with Share and Publish.' },
    cap: 'What a copy carries, and what stays yours.',
  },
};
const model = {
  ...R10_BOTS.model,
  actors: { ...R10_BOTS.model.actors, jules: { ...R10_BOTS.model.actors.jules, sub: 'their own Machine' } },
  steps: R10_BOTS.model.steps.map((st) => {
    const o = STEPS[st.id] || {};
    return { ...st, ...o, shot: o.shot || st.shot, ...(st.ask ? { ask: { ...st.ask, ...o.ask } } : {}) };
  }),
};

/* ── Page ────────────────────────────────────────────────────────────────────────────────────────────────────────────── */
export default {
  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Bots that know their job.<br>You have the&nbsp;last&nbsp;word.',
    lede: 'A Bot is an AI teammate with a name, a face, a memory and a computer of its own. It wakes on schedules, pull requests and messages, finishes routine work, and asks before anything risky.',
    scene: crew.html,
    mount: crew.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'make',
      title: 'Write one sentence.<br>Then ask it something&nbsp;real.',
      lede: 'Tell Happier what the Bot should take care of. It answers a real question right away, and you keep it only if you like what it says. No&nbsp;code.',
      html: make.html,
      mount: make.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'identity',
      title: 'Give it a name, a face and a&nbsp;job.',
      lede: 'A Bot is a Session with a personality and its own instructions, so you can tell Release captain from CI fixer at a glance. Pick a body or ask the Bot to draw its own.',
      html: booth.html,
      mount: booth.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'day',
      title: 'It wakes itself up.',
      lede: 'On a schedule, for a pull request or because somebody wrote to it. Then it does its job and goes back to sleep.',
      html: day.html,
      mount: day.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'spotlights',
      title: 'Every day has a&nbsp;door.',
      lede: 'Give a Bot a cron schedule, an interval or a one-time <span class="nb">follow-up</span>. It’s there when its day comes, and if its computer is off, it waits and starts when the computer is back.',
      html: month.html,
      mount: month.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'wake-sim',
      title: 'Five ways to wake a&nbsp;Bot.',
      lede: 'Schedules, pull requests, team messages, CI webhooks and error alerts. Press one and see what gets it out of&nbsp;bed.',
      html: bed.html,
      mount: bed.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'pr-watch',
      title: 'A pull request breaks.<br>You hold the&nbsp;leash.',
      lede: 'Let a Bot watch a pull request, and decide how far it goes when CI fails: Notify, Analyse, Address or <span class="nb">Auto-fix</span>.',
      html: leash.html,
      mount: leash.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'knows',
      title: 'It shows you what it knows.<br>And what it&nbsp;doesn’t.',
      lede: 'Your Bot goes through your last forty questions and lays them out for you: I know this, I need you here, I’ll ask you. Then you decide what may go out without&nbsp;you.',
      html: knows.html,
      mount: knows.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'once',
      title: 'Answer it once.<br>It stays answered.',
      lede: 'A Bot asks when it doesn’t know. Say “from now on”, and it never has to ask you that again.',
      html: once.html,
      mount: once.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'memory-receipts',
      title: 'From your answer to its&nbsp;memory.',
      lede: 'Answer a question once and save it as a decision, with its reason and source. Settle look-alikes in one tap, and take back anything with Undo.',
      html: keep.html,
      mount: keep.mount,
    },

    {
      type: 'custom',
      id: 'remembers',
      title: 'Everything it knows is on the&nbsp;wall.',
      lede: 'Read what your Bot remembers, change a line, or take it back. What you take back, it unlearns.',
      html: wall.html,
      mount: wall.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'memory-more',
      label: 'A memory you can read',
      items: [
        {
          id: 'memory',
          flip: true,
          title: 'A memory you can read.',
          text: 'Read it, edit it and roll it back. Every rule and decision lives in a readable document with its reason, source, and approver, never in opaque vectors. Approve the instructions and Skills a Bot proposes, and take back a forgotten fact with Undo.',
          points: [
            'Inspect every fact and decision with its reason, source, approver, scope, and expiry',
            'Review and approve standing instruction updates or new Skills a Bot writes for itself',
            'Replaced and forgotten facts move to history, searchable but never loaded',
          ],
          pic: { r11: 'bots/memory-K2', size: LAB, crop: [1580, 328, 1258, 1204], mcrop: [1586, 1176, 892, 356], alt: 'A decision in a Memory document: its reason, where it was decided, who approved it, what it applies to, when it expires, what agents see, and its history.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'workers',
      title: 'One goal, many workers.<br>Only real decisions reach&nbsp;you.',
      lede: 'A Bot splits its goal across worker sessions and keeps them all going. When one needs a decision, only you can give&nbsp;it.',
      html: plates.html,
      mount: plates.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'reach',
      title: 'One Bot. Wherever you&nbsp;are.',
      lede: 'Talk to the same Bot in Slack, in a discussion, on your phone or from the notch of your laptop. It has the same rules and the same memory everywhere.',
      html: line.html,
      mount: line.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'chat-control',
      title: 'Say yes from the&nbsp;chat.',
      lede: 'Link a Slack, Discord, Telegram, Email, or GitHub thread to a Bot. Steer it from the chat: send instructions, approve with <code>/allow</code> or <code>/answer</code>, and set per-room sender and permission ceilings.',
      html: chat.html,
      mount: chat.mount,
    },

    {
      type: 'tabs',
      id: 'more',
      railLabel: 'Teamwork and reach',
      title: 'In the room, in your apps, one tap&nbsp;away.',
      lede: 'Let a Bot join a team Discussion with your teammates, let it work in real apps and browsers, and answer it from your desktop notch or your phone.',
      items: [
        { id: 'discussions', label: 'Discussions', icon: 'team', title: 'Join multi-person Discussions with clear reply policies.', text: 'Choose whether a Bot replies when addressed, reads quietly, or queues drafts for your approval before teammates see them.',
          points: [
            'Pick per-Discussion reply policies: Answers when addressed, Reads only, Drafts for approval, or Watches and speaks up',
            'Keep drafts private to you until you press Post or Decline',
            'Bring teammates and multiple Bots into one room backed by shared rules and memory',
          ],
          pic: { ...PARTICIPANTS_POLICY, crop: [1854, 955, 950, 723], mcrop: [2178, 1074, 600, 390], alt: 'A Discussion’s Participants with the answer menu open: Answers when addressed, Reads only, Drafts for approval and Watches and speaks up.' } },
        { id: 'computer', label: 'Computer use & MCP', icon: 'pointer', title: 'Drive real apps, browsers, and MCP servers.', text: 'Give a Bot access to your MCP servers, browser preview, or a managed Linux desktop, and take over control live from your phone anytime.',
          points: [
            'Connect your MCP servers, browser preview, or a managed Linux desktop to any Bot',
            'Watch each desktop step live beside the app window as the Bot works',
            'Take over control directly from your desk or phone anytime',
          ],
          pic: { lab: 'computer-use/take-control', size: LAB, crop: [1608, 976, 1136, 864], alt: 'Claude signing in to a web app in Safari on a MacBook Pro. You took control, so it stops and gives back the mouse and the keyboard.' } },
        { id: 'reach', label: 'Notch & mobile bar', icon: 'devices', title: 'Keep every active Bot one tap away.', text: 'Pin favorite Bots to the sidebar rail, approve prompts from your macOS desktop notch, or check in from your phone’s quick bar.',
          points: [
            'Pin favorite Bots to the sidebar rail for instant access',
            'Approve tool prompts with Allow once, Always allow, or Deny right from your macOS desktop notch',
            'Reply inline or check active progress from your phone’s quick bar',
          ],
          pic: { r11: 'agents/notch', size: [1328, 1040], crop: [201, 0, 926, 705], alt: 'The desktop notch open over a code editor: a session needs you to allow a file edit, with Always allow, Deny, Allow once and a reply field.' } },
      ],
    },

    {
      type: 'custom',
      id: 'handover',
      title: 'Teach one.<br>The whole team gets&nbsp;one.',
      lede: 'Turn a Bot you taught into a template. Copies walk off to your teammates with its skills and rules, and without your keys or private memories.',
      html: gate.html,
      mount: gate.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'templates',
      title: 'Start from a ready-made&nbsp;Bot.',
      lede: 'Happier comes with Bots for reviews, CI, releases, support and standups, and the Store has more. Or turn one you have taught into a template for the&nbsp;team.',
      html: box.html([
        { id: 'ready', label: 'Ready-made Bots',
          facts: [['Read it before you make it', 'Each one says what it does first, how it talks, which skills it comes with and which accounts it will ask for. Then press Make my own.'], ['Schedules start off', 'Anything it would do by itself waits until you turn it on.'], ['Or start from nothing', 'Begin with a blank Bot, or <a href="#make">write one sentence</a> and Happier drafts it with you.']] },
        { id: 'store', label: 'From the Store',
          facts: [['Find more Bots in the Store', 'Templates sit beside pets, themes, skills, MCP servers and plugins. <a href="/features/store">How the Store works</a>.'], ['No surprises', 'Skills, triggers, connections and its face are listed before you start. Triggers start off until you turn them on.'], ['Open to everybody', 'Store templates work with every Happier Account, including unencrypted ones.']] },
        { id: 'make', label: 'Make my own',
          facts: [['Your Machine, your accounts', 'Name your copy, pick the Machine and Agent it runs on, and connect your own sign-ins through Credentials. Every copy runs on its own owner’s Machine.'], ['Nothing installs by itself', 'Tools it finds are used as they are. Missing ones install only if you say so, or you skip them.'], ['It starts clean', 'The author’s memory, conversations, Machines and sign-ins never come with it. The copy is an ordinary Bot you can change freely.']] },
        { id: 'give', label: 'Give a copy',
          facts: [['Turn a Bot you taught into a template', 'Open its ⋯ and choose Give a copy. Pick the instructions, skills and automations that travel. It’s for one person, your team or <a href="/community#with-whom">everybody</a>.'], ['Memory, rule by rule', 'You choose each one. Facts about you stay out by default.'], ['Automations travel switched off', 'A copy never runs before its owner says so.'], ['There is no place for a key', 'A template has no field for credentials at all.']] },
        { id: 'updates', label: 'Template updates',
          facts: [['Line by line', 'When the author ships a new version, you read their note and each changed line: Keep mine, Take theirs or Both, per change.'], ['What it learned stays', 'An update never touches your Bot’s memory.'], ['New things are listed first', 'New skills and newly required accounts, before you update.'], ['Or don’t', 'Skip a version, or stop following updates and keep an independent copy.']] },
      ]),
      mount: box.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'ask-happier',
      title: 'Not sure where to start?<br>Ask&nbsp;Happier.',
      lede: 'One Bot already knows the whole menu: Happier itself. It sets things up with you, shows you what else there is, and tells you what an update changed for&nbsp;you.',
      html: menu.html,
      mount: menu.mount,
      bleed: true,
    },

    {
      type: 'diagram',
      id: 'how-it-works',
      title: 'The life of a Bot, step by&nbsp;step.',
      lede: 'From a standing job to a playbook your team shares: how a Bot runs on your machine or sandbox, wakes on triggers, remembers decisions and becomes a template others can copy.',
      model,
    },

    {
      type: 'seat',
      id: 'e2ee',
      title: 'What it knows stays with&nbsp;you.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'You' },
        { kind: 'person', id: 'jules@northstar', label: 'Jules', sub: 'Can copy your template' },
        { kind: 'bot', id: 'scout', label: 'Scout', sub: 'your Bot' },
        { kind: 'bot', id: 'atlas', label: 'Atlas', sub: 'Jules’s copy' },
        { kind: 'empty', label: 'Happier', sub: 'relays encrypted data only' },
      ],
      vows: [
        { title: 'Encrypted on your devices.', text: 'Transcripts, instructions, memory and template drafts.' },
        { title: 'Copies carry no keys.', text: 'A template has no field for credentials; each person connects their own.' },
        { title: 'Known edges.', text: 'Messages you send through Slack, Discord, Telegram or email are read by those services; a Bot’s marker, face and pause time are visible to your Home.' },
      ],
    },

    {
      type: 'ecosystem',
      style: 'wall',
      id: 'bots-wall',
      title: 'Works with what you&nbsp;use.',
      lede: 'Any coding agent, five Channels, your MCP servers and any machine.',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'cursor', label: 'Cursor' },
        { mark: 'copilot', label: 'GitHub Copilot' },
        { mark: 'slack', label: 'Slack', note: 'Channels' },
        { mark: 'discord', label: 'Discord', note: 'Channels' },
        { mark: 'telegram', label: 'Telegram', note: 'Channels' },
        { mark: 'email', label: 'Email', note: 'Channels' },
        { mark: 'github', label: 'GitHub', note: 'Channels' },
        { mark: 'linear', label: 'Linear', note: 'via MCP' },
        { mark: 'sentry', label: 'Sentry', note: 'via MCP' },
        { icon: 'cube', label: 'MCP servers' },
        { icon: 'pointer', label: 'Computer use' },
        { icon: 'machines', label: 'Any machine' },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Everything a Bot takes off your&nbsp;plate.',
      lede: 'Pick one to jump to how it works.',
      items: [
        // Delegate
        { icon: 'file', href: '#make', title: 'Make one from a sentence', text: 'See it answer a real question before you keep it. For customers, mornings, a shop or a pile of notes.' },
        { icon: 'agent', href: '#how-it-works', title: 'Give a Bot a standing job', text: 'Any session becomes a Bot with its own instructions, memory, skills, Machine and agent.' },
        { icon: 'palette', href: '#identity', title: 'A name and a face you recognise', text: 'Pick a body, let it draw its own, and choose how lively it is.' },
        { icon: 'subagents', href: '#workers', title: 'Lead parallel workers', text: 'One Bot splits a goal across worker sessions and Machines.' },
        { icon: 'sessions', href: '#workers', title: 'Put any session under a Bot', text: '“Report to…” hands ongoing work to a Bot’s Work tab.' },
        // Wake
        { icon: 'clock', href: '#wake-sim', title: 'Wake on schedules and one-time follow-ups', text: 'Cron, intervals or “Once at 14:00”; if the computer is off, a repeated run waits.' },
        { icon: 'review', href: '#pr-watch', title: 'Watch a pull request until it’s green', text: 'Notify, analyse, address or auto-fix CI failures.' },
        { icon: 'gauge', href: '/features/usage-limits#job-limit', title: 'A limit for one report', text: 'Set what a scheduled report may cost. It pauses when what is known reaches the amount, and says if something isn’t counted yet.' },
        { icon: 'pulse', href: '#spotlights', title: 'Pause one Bot or all of them', text: 'Running work finishes; skipped runs are never replayed.' },
        // Teach
        { icon: 'bookmark', href: '#memory-receipts', title: 'Memory you can read and correct', text: 'Save an answer as a decision, settle duplicates, and Undo a forget.' },
        { icon: 'file', href: '#memory', title: 'Instructions it proposes, you approve', text: 'Standing rules from your Prompt Library, private to you.' },
        { icon: 'check', href: '#memory', title: 'Skills it writes for itself', text: 'New skills stay on for that Bot until you widen them.' },
        { icon: 'gauge', href: '#knows', title: 'See what it knows and where it needs you', text: 'Your questions in groups. Let one kind go out without asking, and take it back in one press.' },
        // Reach
        { icon: 'channels', href: '#chat-control', title: 'Slack, Discord, Telegram, email and GitHub', text: 'Link a thread to a Bot; replies come back to it.' },
        { icon: 'lock', href: '#chat-control', title: 'Approve and answer from the chat', text: '<code>/allow</code>, <code>/answer</code> and <code>/stop</code>, under a per-room permission ceiling.' },
        { icon: 'chat', href: '#chat-control', title: 'Daily briefs into a thread', text: 'A schedule posts the summary where your team reads it.' },
        { icon: 'team', href: '#more-t-discussions', title: 'Discussions with reply policies', text: 'Answers when addressed, reads only, drafts for approval, or watches.' },
        { icon: 'chat', href: '#ask-happier', title: 'A guide that knows Happier', text: 'Ask Happier sets things up with you and explains what an update changed. It asks before it changes anything.' },
        // Share
        { icon: 'bot', href: '#templates', title: 'Ready-made Bots and shareable templates', text: 'Start from a ready-made Bot or the Store, or give a teammate a copy of yours. Everyone connects their own accounts and Machine.' },
        { icon: 'review', href: '#templates-t-updates', title: 'Updates you review line by line', text: 'Keep mine, take theirs or both; learned memory stays.' },
        // Where it runs
        { icon: 'cloud', href: '/features/machines', title: 'Local machines, local sandboxes, or the cloud', text: 'Run Bots on your laptop, inside local Docker/Lima sandboxes, on a VPS, or in on-demand cloud sandboxes.' },
        { icon: 'folder', href: '/features/remote-workspaces', title: 'Synced workspaces & worker pools', text: 'Keep repos synced across machines and offload heavy tests, typechecks, and builds to a pool of worker machines.' },
        // Control
        { icon: 'lock', href: '#e2ee', title: 'Ask first on any action', text: 'Deploys, tags and outside messages wait for your tap.' },
        { icon: 'key', href: '#e2ee', title: 'Encrypted to your devices', text: 'Transcripts, instructions and memory; your Home only relays encrypted data.' },
        { icon: 'pointer', href: '#more-t-computer', title: 'Computer use, browser and MCP', text: 'Watch it drive real apps and take over from your phone.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things that make a good&nbsp;colleague.',
      items: [
        { icon: 'devices', href: '/features/agents#steer', title: 'Bots in your sidebar, desktop notch, and phone bar', text: 'Pin Bots beside your sessions, reply from the notch, or check in from your phone’s quick bar.' },
        { icon: 'cloud', href: '/features/machines', title: 'Run Bots in local or cloud sandboxes', text: 'Isolate unattended Bots in local Docker/Lima sandboxes or spin them up on cloud machines.' },
        { icon: 'voice', href: '/features/voice', title: 'Talk to a Bot by voice, in its own persona', text: 'Voice uses the Bot’s own instructions as its persona.' },
        { icon: 'palette', href: '#identity', title: 'Faces, pets and Bot motion', text: 'Pick a face, ask the Bot to draw its own, or turn its motion down to Reactions only or Still.' },
        { icon: 'bot', href: '#how-it-works', title: 'Keep a Session as a Bot', text: 'A Session that went well can stay. Keep it with its whole history, give it a schedule if you want one, and decide whether it tends its own notes.' },
        { icon: 'pulse', href: '/features/workflows', title: 'Memory upkeep you control', text: 'A Bot tidies what it remembers once a week. See when it runs and on which model, switch it off for one Bot, or approve each note yourself.' },
        { icon: 'gauge', title: 'You hold the brakes', text: 'Choose what a Bot may start on its own and see who pays for it. Hold one job, pause the Bot, or switch off a single trigger.' },
        { icon: 'bell', title: 'Suggestions, not surprises', text: 'Ask a Bot to keep an eye on something. It brings you what it found and why it matters; you start it, snooze it or let it go. Quiet hours stay quiet.' },
        { icon: 'bell', href: '/features/tell-me-when', title: 'Tell me when…', text: 'Say which number or list matters to you, and a Bot can look into it when something happens.' },
        { icon: 'search', href: '/features/search', title: 'Memory search across past work', text: 'Find a decision across memory documents and past sessions.' },
        { icon: 'bell', href: '/features/agents#orchestrate', title: 'Worker results arrive as tidy cards', text: 'Results arrive as cards, and nothing says finished while workers still run.' },
        { icon: 'issue', href: '/features/software-factory', title: 'Tasks a Bot can take and hand back', text: 'Claimable work with the result linked back.' },
        { icon: 'team', href: '/features/discussions', title: 'Second opinions in a Discussion', text: 'Ask other Bots or people to check any answer.' },
        { icon: 'file', href: '/features/channels', title: 'Inbound files and new threads from the Bot', text: 'Send a screenshot or a log from the chat; the Bot can start an email thread, a topic or a Discord thread.' },
        { icon: 'check', href: '/features/channels', title: 'Retry a blocked reply without sending it twice', text: 'Blocked messages can be retried, and replies are never sent twice.' },
        { icon: 'machines', href: '/features/servers', title: 'Linux bot desktop for headless servers', text: 'GUI apps on a headless server, and guests get their own.' },
        { icon: 'key', href: '/features/secrets', title: 'Scoped API tokens and webhooks for CI', text: 'Let CI start a Bot’s workflow without your full account.' },
        { icon: 'terminal', href: '#inside', title: 'Every control as a CLI command or Action', text: 'Each Bot control is also an Action for agents, voice, MCP and the happier CLI.' },
      ],
    },

    {
      type: 'ledger',
      id: 'inside',
      title: 'For the people who read the manual&nbsp;first.',
      rows: [
        {
          title: 'Shareable Bot templates & line-by-line updates',
          claim: 'Package instructions, skills, triggers, and tool needs. Each person connects their own accounts.',
          body: 'Instructions, chosen memory rules, skills, needs and paused automations travel. Versions and release notes live on the release, not in the content.',
          specs: [
            ['Sharing', 'Can copy people, Teams, a signed-in link, the Store'],
            ['Never copied', 'Credentials (no field exists), transcripts, personal facts (off by default)'],
            ['Updates', 'Keep mine / Take theirs / Both; memory untouched'],
            ['Plain Accounts', 'Copy from the Store'],
          ],
          code: {
            title: 'template.json · what travels (no field exists for credentials)',
            html: `{
  <span class="c-sun">"identity"</span>: {
    "name": "Release captain",
    "description": "Gets each release out the door"
  },
  <span class="c-sun">"instructions"</span>: { "markdown": <span class="c-dim">"general copy"</span> },
  <span class="c-sun">"memoryRules"</span>: [{
    "key": "ask-before-testflight",
    "text": "Ask before sending builds to TestFlight"
  }],
  <span class="c-sun">"skills"</span>: [
    { "key": "release-notes" }, { "key": "release-readiness" }
  ],
  <span class="c-sun">"needs"</span>: {
    "software": [],
    "connectedAccounts": [{ "key": "github", "serviceId": "github" }],
    "mcpServers": [{ "key": "sentry" }],
    "channels": [{ "key": "releases", "providerKinds": ["slack"] }]
  },
  <span class="c-sun">"pausedWorkflows"</span>: [
    { "kind": "inline", "title": "Release readiness", "trigger": "Fri 16:00" }
  ],
  <span class="c-sun">"workedExample"</span>: {
    "request": "Is rc.2 ready?", "reply": "3 of 5 checks pass…"
  },
  <span class="c-sun">"firstTask"</span>: "Check today’s release branch"
}`,
          },
          cap: 'The real template fields, values shortened. Versions and notes live on the release.',
        },
        {
          title: 'The ten ready-made Bots',
          claim: 'What each one asks for, and what wakes it once you turn that on.',
          body: 'They come with Happier. The first task is what a new copy offers to do for you right away.',
          specs: box.SHELF.map((b) => [b.name, `Asks for ${b.needs}. Wakes ${b.wakes.replace(', once you turn that on', '')}.`]),
          code: { title: 'The first thing each one does', html: box.SHELF.map((b) => `<span class="c-sun">${b.name}</span>\n  ${b.first}`).join('\n') },
          cap: 'Their real first tasks.',
        },
        {
          title: 'What each linked chat can do',
          claim: 'Slack, Discord, Telegram, email and GitHub differ in small ways.',
          body: 'Every link has an allowlist, a permission ceiling per conversation, Replies only or Mirror Session, and Pause. Approving from the chat is off until you turn it on.',
          specs: [
            ['Slack', 'Files in, a session per thread, replies in existing threads. A live status message says received, working and finished, and shows no message content.'],
            ['Discord', 'Files in, a session per thread, and the Bot can start a public thread.'],
            ['Telegram', 'Files in, a session per thread, and the Bot can start a forum topic.'],
            ['Email', 'Files in, a session per thread, and the Bot can start an email thread. Approvals happen in Happier.'],
            ['GitHub', 'Text only, one session for the link, checked by polling, so no webhook. Approvals happen in Happier.'],
          ],
          code: {
            title: 'In the thread',
            html: `@Scout is the rc.2 build healthy?

<span class="c-sun">/allow</span> 3f2a   <span class="c-dim"># approve this request</span>
<span class="c-sun">/deny</span> 3f2a    <span class="c-dim"># refuse it</span>
<span class="c-sun">/answer</span> …     <span class="c-dim"># answer a question</span>
<span class="c-sun">/stop</span>         <span class="c-dim"># stop the work that is running</span>
<span class="c-sun">/new</span>          <span class="c-dim"># start a new session</span>
<span class="c-sun">/resume</span>       <span class="c-dim"># go on with an earlier one</span>`,
          },
          cap: 'Slack, Discord and Telegram understand these.',
        },
        {
          title: 'Wakes, pause and skipped runs',
          claim: 'A paused Bot skips. A computer that is off makes it wait.',
          body: 'A paused Bot holds new triggers, channel messages and new child sessions while running work finishes. Skipped runs are logged and never replayed.',
          specs: [
            ['Pause', 'A paused Bot skips new triggers and logs each as skipped'],
            ['Computer off', 'A repeated run waits. Run it somewhere else, or skip this one'],
            ['Missed', 'A one-time run whose Machine was offline is marked Missed, never run late'],
            ['PR watch', 'One wake on a CI failure, a comment or a deadline; no polling turn'],
            ['Fleet', 'Pause all / Resume in Runs › Now'],
          ],
          code: {
            title: 'happier · pause and wake',
            html: `<span class="c-sun">happier</span> session bot set &lt;id&gt; \\
  --input-json '{"bot":{"kind":"bot"},"pausedAt":1764230400000}'
<span class="c-dim"># intake paused · running work finishes · skips are not replayed</span>

<span class="c-sun">happier</span> automation watch-pr --session &lt;id&gt; --workflow fix-ci \\
  --on ciFailed --once --by 2026-12-01T09:00Z
<span class="c-dim"># runs once for the PR event or the deadline, whichever comes first</span>`,
          },
          cap: 'Pause and wake rules, from the command line.',
        },
        {
          title: 'End-to-end encryption and shared-Bot confirmation',
          claim: 'Encrypted to your devices, with a human gate before anything external.',
          body: 'Transcripts, instructions, memory and template drafts are end-to-end encrypted. Deploys, tags and outside replies wait for the person who asked.',
          specs: [
            ['Encrypted', 'Transcripts, instructions, memory, template drafts'],
            ['Approvals', 'Ask first or Allowed per Action, on any device'],
            ['Shared Bots', 'The teammate who asked confirms outward writes; requests show who asked and who answered'],
            ['Known edges', 'Slack, Discord, Telegram and email read what you send there; a Bot’s marker, face and pause time are visible to your Home'],
          ],
          pic: { real: 'discussion.hero', crop: [326, 600, 1500, 800], alt: 'A Discussion where a Bot’s draft waits for you: only you see it until you press Post or Decline.' },
          cap: 'Drafts for approval in a Discussion: only you see a Bot’s reply until you post it.',
        },
        {
          title: 'Happier CLI and Actions',
          claim: 'Every Bot control is an Action for the app, agents, voice, MCP and the CLI.',
          body: 'Mark a Bot, pause its intake, watch a pull request, save a decision, release a template or invite a Bot to a Discussion from a script. Bots run on Machines you control, on Happier Cloud or your own Home.',
          specs: [
            ['Bots', '<code>session bot set</code> · <code>session bot face set</code> · <code>send &lt;bot&gt;</code>'],
            ['Wakes', '<code>automation watch-pr</code> · <code>workflow trigger add</code>'],
            ['Memory', '<code>memory remember</code> · <code>memory decision save</code>'],
            ['Templates', '<code>template release</code> · <code>template updates diff|apply|skip</code> · <code>template follow stop</code>'],
          ],
          code: {
            title: 'happier · Bots from the command line',
            html: `<span class="c-sun">happier</span> session bot set &lt;id&gt; \\
  --input-json '{"bot":{"kind":"bot"}}'
<span class="c-sun">happier</span> automation watch-pr --session &lt;id&gt; \\
  --workflow fix-ci --on ciFailed --once --by &lt;date&gt;
<span class="c-sun">happier</span> workflow trigger add …  <span class="c-dim"># schedules, after-turn, events</span>
<span class="c-sun">happier</span> memory decision save … <span class="c-dim"># reason, source, approver</span>
<span class="c-sun">happier</span> template release …
<span class="c-sun">happier</span> template updates diff|apply|skip
<span class="c-sun">happier</span> template follow stop
<span class="c-sun">happier</span> discussions invite …
<span class="c-sun">happier</span> send &lt;bot&gt; "Is rc.2 ready?"`,
          },
          cap: 'The same Actions the app uses, from any shell.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about Bots',
      items: [
        ['How is a Bot different from a normal agent session or a custom GPT?', 'A Bot is a persistent coding agent on a machine you control. It keeps your instructions, memory and skills, wakes on schedules, pull requests and chat messages, and works with your real repos and tools.'],
        ['Do I need to know how to code to make a Bot?', 'No. Write what it should take care of, for example answering customers, a morning summary, keeping an eye on your shop or tidying your notes. It answers one real question as an example, and you keep it only if you like the answer.'],
        ['What is Ask Happier?', 'A guide inside the app that knows Happier. It helps you set things up, suggests what fits what you want to do, looks into problems and explains what an update changed. It is an ordinary Bot whose instructions you can read and change, and by default it asks before each change. It never asks for a password in the conversation.'],
        ['Can I let a Bot send some answers without asking me?', 'Yes, one kind at a time. Say “Answers about delivery can go out without asking” and press Allow it. The Bot decides which answers count as delivery, everything else still asks, and Ask me first takes the permission back at once.'],
        ['Which coding agents can power a Bot?', 'Claude Code, Codex, Antigravity, OpenCode, Cursor, GitHub Copilot and the other agents Happier supports, plus any ACP agent. Each Bot can use a different agent, model and account, and its memory stays when you switch.'],
        ['Can a Bot work while I’m away without doing anything risky?', 'Yes. Routine checks and tests run on their own; deploys, tags and outside messages wait for your tap on your phone. You can pause one Bot, disable one trigger, or hold a job independently: running work finishes and skipped runs are never replayed.'],
        ['Can a Bot fix a failing pull request by itself?', 'Yes, if you let it. A watched pull request wakes the Bot on a CI failure or a comment. Choose Notify, Analyse, Address (it fixes, you approve the push) or Auto-fix (it fixes, pushes and replies), with a limit on fix attempts.'],
        ['Can I run a Bot from Slack without opening Happier?', 'Yes. Link a Slack, Discord or Telegram conversation to a Bot. Allowed people ask in the thread, and can approve with /allow, answer with /answer or stop with /stop once you turn on approvals from the chat. Slack also shows a live status message.'],
        ['Do Bots run in your cloud or on my computers?', 'On machines you control: your laptop, a Linux server, Docker or a VM. Happier only relays end-to-end encrypted traffic, and you can self-host the Home.'],
        ['What happens to my keys and history when I share a template?', 'They stay with you. A template carries instructions, chosen memory rules, skills, needs and paused automations. It has no field for credentials, so teammates connect their own accounts and Machines.'],
        ['How does Bot memory work, and how do I stop it drifting?', 'Memory is a document you can read and edit. Decisions carry a reason, a source, an approver and an expiry; a matching fact asks you to update, replace or keep both; and forgetting a fact has Undo. New Bots also get a weekly memory-upkeep Automation.'],
        ['What happens when a teammate asks my shared Bot to do something?', 'If the request writes somewhere outside, such as a PR comment or a push, the teammate who asked confirms it, and only they can. Requests show who asked and who answered.'],
        ['Can my team reach a Bot in Slack or Discord, and is it free?', 'Yes. Link Slack, Discord, Telegram, email or GitHub to a Bot and choose who may instruct it. Every Bot feature is free, hosted or self-hosted.'],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/organize/session-organization',
    title: 'Put your recurring work on a&nbsp;Bot.',
    text: 'Join the 0.3 alpha to give a Bot its first job, share it as a template and reach it from your Channels. You get an invite to #0-3-alpha on Discord too.',
    gaTitle: 'Put your recurring work on a&nbsp;Bot.',
    gaText: 'Open-source app, running Claude Code, Codex, Antigravity and every agent you use on machines you control.',
  },
};
