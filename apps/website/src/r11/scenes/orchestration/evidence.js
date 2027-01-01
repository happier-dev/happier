// What studies and builders have found out about many agents at once: eight questions, each with its experiment played again, what speaks for and against it, what nobody has
// tested, and the nine sources with their limits. Read between 29 and 31 December 2026: the four company articles in full (Letta's from a saved copy of the
// page), of the five papers on arXiv the abstract, the main results and the limits, not every appendix. Numbers stand beside what was measured. None of them used Happier, and the page says so. Add a source here only after reading it; /studies has all of them.
import { AGREE, CONFLICT, FINANCE, KINDER, LETTA, PLANNING, RULES, TWENTY } from '../studies/experiments.js';
import { replay } from '../studies/replay.js';

const SRC = {
  letta: 'Letta', cooper: 'CooperBench', google: 'Google Research, DeepMind and MIT', msr: 'Microsoft Research and UC Berkeley', sales: 'Salesforce', cursor: 'Cursor', cognition: 'Cognition', anthropic: 'Anthropic', diverse: 'National University of Singapore and CUHK-Shenzhen',
};
const at = (id) => `<a href="#src-${id}">${SRC[id]}</a>`;

export const QUESTIONS = [
  ['Where they agree', [
    ['side-by-side', 'Split only what can be done side by side',
      `${at('google')} gave one agent and several kinds of teams the same budget. When a question about finances could be split up, a team with a lead scored 81% higher than one agent. In a planning game where each step needs the one before, every team did worse, by 39 to 70%. When they repaired real code, every team did a little worse as well.`,
      `${at('msr')}: three agents on one and the same puzzle got further than three that knew nothing of each other. Nobody had split anything. So sharing what you find can be a reason for a team, too.`,
      'An agent does small things itself. It brings in helpers for parts that don’t wait for each other, or that need another skill, another computer or a check.',
      'Say “do this alone”, or name the agents you want.'],
    ['who-first', 'First say who does what',
      `${at('cooper')}: when two coding agents told each other their plan in the very first message, 29% of the runs had a merge conflict. Otherwise it was 52%. ${at('anthropic')} saw helpers with vague instructions do the same search twice.`,
      'In the same CooperBench, fewer conflicts didn’t lead to more finished tasks. A plan makes for less mess. It doesn’t make the work right.',
      'The lead says in two or three lines how it splits a big job. Then each helper gets a part of its own.',
      'See the plan first and change it. Or save a split that worked as a Crew.'],
    ['when-finished', 'Say when it’s finished',
      `${at('sales')} let four agents vote on whether they were done. They used a third to a half fewer tokens and solved about as many tasks. Without that, every run went on until its time was up.`,
      `${at('cursor')} once wanted every change to be flawless before it went in, and everything slowed down. They let small faults pass and cleaned up at the end.`,
      'A goal can have a check. A repair is tried three times, then you’re asked. Agents that only answer each other pause after five turns.',
      'The check, the number of tries and turns, and a limit in tokens or money.'],
  ]],
  ['Where they don’t', [
    ['should-they-talk', 'Should helpers talk to each other?',
      `${at('letta')} let Claude Opus 5.5 speed up another model’s answers. When helpers could write to each other, it got 42% faster. When the lead wrote them a program, 33%. When they only reported to the lead, 13%. ${at('msr')} found it helps, too, if progress can be measured.`,
      `In ${at('cursor')}’s final design, hundreds of workers “don’t communicate with any other planners or workers”. In ${at('cooper')}, talking didn’t get more tasks done. At ${at('sales')}, strong models did about as well with pull requests as their only way to talk, on two of three tests.`,
      'Results go to the lead, and helpers of one lead can also find each other and write to each other.',
      'For a search, tell the lead: “Let them tell each other what they’ve ruled out.” Or put them all in one <a href="/features/discussions">Discussion</a>.'],
    ['lead-or-equals', 'A lead, or all equals?',
      `At ${at('google')}, agents that worked on their own let mistakes grow 17-fold, and with a lead only 4-fold. By itself, that didn’t explain who did better in the end. ${at('cursor')}’s twenty equals with one shared file slowed “to the throughput of 1-3”. ${at('cognition')} calls networks of agents that negotiate “mostly a distraction”.`,
      `The teams at ${at('msr')} had no lead, and they beat agents that worked alone. In the Google study, equals did a little better at searching the web than a team with a lead.`,
      'A big job has one lead, and a lead can have leads of its own.',
      'No lead at all: two sessions can <a href="/features/agent-communication#who">simply ask each other</a>, or meet in a Discussion.'],
    ['who-writes', 'One of them writes, or everybody?',
      `${at('cognition')} has several agents think and one of them write: it works best when “writes stay single-threaded”.`,
      `${at('cursor')} had hundreds write at the same time for a week, each in a copy of its own. And at ${at('sales')}, a shared folder doubled the score of one model on one test, and helped smaller ones only now and then.`,
      'Both work. A lead chooses for its helpers unless you’ve said what you want.',
      '<a href="/features/parallel-agents#choose">One folder, a worktree each or a sandbox each</a>.'],
    ['who-checks', 'Does somebody else have to look at it?',
      `${at('cognition')}’s reviews worked best when writer and reviewer “do not share any context beforehand”.`,
      `${at('cursor')} took its judge out again, to keep things simple. The one agent that checked every merge had become “an obvious bottleneck”.`,
      'A lead can have a part checked by somebody who didn’t write it. That reviewer starts fresh and only reads.',
      'After every turn, on a pull request, for some files, or not at all. <a href="/features/reviews">How reviews work</a>.'],
    ['alone-first', 'Think alone first, or together?',
      `${at('diverse')} had groups of agents think up research proposals. With a lead in the group, helpers began by agreeing in about 61% of sessions, and pushed back in under 1%.`,
      `In the same paper, groups that read each other from the start ended up with more different ideas than those who first wrote alone. And at ${at('msr')}, sharing helped, though each began with an idea of its own.`,
      'For Fresh opinions, everybody answers without seeing the others. Then you compare.',
      'Fresh opinions, a debate, or a panel that plans together. <a href="/features/discussions#rounds">Ways to discuss</a>.'],
  ]],
];

