// Credentials and secrets, as a living diagram (R10-ROLLOUT-2). Research: lanes/features-d-hands-on.md § 5 Credentials and
// Saved Secrets. Scoping, followed exactly: confidentiality covers prompts, transcripts and controlled delivery. A missing secret
// is entered in a masked approval for the waiting Action (Once, Use a Saved Secret, Save for next time); the private consumer gets
// the value and the requesting agent gets the outcome, so the value stays out of the conversation with the agent. Nothing here
// claims the machine never holds it: the Action that runs uses it. A Team model credential is used through the broker, so members
// never receive the source key and usage is recorded per credential; a shared Saved Secret gives recipients their own copy, and the
// share says so. Direct delivery puts usable material on a trusted machine and is named as such. Lab screens (credentials
// crDetail secret, crShare ySecret) are in assets/lab/secrets, logged in assets/lab/MANIFEST.md; no lab draws the approval sheet,
// so that step keeps a labelled slot.
export default {
  kind: 'system',
  title: 'Hand over the key. Keep it out of the&nbsp;chat.',
  lede: 'When a task needs a credential, you approve it in a masked field. The value goes to the step that asked for it, the agent hears only how it went, and a teammate gets exactly the access you chose.',
  docs: 'https://docs.happier.dev/agents/profiles',

  /* Act 1 · understand it: the path of one secret */
  model: {
    title: 'Where a secret goes, and where it doesn’t',
    note: 'One deploy token, four steps. Follow the value: who holds it, what the agent sees, what a teammate gets.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 470 },
    modes: [{ id: 'auto', label: 'Use it' }, { id: 'ask', label: 'Have the value' }],
    modeLabel: 'Ari can',
    actors: {
      agent: { fig: 'mark:claude', size: 64, sizeN: 40, at: [150, 300], atN: [52, 226], label: 'Claude Code', sub: 'the conversation', subN: 'the chat' },
      action: { fig: 'icon:rocket', size: 66, sizeN: 40, at: [460, 300], atN: [180, 226], label: 'Deploy', sub: 'harbor-ledger', subN: 'harbor-ledger' },
      you: { fig: 'person:you@happier', size: 66, sizeN: 40, at: [460, 80], atN: [180, 52], label: 'You' },
      store: { fig: 'icon:key', size: 60, sizeN: 36, at: [790, 120], atN: [308, 110], label: 'Saved Secrets', labelN: 'Secrets', sub: 'or a 1Password field', subN: 'or 1Password' },
      mac: { fig: 'icon:machines', size: 56, sizeN: 34, at: [460, 510], atN: [180, 392], label: 'Your machine', labelN: 'Your machine', sub: 'MacBook Pro', subN: 'MacBook Pro' },
      ari: { fig: 'person:leo@northstar', size: 62, sizeN: 38, at: [830, 470], atN: [308, 330], label: 'Ari', sub: 'teammate in Studio', subN: 'teammate', from: 3 },
    },
    links: {
      laa: { a: 'agent', b: 'action' },
      lya: { a: 'you', b: 'action' },
      lsa: { a: 'store', b: 'action', bend: 0.06 },
      lam: { a: 'action', b: 'mac' },
      lrm: { a: 'ari', b: 'mac', bend: -0.06, bendN: 0.08 },
      lsr: { a: 'store', b: 'ari', bend: -0.08, bendN: -0.06 },
    },
    steps: [
      { id: 'ask', label: 'Asks', icon: 'agent', title: 'A task needs a credential',
        say: 'Claude starts the harbor-ledger deploy. The deploy needs REGISTRY_TOKEN and the session doesn’t have it, so the deploy waits and asks you.',
        focus: ['agent', 'action', 'you'],
        flows: [
          { link: 'laa', dir: 1, kind: 'job', at: 0.2, dur: 1.2, label: 'deploy' },
          { link: 'lya', dir: -1, kind: 'alert', at: 1.6, dur: 1.2, label: 'needs REGISTRY_TOKEN', side: -1 },
        ],
        states: [
          { at: 1.4, actor: 'action', set: { chip: 'Waiting for a token', chipN: 'Waiting' } },
          { at: 2.8, actor: 'you', set: { chipN: '', chip: 'Approve?', tone: 'need' } },
        ],
        shot: { slot: 'Confidential approval', state: 'The deploy asks for REGISTRY_TOKEN: Once, Use a Saved Secret, Save for next time', icon: 'lock' },
        cap: 'The ask names the step that needs it and the variable it fills.' },
      { id: 'approve', label: 'You approve', icon: 'lock', title: 'You hand it over, masked',
        say: 'Type it once in a masked field, or pick your Saved Secret, which can also live in 1Password and is read when it’s used. It goes to the deploy, not into the chat.',
        focus: ['you', 'action', 'store', 'agent'],
        flows: [
          { link: 'lya', dir: 1, kind: 'job', at: 0.2, dur: 1.2, label: '•••••• once', shift: 0.1 },
          { link: 'lsa', dir: 1, kind: 'job', at: 1.0, dur: 1.4, label: 'or saved', shift: -0.2 },
        ],
        states: [
          { at: 0.3, actor: 'you', set: { chipN: '', chip: '', tone: '' } },
          { at: 2.3, actor: 'action', set: { chip: 'Has the value', chipN: 'Has it' } },
          { at: 2.6, actor: 'agent', set: { chipN: '', chip: 'Never sees it', tone: 'ok' } },
        ],
        shot: { lab: 'secrets/secret-detail', size: [2880, 3000], crop: '1360,60,1310,1200', alt: 'A Saved Secret, Registry token, end-to-end encrypted: the value hidden, used by harbor-ledger deploys as REGISTRY_TOKEN and the Release launch profile, shared with Studio and Ari Rahman.' },
        cap: 'A Saved Secret: hidden, and every place it is used.' },
      { id: 'outcome', label: 'Outcome', icon: 'check', title: 'The deploy gets the value. Claude gets the outcome.',
        say: 'The deploy runs on your machine with the token. Claude hears “deployed” and carries on; the transcript keeps the request and the result, never the value.',
        focus: ['action', 'mac', 'agent'],
        flows: [
          { link: 'lam', dir: 1, kind: 'job', at: 0.2, dur: 1.2, label: 'runs with it' },
          { link: 'lam', dir: -1, kind: 'ok', at: 1.6 },
          { link: 'laa', dir: -1, kind: 'ok', at: 2.4, dur: 1.2, label: 'deployed' },
        ],
        states: [
          { at: 1.4, actor: 'mac', set: { chipN: '', chip: 'Deployed', tone: 'ok' } },
          { at: 3.4, actor: 'agent', set: { chip: 'Sees: deployed', chipN: 'Deployed', tone: 'ok' } },
          { at: 3.4, actor: 'action', set: { chipN: '', chip: 'Done' } },
        ],
        shot: { lab: 'secrets/secret-detail', size: [2880, 3000], crop: '1360,640,1310,520', alt: 'Used by harbor-ledger, deploys as REGISTRY_TOKEN, and the Release launch profile.' },
        cap: 'Where the value goes is listed with the secret, not in the chat.' },
      { id: 'share', label: 'A teammate', icon: 'team', title: 'Ari uses it without holding it',
        say: 'For a model key, share the use of it: Ari’s sessions go through the Happier broker, the source key stays on your machine, and every request is recorded against that credential.',
        focus: ['ari', 'mac', 'store'],
        flows: [
          { link: 'lrm', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'model requests' },
          { link: 'lrm', dir: -1, kind: 'ok', at: 1.8, dur: 1.2 },
        ],
        states: [
          { at: 0.2, actor: 'ari', set: { chipN: '', chip: 'Can use it' } },
          { at: 1.6, actor: 'mac', set: { chipN: '', chip: 'Key stays here', tone: 'ok' } },
          { at: 2.6, actor: 'store', set: { chip: 'Usage recorded', chipN: 'Recorded' } },
        ],
        shot: { cap: 'team.credential-usage', crop: '840,310,1200,1170', alt: 'A shared credential’s usage: 842 requests, 2,980,000 tokens and $14.90 reported, recorded by Happier, with usage over seven days.' },
        cap: 'Every use of a shared key, recorded against it.',
        ask: {
          title: 'Ari gets a copy, and you both know it',
          say: 'A token like this one can only be shared as the value. Ari’s devices get their own copy; the share says so before you confirm, and stopping blocks new copies but can’t take one back.',
          flows: [
            { link: 'lsr', dir: 1, kind: 'copy', at: 0.2, dur: 1.5, label: 'a copy of their own' },
          ],
          states: [
            { at: 0.2, actor: 'store', set: { chip: 'Shared, and says so', chipN: 'Shared' } },
            { at: 1.8, actor: 'ari', set: { chipN: '', chip: 'Has the value' } },
          ],
          shot: { lab: 'secrets/share-secret', size: [2880, 1880], crop: '920,560,1050,540', alt: 'Sharing the Registry token: Studio and Ari Rahman have the value; Let them use it is for accounts and service keys only; Give them the value: their devices get their own copy.' },
          cap: 'The share sheet says what a copy means before you give one.',
        } },
    ],
  },
  recap: 'In one breath: the value goes from you, your Saved Secrets or your vault to the step that needs it. <span>The agent gets the outcome, never the value, and a teammate gets the use of a key or a copy of it, whichever you choose, said plainly.</span>',

  /* The practical parts */
  caps: {
    title: 'Everything about credentials',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'When a task asks', items: [
        { t: 'Masked approvals', d: 'Enter a missing secret for the step that is waiting, including plugin Actions.', icon: 'lock', lights: ['you', 'action'] },
        { t: 'Once or saved', d: 'Use a value once, pick a Saved Secret, or save it after it works.', icon: 'key', lights: ['you', 'store', 'action'] },
        { t: 'The outcome, not the value', d: 'The agent hears whether it worked. The conversation keeps the request and the result.', icon: 'chat', lights: ['action', 'agent'] },
        { t: 'Sign-in fields', d: 'Fill a verified field in the managed Browser through the same approval.', icon: 'browser', lights: ['you', 'action'] },
        { t: 'From the terminal', d: 'Hidden input or stdin for supported Actions in the CLI.', icon: 'terminal', lights: ['you', 'action'] },
      ] },
      { title: 'Where values live', items: [
        { t: 'Saved Secrets', d: 'In Settings → Secrets, hidden until you choose to show one, with where each is used.', icon: 'key', lights: ['store'] },
        { t: '1Password', d: 'Link a field or a whole vault; the value is read when it’s used, with the machine’s own 1Password access.', icon: 'lock', lights: ['store', 'mac'] },
        { t: 'Move it to the vault', d: 'Store a new secret in 1Password, or move one there and keep a reference.', icon: 'folder', lights: ['store'] },
        { t: 'Session presets', d: 'Bind the saved credential to the Project runtime, Environment, or Session preset that uses it.', icon: 'plan', lights: ['store', 'mac'] },
      ] },
      { title: 'Sharing', items: [
        { t: 'Team model keys', d: 'Used through the broker: members never receive the source key, and usage is recorded per credential. More on <a href="feature.html?f=teams">Teams</a>.', icon: 'team', lights: ['ari', 'mac'] },
        { t: 'Share a Saved Secret', d: 'Name the people; the share says plainly that they can use the value.', icon: 'heart', lights: ['store', 'ari'] },
        { t: 'Shared 1Password references', d: 'Teammates resolve it with their own vault access.', icon: 'lock', lights: ['store', 'ari'] },
        { t: 'Direct delivery, when you choose it', d: 'Where a machine and credential support it, put a usable copy on a trusted machine, said up front.', icon: 'machines', lights: ['mac'] },
      ] },
    ],
  },
  works: {
    title: 'Works with',
    lede: 'Where values live, and the places that ask for them.',
    center: 'store',
    items: [{ icon: 'lock', label: 'Settings → Secrets' }, { icon: 'key', label: '1Password' }, { icon: 'rocket', label: 'Actions' }, { icon: 'browser', label: 'Managed Browser fields' }, { icon: 'terminal', label: 'CLI hidden input' }, { icon: 'team', label: 'Team credentials' }],
  },
  cta: {
    title: 'Give the next task its key, not your&nbsp;chat.',
    text: 'Install Happier and add your first Saved Secret in Settings, or link it from 1Password. The next time a task asks, approve it in one step.',
    gather: ['agent', 'action', 'you', 'store', 'mac', 'ari'],
  },
};
