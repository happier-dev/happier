import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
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
    /** Which agent does each part, offered under Options. */
    agents?: React.ReactNode;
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
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const agent = draft.measurement === null;
    const pending = starting || props.busy === true;
    const problemRef = React.useRef<React.ComponentRef<typeof Text>>(null);
    const scrollSource = usePopoverScrollSourceRef();
    const reducedMotion = useReducedMotionPreference();
    // A refusal stands below everything that was typed: bring it into view, or Start seems to have done nothing.
    React.useEffect(() => {
        if (props.problem && !pending) revealInScrollSource(problemRef.current, scrollSource, { reducedMotion, nearest: true });
    }, [pending, props.problem, reducedMotion, scrollSource]);
    const incomplete = readExperimentStartProblem(subject, draft) !== null;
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
            lead={(
                <View style={styles.note}>
                    <Icon name="shield-check" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <Text variant="body" style={styles.noteWords}>{agent ? t('experiments.startNoteAgent') : subject.now === null ? t('experiments.startNoteMeasure') : t('experiments.startNote')}</Text>
                </View>
            )}>
            <RoundButton title={agent ? t('experiments.askAgent') : t('experiments.start')} disabled={incomplete || blocked || pending} loading={pending} onPress={() => { void start(); }} testID="experiment-start" />
        </ModalCardFooterActions>
    ), [agent, blocked, incomplete, onClose, pending, start, subject.now, theme]);
    const chrome = React.useMemo(() => ({
        kind: 'card' as const, header: 'question' as const, title: subject.heading ?? t('experiments.startTitle'), screenKey: 'how', phonePresentation: 'sheet' as const,
        scrollHost: 'bounded' as const, bodyScroll: 'auto' as const, dimensions: { size: 'md' as const }, testID: 'experiment-start-window', footer,
    }), [footer, subject.heading]);
    useModalCardChrome(setChrome, chrome);
    return (
        <View style={[styles.root, { paddingHorizontal: gutter }]}>
            <ExperimentStartForm subject={subject} draft={draft} place={props.place} agents={agent ? undefined : props.agents} initialOptionsOpen={props.initialOptionsOpen} onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))} />
            {props.notice}
            {props.problem ? <Text ref={problemRef} variant="body" accessibilityRole="alert" accessibilityLiveRegion="polite" testID="experiment-start-problem" style={styles.problem}>{props.problem}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s16 },
    note: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    noteWords: { flexShrink: 1, color: theme.colors.text.secondary },
    problem: { color: theme.colors.state.danger.textForeground },
}));
