// Servers, as a living diagram (R10-ROLLOUT-3). Research: lanes/features-c-ship-operate.md § 2 (Production server management)
// merged with lanes/features-b-machines-infra.md § 3 (Server and machine management).
// Vocabulary: a Recipe configures part of a Machine; Machine Setup applies recipes; a Machine preset combines creation and setup;
// a deployment template is a catalog app; Guard acts on memory pressure or idle work. Never "machine template" for all three.
// Truth notes: an agent can create a server under a connected cloud account (managed creation Action) and apply Machine setup;
// each Action is Ask first or Allowed per Machine (Settings → Actions), so the agent proceeds or asks; services show health and
// native logs with Start, Stop and Restart; Guard, Storage and fleet Updates. Organization policy links to enterprise.html.
// Lab frames: servers-deploy/machine (★ variants), logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/servers/';
const pic = (name, w, h, crop, spot, label) => ({ src: LAB + name, w, h, crop, spot, label, lab: true });

// The narrow board shows chipN when set; a later chip without its own chipN would keep the old one, so clear it.

const D = {
  kind: 'journey',
  title: 'From a blank VPS to a server that looks after&nbsp;itself.',
  lede: 'Ask an agent for a server or connect one you have over SSH. It gets a reviewed setup, you see what runs on it, and updates, cleanup and restarts happen on their own wherever you allowed them.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How a server comes to life',
    note: 'Five steps, about thirty seconds. Pick a step, or choose what an agent may change on its own.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 520 },
    modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Ask me first' }],
    modeLabel: 'When an agent changes shop-prod',
    actors: {
      you: { fig: 'person:you@happier', size: 62, sizeN: 36, at: [100, 135], atN: [48, 250], label: 'You', sub: 'any device' },
      agent: { fig: 'mark:claude', size: 62, sizeN: 36, at: [100, 450], atN: [48, 55], label: 'Claude Code', sub: 'a session on maya-mbp', subN: 'maya-mbp' },
      hz: { fig: 'icon:cloud', size: 52, sizeN: 30, at: [400, 80], atN: [180, 55], label: 'Hetzner', sub: 'your cloud account', subN: 'your account' },
      server: { fig: 'icon:server', size: 78, sizeN: 44, at: [440, 330], atN: [180, 240], label: 'shop-prod', sub: 'CX32 · Ubuntu 24.04', subN: 'CX32' },
      preset: { fig: 'icon:plan', size: 50, sizeN: 30, at: [420, 545], atN: [60, 430], label: 'Secure web host', labelN: 'Preset', sub: 'preset · 5 recipes', subN: '5 recipes', from: 1 },
      svc: { fig: 'icon:apps', size: 52, sizeN: 30, at: [780, 105], atN: [310, 120], label: 'web · worker · db', labelN: 'Services', sub: 'Services', subN: 'web · db', from: 2 },
      guard: { fig: 'icon:gauge', size: 52, sizeN: 30, at: [880, 330], atN: [310, 280], label: 'Vitals and Guard', labelN: 'Guard', sub: 'CPU, memory, disk', subN: 'vitals', from: 2 },
      upd: { fig: 'icon:clock', size: 50, sizeN: 30, at: [780, 545], atN: [300, 440], label: 'Updates', sub: 'security updates on', subN: 'on', from: 1 },
    },
    links: {
      lya: { a: 'you', b: 'agent', bend: 0.06 },
      lah: { a: 'agent', b: 'hz', bend: -0.1, bendN: 0 },
      lhs: { a: 'hz', b: 'server' },
      lag: { a: 'agent', b: 'server', bend: 0.06 },
      lys: { a: 'you', b: 'server', bend: -0.06 },
      lpre: { a: 'preset', b: 'server', bend: 0.04 },
      lsvc: { a: 'server', b: 'svc', bend: -0.06 },
      lguard: { a: 'server', b: 'guard' },
      lupd: { a: 'server', b: 'upd', bend: 0.06 },
    },
    steps: [
      { id: 'create', label: 'Create', icon: 'cloud', title: 'A new server, in one sentence',
        say: 'Ask for “a Hetzner server for the shop, set up like the old one”. You allowed agents to create servers, so Claude picks the smallest size that fits, creates shop-prod under your account and connects it to your Home.',
        focus: ['you', 'agent', 'hz', 'server'],
        flows: [
          { link: 'lya', dir: 1, kind: 'talk', at: 0.2, label: 'a server for the shop', shift: -0.25 },
          { link: 'lah', dir: 1, kind: 'job', at: 1.5 },
          { link: 'lhs', dir: 1, kind: 'job', at: 2.6 },
        ],
        states: [{ at: 1.4, actor: 'agent', set: { chip: 'Working' } }, { at: 3.6, actor: 'server', set: { chip: 'Online', tone: 'ok' } }],
        shot: { lab: 'servers/add-ready-ok', size: [2880, 1880], crop: '960,140,1660,1140', alt: 'vps-1 is ready: added in 1 min 12 s, Happier runs as its own user, and next steps to secure it, watch a service or start a session.' },
        cap: 'A new server, ready, with what to do next.',
        ask: {
          title: 'It asks before it creates one',
          say: 'Creating a server asks first: the card shows the size, the place, the setup and €7.49 a month, and nothing is created until you press Create. A VPS you already have connects over SSH.',
          flows: [
            { link: 'lya', dir: 1, kind: 'talk', at: 0.2 },
            { link: 'lya', dir: -1, kind: 'alert', at: 1.4, label: 'create shop-prod?', side: -1, shift: 0.2 },
            { link: 'lya', dir: 1, kind: 'ok', at: 2.8, label: 'Create', shift: -0.25 },
            { link: 'lah', dir: 1, kind: 'job', at: 3.6 }, { link: 'lhs', dir: 1, kind: 'job', at: 4.4 },
          ],
          states: [
            { at: 2.0, actor: 'you', set: { chip: 'Create?', tone: 'need' } }, { at: 3.2, actor: 'you', set: { chip: 'Created', tone: '' } },
            { at: 5.4, actor: 'server', set: { chip: 'Online', tone: 'ok' } },
          ],
          shot: { lab: 'servers/add-createAgent', size: [2880, 1880], crop: '1030,320,1440,1240', alt: 'Claude wants to create shop-prod on Hetzner: CX32, 4 vCPU, 8 GB, €7.49 a month, Falkenstein, the Secure web host setup, with Deny and Create.' },
          cap: 'The ask: size, place, setup and price. “Creating a server asks first” is your setting.',
        } },
      { id: 'setup', label: 'Setup', icon: 'check', title: 'Set up from a preset',
        say: 'shop-prod gets the Secure web host preset: SSH hardening, a firewall, automatic security updates and Docker. Applying it is allowed here, so it runs and lists every change it made.',
        focus: ['preset', 'server', 'upd'],
        flows: [{ link: 'lpre', dir: 1, kind: 'job', at: 0.3, label: 'five recipes' }, { link: 'lupd', dir: 1, kind: 'fix', at: 1.9 }],
        states: [{ at: 0, actor: 'you', set: { chip: '' } }, { at: 1.5, actor: 'server', set: { chip: 'Set up', tone: 'ok' } }, { at: 2.6, actor: 'upd', set: { chip: 'On' } }],
        shot: { lab: 'servers/setup-review-ok', size: [2880, 3162], crop: '780,370,1620,1000', alt: 'Apply Secure web host to vps-1: 3 packages, 3 files, a firewall for ports 22, 80 and 443; SSH hardening, firewall and Docker checked, automatic updates already in place, Caddy left out.' },
        cap: 'Every change before it runs, and what was left out and why.',
        ask: {
          say: 'Applying setup asks first: you read every change, including the ports it closes and the commands it runs, then apply it.',
          flows: [{ link: 'lys', dir: -1, kind: 'alert', at: 0.2, label: 'apply?' }, { link: 'lys', dir: 1, kind: 'ok', at: 1.6, shift: 0.25 }, { link: 'lpre', dir: 1, kind: 'job', at: 2.4 }, { link: 'lupd', dir: 1, kind: 'fix', at: 3.6 }],
          states: [{ at: 1.0, actor: 'you', set: { chip: 'Review', tone: 'need' } }, { at: 2.0, actor: 'you', set: { chip: 'Applied', tone: '' } }, { at: 3.4, actor: 'server', set: { chip: 'Set up', tone: 'ok' } }, { at: 4.2, actor: 'upd', set: { chip: 'On' } }],
        } },
      { id: 'watch', label: 'Watch', icon: 'pulse', title: 'See what runs on it',
        say: 'Services lists what Happier deployed and what was already there. Vitals show CPU, memory and disk with what is using them, and Storage shows what fills the disk and what can go.',
        focus: ['server', 'svc', 'guard'],
        flows: [{ link: 'lsvc', dir: 1, kind: 'probe', at: 0.2 }, { link: 'lsvc', dir: -1, kind: 'ok', at: 1.0 }, { link: 'lguard', dir: -1, kind: 'evidence', at: 1.4, label: 'vitals' }],
        states: [{ at: 1.6, actor: 'svc', set: { chip: 'Healthy', tone: 'ok' } }, { at: 2.4, actor: 'guard', set: { chip: '19 GB free', chipN: '19 GB' } }],
        shot: { lab: 'servers/storage-over-ok', size: [2880, 2182], crop: '740,270,1680,1050', alt: 'Storage on shop-prod: 19 GB free of 80; Docker images, volumes, deployments and Happier, with 11.3 GB that can go.' },
        cap: 'What fills the disk, and what can safely go.' },
      { id: 'trouble', label: 'Trouble', icon: 'issue', title: 'A service stops answering',
        say: 'web fails its health check; the logs beside it show the database refused the connection. The Workflow you linked to that failure hands it to an agent, and restarts are allowed on shop-prod, so it restarts web.',
        focus: ['svc', 'server', 'agent', 'you'],
        flows: [
          { link: 'lsvc', dir: -1, kind: 'fail', at: 0.2, label: '502' },
          { link: 'lag', dir: -1, kind: 'evidence', at: 1.3,  },
          { link: 'lag', dir: 1, kind: 'fix', at: 2.6, label: 'restart web', shift: -0.05 },
          { link: 'lys', dir: 1, kind: 'talk', at: 3.6, label: 'what it did' },
        ],
        states: [
          { at: 0, actor: 'guard', set: { chip: '' } },
          { at: 0.8, actor: 'svc', set: { chip: 'Unhealthy', tone: 'fail' } },
          { at: 1.8, actor: 'agent', set: { chip: 'Investigating', chipN: 'On it' } },
          { at: 3.4, actor: 'svc', set: { chip: 'Healthy', tone: 'ok' } },
          { at: 4.4, actor: 'you', set: { chip: 'Read later' } },
        ],
        shot: { lab: 'servers/services-bad-ok', size: [2880, 2000], crop: '1770,260,1060,1000', alt: 'web on shop-prod is unhealthy: the health check has failed since 10:38 with 502, with Investigate and Restart, and the logs showing ECONNREFUSED to the database.' },
        cap: 'Health, logs and Restart on one page.',
        ask: {
          title: 'It asks before it restarts',
          say: 'Restarts on shop-prod ask first, as you set. The agent finds the cause in the logs, the ask reaches your phone, and one press restarts web.',
          flows: [
            { link: 'lsvc', dir: -1, kind: 'fail', at: 0.2, label: '502' },
            { link: 'lag', dir: -1, kind: 'evidence', at: 1.2,  },
            { link: 'lya', dir: -1, kind: 'alert', at: 2.3, label: 'restart web?', side: -1, shift: 0.2 },
            { link: 'lya', dir: 1, kind: 'ok', at: 3.6, label: 'allowed', shift: -0.25 },
            { link: 'lag', dir: 1, kind: 'fix', at: 4.4 },
          ],
          states: [
            { at: 0, actor: 'guard', set: { chip: '' } },
            { at: 0.8, actor: 'svc', set: { chip: 'Unhealthy', tone: 'fail' } },
            { at: 1.6, actor: 'agent', set: { chip: 'Investigating', chipN: 'On it' } },
            { at: 2.9, actor: 'you', set: { chip: 'Restart?', tone: 'need' } }, { at: 4.0, actor: 'you', set: { chip: 'Allowed', tone: '' } },
            { at: 5.4, actor: 'svc', set: { chip: 'Healthy', tone: 'ok' } },
          ],
        } },
      { id: 'itself', label: 'Itself', icon: 'lock', title: 'It looks after itself',
        say: 'Security updates install on their own. When memory runs short, Guard stops idle work and says why in Activity. Old images go with their release, and Updates shows what each server took.',
        focus: ['server', 'guard', 'upd'],
        flows: [{ link: 'lguard', dir: 1, kind: 'probe', at: 0.2, label: 'Guard' }, { link: 'lupd', dir: 1, kind: 'fix', at: 1.3, label: 'security updates' }],
        states: [{ at: 0, actor: 'you', set: { chip: '' } }, { at: 0, actor: 'agent', set: { chip: 'Done' } }, { at: 1.2, actor: 'guard', set: { chip: 'Guard on', chipN: 'On' } }, { at: 2.4, actor: 'upd', set: { chip: 'Up to date', chipN: 'Current', tone: 'ok' } }],
        shot: { cap: 'machines-settings.hero', crop: '1450,1060,790,560', alt: 'Guard on a Mac Studio: on, nothing idle to stop, sessions that are working or waiting never touched, and the last cleanup that freed 88.1 MB.' },
        cap: 'Guard, what it would stop, and the last thing it did.' },
    ],
  },
  recap: 'In one breath: an agent creates a server or you connect one, it gets a reviewed setup, and you see what runs on it. <span>Updates, cleanup and restarts happen on their own where you allowed them, and wait for your yes where you did not.</span>',

  /* Act 2 · watch it happen once */
  story: {
    kicker: 'One server, from nothing to the morning after',
    title: 'shop-prod, from one sentence to its first bad morning',
    note: 'The shop and its servers are made up. Every screen is the app’s own design. In this story creating a server asks first.',
    beats: [
      { time: '10:40', station: 'Ask', title: 'You ask for a server.',
        line: '“Make me a Hetzner server for the shop, set up like shop-prod-old.” Claude reads the old setup, prices the sizes, and asks before it creates anything.',
        desk: pic('add-createAgent', 1440, 940, [515, 165, 720, 620], [520, 395, 704, 375], 'Nothing is created until you say'), phone: null },
      { time: '10:44', station: 'Setup', title: 'It shows every change first.',
        line: 'SSH hardening, a firewall and Docker; automatic updates were already in place; Caddy is left out because nginx holds port 443.',
        desk: pic('setup-review-ok', 1440, 1581, [390, 185, 810, 390], [540, 522, 645, 42], 'Left out, and why'), phone: null },
      { time: '10:38', station: 'Trouble', title: 'The next morning, web stops answering.',
        line: 'Docker’s health check fails with 502. The logs beside it show why: the database refused the connection. Restart and Investigate are right there.',
        desk: pic('services-bad-ok', 1440, 1000, [885, 130, 530, 630], [895, 574, 520, 26], 'The line that broke'), phone: null },
      { time: '09:00', station: 'Updates', title: 'Updates, server by server.',
        line: 'Two Machines have a newer Happier. On shop-prod only Happier’s own service restarts; the shop and its database keep running.',
        desk: pic('updates-settings', 1440, 940, [480, 60, 825, 585], [485, 445, 815, 75], 'The shop keeps running'), phone: null },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'Where the server comes from, how it is set up, and what an agent may do alone.',
    lead: 'where',
    questions: [
      { key: 'where', q: 'Where does it come from?', fact: 'Server', options: [
        { id: 'hz', label: 'A new cloud server', value: 'Created on Hetzner', icon: 'cloud', name: 'shop-prod', state: 'Created by Happier', line: 'Hetzner CX32 in Falkenstein, €7.49 a month' },
        { id: 'vps', label: 'A VPS I have', value: 'Over SSH', icon: 'terminal', name: 'vps-1', state: 'Added over SSH', line: 'Happier signs in once to install itself, then stops using SSH' },
        { id: 'box', label: 'A computer here', value: 'This computer', icon: 'machines', name: 'build-01', state: 'Connected', line: 'installed from the computer itself' },
      ] },
      { key: 'setup', q: 'Set it up with', fact: 'Setup', options: [
        { id: 'secure', label: 'Secure web host', value: 'Secure web host', icon: 'lock', say: 'SSH hardening, a firewall, automatic updates and Docker, reviewed first.' },
        { id: 'team', label: 'Our Team preset', value: 'Team preset', icon: 'team', say: 'The setup your Team saved, with creation delegated to you.' },
        { id: 'none', label: 'Nothing yet', value: 'Just Happier', icon: 'server', say: 'Only Happier, as its own user without administrator access.' },
      ] },
      { key: 'agents', q: 'May an agent change it alone?', fact: 'Agents', options: [
        { id: 'auto', label: 'On its own', value: 'Allowed', icon: 'agent', mode: 'auto', say: 'It restarts, sets up and updates on its own, and you read what it did.' },
        { id: 'ask', label: 'Ask me first', value: 'Ask first', icon: 'bell', mode: 'ask', say: 'Every change waits for your yes, with exactly what it will do.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your server', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything on a Machine page',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Set up', items: [
        { t: 'Connect over SSH', d: 'Happier signs in once to install itself, or enroll a server from the CLI.', icon: 'terminal', lights: ['you', 'server'] },
        { t: 'Create one', d: 'A cloud server under your account, by you or by an agent, priced before it exists.', icon: 'cloud', lights: ['agent', 'hz', 'server'] },
        { t: 'Machine Setup', d: 'Recipes such as Docker Engine, Caddy and automatic security updates, reviewed first.', icon: 'check', lights: ['preset', 'server'] },
        { t: 'Machine presets', d: 'Creation plus ordered software, setup and apps; Use, Stop using and Update show their effect.', icon: 'plan', lights: ['preset'] },
        { t: 'Share with a Team', d: 'Members create from a preset through its cloud account, or on an approved pool.', icon: 'team', lights: ['preset', 'hz'] },
      ] },
      { title: 'Run', items: [
        { t: 'Vitals', d: 'Live CPU, memory, disk and network, and what is using them.', icon: 'gauge', lights: ['guard'] },
        { t: 'Services', d: 'Native services beside deployed ones, with Start, Stop and Restart.', icon: 'apps', lights: ['svc'] },
        { t: 'Logs', d: 'Read and follow native service logs, and export the loaded lines.', icon: 'file', lights: ['svc', 'agent'] },
        { t: 'Server access', d: 'Happier-only access, Tailscale, Cloudflare Tunnel or open ports.', icon: 'lock', lights: ['server'] },
        { t: 'Administrator access', d: 'None, ask each time, or preauthorized, and the Machine’s posture.', icon: 'key', lights: ['server', 'agent'] },
      ] },
      { title: 'Keeping it healthy', proof: { pic: { lab: 'servers/approvals-setting', size: [2880, 2006], crop: '960,120,1640,1360', alt: 'Settings → Actions → Apply Machine setup: agents ask first; on shop-prod ask first, on vps-1 allowed.' } }, items: [
        { t: 'Your approvals', d: 'Ask first or Allowed for each Action, and per Machine for agents.', icon: 'bell', lights: ['you', 'agent', 'server'] },
        { t: 'Guard', d: 'Acts on memory pressure or idle work, with the reason in Activity.', icon: 'lock', lights: ['guard'] },
        { t: 'Storage', d: 'See what fills the disk and review cleanup before it goes to Trash.', icon: 'database', lights: ['guard'] },
        { t: 'Fleet updates', d: 'Review OS updates and see the rollout result on each Machine.', icon: 'clock', lights: ['upd'] },
      ] },
      { title: 'For organizations', items: [
        { t: 'Home administration', d: 'People, sign-in, features, data settings and runtime for a Home you run.', icon: 'homes', lights: ['you'] },
        { t: 'Session defaults', d: 'For a Group, Team or Home: model, connected service, permissions and placement.', icon: 'team', lights: ['you'] },
        { t: 'One policy file', d: 'Defaults or locks for managed desktops and CLIs; a locked control says who manages it. <a class="quiet-link" href="enterprise.html">Happier for organizations</a>', icon: 'file', lights: ['you'] },
        { t: 'Plugins and sign-in', d: 'Required, optional and blocked plugins, the Team to sign in to and the sign-in method.', icon: 'apps', lights: ['you'] },
      ] },
    ],
  },
  works: {
    title: 'Reach and run your servers with',
    lede: 'The way in you prefer, and the clouds you already pay for.',
    center: 'server',
    items: [{ icon: 'terminal', label: 'SSH' }, { icon: 'cloud', label: 'Hetzner' }, { icon: 'cloud', label: 'DigitalOcean' }, { icon: 'lock', label: 'Happier-only access' }, { icon: 'cloud', label: 'Tailscale' }, { icon: 'cloud', label: 'Cloudflare Tunnel' }, { icon: 'cube', label: 'Docker' }],
  },
  cta: {
    title: 'Put your server in your&nbsp;pocket.',
    text: 'Install Happier, add a server over SSH or ask an agent for a new one, and its services, logs and updates are on every device you use.',
    gather: ['you', 'agent', 'server', 'svc', 'guard', 'upd'],
  },
};
export default D;
