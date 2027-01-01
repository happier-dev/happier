// Experiments shown on /studies and on /features/orchestration, so that a number is written once. Sources: library.js.
import { pc, per, plain } from './units.js';

export const FINANCE = {
        title: 'Questions about finances, which fall into parts',
        unit: pc,
        sum: '<b>Every team did better than one agent.</b> All had the same budget.',
        arms: [
          ['alone', 1, 'One agent', 0, 'One agent is the measure here.'],
          [
            'apart',
            3,
            'Side by side',
            57,
            'Three agents who know nothing of each other, with their answers joined at the end: 57% better.',
          ],
          [
            'equals',
            3,
            'All equal',
            74.5,
            'Three who talk it through, with no lead: 74.5% better.',
          ],
          [
            'lead',
            3,
            'With a lead',
            80.8,
            'A lead hands out the parts and puts the answers together: 80.8% better.',
            'best',
          ],
        ],
      };
export const PLANNING = {
        title: 'A planning game, where each step needs the one before',
        unit: pc,
        sum: '<b>Every team did worse.</b> Same agents, same budget, other work.',
        arms: [
          [
            'alone',
            1,
            'One agent',
            0,
            'One agent is the measure here, and did best.',
            'best',
          ],
          [
            'apart',
            3,
            'Side by side',
            -70,
            'Three who know nothing of each other: 70% worse.',
          ],
          [
            'equals',
            3,
            'All equal',
            -41.5,
            'Three who talk it through: 41.5% worse.',
          ],
          [
            'lead',
            3,
            'With a lead',
            -50.3,
            'A lead and three helpers: 50.3% worse.',
          ],
        ],
      };
export const CONFLICT = {
        title: 'Two agents in the same code: runs with a merge conflict',
        unit: per,
        sum: '<b>A plan in the first message, and far fewer clashes.</b> It didn’t lead to more finished tasks, though. Tidy isn’t the same as right.',
        arms: [
          [
            'equals',
            2,
            'No plan first',
            51.5,
            'Without a plan in the first message, every second run had a conflict.',
          ],
          [
            'equals',
            2,
            'Plan first',
            29.4,
            'When the first message was a plan, 29.4%.',
            'best',
          ],
        ],
      };
export const LETTA = {
        title: 'How much faster a model’s answers got',
        unit: pc,
        sum: 'With Claude Opus 5.5. On average over both of their tasks, the order was the same.',
        arms: [
          [
            'lead',
            3,
            'Report to the lead',
            13,
            'Helpers only report to the lead: 13% faster.',
          ],
          [
            'program',
            3,
            'Led by a program',
            33,
            'The lead writes a program that runs them: 33% faster.',
          ],
          [
            'talk',
            3,
            'Write to each other',
            42,
            'Helpers can write to each other, too: 42% faster.',
            'best',
          ],
        ],
      };
export const TWENTY = {
        title: 'Twenty equals with one shared list: how many they were worth',
        unit: (v) => (v === 3 ? '1 to 3' : v),
        sum: 'They waited for each other, and nobody took the hard parts.',
        arms: [
          ['crowd', 20, 'Agents at work', 20, 'Twenty agents were running.'],
          ['crowd', 3, 'What came out', 3, 'As much as one to three agents.'],
        ],
      };
export const RULES = {
        title: 'Million tokens for a run, four agents',
        unit: plain,
        sum: 'They agreed on a plan, voted on when to stop, and whoever had nothing to do slept.',
        arms: [
          [
            'equals',
            4,
            'No rules',
            23.9,
            'Without rules, every run went on until its time was up.',
          ],
          [
            'equals',
            4,
            'A few rules',
            9,
            'With them: 9 million tokens, and about the same result.',
            'best',
          ],
        ],
      };
export const KINDER = {
        title: 'How well a model tells good code from bad',
        unit: plain,
        sum: '1 is perfect, 0.5 is guessing. In the chat where it wrote the code, it’s kinder to itself.',
        arms: [
          [
            'self',
            1,
            'In the same answer',
            0.89,
            'Asked in the very answer it wrote: 0.89.',
          ],
          [
            'self',
            1,
            'Asked afterwards',
            0.92,
            'Asked later in the same chat: 0.92.',
          ],
          [
            'check',
            1,
            'In a fresh chat',
            0.99,
            'Asked in a fresh chat, about the same code: 0.99.',
            'best',
          ],
        ],
        min: 0,
        max: 1,
      };
export const AGREE = {
        title: 'A lead speaks. How do the helpers begin their answer?',
        unit: (v) => (v === 1 ? 'under 1%' : `about ${v}%`),
        sum: '<b>“Building on your point …”</b> With a lead in the group, hardly anybody ever disagreed.',
        arms: [
          [
            'lead',
            2,
            'They agree',
            61,
            'In about 61% of sessions, the helpers opened by agreeing.',
          ],
          [
            'lead',
            2,
            'They push back',
            1,
            'In under 1%, somebody pushed back.',
            'best',
          ],
        ],
      };
