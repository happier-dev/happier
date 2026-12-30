import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { t } from '@/text';
import type { CustomModalInjectedProps } from '@/modal/types';

import { ExperimentStartForm } from './ExperimentStartForm';
import { EMPTY_EXPERIMENT_START_DRAFT, readExperimentStartProblem, type ExperimentStartDraft, type ExperimentStartSubject } from './experimentStartDraft';

export type ExperimentStartWindowInput = Readonly<{
    subject: ExperimentStartSubject;
    draft?: Partial<ExperimentStartDraft>;
    initialOptionsOpen?: boolean;
    /** Where it runs, as a field of the place owner; an experiment of a page that already has its place names none. */
    place?: React.ReactNode;
    /** The start is on its way, held by its owner. */
    busy?: boolean;
    /** The owner cannot start it yet (it has no place). */
    blocked?: boolean;
    /** Why the last start was refused. */
    problem?: string | null;
    notice?: React.ReactNode;
    /** The caller's own way to start: a Run, the answer to a proposal, or a message to an agent. It closes the window by resolving to true. */
    onStart: (draft: ExperimentStartDraft) => boolean | Promise<boolean>;
}>;

/** The one window that starts an experiment, from wherever it was opened. */
export function ExperimentStartWindow(props: ExperimentStartWindowInput & CustomModalInjectedProps) {
    const { subject, onStart, onClose, setChrome } = props;
    const [draft, setDraft] = React.useState<ExperimentStartDraft>(() => ({ ...EMPTY_EXPERIMENT_START_DRAFT, ...props.draft }));
    const [starting, setStarting] = React.useState(false);
    const gutter = useFlowSheetGutterPx();
    const incomplete = readExperimentStartProblem(subject, draft) !== null;
    const agent = draft.measurement === null;
    const pending = starting || props.busy === true;
    const blocked = !agent && props.blocked === true;
    const start = React.useCallback(async () => {
        setStarting(true);
        try {
            if (await onStart(draft)) onClose();
        } finally {
            setStarting(false);
        }
    }, [draft, onClose, onStart]);
    const footer = React.useMemo(() => (
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: pending }}
            note={agent ? t('experiments.startNoteAgent') : subject.now === null ? t('experiments.startNoteMeasure') : t('experiments.startNote')}>
            <RoundButton title={agent ? t('experiments.askAgent') : t('experiments.start')} disabled={incomplete || blocked || pending} loading={pending} onPress={() => { void start(); }} testID="experiment-start" />
        </ModalCardFooterActions>
    ), [agent, blocked, incomplete, onClose, pending, start, subject.now]);
    const chrome = React.useMemo(() => ({
        kind: 'card' as const, header: 'question' as const, title: subject.heading ?? t('experiments.startTitle'), screenKey: 'how', phonePresentation: 'sheet' as const,
        scrollHost: 'bounded' as const, bodyScroll: 'auto' as const, dimensions: { size: 'md' as const }, testID: 'experiment-start-window', footer,
    }), [footer, subject.heading]);
    useModalCardChrome(setChrome, chrome);
    return (
        <View style={[styles.root, { paddingHorizontal: gutter }]}>
            <ExperimentStartForm subject={subject} draft={draft} place={props.place} initialOptionsOpen={props.initialOptionsOpen} onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))} />
            {props.notice}
            {props.problem ? <Text variant="body" accessibilityRole="alert" accessibilityLiveRegion="polite" testID="experiment-start-problem" style={styles.problem}>{props.problem}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s16 },
    problem: { color: theme.colors.state.danger.textForeground },
}));
