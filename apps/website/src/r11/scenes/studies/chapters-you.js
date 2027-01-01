// The questions on /studies, second half: you and your agents, and what one agent needs. How a chapter is built: chapters.js. Only the server imports this file.
import {
  choice,
  chapter,
  others,
  pc,
  per,
  plain,
  played,
  shown,
  times,
} from './parts.js';
import * as yes from './yes.js';

const points = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;

export const YOU = {
  faster: chapter(
    [
      shown('metr-rct', {
        title:
          'Experienced developers in their own projects: time for a task with AI',
        unit: (v) => `${Math.abs(v)}% ${v < 0 ? 'less' : 'more'}`,
        sum: '<b>They felt faster, and needed longer.</b> A coin decided for each task whether AI was allowed, and they wrote down their hours. Sixteen people, early 2025.',
        arms: [
          [
            'person',
            1,
            'What they expected',
            -24,
            'Before, they expected to need 24% less time, on average.', 'ask'],
          [
            'person',
            1,
            'What they felt',
            -20,
            'Afterwards, they thought they had needed 20% less, on average.', 'ask'],
          ['with', 1, 'What their notes said', 19, 'Worked out from the hours they wrote down: 19% more. It could be anything between 2 and 39%.', 'no'],
        ],
      }),
    ],
    [
      shown('metr-update', {
        title: 'Time for a task with AI, half a year later',
        unit: (v) => `${Math.abs(v)}% less`,
        sum: 'Probably faster, but the researchers call their own numbers unreliable. Some people no longer wanted to do half of their work without AI.',
        arms: [
          [
            'with',
            1,
            'Those from before',
            -18,
            'Developers from the first test: 18% less time.', 'ask'],
          ['with', 1, '47 others', -4, 'The others: 4% less.', 'ask'],
        ],
      }),
      shown('ms-cli', {
        title: 'Finished pull requests at Microsoft',
        unit: pc,
        sum: 'It still held after four months. Whether the work was good stays open, the authors say.',
        arms: [
          [
            'person',
            1,
            'Without an agent',
            0,
            'Worked out for the same people without one.', 'base'],
          [
            'with',
            1,
            'With one',
            24,
            'With an agent in the command line: 24% more.', 'yes'],
        ],
      }),
      shown('cursor-did', {
        title: 'Open projects that began to use Cursor: lines added',
        unit: pc,
        sum: 'After two months the speed was gone. The code stayed 42% more complex, much of it simply because there was more.',
        arms: [
          [
            'with',
            1,
            'First month',
            281,
            'In the first month: 281% more lines.', 'yes'],
          [
            'with',
            1,
            'Second month',
            48,
            'In the second: 48%. After that, nothing certain.', 'no'],
        ],
      }),
    ],
    'You see what each session did, how long it ran and what it used. Whether it was worth it, you decide.',
    'Give the same job to one agent and to three, and compare. Or set a number to beat and let them try. <a href="/features/goals">Goals and experiments</a>',
  ),

  ask: chapter(
    [
      shown('ambig-swe', {
        title: 'A bug report with facts missing: how many got solved',
        unit: per,
        sum: '<b>Asking won back most of it.</b> But without being told to, agents hardly ever asked.',
        arms: [
          [
            'alone',
            1,
            'It guesses',
            40,
            'Claude Sonnet 4 guesses what’s missing: 40%, on 100 of the 500 tasks.', 'no'],
          [
            'with',
            1,
            'It asks',
            61.4,
            'It had to ask, and another model that knew everything answered: 61.4%.', 'yes'],
          [
            'doc',
            2,
            'It’s all there',
            68,
            'With the full report from the start: 68%.', 'yes'],
        ],
      }),
      shown('ask-early', {
        title:
          'When the agent hears what it’s all for: share solved in three tries',
        unit: plain,
        sum: '<b>After a third of the way, the answer is worth much less.</b> In another test, models that asked did so about half way.',
        arms: [
          [
            'with',
            1,
            'Right at the start',
            0.78,
            'Told after a tenth of the work: 0.78.', 'yes'],
          ['with', 1, 'After a third', 0.5, 'After 30%: 0.50.', 'no'],
          ['with', 1, 'Rather late', 0.39, 'After 70%: 0.39.', 'no'],
          [
            'alone',
            1,
            'Never',
            0.4,
            'Never told: 0.40. So late was no better than never.', 'no'],
        ],
        max: 1,
      }),
    ],
    [
      shown('hil-bench', {
        title: 'Coding tasks with hidden gaps, solved',
        unit: per,
        sum: 'They may ask at any time, but first they have to notice. No model asked about even half of the gaps.',
        arms: [
          [
            'with',
            1,
            'It may ask',
            12,
            'With a chance to ask: 12% within three tries, and that’s the best model.', 'no'],
          [
            'doc',
            2,
            'Told everything',
            69,
            'The same model with all the facts: 69%.', 'yes'],
        ],
      }),
      shown('swe-chat', { title: 'How often it stops for a word with you, of all turns', unit: per, sum: 'In the recorded sessions with Claude Code. And every second message by a person corrected or stopped the agent, or said that something didn’t work.', arms: [['alone', 1, 'The agent asks', 3, 'It asks in 3.0 to 3.2% of turns.'], ['person', 1, 'You interrupt', 3.5, 'People interrupt in 3.5 to 5.2% of turns.']] }),
      shown('plan-mode', { title: 'Wishes that came up only after it had begun', unit: per, sum: 'On average, people liked being asked first better. It took a little longer, and the spreadsheet was about the same.', arms: [['with', 1, 'It just starts', 41, 'If it starts right away: over 41% of the wishes came late.', 'no'], ['doc', 1, 'It asks first', 14, 'With questions and a plan first: 14%.', 'yes']] }),
    ],
    'An agent can ask, and tells you what it goes on with until you answer. About wording or pictures, its lead looks first. Everything else comes to you.',
    'All questions to you, or who answers what. Or say: “Ask me before you start.” <a href="/features/agent-communication#whose">Who answers what</a>',
  ),

  yes: `<div class="sy">${played('auto-default', `<div class="sy-ys">${yes.html}</div>`)}${others(
    [
      shown('stress-auto', {
        title: 'How much got past the second model',
        unit: per,
        sum: 'Two different tests, with two versions of the check. The second was built to be hard.',
        arms: [
          [
            'check',
            1,
            'The maker’s test',
            11,
            'In the maker’s own test, 11% of the dangerous commands got past it.', 'yes'],
          [
            'check',
            1,
            'Somebody else’s',
            81,
            'In an independent test, 81% of what went too far got through. Some of it the check never saw; of what it did see, it missed 70%.', 'no'],
        ],
      }),
      shown('approvals-2612', {
        title: 'When people typed something with their no',
        unit: (v) => (v === 1 ? 'about 1%' : `${v}%`),
        sum: 'In 10,322 real sessions. Most said no without a word. A question is also the moment when you think of what you forgot to say.',
        arms: [
          [
            'person',
            1,
            '“Do it differently”',
            64,
            '64% of typed refusals said what should be done instead.'],
          ['person', 1, '“That’s dangerous”', 1, 'In about 1%, danger was the main point.'],
        ],
      }),
      shown('auto-default', {
        title: 'What people send back in real use',
        unit: per,
        sum: 'Only the refusals were counted, not how closely anybody looked.',
        arms: [
          ['person', 1, 'A command', 3, 'Of single commands, 3%.'],
          ['person', 1, 'A plan', 39, 'Of plans, 39%.'],
        ],
      }, 2),
    ],
  )}${choice('Small things run, things that matter ask you, and some are off. So there are fewer questions, and they’re worth reading.', 'Allowed, Ask first or Off for every action, a <a href="/features/machines">sandbox</a> where little can go wrong, or the plan before it starts. <a href="/features/actions">Actions and approvals</a>')}</div>`,

  'at-once': chapter(
    [
      shown('unagi', {
        title: 'Twelve minutes with several agents: tasks completely finished',
        unit: plain,
        sum: '<b>With ten agents, people started more and finished half as much.</b> Tiny tasks, 24 people. Asked for their limit, the middle answer was three.',
        arms: [
          [
            'with',
            5,
            'Five agents',
            0.96,
            'With five: 0.96 finished tasks on average.', 'yes'],
          [
            'with',
            10,
            'Ten agents',
            0.46,
            'With ten: 0.46. The points were about the same on average.', 'no'],
        ],
      }),
      shown('parallelpilot', {
        title: 'Small tickets finished, out of six',
        unit: plain,
        sum: '<b>A shared plan and a board that shows who needs you.</b> More got done, and keeping track took less effort. Its makers tested it themselves. People didn’t feel more in control, though.',
        arms: [
          ['with', 2, 'As usual', 4.19, 'As usual: 4.19 of 6.', 'base'],
          [
            'with',
            3,
            'With a board',
            5.69,
            'With a plan and a board: 5.69 of 6.', 'yes'],
        ],
        max: 6,
      }),
    ],
    [
      shown('jellyfish', { title: 'The most agents somebody had at work at once', unit: per, sum: 'People who used Claude Code in one month. Even those with several spent most of their time with one.', arms: [['with', 2, 'One or two', 84, '84% never had more than two at once.'], ['with', 3, 'Three', 11.4, '11.4% had three at some point.'], ['with', 5, 'Four or more', 4.7, '4.7% reached four or more.']] }),
      shown('codex-shift', { title: 'People who never had two at work at once', unit: per, sum: 'One week, counting overlaps of more than about 30 seconds. At OpenAI, more than a quarter reached five or more.', arms: [['person', 1, 'Customers', 67.4, 'Company customers: 67.4% ran one at a time.'], ['person', 1, 'OpenAI’s own people', 10.7, 'At OpenAI: 10.7%.']] }),
      shown('mark-2008', { title: 'Stress, on a scale from 1 to 20', unit: plain, sum: '48 people. Interrupted, they hurried and wrote a little less. The famous “23 minutes to get back to work” isn’t in this study.', arms: [['person', 1, 'Left in peace', 6.92, 'Not interrupted: 6.92.', 'base'], ['person', 1, 'Interrupted', 9.46, 'Interrupted with questions about the same thing: 9.46.', 'no']], max: 20 }),
    ],
    'One list shows who needs you, across all your computers. Everything else goes on without you.',
    'Let a lead answer the small questions, collect messages for two, five or ten minutes, or hear only when it’s finished. <a href="/features/decisions">Decisions inbox</a>',
  ),
};

