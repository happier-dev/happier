// The questions on /studies, first half: many agents, and second opinions. What was tried, what came out, who found something else, how Happier does it unless you
// say otherwise, and what you can change. The numbers come from the sources in library.js, each checked against the text. "In Happier" follows the feature pages it
// links to. Only the server imports this file (pages/StudiesPage.tsx); in the browser the replays read their own markup.
import {
  choice,
  chapter,
  others,
  pc,
  per,
  plain,
  ref,
  shown,
  times,
  told,
  usd,
} from './parts.js';
import { AGREE, CONFLICT, FINANCE, KINDER, LETTA, PLANNING, RULES, TWENTY } from './experiments.js';
import * as puzzles from './puzzles.js';

export const MANY = {
  split: chapter(
    [
      shown('google-scaling', FINANCE),
      shown('google-scaling', PLANNING),
    ],
    [
      shown('subagents-parallel-pitfalls', {
        title: 'Coding tasks solved by Claude Code',
        unit: per,
        sum: 'Helpers harmed the short ones and helped the very long ones. Of those there were only 28.',
        arms: [
          [
            'alone',
            1,
            'Short, alone',
            83,
            'Alone, 83 of 100 short tasks.',
            'best',
          ],
          ['lead', 4, 'Short, with helpers', 59, 'With helpers, 59 of 100.'],
          [
            'alone',
            1,
            'Very long, alone',
            7.1,
            'Alone, two of 28 very long tasks.',
          ],
          [
            'lead',
            4,
            'Very long, with helpers',
            21.4,
            'With helpers, six of 28.',
            'best',
          ],
        ],
      }),
      shown('additional-agents-buy', {
        title: 'GitHub issues solved, with a strong model',
        unit: per,
        sum: 'Set up with the same care, one agent did as well as the team.',
        arms: [
          [
            'alone',
            1,
            'One agent',
            74.3,
            'One well-prepared agent: 74.3%.',
            'best',
          ],
          ['lead', 3, 'A team', 72.7, 'A well-prepared team: 72.7%.'],
        ],
        max: 100,
      }),
      told(
        'anthropic-research',
        'On broad research, a team did 90% better',
        'A lead with three to five helpers searched the web side by side. It also used about 15 times the tokens of a chat, and that explains most of the gain.',
      ),
    ],
    'An agent does small things itself. It brings in helpers for parts that don’t wait for each other, or that need another skill, another computer or a check.',
    'Say “do this alone”, or name the agents you want. <a href="/features/orchestration">How Happier works it out</a>',
  ),

  'how-many': chapter(
    [
      shown('agensh', {
        title:
          'Five large programs, built again from nothing in six hours: tests passed',
        unit: per,
        sum: '<b>128 agents got nine and a half points further than one.</b> Each one added less than the one before.',
        arms: [
          [
            'crowd',
            1,
            '1 agent',
            19.3,
            'One agent passes 19.3% of the tests in six hours.',
          ],
          ['crowd', 8, '8 agents', 20.7, 'Eight agents: 20.7%.'],
          ['crowd', 32, '32 agents', 26.5, 'Thirty-two agents: 26.5%.'],
          ['crowd', 128, '128 agents', 28.8, '128 agents: 28.8%.', 'best'],
        ],
        max: 60,
      }),
      shown('agensh', {
        title: 'One of them, pandoc, with up to 1,024',
        unit: per,
        sum: '<b>A thousand agents, four points more than 128.</b> Nobody was in charge, and some made putting things together their own job.',
        arms: [
          ['crowd', 1, '1 agent', 33.9, 'One agent: 33.9% of the tests.'],
          ['crowd', 128, '128 agents', 50.9, '128 agents: 50.9%.'],
          [
            'crowd',
            1024,
            '1,024 agents',
            55.1,
            '1,024 agents: 55.1%. The paper doesn’t say what that cost.',
            'best',
          ],
        ],
        max: 60,
      }),
    ],
    [
      shown('cooperbench', {
        title: 'Everybody in the same code: tasks solved',
        unit: per,
        sum: 'Here, each one more made it worse. A small extra test with 46 tasks.',
        arms: [
          ['equals', 2, '2 agents', 68.6, 'Two agents: 68.6%.', 'best'],
          ['equals', 3, '3 agents', 46.5, 'Three agents: 46.5%.'],
          ['equals', 4, '4 agents', 30, 'Four agents: 30%.'],
        ],
      }),
      told(
        'teams-coding',
        'More than four writers added nothing',
        'But more who explore and plan did: 16 cheap planners brought 7.1% over one agent, two of them 3.2%. Cheap helpers that wrote the code made it worse.',
      ),
      told(
        'cursor-self-driving',
        'Several hundred, for a week',
        'Cursor had them build a web browser. It worked once planners only planned and each worker knew nothing but its own task. It’s a report, with no smaller team beside it.',
      ),
    ],
    'As many as your computers can carry, if there’s work for that many.',
    'A number for the whole job, which computers, and how deep helpers may start helpers. <a href="/features/agent-swarms">Agent swarms</a>',
  ),

  'hand-out': chapter(
    [
      shown('teams-distributed', {
        title:
          'Twenty small functions to write: how much faster than one agent',
        unit: times,
        sum: '<b>Five agents were three times as fast, or slower than one.</b> The difference: whether somebody had said who does what.',
        arms: [
          ['alone', 1, 'One agent', 1, 'One agent is the measure here.'],
          [
            'lead',
            5,
            'Parts handed out first',
            3.35,
            'Each with its own part from the start: 3.35 times as fast. That’s the best of four models; in the middle it was 1.26.',
            'best',
          ],
          [
            'equals',
            5,
            'They sort it out',
            0.83,
            'The same five have to agree among themselves: 0.83 times as fast, with 4.65 times the tokens.',
          ],
        ],
      }),
      shown('cooperbench', CONFLICT),
    ],
    [
      shown('cursor-self-driving', TWENTY),
      told(
        'anthropic-compiler',
        'Sixteen equals built a compiler',
        'No lead and no messages: each took the next failing test. It went well while there were hundreds of them. When one big job was left, all sixteen worked on the same bug.',
      ),
      told(
        'mast',
        'When teams fail, it’s often how they were set up',
        'In 1,642 recorded runs, the most common fault was doing the same step again. Next came saying one thing and doing another, and not noticing that the job was done.',
      ),
    ],
    'The lead says in two or three lines how it splits a big job. Then each helper gets a part of its own.',
    'See the plan first and change it. Or save a split that worked as a <a href="/features/agent-swarms#crew-shape">Crew</a>.',
  ),

  talk: chapter(
    [
      shown('msr-communication', {
        title: 'Puzzle games solved, where every try gets a score',
        unit: per,
        sum: '<b>Five who shared what they found solved nearly four times as many.</b> One game that 64 single tries never solved, they solved in 65% of runs.',
        arms: [
          [
            'apart',
            5,
            'Each alone',
            2.2,
            'The best of five agents that never met: 2.2% of the games.',
          ],
          [
            'shared',
            5,
            'Sharing what they find',
            8,
            'Five agents with a common folder for what they found: 8%.',
            'best',
          ],
        ],
      }),
      shown('cooperbench', {
        title: 'Features finished, two agents in the same code',
        unit: per,
        sum: '<b>Talking made no difference.</b> Up to a fifth of their steps went into messages.',
        arms: [
          [
            'apart',
            2,
            'May not talk',
            17.6,
            'Without messages: 17.6%, on average over five models.',
          ],
          ['equals', 2, 'May talk', 17.1, 'With messages: 17.1%.'],
        ],
        max: 24,
      }),
    ],
    [
      shown('letta', LETTA),
      shown('delm', {
        title: 'Two agents: how much faster than one',
        unit: times,
        sum: 'A shared notebook did it: what I’m doing, what I’ve found, what didn’t work.',
        arms: [
          [
            'apart',
            2,
            'Can’t see the other',
            0.87,
            'Without a view of what the other does, two are slower than one.',
          ],
          [
            'shared',
            2,
            'One notebook',
            1.54,
            'With it, 1.54 times as fast.',
            'best',
          ],
        ],
      }),
      told(
        'scalemas',
        'Reading everything is what makes it dear',
        'When 16 agents read all the others wrote, a question took 48.5 million tokens. With two it was 5.6. Looking up only what they needed, a group still got better at 128.',
      ),
    ],
    'Results go to the lead. Helpers of one lead can also find each other and write to each other.',
    'For a search, say: “Tell each other what you’ve ruled out.” Or put them all in one <a href="/features/discussions">Discussion</a>. <a href="/features/agent-communication">How agents ask each other</a>',
  ),

  cost: chapter(
    [
      shown('parallel-subagents-repo', {
        title: 'Rebuilding whole programs: tests passed',
        unit: per,
        sum: '<b>A little better.</b> Between 1 and 5 points, depending on the model.',
        arms: [
          ['alone', 1, 'One agent', 76.2, 'One agent: 76.2%.'],
          [
            'lead',
            4,
            'With helpers',
            77.4,
            'With helpers: 77.4%. Two runs of the same kind differ by about 7 points.',
            'best',
          ],
        ],
        max: 100,
      }),
      shown('parallel-subagents-repo', {
        title: 'The same runs: what one cost',
        unit: usd,
        sum: '<b>Three times the price.</b> And it took about as long.',
        arms: [
          [
            'alone',
            1,
            'One agent',
            5.69,
            'One agent: $5.69 and 39 minutes.',
            'best',
          ],
          [
            'lead',
            4,
            'With helpers',
            18.32,
            'With helpers: $18.32 and 40 minutes.',
          ],
        ],
      }),
    ],
    [
      shown('cursor-economics', {
        title: 'A database rebuilt by a swarm: the whole bill',
        unit: usd,
        sum: 'A strong one plans, cheaper ones do the work. One run each, by the maker of one of the models.',
        arms: [
          [
            'tree',
            1,
            'One strong model everywhere',
            10565,
            'GPT-5.5 in every role: $10,565.',
          ],
          [
            'lead',
            4,
            'Strong lead, cheap helpers',
            1339,
            'Opus 4.8 plans, a cheaper model works: $1,339.',
            'best',
          ],
        ],
      }),
      shown('salesforce-swarms', RULES),
      told(
        'equal-budget',
        'With the same amount of thinking, one is as good',
        'On questions that need several facts, one agent matched or beat every kind of team once it could think as long as all of them together. Part of a team’s strength is simply that it spends more.',
      ),
    ],
    'You see what every agent has used while it works. There’s no limit unless you set one.',
    'Another model for the helpers, a number of agents, or a limit in tokens or money. <a href="/features/usage-limits">Usage and cost</a>',
  ),
};

