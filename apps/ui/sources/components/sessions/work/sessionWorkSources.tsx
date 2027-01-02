import * as React from 'react';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readSessionWorkEventV1, SESSION_WORK_EVENT_LOCAL_ID_PREFIX, type SessionWorkEventV1 } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { runtimeFailureDiagnosticLocalId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readSessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { readSessionLiveManagedSessionCountV1, readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { useShallow } from 'zustand/react/shallow';

import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { exactWorkflowRunWindowId } from '@/sync/domains/workflows/workflowRunListActions';
import { useSessionAgentActivity, type SessionAgentActivityState } from '@/hooks/session/useSessionAgentActivity';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveAgentActivityEntryStatus } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import {
    useSessionManagedWorkflowRuns,
    type SessionManagedWorkflowRunsState,
} from '@/components/workflows/run/useContextManagedWorkflowRuns';
import {
    useSessionWorkflowActivity,
    type SessionWorkflowActivityState,
} from '@/components/sessions/workState/useSessionWorkflowActivity';
import {
    formatWorkflowRunDisplayName,
    resolveWorkflowRunDisplayName,
} from '@/components/workflows/presentation/workflowRunDisplayName';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { readAgentSessionStopScope, readCurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import { readObservedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { getStorage, useStorage, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { readSessionCanArchive, readSessionCanStop } from '@/components/sessions/actions/sessionActionContext';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import {
    createSessionListPresentationSource, readSessionListPresentationDisplay, readSessionListPresentationRuntime, readSessionPresentationPersonStopAtMs, readSessionPresentationRecord, readSessionPresentationInputSource, readSessionPresentationInputDisplay, readSessionPresentationInputRelations,
    type SessionRelationRecord, type SessionPresentationRecord,
} from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionListRowsForServerId, resolveSessionListHomeKey, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { EMPTY_SESSION_RELATION_FACTS } from '@/sync/store/domains/sessionRelations';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { sessionWorkStalledFromStatus, readSessionWorkStatusFacts, type SessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { resolveToolHeaderTextPresentation } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';
import { getSessionWorkContextParts, hasPendingUserMessagesFromSource, readSessionOwnTitle, readUnreadSessionName } from '@/utils/sessions/sessionUtils';
import { isSessionHeldByPersonStop } from '@/sync/domains/session/control/sessionStopHold';
import { countNextTurnHostInputs } from '@/sync/domains/session/input/hostAuthoredInput';
import { projectSessionOpenApprovalRow, readSessionOpenApproval } from '@/sync/domains/session/listing/sessionOpenApprovalRows';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import type { LatestWorkerUpdate } from '@/sync/store/latestWorkerUpdates';
import type { Message } from '@happier-dev/session-core/messages';
import { normalizeActivityPreviewText } from '@/activity/attention/buildActivityPreviewText';
import { readWorkerResult } from './readWorkerResult';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { describeWorkerUpdateHeadline, resolveWorkStatusTone, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { describeActionOperationStatusLabel, resolveActionOperationStatus } from '@/components/inbox/actionOperations/actionOperationPresentation';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { useSessionActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import {
    areServerProfileIdentifiersEquivalent,
    captureServerProfileScopeResolver,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isPendingOutboxProjectionVisible } from '@/sync/engine/pending/pendingOutboxProjectionIdentity';
import { findMountedWorkReadOwner, registerMountedWorkReadOwner, subscribeMountedWorkReadOwners } from '@/sync/ops/actions/mountedWorkReadAction';
export { sessionInstructionsActions } from '@/sync/ops/promptLibrary/sessionInstructions';

import {
    PresentedSessionTaskItemsContext, projectSessionWorkTaskPieces, usePresentedSessionTaskItems,
    type PresentedSessionTaskItems,
} from './sessionWorkTaskItems';
import { bindSessionRelationRecordReader, readSessionRelationRecord, selectSessionAncestorIds, selectSessionReports } from './reportSubtree';
import { readOwnTriggerRunIds } from './workflowRunTriggerScope';
import { SessionWorkPresentationContext, type SessionWorkPresentationBinding } from './sessionWorkPresentation';
import { WorkSelectionProvider } from './workSelection';
import { useSessionLedReports, type SessionReportsMembership } from './useSessionArchivedReports';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { addSessionPersonalAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { readSessionAwarenessPresentationV1, SESSION_STATUS_LABEL_KEYS_V1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useConnectedAccountsSignedInAgain } from './useConnectedAccountsSignedInAgain';
import { useWorkReportFailureDiagnostics } from './useWorkReportFailureDiagnostics';
import { readRefusedConnectedAccount } from './workFailureCause';
import { WorkStopsProvider } from './workStops';
import { WorkTasksPressProvider } from './workTasksPress';
import {
    EMPTY_WORK_SUMMARY,
    areWorkSummariesEqual,
    projectWork,
    readWorkSessionId,
    type WorkItem,
    type WorkManagedRunSource,
    type WorkProjection,
    type WorkReportSessionSource,
    type WorkSummary,
} from './workProjection';

/**
 * The one owner of a Session's Work sources (ORC R-09).
 *
 * The Session host mounts it ONCE, beside the header it feeds: the agent activity (narrow width, which
 * the host already pays for), the workflow activity headline, the managed workflow runs and the
 * `manager` subtree. The header strip reads only the value-stable `summary`; the Work tab reads the
 * items of the same projection through context, so the two can never count differently. Instruction
 * content is not a source here: only the open Work tab's Instructions section demands the current
 * qualified document (`useSessionInstructionsDetail`), so the permanent header and roster never read it.
 */

export type SessionWorkSources = Readonly<{
    sessionId: string;
    serverId: string | null;
    operationBinding?: ServerAccountScopeLifetime;
    recordingPrivacyWithheld?: boolean;
    reportIds?: readonly string[];
    /** Its Home says it leads Sessions, which the ordinary list may not hold yet. */
    leadsSessions?: boolean;
    runningWorkCount?: number;
    leadStatus?: WorkStatusPresentation | null;
    workflowActivity: SessionWorkflowActivityState;
    managedRuns: SessionManagedWorkflowRunsState;
    agentActivity: SessionAgentActivityState;
    taskItems?: PresentedSessionTaskItems | null;
    /** How many of its agents may work at once, when the Session has a limit. */
    workLimit?: number | null;
    projection: WorkProjection;
}>;

export type FolderWorkSources = Readonly<{
    kind: 'folder';
    operationBinding?: ServerAccountScopeLifetime;
    projection: WorkProjection;
    projectMembers: (leadId: string, previous?: WorkProjection) => WorkProjection;
}>;

const SessionWorkSourcesContext = React.createContext<SessionWorkSources | null>(null);

/** Reads the helpers of an opened lead. It draws nothing and stands alone, so what the read hears redraws nobody else. */
function LedSessions({ sessionId, serverId, onMembership }: Readonly<{
    sessionId: string; serverId: string | null; onMembership: (membership: SessionReportsMembership) => void;
}>) {
    const presentation = useLayoutPresentationSignal();
    const presented = React.useSyncExternalStore(presentation.subscribe, presentation.get, presentation.get);
    const activeServerId = useActiveServerSnapshot(serverId === null).serverId;
    const membership = useSessionLedReports({ sessionId, serverId: serverId ?? activeServerId, enabled: presented });
    React.useEffect(() => onMembership(membership), [membership, onMembership]);
    return null;
}

export function SessionWorkSourcesProvider(props: Readonly<{ value: SessionWorkSources | FolderWorkSources | null; children: React.ReactNode }>) {
    const presentationRef = React.useRef<SessionWorkPresentationBinding | null>(null);
    const [membership, setMembership] = React.useState<SessionReportsMembership>('reading');
    const session = props.value && 'sessionId' in props.value ? props.value : null;
    const leadsSessions = session?.leadsSessions === true;
    const projection = props.value?.projection;
    const rows = React.useMemo(() => {
        const current = new Map<string, WorkItem>();
        if (projection) {
            for (const item of [...projection.sessions, ...projection.backgroundRuns, ...projection.workflows, ...projection.agents, ...projection.projectCommands]) {
                current.set(item.key, item);
                for (const command of item.projectCommands ?? []) current.set(command.key, command);
            }
        }
        return current;
    }, [projection]);
    const rowKeys = React.useMemo(() => new Set([...rows.keys(), ...(projection?.pieces ?? []).map(piece => piece.key)]), [projection?.pieces, rows]);
    return (
        <SessionWorkSourcesContext.Provider value={session}>
            <SessionWorkPresentationContext.Provider value={presentationRef}>
                <WorkStopsProvider sessionId={session?.sessionId} binding={session?.operationBinding} rows={rows} leadStatus={session?.leadStatus}
                    helpers={leadsSessions ? membership : 'known'}>
                    {leadsSessions && session ? <LedSessions key={`${session.serverId}:${session.sessionId}`} sessionId={session.sessionId} serverId={session.serverId} onMembership={setMembership} /> : null}
                    <PresentedSessionTaskItemsContext.Provider value={session?.taskItems ?? null}>
                        <WorkSelectionProvider rowKeys={rowKeys} checksAtRest={(!!props.value && !session) || (projection?.pieces.length ?? 0) > 0}><WorkTasksPressProvider>{props.children}</WorkTasksPressProvider></WorkSelectionProvider>
                    </PresentedSessionTaskItemsContext.Provider>
                </WorkStopsProvider>
            </SessionWorkPresentationContext.Provider>
        </SessionWorkSourcesContext.Provider>
    );
}

/** The Work sources of the Session this surface is mounted under, or null outside a Session host. */
export function useSessionWorkSources(): SessionWorkSources | null {
    return React.useContext(SessionWorkSourcesContext);
}

const EMPTY_REPORT_SOURCES: readonly WorkReportSessionSource[] = Object.freeze([]);
const EMPTY_WORK_SESSION_SOURCES = { reportSources: EMPTY_REPORT_SOURCES, pieceSessionSources: EMPTY_REPORT_SOURCES };
const EMPTY_WORKER_REPORTS: readonly (Message | undefined)[] = Object.freeze([]);
const EMPTY_SCOPE_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});

function normalizeId(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}

/**
 * What a Session row says it is doing: what it waits on (a question, or the tool it wants permission
 * to use), otherwise its latest update to the lead (the WorkerUpdate headline the lead's transcript
 * already holds). Nothing else is invented: a working or quiet Session says only its kind. A compact
 * list row knows that an approval is waiting (its attention type) but holds no request body, so it says only that.
 */
function readSessionWorkActivity(
    statusFacts: WorkReportSessionSource['statusFacts'],
    workerUpdateHeadline: string | undefined,
): string | null {
    const request = statusFacts.currentRequest;
    if (request?.kind === 'permission') {
        const tool = resolveToolHeaderTextPresentation({ tool: {
            name: request.tool, state: 'running', input: request.arguments,
            createdAt: request.createdAt ?? 0, startedAt: null, completedAt: null, description: null,
        }, metadata: null }).title;
        return t('sessionWork.row.needsApproval', { tool });
    }
    if (request?.questionV1) return t('sessionWork.row.asksQuestion');
    if (statusFacts.attentionType === 'approval') return t('sessionWork.row.asksPermission');
    return workerUpdateHeadline?.trim() || null;
}

function readReportFailure(
    runtime: Pick<SessionPresentationRecord, 'latestTurnStatus' | 'latestTurnId' | 'lastRuntimeIssue'>,
    status: WorkReportSessionSource['statusFacts'],
    allowTranscript: boolean,
    published: typeof runtime = runtime,
): Pick<WorkReportSessionSource, 'failureIssue' | 'failureDiagnosticLocalId'> {
    const { primary } = status.awareness.operational;
    const { latestTurnId, latestTurnStatus } = runtime;
    const issue = published.lastRuntimeIssue;
    // Home publishes its Turn ID and issue together. The issue's Agent Turn ID belongs to the provider.
    if (primary !== 'failed' || latestTurnStatus !== 'failed' || !issue
        || published.latestTurnStatus !== latestTurnStatus || (published.latestTurnId ?? null) !== (latestTurnId ?? null)) return {};
    if (allowTranscript && latestTurnId && issue.failureCause?.phase === 'turn'
        && issue.failureCause.failureReason === 'unclassified_provider_error') {
        return { failureIssue: issue, failureDiagnosticLocalId: runtimeFailureDiagnosticLocalId(latestTurnId) };
    }
    return { failureIssue: issue };
}

export function toWorkReportSessionSource(
    input: SessionRelationRecord,
    nowMs: number,
    context: Readonly<{
        leadLocation?: string | null; workerUpdate?: LatestWorkerUpdate; lastWord?: string; stopScopeLifetime?: ServerAccountScopeLifetime; folder?: boolean;
    }> = {},
): WorkReportSessionSource {
    const session = readSessionPresentationRecord(input);
    const presentationSource = readSessionPresentationInputSource(input);
    const display = readSessionPresentationInputDisplay(input);
    const agentId = readSessionPresentationAgentId(display);
    // The mark already says the engine, and every report runs where its lead does: a machine is said
    // only when this report runs somewhere else.
    const { locationLabel: location, machinePhrase } = getSessionWorkContextParts(display, display.serverId);
    const machineId = resolveSessionMachineId(display.metadata);
    const personExplicitStopAtMs = readSessionPresentationPersonStopAtMs(input);
    const statusFacts = readWorkReportSessionStatusFacts(input, nowMs, presentationSource, personExplicitStopAtMs);
    const runtime = presentationSource ? readSessionListPresentationRuntime(presentationSource) : session;
    const title = sessionDisplayTitle(display);
    const update = context.workerUpdate;
    const failure = readReportFailure(runtime, statusFacts, true, presentationSource?.row);
    // A failed helper stands at the moment it failed: what reached its chat since is no work of its own.
    const atMs = failure.failureIssue?.occurredAt
        ?? resolveSessionListRenderableMeaningfulActivityAt({ ...(presentationSource?.lifecycle ?? session), createdAt: session.createdAt });
    const quiet = update?.wake === 'quiet';
    // Its own computer told the lead that nothing came from it; whatever came since ends that.
    const quietSinceMs = quiet && update.quietV1 && atMs <= update.createdAt ? update.createdAt - update.quietV1.elapsedMs : undefined;
    const canStop = session.active === true && session.archivedAt == null
        && !('historicalContentReadOnly' in session && session.historicalContentReadOnly)
        && readSessionCanStop(session, 'record' in input && input.baseSession
            ? readSessionOwnerMetadataView(input.baseSession)
            : undefined);
    const catalog = canStop && agentId && context.stopScopeLifetime ? readObservedDaemonMergedProjectionCacheEntry({
        machineId, serverId: context.stopScopeLifetime.scope.serverId,
        accountLifetime: context.stopScopeLifetime, sections: DAEMON_AGENT_CATALOG_SECTIONS,
    }) : null;
    const stopEffects = catalog?.kind === 'ready'
        ? readAgentSessionStopScope(readCurrentProjectedAgentCapabilities({ projection: catalog.inputs.pluginProjectionV2, agentId }))
        : undefined;
    return {
        sessionId: session.id,
        ...(isSessionAccessOwner(session.access, session.accessLevel) ? { owned: true as const } : {}),
        personExplicitStopAtMs,
        createdAt: session.createdAt,
        origin: session.origin,
        managerSessionId: normalizeId(readSessionManagerSessionIdV1(presentationSource?.relations ?? session)),
        // The one display-title owner: a row whose content is still undecided names itself like the sidebar does
        // ("Session"), not "Untitled session", until hydration settles it.
        title,
        ...(readSessionOwnTitle(display) ? {} : { unnamed: true }),
        agentId,
        facts: location && location !== context.leadLocation ? [location] : [],
        machineId,
        machineName: machinePhrase,
        // The row says the state itself. A report without words of its own leaves the place to what the helper said.
        activity: readSessionWorkActivity(statusFacts, (update && !quiet && describeWorkerUpdateHeadline(update, { title, stateWord: '' }))
            || context.lastWord),
        atMs,
        ...(quietSinceMs === undefined ? {} : { quietSinceMs }),
        ...failure,
        ...(statusFacts.usageLimit && runtime.lastRuntimeIssue ? { limitIssue: runtime.lastRuntimeIssue } : {}),
        statusFacts: update?.workerKind === 'session' ? { ...statusFacts, latestWorkerUpdate: update } : statusFacts,
        stalled: sessionWorkStalledFromStatus(presentationSource?.lifecycle ?? session, statusFacts),
        archived: typeof session.archivedAt === 'number',
        canStop,
        ...(context.folder ? {
            canSend: deriveTranscriptInteractionFromSession(session).canSendMessages,
            canArchive: readSessionCanArchive(session),
        } : {}),
        ...(stopEffects ? { stopEffects } : {}),
    };
}

function toGuestWorkReportSessionSource(
    viewerRow: SessionListRenderableSession,
    serverId: string,
    leadSessionId: string,
    nowMs: number,
): WorkReportSessionSource {
    // Status comes from this viewer's row, independently of other Work and Inbox sources.
    const row = { ...viewerRow, managedSessions: null, workDisplay: null, workflowHeadline: null, openApprovalObservedAt: null };
    const source = createSessionListPresentationSource(row, { serverId });
    const statusFacts = withReadFailure(readSessionWorkStatusFacts(row, nowMs, source));
    const failure = readReportFailure(source.row, statusFacts, false);
    const display = readSessionListPresentationDisplay(source);
    return {
        sessionId: row.id,
        // Each admitted report stands on its own. Its position doesn't expose a hidden manager.
        managerSessionId: leadSessionId,
        ...(readSessionOwnTitle(display) ? { title: sessionDisplayTitle(display, serverId, { fallbackToWorkspace: false }) }
            : { title: readUnreadSessionName(), unnamed: true }),
        agentId: null,
        facts: [],
        createdAt: row.createdAt,
        atMs: failure.failureIssue?.occurredAt ?? resolveSessionListRenderableMeaningfulActivityAt({ ...source.lifecycle, createdAt: row.createdAt }),
        ...failure,
        statusFacts,
        stalled: sessionWorkStalledFromStatus(source.lifecycle, statusFacts),
        archived: typeof row.archivedAt === 'number',
    };
}

function readWorkReportSessionStatusFacts(
    input: SessionRelationRecord,
    nowMs: number,
    source = readSessionPresentationInputSource(input),
    personExplicitStopAtMs = readSessionPresentationPersonStopAtMs(input),
): SessionWorkStatusFacts {
    const facts = withReadFailure(readSessionWorkStatusFacts(readSessionPresentationRecord(input), nowMs, source));
    return personExplicitStopAtMs === undefined ? facts : withPersonStop(input, facts);
}

/** A quiet report can display an outcome when its worker's own Work status supplies one. */
export function readWorkReportSessionOutcome(row: SessionListRenderableSession | null): 'settled' | 'failed' | 'cancelled' | null {
    if (!row) return null;
    const facts = readWorkReportSessionStatusFacts(row, Date.now());
    const status = resolveWorkStatusTone({ kind: 'session', facts, describeArchivedStop: true });
    if (status.state === 'failed') return 'failed';
    if (status.state === 'stopped') return 'cancelled';
    return facts.settled && status.bucket !== 'working' && status.bucket !== 'needs_you' ? 'settled' : null;
}

/** That somebody opened its chat doesn't change how a helper ended: in Work it stays failed until it goes on. */
function withReadFailure(facts: SessionWorkStatusFacts): SessionWorkStatusFacts {
    const { awareness, viewer } = facts;
    if (awareness.operational.primary !== 'failed' || !viewer || viewer.attention.reasons.includes('failed')) return facts;
    const unread = { ...viewer, attention: addSessionPersonalAttentionReasonV1(viewer.attention, 'failed') };
    return readSessionAwarenessPresentationV1({ ...awareness, archiving: facts.archiving, viewer: unread }) !== 'failed' ? facts
        : { ...facts, viewer: unread, word: t(SESSION_STATUS_LABEL_KEYS_V1.failed), statusLabelKey: SESSION_STATUS_LABEL_KEYS_V1.failed };
}

/** A lead that had finished its turn when a person stopped it stands still like its helpers; it isn't done. */
function withPersonStop(input: SessionRelationRecord, facts: SessionWorkStatusFacts): SessionWorkStatusFacts {
    const { awareness, viewer } = facts;
    const session = 'record' in input ? input.baseSession ?? input.record : input;
    // What couldn't be delivered to it goes out once it goes on: until then it asks nothing of the person.
    const { primary, reasons: operational } = awareness.operational;
    const onlyBlockedInput = primary === 'action_required' && operational.includes('blocked_input') && !operational.includes('action_required');
    if ((primary !== 'ready' && !onlyBlockedInput) || readSessionPresentationRecord(input).active
        || (readSessionPresentationPersonStopAtMs(input) === undefined && !isSessionHeldByPersonStop(session))) return facts;
    const reasons = viewer?.attention.reasons.filter(reason => reason !== 'pending_blocked') ?? [];
    return {
        ...facts, settled: false,
        ...(viewer && reasons.length < viewer.attention.reasons.length ? {
            viewer: { ...viewer, attention: { ...viewer.attention, reasons, needsAttention: reasons.length > 0, primary: reasons[0] ?? null } },
            ...(reasons.length === 0 ? { attentionType: null } : {}),
        } : {}), word: t('sessionWork.states.stopped'), statusLabelKey: undefined,
        awareness: { ...awareness, processTerminalState: 'stopped', operational: { primary: 'none', reasons: operational.filter(reason => reason !== 'blocked_input') } },
    };
}

const NO_WORK_TRIGGER_RUNS: ReadonlySet<string> = new Set();
const describeAgentStatus: Parameters<typeof projectWork>[0]['describeAgentStatus'] = entry => resolveAgentActivityEntryStatus(entry).label;

/** The computer a Run that has not begun waits for. */
const readWaitingRunMachineId = ({ machineId, startWaitReason, state, where }: SessionManagedWorkflowRunsState['runs'][number]): string | null =>
    state === 'queued' || state === 'claimed' || (state === 'running' && startWaitReason) ? machineId ?? where?.machineId ?? null : null;

const haveSameWaitFacts = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) => left.length === right.length
    && left.every(({ name, reachability }, index) => name === right[index]!.name && reachability === right[index]!.reachability);

function toManagedRunSources(state: SessionManagedWorkflowRunsState, machines: ReadonlyMap<string, MachinePresenceSummary>): readonly WorkManagedRunSource[] {
    return state.runs.map((run) => {
        const machine = machines.get(readWaitingRunMachineId(run) ?? '');
        const machineReachable = machine === undefined || machine.reachability === 'unknown' ? undefined : machine.reachability === 'reachable';
        return {
            run,
            canEdit: !state.refreshFailed && state.callerAccessByRunId?.[run.id]?.canEdit === true,
            title: formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(state.metadataByRunId?.[run.id])),
            word: readWorkflowRunWorkStatusFacts(run, { machineReachable, machineName: machine?.name }).word,
            ...(machine ? { machineName: machine.name, machineReachable } : {}),
            time: formatAsOfTime(Date.parse(run.finishedAt ?? run.updatedAt)),
        };
    });
}

function describeProgress(progress: Readonly<{ completed: number; total: number }>): string {
    return t('sessionWork.progress', progress);
}

function describeReportsTo(lead: string): string {
    return t('sessionWork.row.reportsTo', { lead });
}

function describeOperationStatus(operation: ActionOperationProjection): string {
    const { label } = resolveActionOperationStatus(operation.snapshot, operation.observation);
    return describeActionOperationStatusLabel(label);
}

type SessionWorkPageAddress = Readonly<{ accountScope: ServerAccountScope; sessionId: string }>;

export function SessionWorkPageOwner(props: SessionWorkPageAddress) {
    const [fallback] = React.useState(() => Symbol());
    const shouldMount = React.useSyncExternalStore(subscribeMountedWorkReadOwners, () => {
        const owner = findMountedWorkReadOwner(props.accountScope, props.sessionId);
        return owner === undefined || owner.fallback === fallback;
    }, () => false);
    return shouldMount ? <SessionWorkPageSources {...props} fallback={fallback} /> : null;
}

/** Whether the loaded chat keeps a line that says this about its helpers. */
export function hasSessionWorkEvent(
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
    matches: (event: SessionWorkEventV1) => boolean,
): boolean {
    for (let index = messageIdsOldestFirst.length - 1; index >= 0; index--) {
        const message = messagesById[messageIdsOldestFirst[index]!];
        if (message?.kind !== 'agent-event' || !message.localId?.startsWith(SESSION_WORK_EVENT_LOCAL_ID_PREFIX)) continue;
        const event = readSessionWorkEventV1(message.event);
        if (event && matches(event)) return true;
    }
    return false;
}

function SessionWorkPageSources({ accountScope, sessionId, fallback }: SessionWorkPageAddress & { fallback: symbol }) {
    const { serverId } = accountScope;
    const session = useSessionViewShellSession(sessionId, serverId);
    const ownerMetadata = session ? readSessionOwnerMetadataView(session) : null;
    const agentActivity = useSessionAgentActivity({ sessionId, serverId, session });
    useSessionWorkSourcesOwner({ sessionId, serverId, accountScope, ownerMetadata, agentActivity, fallback });
    return null;
}

function useWorkReportSessionSources(params: Readonly<{
    serverId: string | null;
    reportIds: readonly string[];
    reported?: ReadonlySet<string>;
    enabled: boolean;
    effectiveHomeKeys: readonly string[];
    targetsActiveServer: boolean;
    leadLocation?: string | null;
    workerUpdates?: Readonly<Record<string, LatestWorkerUpdate>>;
    lastWords?: ReadonlyMap<string, string>;
    operationBinding?: ServerAccountScopeLifetime;
    folder?: boolean;
}>): typeof EMPTY_WORK_SESSION_SOURCES {
    const { serverId, reportIds, reported, enabled, effectiveHomeKeys, targetsActiveServer, leadLocation, workerUpdates, lastWords, operationBinding, folder } = params;
    const reportSourcesScope = React.useMemo<StorageSubscriptionScope>(() => {
        if (!enabled || reportIds.length === 0) return EMPTY_STORAGE_SCOPE;
        return {
            sessions: reportIds,
            artifactListedOpenApprovals: true,
            sessionListRowsByServerId: effectiveHomeKeys,
            sessionListIndexByServerId: effectiveHomeKeys,
            machineListByServerId: effectiveHomeKeys,
            machineListStatusByServerId: effectiveHomeKeys,
            ...(targetsActiveServer ? {} : { machines: EMPTY_SCOPE_KEYS }),
        };
    }, [effectiveHomeKeys, enabled, reportIds, targetsActiveServer]);
    const selectReports = React.useCallback((state: StorageState): typeof EMPTY_WORK_SESSION_SOURCES => {
        if (!enabled || !serverId || reportIds.length === 0) return EMPTY_WORK_SESSION_SOURCES;
        const read = bindSessionRelationRecordReader(state.sessions, serverId, state.sessionListRowsByServerId);
        const nowMs = Date.now();
        const reportSources: WorkReportSessionSource[] = [];
        const pieceSessionSources: WorkReportSessionSource[] = [];
        for (const id of reportIds) {
            const input = read(id);
            if (!input || (folder && (!('record' in input) || input.record.access?.capabilities.readTranscript !== true || input.record.archivedAt != null))) continue;
            // The Home row is the admission for a folder. A loaded transcript belongs to its own route.
            const record = folder && 'record' in input ? input.record : readSessionPresentationRecord(input);
            const report = 'agentState' in record ? record
                : projectSessionOpenApprovalRow(record, readSessionOpenApproval(state, { serverId, sessionId: id }));
            const isReport = reported?.has(id) ?? true;
            const source = toWorkReportSessionSource({ record: report, serverId,
                baseSession: !folder && 'record' in input ? input.baseSession : undefined }, nowMs, {
                leadLocation, workerUpdate: workerUpdates?.[id],
                lastWord: lastWords?.get(id), stopScopeLifetime: isReport ? operationBinding : undefined, folder,
            });
            if (isReport) reportSources.push(source);
            else pieceSessionSources.push(source);
        }
        return { reportSources, pieceSessionSources };
    }, [enabled, folder, leadLocation, lastWords, operationBinding, reportIds, reported, serverId, workerUpdates]);
    return useStorage(selectReports, reportSourcesScope, areSnapshotProjectionsEquivalent);
}

/** The connected accounts that refused the reader's own Sessions; somebody else's is never theirs to judge. */
const readRefusedAccounts = (sources: readonly WorkReportSessionSource[], serverId: string | null) => sources.flatMap(source =>
    source.owned ? readRefusedConnectedAccount(source.failureIssue, { serverId, sessionId: source.sessionId }) ?? [] : []);

export function useFolderWorkSourcesOwner(serverId: string, sessionIds: readonly string[], presented: boolean): FolderWorkSources {
    const profilesGeneration = useServerProfilesGeneration();
    const activeServerId = useActiveServerSnapshot().serverId;
    const home = React.useMemo(() => {
        const profiles = captureServerProfileScopeResolver();
        const id = resolveServerProfileScopeIdForIdentifier(serverId);
        return {
            id,
            keys: resolveSessionListHomeSubscriptionKeys(id, profiles),
            active: !!activeServerId && areServerProfileIdentifiersEquivalent(id, activeServerId, profiles),
        };
    }, [activeServerId, profilesGeneration, serverId]);
    const homes = React.useMemo(() => [home.id], [home.id]);
    const credentialBindings = useServerCredentialAccountScopeBindings(homes);
    const operationBinding = credentialBindings.get(home.id);
    const enabled = operationBinding?.isCurrent() === true;
    const isSessionVisible = useSessionRecordingVisibility(enabled);
    const reportIds = React.useMemo(() => sessionIds.filter(sessionId => isSessionVisible({ serverId: home.id, sessionId })),
        [home.id, isSessionVisible, sessionIds]);
    const addresses = React.useMemo(() => reportIds.map(sessionId => ({ serverId: home.id, sessionId })),
        [home.id, reportIds]);
    useSessionContentDemand(addresses, {
        tag: 'sessionWork.folderMembers', hydrate: 'unsettled', contentDemand: 'list-display',
        active: presented && enabled,
    });
    const { reportSources: reportSessions } = useWorkReportSessionSources({
        serverId: home.id, reportIds, enabled, effectiveHomeKeys: home.keys, targetsActiveServer: home.active,
        operationBinding, folder: true,
    });
    const refusedAccounts = React.useMemo(() => readRefusedAccounts(reportSessions, home.id), [home.id, reportSessions]);
    const isAccountSignedInAgain = useConnectedAccountsSignedInAgain(operationBinding, refusedAccounts);
    const projectMembers = React.useCallback((leadId?: string, previous?: WorkProjection) => projectWork({
        sessionId: null, serverId: home.id, accountId: enabled ? operationBinding?.accountId : null,
        reportSessions: leadId ? reportSessions.filter(row => row.sessionId !== leadId) : reportSessions,
        agentEntries: [], managedRuns: [], workflowHeadlineRuns: [],
        ownTriggerRunIds: NO_WORK_TRIGGER_RUNS, describeAgentStatus, describeProgress, isAccountSignedInAgain,
    }, previous), [enabled, home.id, isAccountSignedInAgain, operationBinding, reportSessions]);
    const previous = React.useRef<{ binding: typeof operationBinding; projection: WorkProjection } | null>(null);
    const projection = React.useMemo(() => {
        const next = projectMembers(undefined, previous.current?.binding === operationBinding ? previous.current?.projection : undefined);
        previous.current = { binding: operationBinding, projection: next };
        return next;
    }, [operationBinding, projectMembers]);
    return React.useMemo(() => ({ kind: 'folder', operationBinding, projection, projectMembers }), [operationBinding, projection, projectMembers]);
}

/**
 * Mounts the Work sources for one Session and projects them once.
 *
 * `agentActivity` is the host's existing narrow-width read: passing it in keeps one subscription.
 */
export function useSessionWorkSourcesOwner(params: Readonly<{
    sessionId: string;
    serverId: string | null;
    ownerMetadata: unknown;
    agentActivity: SessionAgentActivityState;
    accountScope?: ServerAccountScope | null;
    runningWorkCount?: number;
    fallback?: symbol;
    enabled?: boolean;
    /** Remote Work/Task queries only run while a Work/Overview surface is open; local push sources stay live. */
    demandRemoteSources?: boolean;
}>): SessionWorkSources {
    const enabled = params.enabled ?? true;
    const demandRemoteSources = enabled && (params.demandRemoteSources ?? true);
    const workCapacitySource = readRecord(params.ownerMetadata).workCapacityV1;
    const workCapacity = React.useMemo(
        () => enabled && workCapacitySource !== undefined
            ? readSessionWorkCapacityV1({ workCapacityV1: workCapacitySource })
            : null,
        [enabled, workCapacitySource],
    );
    const operationServerId = enabled && params.serverId
        ? resolveServerProfileScopeIdForIdentifier(params.serverId) : null;
    const credentialHomes = React.useMemo(() => operationServerId ? [operationServerId] : [], [operationServerId]);
    const credentialBindings = useServerCredentialAccountScopeBindings(credentialHomes);
    const operationBinding = operationServerId ? credentialBindings.get(operationServerId) : undefined;
    const operationAccountId = operationBinding?.isCurrent() ? operationBinding.accountId : null;
    const actionOperations = useSessionActionOperations({
        serverId: operationServerId, sessionId: params.sessionId, accountId: operationAccountId,
    });
    const workflowActivity = useSessionWorkflowActivity({
        sessionId: params.sessionId,
        ...(params.serverId ? { serverId: params.serverId } : {}),
        metadata: params.ownerMetadata,
        enabled,
    });
    const managedRuns = useSessionManagedWorkflowRuns({
        sessionId: params.sessionId,
        serverId: params.serverId,
        enabled: demandRemoteSources,
        relation: 'work',
    });
    const normalizedServerId = params.serverId?.trim() ?? '';
    const profilesGeneration = useServerProfilesGeneration(enabled);
    const activeServerId = useActiveServerSnapshot(enabled).serverId;
    const effectiveServerId = normalizedServerId || activeServerId;
    const homeKeys = React.useMemo(
        () => (enabled && normalizedServerId
            ? resolveSessionListHomeSubscriptionKeys(normalizedServerId, captureServerProfileScopeResolver())
            : EMPTY_SCOPE_KEYS),
        [enabled, normalizedServerId, profilesGeneration],
    );
    const effectiveHomeKeys = React.useMemo(
        () => (enabled && effectiveServerId
            ? resolveSessionListHomeSubscriptionKeys(effectiveServerId, captureServerProfileScopeResolver())
            : EMPTY_SCOPE_KEYS),
        [effectiveServerId, enabled, profilesGeneration],
    );
    const targetsActiveServer = React.useMemo(() => {
        if (!enabled || !effectiveServerId) return false;
        if (!normalizedServerId) return true;
        return Boolean(activeServerId
            && areServerProfileIdentifiersEquivalent(normalizedServerId, activeServerId, captureServerProfileScopeResolver()));
    }, [activeServerId, effectiveServerId, enabled, normalizedServerId, profilesGeneration]);
    // Select the admitted inputs before walking the inventory. Other domains and Homes can publish
    // without changing this subtree's source references.
    const relationsScope = React.useMemo<StorageSubscriptionScope>(
        () => (enabled && homeKeys.length > 0 ? { sessionRelationsByServerId: homeKeys } : EMPTY_STORAGE_SCOPE),
        [enabled, homeKeys],
    );
    const relations = useStorage((state) => {
        if (!enabled || homeKeys.length === 0) return EMPTY_SESSION_RELATION_FACTS;
        const key = resolveSessionListHomeKey(state.sessionRelationsByServerId, params.serverId);
        return key ? state.sessionRelationsByServerId[key] ?? EMPTY_SESSION_RELATION_FACTS : EMPTY_SESSION_RELATION_FACTS;
    }, relationsScope);
    const isSessionVisible = useSessionRecordingVisibility(enabled);
    const { reportIds, recordingPrivacyWithheld } = React.useMemo(() => selectSessionReports(relations, params.sessionId, { serverId: params.serverId, isSessionVisible }),
        [isSessionVisible, params.serverId, params.sessionId, relations]);
    const taskItems = usePresentedSessionTaskItems(params.accountScope, params.sessionId, reportIds, demandRemoteSources, true);
    const pieceSources = React.useMemo(() => projectSessionWorkTaskPieces(taskItems), [taskItems]);
    // A Task that changes gives new pieces; Sessions are read again only when other ones hold them.
    const pieceSessionsKey = React.useMemo(() => {
        const reported = new Set(reportIds);
        const pieceSessionIds = new Set<string>();
        for (const piece of pieceSources ?? []) {
            for (const key of piece.workerKeys ?? []) {
                const sessionId = readWorkSessionId(key);
                if (sessionId && !reported.has(sessionId) && isSessionVisible({ sessionId, serverId: params.serverId })) {
                    pieceSessionIds.add(sessionId);
                }
            }
        }
        return JSON.stringify([...pieceSessionIds]);
    }, [isSessionVisible, params.serverId, pieceSources, reportIds]);
    const workSessionIds = React.useMemo(() => ({
        reported: new Set(reportIds), ids: [...reportIds, ...JSON.parse(pieceSessionsKey) as string[]],
    }), [pieceSessionsKey, reportIds]);
    // The lead's own machine and the latest update each report sent it, read where the Work tab shows them.
    const leadSessionScope = React.useMemo<StorageSubscriptionScope>(() => {
        if (!enabled || !params.sessionId) return EMPTY_STORAGE_SCOPE;
        if (effectiveHomeKeys.length === 0) return { sessions: [params.sessionId] as const, sessionPending: [params.sessionId] as const };
        return {
            sessions: [params.sessionId] as const,
            sessionPending: [params.sessionId] as const,
            sessionListRowsByServerId: effectiveHomeKeys,
            sessionListIndexByServerId: effectiveHomeKeys,
            machineListByServerId: effectiveHomeKeys,
            machineListStatusByServerId: effectiveHomeKeys,
            ...(targetsActiveServer ? {} : { machines: EMPTY_SCOPE_KEYS }),
        };
    }, [effectiveHomeKeys, enabled, params.sessionId, targetsActiveServer]);
    const readLead = (state: ReturnType<ReturnType<typeof getStorage>["getState"]>) => enabled
        ? readSessionRelationRecord(state.sessions, params.sessionId, params.serverId, state.sessionListRowsByServerId) : undefined;
    const leadLocation = useStorage((state) => {
        const input = readLead(state);
        if (!input) return null;
        const display = readSessionPresentationInputDisplay(input);
        return getSessionWorkContextParts(display, display.serverId).locationLabel;
    }, leadSessionScope);
    // The status itself is selected, not the Session record it is read from: usage and other facts change that
    // record many times a turn, and this value feeds a context the whole Session page reads.
    const leadStatus = useStorage(useShallow((state) => {
        const input = readLead(state);
        if (!input) return null;
        const record = readSessionPresentationRecord(input);
        return resolveWorkStatusTone({ kind: 'session', facts: withPersonStop(input, readSessionWorkStatusFacts(record, Date.now(),
            readSessionPresentationInputSource({ record, baseSession: 'record' in input ? input.baseSession : undefined, serverId: params.serverId ?? undefined }),
            // A report kept for the lead's next turn is no message that waits for it.
            { hasPendingUserMessages: hasPendingUserMessagesFromSource(record,
                countNextTurnHostInputs((state.sessionPending[params.sessionId]?.messages ?? []).filter(message =>
                    isPendingOutboxProjectionVisible(message, params.accountScope)), record.ownerAccountId)) })),
        });
    }), leadSessionScope);
    const leadCanWrite = useStorage((state) => {
        const input = readLead(state);
        return input ? deriveTranscriptInteractionFromSession(readSessionPresentationRecord(input)).canSendMessages : false;
    }, leadSessionScope);
    const leadOwned = useStorage((state) => {
        const input = readLead(state);
        const record = input && readSessionPresentationRecord(input);
        return record ? isSessionAccessOwner(record.access, record.accessLevel) : false;
    }, leadSessionScope);
    const transcriptScope = React.useMemo<StorageSubscriptionScope>(
        () => (enabled && params.sessionId ? { sessions: [params.sessionId] as const, sessionMessages: [params.sessionId] as const } : EMPTY_STORAGE_SCOPE),
        [enabled, params.sessionId],
    );
    const nativeTasksRead = taskItems?.items.nativeTasksRead;
    // The loaded chat is searched once per list of its lines, never again while a line's text streams in.
    const readSavedWorkNotice = React.useMemo(() => {
        let searchedIds: readonly string[] | null = null;
        let found = false;
        return (messageIds: readonly string[], messagesById: Readonly<Record<string, Message>>): boolean => {
            if (searchedIds !== messageIds) {
                searchedIds = messageIds;
                found = hasSessionWorkEvent(messageIds, messagesById,
                    event => event.kind === 'saved_as_tasks' && event.accountId === operationAccountId);
            }
            return found;
        };
    }, [operationAccountId]);
    const [workerUpdates, transcriptLoaded, guestTranscriptLoaded, savedWorkNotice] = useStorage(useShallow((state) => {
        const transcript = enabled && params.sessionId
            ? readStoredSessionTranscriptForAddress(state, normalizeSessionAddress(params.serverId, params.sessionId)) : null;
        // The committed save notice is evidence of a saved job while the Task owner catches up.
        const hasSavedWorkNotice = !!nativeTasksRead && operationAccountId !== null && transcript !== null
            && readSavedWorkNotice(transcript.messageIdsOldestFirst, transcript.messagesById);
        return [transcript?.latestWorkerUpdates?.session,
            enabled && state.sessionMessages[params.sessionId]?.isLoaded === true, transcript?.isLoaded === true,
            hasSavedWorkNotice] as const;
    }), transcriptScope);
    const workerReports = useStorage(useShallow((state) => {
        const messages = workerUpdates && readStoredSessionTranscriptForAddress(state, normalizeSessionAddress(params.serverId, params.sessionId))?.messagesById;
        return messages ? Object.values(workerUpdates).map(update => messages[update.messageId]) : EMPTY_WORKER_REPORTS;
    }), transcriptScope);
    const lastWords = React.useMemo(() => new Map(workerReports.flatMap((message) => {
        if (message?.kind !== 'agent-event' || message.event.type !== 'worker-update') return [];
        const result = readWorkerResult(message.event.update);
        const text = result.format === 'plain' ? result.text : normalizeActivityPreviewText(result.text ?? '');
        return text ? [[message.event.update.workerId, text] as const] : [];
    })), [workerReports]);
    // Every Session this one names, for its header, cards and panels alike: who leads it, who it leads and who
    // reported to it. One read of their list names, whichever of those surfaces is open.
    const namedSessions = React.useMemo(() => enabled && effectiveServerId && params.sessionId
        ? [...new Set([...selectSessionAncestorIds(relations, params.sessionId), ...workSessionIds.ids, ...Object.keys(workerUpdates ?? {})])]
            .map(sessionId => ({ serverId: effectiveServerId, sessionId }))
        : [], [enabled, effectiveServerId, params.sessionId, relations, workSessionIds, workerUpdates]);
    const presentation = useLayoutPresentationSignal();
    const leadsSessions = useStorage((state) => {
        const input = readLead(state);
        return input !== undefined && readSessionLiveManagedSessionCountV1(readSessionPresentationInputRelations(input).managedSessions) > 0;
    }, leadSessionScope);
    const hasNamedSessions = namedSessions.length > 0;
    const getNamedSessionsDemandActive = React.useCallback(() => hasNamedSessions && presentation.get(), [hasNamedSessions, presentation]);
    const namedSessionsDemandActive = React.useSyncExternalStore(presentation.subscribe, getNamedSessionsDemandActive, getNamedSessionsDemandActive);
    useSessionContentDemand(namedSessions, { tag: 'sessionWork.namedSessions', hydrate: 'unsettled', contentDemand: 'list-display', active: namedSessionsDemandActive });
    const ownTriggerRunIds = React.useMemo(
        () => readOwnTriggerRunIds({ sessionId: params.sessionId, runs: managedRuns.runs }),
        [managedRuns.runs, params.sessionId],
    );

    const { reportSources, pieceSessionSources } = useWorkReportSessionSources({
        serverId: params.serverId, reportIds: workSessionIds.ids, reported: workSessionIds.reported,
        enabled, effectiveHomeKeys, targetsActiveServer,
        leadLocation, workerUpdates, lastWords, operationBinding,
    });
    const readFailureDiagnostic = useWorkReportFailureDiagnostics(reportSources, operationBinding, namedSessionsDemandActive);

    const { entries, readSubagentForEntry, subagents } = params.agentActivity;
    const refusedAccounts = React.useMemo(() => [
        ...readRefusedAccounts([...reportSources, ...pieceSessionSources], operationServerId),
        ...(leadOwned ? entries.flatMap(entry => entry.kind === 'execution_run' && entry.status === 'failed'
            ? readRefusedConnectedAccount(readSubagentForEntry(entry.id)?.executionRunFailure?.runtimeIssueV1, { serverId: operationServerId, sessionId: params.sessionId }) ?? [] : []) : []),
    ], [entries, leadOwned, operationServerId, params.sessionId, pieceSessionSources, readSubagentForEntry, reportSources]);
    const isAccountSignedInAgain = useConnectedAccountsSignedInAgain(operationBinding, refusedAccounts);
    // Resolve retained activity by Run id, including references older than the open list page.
    const transcriptRunIds = React.useMemo(() => entries.flatMap(entry =>
        entry.kind === 'workflow_run' && entry.runId ? [entry.runId] : [],
    ), [entries]);
    const transcriptRunWindow = useWorkflowRunWindow(exactWorkflowRunWindowId(transcriptRunIds), {
        enabled: enabled && targetsActiveServer && managedRuns.phase !== 'idle' && transcriptRunIds.length > 0,
        demandSignal: presentation,
        readMode: 'complete',
        includeFailureDetails: false,
    });
    const handedOverTranscriptRunIds = React.useMemo(() => new Set(transcriptRunWindow.rows.flatMap(({ id, summary }) =>
        summary?.resultRecipientSessionId && summary.resultRecipientSessionId !== params.sessionId ? [id] : [],
    )), [transcriptRunWindow.rows, params.sessionId]);
    const runMachineIds = React.useMemo(() => [...new Set([
        ...managedRuns.runs.flatMap(run => readWaitingRunMachineId(run) ?? []),
        ...subagents.flatMap(({ runRef }) => runRef?.resultOutstanding ? runRef.resultHostMachineId ?? [] : []),
    ])], [managedRuns.runs, subagents]);
    const machineSummaries = useMachinePresenceSummaries(effectiveServerId, runMachineIds, undefined, haveSameWaitFacts);
    const runMachines = React.useMemo(() => new Map(runMachineIds.flatMap((id, index) =>
        machineSummaries[index] ? [[id, machineSummaries[index]] as const] : [])), [runMachineIds, machineSummaries]);
    const managedRunSources = React.useMemo(() => toManagedRunSources(managedRuns, runMachines), [managedRuns, runMachines]);
    const previousProjection = React.useRef<Readonly<{
        sessionId: string; serverId: string | null; accountId: string | null; projection: WorkProjection;
    }> | null>(null);
    const projection = React.useMemo(() => {
        const captured = previousProjection.current;
        const previous = captured?.sessionId === params.sessionId && captured.serverId === operationServerId
            && captured.accountId === operationAccountId ? captured.projection : null;
        const next = projectWork({
            sessionId: params.sessionId,
            serverId: operationServerId,
            accountId: operationAccountId,
            workCapacity,
            actionOperations,
            describeOperationStatus,
            reportSessions: reportSources,
            pieceSessions: pieceSessionSources,
            readReportFailureDiagnostic: readFailureDiagnostic,
            isAccountSignedInAgain,
            agentEntries: entries,
            handedOverTranscriptRunIds,
            runMachines,
            readExecutionRunResult: (entryId) => readSubagentForEntry(entryId)?.runRef,
            readExecutionRunFailure: (entryId) => readSubagentForEntry(entryId)?.executionRunFailure,
            runStops: leadCanWrite
                ? new Map(subagents.flatMap(({ kind, runRef, capabilities }) => (
                    kind === 'execution_run' && runRef && capabilities.canStop
                        ? [[runRef.runId, runRef.intent === 'side_question' ? { sideQuestion: true as const } : {}] as const]
                        : []
                )))
                : undefined,
            canSendAgentMessages: leadCanWrite,
            readAgentTakesMessages: (entryId) => readSubagentForEntry(entryId)?.capabilities.canSend,
            pieceSources,
            savedTaskPiecesRead: savedWorkNotice || previous?.pieces.some(piece => piece.ref.kind === 'task')
                ? nativeTasksRead : undefined,
            workflowHeadlineRuns: workflowActivity.activeRuns,
            managedRuns: managedRunSources,
            ownTriggerRunIds,
            describeAgentStatus,
            describeProgress,
            describeReportsTo,
        }, previous);
        previousProjection.current = { sessionId: params.sessionId, serverId: operationServerId, accountId: operationAccountId, projection: next };
        return next;
    }, [actionOperations, entries, handedOverTranscriptRunIds, isAccountSignedInAgain, leadCanWrite, managedRunSources, operationAccountId, operationServerId, ownTriggerRunIds, params.sessionId, pieceSources, pieceSessionSources, readFailureDiagnostic, readSubagentForEntry, reportSources, runMachines, savedWorkNotice, subagents, nativeTasksRead, workCapacity, workflowActivity.activeRuns]);

    const lifetime = useActiveServerAccountScopeLifetime(enabled);
    const readWork = useEventCallback(() => ({
        projection,
        managedRuns,
        transcriptLoaded: getStorage().getState().sessionMessages[params.sessionId]?.isLoaded ?? false,
    }));
    const readGuestWork = useEventCallback((serverId: string) => {
        const state = getStorage().getState();
        const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId);
        const nowMs = Date.now();
        const reportSessions = reportIds.flatMap(sessionId => {
            const row = rows?.[sessionId];
            if (row?.id !== sessionId || row.access?.capabilities.readTranscript !== true
                || (row.serverId && !areServerProfileIdentifiersEquivalent(row.serverId, serverId))) return [];
            return [toGuestWorkReportSessionSource(row, serverId, params.sessionId, nowMs)];
        });
        return {
            projection: projectWork({
                sessionId: params.sessionId,
                reportSessions,
                agentEntries: [],
                workflowHeadlineRuns: [],
                managedRuns: [],
                ownTriggerRunIds: NO_WORK_TRIGGER_RUNS,
                describeAgentStatus,
                describeProgress,
            }),
            managedRuns: IDLE_SESSION_MANAGED_WORKFLOW_RUNS,
            transcriptLoaded: readStoredSessionTranscriptForAddress(state, normalizeSessionAddress(serverId, params.sessionId))?.isLoaded ?? false,
        };
    });
    const listeners = React.useMemo(() => new Set<() => void>(), [lifetime, operationBinding, params.sessionId]);
    React.useLayoutEffect(() => {
        for (const listener of listeners) listener();
    }, [guestTranscriptLoaded, listeners, managedRuns.phase, managedRuns.refreshFailed, projection, reportIds, transcriptLoaded]);
    React.useLayoutEffect(() => {
        if (!operationBinding?.isCurrent() || !lifetime?.isCurrent()
            || !areServerAccountScopesEqual(operationBinding.scope, lifetime.scope)) return;
        const unregister = registerMountedWorkReadOwner({
            scope: operationBinding.scope, sessionId: params.sessionId, fallback: params.fallback,
            isCurrent: () => operationBinding.isCurrent() && lifetime.isCurrent(),
            read: readWork,
            readGuest: () => readGuestWork(operationBinding.scope.serverId),
            subscribe: (listener, audience) => {
                listeners.add(listener);
                const stopRows = audience === 'guest' ? getStorage().subscribe((current, previous) => {
                    const serverId = operationBinding.scope.serverId;
                    if (current.sessionListRowsByServerId !== previous.sessionListRowsByServerId
                        && readSessionListRowsForServerId(current.sessionListRowsByServerId, serverId)
                            !== readSessionListRowsForServerId(previous.sessionListRowsByServerId, serverId)) listener();
                }) : undefined;
                return () => { listeners.delete(listener); stopRows?.(); };
            },
        });
        return () => {
            unregister();
            for (const listener of listeners) listener();
            listeners.clear();
        };
    }, [lifetime, listeners, operationBinding, params.fallback, params.sessionId, readGuestWork, readWork]);

    return React.useMemo(() => ({
        sessionId: params.sessionId,
        serverId: params.serverId,
        operationBinding,
        workflowActivity,
        managedRuns,
        agentActivity: params.agentActivity,
        recordingPrivacyWithheld,
        workLimit: workCapacity?.limit ?? null,
        reportIds,
        leadsSessions,
        runningWorkCount: params.runningWorkCount,
        leadStatus,
        taskItems,
        projection,
    }), [leadStatus, managedRuns, operationBinding, params.agentActivity, params.runningWorkCount, params.serverId, params.sessionId, projection, recordingPrivacyWithheld, reportIds, leadsSessions, taskItems, workCapacity, workflowActivity]);
}

/**
 * The closed summary, value-stable: a new projection with the same counts keeps the previous object,
 * so the header it feeds keeps its identity across unrelated updates.
 */
export function useStableWorkSummary(summary: WorkSummary | null | undefined): WorkSummary {
    const next = summary ?? EMPTY_WORK_SUMMARY;
    const ref = React.useRef<WorkSummary>(next);
    if (!areWorkSummariesEqual(ref.current, next)) ref.current = next;
    return ref.current;
}

/** What a Session body reads before its Work sources exist (no Session, or outside a host). */
export const EMPTY_SESSION_WORKFLOW_ACTIVITY: SessionWorkflowActivityState = Object.freeze({
    headline: null,
    activeRuns: Object.freeze([]),
    runDetailById: new Map(),
    loadedRunsById: new Map(),
});

export const IDLE_SESSION_MANAGED_WORKFLOW_RUNS: SessionManagedWorkflowRunsState = Object.freeze({
    phase: 'idle',
    runs: Object.freeze([]),
    attentionRunIds: new Set<string>(),
    refreshFailed: false,
    retry: () => {},
});
