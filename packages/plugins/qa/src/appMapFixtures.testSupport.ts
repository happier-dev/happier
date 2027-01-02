import type { AppFeaturePageV1 } from '@happier-dev/plugin-sdk/resources';

import type { AppFeature, AppFeatureState, AppMap } from './appMap.js';
import type { QaOverview, QaProject } from './overview.js';
import { NOW } from './qaFixtures.testSupport.js';
import type { QaTest } from './qaTests.js';

/** One Project's app as its pages describe it, in every state a feature can have. */
export const LEDGER: QaProject = { key: 'ledger', label: 'ledger', workspaceId: 'ref-ledger', offline: false,
    target: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/work/ledger' } } };

const YESTERDAY = new Date(NOW - 20 * 3_600_000).toISOString();

export function ledgerTest(name: string, title: string, status: QaTest['status'], more: Partial<QaTest> = {}): QaTest {
    const path = `.happier/workflows/${name}.yaml`;
    return { key: `project:ledger:repo:${path}`, purpose: 'test', title, path, project: LEDGER, runBy: [],
        open: { kind: 'repository', workflow: `repo:${path}`, workspaceId: 'ref-ledger' }, status,
        ...(status === undefined || status === 'not_run' ? {} : { lastRun: { runId: `run-${name}`, at: YESTERDAY } }), ...more };
}

export function ledgerFeature(name: string, title: string, state: AppFeatureState, page: Partial<AppFeaturePageV1> = {}, tests?: readonly QaTest[]): AppFeature {
    const found = tests ?? (state === 'passed' || state === 'failed' || state === 'not_run' ? [ledgerTest(name, `${title} works`, state)] : []);
    const named: AppFeature['tests'] = state === 'moved' || state === 'unread'
        ? [{ path: `.happier/workflows/${name}.yaml`, title: `${title} works`, unavailable: state }]
        : found.map(test => ({ path: test.path!, title: test.title, test }));
    return { project: LEDGER, state, tests: named, page: { name, title, way: [], picture: { file: `${name}.png`, date: '2025-12-28' },
        ...page, tests: named.map(({ path, title }) => ({ path, title })) } };
}

export const NOT_REACHED = ledgerFeature('plan', 'Change your plan', 'no_test', {
    notReached: 'only the owner sees it, and the account signed in was ledger-dev.', way: ['Open Settings in the side column', 'Choose Plan'] });

export const LEDGER_MAP: AppMap = {
    unreadable: 0, changed: { by: 'Mika Tanaka', at: '2026-12-28T09:00:00.000Z' }, notReached: [NOT_REACHED],
    groups: [
        { name: 'Getting started', features: [
            ledgerFeature('signin', 'Sign in', 'passed', { worksWhen: 'your payments are on the screen.', way: ['Open Ledger and type your email and password', 'Press Sign in'] }),
            ledgerFeature('import', 'Bring in payments from a file', 'passed', { worksWhen: 'the payments of the file are in the list, each once.' }),
            ledgerFeature('invite', 'Invite somebody', 'no_test', { worksWhen: 'Mika stands in the list as “Invited just now”, and has an email.',
                way: ['Open Settings in the side column', 'Choose Household', 'Press Invite somebody', 'Type an address and send it'],
                alsoTry: 'The same address twice. Ledger should say that it’s already invited.' }),
        ] },
        { name: 'Every day', features: [
            ledgerFeature('find', 'Find a payment', 'passed', { worksWhen: 'every payment on the screen has the word in it.' }),
            ledgerFeature('filter', 'Keep a filter', 'failed', { worksWhen: 'only the payments you asked for are left, also after a reload.',
                way: ['Narrow the list, for example to Dining over $40', 'Press Save filter and give it a name', 'Choose it in the side column'],
                alsoTry: 'Rename it. The payments should stay the same.' }, [
                ledgerTest('search', 'Search narrows a saved filter', 'passed'),
                ledgerTest('rename', 'Renaming keeps the filter’s results', 'failed', { failedStepTitle: 'Press Enter' }),
                ledgerTest('delete', 'Deleting asks for confirmation', 'passed'),
            ]),
            ledgerFeature('split', 'Split a payment', 'moved', { worksWhen: 'the other person sees their half and can say yes.' }),
        ] },
        { name: 'When the month ends', features: [
            ledgerFeature('budget', 'Set a budget', 'no_test', { worksWhen: 'the category says how much is left of the new amount.', picture: undefined,
                way: ['Choose Budgets in the side column', 'Press the amount of a category', 'Choose how much and press Set budget'],
                alsoTry: 'An amount of nothing. It should take the budget away, not set it to $0.' }),
            ledgerFeature('export', 'Take a month as a file', 'passed', { worksWhen: 'the file has the same payments as the screen.' }),
        ] },
    ],
};

export const NO_MAP: AppMap = { groups: [], notReached: [], unreadable: 0 };

/** A Project whose tests were read and that has none. */
export const NO_TESTS: QaOverview = {
    projects: { value: [LEDGER] }, tests: new Map([['ledger', { value: { definitions: [], issues: [], truncated: false } }]]),
    repositoryVerdicts: new Map([['ledger', { byKey: new Map(), complete: true }]]),
    library: { value: { definitions: [], needsYou: [], verdicts: { byKey: new Map(), complete: true } } },
} as unknown as QaOverview;
