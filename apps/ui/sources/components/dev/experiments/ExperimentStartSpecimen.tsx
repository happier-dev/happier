import * as React from 'react';
import { View } from 'react-native';

import { ExperimentProposal } from '@/components/experiments/ExperimentProposal';
import { ExperimentStartWindow, type ExperimentStartWindowInput } from '@/components/experiments/ExperimentStartWindow';
import { EMPTY_EXPERIMENT_START_DRAFT, type ExperimentStartDraft, type ExperimentStartSubject } from '@/components/experiments/experimentStartDraft';
import { CustomModal } from '@/modal/components/CustomModal';

const SUBJECT: ExperimentStartSubject = { heading: 'How fast the product page opens', now: 3.4,
    versions: [{ id: 'a', name: 'Send smaller pictures' }, { id: 'b', name: 'Make every page in advance' }, { id: 'c', name: 'Load the reviews later' }] };
const DRAFT: Partial<ExperimentStartDraft> = { objective: 'Get the product page under 2 seconds', unit: 'seconds', goodEnough: '2', aim: '10', measurement: './scripts/measure-product-page.sh',
    versions: ['a', 'b', 'c'], mustStay: ['All 214 tests pass', 'Paying with a card works'] };

const WINDOWS: Readonly<Record<string, Readonly<{ subject: ExperimentStartSubject; draft: Partial<ExperimentStartDraft> }>>> = {
    keep_trying: { subject: SUBJECT, draft: DRAFT },
    compare: { subject: SUBJECT, draft: { ...DRAFT, way: 'compare' } },
    try_one_change: { subject: SUBJECT, draft: { ...DRAFT, way: 'try_one_change' } },
    already: { subject: SUBJECT, draft: { ...DRAFT, goodEnough: '4' } },
    unmeasured: { subject: { ...SUBJECT, now: null }, draft: DRAFT },
    open: { subject: { heading: null, now: null, versions: [] }, draft: {} },
    script: { subject: { heading: null, now: null, versions: [] }, draft: { objective: 'How fast the product page opens', goodEnough: '2', unit: 'seconds', measurement: './scripts/measure.sh', aim: '10' } },
};

/** Dev-only: what an agent proposes, in the width of a card. */
export function ExperimentProposalSpecimen(props: Readonly<{ measured: boolean }>) {
    return (
        <View testID="experiment-page" style={{ width: '100%', maxWidth: 620, padding: 24 }}>
            <ExperimentProposal draft={{ ...EMPTY_EXPERIMENT_START_DRAFT, ...DRAFT }} subject={{ ...SUBJECT, now: null, ...(props.measured ? { stated: '3.4 seconds' } : {}) }} />
        </View>
    );
}

/** Dev-only: the window that starts an experiment, `?window=<name>`, `?options=1`. */
export function ExperimentStartSpecimen(props: Readonly<{ window: string; options?: boolean }>) {
    const [open, setOpen] = React.useState(true);
    return (
        <CustomModal visible={open} onClose={() => setOpen(false)} config={{
            id: 'experiment-start', type: 'custom', component: ExperimentStartWindow, webPlacement: 'top',
            props: { ...(WINDOWS[props.window] ?? WINDOWS.keep_trying!), initialOptionsOpen: props.options === true, canSchedule: true, onStart: () => true } satisfies ExperimentStartWindowInput,
            chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'experiment-start-window' },
        }} />
    );
}
