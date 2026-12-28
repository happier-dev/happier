import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { View, type GestureResponderEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { InboxWorkRow } from '../InboxWorkRow';
import { InboxDismissRowMenu } from '../InboxRowMenu';
import { InboxRelativeTime } from '../InboxRelativeTime';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import {
    ItemGroupRowPositionProvider,
    useItemGroupRowPosition,
} from '@/components/ui/lists/ItemGroupRowPosition';
import { InboxSection } from '@/components/inbox/InboxSection';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { TactilePressable } from '@/components/ui/interactions/TactilePressable';
import { t } from '@/text';
import {
    useServerScopedMachine,
    useSessionListRenderableWithServerScope,
} from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useAllActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import { actionOperationStore, isActionOperationReviewHeld, canDismissActionOperation } from '@/sync/domains/actionOperations/actionOperationStore';
import {
    classifyActionOperationSection,
    readActionOperationEnvironmentId,
    readActionOperationIntervention,
    type ActionOperationProjection,
    type ActionOperationSection,
} from '@/sync/domains/actionOperations/actionOperationSelectors';
import {
    actionOperationAddress,
    actionOperationAddressKey,
} from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { areSessionAddressesEqual, sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionAudiencePresentation } from '@/sync/domains/session/presentation/sessionContextPresentation';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useSessionAudienceContext } from '@/hooks/teams/useSessionAudienceContext';

import { openActionOperation } from './actionOperationPresentationRuntime';
import {
    canRequestActionOperationStop,
    describeActionOperationStatusLabel,
    formatActionOperationAge,
    resolveActionOperationStatus,
} from './actionOperationPresentation';
import { requestAcceptedActionOperationStop, type ActionOperationStopResponse, type ActionOperationStopContext, type ActionOperationStopTarget } from './requestActionOperationStop';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { useActionOperationTitle } from './useActionOperationTitle';
import { useActionOperationStopControl } from './useActionOperationStopControl';
import { projectActionOperationSourceContext } from './actionOperationSourceContext';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { presentFailure, readActionOperationOutputAttachment } from './actionOperationDetailPresentation';
import { useManagedMachineName } from '@/components/approvals/approvalReferenceReading';
import { useDeploymentEnvironmentPlace } from '@/components/projects/deployments/useDeploymentEnvironmentPlace';

const SECTION_ORDER: readonly ActionOperationSection[] = ['inProgress', 'needsAttention', 'recent'];
const EMPTY_STORAGE_SCOPE = Object.freeze({});

function selectMachineDisplayName(machine: Machine | null): string | null {
    return getMachineDisplayName(machine);
}

function dismissActionOperation(operation: ActionOperationProjection): void {
    actionOperationStore.dismissOperation(
        actionOperationAddress(operation.serverId, operation.snapshot.operationId),
    );
}

function translateSection(section: ActionOperationSection): string {
    switch (section) {
        case 'inProgress': return t('inbox.actionOperations.sections.inProgress');
        case 'needsAttention': return t('inbox.actionOperations.sections.needsAttention');
        case 'recent': return t('inbox.actionOperations.sections.recent');
    }
}