export const SECOND = {
  review: `<div class="sy"><div class="sy-pz">${puzzles.html}${ref('cross-model-claude-codex')}</div>${others(
    [
      shown('self-attribution', KINDER),
      shown('when-second-model-helps', {
        title: 'Planted errors found by two reviewers',
        unit: per,
        sum: 'Two different ones see different things. A small study by one author.',
        arms: [
          [
            'check',
            2,
            'Twice the same',
            42.7,
            'Two fresh reviews by the same model: 42.7%.',
          ],
          [
            'check',
            2,
            'One of each',
            56.7,
            'The same model and another one: 56.7%.',
            'best',
          ],
        ],
      }),
      shown('human-ai-review', {
        title: 'Suggested code that was really taken over',
        unit: per,
        sum: 'In 300 open projects. Some were wrong, many got no answer.',
        arms: [
          [
            'person',
            1,
            'By people',
            56.5,
            'Of suggestions by people, 56.5% ended up in the code.',
            'best',
          ],
          [
            'check',
            1,
            'By AI reviewers',
            16.6,
            'Of those by AI reviewers, 16.6%.',
          ],
        ],
      }),
    ],
  )}${choice('A reviewer starts fresh, without the story behind the change, and only reads. It tells you what it found.', 'Which agent and model looks, after every turn, on a pull request, for some files or not at all. You decide what gets repaired. <a href="/features/reviews">How reviews work</a>')}</div>`,

  nod: chapter(
    [
      shown('diversity-collapse', AGREE),
      shown('not-all-flips', {
        title: 'An agent among four others: how often it ends up right',
        unit: per,
        sum: '<b>One colleague who’s right hardly helps.</b> It takes two or three, here in green, before an agent comes round.',
        arms: [
          ['among', 0, 'Nobody is right',
            5.6,
            'Four colleagues, all wrong: 5.6% end up right.',
          ],
          ['among', 1, 'One is right', 14, 'One of four is right: 14%.'],
          ['among', 2, 'Two are right', 61.2, 'Two of four: 61.2%.'],
          ['among', 3, 'Three are right',
            89.2,
            'Three of four: 89.2%.',
            'best',
          ],
        ],
      }),
    ],
    [
      shown('debate-du', {
        title: 'Arithmetic: a debate against one agent',
        unit: per,
        sum: 'The paper that began it all, in 2023, with a model of that time.',
        arms: [
          ['alone', 1, 'One agent', 67, 'One agent: 67% right.'],
          [
            'equals',
            3,
            'Three debate',
            81.8,
            'Three that debate: 81.8%.',
            'best',
          ],
        ],
        max: 100,
      }),
      shown('cannot-self-correct', {
        title: 'School maths: a debate against a show of hands',
        unit: per,
        sum: 'Nine answers each time. Just counting them was better than discussing them.',
        arms: [
          ['equals', 3, 'Debate', 83, 'Nine answers from a debate: 83% right.'],
          [
            'apart',
            9,
            'Count the answers',
            88.2,
            'Nine separate answers, and the most common one wins: 88.2%.',
            'best',
          ],
        ],
        max: 100,
      }),
      shown('cost-of-consensus', {
        title: 'Ten agents talk, then vote',
        unit: per,
        sum: 'Somebody knew it, and was outvoted. That’s the worst of three small models.',
        arms: [
          [
            'crowd',
            10,
            'Somebody had it',
            53,
            'In 53% of cases, the right answer was in the group.',
          ],
          [
            'crowd',
            10,
            'The vote found it',
            20.7,
            'In 20.7%, the group chose it.',
            'best',
          ],
        ],
      }),
    ],
    'For Fresh opinions, everybody answers without seeing the others. Then you compare.',
    'Fresh opinions, a debate in rounds, or a panel that writes one plan and says where it disagrees. <a href="/features/discussions#rounds">Ways to discuss</a>',
  ),

  attempts: chapter(
    [
      shown('swe-verifier', {
        title: '500 real bugs: how many were repaired',
        unit: per,
        sum: '<b>A right repair was there 82 times out of 100.</b> The model that had to choose found it 76 times, about as often as one try alone. For 3.5 times the price.',
        arms: [
          ['alone', 1, 'One try', 75.5, 'One try: 75.5%.'],
          [
            'attempts',
            3,
            'Three, a model picks',
            75.9,
            'Three tries, and a model picks the best: 75.9%.',
          ],
          [
            'attempts',
            3,
            'Three, picked perfectly',
            82.2,
            'If somebody always picked the right one: 82.2%.',
            'best',
          ],
        ],
        max: 100,
      }),
    ],
    [
      shown('dei-diversity', {
        title: 'Four different agents, and a model that picks',
        unit: per,
        sum: 'With the agents of 2024, each good at other bugs, it did help.',
        arms: [
          [
            'alone',
            1,
            'The best of them',
            27.3,
            'The best of the four alone: 27.3%.',
          ],
          [
            'attempts',
            4,
            'All four, one picked',
            34.3,
            'All four, and the best one picked: 34.3%.',
            'best',
          ],
        ],
      }),
      shown('agent-tests-value', {
        title: 'Bugs repaired out of 500, when an agent writes its own tests',
        unit: plain,
        sum: 'The same number. A test you make up yourself is a weak judge.',
        arms: [
          [
            'alone',
            1,
            'As it likes',
            359,
            'GPT-5.2, left to itself: 359 of 500.',
          ],
          [
            'alone',
            1,
            'Told to write tests',
            359,
            'Told to write tests: 359 of 500.',
          ],
        ],
        max: 500,
      }),
      told(
        'done-still-working',
        '42% of the bill came after it was done',
        'Agents went on for 18 more commands after their own tests were green, and mostly handed in what they already had. Stopping once the same code was green twice saved 23%, for about one point.',
      ),
    ],
    'With Parallel implementations, each agent works in a copy of the project. One of them compares the results and recommends one. You decide.',
    'How many try it, which agents, and a check that measures them. <a href="/features/goals">Goals and experiments</a>',
  ),
};
