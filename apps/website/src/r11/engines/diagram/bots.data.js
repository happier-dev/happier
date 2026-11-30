// Bots, as a living diagram (R10-EXPLORE-DIAGRAM). Research: lanes/features-a-people-agents.md § Bots and § Workflows.
// The data contract is documented in lanes/explore-diagram.md. Truth notes: a Bot is a Session, so it keeps working on its
// machine after you leave; a Workflow can reuse an existing Session and start it on a schedule or an event; approvals are the
// person's own settings. Lab screens (bots-next-1121 recommended variants, owner decision pending) are logged in assets/lab/MANIFEST.md.
import FLOW from './bots-flow.data.js';
import PLAY from './bots-play.data.js';

const pick = (i, o = {}) => ({ ...FLOW.story.beats[i], ...o });
const PQ = (key) => PLAY.play.questions.find((q) => q.key === key);

export default {
  kind: 'system',
  title: 'A Bot for the work that keeps coming&nbsp;back.',
  lede: 'A Bot is a session with a face, its own instructions, memory and machine. It works on its own, asks only where you want a say, and anyone you invite can reach it or take a copy.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How a Bot works',
    note: 'Six steps, about thirty seconds. Pick a step, or choose when it should ask you.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 490 },
    modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Ask me first' }],
    modeLabel: 'When it needs a decision',
    actors: {
      scout: { fig: 'bot:scout', size: 112, sizeN: 74, at: [470, 292], atN: [150, 215], label: 'Scout', sub: 'Bot', state: { mood: 'quiet' } },
      instr: { fig: 'icon:plan', size: 38, sizeN: 24, at: [248, 86], atN: [64, 82], label: 'Instructions' },
      mem: { fig: 'icon:bookmark', size: 38, sizeN: 24, at: [470, 44], atN: [150, 38], label: 'Memory' },
      skills: { fig: 'icon:cube', size: 38, sizeN: 24, at: [692, 86], atN: [236, 82], label: 'Skills' },
      mac: { fig: 'icon:machines', size: 56, sizeN: 36, at: [470, 528], atN: [150, 412], label: 'MacBook Pro', sub: 'Claude Code', from: 1 },
      you: { fig: 'person:you@happier', size: 70, sizeN: 42, at: [125, 270], atN: [40, 262], label: 'You', from: 2 },
      phone: { fig: 'icon:phone', size: 44, sizeN: 28, at: [140, 490], atN: [40, 395], label: 'Your phone', from: 3 },
      disc: { fig: 'icon:chat', size: 52, sizeN: 32, at: [830, 100], atN: [308, 60], label: 'Launch room', sub: 'Discussion', from: 4 },
      slack: { fig: 'mark:slack', size: 44, sizeN: 28, at: [872, 285], atN: [308, 178], label: '#releases', sub: 'Slack', from: 4 },
      copy: { fig: 'bot:scout', size: 80, sizeN: 46, at: [700, 470], atN: [306, 300], label: 'Scout', sub: 'Jules’s copy', from: 5, state: { mood: 'quiet' } },
      jules: { fig: 'person:jules@northstar', size: 62, sizeN: 40, at: [895, 480], atN: [306, 425], label: 'Jules', sub: 'his own machine', from: 5 },
    },
    links: {
      li: { a: 'scout', b: 'instr' }, lm: { a: 'scout', b: 'mem' }, ls: { a: 'scout', b: 'skills' },
      lmac: { a: 'scout', b: 'mac' },
      lyou: { a: 'you', b: 'scout', bend: 0.06 },
      lph: { a: 'scout', b: 'phone', bend: -0.16, bendN: -0.12 },
      ld: { a: 'scout', b: 'disc', bend: 0.08 },
      lsl: { a: 'scout', b: 'slack', bend: -0.06 },
      lc: { a: 'scout', b: 'copy', bend: 0.12, bendN: 0.1 },
      lj: { a: 'jules', b: 'copy', bend: 0 },
    },
    steps: [
      { id: 'identity', label: 'Identity', icon: 'bot', title: 'Meet Scout',
        say: 'A Bot is a session with its own face, instructions, memory and skills, so it handles the job the way you want every time.',
        focus: ['scout', 'instr', 'mem', 'skills'],
        flows: [{ link: 'li', dir: -1, kind: 'talk', at: 0.3 }, { link: 'lm', dir: -1, kind: 'memory', at: 0.7 }, { link: 'ls', dir: -1, kind: 'evidence', at: 1.1 }],
        states: [{ at: 2.3, actor: 'scout', set: { mood: 'done', chip: 'Ready' } }],
        shot: { cap: 'bots.hero', crop: '621,351,1035,801', alt: 'Scout in the app: its instructions, the memory rules it keeps and its skills.', narrow: { crop: '621,576,1035,720' } },
        cap: 'Scout in the app: its instructions, memory rules and skills.' },
      { id: 'machine', label: 'Machine', icon: 'machines', title: 'A machine of its own',
        say: 'Pick where it runs and which agent drives it. Scout lives on your MacBook Pro with Claude Code, next to your files and tools.',
        focus: ['scout', 'mac'],
        flows: [{ link: 'lmac', dir: 1, kind: 'probe', at: 0.3, dur: 1.2, label: 'runs here', side: 1, shift: 0.14 }, { link: 'lmac', dir: -1, kind: 'ok', at: 1.7 }],
        states: [{ at: 0, actor: 'scout', set: { mood: 'quiet', chip: '' } }],
        shot: { lab: 'bots/make-A', size: [2880, 1880], crop: '958,510,964,860', alt: 'Making a Bot: its face, the machine it runs on and the agent.' },
        cap: 'Making a Bot: name, face, the machine and the agent.' },
      { id: 'job', label: 'A job', icon: 'chat', title: 'Give it a job',
        say: 'Send it a task, or let a Workflow start it on a schedule or an event. Scout gets to work on its machine and keeps what you teach it.',
        focus: ['you', 'scout', 'mac', 'mem'],
        flows: [
          { link: 'lyou', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'a task' },
          { link: 'lmac', dir: 1, kind: 'job', at: 1.8 }, { link: 'lmac', dir: -1, kind: 'talk', at: 2.7 },
          { link: 'lm', dir: 1, kind: 'memory', at: 3.4, label: 'remembers' },
        ],
        states: [{ at: 1.5, actor: 'scout', set: { mood: 'working', chip: 'Working' } }],
        shot: { lab: 'bots/living-A', size: [2880, 1880], crop: '680,200,1300,660', alt: 'A Bot’s conversation: a new rule from you and the memory it updated.', narrow: { crop: '680,210,1300,590' } },
        cap: 'A rule you gave it, and what changed in its memory.' },
      { id: 'away', label: 'Away', icon: 'clock', title: 'It keeps going while you are away',
        say: 'Scout works through the job on its machine, on its own. When it finishes, a short summary is waiting on your phone.',
        focus: ['scout', 'mac', 'phone'],
        flows: [
          { link: 'lmac', dir: 1, kind: 'job', at: 0.2 }, { link: 'lmac', dir: -1, kind: 'talk', at: 1.1 },
          { link: 'lmac', dir: 1, kind: 'fix', at: 2.0 },
          { link: 'lph', dir: 1, kind: 'talk', at: 3.1, dur: 1.2, label: 'done: rc.2 sent' },
        ],
        states: [
          { at: 0.2, actor: 'scout', set: { mood: 'working', chip: 'Working', tone: '' } },
          { at: 3.0, actor: 'scout', set: { mood: 'done', chip: 'Done' } },
          { at: 4.3, actor: 'phone', set: { chip: 'Summary' } },
        ],
        shot: { lab: 'bots/living-A', size: [2880, 1880], crop: '130,280,520,800', alt: 'The Bots list: PR reviewer reviewing #2481 with two workers, CI fixer watching main, Docs keeper updated three pages.' },
        cap: 'Each Bot’s own work at a glance: reviewing, watching main, three pages updated.',
        ask: {
          title: 'It asks where you want a say',
          say: 'You told Scout to ask before anything goes to testers, so it stops there: the ask reaches your phone and one press lets it carry on.',
          flows: [
            { link: 'lmac', dir: 1, kind: 'job', at: 0.2 }, { link: 'lmac', dir: -1, kind: 'talk', at: 1.1 },
            { link: 'lph', dir: 1, kind: 'alert', at: 2.1, dur: 1.2, label: 'send to testers?' },
            { link: 'lph', dir: -1, kind: 'ok', at: 3.7, label: 'yes', shift: 0.32 },
            { link: 'lmac', dir: 1, kind: 'fix', at: 4.6 },
          ],
          states: [
            { at: 0.2, actor: 'scout', set: { mood: 'working', chip: 'Working', tone: '' } },
            { at: 1.9, actor: 'scout', set: { mood: 'needsYou', chip: 'Needs you', tone: 'need' } },
            { at: 3.2, actor: 'phone', set: { chip: 'Send to testers?', chipN: 'Approve?', tone: 'need' } },
            { at: 4.4, actor: 'phone', set: { chip: 'Approved', tone: '' } },
            { at: 4.4, actor: 'scout', set: { mood: 'working', chip: 'Working', tone: '' } },
            { at: 5.6, actor: 'scout', set: { mood: 'done', chip: 'Done' } },
          ],
          shot: { lab: 'bots/roster-A', size: [2880, 1880], crop: '130,190,760,650', alt: 'The Bots roster: asks waiting, each answerable in place.' },
          cap: 'The asks you set, on top of the roster, answerable in place.',
        } },
      { id: 'reach', label: 'Reach', icon: 'channels', title: 'Anyone you invite can reach it',
        say: 'Bring Scout into a Discussion with your team or connect it to a Slack channel. It answers there with the same memory and setup.',
        focus: ['scout', 'disc', 'slack', 'mac'],
        flows: [
          { link: 'ld', dir: -1, kind: 'talk', at: 0.2, label: '@Scout' }, { link: 'ld', dir: 1, kind: 'talk', at: 1.3 },
          { link: 'lsl', dir: -1, kind: 'talk', at: 2.1, label: 'a question', side: -1 }, { link: 'lsl', dir: 1, kind: 'talk', at: 3.1 },
        ],
        states: [{ at: 0, actor: 'phone', set: { chip: '' } }, { at: 0.2, actor: 'scout', set: { mood: 'working', chip: 'Working' } }],
        shot: { cap: 'discussion.hero', crop: '342,612,1206,747', alt: 'A Discussion with two people and two agents.', narrow: { crop: '333,594,1467,774' } },
        cap: 'A Discussion: people and agents in one conversation.' },
      { id: 'copy', label: 'Copy', icon: 'team', title: 'Give Jules a copy',
        say: 'Jules gets the setup, picks his own machine and makes it his. Your sign-ins and credential values stay with you.',
        focus: ['scout', 'copy', 'jules', 'you'],
        flows: [
          { link: 'lc', dir: 1, kind: 'copy', at: 0.3, dur: 1.4, label: 'a copy' },
          { link: 'lj', dir: 1, kind: 'job', at: 2.3, label: 'his first task', side: -1, shift: -0.22 },
        ],
        states: [
          { at: 1.2, actor: 'you', set: { chip: 'Credentials stay here', chipN: 'Keys stay here', tone: 'ok' } },
          { at: 1.8, actor: 'copy', set: { mood: 'done', chip: 'New' } },
          { at: 3.4, actor: 'copy', set: { mood: 'working', chip: 'Working' } },
          { at: 3.6, actor: 'scout', set: { mood: 'done', chip: 'Done' } },
        ],
        shot: { phone: 'bots.hero-phone', alt: 'Scout as a template on a phone: what a copy carries, with Share and Publish.' },
        cap: 'What a copy carries, with Share and Publish.' },
    ],
  },
  recap: 'In one breath: a Bot is a session with a face, instructions, memory and skills, on a machine you choose. <span>It works on its own while you are away, asks only where you want a say, answers wherever you invite it, and hands a teammate a copy of itself.</span>',

  /* Act 2 · watch it happen once (the flow lane's story, its beats and crops, four of five) */
  story: {
    kicker: 'One Bot, start to finish',
    title: FLOW.story.title,
    note: FLOW.story.note,
    beats: [
      pick(1),
      pick(2),
      pick(3, { title: 'A week later, it is still at it.', line: 'It kept reviewing all week on its own. The few things you asked to approve wait on top of the roster, and you answer them right there.', label: 'Your say, in place' }),
      pick(4),
    ],
  },

  /* Act 3 · make it yours (the play lane's questions and Bots, plus when it should ask) */
  choose: {
    title: 'Three choices, and the Bot you would get.',
    lead: 'job',
    questions: [
      { ...PQ('job'), q: 'What should it do?', options: PQ('job').options.map((o) => ({ ...o, ...PLAY.play.bots[o.id] })) },
      { ...PQ('where'), q: 'Where should it work?' },
      { key: 'ask', q: 'When should it ask you?', fact: 'Asks you', options: [
        { id: 'auto', label: 'Only when it is stuck', value: 'Only when stuck', icon: 'bot', mode: 'auto', say: 'It works on its own and tells you what it did.' },
        { id: 'ask', label: 'Before anything ships', value: 'Before it ships', icon: 'bell', mode: 'ask', say: 'It asks on your phone before anything goes out, and waits for your answer.' },
      ] },
    ],
    card: { kind: 'bot', label: 'Your Bot', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything a Bot can do',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Who it is', proof: { moods: [['quiet', 'Resting'], ['working', 'Working'], ['needsYou', 'Needs you'], ['done', 'Done']], bot: 'scout' }, items: [
        { t: 'Its own face', d: 'A body and colour you recognise, set to Lively, Reactions only or Still.', icon: 'bot', lights: ['scout'] },
        { t: 'Its own instructions', d: 'A persona and the rules it follows on every task.', icon: 'plan', lights: ['scout', 'instr'] },
        { t: 'A memory you can read', d: 'One memory document, and a view of what applies right now.', icon: 'bookmark', lights: ['scout', 'mem'] },
      ] },
      { title: 'Where it works', items: [
        { t: 'A place to run', d: 'Choose the machine and the agent when you create it.', icon: 'machines', lights: ['scout', 'mac'] },
        { t: 'Starts like any session', d: 'A New Bot stays an editable draft until you send the first task.', icon: 'chat', lights: ['you', 'scout'] },
        { t: 'Works while you are away', d: 'It keeps going on its machine and asks only where you set it to.', icon: 'clock', lights: ['scout', 'mac', 'phone'] },
      ] },
      { title: 'Sharing it', items: [
        { t: 'Give a copy', d: 'Hand a teammate the setup. Credential values stay with the owner.', icon: 'team', lights: ['scout', 'copy', 'jules'] },
        { t: 'Templates', d: 'Preview one, choose where it runs, review its setup and start.', icon: 'apps', lights: ['copy', 'jules'] },
        { t: 'Publish to the Store', d: 'Share a template with everyone who could use it.', icon: 'heart', lights: ['scout'] },
        { t: 'Updates on your terms', d: 'Review each new version section by section, or stop following.', icon: 'branch', lights: ['copy'] },
        { t: 'Reach it anywhere', d: 'Bring it into a Discussion or a channel; it answers with the same memory.', icon: 'channels', lights: ['scout', 'disc', 'slack'] },
      ] },
    ],
  },
  works: {
    title: 'Runs on the agent you choose',
    lede: 'Scout is Claude Code here. Your Bots can run on any of these, each with its own account.',
    center: 'scout',
    items: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { mark: 'opencode', label: 'OpenCode' }, { mark: 'cursor', label: 'Cursor' }],
  },
  cta: {
    title: 'Give your next recurring job a&nbsp;Bot.',
    text: 'Install Happier, start a New Bot on your own machine and send it the first task. It will still be there tomorrow, and so will everything it learned.',
    gather: ['scout', 'you', 'mac', 'disc', 'slack', 'jules'],
  },
};