const ActionOperationRow = React.memo(function ActionOperationRow(props: Readonly<{
    operation: ActionOperationProjection;
    presentation?: 'activity' | 'inbox';
    audience: SessionAudiencePresentation | null | undefined;
    onOpenOperation: (operation: ActionOperationProjection) => void;
    onCancelOperation?: (operation: ActionOperationProjection, context?: ActionOperationStopContext) => Promise<ActionOperationStopResponse | void> | void;
    onDismissOperation?: (operation: ActionOperationProjection) => void;
    showDivider?: boolean;
    /** Inbox: this work item's failed attempts, newest first (`selectInbox`); the row stands for all of them. */
    attempts?: readonly ActionOperationProjection[];
    /** The Inbox's narrow row (phone, rail popover): no state column; InboxWorkRow owns what that means. */
    narrow?: boolean;
    /**
     * The row heads a run card that says the run's state itself (the Setup tab's run, lab L7): the row stays
     * neutral (a document mark, no status colour or age) and its second line is the host's line about where the
     * run is, in place of the source title.
     */
    runCard?: Readonly<{ line: string | null; title?: string | null }>;
}>) {
    const { theme } = useUnistyles();
    const isRecordingVisible = useSessionRecordingVisibility();
    const { snapshot, observation } = props.operation;
    const operationTitle = useActionOperationTitle(snapshot) ?? snapshot.title;
    const sessionId = snapshot.scope.sessionId ?? null;
    const serverId = props.operation.serverId;
    const session = useSessionListRenderableWithServerScope(serverId, serverId && sessionId ? sessionId : '');
    const executionTarget = readActionOperationOutputAttachment(snapshot);
    const machineName = useServerScopedMachine(executionTarget?.serverId ?? serverId,
        executionTarget?.machineId ?? (serverId ? snapshot.scope.machineId : ''),
        selectMachineDisplayName);
    // Row-local, like this row's Session and Machine reads, so a Home observation change repaints
    // only the rows bound to that Home rather than subscribing to every Home's session list cache.
    const scopeServerId = serverId ? resolveServerProfileScopeIdForIdentifier(serverId) : null;
    const homeObservationScope = React.useMemo(() => {
        if (!serverId) return EMPTY_STORAGE_SCOPE;
        const keys = scopeServerId && scopeServerId !== serverId ? [serverId, scopeServerId] : [serverId];
        return { concurrentSessionListCacheByServerId: keys };
    }, [serverId, scopeServerId]);
    const homeObservation = useStorage((state) => !serverId
        ? null
        : state.concurrentSessionListCacheByServerId[serverId]?.listObservation
            ?? (scopeServerId ? state.concurrentSessionListCacheByServerId[scopeServerId]?.listObservation : null)
            ?? null, homeObservationScope);
    const managedMachineName = useManagedMachineName(serverId, snapshot.domainRef?.kind === 'managedMachine' ? snapshot.domainRef.id : null);
    const deploymentPlace = useDeploymentEnvironmentPlace(serverId, readActionOperationEnvironmentId(snapshot));
    const status = resolveActionOperationStatus(snapshot, observation);
    const statusLabel = describeActionOperationStatusLabel(status.label);
    const sourceContext = projectActionOperationSourceContext({
        isRecordingVisible,
        serverId,
        snapshot,
        session,
        machineName,
        managedMachineName,
        serverProfile: serverId ? getServerProfileById(serverId) : null,
        audience: props.audience,
        homeObservation,
    });
    const sourceTitle = sourceContext.sessionTitle ?? sourceContext.machineTitle ?? snapshot.actionId;
    const projectRoot = snapshot.domainRef?.kind === 'projectCommand' ? snapshot.domainRef.sourceWorkspace?.rootPath : undefined;
    const projectName = projectRoot ? resolveWorkspacePathBasenameV1(projectRoot) : null;
    const determinateProgress = snapshot.progress?.kind === 'determinate'
        ? t('inbox.actionOperations.progress', {
            current: snapshot.progress.current,
            total: snapshot.progress.total,
        })
        : null;
    const inboxPresentation = props.presentation === 'inbox';
    const runCard = props.runCard ?? null;
    const intervention = readActionOperationIntervention(snapshot);
    const canReview = !runCard && intervention !== null;
    const heldSetup = canReview && snapshot.setupReview !== undefined;
    const title = runCard?.title ?? (heldSetup
        ? joinHappierFacts(t('projects.checkouts.settingUp'), statusLabel)
        : operationTitle);
    const subtitleText = canReview && !heldSetup
        ? joinHappierFacts(statusLabel, sourceTitle)
        // Among the recent rows only a stopped one says how it ended.
        : runCard?.line ?? joinHappierFacts(snapshot.state === 'cancelled' ? statusLabel : null, deploymentPlace, projectName, sourceTitle);
    const openOperation = () => props.onOpenOperation(props.operation);
    const failureReason = snapshot.state === 'failed' ? presentFailure(snapshot)?.reason : undefined;
    const detailText = runCard ? '' : joinHappierFacts(...(inboxPresentation
        ? [determinateProgress, sourceContext.contextLine]
        : [
            props.operation.followUpAttention,
            formatActionOperationAge(snapshot),
            determinateProgress,
            sourceContext.contextLine,
        ]));
    // A failure can be a heading and a sentence on separate lines; a one-line row shows them as two facts.
    const failureFacts = failureReason?.split(/\n+/) ?? [];
    const accessibleDetail = joinHappierFacts(deploymentPlace, projectName, ...failureFacts, detailText);
    const attemptCount = props.attempts?.length ?? 1;
    const stateWord = attemptCount > 1 ? t('inbox.actionOperations.status.failedTimes', { count: attemptCount }) : statusLabel;
    const accessibilityLabel = `${operationTitle}, ${props.operation.followUpAttention ?? stateWord}, ${accessibleDetail}${sourceContext.accessibilityContext ? `, ${sourceContext.accessibilityContext}` : ''}`;
    const active = classifyActionOperationSection(snapshot, observation, props.operation.followUpAttention) === 'inProgress';
    const canDismiss = Boolean(props.onDismissOperation) && canDismissActionOperation(
        snapshot, props.operation.isUnavailableProjection, Boolean(props.operation.followUpAttention),
    );
    const canStop = Boolean(serverId)
        && !inboxPresentation
        && !canDismiss
        && !props.operation.isUnavailableProjection
        && canRequestActionOperationStop(snapshot, observation);
    const requestStop = React.useCallback((_operation: ActionOperationStopTarget, context: ActionOperationStopContext) => props.onCancelOperation?.(props.operation, context), [props.onCancelOperation, props.operation]);
    const stopControl = useActionOperationStopControl(props.operation, requestStop);
    const stopPending = stopControl.pending;
    const stopFailed = stopControl.feedback === 'failed';
    const iconColor = props.operation.followUpAttention || status.tone === 'danger'
        ? theme.colors.status.error
        : status.tone === 'success'
            ? theme.colors.status.connected
            : theme.colors.text.secondary;
    const stop = React.useCallback((event?: GestureResponderEvent) => {
        event?.stopPropagation();
        if (!props.onCancelOperation || stopPending || stopControl.stopRequested) return;
        stopControl.requestStop();
    }, [props.onCancelOperation, stopControl.requestStop, stopControl.stopRequested, stopPending]);

    const dismiss = React.useCallback((event?: GestureResponderEvent) => {
        event?.stopPropagation();
        props.onDismissOperation?.(props.operation);
    }, [props.onDismissOperation, props.operation]);
    const dismissButton = canDismiss && props.onDismissOperation ? <TactilePressable
        testID={`action-operation-dismiss.${snapshot.operationId}`} accessibilityLabel={t('inbox.actionOperations.dismiss')}
        onPress={dismiss} glyph style={styles.stopButton}>
        <Icon name="x" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
    </TactilePressable> : undefined;
    const workStatus = resolveWorkStatusTone({ kind: 'action_operation', facts: { state: snapshot.state, observation,
        setupReview: snapshot.setupReview, reviewRequired: isActionOperationReviewHeld(snapshot), word: props.operation.followUpAttention ?? statusLabel } });

    if (inboxPresentation) return <InboxWorkRow
        testID={`inbox.action-operation.${snapshot.operationId}`} title={operationTitle} narrow={props.narrow}
        // A narrow row has no state column, so a folded row's count leads its line ("Failed 3× · Exit code 1 · 1m").
        facts={[props.narrow === true && attemptCount > 1 ? stateWord : null, deploymentPlace, projectName, ...failureFacts, sourceTitle, determinateProgress, sourceContext.contextLine]}
        phase={workStatus.bucket === 'working' ? 'live' : workStatus.bucket === 'needs_you' ? 'attention' : 'finished'}
        // Repeated failures of one work item read as one row: "Failed 3×" at the latest failure's time.
        status={attemptCount > 1 ? { ...workStatus, word: stateWord } : workStatus}
        time={<InboxRelativeTime timestamp={snapshot.settledAt ?? snapshot.createdAt} />}
        accessibilityLiveRegion="polite"
        accessibilityLabel={accessibilityLabel}
        mark={<Icon name={status.tone === 'success' ? 'check-circle' : status.tone === 'danger' ? 'warning-circle' : 'clock'} size={ICON_SIZE.md} color={iconColor} />}
        trailingAccessory={canDismiss && props.onDismissOperation
            ? <InboxDismissRowMenu testID={`action-operation-dismiss.${snapshot.operationId}`} onDismiss={dismiss} /> : undefined}
        onPress={() => props.onOpenOperation(props.operation)}
    />;

    return (
        <Item
            testID={`inbox.action-operation.${snapshot.operationId}`}
            title={title}
            subtitle={stopControl.failureReason || failureReason ? `${subtitleText}\n${stopControl.failureReason ?? failureReason}` : subtitleText}
            detail={detailText || undefined}
            accessibilityLabel={stopControl.failureReason ? joinHappierFacts(accessibilityLabel, stopControl.failureReason) : accessibilityLabel}
            accessibilityLiveRegion="polite"
            density="compact"
            leftElement={active && observation === 'available'
                ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                : runCard ? <Icon name="file-text" size={ICON_SIZE.md} color={theme.colors.text.secondary} />
                : <Icon
                    name={status.tone === 'success' ? 'check-circle' : status.tone === 'danger' ? 'warning-circle' : 'clock'}
                    size={ICON_SIZE.md}
                    color={iconColor}
                  />}
            rightElement={canReview ? (
                <RoundButton
                    testID={`action-operation-review.${snapshot.operationId}`}
                    size="mini"
                    display="secondary"
                    title={t('approvals.review')}
                    onPress={openOperation}
                />
            ) : canStop ? (
                <TactilePressable
                    testID={`action-operation-stop.${snapshot.operationId}`}
                    accessibilityLabel={t('inbox.actionOperations.cancel.stop')}
                    disabled={stopPending || stopControl.stopRequested}
                    onPress={stop}
                    glyph
                    containerStyle={stopPending ? styles.stopButtonPending : undefined}
                    style={styles.stopButton}
                >
                    {stopPending ? (
                        <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    ) : (
                        <Icon
                            name={stopFailed ? 'warning-circle' : 'stop'}
                            size={ICON_SIZE.sm}
                            color={stopFailed ? theme.colors.status.error : theme.colors.text.secondary}
                        />
                    )}
                </TactilePressable>
            ) : dismissButton}
            rightElementOutsidePressable={true}
            keepChevronWithRightElement={inboxPresentation && canDismiss}
            showDivider={props.showDivider}
            onPress={openOperation}
        />
    );
});

