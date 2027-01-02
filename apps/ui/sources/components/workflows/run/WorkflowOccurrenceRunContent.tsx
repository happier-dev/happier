import { MANAGED_RENTAL_OWNER_WAKE_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { findLast } from '@/utils/findLast';
import { AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE } from '@happier-dev/protocol/automations/event';
import { describeWorkflowReplyHandoffProblem, nameMissingAgentProblem, resolveWorkflowRunProblemPresentation } from '../presentation/workflowProblemPresentation';
import * as React from 'react';
import { formatWorkflowRunStateLabel } from './workflowRunDetailPresentation';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AutomationRunCause, AutomationV3RunDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { PROFILE_UPGRADE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowTargetUnavailableReasonV1';
import type { SessionPlacementSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { isHomeMonitorTransitionEventV1, readHomeMonitorRemediationV1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import { Modal } from '@/modal';
import { Item } from '@/components/ui/lists/Item';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { DockerResult } from '@/components/machines/storage/StorageDockerCleanup';
import { useMachineAdministrationTargetPickerRows } from '@/sync/domains/machines/administration/useTargetSelection';
import { pruneMachineStorageDockerViaAction } from '@/sync/domains/machines/storage/machineRpc';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { machinePresetCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { isManagedMachineGone } from '@/components/settings/machines/managed/managedMachineDeleteReview';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { buildServiceCheckHref } from '@/components/projects/deployments/deploymentNavigation';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { layout } from '@/components/ui/layout/layout';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { isSkippedScheduleDate } from '@/components/work/status/workflowWorkStatusFacts';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { navigateWithBlurOnWeb } from '@/utils/platform/deferOnWeb';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import {
    formatAutomationRunStateLabel,
    formatAutomationRunCauseLabel,
} from '@/components/automations/list/automationListFormatting';
import type {
    AutomationRunDetailPrivateContentInspection,
} from '@/sync/domains/automations/automationRunDetailInspection';
import type { AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { Icon } from '@/components/ui/icons/Icon';
import { TriggerFromActivityEvent } from '@/components/workflows/triggers/TriggerFromActivityEvent';
import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import type { WorkflowRunRouteTarget } from '@/sync/domains/workflows/workflowRunRoute';
import { useWorkflowOccurrenceRunDetail } from './useWorkflowOccurrenceRunDetail';
import { getHostedDataViewRenewalReason, HostedDataViewRunResult } from './HostedDataViewRunResult';
import { useWorkflowPluginEventSourceLabel } from '../presentation/useWorkflowPluginEventSourceLabel';
import { formatPrivateDetailFailure, formatStructuredPrivateDetail, WorkflowEventPayload } from './WorkflowEventPayload';

const stylesheet = StyleSheet.create((theme) => ({
    loading: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    unavailable: {
        color: theme.colors.text.secondary,
    },
}));

function formatOccurrenceTime(ms: number, unknownLabel: string): string {
    try {
        return Number.isFinite(ms) ? formatAsOfTime(ms) : unknownLabel;
    } catch {
        return unknownLabel;
    }
}

/** When the cause happened, as a fact: its label and the time beside it. */
function formatRunCauseTime(
    cause: AutomationRunCause,
    unknownLabel: string,
): Readonly<{ label: string; time: string }> {
    switch (cause.kind) {
        case 'trigger':
            if (cause.triggerKind === 'schedule') {
                return { label: t('automations.detail.runMeta.scheduled'),
                    time: formatOccurrenceTime(cause.evidence.scheduledFor, unknownLabel) };
            }
            return { label: t('automations.detail.runMeta.occurred'), time: formatOccurrenceTime(cause.occurredAt, unknownLabel) };
        case 'manual':
            return { label: t('automations.detail.runMeta.invoked'), time: formatOccurrenceTime(cause.invokedAt, unknownLabel) };
        case 'conversation':
            return { label: t('automations.detail.runMeta.occurred'), time: formatOccurrenceTime(cause.occurredAt, unknownLabel) };
    }
}

type AutomationRunDetailTarget = Extract<
    AutomationRunDetailPrivateContentInspection['recipe'],
    Readonly<{ kind: 'available' }>
>['target'];

type AutomationRunDetailEvidence = Extract<
    AutomationRunDetailPrivateContentInspection['recipe'],
    Readonly<{ kind: 'available' }>
>['evidence'];

export function formatRunTarget(target: AutomationRunDetailTarget): string {
    switch (target.kind) {
        case 'contributedAction':
            return `${target.action.pluginId}/${target.action.localId}`;
        case 'existingSession':
            return t('automations.detail.runDetail.existingSession', { sessionId: target.sessionId });
        case 'newSession':
            return t('automations.detail.runDetail.newSession', {
                machineId: target.spawn.executionTarget.machineId,
                directory: target.spawn.directory.kind === 'path'
                    ? target.spawn.directory.path
                    : t('session.folderless.privateToSession'),
            });
    }
}

export function AutomationRunLifecycleCauseItems(props: Readonly<{
    cause: Extract<AutomationRunCause, Readonly<{ kind: 'trigger'; triggerKind: 'sessionLifecycle' }>>;
    source?: React.ReactElement;
}>): React.ReactElement {
    const { cause } = props;
    return (
        <>
            <Item
                title={t('automations.pluralEditor.lifecycleEventsTitle')}
                subtitle={cause.evidence.event === 'parentTurnStarted'
                    ? t('workflows.triggers.kind.turnStarts')
                    : t(`automations.pluralEditor.lifecycleEvent.${cause.evidence.event}`)}
                showChevron={false}
                mode="info"
            />
            {props.source ?? <>
            <Item
                title={t('automations.detail.trigger.sourceSession')}
                subtitle={cause.evidence.sourceSessionId}
                subtitleLines={0}
                copy={cause.evidence.sourceSessionId}
                showChevron={false}
            />
            {'sourceTurnId' in cause.evidence ? (
                <Item
                    title={t('automations.detail.trigger.sourceTurn')}
                    subtitle={cause.evidence.sourceTurnId}
                    subtitleLines={0}
                    copy={cause.evidence.sourceTurnId}
                    showChevron={false}
                />
            ) : null}
            </>}
        </>
    );
}

function getRunTargetPrompt(target: AutomationRunDetailTarget): string {
    switch (target.kind) {
        case 'contributedAction':
            return formatStructuredPrivateDetail(target.input);
        case 'existingSession':
            return target.prompt;
        case 'newSession':
            return target.spawn.initialInput?.text ?? t('common.unavailable');
    }
}

export function AutomationRunDetailEvidenceItems(props: Readonly<{
    evidence: AutomationRunDetailEvidence;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>): React.ReactElement | null {
    const { evidence } = props;
    if (evidence === null) return null;
    if (evidence.kind === 'pluginEvent') {
        const payload = formatStructuredPrivateDetail(evidence.payload);
        const remediation = readHomeMonitorRemediationV1(evidence);
        return (
            <>
                <Item
                    title={t('automations.detail.runDetail.event')}
                    subtitle={`${evidence.eventRef.pluginId}/${evidence.eventRef.localId}`}
                    showChevron={false}
                    mode="info"
                />
                <Item
                    title={t('automations.detail.runDetail.sourceInstance')}
                    subtitle={evidence.sourceInstanceId}
                    subtitleLines={0}
                    copy={evidence.sourceInstanceId}
                    showChevron={false}
                />
                <Item
                    title={t('automations.detail.runDetail.filter')}
                    detail={t('automations.detail.runDetail.filterMatched')}
                    showChevron={false}
                    mode="info"
                />
                <Item
                    title={t('automations.detail.runDetail.payload')}
                    subtitle={payload}
                    subtitleLines={0}
                    copy={payload}
                    showChevron={false}
                />
                <TriggerFromActivityEvent evidence={evidence} accountLifetime={props.accountLifetime} />
                {remediation && props.accountLifetime && <HomeMonitorRemediationItem
                    remediation={remediation} lifetime={props.accountLifetime} />}
            </>
        );
    }

    const input = formatStructuredPrivateDetail(evidence.input);
    return (
        <>
            <Item
                title={t('automations.detail.runDetail.conversation')}
                subtitle={evidence.bindingId}
                subtitleLines={0}
                copy={evidence.bindingId}
                showChevron={false}
            />
            <Item
                title={t('automations.detail.runDetail.input')}
                subtitle={input}
                subtitleLines={0}
                copy={input}
                showChevron={false}
            />
        </>
    );
}

function HomeMonitorRemediationItem({ remediation, lifetime }: Readonly<{
    remediation: NonNullable<ReturnType<typeof readHomeMonitorRemediationV1>>;
    lifetime: ServerAccountScopeLifetime;
}>) {
    const [open, setOpen] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [result, setResult] = React.useState<Awaited<ReturnType<typeof pruneMachineStorageDockerViaAction>>>();
    const inFlight = React.useRef(false);
    const { serverId, accountId } = lifetime.scope;
    const pinnedMachineId = remediation.target.kind === 'machine' ? remediation.target.machineId : null;
    const pinnedMachine = useServerScopedMachine(serverId, pinnedMachineId ?? '');
    const candidates = useMachineAdministrationTargetPickerRows({ accountScope: lifetime.scope, enabled: open && pinnedMachineId === null });
    const items = candidates.map(({ candidate }) => ({ id: candidate.target.machineId, title: candidate.displayName }));
    const title = t('machineStorage.docker.freeSpace');
    const review = async (machineId: string, machineName: string) => {
        if (inFlight.current || !lifetime.isCurrent()) return;
        inFlight.current = true;
        setBusy(true);
        try {
            const approved = await Modal.confirm(`${title} · ${machineName}`, t('machineStorage.docker.reviewKept'),
                { confirmText: t('machineStorage.docker.remove'), destructive: true });
            if (!approved || !lifetime.isCurrent()) return;
            const outcome = await pruneMachineStorageDockerViaAction({
                machineId, serverId, expectedAccountId: accountId, reviewedByPerson: true, selection: remediation.selection,
            });
            if (lifetime.isCurrent()) setResult(outcome);
        } finally {
            inFlight.current = false;
            if (lifetime.isCurrent()) setBusy(false);
        }
    };
    if (result) return <DockerResult serverId={serverId} result={result} onDone={() => setResult(undefined)} />;
    if (pinnedMachineId !== null) return <Item testID="automation-run-monitor-remediation" title={title}
        disabled={busy} onPress={() => void review(pinnedMachineId, pinnedMachine ? getMachineDisplayName(pinnedMachine) : pinnedMachineId)} />;
    return <Item testID="automation-run-monitor-remediation" title={title} mode="info" showChevron={false}
        rightElement={<DropdownMenu open={open} onOpenChange={setOpen} items={items}
            onSelect={(machineId) => {
                setOpen(false);
                const item = items.find(row => row.id === machineId);
                if (item) void review(machineId, item.title);
            }}
            trigger={({ toggle }) => <SectionActionButton title={t('machineStorage.docker.freeSpace')}
                disabled={busy} expanded={open} onPress={toggle} />} />} />;
}

function AutomationRunDetailRecipeItems(props: Readonly<{
    recipe: AutomationRunDetailPrivateContentInspection['recipe'];
    accountLifetime?: ServerAccountScopeLifetime | null;
}>): React.ReactElement {
    const { recipe } = props;
    switch (recipe.kind) {
        case 'absent':
            return (
                <Item
                    title={t('automations.detail.runDetail.recipe')}
                    subtitle={t('automations.detail.runDetail.recipeAbsent')}
                    showChevron={false}
                    mode="info"
                />
            );
        case 'unavailable':
        case 'invalid':
            return (
                <Item
                    title={t('automations.detail.runDetail.recipe')}
                    subtitle={formatPrivateDetailFailure(recipe.reason)}
                    showChevron={false}
                    mode="info"
                />
            );
        case 'available': {
            const targetPrompt = getRunTargetPrompt(recipe.target);
            return (
                <>
                    <Item
                        title={t('automations.detail.runDetail.templateVersion')}
                        detail={String(recipe.templateVersion)}
                        showChevron={false}
                        mode="info"
                    />
                    <AutomationRunDetailEvidenceItems evidence={recipe.evidence} accountLifetime={props.accountLifetime} />
                    <Item
                        title={t('automations.detail.runDetail.target')}
                        subtitle={formatRunTarget(recipe.target)}
                        subtitleLines={0}
                        copy={formatRunTarget(recipe.target)}
                        showChevron={false}
                    />
                    <Item
                        title={t('automations.detail.runDetail.prompt')}
                        subtitle={targetPrompt}
                        subtitleLines={0}
                        copy={targetPrompt}
                        showChevron={false}
                    />
                </>
            );
        }
    }
}

function AutomationRunDetailResultItems(props: Readonly<{
    result: AutomationRunDetailPrivateContentInspection['result'];
}>): React.ReactElement {
    const { result } = props;
    switch (result.kind) {
        case 'absent':
            return (
                <Item
                    title={t('automations.detail.runDetail.result')}
                    subtitle={t('automations.detail.runDetail.resultAbsent')}
                    showChevron={false}
                    mode="info"
                />
            );
        case 'predecessorSummary':
            return (
                <Item
                    title={t('automations.detail.runDetail.result')}
                    subtitle={t('automations.detail.runDetail.predecessorSummary')}
                    showChevron={false}
                    mode="info"
                />
            );
        case 'unavailable':
        case 'invalid':
            return (
                <Item
                    title={t('automations.detail.runDetail.result')}
                    subtitle={formatPrivateDetailFailure(result.reason)}
                    showChevron={false}
                    mode="info"
                />
            );
        case 'available':
            return (
                <Item
                    title={t('automations.detail.runDetail.result')}
                    subtitle={result.result.text || t('common.none')}
                    subtitleLines={0}
                    copy={result.result.text}
                    showChevron={false}
                />
            );
    }
}

function AutomationRunDetailFailureDetailItems(props: Readonly<{
    failureDetail: AutomationRunDetailPrivateContentInspection['failureDetail'];
}>): React.ReactElement {
    const { failureDetail } = props;
    switch (failureDetail.kind) {
        case 'absent':
            return (
                <Item
                    title={t('automations.detail.runDetail.failureDetail')}
                    subtitle={t('automations.detail.runDetail.failureDetailAbsent')}
                    showChevron={false}
                    mode="info"
                />
            );
        case 'unavailable':
        case 'invalid':
            return (
                <Item
                    title={t('automations.detail.runDetail.failureDetail')}
                    subtitle={formatPrivateDetailFailure(failureDetail.reason)}
                    showChevron={false}
                    mode="info"
                />
            );
        case 'available':
            return (
                <Item
                    title={t('automations.detail.runDetail.failureDetail')}
                    subtitle={failureDetail.detail}
                    subtitleLines={0}
                    copy={failureDetail.detail}
                    showChevron={false}
                />
            );
    }
}

/**
 * The Run row already carries its assignment, attempt, dispatch and
 * reply-handoff facts; the detail screen is the one place a user can ask why a
 * Run behaved the way it did, so it names them instead of dropping them.
 * Product language only — a raw state token is never painted at the user.
 */
const automationRunDispatchStateLabels = {
    notStarted: () => t('automations.detail.runMeta.dispatchState.notStarted'),
    dispatchPermitted: () => t('automations.detail.runMeta.dispatchState.dispatchPermitted'),
    retryWaiting: () => t('automations.detail.runMeta.dispatchState.retryWaiting'),
    started: () => t('automations.detail.runMeta.dispatchState.started'),
    settled: () => t('automations.detail.runMeta.dispatchState.settled'),
    outcomeUnknown: () => t('automations.detail.runMeta.dispatchState.outcomeUnknown'),
} satisfies Record<NonNullable<AutomationDefinitionRun['executionDispatchState']>, () => string>;

const automationRunReplyHandoffStateLabels = {
    none: () => t('automations.detail.runMeta.replyHandoffState.none'),
    awaitingResult: () => t('automations.detail.runMeta.replyHandoffState.awaitingResult'),
    ready: () => t('automations.detail.runMeta.replyHandoffState.ready'),
    handingOff: () => t('automations.detail.runMeta.replyHandoffState.handingOff'),
    accepted: () => t('automations.detail.runMeta.replyHandoffState.accepted'),
    suppressed: () => t('automations.detail.runMeta.replyHandoffState.suppressed'),
    blocked: () => t('automations.detail.runMeta.replyHandoffState.blocked'),
} satisfies Record<AutomationDefinitionRun['replyHandoffState'], () => string>;

const automationRunHistoryEventLabels: Readonly<Record<string, () => string>> = {
    run_started: () => t('automations.detail.runMeta.historyEvent.run_started'),
    run_succeeded: () => t('automations.detail.runMeta.historyEvent.run_succeeded'),
    run_failed: () => t('automations.detail.runMeta.historyEvent.run_failed'),
    run_cancelled: () => t('automations.detail.runMeta.historyEvent.run_cancelled'),
    run_skipped: () => formatWorkflowRunStateLabel('skipped'),
    run_outcome_uncertain: () => t('automations.detail.runMeta.historyEvent.run_outcome_uncertain'),
    execution_dispatch_retry_scheduled: () =>
        t('automations.detail.runMeta.historyEvent.execution_dispatch_retry_scheduled'),
};

const automationRunHistoryReasonLabels: Readonly<Record<string, () => string>> = {
    cancelled_after_dispatch_permitted: () =>
        t('automations.detail.runMeta.historyReason.cancelled_after_dispatch_permitted'),
    cancelled_while_running: () =>
        t('automations.detail.runMeta.historyReason.cancelled_while_running'),
    dispatch_result_missing_after_lease_expiry: () =>
        t('automations.detail.runMeta.historyReason.dispatch_result_missing_after_lease_expiry'),
    automation_retired_after_lease_expiry: () =>
        t('automations.detail.runMeta.historyReason.automation_retired_after_lease_expiry'),
};

/**
 * A transition type or reason is a server-authored token, not product
 * language, so an unrecognized one falls back to the generic lifecycle label
 * rather than being painted at the user.
 */
function formatAutomationRunHistoryEventLabel(type: string): string {
    return (automationRunHistoryEventLabels[type] ?? (
        () => t('automations.detail.runMeta.historyEvent.unknown')
    ))();
}

function formatAutomationRunHistoryReasonLabel(reason: string | null): string | null {
    if (reason === null) return null;
    const label = automationRunHistoryReasonLabels[reason];
    return label ? label() : null;
}

function joinRunFactLines(lines: readonly (string | null)[]): string | undefined {
    const present = lines.filter((line): line is string => line !== null);
    return present.length > 0 ? present.join('\n') : undefined;
}

function WorkflowOccurrenceEventPayload({ event, scope }: Readonly<{
    event: AutomationRunDetailPrivateContentInspection['event'];
    scope: ServerAccountScopeLifetime['scope'] | undefined;
}>): React.ReactElement | null {
    if (!event) return null;
    return (
        <CountedDisclosureItem testID="automation-run-event-payload" title={t('automations.detail.runDetail.payload')}>
            <WorkflowEventPayload event={event} scope={scope} />
        </CountedDisclosureItem>
    );
}

function AutomationRunDetailPrivateContent(props: Readonly<{
    content: AutomationRunDetailPrivateContentInspection;
    accountLifetime: ServerAccountScopeLifetime | null;
}>): React.ReactElement {
    const { failureDetail } = props.content;
    const cause = failureDetail.kind === 'available' ? failureDetail.failureCause : undefined;
    // Its recorded detail sends a reader outside the App here, where the upgrade is finished and the page says what happened.
    const failureSaidAbove = cause !== undefined && 'nativeErrorReason' in cause && cause.nativeErrorReason === PROFILE_UPGRADE_REQUIRED_V1;
    return (
        <ItemGroup title={t('automations.detail.runDetail.title')}>
            <AutomationRunDetailRecipeItems recipe={props.content.recipe} accountLifetime={props.accountLifetime} />
            <WorkflowOccurrenceEventPayload event={props.content.event} scope={props.accountLifetime?.scope} />
            <AutomationRunDetailResultItems result={props.content.result} />
            {failureSaidAbove ? null : <AutomationRunDetailFailureDetailItems failureDetail={failureDetail} />}
        </ItemGroup>
    );
}

const NO_VIEWS: readonly string[] = [];

/**
 * The detail route reads direct detail only to retain the freshest safe Run
 * status alongside the incumbent bounded cache. It opens private envelopes
 * through the canonical Account crypto owner and keeps that projection route-
 * local, never in the bounded Run cache.
 */
/** Uses the occurrence's declared Workflow identity, including runs that failed before accepting a snapshot. */
export function WorkflowOccurrenceRunContent(props: Readonly<{
    target: Extract<WorkflowRunRouteTarget, { kind: 'occurrence' }>;
    serverId: string | null;
    active: boolean;
    workflowsEnabled?: boolean;
    renderManagedRun: (input: Readonly<{ runId: string; occurrenceDetails: (run: WorkflowRunSummaryV1, failureSaid: boolean, endedWithFailedSteps: boolean) => React.ReactNode;
        conversationTrigger: OccurrenceDetail['conversationTrigger'] }>) => React.ReactElement;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const router = useRouter();
    const { automationId, runId } = props.target;
    const detail = useWorkflowOccurrenceRunDetail(props);
    const { accountLifetime, scopeUnavailable, run, runProblem, privateContent, currentDetail, readinessHold, loading, loadFailed, loadFailureCode, cancelling, refresh, handleCancel } = detail;
    const unknownDate = t('automations.detail.unknownDate');
    const canCancel = run?.state === 'queued' || run?.state === 'claimed' || run?.state === 'running';
    // A Run that produced a Session is the user's only pointer back to the
    // work it started, so the detail keeps that reachable rather than leaving
    // the identifier in the transport projection.
    const producedSessionId = run?.producedSessionId ?? null;
    // Only the direct detail response carries the native execution identity
    // and committed transition history; the cached list projection does not.
    const nativeExecutionRunId = currentDetail?.detail.executionNativeRunId ?? null;
    const nativeExecutionCallId = currentDetail?.detail.executionNativeCallId ?? null;
    const nativeExecutionSidechainId = currentDetail?.detail.executionNativeSidechainId ?? null;
    const runHistory = currentDetail?.detail.events ?? [];
    const hostedViewArtifactId = currentDetail?.detail.hostedDataViewArtifactId;
    const [viewTitle] = useArtifactTitleProjections(accountLifetime?.scope ?? null, hostedViewArtifactId ? [hostedViewArtifactId] : NO_VIEWS,
        hostedViewArtifactId !== undefined, null, accountLifetime ?? undefined);
    const title = viewTitle ?? (runId ? t('runs.runLabel', { runId }) : t('runs.title'));
    const hostedRenewalReason = run?.state === 'failed' ? getHostedDataViewRenewalReason(run.errorCode) : null;
    const hostedViewRenewal = props.workflowsEnabled !== false && automationId && hostedViewArtifactId && run && hostedRenewalReason
        ? { automationId, artifactId: hostedViewArtifactId,
            ...(run.cause.kind === 'trigger' && run.cause.triggerKind === 'schedule' ? { triggerId: run.cause.triggerId } : {}),
            runCreatedAt: run.createdAt, reason: hostedRenewalReason } : undefined;
    const claimedByMachine = useServerScopedMachine(accountLifetime?.scope.serverId ?? '', run?.claimedByMachineId ?? '');
    const claimedByLabel = claimedByMachine ? getMachineDisplayName(claimedByMachine) : null;
    const problem = nameMissingAgentProblem(runProblem,
        { name: claimedByLabel, canManage: canManageMachine(claimedByMachine) });
    const openAgentSetup = problem?.repair === 'agent_setup' && claimedByMachine && accountLifetime ? () => router.push(machinePageHref({
        door: 'rail', target: { machineId: claimedByMachine.id, serverId: accountLifetime.scope.serverId }, page: 'agents' }) as never) : undefined;
    const heldMachineId = readinessHold && 'machineId' in readinessHold ? readinessHold.machineId : null;
    const heldMachine = useServerScopedMachine(accountLifetime?.scope.serverId ?? '', heldMachineId ?? '');
    const readinessMessage = readinessHold?.reason === 'machine_delivery_pending'
        ? t('automations.detail.runDetail.waitForMachineEncryption')
        : readinessHold?.reason === MANAGED_RENTAL_OWNER_WAKE_REQUIRED
            ? rentalWakeMessage(readinessHold.ownerAccountId, accountLifetime?.scope.accountId)
            : readinessHold?.recipientReason === 'encryption_setup_required'
                ? t('automations.detail.runDetail.waitForAccountEncryptionSetup')
                : readinessHold ? t('automations.detail.runDetail.waitForAccountEncryptionRepair') : null;
    const openHeldRental = readinessHold?.reason === MANAGED_RENTAL_OWNER_WAKE_REQUIRED && accountLifetime ? () => router.push(machinePageHref({
        door: 'rail', target: { machineId: readinessHold.machineId, serverId: accountLifetime.scope.serverId },
    }) as never) : undefined;

    if (scopeUnavailable) return <SurfaceStateCard testID="workflow-run-unavailable" kind="unavailable"
        title={t('workflows.destination.history.loadFailedTitle')} reason={t('workflows.destination.history.loadFailedBody')} />;
    const managedRunId = currentDetail?.detail.workflowRun?.workflowRunId
        ?? (run?.workflowRunState === undefined ? undefined : run.id);
    if (managedRunId !== undefined) return props.renderManagedRun({
        runId: managedRunId, occurrenceDetails: (managed, failureSaid, endedWithFailedSteps) => <WorkflowOccurrenceRunFacts detail={detail} active={props.active} managedRunState={managed.state}
            managedRunMachineId={managed.machineId}
            skippedDate={isSkippedScheduleDate(managed)}
            failureSaid={failureSaid}
            endedWithFailedSteps={endedWithFailedSteps}
            showsPreset={runNamesItsPreset(managed)} />,
        conversationTrigger: detail.conversationTrigger,
    });

    return (
        <ItemList>
            {/*
              * The run's identity first: what state it is in, what started it and when. The
              * facts keep their line while the run loads so nothing below moves.
              */}
            <PageHeader
                testID="automation-run-detail-header"
                title={title}
                description={t('automationPages.run.description')}
                meta={run ? [
                    { key: 'state', text: formatAutomationRunStateLabel(run) },
                    { key: 'cause', text: formatAutomationRunCauseLabel(run.cause, { conversationTrigger: detail.conversationTrigger }) },
                    { key: 'admitted', text: formatOccurrenceTime(run.createdAt, unknownDate) },
                ] : []}
            />
            <View style={{ maxWidth: layout.maxWidth, alignSelf: 'center', width: '100%' }}>
                {/*
                  * A refresh that fails while a cached Run is on screen used to
                  * change nothing visible, so a reader could not tell a settled
                  * Run from one whose status simply stopped arriving. The
                  * cached projection stays — clearing it would destroy the only
                  * data the reader has — but it is announced as stale and
                  * carries the same retry the cold-load state offers.
                  */}
                {loadFailed && run ? (
                    <AttentionBanner
                        testID="automation-run-detail-stale-refresh-error"
                        title={t('runs.runDetails.failedToLoad')}
                        announce="alert"
                        accessibilityLiveRegion="assertive"
                        action={{ label: t('common.retry'), onPress: refresh, testID: 'automation-run-detail-stale-refresh-retry' }}
                    />
                ) : null}
                {loading ? (
                    <View style={styles.loading}>
                        <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    </View>
                ) : loadFailed && !run ? (
                    <SurfaceStateCard
                        testID="automation-run-detail-load-error"
                        kind="error"
                        title={t('common.error')}
                        reason={t('runs.runDetails.failedToLoad')}
                        diagnosticCode={loadFailureCode ?? undefined}
                        action={{
                            label: t('common.retry'),
                            onPress: refresh,
                        }}
                        accessibilitySemantics="alert"
                    />
                ) : !automationId || !runId || !run ? (
                    <ItemGroup>
                        <Item
                            title={t('runs.runDetails.failedToLoad')}
                            subtitle={t('runs.empty')}
                            subtitleLines={0}
                            showChevron={false}
                            mode="info"
                            titleStyle={styles.unavailable}
                        />
                    </ItemGroup>
                ) : (
                    <>
                        <ItemGroup
                            title={t('automationPages.run.statusTitle')}
                            description={t('automationPages.run.statusDescription')}
                        >
                            <Item title={formatAutomationRunStateLabel(run)} showChevron={false} mode="info" />
                            {readinessMessage ? (
                                <Item testID="automation-run-detail-readiness-hold" title={readinessMessage} titleLines={0}
                                    detail={heldMachine ? getMachineDisplayName(heldMachine) : heldMachineId ? t('common.machine') : undefined}
                                    showChevron={Boolean(openHeldRental)} mode={openHeldRental ? 'interactive' : 'info'} onPress={openHeldRental} />
                            ) : null}
                            {problem ? (
                                <Item title={problem.message} titleLines={0} subtitleLines={0} showChevron={false} mode="info"
                                    rightElement={openAgentSetup && problem.repairLabel ? <RoundButton testID="automation-run-agent-setup"
                                        size="small" display="secondary" title={problem.repairLabel} onPress={openAgentSetup} /> : undefined} />
                            ) : null}
                            {run.executionDispatchState === 'outcomeUnknown' ? (
                                <Item
                                    title={t('automations.detail.runDetail.outcomeUnknown')}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            <Item
                                title={t('automations.detail.runMeta.admitted', {
                                    time: formatOccurrenceTime(run.createdAt, unknownDate),
                                })}
                                showChevron={false}
                                mode="info"
                            />
                            {run.startedAt !== null ? (
                                <Item
                                    title={t('executionRuns.details.timestamps.started')}
                                    detail={formatOccurrenceTime(run.startedAt, unknownDate)}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            {run.finishedAt !== null ? (
                                <Item
                                    title={t('executionRuns.details.timestamps.finished')}
                                    detail={formatOccurrenceTime(run.finishedAt, unknownDate)}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            <Item
                                title={t('automations.detail.runMeta.updated', {
                                    time: formatOccurrenceTime(run.updatedAt, unknownDate),
                                })}
                                showChevron={false}
                                mode="info"
                            />
                            {run.attempt > 1 ? (
                                <Item
                                    title={t('automations.detail.runMeta.attemptTitle')}
                                    detail={t('automations.detail.runMeta.attempt', { attempt: run.attempt })}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            {run.claimedByMachineId ? (
                                <Item
                                    title={t('automations.detail.runMeta.claimedByTitle')}
                                    detail={claimedByLabel ?? run.claimedByMachineId}
                                    subtitle={joinRunFactLines([
                                        run.claimedAt === null
                                            ? null
                                            : t('automations.detail.runMeta.claimedAt', {
                                                time: formatOccurrenceTime(run.claimedAt, unknownDate),
                                            }),
                                        run.leaseExpiresAt === null
                                            ? null
                                            : t('automations.detail.runMeta.leaseExpires', {
                                                time: formatOccurrenceTime(run.leaseExpiresAt, unknownDate),
                                            }),
                                    ])}
                                    subtitleLines={0}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            {run.executionDispatchState !== null ? (
                                <Item
                                    title={t('automations.detail.runMeta.dispatchTitle')}
                                    detail={automationRunDispatchStateLabels[run.executionDispatchState]()}
                                    subtitle={run.executionAttempt > 0
                                        ? t('automations.detail.runMeta.dispatchAttempt', {
                                            attempt: run.executionAttempt,
                                        })
                                        : undefined}
                                    subtitleLines={0}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            {nativeExecutionRunId ? (
                                <Item
                                    testID="automation-run-detail-native-execution"
                                    title={t('automations.detail.runMeta.nativeExecutionTitle')}
                                    subtitle={joinRunFactLines([
                                        nativeExecutionRunId,
                                        nativeExecutionCallId === null
                                            ? null
                                            : t('automations.detail.runMeta.nativeExecutionCall', {
                                                callId: nativeExecutionCallId,
                                            }),
                                        nativeExecutionSidechainId === null
                                            ? null
                                            : t('automations.detail.runMeta.nativeExecutionSidechain', {
                                                sidechainId: nativeExecutionSidechainId,
                                            }),
                                    ])}
                                    subtitleLines={0}
                                    copy={nativeExecutionRunId}
                                    showChevron={false}
                                />
                            ) : null}
                            <WorkflowOccurrenceDeliveryItems detail={detail} />
                            {currentDetail?.detail.hostedDataViewRun && (run.state === 'succeeded' || hostedViewRenewal) && accountLifetime ? (
                                <HostedDataViewRunResult key={serverAccountScopedResourceKey(accountLifetime.scope, run.id)}
                                    runId={run.id} accountLifetime={accountLifetime} focused={props.active} renewal={hostedViewRenewal} />
                            ) : null}
                            {producedSessionId ? (
                                <Item
                                    testID="automation-run-detail-produced-session"
                                    icon={<Icon name="chat-circle-dots" />}
                                    title={t('runs.openSession')}
                                    subtitle={producedSessionId}
                                    subtitleLines={0}
                                    onPress={() => navigateWithBlurOnWeb(
                                        // The Run was read under one Account scope; its produced
                                        // Session lives on that Home, not the active one.
                                        () => router.push(buildScopedSessionRouteHref({
                                            sessionId: producedSessionId,
                                            serverId: accountLifetime?.scope.serverId ?? null,
                                        }) as never),
                                    )}
                                />
                            ) : null}
                            {canCancel ? (
                                <Item
                                    title={t('common.cancel')}
                                    destructive
                                    onPress={() => void handleCancel()}
                                    loading={cancelling}
                                    showChevron={false}
                                />
                            ) : null}
                        </ItemGroup>
                        <WorkflowOccurrenceCauseAndHistory run={run} events={runHistory} accountLifetime={accountLifetime} active={props.active}
                            conversationTrigger={detail.conversationTrigger} failureMessage={problem?.message}
                            {...(detail.historyLoadFailed ? { retryHistory: detail.refreshHistory } : {})} />
                        {privateContent ? (
                            <AutomationRunDetailPrivateContent content={privateContent} accountLifetime={accountLifetime} />
                        ) : null}
                    </>
                )}
            </View>
        </ItemList>
    );
}


type OccurrenceDetail = ReturnType<typeof useWorkflowOccurrenceRunDetail>;

function WorkflowOccurrenceDeliveryItems({ detail }: Readonly<{ detail: OccurrenceDetail }>): React.ReactElement | null {
    const { run, currentDetail, retryingReplyHandoff, redeliveringResult, handleRetryReplyHandoff, handleDeliverResultAgain } = detail;
    if (run === null) return null;
    const unknownDate = t('automations.detail.unknownDate');
    // Retry exists only for a block an external change can still repair. When
    // the server has classified this exact Run's frozen handoff facts as
    // invalid, the recovery route refuses it, so the surface states that plainly
    // instead of offering an action that cannot work. An older server that
    // sends no classification keeps the previous behaviour.
    const replyHandoffUnrecoverable = run?.replyHandoffState === 'blocked'
        && 'replyHandoffRecoverable' in run
        && run.replyHandoffRecoverable === false;
    const blockedCode = run.replyHandoffState === 'blocked'
        ? (currentDetail ? findLast(currentDetail.detail.events, event => event.type === AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE)?.errorCode : undefined) ?? null
        : null;
    return <>
                            {replyHandoffUnrecoverable ? (
                                <Item
                                    testID="automation-run-reply-handoff-unrecoverable"
                                    title={t('automations.detail.runMeta.replyHandoffUnrecoverableTitle')}
                                    subtitle={t('automations.detail.runMeta.replyHandoffUnrecoverableSubtitle')}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            {run.replyHandoffState !== 'none' ? (
                                <Item
                                    testID="automation-run-reply-handoff"
                                    title={t('automations.detail.runMeta.replyHandoffTitle')}
                                    detail={automationRunReplyHandoffStateLabels[run.replyHandoffState]()}
                                    subtitle={joinRunFactLines([
                                        describeWorkflowReplyHandoffProblem(blockedCode),
                                        blockedCode === null ? null : t('automations.detail.runMeta.error', { message: blockedCode }),
                                        run.replyHandoffAttempt > 0
                                            ? t('automations.detail.runMeta.replyHandoffAttempt', {
                                                attempt: run.replyHandoffAttempt,
                                            })
                                            : null,
                                        run.replyHandoffDueAt === null
                                            ? null
                                            : t('automations.detail.runMeta.replyHandoffDue', {
                                                time: formatOccurrenceTime(run.replyHandoffDueAt, unknownDate),
                                            }),
                                    ])}
                                    subtitleLines={0}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            {run.replyHandoffState === 'blocked' && !replyHandoffUnrecoverable ? (
                                <Item
                                    testID="automation-run-retry-reply-handoff"
                                    title={t('common.retry')}
                                    subtitle={t('automations.detail.runMeta.replyHandoffTitle')}
                                    onPress={() => void handleRetryReplyHandoff()}
                                    loading={retryingReplyHandoff}
                                    showChevron={false}
                                />
                            ) : null}
                            {run.replyHandoffState === 'accepted' ? (
                                <Item
                                    testID="automation-run-deliver-result-again"
                                    title={t('automations.detail.runMeta.replyHandoffDeliverAgainTitle')}
                                    subtitle={t('automations.detail.runMeta.replyHandoffDeliverAgainSubtitle')}
                                    onPress={() => void handleDeliverResultAgain(run.revision)}
                                    loading={redeliveringResult}
                                    showChevron={false}
                                />
                            ) : null}
    </>;
}

/** Whether the preset is why this Run waits or failed, so its page leads there. */
export function runNamesItsPreset(run: Pick<WorkflowRunSummaryV1, 'state' | 'errorCode'>): boolean {
    return run.state === 'queued' ? run.errorCode === WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1
        : run.state === 'failed' && run.errorCode === 'placement_preset_managed_by_other_member';
}

/** The way to the preset that holds a Run up, where its limit, its computers and its manager are. Nothing for a person who may not open it. */
function RunPresetItem({ placement, serverId }: Readonly<{
    placement: Extract<SessionPlacementSelectionV1, { kind: 'preset' }>;
    serverId: string;
}>): React.ReactElement | null {
    const router = useRouter();
    const presetId = placement.homeId === getServerProfileById(serverId)?.serverIdentityId ? placement.presetId : '';
    const { state: { value: preset } } = useMachinePreset(serverId, presetId);
    return preset ? <Item testID="automation-run-open-preset" title={t('machinePresets.openPreset')} detail={preset.name}
        onPress={() => router.push(machinePresetCollectionHref({ serverId, presetId: preset.id }) as never)} /> : null;
}

/** Until when the computer made for this Run stays, and the way to it: its page deletes it earlier. Nothing once it is going or gone. */
function RunComputerItem({ endsAt, machineId, serverId }: Readonly<{ endsAt: number; machineId: string; serverId: string }>): React.ReactElement | null {
    const router = useRouter();
    const homes = React.useMemo(() => [serverId], [serverId]);
    const machine = useManagedMachineInventory(homes, undefined, undefined, false, machineId).machinesByEnrolledMachineIdByServerId[serverId]?.[machineId];
    if (!machine || isManagedMachineGone(machine) || machine.desired === 'delete') return null;
    return <Item testID="automation-run-computer" title={t('cloudComputers.runComputer')}
        detail={t('cloudComputers.runComputerKeptUntil', { time: formatOccurrenceTime(endsAt, t('automations.detail.unknownDate')) })}
        onPress={() => router.push(`/settings/machines/managed/${encodeURIComponent(machine.id)}?serverId=${encodeURIComponent(serverId)}` as never)} />;
}

function SkippedAttentionSourceItem({ sessionId, serverId }: Readonly<{ sessionId: string; serverId: string | null }>) {
    const router = useRouter();
    const address = React.useMemo(() => serverId ? { sessionId, serverId } : null, [sessionId, serverId]);
    const visible = useSessionRecordingVisibility(address !== null);
    const openableAddress = address && visible(address) ? address : null;
    const addresses = React.useMemo(() => openableAddress ? [openableAddress] : [], [openableAddress]);
    const [title] = useSessionDisplayTitles(addresses);
    const open = openableAddress && title
        ? () => navigateWithBlurOnWeb(() => router.push(buildScopedSessionRouteHref(openableAddress) as never))
        : undefined;
    return <Item title={t('automations.detail.trigger.sourceSession')}
        subtitle={title ?? t('message.sessionReferenceUnavailable')} showChevron={Boolean(open)} onPress={open} />;
}

function WorkflowOccurrenceCauseAndHistory({ run, computerEndsAt, managedRunMachineId, events: runHistory, includeAdmissionFacts, accountLifetime, active, conversationTrigger, showsPreset = false,
    managedRunState, skippedDate = false, endedWithFailedSteps = false, failureMessage, retryHistory }: Readonly<{
    run: NonNullable<OccurrenceDetail['run']>;
    /** Confirmed for a Run whose computer was rented for it alone. */
    computerEndsAt?: number;
    conversationTrigger: OccurrenceDetail['conversationTrigger'];
    events: AutomationV3RunDetail['events'];
    includeAdmissionFacts?: boolean;
    accountLifetime: ServerAccountScopeLifetime | null;
    active: boolean;
    showsPreset?: boolean;
    managedRunState?: WorkflowRunSummaryV1['state'];
    managedRunMachineId?: string | null;
    skippedDate?: boolean;
    /** The Run's page heads it “Completed with failures”; its end in the history reads the same. */
    endedWithFailedSteps?: boolean;
    /** `null`: the page above already says it. */
    failureMessage?: string | null;
    retryHistory?: () => void;
}>): React.ReactElement {
    const triggerSets = useHeldWorkflowTriggerSets(showsPreset ? [run.automationId] : [], accountLifetime, active);
    const triggerSet = triggerSets.get(run.automationId);
    const presetPlacement = showsPreset && triggerSet?.project?.sessionPlacement?.kind === 'preset' ? triggerSet.project.sessionPlacement : null;
    const router = useRouter();
    // A check the Home runs is no Event source a machine watches: it has its own page.
    const homeCheckTriggerId = run.cause.kind === 'trigger' && run.cause.triggerKind === 'pluginEvent'
        && isHomeMonitorTransitionEventV1(run.cause.evidence.eventRef) ? run.cause.triggerId : null;
    const sourceReference = homeCheckTriggerId === null && run.cause.kind === 'trigger' && run.cause.triggerKind === 'pluginEvent'
        ? { automationId: run.automationId, cause: run.cause } : null;
    const sourceLabel = useWorkflowPluginEventSourceLabel(sourceReference, accountLifetime, active);
    const unknownDate = t('automations.detail.unknownDate');
    const computerMachineId = managedRunMachineId ?? run.claimedByMachineId;
    const isFinished = managedRunState === undefined ? run.finishedAt !== null : isTerminalWorkflowRunState(managedRunState);
    const occurrenceKey = run?.cause.kind === 'trigger' || run?.cause.kind === 'conversation'
        ? run.cause.occurrenceKey
        : null;
    const sourceSelectorId = run?.cause.kind === 'trigger' && run.cause.triggerKind === 'pluginEvent'
        ? run.cause.evidence.sourceSelectorId
        : null;
    const eventRef = run?.cause.kind === 'trigger' && run.cause.triggerKind === 'pluginEvent'
        ? run.cause.evidence.eventRef
        : null;
    const triggerCause = run?.cause.kind === 'trigger' ? run.cause : null;
    const skippedAttention = managedRunState === 'skipped' && triggerCause?.triggerKind === 'sessionLifecycle'
        && triggerCause.evidence.event === 'userActionRequired' ? triggerCause.evidence : null;
    const triggerRetired = run?.triggerRetired === true;
    const causeTime = formatRunCauseTime(run.cause, unknownDate);
    const technicalLines = [
        ...(includeAdmissionFacts ? [
            { key: 'admitted', label: t('workflows.run.occurrenceTechnical.admitted'), value: formatOccurrenceTime(run.createdAt, unknownDate) },
            { key: 'updated', label: t('workflows.run.occurrenceTechnical.updated'), value: formatOccurrenceTime(run.updatedAt, unknownDate) },
            ...(run.claimedByMachineId === null ? [] : [{
                key: 'claimedBy', label: t('automations.detail.runMeta.claimedByTitle'), value: run.claimedByMachineId,
            }]),
            ...(run.claimedAt === null ? [] : [{
                key: 'claimed', label: t('workflows.run.occurrenceTechnical.claimed'), value: formatOccurrenceTime(run.claimedAt, unknownDate),
            }]),
            ...(run.leaseExpiresAt === null ? [] : [{
                key: 'lease', label: t('workflows.run.occurrenceTechnical.lease'), value: formatOccurrenceTime(run.leaseExpiresAt, unknownDate),
            }]),
        ] : []),
        ...(triggerCause ? [{ key: 'trigger', label: t('automations.detail.runMeta.triggerIdentityTitle'),
            value: t('automations.detail.runMeta.triggerIdentity', { id: triggerCause.triggerId, revision: triggerCause.triggerRevision }) }] : []),
        ...(occurrenceKey ? [{ key: 'occurrence', label: t('automations.detail.runMeta.occurrenceTitle'), value: occurrenceKey }] : []),
        ...(skippedAttention ? [
            { key: 'sourceSession', label: t('automations.detail.trigger.sourceSession'), value: skippedAttention.sourceSessionId },
            { key: 'sourceTurn', label: t('automations.detail.trigger.sourceTurn'), value: skippedAttention.sourceTurnId },
        ] : []),
        ...(sourceSelectorId ? [{ key: 'source', label: t('automations.detail.runMeta.sourceTitle'), value: sourceSelectorId }] : []),
        ...(eventRef ? [{ key: 'event', label: t('automations.detail.runMeta.eventReferenceTitle'),
            value: `${eventRef.pluginId}/${eventRef.localId}` }] : []),
    ];
    return <>
                        <ItemGroup
                            title={t('automationPages.run.causeTitle')}
                            description={t('automationPages.run.causeDescription')}
                        >
                            {/* Every cause kind reads here; the managed header names only some of them. */}
                            <Item
                                title={t('automations.detail.runMeta.causeTitle')}
                                detail={formatAutomationRunCauseLabel(run.cause, { conversationTrigger })}
                                showChevron={false}
                                mode="info"
                            />
                            <Item
                                title={causeTime.label}
                                detail={causeTime.time}
                                showChevron={false}
                                mode="info"
                            />
                            {sourceReference ? <Item title={t('automations.detail.runMeta.sourceTitle')}
                                detail={sourceLabel.kind === 'ready' ? sourceLabel.label
                                    : t(sourceLabel.kind === 'loading' ? 'common.loading' : 'automations.form.trigger.sourceUnavailable')}
                                showChevron={false} mode="info" /> : null}
                            {homeCheckTriggerId !== null ? <Item testID="automation-run-home-check"
                                title={t('projects.deployments.services.checkPageTitle')}
                                onPress={() => router.push(buildServiceCheckHref({ automationId: run.automationId,
                                    triggerId: homeCheckTriggerId, checkId: homeCheckTriggerId, serverId: accountLifetime?.scope.serverId }))} /> : null}
                            {presetPlacement && accountLifetime ? <RunPresetItem placement={presetPlacement} serverId={accountLifetime.scope.serverId} /> : null}
                            {active && accountLifetime && isFinished && computerMachineId !== null && computerEndsAt !== undefined && computerEndsAt > Date.now()
                                ? <RunComputerItem endsAt={computerEndsAt} machineId={computerMachineId} serverId={accountLifetime.scope.serverId} /> : null}
                            {triggerRetired ? (
                                <Item
                                    testID="automation-run-trigger-retired"
                                    title={t('automations.detail.runMeta.triggerRetired')}
                                    subtitle={t('automations.detail.runMeta.triggerRetiredSubtitle')}
                                    subtitleLines={0}
                                    showChevron={false}
                                    mode="info"
                                />
                            ) : null}
                            {triggerCause?.triggerKind === 'sessionLifecycle' ? (
                                <AutomationRunLifecycleCauseItems cause={triggerCause} source={skippedAttention
                                    ? <SkippedAttentionSourceItem sessionId={skippedAttention.sourceSessionId}
                                        serverId={active && accountLifetime?.isCurrent() ? accountLifetime.scope.serverId : null} />
                                    : undefined} />
                            ) : null}
                            {/* The exact trigger, occurrence and source are for someone tracing the Run: one tap away. */}
                            {technicalLines.length === 0 ? null : (
                                <TechnicalDetailsDisclosure testID="automation-run-cause-technical"
                                    title={t('workflows.run.technicalDetails')} lines={technicalLines} />
                            )}
                        </ItemGroup>
                        {runHistory.length > 0 || retryHistory ? (
                            <ItemGroup title={t('automations.detail.runMeta.historyTitle')}>
                                {retryHistory ? <AttentionBanner testID="automation-run-history-read-error" title={t('runs.failedToLoad')} placement="inline"
                                    action={{ label: t('common.retry'), onPress: retryHistory, testID: 'automation-run-history-retry' }} /> : null}
                                {runHistory.map((event, index) => (
                                    <Item
                                        key={`${event.at}-${event.type}-${index}`}
                                        title={endedWithFailedSteps && !skippedDate && (event.type === 'run_succeeded' || event.type === 'run_skipped')
                                            ? t('workflows.runState.completed_with_failures')
                                            : formatAutomationRunHistoryEventLabel(skippedDate && event.type === 'run_cancelled' ? 'run_skipped' : event.type)}
                                        detail={formatOccurrenceTime(event.at, unknownDate)}
                                        subtitle={joinRunFactLines([
                                            formatAutomationRunHistoryReasonLabel(event.reason),
                                            event.errorCode === null
                                                ? null
                                                : event.type === 'run_failed' && event.errorCode === run.errorCode && failureMessage !== undefined
                                                    ? failureMessage
                                                    : resolveWorkflowRunProblemPresentation({
                                                        state: event.type === 'run_skipped' ? 'skipped'
                                                            : run.workflowRunState === 'missed' ? 'missed' : 'failed',
                                                        errorCode: event.errorCode,
                                                    })?.message ?? null,
                                            event.executionAttempt === null
                                                ? null
                                                : t('automations.detail.runMeta.dispatchAttempt', {
                                                    attempt: event.executionAttempt,
                                                }),
                                        ])}
                                        subtitleLines={0}
                                        showChevron={false}
                                        mode="info"
                                    />
                                ))}
                            </ItemGroup>
                        ) : null}
    </>;
}

/** A rented computer that is off waits for one person: the renter reads that it is them. */
function rentalWakeMessage(ownerAccountId: string | undefined, viewerAccountId: string | undefined): string {
    return t(ownerAccountId !== undefined && ownerAccountId === viewerAccountId
        ? 'managedWake.ownRentalWakeRequired' : 'managedWake.rentalOwnerWakeRequired');
}

/** Delivery recovery and immutable provenance supplement the canonical managed Run body. */
function WorkflowOccurrenceRunFacts({ detail, active, managedRunState, managedRunMachineId, skippedDate, endedWithFailedSteps, showsPreset, failureSaid }: Readonly<{
    detail: OccurrenceDetail;
    /** The Run's page says why it failed, so its history doesn't. */
    failureSaid?: boolean;
    active: boolean;
    managedRunState?: WorkflowRunSummaryV1['state'];
    managedRunMachineId?: string | null;
    /** A person left this date out before a computer took it. */
    skippedDate?: boolean;
    /** The Run's page heads it “Completed with failures”; its end in the history reads the same. */
    endedWithFailedSteps?: boolean;
    showsPreset?: boolean;
}>): React.ReactElement {
    const { run, currentDetail, loading, loadFailed, refresh, accountLifetime, readinessHold } = detail;
    const router = useRouter();
    const rentalHold = readinessHold?.reason === MANAGED_RENTAL_OWNER_WAKE_REQUIRED ? readinessHold : null;
    const heldRentalId = rentalHold?.machineId ?? null;
    const heldRental = useServerScopedMachine(accountLifetime?.scope.serverId ?? '', heldRentalId ?? '');
    // The managed Run owns its outcome. The immutable cause identifies the source request,
    // but cannot establish whether a person has answered it since this Run started.
    const attentionSourceSessionId = (managedRunState === 'failed' || managedRunState === 'interrupted')
        && run?.cause.kind === 'trigger' && run.cause.triggerKind === 'sessionLifecycle'
        && run.cause.evidence.event === 'userActionRequired'
        ? run.cause.evidence.sourceSessionId : null;
    return <>
        {loadFailed ? <AttentionBanner testID="automation-run-detail-stale-refresh-error"
            title={t('runs.runDetails.failedToLoad')} announce="alert" accessibilityLiveRegion="assertive"
            action={{ label: t('common.retry'), onPress: refresh, testID: 'automation-run-detail-stale-refresh-retry' }} /> : null}
        {/* Sections of the Run's page: title and description above their rows, as every page section reads. The Run
            body hosts them in its page column and decides their insets there (WorkflowRunContent). */}
        {run === null ? loading ? <ActivitySpinner size="small" /> : null : <>
            {heldRentalId && accountLifetime ? <Item testID="automation-run-detail-readiness-hold"
                title={rentalWakeMessage(rentalHold?.ownerAccountId, accountLifetime.scope.accountId)} titleLines={0}
                detail={heldRental ? getMachineDisplayName(heldRental) : t('common.machine')}
                onPress={() => router.push(machinePageHref({ door: 'rail', target: { machineId: heldRentalId,
                    serverId: accountLifetime.scope.serverId } }) as never)} /> : null}
            {attentionSourceSessionId !== null && accountLifetime ? <Item
                testID="workflow-run-attention-source-recovery"
                icon={<Icon name="chat-circle-dots" />}
                title={t('runs.openSession')}
                subtitle={t('workflows.run.attentionSourceRecovery')}
                subtitleLines={0}
                onPress={() => navigateWithBlurOnWeb(() => router.push(buildScopedSessionRouteHref({
                    sessionId: attentionSourceSessionId, serverId: accountLifetime.scope.serverId,
                }) as never))}
            /> : null}
            {run.replyHandoffState === 'none' ? null : <ItemGroup title={t('automations.detail.runMeta.replyHandoffTitle')}>
                <WorkflowOccurrenceDeliveryItems detail={detail} />
            </ItemGroup>}
            <WorkflowOccurrenceCauseAndHistory run={run} computerEndsAt={currentDetail?.detail.brokerRentalEndsAt} managedRunMachineId={managedRunMachineId}
                events={currentDetail?.detail.events ?? []} includeAdmissionFacts accountLifetime={detail.accountLifetime} active={active}
                conversationTrigger={detail.conversationTrigger} showsPreset={showsPreset} managedRunState={managedRunState} skippedDate={skippedDate}
                endedWithFailedSteps={endedWithFailedSteps}
                failureMessage={failureSaid ? null : detail.runProblem?.message}
                {...(detail.historyLoadFailed ? { retryHistory: detail.refreshHistory } : {})} />
            {detail.privateContent?.event ? (
                <ItemGroup title={t('automations.detail.runDetail.event')}>
                    <WorkflowOccurrenceEventPayload event={detail.privateContent.event} scope={accountLifetime?.scope} />
                </ItemGroup>
            ) : null}
        </>}
    </>;
}

/** Direct managed links acquire their occurrence facts through the same reader, with no legacy page mounted. */
export function WorkflowOccurrenceRunDetails(props: Readonly<{
    target: Extract<WorkflowRunRouteTarget, { kind: 'occurrence' }>;
    serverId: string | null;
    active: boolean;
    managedRunState?: WorkflowRunSummaryV1['state'];
    managedRunMachineId?: string | null;
    skippedDate?: boolean;
    /** The Run's page heads it “Completed with failures”; its end in the history reads the same. */
    endedWithFailedSteps?: boolean;
    showsPreset?: boolean;
    failureSaid?: boolean;
}>): React.ReactElement {
    const detail = useWorkflowOccurrenceRunDetail(props);
    return <WorkflowOccurrenceRunFacts detail={detail} active={props.active} managedRunState={props.managedRunState}
        managedRunMachineId={props.managedRunMachineId}
        skippedDate={props.skippedDate}
        endedWithFailedSteps={props.endedWithFailedSteps}
        failureSaid={props.failureSaid}
        showsPreset={props.showsPreset} />;
}
