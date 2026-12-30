import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    captureSessionBulkArchiveTargets,
    executeSessionBulkAction,
    SESSION_BULK_ACTION_IDS,
    type SessionBulkActionExecutionContext,
    type SessionBulkActionExecutionResult,
    type SessionBulkActionId,
    type SessionBulkActionProgressSnapshot,
    type SessionBulkActionRequest,
    type SessionBulkActionTarget,
} from '@/components/sessions/actions/sessionBulkActionExecution';
import { type SessionBulkActionDescriptor } from '@/components/sessions/actions/sessionBulkActionPresentation';
import { listSessionSelectionBarDescriptors } from '@/components/sessions/authoring/bulk/bulkSessionComposerEntry';
import { buildBulkSessionComposeHref } from '@/components/sessions/bulkCompose/bulkSessionComposeRoute';
import { useRouter } from 'expo-router';
import { buildSessionBulkActionResultSummary } from '@/components/sessions/actions/sessionActionResultMessages';
import { SelectionActionBar, type SelectionActionBarAction } from '@/components/ui/selection/SelectionActionBar';
import { useDeviceType } from '@/utils/platform/responsive';
import { useSessionCockpitBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useSidebarNewSessionSlotBottom } from '@/components/ui/navigation/sidebarNewSessionSlot';
import { Modal } from '@/modal';
import { t } from '@/text';
import {
    useOptionalSessionListSelectionActions,
    useOptionalSessionListSelectionState,
} from './SessionListSelectionContext';
import { resolveSelectionActionBarBottomInset } from './selectionActionBarBottomInset';
import { Icon } from '@/components/ui/icons/Icon';

type MoveFolderSelection = Readonly<{
    folderId: string | null;
    destinationServerId: string;
    executionContext?: Pick<SessionBulkActionExecutionContext, 'setSessionFolderAssignment'>;
}>;

type PreparedBulkAction = Readonly<{
    request: SessionBulkActionRequest;
    executionContext?: Pick<SessionBulkActionExecutionContext, 'setSessionFolderAssignment'>;
}>;

export type SessionListSelectionActionBarHostProps = Readonly<{
    targetsByKey?: ReadonlyMap<string, SessionBulkActionTarget> | null;
    bulkActionContext?: SessionBulkActionExecutionContext | null;
    tagsEnabled?: boolean;
    onRequestMoveToFolder?: ((targets: readonly SessionBulkActionTarget[]) => Promise<MoveFolderSelection | null>) | null;
}>;

type RunningActionState = Readonly<{
    actionId: SessionBulkActionId;
    title: string;
    progress: SessionBulkActionProgressSnapshot;
}>;

/** The last action's outcome: the bar's quiet status beside the count, never a state the selection has to leave. */
type ActionResultState = Readonly<{
    title: string;
    result: SessionBulkActionExecutionResult;
}>;

const SELECT_FAILED_ACTION_ID = 'session-list.select-failed';

type ConfirmActionState = PreparedBulkAction & Readonly<{
    descriptor: SessionBulkActionDescriptor;
    targets: readonly SessionBulkActionTarget[];
}>;

const EMPTY_TARGETS: readonly SessionBulkActionTarget[] = Object.freeze([]);

function safeActionTestId(actionId: string): string {
    const stableActionId = actionId.startsWith('ui.') ? actionId.slice(3) : actionId;
    return stableActionId.replace(/[^a-zA-Z0-9_-]+/g, '-');
}

function parsePromptTags(value: string | null): string[] | null {
    if (value == null) return null;
    return Array.from(new Set(value
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)));
}

function createInitialProgress(total: number): SessionBulkActionProgressSnapshot {
    return {
        total,
        queued: total,
        running: 0,
        succeeded: 0,
        failed: 0,
        pending: 0,
        unconfirmed: 0,
        skipped: 0,
        cancelled: 0,
        completed: 0,
        status: total > 0 ? 'running' : 'idle',
    };
}

