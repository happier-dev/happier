// Why Happier (/why): the reasons, in groups (../scenes/why/groups.js holds their order, short lines and count). An agent from the small car of the opening holds up the number of each (../scenes/why/parts.js).
// Scenes: the car (opening and #total), typing a PIN (#secrets-plugins), the nose on the phone (#hands-free), before a first date (#reviews), a plate of
// chips (#sharing), a shoe shop (#minus). Everything else is the product itself: demos (../scenes/why/demos.js and engines shared with the feature
// pages) and real captures. The homepage tells the features; this page tells what is different for somebody who already has an agent.
// {actions} is filled in by pages/WhyPage.tsx, so that the catalogue of Actions stays out of the browser.
import { REVIEW_ENGINES } from '../agentRoster';
import { computeTopologyHTML, mountComputeTopology } from '../engines/compute-topology.js';
import { PROVIDER_COUNT } from '../engines/machine-providers.js';
import { mountWorkLoop, workLoopHTML } from '../engines/work-loop.js';
import { mountWorkerPool, workerPoolHTML } from '../engines/worker-pool.js';
import { BUNDLED_PLUGIN_COUNT } from '../generated/bundled-plugins';
import { facts, mark } from '../scenes/markup.js';
import * as car from '../scenes/why/car.js';
import * as chips from '../scenes/why/chips.js';
import * as date from '../scenes/why/date.js';
import { actions, cast, compare, people, phones, quota, room, setup, side, terminal, wide } from '../scenes/why/demos.js';
import * as fish from '../scenes/why/fish.js';
import * as hedgehog from '../scenes/why/hedgehog.js';
import * as nose from '../scenes/why/nose.js';
import { GROUPS, ORDER } from '../scenes/why/groups.js';
import { AGENTS, inWords, more, number } from '../scenes/why/parts.js';
import * as pin from '../scenes/why/pin.js';
import * as chairs from '../scenes/why/chairs.js';
import * as cheese from '../scenes/why/cheese.js';
import * as bikes from '../scenes/why/bikes.js';
import * as buzzer from '../scenes/why/buzzer.js';
import * as cloth from '../scenes/why/cloth.js';
import * as jumper from '../scenes/why/jumper.js';
import * as postman from '../scenes/why/postman.js';
import * as ramp from '../scenes/why/ramp.js';
import * as sheets from '../scenes/why/sheets.js';
import * as shoes from '../scenes/why/shoes.js';
import * as tiles from '../scenes/why/tiles.js';
import * as unpacked from '../scenes/why/unpacked.js';
import * as walls from '../scenes/why/walls.js';
import * as whale from '../scenes/why/whale.js';
import * as project from '../scenes/why/window.js';
import { mountSwitch, switchHTML } from './agents.js';
import { said } from '../shared/said.js';

const N = AGENTS.length, E = REVIEW_ENGINES.length, P = BUNDLED_PLUGIN_COUNT;

const TOTAL = ORDER.length, WORD = inWords(TOTAL).replace(/^./, (c) => c.toUpperCase());
const ledger = `<ol class="wy-sum">${GROUPS.flatMap(([, list]) => list).map(([id, , , sum]) => `<li><a href="#${id}">${sum}</a></li>`).join('')}</ol>`;
const LOGOS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['opencode', 'OpenCode'], ['cursor', 'Cursor'], ['copilot', 'Copilot'], ['docker', 'Docker'], ['hetzner', 'Hetzner'], ['vercel', 'Vercel'], ['cloudflare', 'Cloudflare'], ['postgres', 'Postgres'], ['github', 'GitHub']];
const wall = `<ul class="wy-logos" aria-label="Works with your coding agents and stack">${LOGOS.map(([id, name]) => `<li>${mark(id)}<span>${name}</span></li>`).join('')}</ul>`;

/** One reason. The number over the title is held up by whoever came in the car. */
const reason = (id, title, lede, html, mount, { bleed = false } = {}) => ({ type: 'custom', id, title: `${number(ORDER.indexOf(id) + 1, TOTAL)}${title}`, lede, html, mount, bleed });

