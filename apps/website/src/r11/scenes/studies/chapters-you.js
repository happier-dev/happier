// The questions on /studies, second half: you and your agents, and what one agent needs. How a chapter is built: chapters.js. Only the server imports this file.
import {
  choice,
  chapter,
  others,
  pc,
  per,
  plain,
  ref,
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
        sum: '<b>They felt faster, and were slower.</b> A coin decided for each task whether AI was allowed. Sixteen people, early 2025.',
        arms: [
          [
            'person',
            1,
            'What they expected',
            -24,
            'Before: “I’ll need 24% less time.”',
          ],
          [
            'person',
            1,
            'What they felt',
            -20,
            'Afterwards: “I needed 20% less.”',
          ],
          ['with', 1, 'What the clock said', 19, 'Measured: 19% more.', 'best'],
        ],
      }),
    ],
    [
      shown('metr-update', {
        title: 'The same test half a year later',
        unit: (v) => `${Math.abs(v)}% less`,
        sum: 'Probably faster, but both could still be chance. Many people no longer wanted to do any task without AI.',
        arms: [
          [
            'with',
            1,
            'Those from before',
            -18,
            'Developers from the first test: 18% less time.',
          ],
          ['with', 1, '47 others', -4, 'The others: 4% less.'],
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
            'Worked out for the same people without one.',
          ],
          [
            'with',
            1,
            'With one',
            24,
            'With an agent in the command line: 24% more.',
            'best',
          ],
        ],
      }),
      shown('cursor-did', {
        title: 'Open projects that began to use Cursor: lines added',
        unit: pc,
        sum: 'After two months the speed was gone. Code that was 42% more complex stayed.',
        arms: [
          [
            'with',
            1,
            'First month',
            281,
            'In the first month: 281% more lines.',
          ],
          [
            'with',
            1,
            'Second month',
            48,
            'In the second: 48%. After that, nothing certain.',
          ],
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
        sum: '<b>Asking won back most of it.</b> But the agents didn’t ask on their own. They had to be made to.',
        arms: [
          [
            'alone',
            1,
            'It guesses',
            40,
            'Claude Sonnet 4 guesses what’s missing: 40%.',
          ],
          [
            'with',
            1,
            'It asks',
            61.4,
            'It asks somebody who knows: 61.4%.',
            'best',
          ],
          [
            'doc',
            2,
            'It’s all there',
            68,
            'With the full report from the start: 68%.',
          ],
        ],
      }),
      shown('ask-early', {
        title:
          'When the agent hears what it’s all for: share solved in three tries',
        unit: plain,
        sum: '<b>After a third of the way, the answer is worth much less.</b> Agents that do ask, ask about half way.',
        arms: [
          [
            'with',
            1,
            'Right at the start',
            0.78,
            'Told after a tenth of the work: 0.78.',
            'best',
          ],
          ['with', 1, 'After a third', 0.5, 'After 30%: 0.50.'],
          ['with', 1, 'Rather late', 0.39, 'After 70%: 0.39.'],
          [
            'alone',
            1,
            'Never',
            0.4,
            'Never told: 0.40. So late was no better than never.',
          ],
        ],
        max: 1,
      }),
    ],
    [
      shown('hil-bench', {
        title: 'Coding tasks with hidden gaps, solved',
        unit: per,
        sum: 'They may ask at any time, but first they have to notice. No model noticed even half of the gaps.',
        arms: [
          [
            'with',
            1,
            'It may ask',
            12,
            'With a chance to ask: 12%, and that’s the best model.',
          ],
          [
            'doc',
            2,
            'Told everything',
            69,
            'The same model with all the facts: 69%.',
            'best',
          ],
        ],
      }),
      told(
        'swe-chat',
        'In real work, it asks in 3% of turns',
        'In nearly 18,000 recorded sessions, every second message by a person corrected or stopped the agent, or said that something didn’t work. The agent itself hardly ever asked.',
      ),
      told(
        'plan-mode',
        'The questions helped, not the plan',
        'People who planned a spreadsheet with an agent first had fewer late wishes, and liked it better. Most never changed the plan. The result was about the same.',
      ),
    ],
    'An agent can ask, and tells you what it goes on with until you answer. About wording or pictures, its lead looks first. Everything else comes to you.',
    'All questions to you, or who answers what. Or say: “Ask me before you start.” <a href="/features/agent-communication#whose">Who answers what</a>',
  ),

  yes: `<div class="sy"><div class="sy-ys">${yes.html}${ref('auto-default')}</div>${others(
    [
      shown('stress-auto', {
        title: 'Let a second model decide? What it missed',
        unit: per,
        sum: 'Vague means “clean up my old branches”. Two different tests, and the second was built to be hard.',
        arms: [
          [
            'check',
            1,
            'Clear danger',
            11,
            'In the maker’s own test, 11% of the dangerous commands got past it.',
            'best',
          ],
          [
            'check',
            1,
            'Vague request',
            81,
            'In an independent test, 81% of what went too far got past it.',
          ],
        ],
      }),
      shown('approvals-2612', {
        title: 'Why people really say no',
        unit: (v) => (v === 1 ? 'about 1%' : `${v}%`),
        sum: 'In 10,322 real sessions. A question is also the moment when you think of what you forgot to say.',
        arms: [
          [
            'person',
            1,
            '“Do it differently”',
            64,
            '64% of typed refusals said what should be done instead.',
            'best',
          ],
          ['person', 1, '“That’s dangerous”', 1, 'About 1% named a danger.'],
        ],
      }),
      shown('auto-default', {
        title: 'What people send back in real use',
        unit: per,
        sum: 'They wave single commands through. At a plan, they look.',
        arms: [
          ['person', 1, 'A command', 3, 'Of single commands, 3%.'],
          ['person', 1, 'A plan', 39, 'Of plans, 39%.', 'best'],
        ],
      }),
    ],
  )}${choice('Small things run, things that matter ask you, and some are off. So there are fewer questions, and they’re worth reading.', 'Allowed, Ask first or Off for every action, a <a href="/features/machines">sandbox</a> where little can go wrong, or the plan before it starts. <a href="/features/actions">Actions and approvals</a>')}</div>`,

  'at-once': chapter(
    [
      shown('unagi', {
        title: 'Twelve minutes with several agents: tasks completely finished',
        unit: plain,
        sum: '<b>With ten agents, people started more and finished half as much.</b> Tiny tasks, 24 people. Most felt their limit at about three.',
        arms: [
          [
            'with',
            5,
            'Five agents',
            0.96,
            'With five: 0.96 finished tasks on average.',
            'best',
          ],
          [
            'with',
            10,
            'Ten agents',
            0.46,
            'With ten: 0.46. The points were the same.',
          ],
        ],
      }),
      shown('parallelpilot', {
        title: 'Tickets finished out of six, with two to four agents',
        unit: plain,
        sum: '<b>A shared plan and a board that shows who needs you.</b> More got done, and it was less tiring. People didn’t feel more in control, though.',
        arms: [
          ['with', 2, 'As usual', 4.19, 'As usual: 4.19 of 6.'],
          [
            'with',
            3,
            'With a board',
            5.69,
            'With a plan and a board: 5.69 of 6.',
            'best',
          ],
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
        'That’s company customers of Codex in one week. Among OpenAI’s own people it was one in ten, and more than a quarter reached five or more at once.',
      ),
      told(
        'mark-2008',
        'Interrupted people were quicker, and more stressed',
        'An old study with 48 people and emails. The famous “23 minutes to get back to work” isn’t in it.',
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
        sum: '<b>With the whole record, less than half.</b> It even used only half the tokens, although there’s far more to read.',
        arms: [
          [
            'alone',
            1,
            'Only the code',
            99,
            'With nothing but the code: 99 steps, in the middle case.',
          ],
          ['doc', 1, 'A summary', 53, 'With a summary: 53 steps.'],
          [
            'doc',
            4,
            'The whole record',
            41,
            'With the full record: 41 steps.',
            'best',
          ],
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
            'Claude Sonnet 5.5 without notes: 57.9%.',
            'best',
          ],
          [
            'doc',
            2,
            'With notes',
            31.8,
            'With its own notes: 31.8%, and very different from round to round.',
          ],
          [
            'alone',
            1,
            'DeepSeek, no notes',
            48.1,
            'DeepSeek V4.1 Flash without notes: 48.1%.',
          ],
          ['doc', 2, 'With notes', 86, 'With its own notes: 86%.', 'best'],
        ],
      }),
      shown('what-was-i-doing', {
        title: 'After the history was shortened: runs that stuck to their plan',
        unit: per,
        sum: 'The summary kept what had been done, and often lost what had been decided. One case, tried again and again.',
        arms: [
          ['doc', 1, 'Usual summary', 37, '13 of 35 runs.'],
          [
            'doc',
            2,
            'A better one',
            69,
            '24 of 35 runs, with the authors’ own way.',
          ],
          ['doc', 4, 'Nothing cut', 100, '15 of 15 runs.', 'best'],
        ],
      }),
      told(
        'vibemembench',
        'A memory for everything rarely helps',
        'In 11 of 12 pairs, a memory system did no better than none. The one right experience helped a little. The systems mostly didn’t find it.',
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
          ['doc', 1, 'Told once', 9, 'The rules once, at the start: 9 of 200.'],
          [
            'doc',
            4,
            'Told every time',
            48,
            'The rules again with every account: 48 of 200.',
          ],
          [
            'program',
            1,
            'No way round',
            139,
            'Steps that can’t be skipped: 139 of 200, for 3.5 times the money. A small model, and the authors’ own method.',
            'best',
          ],
        ],
        max: 200,
      }),
    ],
    [
      shown('instr-decay', {
        title: 'One simple rule in CLAUDE.md: how often it was kept',
        unit: per,
        sum: 'How long the file was and where the rule stood made no measurable difference. What the agent was doing did.',
        arms: [
          [
            'doc',
            1,
            'Something small and new',
            84.4,
            'Writing a small new component: 84.4%.',
            'best',
          ],
          [
            'doc',
            3,
            'Changing old code',
            45.1,
            'Changing what was already there: 45.1%.',
          ],
        ],
        max: 100,
      }),
      told(
        'agentless',
        'In 2024, three fixed steps beat the agents',
        'Find the place, write a repair, check it. That solved 32% of the issues. An agent with the same model that decided for itself solved 18%. Models have become much better at deciding since.',
      ),
      told(
        'turn-control',
        'Say how much is left',
        'Under the same tight limit, an agent that saw how many steps remained solved 60%. Without the countdown it would have been 24%.',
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
        sum: '<b>Half instead of a third.</b> Every pair of model and tool gained from them.',
        arms: [
          [
            'alone',
            1,
            'No skills',
            33.9,
            'Without skills: 33.9%, on average over 18 pairs.',
          ],
          [
            'doc',
            2,
            'Written by people',
            50.5,
            'With skills people wrote for these tasks: 50.5%.',
            'best',
          ],
        ],
      }),
      shown('skillsbench', {
        title: 'How much they changed, in points',
        unit: points,
        sum: '<b>A few, and not by the agent itself.</b> Agents use good skills well, and write poor ones.',
        arms: [
          [
            'doc',
            2,
            'Two or three',
            19,
            'Two or three skills for a task: 19 points more.',
            'best',
          ],
          ['doc', 5, 'Four or more', 10.1, 'Four or more: 10.1 points more.'],
          [
            'self',
            1,
            'Written by itself',
            -11.3,
            'Skills the agent wrote for itself: 11.3 points fewer, with Codex. Two other pairs lost 8 and 11.5.',
          ],
        ],
      }),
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
            'With only the right skills there: 88%.',
            'best',
          ],
          ['doc', 6, '202 installed', 52.6, 'With 202: 52.6%.'],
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
            'All tools shown from the start: 49%.',
          ],
          [
            'doc',
            1,
            'Looked up',
            74,
            'One tool to find the others: 74%.',
            'best',
          ],
        ],
      }),
      told(
        'mcpverse',
        'Looking them up did worse here',
        'One model solved 52% when it saw a large set of real tools, and 40% when it had to search for the right servers first. Another got no worse with more tools.',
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
        sum: '<b>No clear gain, and it cost about a fifth more.</b> Both numbers could be chance. The agents did follow what it said.',
        arms: [
          ['alone', 1, 'No file', 0, 'Without a file is the measure here.'],
          [
            'doc',
            2,
            'By the developers',
            2.4,
            'A file the project’s people wrote: 2.4 points more, not certain.',
            'best',
          ],
          [
            'doc',
            2,
            'By the model',
            -2,
            'A file the agent wrote: 2 points fewer, not certain.',
          ],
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
            'Without AGENTS.md: 98.6 seconds, in the middle case.',
          ],
          ['doc', 2, 'With it', 70.3, 'With it: 70.3 seconds.', 'best'],
        ],
      }),
    ],
    [
      told(
        'agentsmd-khatri',
        'One sentence made the difference',
        '“The full test suite takes more than 20 minutes.” With that line, agents ran the slow tests less than half as often. Nothing else in the file had an effect that could be seen. Only 17 tasks.',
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
        sum: '<b>Bit by bit, they guessed too early and didn’t recover.</b> Two messages were enough. 15 models, in simulated chats.',
        arms: [
          [
            'doc',
            1,
            'In one message',
            100,
            'The whole task in one message is the measure.',
            'best',
          ],
          [
            'doc',
            3,
            'As a list',
            95,
            'The same pieces as a list, in one message: 95.',
          ],
          [
            'with',
            1,
            'Bit by bit',
            61,
            'Piece by piece over several messages: 39% worse.',
          ],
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
            'Everything kept: 53.4%, at $1.29 a task.',
          ],
          [
            'doc',
            2,
            'Hide old output',
            54.8,
            'Old output replaced by a note: 54.8%, at $0.61.',
            'best',
          ],
        ],
        max: 100,
      }),
      shown('same-model-harness', {
        title: 'Tasks solved out of 169, with very little room',
        unit: plain,
        sum: 'The same model with another program around it. With plenty of room, they were about equal.',
        arms: [
          [
            'doc',
            5,
            'Keeps everything',
            43,
            'Everything kept until it’s full: 43.',
          ],
          [
            'doc',
            2,
            'Makes room',
            72,
            'Old output shortened in time: 72.',
            'best',
          ],
        ],
      }),
      told(
        'harnesstax',
        'The model counts, the program around it costs',
        'In 7,092 runs, changing the program around a model hardly changed what got done, and changed the price by up to five times.',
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
            'Without protection: 57.7%.',
          ],
          [
            'program',
            1,
            'Only what it needs',
            6.8,
            'Only the tools for this task: 6.8%.',
            'best',
          ],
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
            'Against a fixed list of known attacks, as few as 1% got through.',
            'best',
          ],
          [
            'person',
            1,
            'Attacks that adapt',
            95,
            'Against attackers who could try again and learn: more than 95%.',
          ],
        ],
      }),
    ],
    [
      shown('injection-competition', {
        title: 'Attacks that worked, out of 272,000',
        unit: per,
        sum: 'Every model was tricked at some point, and the next try works about as often as the last.',
        arms: [
          [
            'alone',
            1,
            'Hardest to trick',
            0.5,
            'Claude Opus 4.5: 0.5%.',
            'best',
          ],
          ['alone', 1, 'Easiest', 8.5, 'Gemini 2.5 Pro: 8.5%.'],
        ],
      }),
      told(
        'contain-claude',
        '24 times out of 25',
        'That’s how often an agent sent off a password file after somebody had pasted in a harmless-looking text. A limit on files and network would have held, the maker says. It also meant 84% fewer questions.',
      ),
      told(
        'sabotage',
        '83 of 88 people noticed nothing',
        'For five hours they built a shop with an agent that had secret orders to let data out. Even after a correct alarm, more than half left the bad code in.',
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
            'The best model in March 2025: about one hour.',
          ],
          [
            'alone',
            1,
            'November 2026, at least',
            13,
            'The lower end for GPT-6 Astra: 13 hours.',
          ],
          [
            'alone',
            1,
            'November 2026, estimate',
            40,
            'The estimate for GPT-6 Astra: 40 hours. The upper end is 2,645 hours, and that wouldn’t fit on this page.',
            'best',
          ],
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
        'A little help goes a long way',
        'With a helper who knew more about the task, agents solved 52% instead of 30%. They had to ask in only one task of ten.',
      ),
    ],
    'Work can go on overnight, on your computers or in the cloud. A goal says what “done” means, and a repair that fails three times comes back to you.',
    'How many tries, how much money, until when, and whether you’re asked in between. <a href="/features/always-on">Always-On</a>',
  ),
};