function buildFailureResult(params: Readonly<{
    actionId: SessionBulkActionId;
    targets: readonly SessionBulkActionTarget[];
    reason: string;
}>): SessionBulkActionExecutionResult {
    const results = params.targets.map((target) => ({
        target,
        status: 'failed' as const,
        reason: params.reason,
    }));
    const progress: SessionBulkActionProgressSnapshot = {
        total: params.targets.length,
        queued: 0,
        running: 0,
        succeeded: 0,
        failed: params.targets.length,
        pending: 0,
        unconfirmed: 0,
        skipped: 0,
        cancelled: 0,
        completed: params.targets.length,
        status: 'complete',
    };
    return {
        actionId: params.actionId,
        targetCount: params.targets.length,
        results,
        succeeded: [],
        failed: results,
        pending: [],
        unconfirmed: [],
        skipped: [],
        cancelled: [],
        progress,
    };
}

function reasonFromUnknown(error: unknown): string {
    if (error instanceof Error && error.message.trim()) return error.message;
    if (typeof error === 'string' && error.trim()) return error;
    return t('errors.unknownError');
}

/**
 * Every bulk id whose request needs no extra input. Exhaustive over `SessionBulkActionId` on
 * purpose: an id that falls through here renders a button the bar then drops on its null request,
 * so a missing case is a silently inert action rather than a compile error. The ids that genuinely
 * need input are listed and returned as null, and `resolveActionRequest` intercepts them before
 * delegating here.
 */
function simpleBulkActionRequest(actionId: SessionBulkActionId): SessionBulkActionRequest | null {
    switch (actionId) {
        case SESSION_BULK_ACTION_IDS.stop:
        case SESSION_BULK_ACTION_IDS.archive:
        case SESSION_BULK_ACTION_IDS.unarchive:
        case SESSION_BULK_ACTION_IDS.markRead:
        case SESSION_BULK_ACTION_IDS.markUnread:
        case SESSION_BULK_ACTION_IDS.setAttentionStanding:
        case SESSION_BULK_ACTION_IDS.clearAttentionStanding:
        case SESSION_BULK_ACTION_IDS.pin:
        case SESSION_BULK_ACTION_IDS.unpin:
            return { id: actionId };
        case SESSION_BULK_ACTION_IDS.tagsAdd:
        case SESSION_BULK_ACTION_IDS.tagsRemove:
        case SESSION_BULK_ACTION_IDS.tagsSet:
        case SESSION_BULK_ACTION_IDS.moveToFolder:
            return null;
        default: {
            const unreachable: never = actionId;
            return unreachable;
        }
    }
}

const stylesheet = StyleSheet.create(() => ({
    // Placement only: the bar floats over the list above the bottom chrome. Its anatomy is the shared
    // selection bar's.
    host: {
        position: 'absolute',
        left: 12,
        right: 12,
        zIndex: 30,
        elevation: 30,
        alignItems: 'center',
        pointerEvents: 'box-none',
    },
    phoneHost: {
        bottom: 0,
        left: 0,
        right: 0,
    },
    stateMarker: {
        position: 'absolute',
        width: 0,
        height: 0,
        overflow: 'hidden',
    },
}));

