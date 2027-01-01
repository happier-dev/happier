import { NAMED_AGENTS } from './agentRoster';
import { SITE_ORIGIN as SITE } from '../siteOrigin';
import { BUNDLED_PLUGIN_COUNT, NATIVE_HISTORY_AGENT_COUNT } from './generated/bundled-plugins';
/**
 * Route definitions for the 24 new Happier 0.3 bespoke feature pages.
 * (Terminal and Usage Limits already exist at /features/terminal and /features/usage-limits
 * in src/routes.tsx and upgrade in-place so their localized SEO URLs stay intact.)
 */
import type { ReactElement } from 'react';
import { featurePreview } from './socialPreviews';
import { EditorialFeaturePage } from './components/EditorialFeaturePage';

import actionsData from './data/actions.js';
import agentSwarmsData from './data/agent-swarms.js';
import orchestrationData from './data/orchestration.js';
import agentCommunicationData from './data/agent-communication.js';
import notificationsData from './data/notifications.js';
import agentsData from './data/agents.js';
import appTestingData from './data/app-testing.js';
import appMapData from './data/app-map.js';
import artifactsData from './data/artifacts.js';
import boardsData from './data/boards.js';
import botsData from './data/bots.js';
import browserData from './data/browser.js';
import channelsData from './data/channels.js';
import cliSdkData from './data/cli-sdk.js';
import computerUseData from './data/computer-use.js';
import connectYourAssistantData from './data/connect-your-assistant.js';
import dataViewsData from './data/data-views.js';
import databasesData from './data/databases.js';
import alwaysOnData from './data/always-on.js';
import decisionsData from './data/decisions.js';
import deploymentsData from './data/deployments.js';
import designData from './data/design.js';
import desktopData from './data/desktop.js';
import discussionsData from './data/discussions.js';
import extensibilityData from './data/extensibility.js';
import filesData from './data/files.js';
import issuesData from './data/issues.js';
import machinesData from './data/machines.js';
import managedSignInData from './data/managed-sign-in.js';
import mobileData from './data/mobile.js';
import gitData from './data/git.js';
import simulatorsData from './data/simulators.js';
import movingInData from './data/moving-in.js';
import monitoringData from './data/monitoring.js';
import telemetryData from './data/telemetry.js';
import insightsData from './data/insights.js';
import growthData from './data/growth.js';
import pluginsData from './data/plugins.js';
import profilesData from './data/profiles.js';
import providersData from './data/providers.js';
import remoteWorkspacesData from './data/remote-workspaces.js';
import reviewsData from './data/reviews.js';
import searchData from './data/search.js';
import secretsData from './data/secrets.js';
import selfHostingData from './data/self-hosting.js';
import serversData from './data/servers.js';
import sessionsData from './data/sessions.js';
import softwareFactoryData from './data/software-factory.js';
import teamsData from './data/teams.js';
import terminalData from './data/terminal.js';
import usageData from './data/usage.js';
import voiceData from './data/voice.js';
import voiceControlData from './data/voice-control.js';
import workflowsData from './data/workflows.js';
import ciReleasesData from './data/ci-releases.js';
import projectsData from './data/projects.js';
import littleThingsData from './data/little-things.js';
import builtAsDesignedData from './data/built-as-designed.js';
import sharedAccessData from './data/shared-access.js';
import officeFilesData from './data/office-files.js';
import storeData from './data/store.js';
import yourHomeData from './data/your-home.js';
import parallelAgentsData from './data/parallel-agents.js';
import abTestingData from './data/ab-testing.js';
import featureFlagsData from './data/feature-flags.js';
import tellMeWhenData from './data/tell-me-when.js';
import goalsData from './data/goals.js';
import tasksData from './data/tasks.js';

export { terminalData, usageData };

type FeatureMeta = {
    slug: string;
    title: string;
    description: string;
    ogTitle: string;
    ogDescription: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: Record<string, any>;
};