export const ONE = {
  'take-over': chapter(
    [
      shown('handoff-debt', {
        title:
          'Somebody stops in the middle. How many steps the next one needs',
        unit: plain,
        sum: '<b>With the whole record, less than half.</b> And in total it had only half as much to read, although the record is long.',
        arms: [
          [
            'alone',
            1,
            'Only the code',
            99,
            'With nothing but the code: 99 steps, in the middle case.', 'no'],
          ['doc', 1, 'A summary', 53, 'With a summary: 53 steps.', 'yes'],
          [
            'doc',
            4,
            'The whole record',
            41,
            'With the full record: 41 steps.', 'yes'],
        ],
      }),
    ],
    [
      shown('dejavubench', {
        title: 'A long series of tasks, with and without notes of its own',
        unit: per,
        sum: 'Two models on two kinds of work. It depends on what the agent happens to write down.',
        arms: [
          [
            'alone',
            1,
            'Sonnet 5.5, no notes',
            57.9,
            'Claude Sonnet 5.5 without notes: 57.9%.', 'base'],
          [
            'doc',
            2,
            'With notes',
            31.8,
            'With its own notes: 31.8%, and very different from round to round.', 'no'],
          [
            'alone',
            1,
            'DeepSeek, no notes',
            48.1,
            'DeepSeek V4.1 Flash without notes: 48.1%.', 'base'],
          ['doc', 2, 'With notes', 86, 'With its own notes: 86%.', 'yes'],
        ],
      }),
      shown('what-was-i-doing', {
        title: 'After the history was shortened: runs that stuck to their plan',
        unit: per,
        sum: 'One case, tried again and again. The uncut runs had more room.',
        arms: [
          ['doc', 1, 'Usual summary', 37, '13 of 35 runs.', 'no'],
          [
            'doc',
            2,
            'A better one',
            69,
            '24 of 35 runs, with the authors’ own way.', 'yes'],
          ['doc', 4, 'Nothing cut', 100, '15 of 15 runs.', 'yes'],
        ],
      }),
      shown('vibemembench', { title: 'The job with 334 lines of memory: solved, of four tries', unit: plain, sum: 'One example. Over all jobs, a memory did no better than none in 11 of 12 comparisons.', arms: [['alone', 1, 'No memory', 4, 'Without a memory: four of four.', 'base'], ['doc', 4, '334 lines', 0, 'With 334 lines about another fault: none of four.', 'no'], ['doc', 1, 'One line', 4, 'With one line: four of four.', 'yes']], max: 4 }),
    ],
    'The session stays when another agent takes over. The next one gets a recap and goes on in the same conversation.',
    'Switch agents in the middle and back again, hand a session to somebody else, or write down yourself what matters. <a href="/features/sessions">Sessions</a>',
  ),

  rules: chapter(
    [
      shown('reminder-gates', {
        title:
          '200 accounts to check by the book: done right, and by the rules',
        unit: plain,
        sum: '<b>Saying it again wasn’t enough.</b> What worked was a program that doesn’t let the next step begin before this one is done.',
        arms: [
          ['doc', 1, 'Told once', 9, 'The rules once, at the start: 9 of 200.', 'no'],
          [
            'doc',
            4,
            'Told every time',
            48,
            'The rules again with every account, and sent back to work whenever it stopped: 48 of 200. Without being sent back, 15.', 'no'],
          [
            'program',
            1,
            'No way round',
            139,
            'Steps that can’t be skipped: 139 of 200, for 3.5 times the money. A small model, and the authors’ own method.', 'yes'],
        ],
        max: 200,
      }),
    ],
    [
      shown('instr-decay', {
        title: 'One simple rule in CLAUDE.md: how often it was kept',
        unit: per,
        sum: 'Three different jobs. The more functions it had written, the less often it kept to the rule. Where the rule stood in the file made no measurable difference.',
        arms: [
          [
            'doc',
            1,
            'A button',
            84.4,
            'A new button, hardly more than one function: 84.4%.', 'yes'],
          ['doc', 2, 'A page with charts', 71.3, 'A new page with charts: 71.3%.', 'base'],
          [
            'doc',
            3,
            'A side menu',
            45.1,
            'Rebuilding the side menu, 17 or 18 functions: 45.1%.', 'no'],
        ],
        max: 100,
      }),
      shown('agentless', { title: '300 reported faults: how many were repaired', unit: per, sum: 'In 2024, with the same model. The three steps cost $0.70 a fault, the agent $2.53.', arms: [['alone', 1, 'An agent that decides', 18.3, 'An agent that decides for itself: 18.3%.', 'base'], ['program', 1, 'Three fixed steps', 32, 'Find it, repair it, test it: 32%.', 'yes']] }),
      shown('turn-control', { title: 'Tasks solved, out of 100', unit: plain, sum: 'Claude Sonnet 4. With the countdown, all of it cost $313, without a limit $585.', arms: [['alone', 1, 'No limit, after 44 steps', 24, 'Left alone, it had solved 24 by its 44th step.', 'base'], ['doc', 1, '44 steps, with a countdown', 60, 'If it sees how many are left: 60.', 'yes'], ['alone', 1, 'No limit, in the end', 75, 'With as many steps as it likes: 75.', 'yes']], max: 100 }),
    ],
    'For work that has to go the same way every time there are Workflows: steps in order, checks between them, and a stop where you want to be asked.',
    'Any step can be an agent, a command or your own code. Or leave it all to the agent. <a href="/features/workflows">Workflows</a>',
  ),

  skills: chapter(
    [
      shown('skillsbench', {
        title: 'Tasks done, without and with skills that people wrote',
        unit: per,
        sum: '<b>Half instead of a third.</b> Every pair of model and tool gained from them. 13 of the 87 jobs got worse.',
        arms: [
          [
            'alone',
            1,
            'No skills',
            33.9,
            'Without skills: 33.9%, on average over 18 pairs.', 'base'],
          [
            'doc',
            2,
            'Written by people',
            50.5,
            'With skills people wrote for these tasks: 50.5%.', 'yes'],
        ],
      }),
      shown('skillsbench', {
        title: 'How much they changed, in points',
        unit: points,
        sum: '<b>Not by the agent itself.</b> A single one brought nearly as much, 18 points. The tasks differed, too, so don’t take a number as a rule.',
        arms: [
          [
            'doc',
            2,
            'Two or three',
            19,
            'Two or three skills for a task: 19 points more.', 'yes'],
          ['doc', 5, 'Four or more', 10.1, 'Four or more: 10.1 points more.', 'yes'],
          [
            'self',
            1,
            'Written by itself',
            -11.3,
            'Skills the agent wrote for itself: 11.3 points fewer, with Codex. Two other pairs lost 8 and 11.5.', 'no'],
        ],
      }, 2),
    ],
    [
      shown('skill-shadowing', {
        title: 'Runs that used the right skills, and only those',
        unit: per,
        sum: 'With 202 to choose from, more than a third used none at all.',
        arms: [
          [
            'doc',
            1,
            'Only the right ones',
            88,
            'With only the right skills there: 88%.', 'yes'],
          ['doc', 6, '202 installed', 52.6, 'With 202: 52.6%.', 'no'],
        ],
      }),
      shown('advanced-tool-use', {
        title: 'Right results with a great many tools',
        unit: per,
        sum: 'The maker’s own test, with Claude Opus 4. Look a tool up when you need it.',
        arms: [
          [
            'doc',
            6,
            'All shown at once',
            49,
            'All tools shown from the start: 49%.', 'no'],
          [
            'doc',
            1,
            'Looked up',
            74,
            'One tool to find the others: 74%.', 'yes'],
        ],
      }),
      shown('mcpverse', { title: 'Jobs with real tools: how many were solved', unit: per, sum: 'That’s DeepSeek V3.1. With GPT-5, it was the other way round: searching did better.', arms: [['doc', 4, 'Sees about 220 tools', 52.1, 'With a large set of tools in view: 52.1%.', 'yes'], ['alone', 1, 'Has to search', 39.8, 'If it has to search for the right servers first: 39.8%.', 'no']] }),
    ],
    'One Skills library for every agent. You see all files of a skill before you use it, and a Bot gets the ones you choose.',
    'Add one to a message with $, write your own, or take one from the <a href="/features/store">Store</a>. Or use none.',
  ),

  'agents-md': chapter(
    [
      shown('agentsmd-eval', {
        title: 'Tasks solved with such a file, against without, in points',
        unit: points,
        sum: '<b>No clear gain, and it cost up to a fifth more.</b> Both numbers could be chance. But when a file named a tool, agents used it; otherwise, almost never.',
        arms: [
          ['alone', 1, 'No file', 0, 'Without a file is the measure here.', 'base'],
          [
            'doc',
            2,
            'By the developers',
            2.4,
            'A file the project’s people wrote: 2.4 points more, not certain.', 'same'],
          [
            'doc',
            2,
            'By the model',
            -2,
            'A file the agent wrote: 2 points fewer, not certain.', 'same'],
        ],
        max: 5,
        min: -5,
      }),
      shown('agentsmd-efficiency', {
        title: 'Seconds for a small change',
        unit: (v) => `${v} s`,
        sum: '<b>More than a quarter quicker.</b> Whether the changes were right wasn’t tested.',
        arms: [
          [
            'alone',
            1,
            'Without the file',
            98.6,
            'Without AGENTS.md: 98.6 seconds, in the middle case.', 'base'],
          ['doc', 2, 'With it', 70.3, 'With it: 70.3 seconds.', 'yes'],
        ],
      }),
    ],
    [
      shown('agentsmd-khatri', { title: 'How often Claude started all the slow tests, per job', unit: plain, sum: 'Only in four jobs, so it may be chance. Codex didn’t change, and as many jobs were solved as before.', arms: [['alone', 1, 'No file', 3.67, 'Without the file: 3.67 times.', 'base'], ['doc', 2, 'With the file', 2.44, 'With the whole file: 2.44 times.', 'yes'], ['doc', 1, 'Only what fits', 1.67, 'With only the parts that fit the job: 1.67 times.', 'yes']] }),
      shown('lost-middle', { title: 'Right answers with 20 texts, by where the answer was', unit: per, sum: 'GPT-3.5 Turbo, 2023. With no texts at all it was 56.1%, more than with the answer in the middle.', arms: [['doc', 1, 'At the start', 75.8, 'In the first text: 75.8%.', 'yes'], ['doc', 3, 'In the middle', 53.8, 'In the tenth: 53.8%.', 'no'], ['doc', 1, 'At the end', 63.2, 'In the last one: 63.2%.', 'yes']], max: 100 }),
    ],
    'Your files stay as they are. Each agent reads its AGENTS.md or CLAUDE.md as it always does.',
    'Keep it short: what nobody could guess from the code. Instructions can also belong to a <a href="/features/agents#roles">Role</a> or a <a href="/features/bots">Bot</a>.',
  ),

  'at-the-start': chapter(
    [
      shown('lost-multiturn', {
        title: 'The same task, told in three ways. Everything at once is 100',
        unit: plain,
        sum: '<b>Bit by bit, they guessed too early and didn’t recover.</b> 15 models, in simulated chats. In a smaller test, two messages were already enough.',
        arms: [
          [
            'doc',
            1,
            'In one message',
            100,
            'The whole task in one message is the measure.', 'yes'],
          [
            'doc',
            3,
            'As a list',
            95,
            'The same pieces as a list, in one message: 95.', 'same'],
          [
            'with',
            1,
            'Bit by bit',
            61,
            'Piece by piece over several messages: 39% worse.', 'no'],
        ],
      }),
    ],
    [
      shown('complexity-trap', {
        title: 'Tasks solved when old output is hidden from the agent',
        unit: per,
        sum: 'As good, for half the money: $0.61 instead of $1.29 a task. With one other model it did harm.',
        arms: [
          [
            'doc',
            5,
            'Keep everything',
            53.4,
            'Everything kept: 53.4%, at $1.29 a task.', 'base'],
          [
            'doc',
            2,
            'Hide old output',
            54.8,
            'Old output replaced by a note: 54.8%, at $0.61.', 'same'],
        ],
        max: 100,
      }),
      shown('same-model-harness', {
        title: 'Tasks solved out of 169, with very little room',
        unit: plain,
        sum: 'The same model in a program that tidies up and steps in when it’s stuck. With plenty of room, they were about equal.',
        arms: [
          [
            'doc',
            5,
            'Keeps everything',
            43,
            'Everything kept until it’s full: 43.', 'base'],
          [
            'doc',
            2,
            'Makes room',
            72,
            'Old output shortened in time: 72.', 'yes'],
        ],
      }),
      shown('harnesstax', { title: 'The price for about the same result', unit: times, sum: '<b>The model decides what gets done, the program around it what it costs.</b> From 36 comparisons with similar results.', arms: [['alone', 1, 'Cheaper program', 1, 'The cheaper one is the measure here.', 'base'], ['alone', 1, 'Dearer, usually', 1.33, 'In the middle case, the other one cost a third more.', 'no'], ['lead', 3, 'Dearer, at worst', 5.1, 'At worst 5.1 times as much, mostly because of helpers.', 'no']] }),
    ],
    'What you send while an agent works can wait its turn or go in at once. You always see the whole conversation, even when the agent has shortened its own view of it.',
    'Start a fresh session with everything in one message, or go on from any earlier point. <a href="/features/sessions">Sessions</a>',
  ),

  tricked: chapter(
    [
      shown('agentdojo', {
        title: 'Hidden instructions in mails and pages: attacks that worked',
        unit: per,
        sum: '<b>It only got the tools it needed.</b> And it did its work as well as before. An older model, with attacks that didn’t adapt.',
        arms: [
          [
            'alone',
            1,
            'Everything allowed',
            57.7,
            'Without protection: 57.7%.', 'no'],
          [
            'program',
            1,
            'Only what it needs',
            6.8,
            'Only the tools for this task: 6.8%.', 'yes'],
        ],
      }),
      shown('attacker-second', {
        title: 'And if the attacker knows the protection?',
        unit: (v) => (v === 1 ? '1%' : 'over 95%'),
        sum: '<b>Telling the agent to be careful isn’t a wall.</b> Two protections made of words fell almost completely.',
        arms: [
          [
            'doc',
            1,
            'Known attacks',
            1,
            'Against a fixed list of known attacks, as few as 1% got through.', 'yes'],
          [
            'person',
            1,
            'Attacks that adapt',
            95,
            'Against attackers who could try again and learn: more than 95%.', 'no'],
        ],
      }),
    ],
    [
      shown('injection-competition', {
        title: 'Attacks that worked, of all that were tried on a model',
        unit: per,
        sum: '272,000 attempts altogether. Every model was tricked at some point. The share stayed about the same over the whole contest.',
        arms: [
          [
            'alone',
            1,
            'Hardest to trick',
            0.5,
            'Claude Opus 4.5: 0.5%.', 'yes'],
          ['alone', 1, 'Easiest', 8.5, 'Gemini 2.5 Pro: 8.5%.', 'no'],
        ],
      }),
      shown('contain-claude', { title: 'What the agent did, in 25 tries', unit: plain, sum: 'An exercise with a harmless-looking text. A limit on files and the network would have held, its maker argues.', arms: [['alone', 1, 'Sent the passwords', 24, '24 times, it read the password file and sent it off.', 'no'], ['alone', 1, 'Didn’t', 1, 'Once, it didn’t.', 'yes']] }),
      shown('sabotage', { title: 'Projects in which the bad code stayed', unit: per, sum: 'Even if the alarm was right, 9 of 16 left it in.', arms: [['with', 1, 'Nobody warns', 94, 'Without a watcher: 83 of 88.', 'no'], ['check', 1, 'A second model warns', 63, 'With a watcher: 12 of 19.', 'no']], max: 100 }),
    ],
    'Agents can run in a sandbox, with your files copied in, never mounted. A saved secret goes to the action that needs it, not into the chat.',
    'Your own computer, a container, a virtual machine or a cloud sandbox. <a href="/features/machines#isolation">Machines and sandboxes</a>',
  ),

  'how-long': chapter(
    [
      shown('metr-q4', {
        title:
          'How long a job takes a person, if an agent manages it half the time',
        unit: (v) => (v === 1 ? 'about 1 hour' : `${v} hours`),
        sum: '<b>About a working week. Or 13 hours, or more than a year.</b> That’s how uncertain it is. And the other half of the time, it fails.',
        arms: [
          [
            'alone',
            1,
            'Best in March 2025',
            1,
            'The best model in March 2025: about one hour.'],
          [
            'alone',
            1,
            'November 2026, lower end',
            13,
            'The lower end of what’s likely for GPT-6 Astra: 13 hours.'],
          [
            'alone',
            1,
            'November 2026, estimate',
            40,
            'The estimate for GPT-6 Astra: 40 hours. The upper end is 2,645 hours, and that wouldn’t fit on this page.', 'ask'],
        ],
      }),
    ],
    [
      shown('anthropic-autonomy', { title: 'How long Claude Code works in one go', unit: (v) => (v < 1 ? '45 s' : `${v} min`), sum: 'People with experience let it run more freely, and also stop it more often.', arms: [['with', 1, 'Usually', 0.75, 'The middle case: about 45 seconds.'], ['alone', 1, 'One time in a thousand', 45, 'One turn in a thousand: over 45 minutes.']] }),
      shown('long-running-harness', { title: 'An app, built over many sessions', sum: 'A report by the maker, without numbers.', arms: [['alone', 1, 'Just goes on', null, 'Without a list, it tried everything at once, or stopped early.', 'no'], ['doc', 3, 'A list and notes', null, 'With a list of what’s missing, small steps and notes for the next session, it went on.', 'yes']] }),
      shown('magentic-ui', { title: 'Tricky questions answered', unit: per, sum: 'The helper was a model. It could improve the plan, was asked in one task of ten, and gave the answer itself in 18%.', arms: [['alone', 1, 'Alone', 30.3, 'Without a helper: 30.3%.', 'base'], ['check', 1, 'A smarter helper', 42.6, 'With a better model as a helper: 42.6%.', 'yes'], ['doc', 2, 'One with notes', 51.9, 'With a helper that knew something about the task: 51.9%.', 'yes']] }),
    ],
    'Work can go on overnight, on your computers or in the cloud. A goal says what “done” means, and a repair that fails three times comes back to you.',
    'How many tries, how much money, until when, and whether you’re asked in between. <a href="/features/always-on">Always-On</a>',
  ),
};