export function SessionListSelectionActionBarHost(props: SessionListSelectionActionBarHostProps = {}): React.ReactElement | null {
    const styles = stylesheet;
    const phone = useDeviceType() === 'phone';
    const bottomChromeHeight = useSessionCockpitBottomChromeHeight();
    const selection = useOptionalSessionListSelectionState();
    const selectionActions = useOptionalSessionListSelectionActions();
    const [confirmAction, setConfirmAction] = React.useState<ConfirmActionState | null>(null);
    const [runningAction, setRunningAction] = React.useState<RunningActionState | null>(null);
    const [actionResult, setActionResult] = React.useState<ActionResultState | null>(null);
    const result = actionResult?.result ?? null;
    const cancelStateRef = React.useRef<{ cancelled: boolean } | null>(null);
    const selectedTargets = React.useMemo(() => {
        const targetsByKey = props.targetsByKey;
        if (!targetsByKey || selection.selectedKeys.size === 0) return EMPTY_TARGETS;
        const targets: SessionBulkActionTarget[] = [];
        for (const key of selection.selectedKeys) {
            const target = targetsByKey.get(key);
            if (target) targets.push(target);
        }
        return targets;
    }, [props.targetsByKey, selection.selectedKeys, selection.visibleOrderedKeys]);
    const router = useRouter();
    // Compose leads the bar as its one primary action; the shipped mutations follow and fold under ⋯.
    const actionDescriptors = React.useMemo(() => listSessionSelectionBarDescriptors({
        targets: selectedTargets,
        tagsEnabled: props.tagsEnabled === true,
        moveEnabled: typeof props.onRequestMoveToFolder === 'function',
        composeTitle: t('sessionsList.selectionCompose'),
        seed: { targets: selectedTargets.flatMap(target => target.serverId
            ? [{ serverId: target.serverId, sessionId: target.sessionId }] : []) },
        // The composer froze its targets; the list returns to browsing (lab bc compose frames).
        onNavigate: (dataId) => {
            router.push(buildBulkSessionComposeHref(dataId) as never);
            selectionActions?.exit();
        },
    }), [props.onRequestMoveToFolder, props.tagsEnabled, router, selectedTargets, selectionActions]);
    const visible = selection.isSelectionMode || runningAction !== null || result !== null || confirmAction !== null;
    const presentedCountRef = React.useRef(selection.count);
    if (selection.isSelectionMode) {
        presentedCountRef.current = selection.count;
    }
    const presentedCount = selection.isSelectionMode ? selection.count : presentedCountRef.current;
    // In the desktop column the bar docks in the column's bottom-right slot.
    const newSessionSlotBottom = useSidebarNewSessionSlotBottom();
    const actionBarBottomInset = resolveSelectionActionBarBottomInset({ bottomChromeHeight, newSessionSlotBottom });
    // Select all is offered while it would add a row: the visible, eligible rows the selection owner's
    // selectAllVisible takes. `targetsByKey` holds only the selected rows' targets, so it cannot decide this.
    const hasUnselectedVisibleTargets = React.useMemo(() => selection.visibleOrderedKeys.some((key) => {
        const entityKey = selection.entityKeysByOccurrenceKey?.get(key) ?? key;
        return selection.eligibleKeys.has(entityKey) && !selection.selectedKeys.has(entityKey);
    }), [selection.eligibleKeys, selection.entityKeysByOccurrenceKey, selection.selectedKeys, selection.visibleOrderedKeys]);

    // The selection is left as it is after a run: the same Sessions stay selected for the next action, and rows the
    // action took out of the view leave the selection through the selection owner's visible-order prune.
    const executeAction = React.useCallback(async (
        action: SessionBulkActionRequest,
        title: string,
        targetSnapshot: readonly SessionBulkActionTarget[] = selectedTargets,
        executionContext?: PreparedBulkAction['executionContext'],
    ) => {
        if (!selectionActions || cancelStateRef.current) return;
        setConfirmAction(null);
        setActionResult(null);
        const targets = action.id === SESSION_BULK_ACTION_IDS.archive
            ? captureSessionBulkArchiveTargets(targetSnapshot)
            : [...targetSnapshot];
        cancelStateRef.current = { cancelled: false };
        setRunningAction({
            actionId: action.id,
            title,
            progress: createInitialProgress(targets.length),
        });
        try {
            if (action.id === SESSION_BULK_ACTION_IDS.archive) {
                const { describeSessionManagedEnds, needsSessionManagedArchiveConfirmation, readSelectedSessionManagedEnds } =
                    await import('@/components/sessions/actions/sessionManagedEndPresentation');
                const ends = await readSelectedSessionManagedEnds(targets.filter(target => target.archived !== true && target.canArchive === true));
                if (cancelStateRef.current.cancelled) return;
                if (needsSessionManagedArchiveConfirmation(ends) && !await Modal.confirm(
                    title, describeSessionManagedEnds(ends).join('\n\n'),
                    { cancelText: t('common.cancel'), confirmText: t('sessionInfo.archive'), destructive: true },
                )) return;
            }
            const nextResult = await executeSessionBulkAction({
                action,
                targets,
                context: {
                    ...(props.bulkActionContext ?? {}),
                    ...executionContext,
                    cancelSignal: {
                        isCancelled: () => cancelStateRef.current?.cancelled === true,
                    },
                    onProgress: (progress) => {
                        setRunningAction({
                            actionId: action.id,
                            title,
                            progress,
                        });
                        props.bulkActionContext?.onProgress?.(progress);
                    },
                },
            });
            setActionResult({ title, result: nextResult });
        } catch (error) {
            setActionResult({
                title,
                result: buildFailureResult({ actionId: action.id, targets, reason: reasonFromUnknown(error) }),
            });
        } finally {
            cancelStateRef.current = null;
            setRunningAction(null);
        }
    }, [props.bulkActionContext, selectedTargets, selectionActions]);

    const resolveActionRequest = React.useCallback(async (actionId: SessionBulkActionId): Promise<PreparedBulkAction | null> => {
        switch (actionId) {
            case SESSION_BULK_ACTION_IDS.tagsAdd:
            case SESSION_BULK_ACTION_IDS.tagsRemove:
            case SESSION_BULK_ACTION_IDS.tagsSet: {
                const prompted = await Modal.prompt(
                    actionId === SESSION_BULK_ACTION_IDS.tagsRemove
                        ? t('sessionsList.selectionRemoveTagsPromptTitle')
                        : actionId === SESSION_BULK_ACTION_IDS.tagsSet
                            ? t('sessionsList.selectionSetTagsPromptTitle')
                            : t('sessionsList.selectionAddTagsPromptTitle'),
                    t('sessionsList.selectionTagsPromptMessage'),
                    {
                        placeholder: t('sessionsList.selectionTagsPlaceholder'),
                        confirmText: actionId === SESSION_BULK_ACTION_IDS.tagsRemove ? t('common.remove') : t('common.save'),
                        cancelText: t('common.cancel'),
                    },
                );
                const tags = parsePromptTags(prompted);
                return tags && (tags.length > 0 || actionId === SESSION_BULK_ACTION_IDS.tagsSet)
                    ? { request: { id: actionId, tags } }
                    : null;
            }
            case SESSION_BULK_ACTION_IDS.moveToFolder: {
                const selectedTarget = await props.onRequestMoveToFolder?.(selectedTargets);
                return selectedTarget
                    ? {
                        request: { id: SESSION_BULK_ACTION_IDS.moveToFolder,
                            folderId: selectedTarget.folderId,
                            destinationServerId: selectedTarget.destinationServerId },
                        executionContext: selectedTarget.executionContext,
                    }
                    : null;
            }
            default: {
                const request = simpleBulkActionRequest(actionId);
                return request ? { request } : null;
            }
        }
    }, [props.onRequestMoveToFolder, selectedTargets]);

    const handleActionPress = React.useCallback(async (descriptor: SessionBulkActionDescriptor) => {
        if (runningAction) return;
        let prepared: PreparedBulkAction | null;
        try {
            prepared = await resolveActionRequest(descriptor.id);
        } catch (error) {
            setActionResult({
                title: descriptor.title,
                result: buildFailureResult({ actionId: descriptor.id, targets: selectedTargets, reason: reasonFromUnknown(error) }),
            });
            return;
        }
        if (!prepared) return;
        if (descriptor.requiresConfirmation) {
            setActionResult(null);
            setConfirmAction({
                ...prepared,
                descriptor,
                targets: [...selectedTargets],
            });
            return;
        }
        await executeAction(prepared.request, descriptor.title, selectedTargets, prepared.executionContext);
    }, [executeAction, resolveActionRequest, runningAction, selectedTargets]);

    const handleCancelRunningAction = React.useCallback(() => {
        if (!cancelStateRef.current) return;
        cancelStateRef.current.cancelled = true;
    }, []);

    const failedKeys = React.useMemo(
        () => (result ? result.failed.map((entry) => entry.target.key) : []),
        [result],
    );
    const selectionIsFailedOnly = failedKeys.length === selection.selectedKeys.size
        && failedKeys.every((key) => selection.selectedKeys.has(key));
    const handleSelectFailed = React.useCallback(() => {
        selectionActions?.setSelectedKeys(failedKeys);
    }, [failedKeys, selectionActions]);

    const handleCancelSelection = React.useCallback(() => {
        setConfirmAction(null);
        setActionResult(null);
        selectionActions?.exit();
    }, [selectionActions]);

    React.useEffect(() => {
        if (selection.isSelectionMode && selection.count > 0) return;
        setConfirmAction(null);
    }, [selection.count, selection.isSelectionMode]);

    const resultSummary = result ? buildSessionBulkActionResultSummary(result) : null;
    const confirmDescriptor = confirmAction?.descriptor ?? null;
    // One bar, four states (ui-primitives-audit §4): this host keeps the execution state and hands the
    // shared bar the label, actions and dismiss for the state it is in.
    const barState: Readonly<{
        label: string;
        labelAccessibilityLabel?: string;
        labelTestID?: string;
        count?: number;
        selectAll?: React.ComponentProps<typeof SelectionActionBar>['selectAll'];
        status?: string | null;
        progress?: number;
        actions: readonly SelectionActionBarAction[];
        dismiss: React.ComponentProps<typeof SelectionActionBar>['dismiss'];
    }> = runningAction
        ? {
            label: t('sessionsList.selectionProgress', {
                action: runningAction.title,
                completed: runningAction.progress.completed,
                total: runningAction.progress.total,
            }),
            progress: runningAction.progress.total > 0
                ? Math.min(1, runningAction.progress.completed / runningAction.progress.total)
                : 0,
            actions: [],
            // While an action runs, Stop is the one way out.
            dismiss: {
                testID: 'session-list-selection-cancel-running',
                label: t('sessionsList.selectionStop'),
                presentation: 'label',
                onPress: handleCancelRunningAction,
            },
        }
        : confirmAction && confirmDescriptor
                ? {
                    label: t('sessionsList.selectionConfirm', {
                        action: confirmDescriptor.title,
                        count: confirmAction.targets.length,
                    }),
                    actions: [{
                        id: confirmAction.request.id,
                        testID: `session-list-selection-confirm-${safeActionTestId(confirmAction.request.id)}`,
                        label: confirmDescriptor.title,
                        accessibilityLabel: t('sessionsList.selectionConfirmA11yLabel', { action: confirmDescriptor.title }),
                        emphasis: confirmDescriptor.destructive ? 'destructive' : 'primary',
                        renderIcon: (color, size) => <Icon name={confirmDescriptor.icon} size={size} color={color} />,
                        onPress: () => executeAction(confirmAction.request, confirmDescriptor.title, confirmAction.targets, confirmAction.executionContext),
                    }],
                    dismiss: {
                        label: t('common.cancel'),
                        presentation: 'label',
                        onPress: () => setConfirmAction(null),
                    },
                }
                : {
                    label: t('sessionsList.selectionSelectedCount', { count: presentedCount }),
                    labelAccessibilityLabel: t('sessionsList.selectionA11ySelectedCount', { count: presentedCount }),
                    labelTestID: 'session-list-selection-count-label',
                    count: presentedCount,
                    // The last action's outcome rides beside the count; the verbs stay for the next action.
                    status: actionResult && resultSummary ? t('sessionsList.selectionResult', {
                        action: actionResult.title,
                        succeeded: resultSummary.succeededCount,
                        failed: resultSummary.failedCount,
                        skipped: resultSummary.skippedCount,
                        cancelled: resultSummary.cancelledCount,
                    }) : null,
                    // Select all lives with the count, offered while some visible Sessions are not selected yet.
                    ...(hasUnselectedVisibleTargets ? { selectAll: {
                        testID: 'session-list-selection-select-all-visible',
                        label: t('sessionsList.selectionSelectAllVisible'),
                        shortcutCommandId: 'sessions.selection.selectAll' as const,
                        onPress: () => selectionActions?.selectAllVisible(),
                    } } : {}),
                    actions: [
                        ...(failedKeys.length > 0 && !selectionIsFailedOnly ? [{
                            id: SELECT_FAILED_ACTION_ID,
                            testID: 'session-list-selection-select-failed',
                            label: t('sessionsList.selectionSelectFailed'),
                            emphasis: 'secondary' as const,
                            renderIcon: (color: string, size: number) => <Icon name="warning-circle" size={size} color={color} />,
                            onPress: handleSelectFailed,
                        }] : []),
                        ...actionDescriptors.map((descriptor): SelectionActionBarAction => ({
                            id: descriptor.id,
                            testID: `session-list-selection-action-${safeActionTestId(descriptor.id)}`,
                            label: descriptor.title,
                            placement: 'kind' in descriptor ? undefined : descriptor.placement,
                            emphasis: 'kind' in descriptor ? 'primary' : descriptor.destructive ? 'destructive' : 'secondary',
                            disabled: selectedTargets.length === 0,
                            renderIcon: (color, size) => <Icon name={descriptor.icon} size={size} color={color} />,
                            onPress: () => 'kind' in descriptor ? descriptor.onPress() : handleActionPress(descriptor),
                        })),
                    ],
                    dismiss: {
                        testID: 'session-list-selection-cancel',
                        label: t('sessionsList.selectionCancelA11yLabel'),
                        shortcutCommandId: 'sessions.selection.clear',
                        onPress: handleCancelSelection,
                    },
                };

    return (
        <View
            testID="session-list-selection-action-bar-host"
            pointerEvents="box-none"
            // On a phone the bar is the page's pinned bar (it takes the tab bar's slot); in a column it floats here.
            style={[styles.host, phone ? styles.phoneHost : { bottom: actionBarBottomInset }]}
        >
            <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.sessions}
                placement={phone ? 'pinned' : 'inline'}
                visible={visible}
                testID={visible ? 'session-list-selection-action-bar' : undefined}
                accessibilityLabel={t('sessionsList.selectionA11ySelectedCount', { count: presentedCount })}
                label={barState.label}
                labelAccessibilityLabel={barState.labelAccessibilityLabel}
                labelTestID={barState.labelTestID}
                count={barState.count}
                selectAll={barState.selectAll}
                status={barState.status}
                statusTestID="session-list-selection-status"
                progress={barState.progress}
                actions={barState.actions}
                dismiss={barState.dismiss}
            />
            {/* Machine-readable state for the e2e contract (sessionList.multiSelectActions.spec): state
                markers only, no chrome — the bar above is the one visible surface. */}
            {visible ? (
                <View
                    testID="session-list-selection-count"
                    style={styles.stateMarker}
                    {...({
                        'data-selected-count': presentedCount,
                        dataSet: { selectedCount: String(presentedCount) },
                    } as Record<string, unknown>)}
                />
            ) : null}
            {runningAction ? (
                <View
                    testID="session-list-selection-progress"
                    style={styles.stateMarker}
                    {...({
                        'data-action-id': runningAction.actionId,
                        'data-total-count': runningAction.progress.total,
                        'data-completed-count': runningAction.progress.completed,
                        dataSet: {
                            actionId: runningAction.actionId,
                            totalCount: String(runningAction.progress.total),
                            completedCount: String(runningAction.progress.completed),
                        },
                    } as Record<string, unknown>)}
                />
            ) : null}
            {result && resultSummary ? (
                <View
                    testID="session-list-selection-result"
                    style={styles.stateMarker}
                    {...({
                        'data-action-id': result.actionId,
                        'data-succeeded-count': resultSummary.succeededCount,
                        'data-failed-count': resultSummary.failedCount,
                        'data-skipped-count': resultSummary.skippedCount,
                        'data-cancelled-count': resultSummary.cancelledCount,
                        dataSet: {
                            actionId: result.actionId,
                            succeededCount: String(resultSummary.succeededCount),
                            failedCount: String(resultSummary.failedCount),
                            skippedCount: String(resultSummary.skippedCount),
                            cancelledCount: String(resultSummary.cancelledCount),
                        },
                    } as Record<string, unknown>)}
                />
            ) : null}
        </View>
    );
}
