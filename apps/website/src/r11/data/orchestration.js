// Orchestration (/features/orchestration): how Happier runs a big job unless somebody says otherwise, why, and what can be changed. Live scenes
// (../scenes/orchestration): light bulbs, the app with four requests, a table of cactuses, a one-man band, a loose hamster, a lampshade, one enormous pencil, and
// the card a big job starts from. Truth: HAPPIER_WORKING_WITH_HELPERS_V1 (systemPromptBaseV1.ts: small work itself; two or three lines, then start; helpers only
// for parts that don't depend on each other; a Workflow for many similar items; one combined answer), leveledSettingsV1.ts (start values), docs
// sessions/orchestrator, agents/roles (Hands-off), agents/crews, extras/automations (Fresh opinions, Debate, Parallel implementations), code/reviews;
// .project/plans/2026-12-27-agents-at-work CONTRACT §3 and 07 U7 (the start card). Studies: ../scenes/orchestration/evidence.js, with what speaks
// for another way; all of them are on /studies. Leading and crews are told on Agent swarms, asking on Agents that ask, folders and computers on Parallel agents.
import { facts } from '../scenes/markup.js';
import * as band from '../scenes/orchestration/band.js';
import * as bulbs from '../scenes/orchestration/bulbs.js';
import * as cactus from '../scenes/orchestration/cactus.js';
import { mountSources, questions, sources, untested } from '../scenes/orchestration/evidence.js';
import { mountReplays } from '../scenes/studies/replay.js';
import * as hamster from '../scenes/orchestration/hamster.js';
import * as lampshade from '../scenes/orchestration/lampshade.js';
import * as pencil from '../scenes/orchestration/pencil.js';
import * as runs from '../scenes/orchestration/runs.js';
import * as which from '../scenes/orchestration/which.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, then the same three things each time: what happens by itself, why, and what you can choose instead. */
const scene = (s, self, why, choice, ...links) => ({ type: 'custom', html: `${s.html}${facts([['By itself', self], ['Why', why], ['Your choice', choice]])}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
const table = (name, heads, rows) => `<div class="tb"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const CHOICES = table('What you can change about how a job runs', ['', 'How it starts', 'What else you can choose'], [
  ['A big job', 'Starts right away, with two or three lines on who does what', 'Show me the plan first'],
  ['Who does it', 'The agent, model and account of the session you ask', 'Another agent, model, account or computer for each helper, or a <a href="/features/agent-swarms#crew-shape">Crew</a>'],
  ['How many at once', 'As many as your computers can carry', 'A number for the whole job'],
  ['When a computer is full', 'Processor above 90%, or less than 10% of its memory free, for two minutes', 'Other numbers'],
  ['Where they work', 'The lead decides', '<a href="/features/parallel-agents#choose">One folder, a worktree each or a sandbox each</a>'],
  ['May the lead write code?', 'Any session may. The Orchestrator role only reads and leads', 'Switch <b>Hands-off</b> on or off, for any role'],
  ['A helper’s question', 'About wording or pictures: its lead looks first. Everything else comes to you', 'All of them to you. <a href="/features/agent-communication#whose">Who answers what</a>'],
  ['Small messages between agents', 'Go in together, every two minutes', 'One, five or ten minutes, or each by itself'],
  ['A helper goes quiet', 'Its lead hears about it after ten minutes', 'Five, 20 or 30 minutes, or never'],
  ['Agents that only answer each other', 'Pause after five turns, and you’re asked', 'Another number, or never'],
  ['A repair that doesn’t work', 'Is tried three times, then you’re asked', 'Another number, or until it works'],
  ['Helpers that start helpers', 'As deep as the work needs', 'How deep, in Settings, Subagents'],
  ['What a job may use', 'No limit', 'So many tokens or so much money, and then a note, a question or a pause'],
  ['Tasks', 'Work is saved as tasks when that helps', 'Always, or only when you ask'],
  ['Your own way', 'Our instructions', 'Your own words in a <a href="/features/agents#roles">Role</a>, a Crew or the lead’s notes'],
]);

export default {
  docs: 'https://docs.happier.dev/sessions/orchestrator',

  look: 'scenes',
  styles: ['scenes', 'studies'],

  hero: {
    layout: 'center',
    title: 'How many agents does it take?<br>Happier works it&nbsp;out.',
    lede: 'One for something small, hundreds if there’s work for hundreds. It says who does what, puts the results together, and you can change every part of&nbsp;it.',
    scene: bulbs.html,
    mount: bulbs.mount,
  },

  sections: [
    {
      id: 'which-way',
      title: 'You say what you need.<br>It picks the way that&nbsp;fits.',
      lede: 'You don’t have to choose between subagents, sessions and workflows. Ask as you always do. The agent works out how the job is best&nbsp;done.',
      ...scene(which,
        'Small things it does itself. Parts that don’t wait for each other get a helper each. Many alike become a Workflow.',
        'Teams do much better at work that splits up, and worse at work that goes step by step. <a href="#side-by-side">What was measured</a>',
        '“Do this alone.” “Use Codex for the tests.” What you say in the message counts.',
        ['/features/workflows', 'See a Workflow run'], ['/features/agent-swarms', 'Lead a whole swarm']),
    },
    {
      id: 'who-does-what',
      title: 'First, who does what.<br>Then everybody&nbsp;starts.',
      lede: 'If nobody says who brings what, you end up with nine of the same. So the lead splits the job first, and every helper gets a part of its&nbsp;own.',
      ...scene(cactus,
        'The lead tells you in two or three lines how it splits the work. Each helper gets one part, and knows what is wanted.',
        'Two agents that said their plan in the first message got in each other’s way far less often. <a href="#src-cooper">CooperBench</a>',
        'Look at the plan first and move things around. Or save a split that worked, and use it again.',
        ['/features/agent-swarms#start', 'See the plan first'], ['/features/parallel-agents#one-each', 'So that nobody does it twice']),
    },
    {
      id: 'hands-free',
      title: 'A lead that leads.<br>And keeps its hands&nbsp;free.',
      lede: 'Whoever plans, builds, checks and answers everybody at once will drop something. Give the lead one job: to know where everything&nbsp;is.',
      ...scene(band,
        'Choose the Orchestrator role, and the session plans, hands out and puts together. It can read everything, and doesn’t touch your files.',
        'At Cursor, one agent that led and did the work was “overwhelmed”. After that, their planners only planned. <a href="#src-cursor">Cursor</a>',
        'Hands-off is a switch, for every role. For a small job, let the lead join in.',
        ['/features/agents#roles', 'Give an agent a role'], ['/features/agent-swarms#crew-tree', 'Leads below a lead']),
    },
    {
      id: 'dead-ends',
      title: '“Not under the sofa!”<br>Nobody looks there&nbsp;twice.',
      lede: 'When several agents search for the same thing, what one of them has ruled out is worth a lot to the others. They can tell each&nbsp;other.',
      ...scene(hamster,
        'Helpers of the same lead can find each other and write to each other. Results still go to the lead.',
        'It helped a lot in two studies about searching and improving. In others it hardly mattered. <a href="#should-they-talk">Both sides</a>',
        'Say it in the job: “Tell each other what you’ve ruled out.” For clearly separate parts, leave it.',
        ['/features/agent-communication', 'How agents ask each other'], ['/features/software-factory#attempts', 'Let three attempts compete']),
    },
    {
      id: 'own-eyes',
      title: 'First everybody looks alone.<br>Then they&nbsp;compare.',
      lede: 'Whoever speaks first sets the tone. If you want to know what several agents really think, ask each of them before they’ve heard the&nbsp;others.',
      ...scene(lampshade,
        'Choose Fresh opinions, and each one answers without seeing the others. Fresh reviewers don’t get the story behind a change either.',
        'With a lead in the group, helpers mostly just agree. And reviews found more when the reviewer came in cold. <a href="#alone-first">What was measured</a>',
        'Fresh opinions, a debate in rounds, or a panel that writes one plan and says where it&nbsp;disagrees.',
        ['/features/discussions#rounds', 'Ways to discuss'], ['/features/reviews', 'Have a change reviewed']),
    },
    {
      id: 'enough',
      title: 'It knows<br>when to&nbsp;stop.',
      lede: 'Anything can be made a little better, all night long. So say what is good enough, and there’s an&nbsp;end.',
      ...scene(pencil,
        'A repair is tried three times. Two agents that only answer each other pause after five turns. Then you’re asked.',
        'Agents that could vote to stop used a third to a half fewer tokens, with about the same result. <a href="#src-sales">Salesforce</a>',
        'A check of your own that has to be met, the number of tries, or how much a job may use.',
        ['/features/goals', 'Say when it’s good enough'], ['/features/agent-swarms#spending', 'Set a limit for a job']),
    },
    {
      type: 'custom',
      id: 'how-it-runs',
      title: 'See how it’s going to run.<br>Change what you&nbsp;like.',
      lede: 'For something big, a card shows what each piece goes through, how many go at once and where. Every word with an arrow can be changed. Try&nbsp;it.',
      html: `${runs.html}${facts([
        ['A suggestion that works', 'It knows how much room your computers have, and what kind of job it is. If it’s fine with you, press Start.'],
        ['While it runs, too', 'Change the number or the computers in the middle of it. It counts for whoever starts next, and nobody is stopped.'],
        ['Only this time, or always', 'What you change on the card is for this job. Your own start values are in Settings.'],
      ])}${more(['/features/agent-communication#your-way', 'The settings, to try out'], ['/features/teams#settings-levels', 'For a Team or a project'])}`,
      mount: runs.mount,
      bleed: true,
    },
    { type: 'custom', id: 'choices', title: 'Everything<br>you can&nbsp;change.', lede: 'The middle column is what we recommend, and what you get if you change nothing. Some of it can also be set for a project or a&nbsp;Team.', html: CHOICES },
    { type: 'custom', id: 'evidence', title: 'What studies say.<br>And where they don’t&nbsp;agree.', lede: 'We’ve read what others found out about many agents at once. It’s why we set things up like this. They don’t all say the same, so here is&nbsp;both.', html: `${questions}${more(['/studies', 'Nineteen questions, and every study we’ve read'])}`, mount: mountReplays },
    { type: 'custom', id: 'untested', title: 'What nobody<br>has&nbsp;tested.', lede: 'It would be nice to say all of this proves that we’re right. It&nbsp;doesn’t.', html: untested },
    { type: 'custom', id: 'sources', title: 'Our nine sources,<br>and what to keep in&nbsp;mind.', lede: 'Papers, and reports from people who build with agents. Open one for what they tried, what came out, and where it doesn’t fit how Happier&nbsp;works.', html: sources, mount: mountSources },
    {
      type: 'custom',
      id: 'try-both',
      title: 'The best test<br>is your own&nbsp;work.',
      lede: 'What was right for a web browser or a puzzle needn’t be right for your shop. So give the same job to one agent and to several, and look at both&nbsp;results.',
      html: `${facts([
        ['Same job, side by side', 'Choose Parallel implementations. Three agents get the same request, or as many as you add, each in a copy of the project.'],
        ['Look at what came out', 'One of them compares the results and recommends one. You decide, and the others stay until you remove them.'],
        ['And at what it took', 'You see what each agent has used. A result that’s a little better may not be worth three times as much.'],
        ['Keep what suits you', 'Save the group as a Crew, or the steps as a Workflow. If one agent was enough, that’s good to know, too.'],
      ])}${more(['/features/workflows#patterns', 'Ways of working to start from'], ['/features/software-factory#attempts', 'Measure and compare'])}`,
    },
    {
      type: 'extras',
      id: 'more',
      title: 'And everything<br>around&nbsp;it.',
      items: [
        { icon: 'subagents', href: '/features/agent-swarms', title: 'Agent swarms', text: 'Crews inside crews, room on your computers, and hundreds of agents at a glance.' },
        { icon: 'chat', href: '/features/agent-communication', title: 'Agents that ask', text: 'Each other first, then their lead, then you. And they go on working in the meantime.' },
        { icon: 'layers', href: '/features/parallel-agents', title: 'Parallel agents', text: 'One folder or many, and tests that run on another computer.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows', text: 'The same steps every time, by the clock, on an event or when you say so.' },
        { icon: 'target', href: '/features/goals', title: 'Goals', text: 'Say what has to be true at the end, and how it’s measured.' },
        { icon: 'pulse', href: '/features/usage-limits', title: 'Usage', text: 'What each agent has used, and what happens when a plan runs out.' },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>orchestration',
      items: [
        ['What does orchestration mean?', 'That somebody decides who does what, in which order and with what, and puts the results together. In Happier an agent can do that for you, and you can change what it decides.'],
        ['Do I have to set any of this up?', 'No. Ask for what you need in any session. Everything on this page has a start value that works, and you change it only when you want something different.'],
        ['Are more agents always better?', 'No. For small things, and for work where every step needs the one before, one agent is usually better. Several are worth it when parts can be done side by side, or when somebody else should check. <a href="#side-by-side">What was measured</a>.'],
        ['Is it proven that this is the best way?', 'No. There are good studies about similar ways of working, and we’ve listed them with what speaks against us. None of them used Happier. <a href="#untested">What nobody has tested</a>.'],
        ['Can I decide everything myself?', 'Yes. Choose the agents, the order and the limits, write your own instructions for the lead, or draw it as a Workflow. Then it runs exactly like that.'],
        ['What is the difference between a helper, a session and a Workflow?', 'A helper takes one limited task and reports back. A session is a conversation of its own that you can open and go on with. A Workflow runs fixed steps, for one thing or for hundreds. The agent picks one, and you can ask for another.'],
        ['Does a team of agents cost more?', 'It usually uses more tokens than one agent, because each of them has to read what it needs. That’s why an agent brings in others only when there’s a reason. You can set a limit for a job. <a href="/features/agent-swarms#spending">How limits work</a>.'],
        ['Can different agents work on one job?', 'Yes. Claude Code can lead, Codex can build and a third one can review, each with its own model and account, on whichever computer you like. <a href="/features/agents">The agents you can use</a>.'],
      ],
    },
  ],

  close: {
    title: 'Name the job.<br>It knows how many it&nbsp;takes.',
    text: 'Join the 0.3 Alpha and hand over something big.',
  },
};