export const UNTESTED = [
  ['Happier', 'None of them used it. They looked at similar ways of working, with other programs. That’s a good reason to do it like this, and no proof that it’s best for your work.'],
  ['You, over weeks', 'In most tests a model plays the person, one that knows everything and always answers. We found no study that followed how well real people look after several agents for weeks.'],
  ['A thousand, for the same money', 'Above 17 agents, nearly every test was run by the makers of the system. None set hundreds beside one at the same cost.'],
  ['Everyday work', 'Most coding tests repair one bug, or build a program again from nothing. A project that’s three years old, with customers waiting, is hardly ever in there.'],
  ['A sandbox, with and without', 'We found no study that let the same attacks loose on coding agents, once with a sandbox and once without.'],
  ['Our numbers', 'Five turns, two minutes, ten minutes, three tries. We chose them ourselves, and no study gave them to us. That’s why you can change every one.'],
];

/** Who, what they tried, what came out, what of Happier it speaks for, what it doesn't, and what to keep in mind. */
export const SOURCES = [
  ['letta', 'Studying Swarm Architectures', 'Letta, 29 December 2026', 'https://www.letta.com/blog/studying-swarm-architectures/',
    'Three ways to organise a lead with workers, with three strong models, on two long tasks: making a model answer faster, and turning old work into memory.',
    'Workers that could write to each other came first on average. A program written by the lead came second and kept the cost under control best. Workers that only reported to the lead came last on both tasks.',
    'A lead with helpers, helpers that can reach each other, and <a href="/features/workflows">Workflows</a> for work in fixed steps.',
    'Sending results only to the lead. That’s how most jobs in Happier begin.',
    'Letta doesn’t say how often it ran each setup. It compared three different programs, so talking may not explain all of it. With one model, the program did better than talking on the memory task.'],
  ['msr', 'Scaling Discovery through Test-Time Communication', 'Microsoft Research and UC Berkeley, September 2026', 'https://arxiv.org/abs/2609.21032',
    'Teams of three to five agents without a lead, which shared what they found, against the same number that didn’t know of each other. Puzzle games, packing shapes, shrinking a small model.',
    'Teams solved more, and some games that no single agent ever solved. With little to spend, they did worse. On ordinary tasks in a terminal, two that talked were no better than two tries.',
    'Letting <a href="/features/software-factory#attempts">attempts compete</a> when there’s a number to beat.',
    'Always having a lead. Theirs had none.',
    'Most of the gain on the puzzles comes from four of 25 games. For the longest runs there were only a few teams.'],
  ['google', 'Towards a Science of Scaling Agent Systems', 'Google Research, Google DeepMind and MIT, December 2025', 'https://arxiv.org/abs/2512.08296',
    'One agent and four kinds of teams, 260 setups with equal budgets, on six kinds of work: finance questions, web research, office tasks, a planning game, repairing code and work in a terminal.',
    'It depends on the task. Splitting up helped a lot with finances, a little with web research and in the office, and hurt every time in the planning game. At repairing code, the best team did 2% worse than one agent, and the worst 15%.',
    'One agent for work that goes step by step, and a lead that looks at results before they’re put together.',
    'Adding agents to a job one agent already does well. There, more of them made it worse.',
    'Up to nine agents, and mostly three or four. For code and the terminal there were only 20 tasks each. It’s the third version of the paper, from April 2026.'],
  ['cooper', 'CooperBench', 'Stanford University and SAP, January 2026', 'https://arxiv.org/abs/2601.13295',
    'Over 600 coding tasks. Two agents build one feature each, in the same code, and can send each other messages.',
    'On average, pairs did about 30% worse than one agent that built both. Messages led to fewer clashes, but not to more finished tasks. In a small extra test, three did worse than two, and four worse still.',
    'Saying first who does what, and one agent for two features that touch each other.',
    'The idea that questions help by themselves. Pairs that asked more had more clashes.',
    'There was no lead, only equals. The models are from 2025.'],
  ['sales', 'Decentralized Agent Swarms: How Do Agents Communicate and Coordinate?', 'Salesforce AI Research, December 2026', 'https://arxiv.org/abs/2612.31265',
    'Up to eight coding agents without a lead, four models, five sets of tasks, with more or fewer ways to talk.',
    'How they were organised mattered more than how much they could say. One owner for each piece meant less double work. A vote on when to stop saved a third to a half of the tokens.',
    'One owner for each piece, and a clear end.',
    'Expecting much from more messages. The strongest models hardly gained from them.',
    'It’s the first version of the paper. The rules about owners and stopping were tried with four agents of one model. It says nothing about teams with a lead.'],
  ['cursor', 'Towards self-driving codebases', 'Cursor, 5 February 2026', 'https://cursor.com/blog/self-driving-codebases',
    'A web browser, written by agents over a week. They tried four designs, one after the other.',
    'Equals with a shared file got in each other’s way. One lead that did everything was “overwhelmed”. In the end, planners only plan, can have planners below them, and hundreds of workers do one task each.',
    'A lead that keeps its hands free, leads below a lead, and a copy of the code for each worker.',
    'Helpers that write to each other, and an agent that checks every change. They dropped both.',
    'It’s a report about building something, not a test with a comparison. The result wasn’t meant to be used.'],
  ['cognition', 'Multi-Agents: What’s Actually Working', 'Cognition, 22 April 2026', 'https://cognition.com/blog/multi-agents-working',
    'What they learned from running their coding agent Devin for customers.',
    'Three things work: a reviewer that starts fresh, asking a second strong model when it gets tricky, and a manager that hands out work and puts it together.',
    'Fresh reviewers, <a href="/features/reviews">second opinions</a>, and one combined answer from the lead.',
    'Many agents that write at the same time. They’re careful about that.',
    'Experience from one company with one product, with few numbers. How a helper should tell the others about something it found, they call an open question.'],
  ['anthropic', 'How we built our multi-agent research system', 'Anthropic, 13 June 2025', 'https://www.anthropic.com/engineering/multi-agent-research-system',
    'A lead with helpers that search the web side by side, against one agent, on their own set of research questions.',
    'The team did 90% better. It also used about 15 times as many tokens as a chat. Each helper needs a goal, a form for the answer and clear borders.',
    'Few helpers for a small question, more for a big one, and results that are kept outside the chat.',
    'Bringing a team to most coding tasks. They write that those have “fewer truly parallelizable tasks than research”.',
    'It’s their own product, tested on their own questions, with models from 2025.'],
  ['diverse', 'Diversity Collapse in Multi-Agent LLM Systems', 'National University of Singapore and CUHK-Shenzhen, April 2026', 'https://arxiv.org/abs/2604.18005',
    'Groups of agents that think up research ideas together, in different forms of discussion.',
    'Groups with a lead or with set roles had fewer different ideas than equals, and were hardly better judged. Each further agent brought less that was different.',
    'Fresh opinions, where each one answers without seeing the others.',
    'A lead that says early on what it thinks.',
    'It’s about ideas, not about code. The abstract praises writing alone first. In the appendix, those groups ended below groups that read each other from the start.'],
];

