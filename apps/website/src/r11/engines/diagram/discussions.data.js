// Discussions, as a living diagram (R10-ROLLOUT-1). Research: lanes/features-a-people-agents.md § Discussions.
// Truth notes: a Discussion lives on a Home and has its own audience (people with read, post or manage access); sessions,
// Bots and models join through the participant picker; each agent takes part as Answers when addressed, Reads only, Drafts for
// approval or Watches and speaks up; a draft is read privately and posted or declined; Get a second opinion shows what the other
// session or model can read; external threads from Channels stay grouped and replies go back to the original destination.
// Real: discussion.hero (Northstar launch room). Lab: coordination-v3 T2/T3 default variants, logged in assets/lab/MANIFEST.md.
export default {
  kind: 'system',
  title: 'Talk it through with your team and your&nbsp;agents.',
  lede: 'Bring teammates, Bots and sessions into one conversation. Ask any agent by name, get a second opinion, and decide how each one takes part, down to drafts that wait for your yes.',
  docs: 'https://docs.happier.dev/organize/discussions',

  /* Act 1 · understand it */
  model: {
    title: 'How a Discussion works',
    note: 'Five steps, about thirty seconds. Pick a step, or choose how the Bot posts.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 520 },
    modes: [{ id: 'auto', label: 'Answers when addressed' }, { id: 'ask', label: 'Drafts for approval' }],
    modeLabel: 'How Northstar Bot posts',
    actors: {
      room: { fig: 'icon:chat', size: 86, sizeN: 50, at: [500, 285], atN: [180, 250], label: 'Launch room', sub: 'Discussion' },
      you: { fig: 'person:you@happier', size: 66, sizeN: 40, at: [150, 130], atN: [55, 90], label: 'You' },
      leo: { fig: 'person:leo@northstar', size: 60, sizeN: 38, at: [150, 405], atN: [55, 375], label: 'Leo', sub: 'can post' },
      bot: { fig: 'bot:atlas', size: 100, sizeN: 58, at: [830, 110], atN: [292, 82], label: 'Northstar Bot', labelN: 'Northstar', sub: 'Bot', state: { mood: 'quiet' } },
      sess: { fig: 'mark:claude', size: 56, sizeN: 34, at: [860, 320], atN: [300, 262], label: 'Onboarding review', labelN: 'Onboarding', sub: 'Session · Claude Code', subN: 'Session' },
      codex: { fig: 'mark:codex', size: 52, sizeN: 32, at: [800, 470], atN: [282, 430], label: 'Codex', sub: 'a second opinion', subN: 'second opinion', from: 3 },
      discord: { fig: 'mark:discord', size: 52, sizeN: 32, at: [400, 480], atN: [130, 462], label: '#support', sub: 'Discord thread', subN: 'Discord', from: 4 },
    },
    links: {
      lyou: { a: 'you', b: 'room', bend: 0.06 },
      lleo: { a: 'room', b: 'leo', bend: 0.06, bendN: -0.06 },
      lbot: { a: 'room', b: 'bot', bend: -0.06 },
      lsess: { a: 'room', b: 'sess', bend: 0.05 },
      lcx: { a: 'room', b: 'codex', bend: -0.08, bendN: 0.06 },
      ldc: { a: 'room', b: 'discord', bend: 0.08, bendN: -0.04 },
    },
    steps: [
      { id: 'start', label: 'Start', icon: 'chat', title: 'Start a conversation',
        say: 'Start a Discussion on your Home and invite who you need: Leo with post access, Northstar Bot and your Onboarding review session. People you did not invite cannot read it.',
        focus: ['you', 'room', 'leo', 'bot', 'sess'],
        flows: [
          { link: 'lyou', dir: 1, kind: 'job', at: 0.2, label: 'invite' },
          { link: 'lleo', dir: 1, kind: 'talk', at: 1.3 }, { link: 'lbot', dir: 1, kind: 'talk', at: 1.7 }, { link: 'lsess', dir: 1, kind: 'talk', at: 2.1 },
        ],
        states: [{ at: 3.2, actor: 'room', set: { chip: '2 people, 2 agents', chipN: '2 + 2' } }],
        shot: { lab: 'discussions/invite-T2-I', size: [2880, 1880], crop: '1716,290,968,700', alt: 'Invite to a Discussion: people in Acme, your sessions, Team bots and models, and how the new participant answers.' },
        cap: 'Invite people, sessions, Bots or models, and say how each answers.' },
      { id: 'name', label: 'By name', icon: 'agent', title: 'Ask an agent by name',
        say: 'Mention @Onboarding review and it answers in the room, from the session that already knows the code. Agents you did not address stay quiet.',
        focus: ['you', 'room', 'sess'],
        flows: [
          { link: 'lyou', dir: 1, kind: 'talk', at: 0.2, label: '@Onboarding review' },
          { link: 'lsess', dir: 1, kind: 'talk', at: 1.4 },
          { link: 'lsess', dir: -1, kind: 'talk', at: 2.5, label: 'checks passed' },
        ],
        states: [{ at: 1.6, actor: 'sess', set: { chip: 'Answering' } }, { at: 3.5, actor: 'sess', set: { chip: 'Answered' } }],
        shot: { cap: 'discussion.hero', crop: '330,600,1000,460', alt: 'The launch room: You, Leo Chen, Northstar Bot and Onboarding review, each agent answer marked Via Agent.' },
        cap: 'The room: two people and two agents, each agent answer marked as one.' },
      { id: 'bot', label: 'The Bot', icon: 'bot', title: 'Northstar Bot posts the launch note',
        say: 'Leo asks Northstar Bot for the launch note. It answers when addressed, so it writes the note and posts it to the room. You read it when you are back.',
        focus: ['leo', 'room', 'bot', 'you'],
        flows: [
          { link: 'lleo', dir: -1, kind: 'talk', at: 0.2, label: '@Northstar Bot' },
          { link: 'lbot', dir: 1, kind: 'job', at: 1.3 },
          { link: 'lbot', dir: -1, kind: 'talk', at: 2.7, label: 'the launch note' },
          { link: 'lyou', dir: -1, kind: 'talk', at: 3.8, label: 'posted' },
        ],
        states: [
          { at: 0, actor: 'sess', set: { chip: '' } },
          { at: 1.5, actor: 'bot', set: { mood: 'working', chip: 'Writing' } },
          { at: 3.1, actor: 'bot', set: { mood: 'done', chip: 'Posted' } },
          { at: 4.6, actor: 'you', set: { chip: 'Notified' } },
        ],
        shot: { lab: 'discussions/participants-T2-S', size: [2880, 1880], crop: '1860,965,940,620', alt: 'Participants: each agent with its answer policy, the menu open on Answers when addressed, Reads only, Drafts for approval and Watches and speaks up.' },
        cap: 'Each agent’s answer policy, chosen per Discussion.',
        ask: {
          title: 'Its draft waits for you',
          say: 'Northstar Bot is set to Drafts for approval, so its launch note appears for you alone. Read it, then Post it to the room or Decline.',
          flows: [
            { link: 'lleo', dir: -1, kind: 'talk', at: 0.2, label: '@Northstar Bot' },
            { link: 'lbot', dir: 1, kind: 'job', at: 1.3 },
            { link: 'lbot', dir: -1, kind: 'talk', at: 2.6, label: 'a draft' },
            { link: 'lyou', dir: -1, kind: 'alert', at: 3.6, label: 'only you see it', side: -1 },
            { link: 'lyou', dir: 1, kind: 'ok', at: 5.2, label: 'Post', shift: 0.3 },
          ],
          states: [
            { at: 0, actor: 'sess', set: { chip: '' } },
            { at: 1.5, actor: 'bot', set: { mood: 'working', chip: 'Writing' } },
            { at: 3.0, actor: 'bot', set: { mood: 'needsYou', chip: 'Draft ready', tone: 'need' } },
            { at: 4.4, actor: 'you', set: { chip: 'Post or decline?', chipN: 'Post?', tone: 'need' } },
            { at: 6.0, actor: 'you', set: { chip: 'Posted', tone: '' } },
            { at: 6.0, actor: 'bot', set: { mood: 'done', chip: 'Posted', tone: '' } },
          ],
          shot: { cap: 'discussion.hero', crop: '410,1045,800,300', alt: 'Northstar Bot’s draft waits for you: only you see this until you post it, with Post and Decline.' },
          cap: 'The draft only you see, with Post and Decline.',
        } },
      { id: 'opinion', label: 'Opinion', icon: 'review', title: 'Get a second opinion',
        say: 'Unsure about an answer? Ask Codex for a second opinion. You see what it will be able to read before it answers, and its reply sits beside the original.',
        focus: ['you', 'room', 'codex'],
        flows: [
          { link: 'lyou', dir: 1, kind: 'talk', at: 0.2, label: 'is this right?' },
          { link: 'lcx', dir: 1, kind: 'evidence', at: 1.3, label: 'this answer', shift: 0.02 },
          { link: 'lcx', dir: -1, kind: 'talk', at: 3.0, label: 'one gap', side: -1, shift: 0.3 },
        ],
        states: [{ at: 0, actor: 'you', set: { chip: '' } }, { at: 2.0, actor: 'codex', set: { chip: 'Reading' } }, { at: 4.2, actor: 'codex', set: { chip: 'Answered' } }],
        shot: { lab: 'discussions/opinion-T3-A', size: [2880, 1880], crop: '1860,80,920,1080', alt: 'Get a second opinion: the answer quoted, who to ask, the question, and what each one can read.' },
        cap: 'Who to ask, and what they can read, before anything is shared.' },
      { id: 'outside', label: 'Outside', icon: 'channels', title: 'Answer an outside thread',
        say: 'A support request arrives from Discord and sits in its own group. Ask the session for context, then reply to that exact message: the answer goes back to Discord.',
        focus: ['discord', 'room', 'sess', 'you'],
        flows: [
          { link: 'ldc', dir: -1, kind: 'talk', at: 0.2, label: 'a request' },
          { link: 'lsess', dir: 1, kind: 'talk', at: 1.4 },
          { link: 'lsess', dir: -1, kind: 'evidence', at: 2.3, label: 'context' },
          { link: 'lyou', dir: 1, kind: 'talk', at: 3.4, label: 'your reply' },
          { link: 'ldc', dir: 1, kind: 'talk', at: 4.2 },
        ],
        states: [{ at: 0, actor: 'codex', set: { chip: '' } }, { at: 1.6, actor: 'sess', set: { chip: 'Answering' } }, { at: 3.2, actor: 'sess', set: { chip: 'Answered' } }, { at: 5.4, actor: 'discord', set: { chip: 'Replied', tone: 'ok' } }],
        shot: { slot: 'An imported thread in a Discussion', state: 'A Discord request in its own group, and the reply addressed back to its sender', icon: 'channels' },
        cap: 'Outside threads keep their own group, and replies go back where they came from.' },
    ],
  },
  recap: 'In one breath: a Discussion puts people, Bots, sessions and models in one conversation. <span>Each agent answers when you address it or drafts for your approval, a second opinion shows what it can read, and outside threads get their replies where they started.</span>',

  /* Act 3 · make it yours */
  choose: {
    title: 'Two choices, and the room you would get.',
    lead: 'who',
    questions: [
      { key: 'who', q: 'Who should join?', fact: 'Joins', options: [
        { id: 'bot', label: 'A Bot', value: 'Northstar Bot', icon: 'bot', name: 'Northstar Bot', state: 'A Bot', tone: '', line: 'with its own memory, instructions and machine.' },
        { id: 'session', label: 'One of your sessions', value: 'Onboarding review', icon: 'sessions', name: 'Onboarding review', state: 'Your session', tone: '', line: 'that already knows the code.' },
        { id: 'model', label: 'A fresh model', value: 'Codex', icon: 'agent', name: 'Codex', state: 'A new model session', tone: '', line: 'for a view with no history.' },
      ] },
      { key: 'how', q: 'How should it take part?', fact: 'Takes part', options: [
        { id: 'auto', label: 'Answers when addressed', value: 'When addressed', icon: 'chat', mode: 'auto', say: 'It answers when you mention it or reply to its message.' },
        { id: 'ask', label: 'Drafts for approval', value: 'Drafts for you', icon: 'check', mode: 'ask', say: 'Its replies wait for you to Post or Decline.' },
        { id: 'reads', label: 'Reads only', value: 'Reads along', icon: 'search', say: 'It follows the conversation and keeps the context, without posting.' },
        { id: 'watch', label: 'Watches and speaks up', value: 'Speaks up', icon: 'pulse', say: 'It joins in on its own when it has something to add.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your room', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything a Discussion can do',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Who is in it', proof: { pic: { lab: 'discussions/participants-T2-S', size: [2880, 1880], crop: '1860,300,940,660', alt: 'Participants: the four people in the room, who is here now and who owns it.' } }, items: [
        { t: 'Start anywhere', d: 'A standalone Discussion on a Home, or one around a session’s answer.', icon: 'chat', lights: ['room', 'you'] },
        { t: 'Invite people', d: 'Read, post or manage access, granted per Discussion.', icon: 'team', lights: ['room', 'leo'] },
        { t: 'Invite agents', d: 'An existing session, a Bot or a model, from the participant picker.', icon: 'agent', lights: ['room', 'bot', 'sess', 'codex'] },
        { t: 'Its own audience', d: 'Access to a Discussion stays separate from the session it started from.', icon: 'lock', lights: ['room', 'you', 'leo'] },
      ] },
      { title: 'How agents take part', items: [
        { t: 'Ask one by name', d: 'Mention an agent or reply to its answer to put the question to it.', icon: 'agent', lights: ['you', 'room', 'sess'] },
        { t: 'Decide how each speaks', d: 'Answers when addressed, reads only, drafts for approval, or watches and speaks up.', icon: 'chat', lights: ['bot', 'sess'] },
        { t: 'Drafts you approve', d: 'Read a proposed reply privately, then Post or Decline it.', icon: 'check', lights: ['bot', 'you'] },
      ] },
      { title: 'Beyond the room', items: [
        { t: 'Second opinion', d: 'Ask another session or model, with a preview of what it can read.', icon: 'review', lights: ['room', 'codex'] },
        { t: 'Outside threads', d: 'Threads from Channels stay grouped, and replies go back where they came from.', icon: 'channels', lights: ['room', 'discord'] },
        { t: 'Patterns worth keeping', d: 'Use a collaboration pattern, and save a useful exchange as a reusable Workflow.', icon: 'workflow', lights: ['room', 'bot', 'sess'] },
        { t: 'It outlives the session', d: 'Archive the session it started from; the Discussion and its people stay.', icon: 'bookmark', lights: ['room', 'leo', 'you'] },
      ] },
    ],
  },
  works: {
    title: 'Brings together',
    lede: 'Your team, the agents you already use, and the threads that start outside.',
    center: 'room',
    items: [{ icon: 'team', label: 'Your team' }, { icon: 'bot', label: 'Bots' }, { mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { mark: 'discord', label: 'Discord' }, { mark: 'slack', label: 'Slack' }, { mark: 'email', label: 'Email' }],
  },
  cta: {
    title: 'Bring the team and the agents into one&nbsp;room.',
    text: 'Install Happier, start a Discussion, invite a teammate and a Bot, and ask your next question by name.',
    gather: ['room', 'you', 'leo', 'bot', 'sess', 'codex'],
  },
};
