// The reasons of /why in one place: each one in a line for the short version (./unpacked.js), and the word for it in the sum at the end. The order here
// is the order of the sections and of the numbers; the counts in the titles follow it. {actions} is filled in by pages/WhyPage.tsx.
import { BUNDLED_PLUGIN_COUNT } from '../../generated/bundled-plugins';

/** [group, [[id of the section, title, sentence, word in the sum], …]] */
export const GROUPS = [
  ['You keep what works', [
    ['terminal', 'Keep your terminal', 'Run your agent where you like. The same session is live on your phone and desktop.', 'Your terminal'],
    ['switch', 'Switch agents mid-thread', 'Move from Claude Code to Codex, Antigravity, or OpenCode without losing context.', 'Switch agents mid-thread'],
    ['office', 'Word, Excel and PowerPoint', 'Point at a price in a file and say what should be there. The rest stays as it was.', 'Office files'],
    ['accounts', 'Switch accounts before the limit', 'Account pools switch automatically at 15% left so your turn keeps going.', 'Switch before the limit'],
    ['once', 'Set up MCP tools once', 'Choose where tools run, which compatible sessions get them, and what each tool may do.', 'One setup, every machine'],
    ['secrets-plugins', `${BUNDLED_PLUGIN_COUNT} plugins, $ skills &amp; masked secrets`, 'Configure tools once and approve sensitive keys, saved in Happier or in 1Password, without exposing them to chat.', 'Plugins, $ skills &amp; secrets'],
  ]],
  ['You can be anywhere', [
    ['pocket', 'The whole app on your phone', 'Sessions, review, workflows, deployments and plugins, made for one hand.', 'Your phone'],
    ['questions', 'Show it instead of explaining', 'Agents ask in a list you can clear in one go. Pull, sort or point, or say it.', 'Answers you can show'],
    ['screen', 'Control any machine’s screen', 'Open the real desktop of a VM or computer, plus live Browser Preview beside your agent.', 'Any screen'],
    ['hands-free', 'Talk to it, and watch it test', 'Voice, a browser pane beside the session and control of any desktop.', 'Voice, browser and any desktop'],
  ]],
  ['You get more hands', [
    ['workflows', 'A team of agents, live in your session', 'Approve the stages, then subagents, reviews and parallel lanes do the job.', 'Multi-agent workflows'],
    ['swarm', 'Hundreds of agents, one to talk to', 'A lead with crews from any maker. Work goes down, answers and results come up.', 'One lead for hundreds'],
    ['plan', 'A hundred tasks in one plan', 'See what is done, what can start and what waits for you, all in one picture.', 'One plan for everybody'],
    ['reviews', 'Agents and teammates review together', 'Claude, Codex, review engines and people on one diff, with fixes you approve.', 'Reviews by agents and people'],
    ['loop', 'From alert to all-clear', 'Agents fix, test, review and watch it. You merge and release.', 'From alert to all-clear'],
    ['bots', 'Bots that know their job', 'They wake for what is theirs, remember your answers and ask when they are not sure.', 'Bots with a memory'],
    ['actions', 'Agents can do what you can', 'Every one of {actions} actions works from the app, CLI, MCP and your automations.', '{actions} actions, every path'],
  ]],
  ['It turns out as you meant it', [
    ['goals', 'A goal that is a number', 'Agents climb to it, try by try, and keep only what helps and breaks nothing.', 'Goals and hill climbs'],
    ['as-drawn', 'Built the way you drew it', 'An agent holds the real thing up against your design and repairs what is off.', 'Built as designed'],
    ['tell-me-when', 'A bell on anything', 'Say what you want to hear about. Happier looks for you, and can send an agent after it.', 'A bell on anything'],
    ['visitors', 'Your visitors decide', 'Try two versions on some of them, or give a few the new one first and take it back.', 'Visitors decide'],
  ]],
  ['Your work gets more room', [
    ['project', 'Everything about a project', 'Code, sessions, dev servers, deployments and what was decided, on one page.', 'The whole project in one place'],
    ['own-way', 'One folder, or one each', 'Let agents share a folder, or give each a worktree or a sandbox. You choose.', 'Together or apart, your choice'],
    ['sandboxes', 'Mix local, sandboxed &amp; cloud compute', 'Combine direct runs, local sandboxes, dedicated cloud VMs, and ephemeral cloud sandboxes in one workspace.', 'Local &amp; cloud sandboxes'],
    ['sync-pools', 'Workspace sync &amp; worker pools', 'Edit locally while encrypted sync and remote pools run heavy tests, typechecks and builds.', 'Sync &amp; worker pools'],
    ['ship', 'Servers, deploys and databases in one app', 'Harden a server, ship your app with previews and keep it healthy.', 'Servers, deploys and data'],
  ]],
  ['You do it together', [
    ['company', 'The whole company in one workspace', 'Product, design, engineering, marketing and support beside the same work.', 'The whole company'],
    ['people', 'Teammates, bots and agents together', 'One conversation for everyone, reachable from Slack, email, Discord, Telegram and GitHub.', 'Teammates, bots and agents'],
    ['keep-the-key', 'Let them in, keep the key', 'Your team uses your models, deploys and databases. Nobody gets the key itself.', 'Access without the key'],
    ['store', 'A Store, and people who share', 'Take what works for somebody else, make it yours, and put something back.', 'The Store and its community'],
    ['sharing', 'Share sessions, machines and accounts', 'Work in one live session, lend compute, and share models brokered or keys encrypted, as you choose.', 'Sharing, keys only if you choose'],
  ]],
  ['It’s your place', [
    ['boards-widgets', 'Boards, widgets &amp; custom views', 'Arrange sessions, machines and agent-built widgets your way.', 'Boards &amp; custom views'],
    ['taste', 'An app you’ll enjoy all day', 'Quiet when things go well, clear when something needs you, in light and dark.', 'An app you like'],
    ['quantum', 'Keys for later, too', 'Your Session keys are protected with post-quantum-ready encryption.', 'Post-quantum-ready keys'],
    ['yours', 'We can’t read your code', 'MIT apps, CLI, and daemon. A server you can self-host for free under FSL-1.1-MIT.', 'Yours to keep'],
  ]],
];
/** Every reason in the order of the page, and how many there are. */
export const ORDER = GROUPS.flatMap(([, list]) => list.map(([id]) => id));