/**
 * Headerless operation rows for a section whose hierarchy is owned by its host.
 * The row itself remains the one owner of source context, status, and controls.
 */
export const ActionOperationRows = React.memo(function ActionOperationRows(props: Readonly<{
    operations: readonly ActionOperationProjection[];
    presentation?: 'activity' | 'inbox';
    onOpenOperation: (operation: ActionOperationProjection) => void;
    onCancelOperation?: (operation: ActionOperationProjection, context?: ActionOperationStopContext) => Promise<ActionOperationStopResponse | void> | void;
    onDismissOperation?: (operation: ActionOperationProjection) => void;
    /** Supplied by ItemGroup when this row collection sits among sibling rows. */
    showDivider?: boolean;
    narrow?: boolean;
    /** Inbox: each row's folded failed attempts, newest first (`InboxActionOperationEntry.attempts`). */
    attempts?: ReadonlyMap<ActionOperationProjection, readonly ActionOperationProjection[]>;
    /** Rows heading a run card that says the run's state (see ActionOperationRow `runCard`). */
    runCard?: (operation: ActionOperationProjection) => Readonly<{ line: string | null; title?: string | null }>;
}>) {
    useServerProfilesGeneration();
    const sessionAddresses = React.useMemo(() => props.operations.flatMap((operation) => {
        const sessionId = operation.snapshot.scope.sessionId;
        return operation.serverId && sessionId ? [{ serverId: operation.serverId, sessionId }] : [];
    }), [props.operations]);
    const audienceContext = useSessionAudienceContext(sessionAddresses);
    const parentRowPosition = useItemGroupRowPosition();

    return props.operations.map((operation, index) => {
        const isLast = index === props.operations.length - 1;
        return (
            <ItemGroupRowPositionProvider
                key={actionOperationAddressKey(actionOperationAddress(
                    operation.serverId,
                    operation.snapshot.operationId,
                ))}
                value={parentRowPosition ? {
                    isFirst: parentRowPosition.isFirst && index === 0,
                    isLast: parentRowPosition.isLast && isLast,
                } : null}
            >
                <ActionOperationRow
                    operation={operation}
                    presentation={props.presentation}
                    audience={operation.serverId && operation.snapshot.scope.sessionId
                        ? audienceContext.presentationsBySessionKey.get(sessionAddressKey({
                            serverId: operation.serverId,
                            sessionId: operation.snapshot.scope.sessionId,
                        })) : null}
                    onOpenOperation={props.onOpenOperation}
                    onCancelOperation={props.onCancelOperation}
                    onDismissOperation={props.onDismissOperation}
                    showDivider={isLast ? props.showDivider : true}
                    narrow={props.narrow}
                    attempts={props.attempts?.get(operation)}
                    {...(props.runCard ? { runCard: props.runCard(operation) } : {})}
                />
            </ItemGroupRowPositionProvider>
        );
    });
});