/** What was tried, as a picture: one or two experiments for each question. */
const SHOW = {
  'side-by-side': [FINANCE, PLANNING],
  'who-first': [CONFLICT],
  'when-finished': [RULES],
  'should-they-talk': [LETTA],
  'lead-or-equals': [TWENTY],
  'who-writes': [{ title: 'Rebuilding programs, eight agents: tests passed', unit: (v) => `${v}%`, sum: '<b>One folder for all of them, twice the score.</b> With one model, on one of five tests.', arms: [['apart', 8, 'A folder each', 19.1, 'Eight agents, each in a folder of its own: 19.1%.', 'base'], ['shared', 8, 'One folder', 37.9, 'Eight agents in one shared folder: 37.9%.', 'yes']] }],
  'who-checks': [KINDER],
  'alone-first': [AGREE],
};
const part = (h, t) => `<div><dt>${h}</dt><dd>${t}</dd></div>`;
export const questions = QUESTIONS.map(([group, list]) => `<div class="ev"><h3>${group}</h3>${list.map(([id, q, pro, con, us, you]) => `<article class="ev__q" id="${id}" data-k="${SHOW[id].length}"><h4>${q}</h4><div class="ev__x">${SHOW[id].map(replay).join('')}</div><dl>${part('Speaks for it', pro)}${part('Speaks against it', con)}${part('In Happier', us)}${part('Your choice', you)}</dl></article>`).join('')}</div>`).join('');
export const untested = `<ul class="ev-un">${UNTESTED.map(([b, t]) => `<li><b>${b}</b><span>${t}</span></li>`).join('')}</ul>`;
export const sources = `<div class="ev-src">${SOURCES.map(([id, title, by, href, tried, found, fits, not, mind]) => `<details id="src-${id}"><summary><span><b>${title}</b><small>${by}</small></span></summary><dl>${part('What they tried', tried)}${part('What came out', found)}${part('Fits how Happier works', fits)}${part('Speaks for another way', not)}${part('Keep in mind', mind)}</dl><p><a href="${href}" rel="noopener">Read it yourself →</a></p></details>`).join('')}</div>`;
/** A link to a source opens it. */
export function mountSources(section) {
  const open = (id) => { const d = id ? section.ownerDocument.getElementById(id) : null; if (d?.matches('.ev-src details')) d.open = true; };
  open(section.ownerDocument.location?.hash.slice(1)); section.ownerDocument.addEventListener('click', (e) => { const a = e.target.closest?.('a[href^="#src-"]'); if (a) open(a.getAttribute('href').slice(1)); });
}
