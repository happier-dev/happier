// Deployments (with Self-hosted apps), as a living diagram (R10-ROLLOUT-3). Research: lanes/features-c-ship-operate.md § 1 and
// § 3. Truth notes: Deploy an app starts from a description (Auto mode suggests starter, target and database), a repo, a catalog
// app, an image or Compose; the code is built in a steerable Session that runs and checks a preview; publishing, creating and
// binding secrets are Actions whose approval is the person's own setting (Settings → Actions: Ask first or Allowed), so the agent
// proceeds or asks before Production; each Environment keeps its history, logs and rollback; PR previews per eligible PR.
// Story: servers-deploy/publish s1 + s3 (Rye & Co., owner-decided flows); other frames: journey-deploy-1115 and
// servers-deploy/deployments d2/d5, s8 Add an app. All logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/deployments/';
const wide = (name, crop, spot, label) => ({ src: LAB + name, w: 1440, h: 940, crop, spot, label, lab: true });

// The narrow board shows chipN when set; a later chip without its own chipN would keep the old one, so clear it.

const D = {
  kind: 'journey',
  title: 'From an idea to a preview to&nbsp;production.',
  lede: 'Describe an app or bring a repo. An agent builds it and checks a preview, ships it to the target you chose, and asks first wherever you told it to. Every Environment shows exactly what went live.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How an idea goes live',
    note: 'Five steps, about thirty seconds. Pick a step, or choose what happens before Production.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 520 },
    modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Ask me first' }],
    modeLabel: 'Before it ships to Production',
    actors: {
      you: { fig: 'person:you@happier', size: 64, sizeN: 38, at: [100, 140], atN: [50, 60], label: 'You', sub: 'any device' },
      idea: { fig: 'icon:chat', size: 54, sizeN: 32, at: [100, 455], atN: [50, 250], label: 'Describe your app', labelN: 'Describe', sub: 'or bring a repo', subN: 'or a repo' },
      agent: { fig: 'mark:claude', size: 68, sizeN: 40, at: [380, 300], atN: [180, 160], label: 'Claude Code', sub: 'a session on MacBook Pro', subN: 'on MacBook Pro' },
      preview: { fig: 'icon:browser', size: 56, sizeN: 34, at: [660, 105], atN: [310, 60], label: 'Preview', sub: 'localhost:3000 · PR previews', subN: 'checked first' },
      prod: { fig: 'icon:rocket', size: 62, sizeN: 36, at: [900, 300], atN: [300, 330], label: 'Production', sub: 'rye-orders.vercel.app', subN: 'on Vercel' },
      history: { fig: 'icon:clock', size: 52, sizeN: 32, at: [660, 500], atN: [175, 440], label: 'History', sub: 'deploys, logs, rollback', subN: 'logs, rollback', from: 4 },
    },
    links: {
      lyi: { a: 'you', b: 'idea' },
      lidea: { a: 'idea', b: 'agent', bend: -0.05 },
      lya: { a: 'you', b: 'agent', bend: 0.08 },
      lprev: { a: 'agent', b: 'preview', bend: -0.05 },
      lpy: { a: 'preview', b: 'you', bend: 0.08, bendN: -0.1 },
      lprod: { a: 'agent', b: 'prod' },
      lhist: { a: 'prod', b: 'history', bend: -0.08 },
    },
    steps: [
      { id: 'describe', label: 'Describe', icon: 'chat', title: 'Describe it, or bring a repo',
        say: 'Say what you want in a few sentences. Auto mode asks if something is unclear and suggests a starter, where it runs and a database; nothing is created until you review it.',
        focus: ['you', 'idea', 'agent'],
        flows: [{ link: 'lyi', dir: 1, kind: 'talk', at: 0.2, label: 'an order page' }, { link: 'lidea', dir: 1, kind: 'job', at: 1.5, label: 'a setup', shift: -0.25 }],
        states: [{ at: 1.3, actor: 'idea', set: { chip: 'Online store starter', chipN: 'Starter' } }],
        shot: { lab: 'deployments/newapp-describe', size: [2880, 1880], crop: '1150,420,1280,920', alt: 'Describe your app: an order page for the Rye & Co. bakery, named Rye & Co. orders, code in a private repository, built by Claude on a MacBook Pro.' },
        cap: 'A few sentences, the repo it lives in, and who builds it.' },
      { id: 'build', label: 'Build', icon: 'agent', title: 'It builds in a session',
        say: 'Claude Code writes the code in a session on your Machine and runs it. You can watch and steer from any device, and it keeps going if you don’t.',
        focus: ['agent', 'preview'],
        flows: [{ link: 'lprev', dir: 1, kind: 'job', at: 0.3, dur: 1.4, label: 'pnpm dev', shift: -0.25 }, { link: 'lprev', dir: 1, kind: 'fix', at: 2.0 }],
        states: [{ at: 0, actor: 'idea', set: { chip: '' } }, { at: 0.3, actor: 'agent', set: { chip: 'Building' } }, { at: 2.8, actor: 'preview', set: { chip: 'Running' } }],
        shot: { lab: 'deployments/newapp-building', size: [2880, 1880], crop: '730,900,1280,700', alt: 'The agent’s reply: built on the Online store starter, with the files it edited and created and pnpm dev ready on localhost:3000.' },
        cap: 'The starter it chose, the files it wrote, the app running.' },
      { id: 'preview', label: 'Preview', icon: 'browser', title: 'It checks a preview first',
        say: 'Before anything ships it opens the preview and tries it, then sends you the address. Every pull request can get its own preview, removed when it closes.',
        focus: ['agent', 'preview', 'you'],
        flows: [{ link: 'lprev', dir: 1, kind: 'probe', at: 0.2, dur: 1.2, label: 'tries it', shift: -0.25 }, { link: 'lprev', dir: -1, kind: 'ok', at: 1.5 }, { link: 'lpy', dir: 1, kind: 'talk', at: 2.4, label: 'the address' }],
        states: [{ at: 2.0, actor: 'preview', set: { chip: 'Healthy', tone: 'ok' } }, { at: 2.0, actor: 'agent', set: { chip: 'Checked' } }, { at: 3.4, actor: 'you', set: { chip: 'Notified' } }],
        shot: { lab: 'deployments/d5d-pr', size: [2880, 1880], crop: '1160,220,1460,880', alt: 'A pull request with its own preview: pr-142.preview.happier.dev, health check passing, redeployed on every push and removed when #142 closes.' },
        cap: 'A pull request with its own preview and health.' },
      { id: 'ship', label: 'Production', icon: 'rocket', title: 'It ships, as you allowed',
        say: 'You allowed agents to publish this Project in Settings → Actions, so it publishes main to Production on Vercel and tells you what went live.',
        focus: ['agent', 'prod', 'you'],
        flows: [{ link: 'lprod', dir: 1, kind: 'job', at: 0.3, dur: 1.4, label: 'main · 4c1e9a2' }, { link: 'lya', dir: -1, kind: 'talk', at: 2.6, label: 'it is live' }],
        states: [{ at: 0, actor: 'you', set: { chip: '' } }, { at: 0.4, actor: 'prod', set: { chip: 'Deploying' } }, { at: 2.0, actor: 'prod', set: { chip: 'Live', tone: 'ok' } }, { at: 3.4, actor: 'you', set: { chip: 'Read later' } }],
        shot: { lab: 'deployments/agent-live', size: [2880, 1880], crop: '1030,240,1420,1160', alt: 'Put the order page online: Vercel project created, two saved secrets used without sharing their values, main published, and the live page at rye-orders.vercel.app.' },
        cap: 'What it created, which secrets it used, and the live address.',
        ask: {
          title: 'It asks before Production, as you set',
          say: 'Production asks first: the card shows the code, the target, the secret names and the address. Allow once on your phone and it publishes.',
          flows: [
            { link: 'lya', dir: -1, kind: 'alert', at: 0.3, label: 'publish main?', side: -1 },
            { link: 'lya', dir: 1, kind: 'ok', at: 1.9, label: 'Allow once', shift: 0.16 },
            { link: 'lprod', dir: 1, kind: 'job', at: 2.8, dur: 1.3 },
          ],
          states: [
            { at: 1.2, actor: 'you', set: { chip: 'Allow?', tone: 'need' } }, { at: 2.3, actor: 'you', set: { chip: 'Allowed', tone: '' } },
            { at: 3.0, actor: 'prod', set: { chip: 'Deploying' } }, { at: 4.3, actor: 'prod', set: { chip: 'Live', tone: 'ok' } },
          ],
          shot: { lab: 'deployments/agent-deploy', size: [2880, 1880], crop: '1030,960,1430,580', alt: 'Publish main to Production: commit 4c1e9a2 to rye-orders on Vercel, two secrets by name only, the address and no downtime, with Deny and Allow once. Agents ask before publishing, a setting in Actions.' },
          cap: 'The ask, with everything that will change. “Agents ask before publishing” is your setting.',
        } },
      { id: 'history', label: 'History', icon: 'clock', title: 'See exactly what went live',
        say: 'Every Environment keeps each deploy with its commit, who started it and its logs. When a release goes wrong, roll back to any kept version from the same place.',
        focus: ['prod', 'history'],
        flows: [{ link: 'lhist', dir: 1, kind: 'evidence', at: 0.2, label: 'every deploy' }, { link: 'lhist', dir: -1, kind: 'fix', at: 1.9 }],
        states: [{ at: 1.2, actor: 'history', set: { chip: '6 kept' } }],
        shot: { lab: 'deployments/d2d-history', size: [2880, 1880], crop: '1400,280,1320,940', alt: 'Production API history: six deploys this week and earlier, one whose health check failed and was rolled back to #36.' },
        cap: 'Every deploy, who started it, and the one that was rolled back.' },
    ],
  },
  recap: 'In one breath: describe an app or bring a repo, and an agent builds it, checks a preview and ships it. <span>It publishes on its own where you allowed it, asks first where you said so, and every Environment keeps what went live.</span>',

  /* Act 2 · watch it happen once */
  story: {
    kicker: 'One app, from an idea to production',
    title: 'Rye & Co., online by 10:55',
    note: 'The bakery and its orders are made up. Every screen is the app’s own design. In this story Production is set to ask first.',
    beats: [
      { time: '10:02', station: 'Describe', title: 'You describe it.',
        line: 'An order page for a bakery: pick bread for tomorrow morning, pay online, get an email. You check the name, the repo and who builds it.',
        desk: wide('newapp-describe', [575, 100, 640, 780], [600, 320, 590, 130], 'Your words'), phone: null },
      { time: '10:20', station: 'Build', title: 'It builds and checks a preview.',
        line: 'Claude builds it on the Online store starter, runs it and opens the preview: today’s bread, a pickup time and card payment.',
        desk: wide('newapp-building', [370, 50, 1030, 770], [1010, 100, 380, 310], 'The preview, running'), phone: null },
      { time: '10:52', station: 'Ask', title: 'It asks before Production.',
        line: 'The card lists the commit, the Vercel project, two secrets by name and the address. You press Allow once.',
        desk: wide('agent-deploy', [515, 470, 720, 320], [520, 545, 704, 225], 'Your say, as you set it'), phone: null },
      { time: '10:55', station: 'Live', title: 'It is live.',
        line: 'rye-orders.vercel.app takes orders. The session keeps what it created, which secrets it used and what it published.',
        desk: wide('agent-live', [515, 115, 710, 590], [520, 650, 700, 50], 'Live, on Vercel'), phone: null },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'Where it runs, where it starts, and what happens before Production.',
    lead: 'where',
    questions: [
      { key: 'where', q: 'Where should it run?', fact: 'Runs on', options: [
        { id: 'vercel', label: 'Vercel', value: 'Vercel', icon: 'cloud', name: 'Production on Vercel', state: 'Live', line: 'rye-orders.vercel.app, every deploy kept' },
        { id: 'cf', label: 'Cloudflare', value: 'Cloudflare', icon: 'cloud', name: 'Production on Cloudflare', state: 'Live', line: 'Workers or Pages, linked from Happier' },
        { id: 'railway', label: 'Railway', value: 'Railway', icon: 'cloud', name: 'Production on Railway', state: 'Live', line: 'a new service that follows the branch you pick' },
        { id: 'own', label: 'My own server', value: 'vps-2', icon: 'server', name: 'Production on vps-2', state: 'Live', line: 'a Compose app with its own health and rollback' },
      ] },
      { key: 'from', q: 'Start from', fact: 'From', options: [
        { id: 'describe', label: 'A description', value: 'Auto mode', icon: 'chat' },
        { id: 'repo', label: 'A repo', value: 'Your repository', icon: 'branch' },
        { id: 'catalog', label: 'A catalog app', value: 'The app catalog', icon: 'apps' },
        { id: 'compose', label: 'An image or Compose', value: 'Image or Compose', icon: 'cube' },
      ] },
      { key: 'prod', q: 'Before Production?', fact: 'Production', options: [
        { id: 'auto', label: 'Ship on its own', value: 'Agents may publish', icon: 'rocket', mode: 'auto', say: 'An agent publishes as your Actions settings allow and tells you what went live.' },
        { id: 'ask', label: 'Ask me first', value: 'Asks first', icon: 'bell', mode: 'ask', say: 'It waits for your Allow once before anything reaches Production.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your app', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything in a deployment',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Start', items: [
        { t: 'Start from anything', d: 'A repo, a starter, a catalog app, a Docker image or Compose.', icon: 'apps', lights: ['idea', 'agent'] },
        { t: 'Describe your app', d: 'Answer a question or two and get a starter, target and database that fit.', icon: 'chat', lights: ['you', 'idea'] },
        { t: 'Preview first', d: 'The agent builds and checks a preview before you choose Production.', icon: 'browser', lights: ['agent', 'preview'] },
        { t: 'PR previews', d: 'A URL and health for every eligible pull request, cleaned up after close.', icon: 'branch', lights: ['preview'] },
      ] },
      { title: 'Ship', items: [
        { t: 'Vercel and Cloudflare', d: 'Sign in, link a project and deploy to Vercel, Workers or Pages.', icon: 'cloud', lights: ['agent', 'prod'] },
        { t: 'Railway', d: 'New services follow a branch; an explicit deploy ships the reviewed commit.', icon: 'cloud', lights: ['prod'] },
        { t: 'Your own server', d: 'A Compose app on a Machine you control, with its own history.', icon: 'server', lights: ['prod'] },
        { t: 'Your approvals', d: 'Decide which Actions an agent may take alone, such as publishing to Production.', icon: 'lock', lights: ['you', 'agent', 'prod'] },
        { t: 'Domains and variables', d: 'Add a domain and bind variables or Saved Secrets per Environment.', icon: 'key', lights: ['prod'] },
      ] },
      { title: 'Operate', items: [
        { t: 'Logs and rollback', d: 'Open any deployment, read its logs, roll back to a kept version.', icon: 'clock', lights: ['prod', 'history'] },
        { t: 'Fleets', d: 'One Environment across several Machines, with health tracked on each.', icon: 'machines', lights: ['prod', 'history'] },
      ] },
      { title: 'Self-hosted apps', proof: { pic: { lab: 'deployments/addapp-catalog', size: [2880, 1880], crop: '830,190,1930,1050', alt: 'Add an app: Happier picks such as Uptime Kuma, Plausible Analytics, n8n and Postgres 17, then the community catalog with Listmonk, Vaultwarden, Gitea and Metabase.' } }, items: [
        { t: 'From the catalog', d: 'Pick a self-hostable app and the server it runs on; it becomes an Environment like any other.', icon: 'apps', lights: ['prod', 'history'] },
        { t: 'Or bring your own', d: 'Paste a Compose file or run an image when the catalog does not list it.', icon: 'file', lights: ['idea', 'prod'] },
        { t: 'Know before it runs', d: 'Inputs, resources, secret references and first-visit admin setup, up front.', icon: 'check', lights: ['you'] },
        { t: 'Fix it in place', d: 'If the domain step fails, the app stays up and you repair the address from its Environment.', icon: 'review', lights: ['prod'] },
      ] },
    ],
  },
  works: {
    title: 'Deploys to',
    lede: 'The platforms you already use, or a server of your own.',
    center: 'prod',
    items: [{ icon: 'cloud', label: 'Vercel' }, { icon: 'cloud', label: 'Cloudflare' }, { icon: 'cloud', label: 'Railway' }, { icon: 'server', label: 'Your own server' }, { icon: 'cube', label: 'Docker image' }, { icon: 'file', label: 'Compose' }],
  },
  cta: {
    title: 'Ship something&nbsp;today.',
    text: 'Install Happier, open a Project and choose Deploy an app. Describe it or point at a repo, and your first preview is on its way.',
    gather: ['you', 'idea', 'agent', 'preview', 'prod'],
  },
};
export default D;
