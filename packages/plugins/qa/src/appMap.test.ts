import { describe, expect, it } from 'vitest';
import type { AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { buildAppMap } from './appMap.js';
import { EMPTY_QA_OVERVIEW, repositoryTestKey, type QaOverview, type QaProject } from './overview.js';
import { listQaTests } from './qaTests.js';
import { fileRow } from './qaFixtures.testSupport.js';

const project: QaProject = { key: 'ledger', label: 'Ledger', workspaceId: 'ref', offline: false };
const other: QaProject = { ...project, key: 'other' };
const passing = fileRow('filter', 'test');
const failing = fileRow('rename', 'test');
const missing = fileRow('move', 'test');
const passKey = repositoryTestKey(project.key, passing.workflow);
const failKey = repositoryTestKey(project.key, failing.workflow);
const verdict = (outcome: 'passed' | 'failed') => ({ outcome, at: '2026-12-31', run: { runId: outcome }, redTests: [] });
const overview: QaOverview = {
    ...EMPTY_QA_OVERVIEW, projects: { value: [project, other] },
    tests: new Map([
        [project.key, { value: { definitions: [{ ...passing, status: 'available', consent: 'trusted', purpose: 'test' }, { ...failing, status: 'available', consent: 'trusted', purpose: 'test' }], issues: [], truncated: false } }],
        [other.key, { value: { definitions: [{ ...missing, status: 'available', consent: 'trusted', purpose: 'test' }], issues: [], truncated: false } }],
    ]),
    repositoryVerdicts: new Map([[project.key, { byKey: new Map(), latestByKey: new Map([
        [passKey, verdict('passed')], [failKey, verdict('failed')],
    ]), complete: true }]]),
};

function page(name: string, paths: string[], order: number): AppFeaturePageV1 {
    return { name, title: name, group: 'Filters', order, tests: paths.map(path => ({ path, title: path })), way: [] };
}

describe('App map join', () => {
    it.each([[true, 'moved'], [false, 'unread']] as const)('uses the project filesystem list for missing tests (%s)', (testsComplete, missingState) => {
        const tests = listQaTests(overview);
        const pages = [page('keep', [passing.path], 1), page('recall', [passing.path], 2),
            page('rename', [passing.path, failing.path], 3), page('never linked', [], 4),
            page('old test', [missing.path], 5), { ...page('owner', [], 6), notReached: 'Owner required' }];
        const map = buildAppMap({ project, tests, pages, unreadable: 1, testsComplete });
        const features = map.groups[0].features;
        expect(features.map(({ page, state }) => [page.name, state])).toEqual([
            ['rename', 'failed'], ['never linked', 'no_test'], ['old test', missingState], ['keep', 'passed'], ['recall', 'passed'],
        ]);
        expect(features[0].tests[1].test).toBe(tests.find(test => test.key === failKey));
        expect(features[3].tests[0].test).toBe(features[4].tests[0].test);
        expect(map.notReached.map(feature => feature.page.name)).toEqual(['owner']);
        expect(map.unreadable).toBe(1);
    });
});
