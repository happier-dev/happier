import { Typography } from '@/constants/Typography';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { readSessionWorkStateFromMetadata } from '@/sync/domains/session/workState/readSessionWorkState';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

import { GoalBudgetDisclosure } from './GoalBudgetDisclosure';
import { SessionGoalContinuationSection } from './SessionGoalContinuationSection';
import { SessionGoalConditions, SessionGoalConditionsEditor, type GoalPersonAnswer, type SessionGoalConditionDraft, type SessionGoalConditionView, type SessionGoalPastAnswerView } from './SessionGoalConditions';
import { SessionGoalStandingSection } from './SessionGoalStandingSection';
import type { SessionGoalStanding } from './useSessionGoalStanding';
import type { SessionKeepGoingTrigger } from './useSessionKeepGoingTrigger';
import { BUSY_DIM_OPACITY, SessionGoalActionsMenu, type SessionGoalMenuAction } from './SessionGoalActionsMenu';
import { GoalUsageMetadata } from './GoalUsageMetadata';
import { projectSessionGoalHeadline } from './sessionGoalConditionViews';
import { resolveGoalActionCapabilities, resolveGoalPauseResumeAction, resolveGoalStatusLabelKey, type GoalActionCapabilities } from './goalActionVisibility';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import type { SessionGoalControlEntry } from './openSessionGoalControl';
import { resolveEditableGoalItem } from './sessionGoalSelectors';

// The project's scripts and everything that runs them load once somebody edits a goal.
const SessionGoalScriptConditions = React.lazy(async () => ({
    default: (await import('./SessionGoalScriptConditions')).SessionGoalScriptConditions,
}));

type GoalSaveBudgetDraft = Readonly<{
    tokenBudgetChanged: boolean;
    tokenBudget?: number | null;
}>;