const NEW_FEATURES: FeatureMeta[] = [
    {
        slug: 'agents',
        title: `Agents & subagents — ${NAMED_AGENTS.length} coding agents in Happier`,
        description:
            `Run Claude Code, Codex, OpenCode, Cursor, Antigravity and ${NAMED_AGENTS.length - 5} more agents together with subagents, session handoff, and approval routing.`,
        ogTitle: 'Every coding agent, working together in one workspace',
        ogDescription:
            'Switch models mid-session, spawn parallel subagents, and keep sessions running across laptops, servers and cloud sandboxes.',
        data: agentsData,
    },
    {
        slug: 'agent-swarms',
        title: 'Agent swarms — one lead, crews of agents | Happier',
        description:
            'Run a swarm of coding agents: one lead, crews inside crews, different agents and computers. Results come back up, and you can step in anywhere.',
        ogTitle: 'One lead, a whole swarm of coding agents',
        ogDescription:
            'Start from one job, reuse nested crews, mix Claude Code, Codex and more in one tree, answer the big questions and stop one branch without the rest.',
        data: agentSwarmsData,
    },
    {
        slug: 'orchestration',
        title: 'Orchestration: one agent or hundreds, well led | Happier',
        description:
            'Happier decides how many agents a job needs, who does what and when to stop. See why, what studies say for and against it, and change every part.',
        ogTitle: 'How many agents does it take?',
        ogDescription: 'How Happier runs a big job when you change nothing, what speaks for and against it, and everything you can change.',
        data: orchestrationData,
    },
    {
        slug: 'agent-communication',
        title: 'Agents that ask each other, their lead and you | Happier',
        description:
            'Claude can ask Codex, a helper can ask its lead, and only the big questions reach you. Every agent can ask and go on working, with you in charge.',
        ogTitle: 'They ask each other before they ask you.',
        ogDescription: 'How agents in Happier ask one another, their lead and you, without stopping, and how a big job runs when you change nothing.',
        data: agentCommunicationData,
    },
    {
        slug: 'notifications',
        title: 'Notifications — get pinged with the answer | Happier',
        description:
            'Ask an agent something, go on with your day, and get pinged with exactly the message that answers you. Choose what may ring, when, and on which device.',
        ogTitle: 'You ask, and you go. The answer finds you.',
        ogDescription: 'Your agents work for hours. You hear when your answer is there, when somebody needs you and when something goes wrong, and you decide how much more.',
        data: notificationsData,
    },
    {
        slug: 'connect-your-assistant',
        title: 'Connect ChatGPT, Claude or any MCP assistant | Happier',
        description:
            'Let the assistant you already use see your coding agents, start work and pass on answers. Any app that speaks MCP. You choose its access.',
        ogTitle: 'Your assistant, now running your coding agents',
        ogDescription:
            'Connect ChatGPT, Claude, Grok Bot, Cursor or any MCP app to Happier. Ask what is blocked, start sessions, answer questions and decide what each one may do.',
        data: connectYourAssistantData,
    },
    {
        slug: 'boards',
        title: 'Boards & widgets — Kanban, dashboards & HTML | Happier',
        description:
            'Build Kanban or freeform boards with sessions, machines and live widgets. Agents add custom HTML widgets to sessions, their Overview, Home and Projects.',
        ogTitle: 'Boards, widgets, and custom pages shaped by you and your agents',
        ogDescription:
            'Kanban and freeform dashboards, customizable Home and Project pages, sandboxed agent-authored HTML widgets, and E2EE team sharing.',
        data: boardsData,
    },
    {
        slug: 'artifacts',
        title: 'Artifacts: versioned docs, comments and sharing | Happier',
        description:
            'Keep the specs, reports and apps your agents make as versioned Artifacts. Comment, accept suggested edits, restore versions and share them.',
        ogTitle: 'Keep what your agents make, and share it safely',
        ogDescription:
            'Versioned Artifacts with passage comments, agent-suggested edits, version history, Team roles and read-only public links.',
        data: artifactsData,
    },
    {
        slug: 'desktop',
        title: 'Desktop notch, tray & native capture | Happier',
        description:
            'Native desktop companion for macOS, Windows, and Linux: physical notch HUD, floating pill, menu-bar mode, and annotated capture.',
        ogTitle: 'Stay in your editor. Answer your agents from the notch.',
        ogDescription:
            'MacBook notch HUD, dockable floating pill on Windows and Linux, menu-bar daemon controls, and native annotated screenshots & recordings.',
        data: desktopData,
    },
    {
        slug: 'mobile',
        title: 'Mobile & Tablet Companion — iPhone, iPad & Android | Happier',
        description:
            'Approve agent commands from your lock screen, review diffs one-handed on iPhone or Android, or run a docked terminal and split diff on iPad.',
        ogTitle: 'Mobile & Tablet Companion — Happier',
        ogDescription:
            'Lock-screen approvals with Face ID, one-handed diff review on phone, multi-pane docked terminal on iPad, and one-scan E2EE QR pairing.',
        data: mobileData,
    },
    {
        slug: 'bots',
        title: 'Background coding agents and Bots · Happier',
        description:
            'Keep a session as a Bot with a standing job. Choose when it runs, follow its workers, and step in from your phone or desk.',
        ogTitle: 'Proactive coding Bots on your calendar, repos and chat',
        ogDescription:
            'Give a Bot a job, a schedule, and a machine of its own. Pause or review its runs from your phone or desktop.',
        data: botsData,
    },
    {
        slug: 'workflows',
        title: 'Workflows — repeatable agent runs & triggers | Happier',
        description:
            'Chain multi-step agent jobs on demand, on a cron schedule, or from repo triggers with typed inputs, approval gates, and full run logs.',
        ogTitle: 'Repeat complex agent jobs on demand or on a trigger',
        ogDescription:
            'Turn prompts and review checklists into inspectable, gated workflows that run on your own machines.',
        data: workflowsData,
    },
    {
        slug: 'reviews',
        title: 'Code reviews — people & agents on the same diff | Happier',
        description:
            'Review pull requests and local diffs side by side with coding agents, inline comments, structured findings, and one-click fixes.',
        ogTitle: 'People and coding agents reviewing the same diff together',
        ogDescription:
            'Read every change, leave inline comments, run multi-agent review passes, and ship clean PRs from desktop or phone.',
        data: reviewsData,
    },
    {
        slug: 'issues',
        title: 'PRs & Issues — triage straight into sessions | Happier',
        description:
            'Turn GitHub, Linear, Jira, and Sentry issues into live coding sessions with linked branches, worktrees, and pull requests.',
        ogTitle: 'Issues and alerts become live coding sessions in one click',
        ogDescription:
            'Connect your trackers, triage into isolated worktrees, and follow every PR from issue to merge.',
        data: issuesData,
    },
    {
        slug: 'software-factory',
        title: 'Software factory — from a goal to checked work | Happier',
        description:
            'Give a session a goal and decide how to check it. Start with one worker, bring in a Crew when the work can split, and review the result.',
        ogTitle: 'Give your agents a goal and get back work you can accept',
        ogDescription:
            'Save a plan, start with one worker, and review the work against your checks. Bring in a Crew when it helps.',
        data: softwareFactoryData,
    },
    {
        slug: 'discussions',
        title: 'Discussions — people, bots & agents in one room | Happier',
        description:
            'Collaborate with teammates, autonomous Bots, and active coding sessions in shared threads with clear reply policies and E2EE.',
        ogTitle: 'People, Bots and coding agents in one shared conversation',
        ogDescription:
            'Bring teammates and agents into the same thread without losing context or leaking credentials.',
        data: discussionsData,
    },
    {
        slug: 'channels',
        title: 'Channels — Slack, Discord, Telegram & Email | Happier',
        description:
            'Talk to your coding agents and Bots from Slack, Discord, Telegram, Email, and GitHub comments with per-channel permissions.',
        ogTitle: 'Reach your coding agents from Slack, Discord, Telegram and Email',
        ogDescription:
            'Bridge your existing team channels directly to sessions and Bots with scoped approval policies.',
        data: channelsData,
    },
    {
        slug: 'teams',
        title: 'Teams & sharing — sessions, machines & keys | Happier',
        description:
            'Work with a teammate’s session or Crew. Choose who can see and steer a live branch, or keep it private and share a report you’ve reviewed.',
        ogTitle: 'Share sessions, machines and credentials without sharing keys',
        ogDescription:
            'Collaborate across your team with E2EE sharing, role-scoped access, and clear audit trails.',
        data: teamsData,
    },
    {
        slug: 'managed-sign-in',
        title: 'Company sign-in — SSO, certificates, devices | Happier',
        description:
            'Sign your company in to Happier with Okta, Entra ID, SAML or a certificate on each device. Test it first, see who a change affects, and keep a way back in.',
        ogTitle: 'The right people, on the right devices, with a way back in',
        ogDescription:
            'Company accounts and device certificates, managed laptops and phones, a test before you turn it on, and a clear step for anyone whose certificate expired.',
        data: managedSignInData,
    },
    {
        slug: 'voice',
        title: 'Voice — talk, show, let it do it | Happier',
        description:
            'Talk to your coding agents, show Voice what’s on your screen, and let it do the work. Hands-free on phone or desktop, on the engine you choose.',
        ogTitle: 'Talk to it. Show it. Let it do it.',
        ogDescription:
            'Ask what needs you, steer any session out loud, and have Voice show you how or do it for you. Your own agents, your own models, or Happier Voice.',
        data: voiceData,
    },
    {
        slug: 'voice-control',
        title: 'Voice control — say it, watch it happen | Happier',
        description:
            'Talk, and Happier clicks, types and shows you how in your own apps. Use your own agent, local models or Happier Voice. It asks before it sends.',
        ogTitle: 'Say it. Watch it happen.',
        ogDescription:
            'Happier works on your screen while you talk, circles where to click, and waits for your yes. On your own subscription, a local model or Happier Voice.',
        data: voiceControlData,
    },
    {
        slug: 'computer-use',
        title: 'Computer use — see & drive a real desktop | Happier',
        description:
            'Let coding agents inspect and drive macOS, Linux, or sandboxed desktops with live screen streaming, approval gates, and instant takeover.',
        ogTitle: 'Watch and steer agents driving a real desktop',
        ogDescription:
            'Full desktop vision and input with human-in-the-loop controls and instant pause from any device.',
        data: computerUseData,
    },
    {
        slug: 'browser',
        title: 'Browser preview — live verification for agents | Happier',
        description:
            'Watch agents open, click, inspect console logs, and verify web apps in a built-in browser preview right beside the transcript.',
        ogTitle: 'Watch your agent test the page it just built',
        ogDescription:
            'Live browser preview with DOM inspection, console output, and visual verification on desktop and mobile.',
        data: browserData,
    },
    {
        slug: 'files',
        title: 'Files & editor — browse, edit & commit | Happier',
        description:
            'Inspect repositories, edit files with syntax highlighting, view git diffs, stage hunks, and commit directly from desktop or phone.',
        ogTitle: 'Read, edit, diff and commit right inside Happier',
        ogDescription:
            'A fast file tree, code editor, and git staging view wired directly to your active session workspace.',
        data: filesData,
    },
    {
        slug: 'search',
        title: `Search & find — universal ⌘K across ${NATIVE_HISTORY_AGENT_COUNT} histories | Happier`,
        description:
            `Search across files, symbols, commands, and ${NATIVE_HISTORY_AGENT_COUNT} coding agent session histories with instant ⌘K navigation and in-file ⌘F find.`,
        ogTitle: `Universal ⌘K search across files, sessions and ${NATIVE_HISTORY_AGENT_COUNT} agent histories`,
        ogDescription:
            'Jump to any file, symbol, command, or past agent decision in milliseconds.',
        data: searchData,
    },
    {
        slug: 'machines',
        title: 'Machines & sandboxes — VMs, Docker & cloud | Happier',
        description:
            'Run coding agents on your own laptops, local containers, Lima/Colima VMs, or ephemeral cloud sandboxes from one unified picker.',
        ogTitle: 'Run agents on your computers, containers, VMs and cloud sandboxes',
        ogDescription:
            'Pick the exact compute tier for each session—from your local Mac to isolated containers and cloud sandboxes.',
        data: machinesData,
    },
    {
        slug: 'remote-workspaces',
        title: 'Remote workspaces — SSH, Coder & worker pools | Happier',
        description:
            'Open supported Linux SSH folders or Coder workspaces as Projects, sync local workspaces continuously, and offload builds and tests to remote worker pools.',
        ogTitle: 'Remote workspaces over SSH and Coder, live sync and worker pools',
        ogDescription:
            'Keep editing locally while heavy builds, tests, and agents run on fast remote machines.',
        data: remoteWorkspacesData,
    },
    {
        slug: 'servers',
        title: 'Servers — provision, harden & run your VPS | Happier',
        description:
            'Provision, harden, and manage your own Linux VPS servers with SSH key management, firewall rules, and agent-assisted ops.',
        ogTitle: 'Provision, harden and operate the servers you own',
        ogDescription:
            'Manage VPS fleets, inspect services, and run guarded maintenance tasks without leaving Happier.',
        data: serversData,
    },
    {
        slug: 'providers',
        title: 'Model providers — APIs, gateways & local models | Happier',
        description:
            'Connect Anthropic, OpenAI, OpenRouter, AI gateways, your subscriptions and local Ollama or LM Studio models once, and reuse them across every agent.',
        ogTitle: 'Connect model providers, gateways and local models once',
        ogDescription:
            'Bring your own subscriptions, API keys, and local models with zero vendor lock-in or token markup.',
        data: providersData,
    },
    {
        slug: 'secrets',
        title: 'Credentials & secrets — encrypted vault, 1Password | Happier',
        description:
            'Store API keys in an end-to-end encrypted vault or 1Password, inject them at runtime without exposing plaintext, and gate secret access.',
        ogTitle: 'End-to-end encrypted secrets with masked approvals and 1Password',
        ogDescription:
            'Keep secrets out of transcripts and prompts while letting authorized runs use them safely.',
        data: secretsData,
    },
    {
        slug: 'plugins',
        title: `Plugins, MCP & skills — ${BUNDLED_PLUGIN_COUNT} built-in plugins | Happier`,
        description:
            `Extend Happier with ${BUNDLED_PLUGIN_COUNT} built-in plugins, Model Context Protocol (MCP) servers, and reusable $ skills configured once per workspace.`,
        ogTitle: `${BUNDLED_PLUGIN_COUNT} built-in plugins, MCP servers and reusable skills`,
        ogDescription:
            'Set up MCP tools, plugins, and workspace skills once and choose which compatible sessions get them.',
        data: pluginsData,
    },
    {
        slug: 'deployments',
        title: 'Deployments — repo to production & previews | Happier',
        description:
            'Ship web apps, APIs, and preview environments to Cloudflare, Vercel, Railway, or your own servers with rollback controls.',
        ogTitle: 'Go from repository to live previews and production deploys',
        ogDescription:
            'Trigger, verify, and roll back deployments alongside the coding session that wrote the change.',
        data: deploymentsData,
    },
    {
        slug: 'app-testing',
        title: 'App testing — agents try your app, then test it | Happier',
        description:
            'An agent uses your app in a browser, iPhone simulator or desktop while you watch. Save what it did as a test and run it on every pull request.',
        ogTitle: 'Let an agent use your app, and keep what it did as a test',
        ogDescription:
            'Live app checks with recordings, tests that replay without AI, suites on pull requests, in CI or on a schedule, and before and after comparisons.',
        data: appTestingData,
    },
    {
        slug: 'app-map',
        title: 'App map — see what your app can do, and test it | Happier',
        description:
            'An agent draws a map of your app: every feature with a picture, the way in and its tests. See what nobody tests, and what to try when something changes.',
        ogTitle: 'See what your app can do. And what nobody tests.',
        ogDescription: 'Every feature of your app as a picture of its real screen, with the way in, how you know that it works, and the tests that look after it.',
        data: appMapData,
    },
    {
        slug: 'shared-access',
        title: 'Shared access — use an API key without seeing it | Happier',
        description:
            'Share an AI Gateway key, a model plan, deployments, a database or a cloud account with your team. Nobody gets the key itself, and you set the limits.',
        ogTitle: 'Let them in. Keep the key.',
        ogDescription:
            'One gateway key, one deploy account and one cloud account for the whole team: used within your limits, never handed out.',
        data: sharedAccessData,
    },
    {
        slug: 'moving-in',
        title: 'Bring your Claude Code and Codex chats along | Happier',
        description:
            'Open the chats, MCP servers, skills and sign-ins your coding agents already have on your computers. Continue where you stopped, and export it all again.',
        ogTitle: 'Bring everything. Continue where you stopped.',
        ogDescription:
            'Your chats, tools, plans and colours come along. The originals stay where they are, and you can take it all with you again.',
        data: movingInData,
    },
    {
        slug: 'git',
        title: 'Git on every device, for you and your agents | Happier',
        description:
            'Stage single lines, commit, pull, merge, solve conflicts with an agent and open pull requests from phone, browser or desktop. Undo keeps your work.',
        ogTitle: 'Git, without the cold sweat',
        ogDescription: 'A whole Git client on every device. If a step could cost you work, Happier stops and asks.',
        data: gitData,
    },
    {
        slug: 'simulators',
        title: 'iPhone and Android simulators, from any device | Happier',
        description:
            'Use the iPhone and Android simulators on your computer from your phone, a browser or any desktop. Your agent looks at your app, and asks before it taps.',
        ogTitle: 'Every phone your app runs on, on your computer',
        ogDescription: 'iPhone and Android simulators run on your computer. You use them from wherever you are, and so does your agent.',
        data: simulatorsData,
    },
    {
        slug: 'store',
        title: 'The Store — workflows, crews and Bots to copy | Happier',
        description:
            'Take a workflow, crew, Bot, design or prompt that works for somebody else and make it yours. Publish your own, with keys and private things left out.',
        ogTitle: 'What is that? I’ll have one, too.',
        ogDescription:
            'Look at it first, take your own copy, compare before you update, and give something back.',
        data: storeData,
    },
    {
        slug: 'your-home',
        title: 'Your Home page — widgets, order and sky, your way | Happier',
        description:
            'Fill Happier’s first screen with widgets for limits, pull requests, services, checks and your own numbers. Drag them, size them, find them on your phone.',
        ogTitle: 'The first thing you see. Make it good.',
        ogDescription:
            'Choose what greets you, in which order and under which sky. The same page on every device, and back to the start whenever you like.',
        data: yourHomeData,
    },
    {
        slug: 'office-files',
        title: 'Office files — Word, Excel & PowerPoint edits | Happier',
        description:
            'Open Word, Excel and PowerPoint files on any device, point at a place, say what should change, and keep or undo it. Everything else in the file stays.',
        ogTitle: 'Point at a cell, say it, and keep or undo the change',
        ogDescription:
            'Word, Excel and PowerPoint files changed by pointing, with old and new in place and every earlier version kept.',
        data: officeFilesData,
    },
    {
        slug: 'built-as-designed',
        title: 'Built as designed — the agent checks its own build | Happier',
        description:
            'Say “build this” and the agent brings back a picture of the running app beside your design. It repairs what you would notice and asks you the rest.',
        ogTitle: '“It’s built!” And it looks like it',
        ogDescription:
            'Websites, phone apps and desktop apps held up against their design: repaired, looked at again, and every version kept beside what it answered.',
        data: builtAsDesignedData,
    },
    {
        slug: 'ab-testing',
        title: 'A/B testing — try two versions with real visitors | Happier',
        description:
            'Ask agents for two versions of a page, show each to a share of your visitors, read the result without fooling yourself, and keep the better one.',
        ogTitle: 'Try two versions with real visitors and keep the better one',
        ogDescription:
            'Shares, groups and dates, how many visitors it takes, Stop at any time, and the winner in your code.',
        data: abTestingData,
    },
    {
        slug: 'feature-flags',
        title: 'Feature flags & live changes — no release needed | Happier',
        description:
            'Change a live page by pressing on it, put a feature behind a switch, show it to some people, then to everybody, and take it back at once.',
        ogTitle: 'Change your live site without a release',
        ogDescription:
            'Press the page and change it, first for you, then for ten in a hundred, then for everybody.',
        data: featureFlagsData,
    },
    {
        slug: 'parallel-agents',
        title: 'Parallel agents — one folder, worktrees, sandboxes | Happier',
        description:
            'Run many coding agents at once: in one folder, a Git worktree each or a sandbox each. Tests and builds run on your other computers.',
        ogTitle: 'Ten agents at work. Not a sound from your laptop',
        ogDescription:
            'Choose how your agents share the code, and send tests, typechecks and builds to computers that have room for them.',
        data: parallelAgentsData,
    },
    {
        slug: 'tell-me-when',
        title: 'Tell me when — alerts on any number or list | Happier',
        description:
            'Say it in one sentence: tell me when fewer than 25 people sign up in a week. See what it would have told you, and choose what happens then.',
        ogTitle: 'Tell me when a number drops or a message waits',
        ogDescription:
            'One sentence, a look back at what it would have told you, and an agent that looks into it.',
        data: tellMeWhenData,
    },
    {
        slug: 'goals',
        title: 'Goals and hill climbs — measurably better | Happier',
        description:
            'Ask for twice as fast. Agents hill climb to your goal: they try, measure, keep what helps and check that nothing broke, until you’re satisfied.',
        ogTitle: 'Don’t ask for better. Ask for twice as fast.',
        ogDescription:
            'Goals with real numbers, hill climbs overnight, and your limits on tries, money and time.',
        data: goalsData,
    },
    {
        slug: 'tasks',
        title: 'Plans and tasks — a big job on one page | Happier',
        description:
            'See a big plan as one picture, start what can start, give a task to an agent or a person, and take over a changed plan while the work goes on.',
        ogTitle: 'See a big plan at a glance and start what can start',
        ogDescription:
            'Phases, boards and flow for one plan, with your GitHub and Linear issues in it.',
        data: tasksData,
    },
    {
        slug: 'ci-releases',
        title: 'CI and releases — GitHub Actions & release notes | Happier',
        description:
            'Follow GitHub Actions runs beside your sessions, hand a failed job to an agent, rerun only what failed, and publish the release, from your phone too.',
        ogTitle: 'GitHub Actions and releases, beside your agents',
        ogDescription:
            'Runs, logs and artifacts in one place, a red job handed to an agent, and release notes from what shipped.',
        data: ciReleasesData,
    },
    {
        slug: 'projects',
        title: 'Projects and worktrees — all of it in one place | Happier',
        description:
            'One place for a piece of work: code, agent sessions, dev servers, deployments and decisions, on all your computers. With a worktree for every agent.',
        ogTitle: 'A project is more than its code',
        ogDescription:
            'Its conversations, what runs, what is live and what you decided, in one place. Look around without starting an agent.',
        data: projectsData,
    },
    {
        slug: 'little-things',
        title: 'Little things — skies, pets, sounds and more | Happier',
        description:
            'Choose a sky behind your work, an app icon, a pet and a sound, watch your agents noodle and percolate, and hide private names while you show your screen.',
        ogTitle: 'The small pleasures of working in Happier',
        ogDescription:
            'Backdrops, pets, sounds, working words and shortcuts that make the day nicer.',
        data: littleThingsData,
    },
    {
        slug: 'databases',
        title: 'Databases — a database client for dev & production | Happier',
        description:
            'Database Workbench for PostgreSQL 14–18, MySQL 8.0/8.4 and SQLite on laptops, servers, Neon, Supabase and Railway, with Team access and query insights.',
        ogTitle: 'One database client for dev, production and managed databases',
        ogDescription:
            'Decide which Team editors, Guests and agents can read or change each database, catch slow queries and N+1 loops, and deploy and back up the databases behind your apps.',
        data: databasesData,
    },
    {
        slug: 'monitoring',
        title: 'Monitoring — health checks, alerts & triage | Happier',
        description:
            'Health checks for sites, certificates, ports and jobs, alerts in one Inbox, machine health, and failures handed straight to a coding session.',
        ogTitle: 'Know when production breaks and hand triage straight to an agent',
        ogDescription:
            'Built-in health checks, local OTLP telemetry, and one-click incident investigation.',
        data: monitoringData,
    },
    {
        slug: 'telemetry',
        title: 'Telemetry — OpenTelemetry traces, logs & queries | Happier',
        description:
            'Send OpenTelemetry from dev and production apps to your own collector, inspect traces, logs, queries and Triage exceptions, and run Canary checks.',
        ogTitle: 'See what your app does, in development and in production',
        ogDescription:
            'OpenTelemetry kept on your own machine, request capture while you build, Triage exceptions with Regressed tracking, Canary checks and scheduled deploy comparisons.',
        data: telemetryData,
    },
    {
        slug: 'insights',
        title: 'Insights — product analytics tied to deploys | Happier',
        description:
            'Cookieless pageviews, sources and named funnels per Environment. Open the live release marker to compare equal windows before and after it.',
        ogTitle: 'Product analytics tied to every deploy, on your own Home',
        ogDescription:
            'Cookieless pageviews and events, live traffic, click-to-filter breakdowns and named funnels. Compare the live release on demand and ask an agent to investigate a drop.',
        data: insightsData,
    },
    {
        slug: 'data-views',
        title: 'Shared data — one number everyone can trust | Happier',
        description:
            'Check a number once, from SQL or a product chart. Boards, alerts, Monday reports and your coding agents all read that same verified version.',
        ogTitle: 'One number everyone can trust, and an agent can explain',
        ogDescription:
            'Verify a query or a product chart once. Put it on a board, ask an agent why it moved, try an alert on last month, and send it every Monday.',
        data: dataViewsData,
    },
    {
        slug: 'growth',
        title: 'Growth — SEO checks after deploys, approved posts | Happier',
        description:
            'Crawl your site after supported deploys, line Search Console history up with releases, and publish agent-drafted posts only after you approve them.',
        ogTitle: 'Catch SEO regressions after deploys and publish with approval',
        ogDescription:
            'Compare post-deploy crawls, see Search Console history with deploy markers, and review draft fixes and social posts from your agent.',
        data: growthData,
    },
    {
        slug: 'self-hosting',
        title: 'Self-hosting & Home — one server to Kubernetes | Happier',
        description:
            'Run the Happier relay with one command on your laptop, a single VPS, Docker Compose, or Kubernetes—100% under your control.',
        ogTitle: 'Self-host Happier from a one-command Home server to Kubernetes',
        ogDescription:
            'Relay and full stack with zero feature paywalls, E2EE by default, and Postgres or SQLite storage.',
        data: selfHostingData,
    },
    {
        slug: 'cli-sdk',
        title: 'CLI, API, External MCP & SDK — Automate Happier',
        description:
            'Drive Happier from your terminal, scripts, CI, or editor with the CLI, External MCP server, TypeScript SDK, and scoped API keys.',
        ogTitle: 'CLI, API, External MCP & SDK for Happier',
        ogDescription:
            'Run sessions, spawn cross-engine subagents, and trigger workflows from scripts, CI, or any MCP-enabled editor.',
        data: cliSdkData,
    },
    {
        slug: 'profiles',
        title: 'Public Profiles & Activity Cards — Happier',
        description:
            'Share an opt-in developer profile with your coding activity, agent mix, and README badges while keeping private repos and transcripts off.',
        ogTitle: 'Public Profiles & Live Activity Cards in Happier',
        ogDescription:
            'Opt-in public developer profiles drawn with your Usage charts: activity, agent mix, a README card and badges, with privacy controls.',
        data: profilesData,
    },
    {
        slug: 'extensibility',
        title: 'Extensibility — Plugin SDK & UI Surfaces | Happier',
        description:
            'Extend every surface of Happier with custom agents, UI pages, board widgets, bot templates, skills, MCP servers, and 50+ contribution families.',
        ogTitle: 'Build & Extend Happier — Plugin SDK, Agents & UI Surfaces',
        ogDescription:
            'Explore every extensible UI surface and contribution family in Happier, from a 10-line Skill to full signed plugins.',
        data: extensibilityData,
    },
    {
        slug: 'sessions',
        title: 'Sessions — Queue, Steer, Fork & Navigate | Happier',
        description:
            'Queue or steer while agents work, fork any turn to test another path, navigate long transcripts with pins, and organize work with spaces and tags.',
        ogTitle: 'Happier Sessions — Queue, Steer, Fork & Navigate',
        ogDescription:
            'Everyday session superpowers: pending queues, live steering, branching forks, transcript navigation, tool detail levels, and spaces.',
        data: sessionsData,
    },
    {
        slug: 'decisions',
        title: 'Agent Inbox for questions and approvals · Happier',
        description:
            'Review the questions and approvals that need you, answer the ones you choose, and see which agents get moving again.',
        ogTitle: 'See what’s blocking your agents',
        ogDescription:
            'See what waits and why, ask for a second opinion, and answer the requests you choose by typing or speaking.',
        data: decisionsData,
    },
    {
        slug: 'actions',
        title: 'Actions, Approvals & Keyboard Shortcuts | Happier',
        description:
            'Explore every Action in Happier with live inputs, shareable Approval Profiles, automations, and keyboard-first Hold-Cmd shortcuts.',
        ogTitle: 'Happier Actions, Approval Profiles & Keyboard Shortcuts',
        ogDescription:
            'Searchable Action catalog, team Approval Profiles, and keyboard-first Hold-Cmd shortcuts across desktop, web, CLI, and MCP.',
        data: actionsData,
    },
    {
        slug: 'design',
        title: 'Design interfaces with your brand rules | Happier',
        description:
            'Compare responsive layouts with your agents, then hand the chosen layout and design system to a coding session.',
        ogTitle: 'Design interfaces with your agents using your brand rules',
        ogDescription:
            'One canvas beside your sessions or in Studio, linked desktop and phone previews, variants you can mix, and team reviews where agents propose and people decide.',
        data: designData,
    },
    {
        slug: 'always-on',
        title: 'Always-On — automations that run while you sleep | Happier',
        description:
            'Keep webhooks, chat channels, schedules and server monitors answering around the clock, on your own always-on machine or with Happier Cloud.',
        ogTitle: 'Automations and chat channels that answer while your laptop sleeps',
        ogDescription:
            'Messages and triggers wake a machine or sandbox on your own cloud account, monitors run from outside your servers, and you choose each secret the listener may read.',
        data: alwaysOnData,
    },
];

export type R11RouteDef = {
    path: string;
    locales: readonly ['en'];
    title: string;
    description: string;
    ogTitle: string;
    ogDescription: string;
    ogImage: string;
    ogImageAlt: string;
    jsonLd: ReadonlyArray<Record<string, unknown>>;
    render: () => ReactElement;
};

export const R11_FEATURE_ROUTES: R11RouteDef[] = NEW_FEATURES.map((f) => {
    const path = `/features/${f.slug}`;
    return {
        path,
        locales: ['en'] as const,
        title: f.title,
        description: f.description,
        ogTitle: f.ogTitle,
        ogDescription: f.ogDescription,
        ...featurePreview(path),
        jsonLd: [
            {
                '@context': 'https://schema.org',
                '@type': 'WebPage',
                '@id': `${SITE}${path}#webpage`,
                url: `${SITE}${path}`,
                name: f.ogTitle,
                isPartOf: { '@id': `${SITE}/#site` },
                about: { '@id': `${SITE}/#app` },
                inLanguage: 'en',
            },
        ],
        render: () => <EditorialFeaturePage slug={f.slug} data={f.data} />,
    };
});
