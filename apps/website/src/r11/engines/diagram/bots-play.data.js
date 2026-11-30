// Bots, concept "play" (R10-EXPLORE-PLAY). The visitor answers three questions and the page shows the Bot they would get.
// Pictures: real captures (../r4/assets/real, accepted) and the bots-next-1121 lab's recommended frames
// (assets/lab/bots, listed in assets/lab/MANIFEST.md for replacement before launch). Never a drawn app screen.
import { desk, phone } from './pics.js';

const LAB = (f, crop, alt, o) => desk(`assets/lab/bots/${f}`, [2880, 1880], crop, alt, o);
const REAL = (stem, crop, alt, o) => desk(`../r4/assets/real/${stem}`, [2880, 1800], crop, alt, o);
const LABMON = (f, size, crop, alt, o) => desk(`assets/lab/monitoring/${f}`, size, crop, alt, o);

// The laptop line icon (no laptop in DOT_ICONS); the same 24-unit subset doticon.js paints.
const LAPTOP = '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19.5h20"/>';
const PERSON = '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1-4.2 4-6.5 7.5-6.5s6.5 2.3 7.5 6.5"/>';

export default {
  slug: 'bots',
  title: 'A teammate for the work that keeps coming&nbsp;back.',
  lede: 'Answer three questions and meet the Bot you would get: its face, its job, the machine it works on and the screens you would use with it.',
  note: 'Pictures are the app with demo data.',

  play: {
    kind: 'bot',
    label: 'Your Bot',
    questions: [
      { key: 'job', fact: 'Job', options: [
        { id: 'review', label: 'Review every pull request', value: 'Pull requests', icon: 'branch' },
        { id: 'release', label: 'Run the release checklist', value: 'Releases', icon: 'rocket' },
        { id: 'support', label: 'Answer support questions', value: 'Support', icon: 'chat' },
        { id: 'docs', label: 'Keep the docs current', value: 'Docs', icon: 'markdown' },
      ] },
      { key: 'where', fact: 'Works on', options: [
        { id: 'laptop', label: 'This laptop', value: 'This laptop', icon: LAPTOP },
        { id: 'desktop', label: 'A spare desktop', value: 'A spare desktop', icon: 'machines' },
        { id: 'cloud', label: 'A cloud VM', value: 'A cloud VM', icon: 'cloud' },
      ] },
      { key: 'who', fact: 'Answers', options: [
        { id: 'me', label: 'Just me', value: 'Just you', icon: PERSON },
        { id: 'team', label: 'My team', value: 'Your team', icon: 'team' },
        { id: 'slack', label: 'A Slack channel', value: 'A Slack channel', icon: 'channels' },
      ] },
    ],
    // Who the Bot is, by job. Faces are the app's renderer (cast.js); names match the screens below.
    bots: {
      review: { face: 'scout', palette: 'daybreak', name: 'PR reviewer', job: 'Reviews the pull requests you are asked to look at and drafts the comments for you to send.' },
      release: { face: 'atlas', palette: 'indigo', name: 'Release captain', job: 'Gets each release out the door: the build, the notes, the smoke test and your go-ahead.' },
      support: { face: 'remy', palette: 'sand', name: 'Support desk', job: 'Drafts replies to support questions and sends them once you approve.' },
      docs: { face: 'fern', palette: 'moss', name: 'Docs keeper', job: 'Keeps the docs in step with what merged, and asks when a page needs a decision.' },
    },
    steps: [
      { q: 'job', title: 'What should your Bot do?', icon: 'bot',
        show: (s) => ({
          review: { layout: 'desk', pics: [LAB('first-A', [1010, 196, 1480, 964], 'PR reviewer’s first minute: it asks which repositories to watch, reviews #2481 and asks to connect GitHub before it posts the comment.', { focus: [0, 0] })] },
          release: { layout: 'desk', pics: [LAB('list-B', [1016, 200, 1484, 640], 'Release captain started three workers for rc.2 and asks before sending the build to 38 TestFlight testers.')] },
          support: { layout: 'desk', pics: [LAB('roster-A', [132, 630, 760, 250], 'Support desk asks to send a refund reply to @mara in #help, with Send reply, Edit and Open.', { flat: true })] },
          docs: { layout: 'desk', pics: [LAB('roster-A', [132, 872, 760, 310], 'Docs keeper asks whether to rewrite the Channels page now or wait for the freeze, its suggestion marked.', { flat: true })] },
        })[s.job],
        say: (s) => ({
          review: 'On day one it says hello, asks which repositories to watch and starts on the pull request waiting for you. Nothing is posted to GitHub until you say so.',
          release: 'It runs the checklist, starts workers for the build, the notes and the smoke test, and asks you before anything ships.',
          support: 'It drafts the reply in the voice you gave it and waits. One press sends it, or edit it first.',
          docs: 'When a merge leaves a page behind, it asks how you want to handle it, with the answer it would pick marked.',
        })[s.job] },
      { q: 'where', title: 'Where should it work?', icon: 'machines',
        show: (s) => ({
          laptop: { layout: 'desk', pics: [LAB('make-A', [960, 512, 964, 862], 'Make your own PR reviewer: a name and face, Runs on MacBook Pro with Claude Code, and what it comes with.')] },
          desktop: { layout: 'duo', pics: [REAL('machines-settings.hero', [630, 350, 1630, 1220], 'Machines: a Mac Studio with no work running next to a busy MacBook Pro, and the Mac Studio’s vitals.'), phone('computer.hero-phone', 'A machine’s real desktop on a phone, with Take control.')] },
          cloud: { layout: 'duo', pics: [LABMON('monB-b2', [2880, 2568], [1191, 1915, 608, 430], 'hetzner-fsn1, a Hetzner CX42 with 8 cores and 16 GB: CPU 41%, memory 33%, 9 services.', { flat: true }), phone('computer.hero-phone', 'A machine’s real desktop on a phone, with Take control.')] },
        })[s.where],
        say: (s) => ({
          laptop: 'Pick the machine and the agent when you make it. It works on your laptop, with your tools and your sign-ins.',
          desktop: 'Put it on the desktop in the corner and keep your laptop free. Watch its screen, or take over, from your phone.',
          cloud: 'A cloud VM keeps it working while your laptop sleeps, and its load sits next to everything else you run.',
        })[s.where] },
      { q: 'who', title: 'Who can reach it?', icon: 'team',
        show: (s) => ({
          me: { layout: 'tall', pics: [LAB('roster-A', [128, 190, 762, 1000], 'The Bots roster: three asks that need you, each answerable in place: an approval, a reply to send and a question.')] },
          team: { layout: 'phones', pics: [phone('discussion.hero-phone', 'A launch room with two people and a Bot whose draft waits for approval.'), phone('machine-share.hero-phone', 'Who can use the machine: Jules can use it, Alex can manage it.')] },
          slack: { layout: 'phone', pics: [phone('channels.hero-phone', 'Channels: Discord, email, a Slack channel and Telegram, each linked to a session.')] },
        })[s.who],
        say: (s) => ({
          me: 'Its questions and approvals come to you on your phone, desktop and browser, and you answer them right where they appear.',
          team: 'Bring it into a team conversation, or share the machine it runs on. You choose who can use it and who can manage it.',
          slack: 'Link a Slack channel and people ask it there. Its answers go back to the channel, and you can read along in Happier.',
        })[s.who] },
      { title: 'Next week, it remembers', icon: 'clock',
        show: () => ({ layout: 'desk', pics: [LAB('living-A', [684, 206, 1300, 586], 'Release captain after “always ask before TestFlight”: Memory updated, 2 added and 1 changed, with Undo.')] }),
        say: (s, B) => `Open ${B.name} again and the conversation, its memory and its setup are where you left them. When it learns something, it shows you what changed${s.job === 'release' ? '' : ', as Release captain does here'}, and Undo takes it back.` },
    ],
  },

  details: {
    title: 'The details that make it yours',
    cast: {
      title: 'A face you will know across a busy list',
      text: 'Pick a body and a colour, and choose how it reacts while it works. Reduce Motion is always respected.',
      bots: [['crab', 'Scout'], ['robot', 'Atlas'], ['octopus', 'Pip'], ['cat', 'Cleo'], ['ufo', 'Nova'], ['bean', 'Fern'], ['ghost', 'Echo'], ['pup', 'Remy']],
    },
    cards: [
      { title: 'Start from a template', text: 'See a sample of its work before you make it, what it does first, and what it comes with. Triggers start off; connections wait until it needs them.', show: { layout: 'desk', pics: [LAB('gallery-T', [1050, 120, 1414, 830], 'The PR reviewer template: a sample from its chat, what it does first, and Make my own.')] } },
      { title: 'Hand someone a copy', text: 'Turn a good Bot into a template and give it to a teammate. They get the instructions and skills you choose; your memory and sign-ins stay with you.', show: { layout: 'desk', pics: [REAL('bots.hero', [1690, 556, 590, 470], 'What a teammate gets from Scout’s template: their own Bot, a general copy of the instructions, one rule and one skill. Not included: the author’s memory, conversations, files, Machines and sign-ins.', { flat: true })] } },
    ],
  },
  cta: { title: (B) => `Make your ${B.name}.`, text: 'Install Happier, start a New Bot and send it the first task. It will still be there tomorrow, and so will everything it learned.' },
};