export function SessionGoalControlContent(props: Readonly<{
    goal: SessionWorkStateItem | null;
    draftObjective: string;
    onDraftObjectiveChange: (value: string) => void;
    /** The form holds words that aren't saved: a Goal arriving from elsewhere doesn't close it. */
    unsaved?: boolean;
    budgetEnabled: boolean;
    draftBudget: string;
    budgetChanged: boolean;
    onBudgetEnabledChange: (enabled: boolean) => void;
    onDraftBudgetChange: (value: string) => void;
    onResetBudget: () => void;
    onSave: (budgetDraft: GoalSaveBudgetDraft) => void;
    onPause: () => void;
    onResume: () => void;
    onComplete: () => void;
    onClear: () => void;
    /** Closes the whole surface from the set-first-goal form's Cancel action. */
    onCancel?: () => void;
    busy?: boolean;
    // Provider goal-action profile used as the fallback when no goal item carries capabilities (the
    // "Set goal" form). Lets a provider (e.g. Claude) hide the Codex-only budget/lifecycle controls
    // before any native goal exists. Absent → full legacy surface.
    goalActionCapabilityProfile?: GoalActionCapabilities | null;
    /** The continuation owner row (07 S16c); absent on surfaces that only show the goal. */
    continuation?: Readonly<{
        nativeGoalOwner: boolean;
        agentLabel: string;
        keepGoing: SessionKeepGoingTrigger;
    }> | null;
    /** Where the saved goal stands and how it goes on; absent on surfaces that only show the goal. */
    standing?: Readonly<{
        standing: SessionGoalStanding;
        othersHere: boolean;
        starting: boolean;
        error: string | null;
        onStart: () => void;
        onSetAgain?: () => void;
        onOpenRun: (runId: string) => void;
    }> | null;
    /** "How we'll know it worked"; absent where this computer can't keep conditions. */
    conditions?: Readonly<{
        items: readonly SessionGoalConditionView[];
        past: readonly SessionGoalPastAnswerView[];
        drafts: readonly SessionGoalConditionDraft[];
        onDraftsChange: (drafts: readonly SessionGoalConditionDraft[]) => void;
        onReset: () => void;
        reason?: React.ComponentProps<typeof SessionGoalConditionsEditor>['reason'];
        ready: boolean;
        /** The Session whose project can offer scripts; absent on surfaces that only show the goal. */
        session?: Readonly<{ sessionId: string; serverId: string }> | null;
        onAnswer?: (conditionId: string, answer: GoalPersonAnswer) => void;
        onLeaveOut?: (conditionId: string, reason?: string) => void;
    }> | null;
    /** The control that opened the card already names the goal's state ("Goal blocked"): the header says only "Goal". */
    statusShownByAnchor?: boolean;
}>) {
    const { theme } = useUnistyles();
    // Capability-driven action visibility (provider-agnostic). Goal-item capabilities win; otherwise
    // the provider fallback profile applies (Claude `{ canEdit, canClear }`); absent both = full
    // Codex-style control.
    const capabilities = resolveGoalActionCapabilities(props.goal, props.goalActionCapabilityProfile);
    // A person can finish any Goal: Happier keeps where it stands, whatever its Agent can do.
    const showComplete = props.goal !== null && props.goal.status !== 'complete';
    const pauseResumeAction = resolveGoalPauseResumeAction(props.goal);
    const showPauseResume = capabilities.canStop
        && pauseResumeAction !== null
        && (props.goal?.statusReason !== 'budgetLimited' || capabilities.canConfigureBudget);
    const [editing, setEditing] = React.useState(!props.goal);
    const [focusId, setFocusId] = React.useState<string | null>(null);
    const edit = React.useCallback((conditionId?: string) => {
        setFocusId(conditionId ?? null);
        setEditing(true);
    }, []);
    const canChangeConditions = capabilities.canEdit && props.goal?.status !== 'complete' && props.busy !== true;
    const { budgetEnabled, draftBudget, budgetChanged, onResetBudget } = props;
    const [budgetError, setBudgetError] = React.useState(false);

    React.useEffect(() => {
        if (props.unsaved !== true) setEditing(!props.goal);
    }, [props.goal?.id]);

    React.useEffect(() => {
        setBudgetError(false);
    }, [props.goal?.id, props.goal?.tokenBudget]);

    const statusText = t(resolveGoalStatusLabelKey(props.goal));
    // The agent's own mode already shows its pause as the Keep going switch, off.
    const pausedHere = props.goal?.status === 'paused' && props.continuation?.nativeGoalOwner !== true;
    const standingKind = props.standing?.standing.kind;
    const standingShown = Boolean(props.goal && props.standing && !editing && props.goal.status !== 'complete'
        && (pausedHere || (props.goal.status !== 'paused' && (standingKind === 'notStarted' || standingKind === 'stopped'))));
    const othersHereLine = props.standing?.othersHere ? (
        <Text testID="session-goal-others-here" style={[styles.setSubtitle, { color: theme.colors.text.secondary }]}>
            {t('goalControl.standing.othersHere')}
        </Text>
    ) : null;
    const conditionsEditing = { drafts: props.conditions?.drafts ?? [], onChange: props.conditions?.onDraftsChange ?? (() => {}), focusId, disabled: props.busy === true, reason: props.conditions?.reason };
    const conditionsEditor = <SessionGoalConditionsEditor {...conditionsEditing} />;
    const canSave = props.draftObjective.trim().length > 0 && !props.busy
        && (!props.conditions || props.conditions.ready);
    const { onDraftObjectiveChange, goal } = props;
    // U-13: narrow deps to the values actually read — this popover re-renders on every workflow
    // progress tick, so depending on the whole `props` object recreated the callback each render.
    const onResetConditions = props.conditions?.onReset;
    const cancelEdit = React.useCallback(() => {
        onDraftObjectiveChange(goal?.title ?? '');
        onResetBudget();
        onResetConditions?.();
        setBudgetError(false);
        if (goal) setEditing(false);
    }, [onDraftObjectiveChange, onResetBudget, onResetConditions, goal]);
    // Idle: Cancel just leaves editing. While a Save is in flight it also dismisses the surface through
    // the same onCancel path as the set-first-goal form, releasing the caller wait (the admitted Save may
    // still commit; the next open shows authoritative state).
    const { busy, onCancel } = props;
    const cancelEditAndDismissWhileBusy = React.useCallback(() => {
        cancelEdit();
        if (busy) onCancel?.();
    }, [busy, cancelEdit, onCancel]);
    const save = React.useCallback(() => {
        setBudgetError(false);
        if (!canSave) return;
        if (!budgetEnabled) {
            props.onSave({
                tokenBudgetChanged: budgetChanged,
                ...(budgetChanged ? { tokenBudget: null } : {}),
            });
            return;
        }
        const trimmedBudget = draftBudget.trim();
        if (!/^\d+$/.test(trimmedBudget)) {
            setBudgetError(true);
            return;
        }
        const parsedBudget = Number(trimmedBudget);
        if (!Number.isSafeInteger(parsedBudget) || parsedBudget <= 0) {
            setBudgetError(true);
            return;
        }
        props.onSave({
            tokenBudgetChanged: budgetChanged,
            ...(budgetChanged ? { tokenBudget: parsedBudget } : {}),
        });
    }, [budgetChanged, budgetEnabled, canSave, draftBudget, props]);
    const budgetDisclosure = (
        <GoalBudgetDisclosure
            budgetConfigurable={capabilities.canConfigureBudget}
            budgetEnabled={budgetEnabled}
            draftBudget={draftBudget}
            budgetError={budgetError}
            busy={props.busy}
            onBudgetEnabledChange={(enabled) => {
                props.onBudgetEnabledChange(enabled);
                setBudgetError(false);
            }}
            onDraftBudgetChange={(value) => {
                props.onDraftBudgetChange(value);
                setBudgetError(false);
            }}
        />
    );

    return (
        <View style={styles.root}>
            {props.goal && !editing ? (
                <View style={styles.header}>
                    <View style={styles.heading}>
                        <Text style={[styles.title, { color: theme.colors.text.primary }]}>
                            {t('session.workState.goal.title')}
                        </Text>
                        {props.statusShownByAnchor === true || standingShown ? null : (
                            <Text style={[styles.statusText, { color: theme.colors.text.secondary }]} numberOfLines={1}>
                                {statusText}
                            </Text>
                        )}
                    </View>
                    <View style={styles.headerActions}>
                        {capabilities.canEdit ? (
                            <Pressable
                                testID="session-goal-edit-button"
                                accessibilityRole="button"
                                onPress={() => edit()}
                                disabled={props.busy}
                                style={[styles.secondaryButton, props.busy ? styles.busyDimmed : null]}
                            >
                                <Text style={[styles.secondaryActionText, { color: theme.colors.text.secondary }]}>
                                    {t('common.edit')}
                                </Text>
                            </Pressable>
                        ) : null}
                        <SessionGoalActionsMenu
                            disabled={props.busy}
                            actions={[
                                ...(showPauseResume
                                    ? [{
                                        id: 'session-goal-pause-resume',
                                        testID: 'session-goal-pause-resume-button',
                                        label: pauseResumeAction === 'resume' ? t('session.workState.goal.resume') : t('session.workState.goal.pause'),
                                        ...(pauseResumeAction === 'pause' ? { subtitle: t('goalControl.standing.pauseHint') } : {}),
                                        icon: (pauseResumeAction === 'resume' ? 'play' : 'pause') as SessionGoalMenuAction['icon'],
                                        onPress: pauseResumeAction === 'resume' ? props.onResume : props.onPause,
                                    }]
                                    : []),
                                ...(showComplete
                                    ? [{
                                        id: 'session-goal-complete',
                                        testID: 'session-goal-complete-button',
                                        label: t('session.workState.goal.statusComplete'),
                                        icon: 'checks' as const,
                                        onPress: props.onComplete,
                                    }]
                                    : []),
                                ...(capabilities.canClear
                                    ? [{
                                        id: 'session-goal-clear',
                                        testID: 'session-goal-clear-button',
                                        label: t('session.workState.goal.clear'),
                                        icon: 'trash' as const,
                                        destructive: true,
                                        onPress: props.onClear,
                                    }]
                                    : []),
                            ]}
                        />
                    </View>
                </View>
            ) : (
                <View style={styles.setHeader}>
                    <Icon name="target" color={theme.colors.text.primary} size={ICON_SIZE.lg} />
                    <View style={styles.setHeadingText}>
                        <Text style={[styles.title, { color: theme.colors.text.primary }]}>
                            {t('session.workState.goal.setTitle')}
                        </Text>
                        <Text style={[styles.setSubtitle, { color: theme.colors.text.secondary }]}>
                            {t('session.workState.goal.setSubtitle')}
                        </Text>
                    </View>
                </View>
            )}
            {editing ? (
                <FieldTextInput
                    testID="session-goal-objective-input"
                    value={props.draftObjective}
                    onChangeText={props.onDraftObjectiveChange}
                    accessibilityLabel={t('session.workState.goal.placeholder')}
                    autoCapitalize="sentences"
                    multiline
                    growWithText
                    minLines={2}
                    placeholder={t('session.workState.goal.placeholder')}
                />
            ) : props.goal ? (
                <View style={styles.objectiveRow}>
                    <Icon name="target" color={theme.colors.text.primary} size={ICON_SIZE.sm} />
                    <Text style={[styles.objectiveText, { color: theme.colors.text.primary }]} numberOfLines={4}>
                        {props.goal.title}
                    </Text>
                </View>
            ) : null}
            {standingShown && props.standing ? (
                <SessionGoalStandingSection
                    standing={props.standing.standing}
                    paused={pausedHere}
                    onStart={props.standing.onStart}
                    onSetAgain={capabilities.canEdit ? props.standing.onSetAgain ?? null : null}
                    onResume={showPauseResume && pauseResumeAction === 'resume' ? props.onResume : null}
                    onChangeBudget={capabilities.canEdit && capabilities.canConfigureBudget ? () => edit() : null}
                    onOpenRun={props.standing.onOpenRun}
                    starting={props.standing.starting}
                    disabled={props.busy === true}
                    error={props.standing.error}
                    missing={props.conditions?.items.filter(item => item.open === 'missing').map(item => item.name)}
                    checkedAgain={props.conditions?.items.some(item => item.open === 'checkedAgain')}
                />
            ) : null}
            {props.goal && !editing && props.conditions ? (
                <SessionGoalConditions
                    conditions={props.conditions.items}
                    past={props.conditions.past}
                    onAnswer={capabilities.canEdit && props.busy !== true ? props.conditions.onAnswer ?? null : null}
                    onEdit={canChangeConditions ? edit : null}
                    onLeaveOut={canChangeConditions ? props.conditions.onLeaveOut ?? null : null}
                    disabled={props.busy}
                />
            ) : null}
            {props.goal && !editing ? <GoalUsageMetadata goal={props.goal} /> : null}
            {props.goal && !editing && props.continuation ? (
                <View style={[styles.continuation, { borderTopColor: theme.colors.border.default }]}>
                    <SessionGoalContinuationSection
                        nativeGoalOwner={props.continuation.nativeGoalOwner}
                        agentLabel={props.continuation.agentLabel}
                        keepGoing={props.continuation.keepGoing}
                        tokenBudget={typeof props.goal.tokenBudget === 'number' ? props.goal.tokenBudget : null}
                        // A saved goal waiting for its Session is pursued as soon as it starts.
                        nativeActive={props.goal.status === 'active' || props.goal.goalApplication?.status === 'pending'}
                        onNativeChange={showPauseResume ? (on) => (on ? props.onResume() : props.onPause()) : null}
                        busy={props.busy}
                    />
                    {othersHereLine}
                </View>
            ) : null}
            {editing && props.conditions ? (
                <React.Suspense fallback={conditionsEditor}>
                    {props.conditions.session
                        ? <SessionGoalScriptConditions {...props.conditions.session} {...conditionsEditing} />
                        : conditionsEditor}
                </React.Suspense>
            ) : null}
            {editing ? budgetDisclosure : null}
            {!props.goal && editing ? othersHereLine : null}
            {editing ? (
                <View style={styles.footerActions}>
                    <RoundButton
                        testID={props.goal ? 'session-goal-cancel-edit-button' : 'session-goal-cancel-button'}
                        size="normal"
                        display="ghost"
                        title={t('common.cancel')}
                        onPress={props.goal ? cancelEditAndDismissWhileBusy : () => props.onCancel?.()}
                    />
                    <RoundButton
                        testID="session-goal-save-button"
                        size="normal"
                        title={t('session.workState.goal.set')}
                        disabled={!canSave}
                        onPress={save}
                    />
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    root: {
        gap: 12,
        minWidth: 0,
        maxWidth: '100%',
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap',
    },
    heading: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flex: 1,
    },
    setHeader: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
    },
    setHeadingText: {
        flex: 1,
        gap: 4,
        minWidth: 0,
    },
    setSubtitle: {
        ...Typography.variant('meta'),
    },
    title: {
        ...Typography.variant('label', 'semiBold'),
    },
    statusText: {
        // U-8: lighter weight than the 700 action buttons so the status label does not read as tappable.
        ...Typography.variant('body'),
    },
    objectiveRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
    },
    objectiveText: {
        flex: 1,
        fontSize: 14,
        fontWeight: '400',
        lineHeight: 19,
    },
    continuation: {
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingTop: 12,
        gap: 10,
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        flexShrink: 0,
        flexWrap: 'wrap',
    },
    footerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
    },
    busyDimmed: {
        opacity: BUSY_DIM_OPACITY,
    },
    secondaryButton: {
        minHeight: 40,
        justifyContent: 'center',
        paddingHorizontal: 4,
    },
    secondaryActionText: {
        ...Typography.variant('body', 'semiBold'),
    },
}));

