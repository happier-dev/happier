import * as React from 'react';

import { ExperimentsPage, type ExperimentsEntry } from '@/components/experiments/ExperimentsPage';

import { deploymentTestEntries } from '@/components/projects/deployments/versions/DeploymentTestsView';
import { visitorTestEntry } from '@/components/projects/experiments/visitorTestEntry';
import { createVisitorChanges, createVisitorReading, createVisitorTestDates, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import { EXPERIMENT_SCENES } from './ExperimentPageSpecimen';

const ENTRIES: readonly ExperimentsEntry[] = [
    { id: 'page', title: 'Product page under 2 seconds', line: '2.8 instead of 3.4 seconds so far. Five tries, two of them helped.', state: 'running', now: 'Try 6 of 12, measuring', withVisitors: false, view: EXPERIMENT_SCENES.running },
    { id: 'search', title: 'Search answers in half a second', line: '0.4 instead of 0.9 seconds. Eight tries, four of them helped.', state: 'ended', when: '18 Dec', withVisitors: false, view: EXPERIMENT_SCENES.ended },
    { id: 'start', title: 'The shop starts faster', line: 'It stays at 3.4 seconds. Two tries, none of them helped.', state: 'ended', when: '2 Dec', withVisitors: false, view: EXPERIMENT_SCENES.nothing },
];

/** Tests with visitors in every state: running, waiting for a choice, not started, and over with and without a change. */
function visitorEntries(): readonly ExperimentsEntry[] {
    const [button, signup, delivery, hello] = createVisitorChanges();
    const ids = (change: typeof signup) => change!.environments[0]!.choices.map((choice) => choice.id);
    const over = (change: typeof signup, key: string, title: string, found: 'one-winner' | 'too-close', state: 'decide' | 'kept', keptVersionId: string | null) => {
        const version = change!.environments[0]!;
        const { comparison, measures } = createVisitorReading(found, ids(change));
        return { ...change!, key, title, environments: [{ ...version, key, test: { ...version.test!, ...createVisitorTestDates(true), state, keptVersionId, endedAtMs: VISITOR_VERSIONS_NOW, reading: { state: 'settled' as const, comparison, measures } } }] };
    };
    return deploymentTestEntries([
        over(signup, 'signup-choose', 'Which sign-up page gets more readers?', 'one-winner', 'decide', null), button!, delivery!,
        over(button, 'button-kept', 'Say what sending costs, or wait?', 'one-winner', 'kept', ids(button)[1]!), over(button, 'button-same', 'What should the button say?', 'too-close', 'kept', ids(button)[0]!), hello!,
    ]).map((test) => visitorTestEntry(test, { id: test.change.key, nowMs: VISITOR_VERSIONS_NOW }));
}

/** Dev-only: the page Experiments. `?page=all|visitors|empty|loading`. */
export function ExperimentsPageSpecimen(props: Readonly<{ page: string }>) {
    return <ExperimentsPage entries={props.page === 'loading' ? null : props.page === 'empty' ? [] : props.page === 'visitors' ? visitorEntries() : ENTRIES} onOpen={() => {}} onNew={() => {}} />;
}
