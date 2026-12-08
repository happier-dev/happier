import * as React from 'react';
import { Platform, Pressable, View, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
    executeSessionBulkAction,
    SESSION_BULK_ACTION_IDS,
    type SessionBulkActionExecutionContext,
    type SessionBulkActionExecutionResult,
    type SessionBulkActionId,
    type SessionBulkActionProgressSnapshot,
    type SessionBulkActionRequest,
    type SessionBulkActionTarget,
} from '@/components/sessions/actions/sessionBulkActionExecution';
import {
    listSessionBulkActionDescriptors,
    type SessionBulkActionDescriptor,
} from '@/components/sessions/actions/sessionBulkActionPresentation';
import { buildSessionBulkActionResultSummary } from '@/components/sessions/actions/sessionActionResultMessages';
import {
    OverlayMotionFrame,
    resolveOverlayExitMs,
    resolveOverlayMotionPreset,
    useOverlayPresence,
} from '@/components/ui/overlays/motion/overlayMotion';
import { GlassPanel } from '@/components/ui/glass/GlassPanel';
import { HorizontalScrollableRow } from '@/components/ui/scroll/HorizontalScrollableRow';
import { Text } from '@/components/ui/text/Text';
import { useSessionCockpitBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useSetting } from '@/sync/domains/state/storage';
import { useDeviceType } from '@/utils/platform/responsive';
import {
    useOptionalSessionListSelectionActions,
    useOptionalSessionListSelectionState,
} from './SessionListSelectionContext';
import { resolveSelectionActionBarBottomInset } from './selectionActionBarBottomInset';
import { Icon } from '@/components/ui/icons/Icon';

type MoveFolderSelection = Readonly<{
    folderId: string | null;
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

/** The last action's outcome: one quiet status line in the bar, never a mode the selection has to leave. */
type ActionResultState = Readonly<{
    title: string;
    result: SessionBulkActionExecutionResult;
}>;

type ConfirmActionState = Readonly<{
    request: SessionBulkActionRequest;
    descriptor: SessionBulkActionDescriptor;
    targets: readonly SessionBulkActionTarget[];
}>;

const EMPTY_TARGETS: readonly SessionBulkActionTarget[] = Object.freeze([]);
const ACTION_BAR_COMPACT_HEIGHT_THRESHOLD = 760;
const SELECTION_ACTION_BAR_RADIUS = 16;
const ZERO_SAFE_AREA_INSETS = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

function safeActionTestId(actionId: string): string {
    const stableActionId = actionId.startsWith('ui.') ? actionId.slice(3) : actionId;
    return stableActionId.replace(/[^a-zA-Z0-9_-]+/g, '-');
}

function parsePromptTags(value: string | null): string[] | null {
    if (value == null) return null;
    const tags = Array.from(new Set(value
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)));
    return tags.length > 0 ? tags : null;
}

