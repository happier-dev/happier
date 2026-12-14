// R10-EXPLORE-FLOW · Bots. The page is one Bot's story, shown on its real screens, then what makes it better, then the
// practical parts (capabilities, works with and the start call come from features/bots.js, read only).
// Pictures: `src` is relative to r10/ (the page sets <base href="../../">), with -dark/-light.webp. `w`/`h` are the frame's
// size in its own 1x units; `crop` and `spot` are [x, y, w, h] in those units. Lab frames are bots-next-1121 ★ variants
// rendered at 2x (assets/lab/MANIFEST.md); real captures come from r4/assets/real.
const LAB = 'assets/lab/bots/';
const REAL = '../r4/assets/real/';
const wide = (name, crop, spot, label) => ({ src: LAB + name, w: 1440, h: 940, crop, spot, label, lab: true });
const tall = (name, crop, spot, label) => ({ src: LAB + name + '-390', w: 390, h: 844, crop, spot, label, lab: true });

export default {
  slug: 'bots',
  title: 'A teammate for the work that keeps coming&nbsp;back.',
  lede: 'Give a recurring job its own Bot, with a face, a machine and a memory. Here is one, from the first minute to the copy a teammate makes their own.',
  story: {
    kicker: 'One Bot, start to finish',
    title: 'A PR reviewer, from Monday to the week after',
    note: 'The Bots and repositories are made up. Every screen is the app’s own design.',
    beats: [
      { time: 'Mon 9:00', station: 'Pick', t: 0.03,
        title: 'Pick the job.',
        line: 'Start from a template that shows its work before you commit, or from a blank Bot. This one reviews the pull requests you are asked to look at.',
        desk: wide('gallery-B', [440, 140, 770, 600], [634, 381, 552, 224], 'It shows its work first'),
        phone: tall('gallery-B', [0, 100, 390, 420], [12, 222, 366, 44], 'The job') },
      { time: 'Mon 9:01', station: 'Make', t: 0.2,
        title: 'Give it a face and a machine.',
        line: 'Name it, keep the face or shuffle it, and choose where it runs: your MacBook Pro, with Claude Code. Nothing to connect yet.',
        desk: wide('make-A', [470, 250, 500, 440], [502, 428, 438, 62], 'Where it runs'),
        phone: tall('make-A', [0, 400, 390, 420], [20, 528, 350, 48], 'Where it runs') },
      { time: 'Mon 9:03', station: 'Work', t: 0.4,
        title: 'It says hello and gets to work.',
        line: 'One question, then the pull request already waiting on you. It asks for GitHub at the moment it needs it, and posts only what you approve.',
        desk: wide('first-A', [505, 160, 740, 420], [518, 437, 720, 132], 'GitHub, when it needs it'),
        phone: tall('first-A', [0, 330, 390, 420], [12, 594, 366, 144], 'GitHub, when it needs it') },
      { time: 'Next Mon', station: 'Return', t: 0.62,
        title: 'A week later, it is where you left it.',
        line: 'Every Bot lives in one roster. Whatever needs you sits on top, and you can answer it right there, without opening the conversation.',
        desk: wide('roster-A', [40, 150, 560, 470], [104, 274, 262, 38], 'Answer in place'),
        phone: tall('roster-A', [0, 160, 390, 420], [40, 268, 200, 36], 'Answer in place') },
      { time: 'Next Fri', station: 'Share', t: 0.86,
        title: 'Hand a teammate a copy.',
        line: 'Turn a good Bot into a template. Choose what travels: its instructions, rules from its memory, its skills. Your memory, files and sign-ins stay yours.',
        desk: { src: REAL + 'bots.hero', w: 1440, h: 900, crop: [330, 175, 795, 520], spot: [855, 292, 266, 207], label: 'What a copy carries' },
        phone: { src: REAL + 'bots.hero.screen', w: 390, h: 845, crop: [0, 400, 390, 440], spot: [16, 728, 358, 34], label: 'Give a copy' } },
    ],
    end: { line: 'From a template to a teammate’s copy.', soft: 'One conversation the whole way.' },
  },
  details: {
    title: 'What makes a Bot worth keeping',
    items: [
      { title: 'Memory you can read, and undo.', line: 'Tell it something once and it shows exactly what it remembered. One press takes it back.',
        pic: { src: LAB + 'living-A-390', w: 876, h: 954, crop: [42, 262, 372, 230], lab: true } },
      { title: 'Automations that start off.', line: 'A template suggests schedules and triggers. Each one waits until you turn it on.',
        pic: { src: LAB + 'living-A-390', w: 876, h: 954, crop: [462, 380, 372, 230], lab: true } },
      { title: 'A face you will spot in a busy list.', line: 'Every Bot gets a body and a colour, and reacts while it works: Lively, Reactions only or Still.',
        faces: ['scout', 'atlas', 'pip', 'cleo', 'nova', 'fern'] },
    ],
  },
};