export default {
  look: 'scenes',
  styles: ['scenes', 'figures', 'said'],
  /** This page is not in the features catalogue, so it brings its own name, icon and sky. */
  feature: { label: 'Why Happier', icon: 'spark', sky: 'daybreak', palette: 'daybreak' },

  hero: {
    layout: 'center',
    title: 'Same agents. A&nbsp;far better way to work with&nbsp;them.',
    lede: `Keep Claude Code, Codex, Antigravity, OpenCode and ${N - 4} more coding agents. They were always good. They only never had any room.`,
    scene: car.html,
    mount: car.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'reasons',
      title: `${WORD} reasons people switch&nbsp;and&nbsp;stay.`,
      lede: 'From switching agents mid-thread and multi-agent reviews to shared sandboxes, servers you set up yourself and end-to-end encryption. Here is what came out of the car. Press anything.',
      html: `${unpacked.html(GROUPS)}<p class="wy-with">${N} coding agents and the stack you ship to · ${E} review engines · ${P} built-in plugins · no markup on tokens</p>${wall}${said('theo', { cls: 'said--by' })}${more([['/features', 'Explore all features']])}`,
      mount: unpacked.mount,
    },

    reason('terminal', 'Keep your terminal.<br>Pick it up on your&nbsp;phone.', 'Run your agent in the terminal you like. The session syncs to Happier while it runs, so you can answer from your phone and pick it up at your desk without anyone starting over.',
      `${terminal.html}${facts([
        ['Claude Code', 'Claude Code’s own terminal, shared directly with the app.'],
        ['Codex app server', 'One thread, attached from the terminal and the app.'],
        ['OpenCode server', 'Attach to the same running session from either side.'],
        ['happier attach', 'Keep agents in <code>tmux</code> or Ghostty panes and follow them on desktop and phone.'],
      ])}${more([['/features/terminal', 'Terminal: tabs, splits, and a phone D-pad built for real shells']])}`, terminal.mount),

    reason('switch', 'Switch agents mid-thread.<br>Nobody starts&nbsp;over.', 'Plan with Claude Code, hand the refactor to Codex, get a second opinion from Antigravity, or finish in OpenCode, all inside the same session, with your transcript, diff context, and permissions intact.',
      `<link rel="stylesheet" href="/r11/styles/features/agents.css"><div class="wy-sw">${switchHTML()}</div>${more([['/features/agents', `All ${N} bundled agents and how they work together`]])}`, (el) => mountSwitch(el)),

    reason('office', 'Change the price.<br>The rest stays on the&nbsp;table.', 'Point at a place in a Word, Excel or PowerPoint file and say what should be there. Your agent changes that place, on your phone too, and leaves the others alone.',
      `${cloth.html}${facts([
        ['Point, then say it', 'A cell, a whole column, a sentence or a picture on a slide. Select forty prices and say “up by 4%”.'],
        ['The total follows', 'What is counted from it is counted again, on the other sheets too, and you read what followed.'],
        ['One file, seven versions', 'A corrected file gets another version, not another name. The earlier ones still open.'],
        ['Good for you if', 'you send quotes, contracts or slides, and don’t want a second look at the pages you never touched.'],
      ])}${more([['/features/office-files', 'Word, Excel and PowerPoint files']])}`, cloth.mount, { bleed: true }),

    reason('accounts', 'Low on quota?<br>It has already moved&nbsp;on.', 'Connect your accounts securely and put them in a pool. Happier watches usage, picks the right one for the work and spends the quota that expires first. When an account runs low, the session swaps to another one where it stands, before you hit the wall.',
      `${quota.html}${more([['/features/usage-limits#soonest-first', 'The account that resets soonest goes first'], ['/features/providers', 'Model providers'], ['/features/usage-limits', 'Usage and cost']])}`, quota.mount),

    reason('once', 'Set it up once.<br>Every machine has&nbsp;it.', 'Set up MCP tools once. Choose where they run, which compatible sessions get them, and what each tool may do. A session on your laptop can start a session on another machine and hand it the work.',
      `${setup.html}${more([['/features/plugins', 'Agents, tools and skills work the same way: Plugins, MCP and skills']])}`, setup.mount),

    reason('secrets-plugins', 'The agent uses the&nbsp;key.<br>The chat never sees&nbsp;it.', 'It asks for a credential by name. You approve, and the key goes straight to where it’s needed, not into the chat.',
      `${pin.html}${facts([
        ['Approve the use, not the key', 'Save your keys in Happier’s encrypted vault, or connect 1Password if you use it, so agents request credentials by name and wait for your approval on desktop or phone.'],
        ['Nothing sensitive in chat', 'Approved secrets go straight into the running process and are scrubbed from output, so raw keys never appear in your transcript.'],
        ['Configure tools once', `Enable any of ${P} built-in plugins, MCP servers, or reusable <code>$</code> skills once and choose where they run and which compatible sessions get them.`],
      ])}${more([['/features/secrets', 'Credentials and secrets'], ['/features/plugins', 'Plugins, MCP and skills']])}`, pin.mount, { bleed: true }),

    reason('pocket', 'The whole desktop app,<br>on your&nbsp;phone.', 'Sessions, code review, workflows, deployments, discussions, accounts and plugins. Your phone gets the same app, recomposed for one hand.',
      `${phones.html}${more([['/features/mobile', 'Happier on phone and tablet']])}`, phones.mount, { bleed: true }),

    reason('questions', 'How big was it?<br>Show&nbsp;it.', 'When your agents need you, their questions wait in one list. Clear them in one sitting, by pressing, by voice, or by showing: an agent can give you something to slide, sort or point&nbsp;at.',
      `${fish.html}${facts([
        ['Your answer, in words', 'What you did is written below it, so you see what the agent will read. Only you can send it.'],
        ['What holds up the most is on top', 'You see what each question blocks and what the agent suggests.'],
        ['Not sure?', 'Give it to a colleague, an agent or a Bot. They tell you what to say, or answer for you.'],
        ['Good for you if', 'you come back from lunch and six agents are waiting for a yes.'],
      ])}${more([['/features/decisions', 'The Decisions inbox'], ['/features/voice', 'Answer by voice']])}`, fish.mount, { bleed: true }),

    reason('screen', 'Any machine’s screen,<br>from where you&nbsp;are.', 'Computer preview opens the real desktop of a VM or a machine, with real remote control, from your phone, your desktop or a browser. Browser preview puts your app right beside the agent working on it.',
      `${wide({ real: 'computer.hero', crop: [318, 222, 2244, 1400], alt: 'Computer preview: the checkout on a MacBook Pro, live, with touch controls and a Take control button.', phone: { phone: 'computer.hero-phone', alt: 'The same live desktop on a phone.' } })}${more([['/features/computer-use', 'Computer use'], ['/features/browser', 'Browser preview']])}`),

    reason('hands-free', 'Hands full?<br>Just say&nbsp;it.', 'Talk to your agents, and watch them test what they built. Ask where things stand out loud and answer approvals by voice, with the same rules as tapping.',
      `${nose.html}${facts([
        ['Voice', 'Dictate, listen to replies and steer by voice, cloud or local. <a href="/features/voice">Voice</a>'],
        ['Browser preview', 'The page it built, next to the session, from any device. <a href="/features/browser">Browser preview</a>'],
        ['Computer use', 'See and drive a real desktop, and take over when it is stuck. <a href="/features/desktop">Desktop notch and tray</a>'],
        ['Search', 'Every session, file and command, from one box, in a keystroke. <a href="/features/search">Search</a>'],
      ])}`, nose.mount, { bleed: true }),

    reason('workflows', 'Ask for a big job.<br>Get a whole team on&nbsp;it.', 'Your agent drafts the stages and you approve them. Subagents on any engine, cross-engine reviews, parallel lanes and Happier actions then work together in your thread. Steer or pause any step, get one result back, and save the run as a workflow you can start again or put on a trigger.',
      side({ lab: 'workflows/page-P1-read', size: [2880, 1880], crop: [880, 28, 1628, 1468], alt: 'Prepare a release running in Happier Workflows: Check the build finished, a branch ran Fix the failures, and Write the release notes is waiting for your review.' }, [
        ['Any agent on any step', 'Claude Code plans, Codex builds, Antigravity reviews.'],
        ['Ten ready patterns', 'Parallel builds, review and converge, panels and debates, in one click.'],
        ['On demand or on a trigger', 'Run it now, on a schedule, or when a pull request opens or a server alerts.'],
        ['Pauses where you want', 'A step can wait for your approval before the next one starts.'],
      ]) + more([['/features/workflows', 'Workflows'], ['/features/bots', 'Bots'], ['/features/software-factory', 'Software factory']])),

    reason('swarm', 'You say it once.<br>Hundreds of them do&nbsp;it.', 'One lead takes your sentence and gives it to its crews, from as many makers as you like. Small questions stop there. The one that is yours comes to you.',
      `${chairs.html}${facts([
        ['One goes first', 'The lead tries its plan on one real example before the whole crew repeats it.'],
        ['Work goes down, results come up', 'Six parts from six agents, and then somebody checks that the whole thing works.'],
        ['Stop one crew', 'The others keep going, and what it did so far is kept.'],
        ['Good for you if', 'the job is too big for one conversation and you don’t want to run between forty of them. A small job stays with one agent.'],
      ])}${more([['/features/agent-swarms', 'Agent swarms: lead hundreds, talk to one'], ['/features/decisions', 'How questions reach you: the Decisions inbox']])}`, chairs.mount, { bleed: true }),

    reason('plan', 'A hundred tasks.<br>Nobody painted into a&nbsp;corner.', 'People and agents work from one plan. Every task knows what it waits for, so the right one comes first, and one picture shows what is done, what can start and what waits for&nbsp;you.',
      `${tiles.html}${facts([
        ['Every square is a task', 'Look at the plan as a picture, a board, a list or a flow.'],
        ['Plans change', 'You see what is new and what falls away before you say yes. What is finished stays finished.'],
        ['Issues stay where they are', 'GitHub and Linear issues join the plan and keep their numbers.'],
        ['Good for you if', 'the work takes longer than an afternoon. Five tasks stay five tasks, without phases.'],
      ])}${more([['/features/tasks', 'Plans and tasks: one page for a hundred of them']])}`, tiles.mount, { bleed: true }),

    reason('reviews', 'Five look at it.<br>You say what gets&nbsp;fixed.', 'Ask Claude Code, Codex, Antigravity, CodeRabbit and a teammate to review one diff before it reaches a pull request. Everybody sees something else.',
      `${date.html}${facts([
        ['Any mix of reviewers', 'Coding agents, specialist engines, Bots and people, on the same diff. Findings that say the same are grouped, and you can have any of them checked.'],
        ['Teammates review in Happier', 'Line comments and a verdict, next to the agents’ findings.'],
        ['Fix what you approve', 'You question the ones you doubt. Approved findings go back to the session that can fix them.'],
        ['Round two keeps history', 'See what was fixed, what is still there and what is new.'],
      ])}${more([['/features/reviews', 'Reviews'], ['/features/issues', 'PRs and issues: turn tickets and errors into reviewed fixes']])}`, date.mount, { bleed: true }),

    reason('loop', 'Something breaks. Agents fix it. You keep the&nbsp;say.', 'An alert or an issue becomes one Task. Agents find the cause, fix it, test it in the running app and review it. It stops for you before the merge and before Production, and after the release a separate check makes sure the problem is gone.',
      `${workLoopHTML({ compact: true, id: 'why-wl' })}${more([['/features/software-factory', 'Follow one incident all the way round: Software factory']])}`, (el) => mountWorkLoop(el)),

    reason('bots', 'It knows the dog.<br>It asks about the new&nbsp;name.', 'A Bot is a teammate with one job, a name and a memory. It wakes for a schedule, a pull request or a message, does what it knows, and asks you when it doesn’t&nbsp;know.',
      `${postman.html}${facts([
        ['Answer it once', 'Say “from now on”, and it never has to ask you that again.'],
        ['You can read its memory', 'Every fact with its reason. Change a line, or take it back.'],
        ['Only what you allow', 'You say which answers may go out without you. Everything else still asks.'],
        ['Good for you if', 'you explain the same thing every Friday.'],
      ])}${more([['/features/bots', 'Bots that know their job'], ['/features/channels', 'Reach them in Slack, Telegram and email']])}`, postman.mount, { bleed: true }),

    reason('actions', 'Anything you can do in the app, an agent can&nbsp;do.', 'Every action in Happier comes from one catalog. The app uses it, and so do the CLI, MCP and your automations, with your permissions and approvals on every path. What you do by hand, you can hand over to an agent.',
      `${actions.html}${more([['/features/actions', 'Actions and approvals'], ['/features/plugins', 'Plugins, MCP and skills']])}`, actions.mount),

    reason('goals', 'One more. One more.<br>And the egg stays&nbsp;whole.', 'Give your agents a number instead of “better”. They hill climb to it: try, measure, keep what helps and take back what doesn’t, until you’re satisfied and nothing you care about is broken.',
      `${ramp.html}${facts([
        ['A number, not a wish', 'Loads in under 2 seconds, costs less than €20 a day, no test left out. You see now and then side by side.'],
        ['Say what must not break', 'Every single try is checked for it. Faster and broken is never kept by itself.'],
        ['It stops where you say', 'So many tries, so much money or until seven in the morning. The best one stays.'],
        ['Good for you if', 'something can be counted: speed, cost, errors, size, orders.'],
      ])}${more([['/features/goals', 'Goals, experiments and hill climbs']])}`, ramp.mount, { bleed: true }),

    reason('as-drawn', 'Like the picture.<br>Really like the&nbsp;picture.', 'You drew it, an agent built it. Before it calls you, it opens the real thing in every size you drew, holds it up against your design and repairs what you would have&nbsp;noticed.',
      `${hedgehog.html}${facts([
        ['Up to three rounds', 'It repairs and looks again. If something is still not right, it says so and tells you why.'],
        ['Only what counts', 'Other names, prices or photos than in the design are no mistakes.'],
        ['One remark, three answers', 'Repair, it’s fine so, or change the design.'],
        ['Good for you if', 'you have ever sent a screenshot with a red circle on it.'],
      ])}${more([['/features/built-as-designed', 'Built as designed'], ['/features/design', 'Design']])}`, hedgehog.mount, { bleed: true }),

    reason('tell-me-when', 'Stop staring at it.<br>It will&nbsp;ring.', 'Hang a bell on a chart, a number, a list or a page of your shop, and say in one sentence what you want to hear about. Happier looks for you and stays quiet while all is&nbsp;well.',
      `${whale.html}${facts([
        ['One bad day is nothing', 'Say how many bad days, weeks or months it takes before you want to hear.'],
        ['Then what?', 'A message, an agent that finds out why, one that tries something better, or a thing you already have.'],
        ['No numbers is news, too', 'When nothing arrives any more, it says so instead of looking calm.'],
        ['Good for you if', 'you open the same page every morning just to see that nothing has happened.'],
      ])}${more([['/features/tell-me-when', 'Tell me when: a bell on anything'], ['/features/monitoring', 'Monitoring']])}`, whale.mount, { bleed: true }),

    reason('visitors', 'Which one is better?<br>Let them&nbsp;taste.', 'Ask your agents for two versions and show each to some of your visitors. Or give a few of them the new one first, and take it back when a limit you set is&nbsp;crossed.',
      `${cheese.html}${facts([
        ['It says who won', 'Or that it can’t know. One plain sentence, with the numbers behind it.'],
        ['You first, then ten in a hundred', 'A switch in your app decides who gets the new version. Whoever has it keeps it.'],
        ['It goes back by itself', 'Failed payments, slow pages, missing orders: say what is too much, and the old version returns.'],
        ['Good for you if', 'your team has been discussing a button since Tuesday, and enough people come by to ask them.'],
      ])}${more([['/features/ab-testing', 'A/B testing with agents'], ['/features/feature-flags', 'Feature flags and live changes']])}`, cheese.mount, { bleed: true }),

    reason('project', 'Everybody asks.<br>The project&nbsp;knows.', 'The code, the conversations, what is running, what is live and what was decided: one project, one window. You can look without starting anything, on any computer and on your&nbsp;phone.',
      `${project.html}${facts([
        ['Monday, nine o’clock', 'It starts with what needs you, what didn’t work and what came back while you were away.'],
        ['Decisions with a reason', 'Written down once, and every agent that starts in this project knows them.'],
        ['Three folders, one project', 'The copies on your laptop, a devbox and a server belong together.'],
        ['Good for you if', 'you have asked “who knows how this works?” and it was you.'],
      ])}${more([['/features/projects', 'What a project is, and everything in it']])}`, project.mount),

    reason('own-way', 'All on one bike.<br>Or one&nbsp;each.', 'Let your agents share one folder, or give each a Git worktree or a sandbox of its own. You choose for every job. And the heavy things, tests and builds, can go to another&nbsp;computer.',
      `${bikes.html}${facts([
        ['One folder', 'Everybody sees every change at once, and there is nothing to merge.'],
        ['A worktree each', 'A folder, a branch and ports of its own. At the end the branches come together.'],
        ['A sandbox each', 'You read what comes back before it reaches your files.'],
        ['Good for you if', 'you have a strong opinion about this, or none: a lead can choose for its helpers.'],
      ])}${more([['/features/parallel-agents', 'One folder, or one each?'], ['/features/projects#worktrees', 'A worktree for every agent']])}`, bikes.mount, { bleed: true }),

    reason('sandboxes', 'Your laptop, a sandbox, a server, the cloud. All at&nbsp;once.', 'You don’t pick one forever. Run everyday work directly on your laptop, isolate a risky refactor in a sandbox on your own machine or server, offload heavy tests to a dedicated team cloud VM, and spin up an ephemeral cloud sandbox for an overnight issue. All four in the same workspace.',
      `${computeTopologyHTML({ id: 'why-ctp', initial: 'laptop' })}${more([['/features/machines', `Compare all ${PROVIDER_COUNT} machine and sandbox provisioners`]])}`, (el) => mountComputeTopology(el)),

    reason('sync-pools', 'Your laptop stays&nbsp;cool.<br>The others do the heavy&nbsp;lifting.', 'Edit on your laptop with zero lag while encrypted Linked Workspaces keep remote machines in sync, Worker Pools absorb heavy tests, typechecks, builds, and searches, and supported Linux SSH folders or Coder workspaces open as Projects using a temporary SSH helper with no persistent daemon.',
      `<link rel="stylesheet" href="/r11/styles/components/worker-pool.css">${workerPoolHTML({ id: 'why-pool' }).replace(/<link[^>]*>/, '')}${more([['/features/parallel-agents', 'Many agents, one quiet laptop'], ['/features/remote-workspaces', 'How workspace sync and remote command pools route heavy commands']])}`, (el) => mountWorkerPool(el)),

    reason('ship', 'From an empty server<br>to a healthy&nbsp;app.', 'Create a server, harden it, install what it needs, deploy your app with previews, look after its database and watch it, with every change shown before it runs. Agents can fix staging on their own and ask you on your phone before they touch production.',
      side({ lab: 'servers/setup-review-ok', size: [2880, 3162], crop: [740, 330, 1640, 1240], mcrop: [1060, 570, 1330, 590], alt: 'Apply Secure web host to vps-1: SSH hardening, a firewall that lets in 22, 80 and 443, and Docker, each with its exact changes, before anything runs.' }, [
        ['Servers', 'Provision and harden a VPS, then watch and update it. <a href="/features/servers">Servers</a>'],
        ['Deployments', 'Describe your app, review the plan, preview it, ship it. <a href="/features/deployments">Deployments</a>'],
        ['Databases', 'Browse, tune and back up; agents read, writes ask first. <a href="/features/databases">Databases</a>'],
        ['Monitoring', 'A failing check becomes a session with the evidence attached. <a href="/features/monitoring">Monitoring</a>'],
      ], true)),

    reason('company', 'It was next door<br>all the&nbsp;time.', 'Product, design, engineering, marketing, support and operations work in one workspace, with their agents beside them. What one of them knows, the next one can&nbsp;find.',
      `${walls.html}${facts([
        ['From the idea to the customer', 'Talk about it, plan it, draw it, build it, review it, put it online and hear what customers say, without changing the place.'],
        ['You see who has what', 'Team sessions show which work is under way and who is responsible, before two people fix the same bug.'],
        ['Whatever people have', 'Their own subscription, a shared one or a company key, on laptops, on computers the company owns or on rented ones.'],
        ['Good for you if', 'more than two people touch the same work. Alone, you get the same rooms and all the desks.'],
      ])}${more([['/enterprise', 'Happier for companies'], ['/features/teams', 'Teams and sharing'], ['/features/design', 'Design']])}`, walls.mount, { bleed: true }),

    reason('people', 'Teammates, bots and agents in one&nbsp;conversation.', 'Invite a teammate, add a bot, bring in a session. Everyone reads the same thread, and each agent answers the way you told it to. Reach it from Slack, email, Discord, Telegram or GitHub, and the reply goes back to where the question came from.',
      `${cast}${wide({ real: 'discussion.hero', crop: [318, 222, 2244, 1400], alt: 'A discussion called Launch room: two people and two agents, with a bot’s draft waiting for approval.' })}
      <ul class="wy-logos wy-logos--five" aria-label="Reachable from">${[['slack', 'Slack'], ['email', 'Email'], ['discord', 'Discord'], ['telegram', 'Telegram'], ['github', 'GitHub']].map(([id, name]) => `<li>${mark(id)}<span>${name}</span></li>`).join('')}</ul>${more([['/features/discussions', 'Discussions'], ['/features/channels', 'Channels']])}`, people.mount),

    reason('keep-the-key', 'Let them in.<br>Keep the&nbsp;key.', 'Your team uses your AI Gateway key, your deploy account, your databases and your cloud, within the limits you set. The computer that holds the key does the work, and nobody else gets&nbsp;it.',
      `${buzzer.html}${facts([
        ['You choose the door', 'These models but not those, a preview but not Production, look but not change.'],
        ['As much as you say', 'So many requests, tokens or euros in a day, a week or a month, for everybody, a group or one person.'],
        ['Somebody leaves', 'Take them off the list, and their next request stops, everywhere at once. The keys you kept to yourself stay as they are.'],
        ['Good for you if', 'the password for something important is in a chat right now.'],
      ])}${more([['/features/shared-access', 'Shared access: let them in, keep the key'], ['/features/secrets', 'Credentials and secrets']])}`, buzzer.mount, { bleed: true }),

    reason('store', 'Take what works.<br>Make it&nbsp;yours.', 'Workflows, Bots, crews, designs, skills and themes from the Happier Store. You get a copy of your own, change what you like, and give something back when you feel like&nbsp;it.',
      `${sheets.html}${facts([
        ['Try it first', 'Read every step, look at the pictures, wear the theme, before it is yours.'],
        ['Your keys stay yours', 'Nothing private goes along when you publish, and nothing starts by itself when you take.'],
        ['For one, some or all', 'Share it with a person, your team or everybody, with a page of your own.'],
        ['Good for you if', 'you like to begin with something that works. Twenty years of code or a first Sunday, there is a seat.'],
      ])}${more([['/features/store', 'The Happier Store'], ['/community', 'The people in it: the community'], ['/store', 'Look through the Store']])}`, sheets.mount, { bleed: true }),

    reason('sharing', 'Share your chips.<br>Keep the&nbsp;plate.', 'Share sessions, machines and model accounts with your team, securely and on your terms. You say how much everybody may take.',
      `${chips.html}${facts([
        ['Keys, if you choose', 'Brokered by default: people run models with your account while the key stays on your machine. Or share a saved secret, encrypted end to end.'],
        ['Limits and usage', 'Caps per credential, member or Group, and who used what.'],
        ['Machines and sandboxes', 'Lend a machine, or let members launch from Team presets on a shared server or in the cloud, without seeing a cloud token.'],
        ['Live sessions', 'Steer the same session together while approvals stay with its owner. Can view, Can steer or Admin, and follow only what you care about.'],
      ])}${more([['/features/teams', 'Teams and sharing'], ['/features/secrets', 'Credentials and secrets'], ['/community', 'Share it with everybody: the community']])}`, chips.mount, { bleed: true }),

    reason('boards-widgets', 'A workspace you and your agents can&nbsp;reshape.', 'Arrange sessions, machines and live widgets on boards, compose your own Home and Project pages, and let agents pin charts, tables and diagrams into the session or beside it. Share a board or a versioned document with your team.',
      `${wide({ r11: 'monitoring/widgets-home', size: [2880, 1920], crop: [652, 100, 2178, 1792], mcrop: [656, 756, 1090, 480], alt: 'A Home page arranged from widgets: workflow runs, machines, local services, app vitals for Rye &amp; Co. with 99.9% of requests worked, p95 request time, the slowest routes and the Checkout key flow under its limit.' })}${facts([
        ['Boards', 'Kanban columns or a free canvas of sessions and status.'],
        ['Agent-built widgets', 'Live charts, tables and diagrams, right in the transcript.'],
        ['Your Home, your way', 'Pick the widgets on your Home and Project pages.'],
        ['Artifacts', 'Versioned documents with comments, ready to share.'],
      ])}${more([['/features/boards', 'Boards and widgets'], ['/features/artifacts', 'Artifacts']])}`),

    reason('taste', 'An app you’ll enjoy spending the day&nbsp;in.', 'You will spend your day in here, so we treat it like a place to live: quiet when things are going well, clear when something needs you, and just as considered on a phone. Drag the line. Light and dark both got the same care.',
      compare.html, compare.mount),

    reason('quantum', 'Take a jumper.<br>It gets cold&nbsp;later.', 'Happier protects Session keys with post-quantum-ready encryption. Computers that don’t exist may one day try locks that are closed today, so the second lock goes on while it still looks like too&nbsp;much.',
      `${jumper.html}${facts([
        ['Two protections in one wrap', 'A hybrid wrap for an eligible recipient combines X25519 and ML-KEM-768.'],
        ['On your devices', 'In the own-Account format, your devices protect the keys to your Sessions with keys derived from your Account’s secret key.'],
        ['Said exactly', 'Other sign-in methods and network connections use their own protections. The security page says which is which.'],
        ['Good for you if', 'what you write today should still be private in twenty years.'],
      ])}${more([['/security#post-quantum', 'Post-quantum protections, in detail']])}`, jumper.mount, { bleed: true }),

    reason('yours', 'We can’t read your&nbsp;code.<br>By&nbsp;design.', 'Happier is an open-source app, end-to-end encrypted by default and yours to self-host. Bring your own agents, your own subscriptions and your own API keys. Your conversations are encrypted on your own devices, and we hold no key to read them.',
      `${room.html}${facts([
        ['Open source', 'MIT apps, CLI, and daemon. A server you can self-host for free under FSL-1.1-MIT.'],
        ['What still reads along', 'With an encrypted account, your content is encrypted before it reaches the server. The cloud agents and services you connect still receive what you send them.'],
        ['Bring what you have', `${N} coding agents · ${E} review engines · ${P} built-in plugins.`],
      ])}${more([['/features/self-hosting', 'Run your own Home: self-hosting'], ['/security', 'Encryption and security'], ['/features/secrets', 'Credentials and secrets']])}`, room.mount),

    {
      type: 'custom',
      id: 'minus',
      title: 'When Happier may not be for&nbsp;you.',
      lede: 'We’d rather tell you here than after an evening of setup.',
      html: `${shoes.html}${facts([
        ['You want a platform that hosts and watches your app for you.', 'Happier connects your agents to your repositories, deploy targets and monitoring. Running production for you isn’t what it does. A hosted platform may suit you better, and that’s a fine choice.'],
        ['You’re happy with one vendor’s agent in one vendor’s tools.', 'If that’s working, keep it. Happier earns its place when you use more than one agent, machine or account.'],
        ['You ask an agent something once a week.', 'A chat window does that well. Happier pays off when work goes on while you do something else, or when more than one person or agent is involved.'],
        ['Your company needs a certificate first.', 'We have none to show, and the <a href="/security">security page</a> says so. What you can read there is the code.'],
        ['You’d rather not run anything yourself.', 'Agents run on machines you choose, so there is an install and a little setup. We’ve made it friendly, but it isn’t nothing.'],
      ])}`,
      mount: shoes.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'total',
      title: `${WORD} reasons.<br>Nobody gets back in the&nbsp;car.`,
      html: `<div class="wrap">${ledger}</div>${car.end}`,
      bleed: true,
    },
  ],

  close: {
    title: 'Plenty of good tools do some of this. We wanted all of it in one&nbsp;place.',
    text: 'So we built it, and made it open source. Join the 0.3 Alpha waitlist to try it with the agents and subscriptions you already have.',
  },
};