function createInitialProgress(total: number): SessionBulkActionProgressSnapshot {
    return {
        total,
        queued: total,
        running: 0,
        succeeded: 0,
        failed: 0,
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
 * purpose: an id that falls through here renders a button `handleActionPress` then drops on its null
 * request, so a missing case is a silently inert action rather than a compile error. The ids that
 * genuinely need input are listed and returned as null by `resolveActionRequest`, which intercepts
 * them before delegating here.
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

const stylesheet = StyleSheet.create((theme) => ({
    host: {
        position: 'absolute',
        left: 12,
        right: 12,
        zIndex: 30,
        elevation: 30,
        alignItems: 'center',
        pointerEvents: 'box-none',
    },
    hostCompact: {
        alignItems: 'stretch',
    },
    // Inner content layout. The glass surface (grey-ish fill + rim + inner shadow +
    // soft cast shadow) is provided by the wrapping `GlassPanel`.
    bar: {
        minHeight: 44,
        minWidth: 180,
        maxWidth: '100%',
        paddingHorizontal: 12,
        paddingVertical: 8,
        alignItems: 'stretch',
        justifyContent: 'center',
        gap: 8,
    },
    barCompact: {
        width: '100%',
        paddingVertical: 6,
        gap: 6,
    },
    headerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    countText: {
        color: theme.colors.text.primary,
    },
    actionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 6,
    },
    actionScroll: {
        width: '100%',
        maxWidth: '100%',
    },
    actionScrollContent: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingRight: 4,
    },
    actionButton: {
        minHeight: 32,
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
        paddingHorizontal: 10,
        paddingVertical: 6,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    destructiveActionButton: {
        borderColor: theme.colors.state.danger.border,
        backgroundColor: theme.colors.state.danger.background,
    },
    actionButtonDisabled: {
        opacity: 0.5,
    },
    actionText: {
        color: theme.colors.text.primary,
        fontSize: 12,
    },
    destructiveActionText: {
        color: theme.colors.state.danger.foreground,
    },
    quietButton: {
        minHeight: 30,
        borderRadius: 8,
        paddingHorizontal: 8,
        paddingVertical: 5,
        justifyContent: 'center',
        alignItems: 'center',
    },
    quietButtonText: {
        color: theme.colors.text.secondary,
        fontSize: 12,
    },
    // Status, progress and confirmation share the count's leading edge: no inset card inside the bar.
    statusRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        minHeight: 30,
    },
    statusText: {
        flexShrink: 1,
        color: theme.colors.text.secondary,
        fontSize: 12,
        fontVariant: ['tabular-nums'],
    },
    statusActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    progressTrack: {
        height: 2,
        borderRadius: 1,
        overflow: 'hidden',
        backgroundColor: theme.colors.border.default,
    },
    progressFill: {
        width: '100%',
        height: '100%',
        transformOrigin: 'left',
        backgroundColor: theme.colors.text.primary,
    },
}));

