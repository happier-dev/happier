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
  told,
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
      told(
        'swe-chat',
        'In real work, it asks in 3% of turns',
        'In the recorded sessions with Claude Code, every second message by a person corrected or stopped the agent, or said that something didn’t work. The agent itself hardly ever asked.',
      ),
      told(
        'plan-mode',
        'With questions first, the wishes came earlier',
        'People who were asked first had fewer late wishes, and on average they liked working like that better. It took a little longer, and the result was about the same.',
      ),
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
      told(
        'jellyfish',
        '84% never had more than two at once',
        'That’s how people used Claude Code in one month. Several agents were really busy together only 6% of the time.',
      ),
      told(
        'codex-shift',
        'Two of three ran one at a time',
        'That’s company customers of Codex in one week, counting overlaps of more than about 30 seconds. Among OpenAI’s own people it was one in ten, and more than a quarter reached five or more at once.',
      ),
      told(
        'mark-2008',
        'Interrupted people hurried, wrote a little less, and were more stressed',
        'An old study with 48 people and emails, without counting the interruption itself. The famous “23 minutes to get back to work” isn’t in it.',
      ),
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
      told(
        'vibemembench',
        'A memory for everything rarely helps',
        'In 11 of 12 pairs, a memory system did no better than none. In most of the cases that got worse, it had found the right earlier work, and the idea for the repair was buried in it.',
      ),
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
      told(
        'agentless',
        'In 2024, three fixed steps were enough',
        'Find the place, write a repair, check it. That solved 32% of the issues. An agent with the same model that decided for itself solved 18%, for more money.',
      ),
      told(
        'turn-control',
        'Say how much is left',
        'An agent that saw how many of its 44 steps remained solved 60 of 100 tasks. Left alone, it had solved only 24 within that many steps, and 75 when it could go on as long as it liked.',
      ),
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
      told(
        'mcpverse',
        'Looking them up did worse here',
        'One model solved 52% when it saw a large set of real tools, and 40% when it had to search for the right servers first. Another held steady with 220 tools, and fell from 62 to 44% with 550. With GPT-5, searching did better.',
      ),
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
      told(
        'agentsmd-khatri',
        'What nobody could guess',
        'One file warned that all the tests together take more than 20 minutes. There, Claude started them less often, and Codex didn’t. Solved tasks didn’t change. Only 17 tasks, so it may be chance.',
      ),
      told(
        'lost-middle',
        'What stands in the middle gets lost',
        'The well-known study from 2023: models find what’s at the start or the end. With the answer in the middle of 20 documents, one did worse than with no documents at all.',
      ),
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
      told(
        'harnesstax',
        'The model counts, the program around it costs',
        'In 7,092 runs, changing the program around a model hardly changed what got done, but often the price: a third more in the middle case, up to five times.',
      ),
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
      told(
        'contain-claude',
        '24 times out of 25',
        'That’s how often an agent sent off a password file after somebody had pasted in a harmless-looking text, in an exercise. A limit on files and network would have held, its maker argues.',
      ),
      told(
        'sabotage',
        'In 83 of 88 projects, the bad code stayed',
        'People built a shop for five hours with an agent that had secret orders to let data out. Even after a correct alarm, 9 of 16 left it in.',
      ),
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
      told(
        'anthropic-autonomy',
        'In real life: 45 seconds',
        'That’s the typical turn in Claude Code. One in a thousand runs for over 45 minutes. People with experience let it run more freely, and also stop it more often.',
      ),
      told(
        'long-running-harness',
        'Left alone, it says the job is finished',
        'An agent that built an app over many sessions either tried everything at once or stopped early. A list of what’s still missing, small steps and notes for the next session helped.',
      ),
      told(
        'magentic-ui',
        'With a helper, 52% instead of 30%',
        'The helper was another model that had notes about the task. It could improve the plan, was asked in one task of ten, and gave the answer itself in 18%.',
      ),
    ],
    'Work can go on overnight, on your computers or in the cloud. A goal says what “done” means, and a repair that fails three times comes back to you.',
    'How many tries, how much money, until when, and whether you’re asked in between. <a href="/features/always-on">Always-On</a>',
  ),
};
