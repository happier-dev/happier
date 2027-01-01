// Studies (/studies): what has been found out about working with agents. The opening drops toast, because a real experiment with toast shows why studies disagree
// (../scenes/studies/toast.js). Then a hall that fills with as many agents as a study had, nineteen questions with their experiments played again, what nobody has
// tested, and every study. Studies that contradict each other belong here; how Happier does it stands beside them, and so does what you can change.
// {name} is filled in by pages/StudiesPage.tsx from ../scenes/studies/{chapters,chapters-you,room,shelf}.js, so that the texts stay out of the browser's scripts.
import { facts } from '../scenes/markup.js';
import * as mix from '../scenes/studies/mix.js';
import * as puzzles from '../scenes/studies/puzzles.js';
import { mountReplays } from '../scenes/studies/replay.js';
import * as room from '../scenes/studies/room.js';
import * as share from '../scenes/studies/share.js';
import * as shelf from '../scenes/studies/shelf.js';
import * as toast from '../scenes/studies/toast.js';
import { WAYS } from '../scenes/studies/ways/index.js';
import * as yes from '../scenes/studies/yes.js';

const more = (...links) =>
  `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A question: its picture from edge to edge (../scenes/studies/ways), then the experiments behind it. */
const question = (id, title, lede, scene) => ({
  type: 'custom',
  id,
  title,
  lede,
  html: `${WAYS[id] ? `<div class="sy-w">${WAYS[id].html}</div>` : ''}{${id}}`,
  mount: (section) => {
    WAYS[id]?.mount(section);
    scene?.mount(section);
    mountReplays(section);
  },
});

export default {
  docs: 'https://docs.happier.dev/sessions/orchestrator',

  look: 'scenes',
  styles: ['scenes', 'studies'],

  hero: {
    layout: 'center',
    title: 'What studies say<br>about working with&nbsp;agents.',
    lede: 'One agent or a thousand? Ask or guess? We’ve read {count} studies and play the experiments again: how many took part, what came out, and who found the&nbsp;opposite.',
    scene: toast.html,
    mount: toast.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'questions',
      title: 'What works.<br>And what&nbsp;doesn’t.',
      lede: 'Nineteen questions people really ask, with the short answer to each. Press one for the experiments behind&nbsp;it.',
      html: '{questions}',
      mount: share.mount,
    },
    {
      type: 'custom',
      id: 'how-to-read',
      title: 'Same toast.<br>Three&nbsp;answers.',
      lede: 'Does toast really land on the buttered side? In 2001, more than 1,000 British children wanted to know, and dropped it <a href="https://www.telegraph.co.uk/news/uknews/1331810/Breakfast-at-Murphys-or-why-the-toast-lands-butter-side-down.html" target="_blank" rel="noopener">over 21,000 times</a>. Off a plate, 62% landed on the butter. A TV show had tossed it into the air before, and got about half. Both were right: the same question, tried in different ways. That’s why studies about agents disagree, too. So look at four&nbsp;things.',
      html: facts([
        [
          'What they tried',
          'A puzzle game isn’t your shop. What works for one needn’t work for the other.',
        ],
        [
          'How many took part',
          'Three agents or a thousand, 16 people or nearly 5,000. It stands with every experiment here.',
        ],
        [
          'Who measured',
          'Some makers test their own product. That can be right, but you should know it.',
        ],
        [
          'When',
          'A model from 2023 isn’t one from 2026. Some findings last, some are old in a year.',
        ],
      ]),
    },
    {
      type: 'custom',
      id: 'how-large',
      title: 'Three agents or a thousand?<br>Look there&nbsp;first.',
      lede: 'Most studies put two to ten agents to work at once. Three went beyond a hundred. Press a number, and that many come in. Press a dot, and you see what that study&nbsp;found.',
      html: '{how-large}',
      mount: room.mount,
      bleed: true,
    },

    question(
      'split',
      'More agents, better work?<br>If it can be&nbsp;split.',
      'Three people can paint three rooms. They can’t boil one egg in a third of the time. It’s the same with&nbsp;agents.',
    ),
    question(
      'how-many',
      'From 1 agent<br>to&nbsp;1,024.',
      'More of them get further in the same time, if the job is huge. But each one adds a little less than the one&nbsp;before.',
    ),
    question(
      'hand-out',
      'First say who does what.<br>Then everybody&nbsp;starts.',
      'Five agents who know their part are quick. Five who have to sort it out first can be slower than one&nbsp;alone.',
    ),
    question(
      'talk',
      'Should they talk<br>to each&nbsp;other?',
      'Here, studies disagree the most. It helps when they’re looking for something, and hardly when each has a part of its&nbsp;own.',
    ),
    question(
      'cost',
      'A team costs more.<br>Often three times as&nbsp;much.',
      'A team uses more tokens, nearly always. Whether that’s worth it depends on the&nbsp;job.',
    ),

    question(
      'review',
      'A second look helps.<br>Or breaks what was&nbsp;fine.',
      '116 puzzles, one agent writes, another looks it over and hands in the final version. Watch what happens to each of&nbsp;them.',
      puzzles,
    ),
    question(
      'nod',
      'Do they think?<br>Or do they&nbsp;nod?',
      'Agents are polite. Put them in a room with a lead, and they nod. So ask each of them alone&nbsp;first.',
    ),
    question(
      'attempts',
      'Let three try.<br>But who picks the&nbsp;best?',
      'With three tries, the right answer is there more often. Recognising it is the hard&nbsp;part.',
    ),

    question(
      'faster',
      'Feels faster.<br>Is&nbsp;it?',
      'Sixteen experienced developers, 246 tasks, every hour written down. They were sure that AI had helped. Their own notes said something&nbsp;else.',
    ),
    question(
      'ask',
      'Ask or guess?<br>Ask, and&nbsp;early.',
      'Agents that lack a fact tend to fill the gap with something plausible. One question at the start is worth more than three at the&nbsp;end.',
    ),
    question(
      'yes',
      'It asks before everything.<br>Who still&nbsp;reads?',
      'An agent that asks before everything seems safe. Try it: one of these questions is a dangerous&nbsp;one.',
      yes,
    ),
    question(
      'at-once',
      'How many can you<br>look&nbsp;after?',
      'Starting ten agents is easy. Knowing what ten of them are doing isn’t. What helps is to see who needs&nbsp;you.',
    ),

    question(
      'take-over',
      'Whoever takes over<br>needs the whole&nbsp;story.',
      'Somebody stops in the middle, and another goes on. What’s in the code isn’t enough. It matters what has been tried, and&nbsp;why.',
    ),
    question(
      'rules',
      'It knows the rules.<br>Does it keep&nbsp;them?',
      '200 cases in a row, and nobody watching. Told the rules once, an agent did nine of them by the book. Reminding it helped less than you’d&nbsp;think.',
    ),
    question(
      'skills',
      'Two good skills<br>beat two&nbsp;hundred.',
      'A short instruction by somebody who knows how it’s done helps a lot. A cupboard full of them makes it hard to find the right&nbsp;one.',
    ),
    question(
      'agents-md',
      'Does AGENTS.md<br>help?',
      'Nearly every project has such a file by now. Two careful studies, and they don’t&nbsp;agree.',
    ),
    question(
      'at-the-start',
      'Say it all<br>at&nbsp;once.',
      'If an agent hears a task in small pieces, it starts on the first one and builds on a wrong guess. And it rarely starts&nbsp;over.',
    ),
    question(
      'tricked',
      'What if a mail<br>tells it what to&nbsp;do?',
      'Agents read mails, pages and files, and somebody can hide an instruction in them. What holds isn’t a warning. It’s a&nbsp;limit.',
    ),
    question(
      'how-long',
      'How long a job<br>can it do&nbsp;alone?',
      'The number grows fast, and everybody quotes it. Few say how uncertain it is, or what it really&nbsp;means.',
    ),

    {
      type: 'custom',
      id: 'untested',
      title: 'What nobody<br>has&nbsp;tested.',
      lede: 'It would be nice to say all of this proves that we’re right. It&nbsp;doesn’t.',
      html: '{untested}',
    },
    {
      type: 'custom',
      id: 'you-decide',
      title: 'We suggest.<br>You&nbsp;decide.',
      lede: 'Happier starts with what has worked best for others. If you’d rather do it another way, do. Put a team together and see what was found about&nbsp;it.',
      html: `${mix.html}${facts([['Nothing to set up',
          'If you change nothing, you get what we recommend, and why is on this page.',
        ],
        [
          'Every part can change',
          'How many agents, who leads, who may talk, what asks you first, and when it stops.',
        ],
        [
          'At every level',
          'Say it in a message, set it for a job, a project or a Team, or once for everything.',
        ],
        [
          'Against our advice, too',
          'Twenty equals without a lead? A debate in ten rounds? If you want to see what happens, go ahead.',
        ],
      ])}${more(['/features/orchestration#choices', 'Everything you can change'], ['/features/teams#settings-levels', 'For a Team or a project'])}`,
      mount: mix.mount,
    },
    {
      type: 'custom',
      id: 'try-it',
      title: 'The best test<br>is your own&nbsp;work.',
      lede: 'What was right for a compiler or a puzzle needn’t be right for your shop. So run a small study of your&nbsp;own.',
      html: `${facts([
        [
          'Same job, side by side',
          'Choose Parallel implementations. Three agents get the same request, each in a copy of the project.',
        ],
        [
          'Look at what came out',
          'One of them compares the results and recommends one. You decide.',
        ],
        [
          'And at what it took',
          'You see what each has used. A little better may not be worth three times as much.',
        ],
        [
          'Keep what suits you',
          'Save the group as a Crew, or the steps as a Workflow. If one agent was enough, that’s good to know, too.',
        ],
      ])}${more(['/features/orchestration', 'How Happier runs a big job'], ['/features/goals', 'Goals and experiments'])}`,
    },
    {
      type: 'custom',
      id: 'all',
      title: 'All {count} studies,<br>to read&nbsp;yourself.',
      lede: 'What they tried, what came out, what to keep in mind, and who found something else. We read each one at its source: the set-up, the main results and the limits. Then another model read them all again and looked for our mistakes. None of them used&nbsp;Happier.',
      html: '{all}',
      mount: shelf.mount,
    },
  ],

  close: {
    title: 'Curious what works<br>for&nbsp;you?',
    text: 'Join the 0.3 Alpha and try it on something of your own.',
  },
};