/**
 * The session's Goal as a value row in the Work tab's Goal slot ("Goal · Not set ›"; lab
 * `convo-W8full`, ORC §3.8). It opens the one Goal control — the composer's — through its entry, and
 * is absent where the session cannot hold a goal.
 */
export const SessionGoalValueRow = React.memo(function SessionGoalValueRow(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    entry: SessionGoalControlEntry;
    testID?: string;
}>) {
    const metadata = useSessionSelector(props.sessionId, props.serverId,
        session => session ? readSessionOwnerMetadataView(session) : null);
    const goal = React.useMemo(
        () => resolveEditableGoalItem(readSessionWorkStateFromMetadata(metadata)),
        [metadata],
    );
    if (!props.entry.available) return null;
    return <SessionGoalValueItem goal={goal} entry={props.entry} testID={props.testID} />;
});

/** The Goal row as drawn from one goal (the Session's, or a `/dev/work-sections?scene=states` fixture). */
export function SessionGoalValueItem(props: Readonly<{
    goal: SessionWorkStateItem | null;
    entry: SessionGoalControlEntry;
    testID?: string;
}>) {
    const rowRef = React.useRef<View>(null);
    const value = props.goal ? projectSessionGoalHeadline(props.goal).text : t('goalControl.row.notSet');
    return (
        <Item
            testID={props.testID ?? 'session-goal.value'}
            title={t('session.workState.goal.title')}
            detail={value}
            accessibilityLabel={`${t('session.workState.goal.title')}, ${value}`}
            pressableRef={rowRef}
            onPress={() => props.entry.open(rowRef)}
        />
    );
}