export const ActionOperationLedgerView = React.memo(function ActionOperationLedgerView(props: Readonly<{
    operations: readonly ActionOperationProjection[];
    preferredSessionAddress?: SessionAddress | null;
    onOpenOperation: (operation: ActionOperationProjection) => void;
    onCancelOperation?: (operation: ActionOperationProjection, context?: ActionOperationStopContext) => Promise<ActionOperationStopResponse | void> | void;
    onDismissOperation?: (operation: ActionOperationProjection) => void;
    onClearRecent?: () => void;
}>) {
    useServerProfilesGeneration();
    const sessionAddresses = React.useMemo(() => props.operations.flatMap((operation) => {
        const sessionId = operation.snapshot.scope.sessionId;
        return operation.serverId && sessionId ? [{ serverId: operation.serverId, sessionId }] : [];
    }), [props.operations]);
    const audienceContext = useSessionAudienceContext(sessionAddresses);
    const sections = React.useMemo(() => {
        const grouped: Record<ActionOperationSection, ActionOperationProjection[]> = {
            inProgress: [],
            needsAttention: [],
            recent: [],
        };
        for (const operation of props.operations) {
            grouped[classifyActionOperationSection(
                operation.snapshot, operation.observation, operation.followUpAttention,
            )].push(operation);
        }
        const preferredSessionAddress = props.preferredSessionAddress ?? null;
        if (preferredSessionAddress) {
            for (const section of SECTION_ORDER) {
                grouped[section].sort((left, right) => {
                    const leftPreferred = areSessionAddressesEqual(
                        left.serverId && left.snapshot.scope.sessionId
                            ? { serverId: left.serverId, sessionId: left.snapshot.scope.sessionId }
                            : null,
                        preferredSessionAddress,
                    );
                    const rightPreferred = areSessionAddressesEqual(
                        right.serverId && right.snapshot.scope.sessionId
                            ? { serverId: right.serverId, sessionId: right.snapshot.scope.sessionId }
                            : null,
                        preferredSessionAddress,
                    );
                    return leftPreferred === rightPreferred ? 0 : leftPreferred ? -1 : 1;
                });
            }
        }
        return grouped;
    }, [props.operations, props.preferredSessionAddress]);

    if (props.operations.length === 0) return null;

    return (
        <View testID="inbox.action-operations" style={styles.container}>
            {SECTION_ORDER.map((section) => sections[section].length > 0 ? (
                <InboxSection
                    key={section}
                    testID={`inbox.section.operations.${section}`}
                    title={translateSection(section)}
                >
                    {sections[section].map((operation) => (
                        <ActionOperationRow
                            key={actionOperationAddressKey(actionOperationAddress(
                                operation.serverId,
                                operation.snapshot.operationId,
                            ))}
                            operation={operation}
                            audience={operation.serverId && operation.snapshot.scope.sessionId
                                ? audienceContext.presentationsBySessionKey.get(sessionAddressKey({
                                    serverId: operation.serverId,
                                    sessionId: operation.snapshot.scope.sessionId,
                                })) : null}
                            onOpenOperation={props.onOpenOperation}
                            onCancelOperation={props.onCancelOperation}
                            onDismissOperation={props.onDismissOperation}
                        />
                    ))}
                    {section === 'recent' && props.onClearRecent ? (
                        <Item
                            testID="action-operations-clear-recent"
                            title={t('inbox.actionOperations.clearRecent')}
                            density="compact"
                            onPress={props.onClearRecent}
                        />
                    ) : null}
                </InboxSection>
            ) : null)}
        </View>
    );
});

export const ActionOperationLedger = React.memo(function ActionOperationLedger(props: Readonly<{
    preferredSessionAddress?: SessionAddress | null;
}> = {}) {
    const operations = useAllActionOperations();
    const stopOperation = React.useCallback(async (operation: ActionOperationProjection, context?: ActionOperationStopContext) => {
        return await requestAcceptedActionOperationStop(operation, context);
    }, []);
    return (
        <ActionOperationLedgerView
            operations={operations}
            preferredSessionAddress={props.preferredSessionAddress}
            onOpenOperation={openActionOperation}
            onCancelOperation={stopOperation}
            onDismissOperation={dismissActionOperation}
            onClearRecent={actionOperationStore.dismissRecent}
        />
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        width: '100%',
    },
    stopButton: {
        width: 30,
        height: 30,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.surface.elevated,
    },
    stopButtonPending: {
        opacity: 0.45,
    },
}));