export function SessionListSelectionActionBarHost(props: SessionListSelectionActionBarHostProps = {}): React.ReactElement | null {
    const actionsSettings = useSetting('actionsSettingsV1');
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const safeAreaInsets = React.useContext(SafeAreaInsetsContext) ?? ZERO_SAFE_AREA_INSETS;
    const windowDimensions = useWindowDimensions();
    const bottomChromeHeight = useSessionCockpitBottomChromeHeight();
    const selection = useOptionalSessionListSelectionState();
    const selectionActions = useOptionalSessionListSelectionActions();
    const reducedMotion = useReducedMotionPreference();
    const [confirmAction, setConfirmAction] = React.useState<ConfirmActionState | null>(null);
    const [runningAction, setRunningAction] = React.useState<RunningActionState | null>(null);
    const [actionResult, setActionResult] = React.useState<ActionResultState | null>(null);
    const result = actionResult?.result ?? null;
    const cancelStateRef = React.useRef<{ cancelled: boolean } | null>(null);
    const motionPreset = React.useMemo(
        () => resolveOverlayMotionPreset({ kind: 'popover', direction: 'bottom' }),
        [],
    );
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
    const actionDescriptors = React.useMemo(() => listSessionBulkActionDescriptors({
        targets: selectedTargets,
        tagsEnabled: props.tagsEnabled === true,
        moveEnabled: typeof props.onRequestMoveToFolder === 'function',
        actionsSettings,
    }), [actionsSettings, props.onRequestMoveToFolder, props.tagsEnabled, selectedTargets]);
    const visible = selection.isSelectionMode || runningAction !== null || result !== null || confirmAction !== null;
    const presence = useOverlayPresence(
        visible,
        // The glass bar uses `disableTransformOnWeb`, so on web it has no entrance/exit
        // motion (opacity/transform both isolate its backdrop-filter blur). The exit
        // window collapses to instant there so it unmounts cleanly instead of lingering.
        resolveOverlayExitMs({ preset: motionPreset, reducedMotion, disableTransformOnWeb: true }),
    );
    const presentedCountRef = React.useRef(selection.count);
    if (selection.isSelectionMode) {
        presentedCountRef.current = selection.count;
    }
    const presentedCount = selection.isSelectionMode ? selection.count : presentedCountRef.current;
    // Phones keep the verbs on one scrollable row: wrapped chips covered a quarter of the list.
    const deviceType = useDeviceType();
    const compactActionLayout = deviceType === 'phone' || windowDimensions.height < ACTION_BAR_COMPACT_HEIGHT_THRESHOLD;
    const actionBarBottomInset = resolveSelectionActionBarBottomInset({
        bottomChromeHeight,
        safeAreaBottom: safeAreaInsets.bottom,
        isWeb: Platform.OS === 'web',
    });
    const visibleEligibleKeys = React.useMemo(() => selection.visibleOrderedKeys.filter((key) => (
        selection.eligibleKeys.has(key) && props.targetsByKey?.has(key) === true
    )), [props.targetsByKey, selection.eligibleKeys, selection.visibleOrderedKeys]);
    const hasUnselectedVisibleTargets = visibleEligibleKeys.some((key) => !selection.selectedKeys.has(key));

    // The selection is left as it is after a run: the same Sessions stay selected for the next action,
    // and rows the action removed from the view leave the selection through the owner's visible-order prune.
    const executeAction = React.useCallback(async (
        action: SessionBulkActionRequest,
        title: string,
        targetSnapshot: readonly SessionBulkActionTarget[] = selectedTargets,
    ) => {
        if (!selectionActions) return;
        setConfirmAction(null);
        setActionResult(null);
        const targets = [...targetSnapshot];
        cancelStateRef.current = { cancelled: false };
        setRunningAction({
            actionId: action.id,
            title,
            progress: createInitialProgress(targets.length),
        });
        try {
            const nextResult = await executeSessionBulkAction({
                action,
                targets,
                context: {
                    ...(props.bulkActionContext ?? {}),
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

    const resolveActionRequest = React.useCallback(async (actionId: SessionBulkActionId): Promise<SessionBulkActionRequest | null> => {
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
                return tags ? { id: actionId, tags } : null;
            }
            case SESSION_BULK_ACTION_IDS.moveToFolder: {
                const selectedTarget = await props.onRequestMoveToFolder?.(selectedTargets);
                return selectedTarget ? { id: SESSION_BULK_ACTION_IDS.moveToFolder, folderId: selectedTarget.folderId } : null;
            }
            default:
                return simpleBulkActionRequest(actionId);
        }
    }, [props.onRequestMoveToFolder, selectedTargets]);

    const handleActionPress = React.useCallback(async (descriptor: SessionBulkActionDescriptor) => {
        if (runningAction) return;
        let request: SessionBulkActionRequest | null;
        try {
            request = await resolveActionRequest(descriptor.id);
        } catch (error) {
            setActionResult({
                title: descriptor.title,
                result: buildFailureResult({ actionId: descriptor.id, targets: selectedTargets, reason: reasonFromUnknown(error) }),
            });
            return;
        }
        if (!request) return;
        if (descriptor.requiresConfirmation) {
            setActionResult(null);
            setConfirmAction({
                request,
                descriptor,
                targets: [...selectedTargets],
            });
            return;
        }
        await executeAction(request, descriptor.title);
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

    if (!presence.present) return null;

    const resultSummary = result ? buildSessionBulkActionResultSummary(result) : null;
    const confirmDescriptor = confirmAction?.descriptor ?? null;
    const actionButtons = actionDescriptors.map((descriptor) => {
        const iconColor = descriptor.destructive
            ? theme.colors.state.danger.foreground
            : theme.colors.text.primary;
        return (
            <Pressable
                key={descriptor.id}
                testID={`session-list-selection-action-${safeActionTestId(descriptor.id)}`}
                accessibilityRole="button"
                accessibilityLabel={descriptor.title}
                disabled={selectedTargets.length === 0}
                onPress={() => {
                    void handleActionPress(descriptor);
                }}
                style={[
                    styles.actionButton,
                    descriptor.destructive ? styles.destructiveActionButton : null,
                    selectedTargets.length === 0 ? styles.actionButtonDisabled : null,
                ]}
                {...({
                    'data-action-id': descriptor.id,
                    dataSet: { actionId: descriptor.id },
                } as Record<string, unknown>)}
            >
                <Icon
                    name={descriptor.icon}
                    size={14}
                    color={iconColor}
                />
                <Text
                    style={[
                        styles.actionText,
                        descriptor.destructive ? styles.destructiveActionText : null,
                    ]}
                >
                    {descriptor.title}
                </Text>
            </Pressable>
        );
    });

    const runningProgress = runningAction?.progress ?? null;
    const progressFraction = runningProgress && runningProgress.total > 0
        ? Math.min(1, runningProgress.completed / runningProgress.total)
        : 0;
    const resultStatusText = actionResult && resultSummary
        ? t('sessionsList.selectionResult', {
            action: actionResult.title,
            succeeded: resultSummary.succeededCount,
            failed: resultSummary.failedCount,
            skipped: resultSummary.skippedCount,
            cancelled: resultSummary.cancelledCount,
        })
        : null;
    const runningStatusText = runningAction
        ? t('sessionsList.selectionProgress', {
            action: runningAction.title,
            completed: runningAction.progress.completed,
            total: runningAction.progress.total,
        })
        : null;

    return (
        <View
            testID="session-list-selection-action-bar-host"
            pointerEvents={presence.exiting ? 'none' : 'box-none'}
            style={[styles.host, compactActionLayout ? styles.hostCompact : null, { bottom: actionBarBottomInset }]}
        >
            <OverlayMotionFrame visible={visible} kind="popover" direction="bottom" disableTransformOnWeb>
                {/* Opaque on purpose: the bar carries dense text and controls over list rows, and Liquid Glass
                    over a dark list reads nearly clear (owner screenshot 2026-12-07). */}
                <GlassPanel
                    testID={visible ? 'session-list-selection-action-bar' : undefined}
                    radius={SELECTION_ACTION_BAR_RADIUS}
                    surfaceColor={theme.colors.glass.panelSurface}
                    forceSolid
                    shadowLevel={3}
                    style={[styles.bar, compactActionLayout ? styles.barCompact : null]}
                >
                    <View style={styles.headerRow}>
                        <Text
                            testID="session-list-selection-count"
                            style={runningStatusText ? styles.statusText : styles.countText}
                            numberOfLines={1}
                            accessibilityLabel={runningStatusText ?? t('sessionsList.selectionA11ySelectedCount', { count: presentedCount })}
                            {...({
                                'data-selected-count': presentedCount,
                                dataSet: { selectedCount: String(presentedCount) },
                            } as Record<string, unknown>)}
                        >
                            {runningStatusText ?? t('sessionsList.selectionSelectedCount', { count: presentedCount })}
                        </Text>
                        <View style={styles.headerActions}>
                            {runningAction ? (
                                // While an action runs, Stop is the one way out; Select all and Cancel step aside.
                                <Pressable
                                    testID="session-list-selection-cancel-running"
                                    accessibilityRole="button"
                                    accessibilityLabel={t('sessionsList.selectionCancelRunningA11yLabel')}
                                    onPress={handleCancelRunningAction}
                                    style={styles.quietButton}
                                >
                                    <Text style={styles.quietButtonText}>{t('sessionsList.selectionStop')}</Text>
                                </Pressable>
                            ) : (
                                <>
                                    {hasUnselectedVisibleTargets ? (
                                        <Pressable
                                            testID="session-list-selection-select-all-visible"
                                            accessibilityRole="button"
                                            accessibilityLabel={t('sessionsList.selectionSelectAllVisibleA11yLabel')}
                                            onPress={() => selectionActions?.selectAllVisible()}
                                            style={styles.quietButton}
                                        >
                                            <Text style={styles.quietButtonText}>{t('sessionsList.selectionSelectAllVisible')}</Text>
                                        </Pressable>
                                    ) : null}
                                    <Pressable
                                        testID="session-list-selection-cancel"
                                        accessibilityRole="button"
                                        accessibilityLabel={t('sessionsList.selectionCancelA11yLabel')}
                                        onPress={handleCancelSelection}
                                        style={styles.quietButton}
                                    >
                                        <Text style={styles.quietButtonText}>{t('common.cancel')}</Text>
                                    </Pressable>
                                </>
                            )}
                        </View>
                    </View>

                    {runningAction ? (
                        // Decorative: the header text already speaks the progress.
                        <View
                            testID="session-list-selection-progress"
                            style={styles.progressTrack}
                            accessibilityElementsHidden
                            importantForAccessibility="no-hide-descendants"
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
                        >
                            <View style={[styles.progressFill, { transform: [{ scaleX: progressFraction }] }]} />
                        </View>
                    ) : null}

                    {!runningAction && result && resultSummary && resultStatusText ? (
                        <View
                            testID="session-list-selection-result"
                            style={styles.statusRow}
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
                        >
                            <Text style={styles.statusText} accessibilityLiveRegion="polite">{resultStatusText}</Text>
                            {failedKeys.length > 0 && !selectionIsFailedOnly ? (
                                <Pressable
                                    testID="session-list-selection-select-failed"
                                    accessibilityRole="button"
                                    onPress={handleSelectFailed}
                                    style={styles.quietButton}
                                >
                                    <Text style={styles.quietButtonText}>{t('sessionsList.selectionSelectFailed')}</Text>
                                </Pressable>
                            ) : null}
                        </View>
                    ) : null}

                    {!runningAction && !confirmAction && actionButtons.length > 0 ? (
                        compactActionLayout ? (
                            <HorizontalScrollableRow
                                testID="session-list-selection-actions-scroll"
                                contentTestID="session-list-selection-actions-scroll-content"
                                fadeColor={theme.colors.glass.panelSurface}
                                indicatorColor={theme.colors.text.secondary}
                                containerStyle={styles.actionScroll}
                                contentStyle={styles.actionScrollContent}
                            >
                                {actionButtons}
                            </HorizontalScrollableRow>
                        ) : (
                            <View style={styles.actionRow}>
                                {actionButtons}
                            </View>
                        )
                    ) : null}

                    {confirmAction && confirmDescriptor && !runningAction ? (
                        <View style={styles.statusRow}>
                            <Text style={styles.statusText}>
                                {t('sessionsList.selectionConfirm', {
                                    action: confirmDescriptor.title,
                                    count: confirmAction.targets.length,
                                })}
                            </Text>
                            <View style={styles.statusActions}>
                                <Pressable
                                    testID={`session-list-selection-confirm-${safeActionTestId(confirmAction.request.id)}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('sessionsList.selectionConfirmA11yLabel', { action: confirmDescriptor.title })}
                                    onPress={() => {
                                        void executeAction(confirmAction.request, confirmDescriptor.title, confirmAction.targets);
                                    }}
                                    style={[
                                        styles.actionButton,
                                        confirmDescriptor.destructive ? styles.destructiveActionButton : null,
                                    ]}
                                >
                                    <Text
                                        style={[
                                            styles.actionText,
                                            confirmDescriptor.destructive ? styles.destructiveActionText : null,
                                        ]}
                                    >
                                        {confirmDescriptor.title}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={t('common.cancel')}
                                    onPress={() => setConfirmAction(null)}
                                    style={styles.quietButton}
                                >
                                    <Text style={styles.quietButtonText}>{t('common.cancel')}</Text>
                                </Pressable>
                            </View>
                        </View>
                    ) : null}
                </GlassPanel>
            </OverlayMotionFrame>
        </View>
    );
}
