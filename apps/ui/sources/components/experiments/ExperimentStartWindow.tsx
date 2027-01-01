import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { t } from '@/text';
import type { CustomModalInjectedProps } from '@/modal/types';

import { ExperimentStartForm } from './ExperimentStartForm';
import { describeExperimentVisitorNote } from './ExperimentVisitorFields';
import { EMPTY_EXPERIMENT_START_DRAFT, readExperimentEndsAt, readExperimentStartProblem, type ExperimentStartDraft, type ExperimentStartSubject, type ExperimentWay } from './experimentStartDraft';

export type ExperimentStartWindowInput = Readonly<{
    subject: ExperimentStartSubject;
    draft?: Partial<ExperimentStartDraft>;
    initialOptionsOpen?: boolean;
    requireComparator?: boolean;
    requireProjectForAgent?: boolean;
    strictComparators?: boolean;
    /** Where it runs, as a field of the place owner; an experiment of a page that already has its place names none. */
    place?: React.ReactNode;
    /** Which agent does each part of this way and what counts while they work, offered under Options. */
    agents?: (way: ExperimentWay) => React.ReactNode;
    canSchedule?: boolean;
    /** What the button says where these choices are kept for later instead of started. */
    submitTitle?: string;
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
    const [draft, setDraft] = React.useState<ExperimentStartDraft>(() => {
        const opened = { ...EMPTY_EXPERIMENT_START_DRAFT, ...props.draft };
        const nowMs = Date.now();
        return { ...opened, endsAtMs: opened.endsAtMs !== undefined && opened.endsAtMs > nowMs ? opened.endsAtMs : readExperimentEndsAt(opened.hours, nowMs) };
    });
    const [directionChosen, setDirectionChosen] = React.useState(!props.requireComparator);
    const [starting, setStarting] = React.useState(false);
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const visitors = draft.answerFrom === 'visitors' ? draft.visitors : undefined;
    const agent = draft.measurement === null && !visitors;
    const pending = starting || props.busy === true;
    const startProblem = readExperimentStartProblem(subject, draft);
    const incomplete = startProblem !== null || !directionChosen;
    const refusal = pending ? null : startProblem === 'time_over' ? t('experiments.endsByOver') : props.problem ?? null;
    const blocked = (props.requireProjectForAgent || !agent) && props.blocked === true;
    const start = React.useCallback(async () => {
        // The window may have stood open past the time that was chosen in it: draw it again, and it says so.
        if (!directionChosen || readExperimentStartProblem(subject, draft) !== null) return setDraft((current) => ({ ...current }));
        setStarting(true);
        try {
            if (await onStart(draft)) onClose();
        } finally {
            setStarting(false);
        }
    }, [directionChosen, draft, onClose, onStart, subject]);
    const footer = React.useMemo(() => (
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: pending, testID: 'experiment-start-cancel' }} phoneCancel
            status={refusal} statusTone="danger" statusTestID="experiment-start-problem"
            lead={refusal ? undefined : (
                <View style={styles.note}>
                    <Icon name="shield-check" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <Text variant="body" style={styles.noteWords}>{agent ? t('experiments.startNoteAgent') : visitors ? describeExperimentVisitorNote(visitors) : subject.now === null ? t('experiments.startNoteMeasure') : t('experiments.startNote')}</Text>
                </View>
            )}>
            <RoundButton title={agent ? t('experiments.askAgent') : props.submitTitle ?? (draft.when === 'schedule' && !visitors ? t('experiments.rounds.chooseWhen') : t('experiments.start'))} disabled={incomplete || blocked || pending} loading={pending} onPress={() => { void start(); }} testID="experiment-start" />
        </ModalCardFooterActions>
    ), [agent, blocked, draft.when, incomplete, onClose, pending, props.submitTitle, refusal, start, subject.now, theme, visitors]);
    const chrome = React.useMemo(() => ({
        kind: 'card' as const, header: 'question' as const, title: subject.heading ?? t('experiments.startTitle'), screenKey: 'how', phonePresentation: 'sheet' as const,
        scrollHost: 'bounded' as const, bodyScroll: 'auto' as const, dimensions: { size: 'md' as const }, testID: 'experiment-start-window', footer,
    }), [footer, subject.heading]);
    useModalCardChrome(setChrome, chrome);
    return (
        <View style={[styles.root, { paddingHorizontal: gutter }]}>
            <ExperimentStartForm subject={subject} draft={draft} place={props.place} agents={agent ? undefined : props.agents?.(draft.way)} canSchedule={props.canSchedule} initialOptionsOpen={props.initialOptionsOpen} directionUnchosen={!directionChosen} strictComparators={props.strictComparators} onChange={(patch) => {
                if (patch.comparator !== undefined) setDirectionChosen(true);
                setDraft((current) => ({ ...current, ...patch }));
            }} />
            {props.notice}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s16 },
    note: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    noteWords: { flexShrink: 1, color: theme.colors.text.secondary },
}));
