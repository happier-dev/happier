import * as React from 'react';

import { ExperimentsPage, type ExperimentsEntry } from '@/components/experiments/ExperimentsPage';

import { EXPERIMENT_SCENES } from './ExperimentPageSpecimen';

const ENTRIES: readonly ExperimentsEntry[] = [
    { id: 'page', title: 'Product page under 2 seconds', line: '2.8 instead of 3.4 seconds so far. Five tries, two of them helped.', state: 'running', now: 'Try 6 of 12, measuring', withVisitors: false, view: EXPERIMENT_SCENES.running },
    { id: 'search', title: 'Search answers in half a second', line: '0.4 instead of 0.9 seconds. Eight tries, four of them helped.', state: 'ended', when: '18 Dec', withVisitors: false, view: EXPERIMENT_SCENES.ended },
    { id: 'start', title: 'The shop starts faster', line: 'It stays at 3.4 seconds. Two tries, none of them helped.', state: 'ended', when: '2 Dec', withVisitors: false, view: EXPERIMENT_SCENES.nothing },
];

/** Dev-only: the page Experiments. `?page=all|empty|loading`. */
export function ExperimentsPageSpecimen(props: Readonly<{ page: string }>) {
    return <ExperimentsPage entries={props.page === 'loading' ? null : props.page === 'empty' ? [] : ENTRIES} onOpen={() => {}} onNew={() => {}} />;
}
