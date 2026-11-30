// Model providers, as a living diagram (R10-ROLLOUT-3). Research: lanes/features-b-machines-infra.md § 4.
// Vocabulary: an Agent executes, a Provider connection supplies models, a Connected account supplies a subscription, a Pool
// groups accounts of one service. Truth notes: a connection is saved once and offered in the normal model picker of every
// compatible Agent on the Machines you allow; local servers (Ollama, LM Studio) are found on the chosen Machine; a Pool orders
// members by their allowance windows and moves to an eligible member near a supported limit (soft switch) unless its strategy
// is Manual; a pool can be bound to a managed gateway on a hub Machine. Lab frames: credentials (Providers overview, Provider
// add) and muse-accounts (Main gateway), logged in assets/lab/MANIFEST.md.
// The narrow board shows chipN when set; a later chip without its own chipN would keep the old one, so clear it.

const D = {
  kind: 'system',
  title: 'Any model, from any source, in the agent you already&nbsp;use.',
  lede: 'Connect a model source once and pick its models from the normal picker of every compatible Agent, on every Machine you allow. Put several accounts in a Pool and it moves to the one with room before you hit a limit.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How models reach your Agents',
    note: 'Six steps, about thirty seconds. Pick a step, or choose what happens near a limit.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 520 },
    modes: [{ id: 'auto', label: 'Switch on its own' }, { id: 'manual', label: 'I choose' }],
    modeLabel: 'Near a limit',
    actors: {
      claude: { fig: 'mark:claude', size: 54, sizeN: 32, at: [110, 110], atN: [42, 70], label: 'Claude Code', labelN: 'Claude', sub: 'Agent' },
      codex: { fig: 'mark:codex', size: 54, sizeN: 32, at: [110, 300], atN: [42, 220], label: 'Codex', sub: 'Agent' },
      opencode: { fig: 'mark:opencode', size: 54, sizeN: 32, at: [110, 490], atN: [42, 370], label: 'OpenCode', sub: 'Agent' },
      picker: { fig: 'icon:cube', size: 72, sizeN: 42, at: [380, 300], atN: [170, 220], label: 'Model picker', sub: 'in every session', subN: 'every session' },
      you: { fig: 'person:you@happier', size: 58, sizeN: 34, at: [895, 80], atN: [172, 62], label: 'You', sub: 'Settings → Providers', subN: 'Settings' },
      openrouter: { fig: 'icon:cloud', size: 56, sizeN: 34, at: [650, 95], atN: [305, 70], label: 'OpenRouter', sub: 'API key · 14 models', subN: '14 models' },
      ollama: { fig: 'icon:machines', size: 54, sizeN: 32, at: [880, 290], atN: [305, 205], label: 'Ollama', sub: 'on mac-studio', subN: 'mac-studio' },
      pool: { fig: 'icon:key', size: 58, sizeN: 34, at: [650, 480], atN: [170, 380], label: 'Codex pool', sub: '3 ChatGPT accounts', subN: '3 accounts' },
      gw: { fig: 'icon:server', size: 52, sizeN: 30, at: [890, 500], atN: [305, 345], label: 'Main gateway', labelN: 'Gateway', sub: 'on nl2-devbox', subN: 'nl2-devbox', from: 5 },
    },
    links: {
      lc: { a: 'picker', b: 'claude', bend: 0.04 }, lx: { a: 'picker', b: 'codex' }, lo: { a: 'picker', b: 'opencode', bend: -0.04 },
      lor: { a: 'openrouter', b: 'picker', bend: 0.04 },
      loll: { a: 'ollama', b: 'picker' },
      lpool: { a: 'pool', b: 'picker', bend: -0.04 },
      lyou: { a: 'you', b: 'openrouter', bend: -0.1, bendN: 0 },
      lgw: { a: 'pool', b: 'gw', bend: 0.08 },
      lgwp: { a: 'gw', b: 'picker', bend: 0.1, bendN: -0.1 },
    },
    steps: [
      { id: 'connect', label: 'Connect', icon: 'key', title: 'Connect a source once',
        say: 'Add OpenRouter, DeepSeek or your own endpoint in Settings → Providers, with a key you already saved or a new one, then choose the Machines that may use it.',
        focus: ['you', 'openrouter'],
        flows: [{ link: 'lyou', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'API key' }, { link: 'lyou', dir: -1, kind: 'ok', at: 2.0 }],
        states: [{ at: 1.7, actor: 'openrouter', set: { chip: 'Connected', tone: 'ok' } }],
        shot: { lab: 'providers/crConnect-provider', size: [2880, 1880], crop: '1690,410,930,790', alt: 'Adding DeepSeek: pick a saved key, such as the DeepSeek key, the Work key or the OpenAI API key.' },
        cap: 'Adding DeepSeek with a key you already saved.' },
      { id: 'agents', label: 'Every Agent', icon: 'agent', title: 'Its models, in every compatible Agent',
        say: 'OpenRouter’s models appear in the normal model picker of Claude Code, Codex and OpenCode. Nothing to set up per Agent, nothing new to learn.',
        focus: ['openrouter', 'picker', 'claude', 'codex', 'opencode'],
        flows: [
          { link: 'lor', dir: 1, kind: 'evidence', at: 0.2, label: '14 models' },
          { link: 'lc', dir: 1, kind: 'talk', at: 1.5 }, { link: 'lx', dir: 1, kind: 'talk', at: 1.7 }, { link: 'lo', dir: 1, kind: 'talk', at: 1.9 },
        ],
        states: [{ at: 0, actor: 'openrouter', set: { chip: '' } }, { at: 1.2, actor: 'picker', set: { chip: '+ OpenRouter' } }],
        shot: { cap: 'providers.choice', crop: '900,360,1300,560', alt: 'The composer with OpenCode selected and its models listed: Claude Sonnet 4.5 and GPT-5 Codex.' },
        cap: 'The picker you already use, with the new source’s models.' },
      { id: 'local', label: 'Local', icon: 'machines', title: 'Local models on your own Machine',
        say: 'Ollama and LM Studio running on mac-studio are found there and used like any other source, by the Agents working on that Machine.',
        focus: ['ollama', 'picker', 'opencode'],
        flows: [{ link: 'loll', dir: 1, kind: 'evidence', at: 0.2, label: '6 local models' }, { link: 'lo', dir: 1, kind: 'talk', at: 1.6 }],
        states: [{ at: 0, actor: 'picker', set: { chip: '' } }, { at: 1.4, actor: 'ollama', set: { chip: 'Found' } }],
        shot: { lab: 'providers/crProv-home', size: [2880, 2600], crop: '1375,280,1280,640', alt: 'Your providers: OpenRouter with 14 models, DeepSeek, the Acme internal gateway, and Ollama on mac-studio with 6 models.' },
        cap: 'Keys, a custom endpoint, and Ollama on mac-studio.' },
      { id: 'pool', label: 'Pool', icon: 'team', title: 'Several accounts, one Pool',
        say: 'Put your Personal, Work and On-call ChatGPT accounts in a Codex pool. It shows what each one has left and when each window resets, and Codex signs in through it.',
        focus: ['pool', 'picker', 'codex'],
        flows: [{ link: 'lpool', dir: 1, kind: 'evidence', at: 0.2, label: 'what is left' }, { link: 'lx', dir: 1, kind: 'job', at: 1.6 }],
        states: [{ at: 0, actor: 'ollama', set: { chip: '' } }, { at: 1.2, actor: 'pool', set: { chip: '61% left' } }, { at: 2.2, actor: 'codex', set: { chip: 'Personal' } }],
        shot: { cap: 'accounts.hero', crop: '640,540,1460,900', alt: 'Codex pool: 61% left across the pool for five hours and 73% for the week; Personal, Work and On-call with their own windows.' },
        cap: 'What is left across the pool, and in each member.' },
      { id: 'limit', label: 'Limit', icon: 'gauge', title: 'It switches before you hit the wall',
        say: 'Personal is nearly out of its five-hour window, so the pool moves the next turn to the member with the most room, on its own. The session carries on.',
        focus: ['pool', 'picker', 'codex'],
        flows: [{ link: 'lpool', dir: 1, kind: 'job', at: 1.2, label: 'On-call next' }, { link: 'lx', dir: 1, kind: 'job', at: 2.4 }],
        states: [
          { at: 0.2, actor: 'pool', set: { chip: 'Personal 3% left', chipN: '3% left' } },
          { at: 1.4, actor: 'pool', set: { chip: 'Using On-call', chipN: 'On-call' } },
          { at: 2.8, actor: 'codex', set: { chip: 'On-call' } },
        ],
        shot: { cap: 'accounts.hero', crop: '640,840,1600,800', alt: 'Pool members in order with their five-hour and weekly windows, and the selection strategy: Expiring first, In order, Least limited, Manual.' },
        cap: 'Members in order, and how the pool chooses.',
        manual: {
          title: 'Or keep the choice yourself',
          say: 'Set the pool to Manual and it stays on the account you picked. You see what each one has left and choose the next one yourself.',
          flows: [{ link: 'lpool', dir: 1, kind: 'evidence', at: 0.3, label: 'what is left' }],
          states: [{ at: 0.2, actor: 'pool', set: { chip: 'Manual' } }, { at: 1.6, actor: 'codex', set: { chip: 'Personal' } }],
          cap: 'Least limited, expiring first, in order, or Manual.',
        } },
      { id: 'gateway', label: 'Gateway', icon: 'server', title: 'Your subscriptions, for other Agents',
        say: 'Bind the pool to a managed gateway on a hub Machine, and compatible Agents such as OpenCode use those accounts through the gateway’s models.',
        focus: ['pool', 'gw', 'picker', 'opencode'],
        flows: [{ link: 'lgw', dir: 1, kind: 'job', at: 0.2, label: 'bound', shift: 0.25 }, { link: 'lgwp', dir: 1, kind: 'evidence', at: 1.4 }, { link: 'lo', dir: 1, kind: 'talk', at: 2.5 }],
        states: [{ at: 1.0, actor: 'gw', set: { chip: 'On · 2 families', chipN: 'On' } }, { at: 3.0, actor: 'opencode', set: { chip: 'Via gateway' } }],
        shot: { lab: 'providers/mgGw-fold', size: [2880, 2200], crop: '1375,80,1290,1000', alt: 'Main gateway on nl2-devbox: a Claude pool and a ChatGPT account answer its requests, and it serves OpenCode and Pi.' },
        cap: 'A gateway: which accounts answer, and which Agents it serves.' },
    ],
  },
  recap: 'In one breath: connect a model source once and its models appear in the picker of every compatible Agent. <span>Accounts of one service share a Pool that moves to the member with room before a limit, and a gateway lends them to other Agents.</span>',

  /* Act 3 · make it yours (Providers: which source) */
  choose: {
    title: 'Where your models come from, and what happens near a limit.',
    lead: 'source',
    questions: [
      { key: 'source', q: 'Where should models come from?', fact: 'Source', options: [
        { id: 'or', label: 'OpenRouter', value: 'OpenRouter', icon: 'cloud', name: 'OpenRouter', state: 'API key', line: 'its models in the picker of every compatible Agent' },
        { id: 'vercel', label: 'Vercel AI Gateway', value: 'Vercel AI Gateway', icon: 'cloud', name: 'Vercel AI Gateway', state: 'Key or connected account', line: 'with Claude Code, Codex or OpenCode' },
        { id: 'cf', label: 'Cloudflare AI Gateway', value: 'Cloudflare AI Gateway', icon: 'cloud', name: 'Cloudflare AI Gateway', state: 'Your own gateway', line: 'with the authorization each Agent’s protocol needs' },
        { id: 'local', label: 'My own Machine', value: 'Ollama on mac-studio', icon: 'machines', name: 'Ollama', state: 'On mac-studio', line: 'found on the Machine, used like any other source' },
        { id: 'custom', label: 'Our own endpoint', value: 'Custom endpoint', icon: 'server', name: 'Acme internal gateway', state: 'Custom endpoint', line: 'pick its compatibility, then fetch or enter the models' },
      ] },
      { key: 'agent', q: 'In which Agent?', fact: 'Agent', options: [
        { id: 'claude', label: 'Claude Code', value: 'Claude Code', icon: 'agent' },
        { id: 'codex', label: 'Codex', value: 'Codex', icon: 'agent' },
        { id: 'opencode', label: 'OpenCode', value: 'OpenCode', icon: 'agent' },
      ] },
      { key: 'limit', q: 'Near a limit?', fact: 'Near a limit', options: [
        { id: 'auto', label: 'Switch on its own', value: 'Most room next', icon: 'gauge', mode: 'auto', say: 'Your Pool moves to the account with room and the session carries on.' },
        { id: 'manual', label: 'I choose', value: 'Manual', icon: 'pointer', mode: 'manual', say: 'Your Pool stays on the account you picked until you change it.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your source', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything a Provider connection does',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Sources', items: [
        { t: 'One connection, many Agents', d: 'Endpoint, model list and credentials, saved once for your account.', icon: 'cube', lights: ['openrouter', 'picker', 'claude', 'codex', 'opencode'] },
        { t: 'Machines you allow', d: 'Set it up before a Machine connects, then grant the ones that qualify.', icon: 'machines', lights: ['picker'] },
        { t: 'OpenRouter', d: 'An API key and its models in the normal session picker.', icon: 'cloud', lights: ['openrouter', 'picker'] },
        { t: 'Vercel AI Gateway', d: 'A key or a connected account, with Claude Code, Codex or OpenCode.', icon: 'cloud', lights: ['picker', 'claude', 'codex', 'opencode'] },
        { t: 'Cloudflare AI Gateway', d: 'The endpoint and authorization that match the Agent’s protocol.', icon: 'cloud', lights: ['picker'] },
        { t: 'Local models', d: 'Ollama and LM Studio, found on the chosen Machine.', icon: 'machines', lights: ['ollama', 'picker'] },
        { t: 'Custom endpoints', d: 'Pick the compatibility contract, then fetch or enter model IDs.', icon: 'server', lights: ['picker'] },
      ] },
      { title: 'Accounts and Pools', proof: { pic: { lab: 'providers/mgGw-fold', size: [2880, 2200], crop: '1375,80,1290,560', alt: 'Main gateway: a Claude pool with two accounts and a ChatGPT account answer its requests.' } }, items: [
        { t: 'Connected accounts', d: 'Your subscriptions sign your Agents in, each with its own identity.', icon: 'key', lights: ['pool', 'codex'] },
        { t: 'Pools', d: 'Several accounts of one service, with what each has left and when it resets.', icon: 'team', lights: ['pool'] },
        { t: 'Moves on its own', d: 'Least limited, expiring first or in order; near a supported limit it picks a member with room.', icon: 'gauge', lights: ['pool', 'picker', 'codex'] },
        { t: 'Managed gateways', d: 'A pool or account served to compatible Agents from the Session Machine or a hub.', icon: 'server', lights: ['gw', 'pool', 'opencode'] },
        { t: 'Muse', d: 'A Muse account for native Muse, or a Muse pool as a model source through a gateway.', icon: 'heart', lights: ['gw', 'pool'] },
      ] },
    ],
  },
  works: {
    title: 'Model sources',
    lede: 'Hosted routers, your own gateways, models on your Machines and the subscriptions you already pay for.',
    center: 'picker',
    items: [{ icon: 'cloud', label: 'OpenRouter' }, { icon: 'cloud', label: 'Vercel AI Gateway' }, { icon: 'cloud', label: 'Cloudflare AI Gateway' }, { icon: 'machines', label: 'Ollama' }, { icon: 'machines', label: 'LM Studio' }, { icon: 'server', label: 'Custom endpoint' }, { icon: 'key', label: 'Your subscriptions' }],
  },
  cta: {
    title: 'Keep your agents. Change the&nbsp;model.',
    text: 'Install Happier, open Settings → Providers and connect a source. Its models show up in the picker you already use.',
    gather: ['claude', 'codex', 'picker', 'openrouter', 'pool', 'opencode'],
  },
};
export default D;
