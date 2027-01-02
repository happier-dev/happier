import { isTerminalAgentActivityStatus } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityStatusV1';
import { readSessionWorkStateGroupV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { SessionAwarenessOriginV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { isSessionTaskItemV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import type { SessionWorkflowRunHeadlineV1 } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowActivityHeadlineV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ExecutionRunError, ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionConnectedAccount } from '@/components/sessions/transcript/events/ConnectedAccountReconnect';
import { shallow } from 'zustand/shallow';
import type { SessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';

import {
    isTerminalWorkflowRunState,
    isWorkStatusNeedsYou,
    resolveWorkStatusTone,
    type WorkStatusBucket,
    type WorkStatusPresentation,
} from '@/components/work/status/resolveWorkStatusTone';
import { withOutstandingReports, type SessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { readWorkflowRunWorkStatusFacts, type WorkflowRunWorkStatusSummary } from '@/components/work/status/workflowWorkStatusFacts';
import { resolveWorkflowRunParentSessionId } from '@/sync/domains/session/listing/nestSessionListReports';
import type { AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { readActionOperationStartedSessionId, type ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { actionOperationAddressKey } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { resolveActionOperationObservation } from '@/sync/domains/actionOperations/actionOperationStore';
import { describeExecutionRunIntent } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { canRequestActionOperationStop } from '@/components/inbox/actionOperations/actionOperationPresentation';
import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import { t } from '@/text';
import { readWorkItemGroupInput } from './workBoardProjection';
import { readSessionWorkflowStepRunId } from './readSessionWorkflowStepRunId';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { readWorkExecutionRunFailure, readWorkSessionFailure, readWorkSessionWait, readWorkWorkflowRunFailure, readWorkWorkflowRunWait, type WorkFailureCause } from './workFailureCause';
import { projectFolderPieces, projectWorkPieces, readWorkSessionKey, SESSION_WORK_KEY_PREFIX, type WorkPieceProjection, type WorkPieceSource } from './workPieces';
import type { WorkStopAddress, WorkStopResource, WorkStopScope } from './selectedWorkStop';
import type { WorkChangeAddress } from './selectedWorkChanges';
import type { readAgentSessionStopScope } from '@/agents/backendCatalog/currentAgentCapabilities';

/**
 * The one Work projection of a Session (ORC R-09, §3.8): every unit of work the Session leads, read from
 * its sources and counted once.
 *
 * - **Sessions** — the `manager` subtree, from the Session rows the store already holds.
 * - **Agent activity** (`useSessionAgentActivity`) — background runs, in-session agents and the
 *   workflow runs an agent reported.
 * - **Workflow activity** (`useSessionWorkflowActivity`) — the live progress of in-session workflow runs.
 * - **Managed workflow runs** (`useSessionManagedWorkflowRuns`) — Runs whose results report to this Session, with the
 *   server's attention predicate.
 * - **Action operations** — admitted Project commands for this exact Home, Account and Session,
 *   whether or not their output terminal exists yet. A represented workflow keeps its command leaves.
 *
 * The same workflow run reaches this projection through up to three sources; it is one item, keyed by
 * its run id, and the managed run (server truth) wins its state. The Session's own trigger runs are not
 * work it delegated: they belong to the Triggers slot and never reach an item or a count.
 *
 * Classification is not decided here. Sessions, workflow runs and agent activity (in its own
 * vocabulary: `waiting` is a person blocking, in-progress is working) are all read through INT I3's
 * `resolveWorkStatusTone`. The header strip, the Work tab and the "never Finished" rule all
 * read `summary`, so they cannot disagree about how much is outstanding.
 */

export type WorkBucket = WorkStatusBucket;
export type WorkStatus = WorkStatusPresentation;

export type WorkWorkflowCapacityRetry = Readonly<{
    runId: string;
    requested: number | null;
    confirmed: number;
    serverId: string;
    accountId: string;
}>;

export type WorkWorkflowPause = Readonly<{
    action: 'pause' | 'resume';
    runId: string;
    expectedRevision: number;
    /** Observed live work. A boundary pause holds further starts while these workers can continue. */
    workingWithinCount: number;
    workingBesideCount: number;
}>;

/**
 * Unknown or stale source content is never evidence that this Session started nothing.
 *
 * While the first managed-run read is in flight, Working holds its place only when the list has
 * nothing else to show: that is the one case where an absent section would read as "nothing is going".
 * Beside rows the pane already knows (the Sessions under the lead), a placeholder for a section that
 * may not exist would only collapse later and pull those rows up under the person's eye.
 */
export function resolveWorkReadPresentation(input: Readonly<{
    projection: WorkProjection | null;
    managedRuns: Readonly<{ phase: 'idle' | 'loading' | 'loaded' | 'failed'; refreshFailed: boolean }> | null;
    transcriptLoaded: boolean;
    /** The archived reports this Session led are still being read: an archived child counts as work it did. */
    archivedLoading?: boolean;
}>) {
    const managedLoading = input.managedRuns?.phase === 'loading';
    const archivedLoading = input.archivedLoading === true;
    const managedUnavailable = input.managedRuns?.phase === 'failed';
    const itemCount = input.projection ? input.projection.sessions.length + input.projection.workflows.length
        + input.projection.backgroundRuns.length + input.projection.agents.length + input.projection.projectCommands.length : 0;
    return {
        nothingYet: input.projection !== null && input.transcriptLoaded && itemCount === 0
            && !managedLoading && !archivedLoading && !input.projection.savedTaskPiecesRead && !managedUnavailable && !input.managedRuns?.refreshFailed,
        holdWorkingPlace: (managedLoading || archivedLoading) && itemCount === 0,
        managedUnavailable,
    };
}

/**
 * Which pane notices say why work cannot go on here, one message per state (lab `convo-ST`): an
 * unreachable machine is said once, by the pane's offline notice, so the "starting agents needs this
 * machine online" line is not stacked under it. Any other reason agents cannot start keeps its own
 * line. With nothing started, the empty state explains instead of either line.
 */
export function resolveWorkMachineNotices(input: Readonly<{
    machineReachability: SessionMachineReachability;
    nothingYet: boolean;
    unavailableReason: string | null;
    /** The first read of the workflow runs failed and nothing was retained to show. */
    managedUnavailable: boolean;
    managedStale?: boolean;
}>): Readonly<{ offline: boolean; unavailable: boolean; runsUnavailable: boolean; runsStale: boolean }> {
    // Unknown presence denies execution, but does not establish that this Machine is offline.
    const offline = input.machineReachability === 'unreachable' && !input.nothingYet;
    return {
        offline,
        unavailable: input.unavailableReason !== null && !input.nothingYet
            && !((offline || input.machineReachability === 'unknown') && input.unavailableReason === 'machineOffline'),
        // The offline line already says why runs cannot be read, and its one Retry asks again.
        runsUnavailable: input.managedUnavailable && !offline,
        runsStale: input.managedStale === true && !offline,
    };
}

/**
 * Where each title's distinguishing end starts, for a list whose rows may truncate (DESIGN.md: never
 * truncate what tells Sessions apart). Sibling work is often named from one stem ("… child A",
 * "… child B"), and an end ellipsis would cut exactly the part that differs. For a title that shares
 * its first words with another in the list, the result is the index of the last shared word before the
 * first difference, so the row can keep "child A" whole and let the shared start give way. A title
 * whose difference already sits in its first two words, or that has none, is `null`: it truncates at
 * the end as usual.
 */
function sharedPrefixLength(left: string, right: string): number {
    const limit = Math.min(left.length, right.length);
    let length = 0;
    while (length < limit && left.charCodeAt(length) === right.charCodeAt(length)) length += 1;
    return length;
}

export function resolveWorkTitleTailStarts(titles: readonly string[]): readonly (number | null)[] {
    const count = titles.length;
    if (count === 0) return [];
    if (count === 1) return [null];
    const entries = new Array<{ title: string; index: number }>(count);
    for (let index = 0; index < count; index += 1) {
        entries[index] = { title: titles[index]!, index };
    }
    entries.sort((left, right) => (left.title < right.title ? -1 : left.title > right.title ? 1 : 0));

    const result = new Array<number | null>(count);
    let prevShared = 0;
    for (let sortedIndex = 0; sortedIndex < count; sortedIndex += 1) {
        const { title, index } = entries[sortedIndex]!;
        const nextShared = sortedIndex + 1 < count
            ? sharedPrefixLength(title, entries[sortedIndex + 1]!.title)
            : 0;
        const shared = prevShared > nextShared ? prevShared : nextShared;
        prevShared = nextShared;
        if (shared === 0 || shared >= title.length) {
            result[index] = null;
            continue;
        }
        // The word that differs, then one shared word before it for context.
        const differingWordStart = title.lastIndexOf(' ', shared) + 1;
        if (differingWordStart < 2) {
            result[index] = null;
            continue;
        }
        const tailStart = title.lastIndexOf(' ', differingWordStart - 2) + 1;
        result[index] = tailStart > 0 ? tailStart : null;
    }
    return result;
}

export type WorkItemKind = 'session' | 'workflow_run' | 'background_run' | 'agent' | 'project_command';

/** Where a row leads. The peek (details pane) or the phone push resolves each target. */
export type WorkOpenTarget =
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'workflow_run'; runId: string }>
    | Readonly<{ kind: 'action_operation'; serverId: string; operationId: string }>
    | Readonly<{ kind: 'agent_activity'; entryId: string; subagentId: string | null; runId: string | null; parentRunId?: string }>;

type WorkResultHandover = Readonly<{
    recipientSessionId: string;
    reachable: boolean;
    machineName?: string | null;
}>;

export type WorkItem = Readonly<{
    resultHandover?: WorkResultHandover;
    /** Stable across refreshes; an operation key includes its exact Home as well as operation id. */
    key: string;
    kind: WorkItemKind;
    title: string;
    /** Nobody gave it a name: its title is its folder or a general word. */
    unnamed?: true;
    /** The Agent whose mark the row carries, when known. */
    agentId: string | null;
    /** Quiet secondary facts in reading order (what it is doing, "reports to …", "7 of 12"; a machine only when it differs from the lead's). */
    facts: readonly string[];
    /** Of `facts`, the computer it runs on, when that is not the lead's. */
    place?: string;
    /** The computer a Session runs on, when it says one. */
    machineId?: string;
    /** The one fact that says what a waiting Session waits for ("Waits for your answer"). */
    asks?: string;
    /** What it does now or said last, without where it runs and whom it reports to. */
    doing?: string;
    managedWorkflowState?: WorkflowRunSummaryV1['state'];
    workflowOriginSessionId?: string;
    workflowStepRunId?: string;
    workflowStepProgress?: NonNullable<WorkflowRunSummaryV1['stepProgress']>;
    /** Observations for Timeline, independent of present-day reporting and last activity. */
    timelineStarterKey?: string;
    timelineStartedAtMs?: number | null;
    /** Absent before an observed end. Null means the end has no known time. */
    timelineEndedAtMs?: number | null;
    timelineReturn?: Readonly<{ atMs: number; recipientKey: string }>;
    /** Session reporting edge before archived intermediates are elided for display. */
    managerSessionId?: string;
    /** An independent folder member can act only on its own Session. */
    folderSession?: Readonly<{ canSend: boolean; canStop: boolean; canArchive: boolean }>;
    /** A Session started by a Run moves with that Run. */
    startedByRun?: true;
    /** When the work last moved, for the quiet time a settled Recent row ends with; absent when no source dates it. */
    atMs?: number | null;
    personExplicitStopAtMs?: number;
    /** When the owner recorded the delivered outcome or settlement, when known. */
    outcomeAtMs?: number | null;
    /** The provider's recovery for this Session's interruption. */
    usageLimit?: SessionWorkStatusFacts['usageLimit'];
    /** Why it failed, or what it waits for. */
    cause?: WorkFailureCause;
    /** Its computer went off while it worked. */
    stalled?: true;
    /** The nearest visible item this belongs under (archived Session intermediates are presented separately). */
    parentKey: string | null;
    /** Visible report depth: 0 under the lead, 1 under another visible report, … */
    level: number;
    status: WorkStatus;
    /** Its latest turn completed and none of its own reports still works; read or unread. */
    settled?: true;
    /** Workflow progress, when a source reported one. */
    progress: Readonly<{ completed: number; total: number }> | null;
    steps?: Readonly<{ done: number; total: number; now: string }>;
    takesMessages?: false;
    /** At work, and gave no word since then. */
    quietSinceMs?: number;
    open: WorkOpenTarget;
    /** Actual admitted operation, including output association before and after settlement. */
    operation?: ActionOperationProjection;
    /** A represented Workflow owns its command leaves; they add no top-level Work count. */
    projectCommands?: readonly WorkItem[];
    /** Managed boundary control and its observed scope, when the caller can use it. */
    workflowPause?: WorkWorkflowPause;
    workflowCapacityRetry?: WorkWorkflowCapacityRetry;
    stopAddress?: WorkStopAddress;
    stopScope?: WorkStopScope;
    changeAddress?: WorkChangeAddress;
}>;

/**
 * Settled work nobody needs to act on ends its row with when it last moved instead of an "Unread" or
 * "Ready" word (lab `convo-W8full`: Recent reads 18m, 12m); trouble and states with their own meaning
 * (Offline, Stopped, Mentioned you) keep their word. The Work list draws that time and the Work map
 * leaves such a node without a state word, so the two never disagree about what is still going.
 */
const QUIET_TIME_STATES: ReadonlySet<string> = new Set(['unread', 'finished_unseen', 'ready', 'waiting']);

export function endsWithQuietTime(item: Pick<WorkItem, 'atMs' | 'status'>): boolean {
    return typeof item.atMs === 'number' && QUIET_TIME_STATES.has(item.status.state)
        && (item.status.bucket === 'finished' || item.status.bucket === 'idle') && item.status.tone === 'neutral';
}


/**
 * The narrow summary every closed surface reads (header strip, tab badge, "never Finished").
 *
 * `outstanding` is everything not settled, once each: working, waiting on a person, or stalled.
 */
export type WorkSummary = Readonly<{
    ready?: Readonly<{ done: number; total: number }>;
    outstanding: number;
    needsYou: number;
    /** Of `needsYou`, those that wait for the answer to a question. */
    questions?: number;
    stalled: number;
    sessions: number;
    runs: number;
}>;

/** Outstanding includes waiting and stalled work; neither belongs to the working bucket. */
export function readWorkWorkingCount(summary: WorkSummary): number {
    return Math.max(0, summary.outstanding - summary.needsYou - summary.stalled);
}

/** Compact Work chrome reads this summary, independently of direct Session-report projections. */
export function readWorkSummaryPresentation(summary: WorkSummary): Readonly<{ bucket: WorkBucket; count: number }> {
    if (summary.needsYou > 0) return { bucket: 'needs_you', count: summary.needsYou };
    const working = readWorkWorkingCount(summary);
    if (working > 0) return { bucket: 'working', count: working };
    if (summary.stalled > 0) return { bucket: 'offline', count: summary.stalled };
    return { bucket: 'idle', count: 0 };
}

export type WorkProjection = WorkPieceProjection & Readonly<{
    savedTaskPiecesRead?: 'loading' | 'failed';
    sessions: readonly WorkItem[];
    workflows: readonly WorkItem[];
    backgroundRuns: readonly WorkItem[];
    /** In-session agents (Task subagents, teammates): work the Session runs inside itself. */
    agents: readonly WorkItem[];
    /** Sessions named on saved pieces that are outside the lead's report tree. */
    pieceWorkers?: readonly WorkItem[];
    projectCommands: readonly WorkItem[];
    /**
     * The Sessions this Session once led that were archived: kept apart from live work and out of every
     * count, so "Nothing started" is only said when nothing ever was, and the person can bring one back.
     */
    archivedSessions: readonly WorkItem[];
    summary: WorkSummary;
}>;

/** A Session in the store, reduced to what the projection reads. */
export { readWorkSessionKey };
export const readWorkSessionId = (key: string): string | undefined =>
    key.startsWith(SESSION_WORK_KEY_PREFIX) ? key.slice(SESSION_WORK_KEY_PREFIX.length) : undefined;

export type WorkReportSessionSource = Readonly<{
    sessionId: string;
    /** The reader's own Session: the accounts its record names are theirs too. */
    owned?: true;
    personExplicitStopAtMs?: number;
    origin?: SessionAwarenessOriginV1;
    /** The Session it reports to (`manager.sessionId`), or null for a root. */
    managerSessionId: string | null;
    title: string;
    /** The title is its folder or a general word, not a name somebody gave it. */
    unnamed?: true;
    agentId: string | null;
    /** Where it runs, only when that differs from the lead's machine. */
    facts: readonly string[];
    machineId?: string | null;
    /** That computer as a sentence names it; absent for whoever may not read it. */
    machineName?: string | null;
    /** What it is doing now, in the row's own words (the request it waits on, or its latest update headline). */
    activity?: string | null;
    /** The recorded birth of this Session, where available. */
    createdAt?: number;
    /** Its last meaningful activity. */
    atMs?: number | null;
    /** Since when nothing came from it, once its own computer said so and nothing came after that. */
    quietSinceMs?: number;
    /** Awareness, state word and "settled", from the one Session facts owner (`readSessionWorkStatusFacts`). */
    statusFacts: SessionWorkStatusFacts;
    failureIssue?: SessionRuntimeIssueV1;
    /** The usage limit it stands at. */
    limitIssue?: SessionRuntimeIssueV1;
    failureDiagnosticLocalId?: string;
    /** Offline with a turn in flight (`readSessionWorkStalled`); never inferred from the bucket. */
    stalled: boolean;
    archived: boolean;
    canStop?: boolean;
    canSend?: boolean;
    canArchive?: boolean;
    stopEffects?: NonNullable<ReturnType<typeof readAgentSessionStopScope>>;
}>;

export type WorkManagedRunSource = Readonly<{
    run: WorkflowRunWorkStatusSummary & Partial<Pick<WorkflowRunSummaryV1, 'machineId' | 'where'>> & Pick<WorkflowRunSummaryV1, 'id'>
        & Partial<Pick<WorkflowRunSummaryV1, 'revision' | 'availability' | 'origin' | 'startedBy' | 'createdAt' | 'finishedAt' | 'stepProgress'
            | 'resultRecipientSessionId' | 'resultOutstanding' | 'resultFollowsRun'>>;
    canEdit?: boolean;
    title: string;
    /** The run's state word (`describeWorkflowRunState`). */
    word: string;
    /** Its computer, for whoever may read it: what a waiting Run waits for. */
    machineName?: string | null;
    /** Absent means unknown, not offline. */
    machineReachable?: boolean;
    /** When the run last changed, as the row says it ("10:42"); a Work row never runs a clock of its own. */
    time?: string;
}>;

export type WorkProjectionInput = Readonly<{
    /** A folder supplies its admitted members directly and has no lead Session. */
    sessionId: string | null;
    /** The Task, Workflow and lead sources already authorized for this Session. */
    pieceSources?: readonly WorkPieceSource[];
    /** The Session is known to have a saved job whose Task read is pending or failed. */
    savedTaskPiecesRead?: WorkProjection['savedTaskPiecesRead'];
    /** Exact captured Home and its authenticated Account; absent evidence admits no operation rows. */
    serverId?: string | null;
    accountId?: string | null;
    actionOperations?: readonly ActionOperationProjection[];
    describeOperationStatus?: (operation: ActionOperationProjection) => string;
    reportSessions: readonly WorkReportSessionSource[];
    pieceSessions?: readonly WorkReportSessionSource[];
    readReportFailureDiagnostic?: (source: WorkReportSessionSource) => SessionRuntimeIssueV1 | undefined;
    /** Whether a connected account that stopped work is usable again (`useConnectedAccountsSignedInAgain`). */
    isAccountSignedInAgain?: (account: SessionConnectedAccount) => boolean;
    runStops?: ReadonlyMap<string, Readonly<{ sideQuestion?: true }>>;
    canSendAgentMessages?: boolean;
    agentEntries: readonly AgentActivityEntry[];
    handedOverTranscriptRunIds?: ReadonlySet<string>;
    readExecutionRunResult?: (entryId: string) => Pick<ExecutionRunPublicState,
        'resultRecipientSessionId' | 'resultOutstanding' | 'resultReturnedAt' | 'resultHostMachineId'> & Readonly<{ intent?: string | null }> | undefined;
    runMachines?: ReadonlyMap<string, Pick<MachinePresenceSummary, 'name' | 'reachability'>>;
    readExecutionRunFailure?: (entryId: string) => ExecutionRunError | undefined;
    readAgentTakesMessages?: (entryId: string) => boolean | undefined;
    workflowHeadlineRuns: readonly SessionWorkflowRunHeadlineV1[];
    managedRuns: readonly WorkManagedRunSource[];
    workCapacity?: SessionWorkCapacityV1 | null;
    /** The Session's own trigger runs (FIN's Triggers section owns them). */
    ownTriggerRunIds: ReadonlySet<string>;
    /** The word for each agent-activity status (the agent presenter's label). */
    describeAgentStatus: (entry: AgentActivityEntry) => string;
    /** "reports to <lead>": a report nested under another visible report says which. */
    describeReportsTo?: (lead: string) => string;
    /** Workflow progress copy ("7 of 12"). */
    describeProgress: (progress: Readonly<{ completed: number; total: number }>) => string;
}>;

const EMPTY_ITEMS: readonly WorkItem[] = Object.freeze([]);

export const EMPTY_WORK_SUMMARY: WorkSummary = Object.freeze({
    outstanding: 0,
    needsYou: 0,
    stalled: 0,
    sessions: 0,
    runs: 0,
});

function normalizeId(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}

function classifyAgentActivity(entry: AgentActivityEntry, word: string): WorkStatus {
    return resolveWorkStatusTone({ kind: 'agent_activity', facts: { status: entry.status, isActive: entry.isActive, word } });
}

function classifyManagedRun(source: WorkManagedRunSource): WorkStatus {
    return resolveWorkStatusTone({
        kind: 'workflow_run',
        facts: readWorkflowRunWorkStatusFacts(source.run, { word: source.word }),
    });
}

function isOutstanding(bucket: WorkBucket): boolean {
    return bucket === 'working' || bucket === 'needs_you' || bucket === 'offline';
}

/**
 * A report Session is outstanding while it works, needs the person, or is stalled (the owner's fact).
 * An offline lead that only waits on its own reports is not settled, but it is not extra work either:
 * its reports are counted themselves.
 */
function isOutstandingSession(bucket: WorkBucket, stalled: boolean): boolean {
    return bucket === 'working' || bucket === 'needs_you' || stalled;
}

/**
 * The `manager` subtree in depth-first order, each Session under its lead, siblings in source order.
 *
 * Depth is walked from the root, never read from a Session: a cycle the store transiently holds (an
 * edge seen before its reparent landed) cannot loop, because every Session is visited once. A report's
 * own reports are classified first, so a report whose subtree still has work going is never finished
 * (R-10): this projection counts that subtree and hands the count to the Session facts owner.
 */
function createWorkStopAddress(input: WorkProjectionInput, key: string, resource: WorkStopResource): WorkStopAddress | undefined {
    if (!input.sessionId || !input.serverId || !input.accountId) return undefined;
    return {
        leadSessionId: input.sessionId,
        target: { key, serverId: input.serverId, expectedAccountId: input.accountId, ...resource },
    };
}

function createWorkChangeAddress(input: WorkProjectionInput, sessionId: string, runId?: string): WorkChangeAddress | undefined {
    if (!input.sessionId || !input.serverId || !input.accountId) return undefined;
    return {
        leadSessionId: input.sessionId,
        expectedAccountId: input.accountId,
        target: { serverId: input.serverId, sessionId, ...(runId === undefined ? {} : { runId }) },
    };
}

/** The step of its own list a Session is at, while it works. */
export function readSessionWorkSteps({ statusFacts }: Pick<WorkReportSessionSource, 'statusFacts'>): WorkItem['steps'] {
    const { currentWork, taskProgress } = statusFacts.awareness;
    return !statusFacts.settled && taskProgress && currentWork?.kind
        && currentWork.status === 'active' && isSessionTaskItemV1({ kind: currentWork.kind })
        ? { ...taskProgress, now: currentWork.title } : undefined;
}

function projectSessionWorkItem(
    input: WorkProjectionInput,
    source: WorkReportSessionSource,
    statusFacts: SessionWorkStatusFacts,
    facts: readonly string[],
    parentKey: string | null,
    level: number,
): WorkItem {
    const key = readWorkSessionKey(source.sessionId);
    const reportedStatus = resolveWorkStatusTone({ kind: 'session', facts: statusFacts });
    const usageLimit = source.statusFacts.usageLimit;
    const steps = readSessionWorkSteps(source);
    const status: WorkStatus = reportedStatus.state !== 'usage_limited' || usageLimit?.state !== 'waiting' ? reportedStatus : {
        state: 'waiting', bucket: 'working', tone: 'neutral', attentionType: null,
        word: t('session.usageLimitRecovery.status.waitingForQuotaReset'),
    };
    const workflowStepRunId = readSessionWorkflowStepRunId(source);
    const cause = source.failureIssue
        ? readWorkSessionFailure(source.failureIssue, input.readReportFailureDiagnostic?.(source), { machineId: source.machineId, serverId: input.serverId, sessionId: source.sessionId, isAccountSignedInAgain: input.isAccountSignedInAgain })
        : readWorkSessionWait(source, key, status, input.serverId);
    return {
        key,
        kind: 'session',
        title: source.title,
        ...(source.unnamed ? { unnamed: true } : {}),
        agentId: source.agentId,
        facts,
        ...(source.activity && (status.attentionType === 'decision' || status.attentionType === 'approval') ? { asks: source.activity } : {}),
        ...(source.activity ? { doing: source.activity } : {}),
        ...(source.facts[0] ? { place: source.facts[0] } : {}),
        ...(workflowStepRunId ? { workflowStepRunId } : {}),
        ...(source.origin?.kind === 'execution_run' || source.origin?.kind === 'run_step' ? { startedByRun: true } : {}),
        ...(source.machineId ? { machineId: source.machineId } : {}),
        timelineStartedAtMs: source.createdAt,
        atMs: source.atMs ?? null,
        personExplicitStopAtMs: source.personExplicitStopAtMs,
        ...(usageLimit ? { usageLimit } : {}),
        ...(cause ? { cause } : {}),
        ...(source.stalled ? { stalled: true } : {}),
        ...(steps ? { steps } : {}),
        ...(source.quietSinceMs !== undefined && status.bucket === 'working' ? { quietSinceMs: source.quietSinceMs } : {}),
        parentKey,
        level,
        status: cause?.standing ?? status,
        ...(statusFacts.settled ? { settled: true } : {}),
        progress: null,
        open: { kind: 'session', sessionId: source.sessionId },
    };
}

function projectReportSessions(
    input: WorkProjectionInput,
    runsByStarterSession: ReadonlyMap<string, number>,
    recordWorking: (runId: string | null) => void,
): Readonly<{
    items: readonly WorkItem[]; archived: readonly WorkItem[]; stalledKeys: ReadonlySet<string>;
}> {
    const childrenByLead = new Map<string | null, WorkReportSessionSource[]>();
    const archived: WorkItem[] = [];
    for (const source of input.reportSessions) {
        const lead = input.sessionId === null ? null : normalizeId(source.managerSessionId);
        if (input.sessionId !== null && (!lead || source.sessionId === input.sessionId)) continue;
        const siblings = childrenByLead.get(lead);
        if (siblings) siblings.push(source);
        else childrenByLead.set(lead, [source]);
    }
    const items: WorkItem[] = [];
    const stalledKeys = new Set<string>();
    const visited = new Set<string>(input.sessionId === null ? [] : [input.sessionId]);
    const titleBySessionId = new Map(input.reportSessions.map((source) => [source.sessionId, source.title]));
    // Rows state what the report is doing; the lead's own reports need no "reports to" (every row here does).
    const readFacts = (source: WorkReportSessionSource, parentSessionId: string | null): readonly string[] => {
        const leadTitle = parentSessionId && parentSessionId !== input.sessionId ? titleBySessionId.get(parentSessionId) : undefined;
        return [
            ...(source.activity ? [source.activity] : []),
            ...(leadTitle && input.describeReportsTo ? [input.describeReportsTo(leadTitle)] : []),
            ...source.facts,
        ];
    };
    /** Places the reports of `managerSessionId` and returns the visible subtree counts. */
    const walk = (managerSessionId: string | null, parentKey: string | null, level: number): Readonly<{
        outstanding: number; sessions: number; runs: number;
    }> => {
        let outstanding = 0;
        let sessions = 0;
        let runs = managerSessionId === null ? 0 : runsByStarterSession.get(managerSessionId) ?? 0;
        for (const source of childrenByLead.get(managerSessionId) ?? []) {
            if (visited.has(source.sessionId)) continue;
            visited.add(source.sessionId);
            if (source.archived) {
                if (managerSessionId === null) continue;
                if (managerSessionId === input.sessionId) archived.push(archivedWorkItem(source));
                // Archived presentation does not sever manager ancestry. Live descendants keep
                // their nearest visible lead and contribute to that lead's outstanding work.
                const subtree = walk(source.sessionId, parentKey, level);
                outstanding += subtree.outstanding;
                sessions += subtree.sessions;
                runs += subtree.runs;
                continue;
            }
            const key = readWorkSessionKey(source.sessionId);
            const currentLead = managerSessionId ?? normalizeId(source.managerSessionId);
            const stopAddress = source.canStop ? createWorkStopAddress(input, key, {
                kind: 'session', sessionId: source.sessionId,
            }) : undefined;
            const slot = items.length;
            const changeAddress = createWorkChangeAddress(input, source.sessionId);
            const subtree = walk(source.sessionId, key, level + 1);
            const statusFacts = withOutstandingReports(source.statusFacts, subtree.outstanding);
            const item = projectSessionWorkItem(input, source, statusFacts,
                readFacts(source, parentKey ? readWorkSessionId(parentKey) ?? null : null), parentKey, level);
            const { status } = item;
            if (status.state === 'thinking' || status.state === 'background_active') {
                recordWorking(readSessionWorkflowStepRunId(source));
            }
            // The report goes before its own reports, which the walk above already placed.
            items.splice(slot, 0, {
                ...item,
                ...(currentLead ? { managerSessionId: currentLead } : {}),
                ...(managerSessionId === null ? { folderSession: { canSend: source.canSend === true, canStop: source.canStop === true, canArchive: source.canArchive === true } } : {}),
                ...(changeAddress ? { changeAddress } : {}),
                ...(stopAddress ? { stopAddress, stopScope: {
                    smallHelpers: { effect: source.stopEffects?.smallHelpers ?? 'unknown' },
                    backgroundCommands: { effect: source.stopEffects?.backgroundCommands ?? 'unknown' },
                    sessionsBelow: subtree.sessions,
                    runsBelow: subtree.runs,
                } } : {}),
            });
            if (source.stalled) stalledKeys.add(key);
            outstanding += subtree.outstanding + (isOutstandingSession(status.bucket, source.stalled) ? 1 : 0);
            sessions += subtree.sessions + 1;
            runs += subtree.runs;
        }
        return { outstanding, sessions, runs };
    };
    walk(input.sessionId, null, 0);
    return { items, archived, stalledKeys };
}

function archivedWorkItem(source: WorkReportSessionSource): WorkItem {
    return {
        key: readWorkSessionKey(source.sessionId),
        kind: 'session',
        title: source.title,
        agentId: source.agentId,
        facts: source.facts,
        timelineStartedAtMs: source.createdAt,
        atMs: source.atMs ?? null,
        parentKey: null,
        level: 0,
        status: { state: 'archived', bucket: 'finished', tone: 'neutral', attentionType: null, word: t('sessionWork.states.archived') },
        progress: null,
        open: { kind: 'session', sessionId: source.sessionId },
    };
}

function progressFacts(
    progress: Readonly<{ completed: number; total: number }> | null,
    describe: WorkProjectionInput['describeProgress'],
): readonly string[] {
    return progress && progress.total > 0 ? [describe(progress)] : [];
}

export function projectWork(input: WorkProjectionInput, previous?: WorkProjection | null): WorkProjection {
    let workingCount = 0;
    const workingCountByRun = new Map<string, number>();
    const recordWorking = (runId: string | null) => {
        workingCount += 1;
        if (runId) workingCountByRun.set(runId, (workingCountByRun.get(runId) ?? 0) + 1);
    };

    const headlineByRunId = new Map<string, SessionWorkflowRunHeadlineV1>();
    for (const run of input.workflowHeadlineRuns) {
        const runId = normalizeId(run.runId);
        if (runId && !input.ownTriggerRunIds.has(runId)) headlineByRunId.set(runId, run);
    }
    const progressFor = (runId: string) => {
        const headline = headlineByRunId.get(runId);
        return headline ? { completed: headline.completedAgents, total: headline.totalAgents } : null;
    };

    const workflows: WorkItem[] = [];
    const runsByStarterSession = new Map<string, number>();
    const workflowPauseByIndex = new Map<number, Pick<WorkWorkflowPause, 'action' | 'runId' | 'expectedRevision'>>();
    const seenRunIds = new Set<string>();
    for (const source of input.managedRuns) {
        const runId = normalizeId(source.run.id);
        if (!runId || seenRunIds.has(runId) || input.ownTriggerRunIds.has(runId)) continue;
        seenRunIds.add(runId);
        const { availability, revision } = source.run;
        const key = `run:${runId}`;
        const stopAddress = source.canEdit && availability?.cancel === true && revision !== undefined
            ? createWorkStopAddress(input, key, { kind: 'workflow_run', runId, expectedRevision: revision }) : undefined;
        if (source.canEdit && availability && revision !== undefined) {
            const action = availability.pause ? 'pause' : availability.resumeBoundary ? 'resume' : null;
            if (action) workflowPauseByIndex.set(workflows.length, { action, runId, expectedRevision: revision });
        }
        const progress = progressFor(runId);
        const starterSessionId = source.run.origin
            ? source.run.origin && source.run.startedBy === 'agent' ? resolveWorkflowRunParentSessionId({ origin: source.run.origin, startedBy: source.run.startedBy }) : null
            : null;
        const terminal = isTerminalWorkflowRunState(source.run.state);
        const requestedShare = input.workCapacity?.requestedWorkflowShares?.[runId];
        const confirmedShare = input.workCapacity?.workflowShares?.[runId];
        const workflowCapacityRetry = !terminal && starterSessionId === input.sessionId && source.canEdit
            && input.serverId && input.accountId && requestedShare !== undefined && confirmedShare !== undefined
            && requestedShare !== confirmedShare
            ? { runId, requested: requestedShare, confirmed: confirmedShare, serverId: input.serverId, accountId: input.accountId }
            : undefined;
        if (starterSessionId && !terminal) {
            runsByStarterSession.set(starterSessionId, (runsByStarterSession.get(starterSessionId) ?? 0) + 1);
        }
        const cause = (terminal ? undefined : readWorkWorkflowRunWait(source, key, input.serverId)) ?? readWorkWorkflowRunFailure(source.run);
        const { resultRecipientSessionId, resultOutstanding, resultFollowsRun } = source.run;
        workflows.push({
            key,
            ...(resultRecipientSessionId && resultOutstanding && resultFollowsRun === false
                ? { resultHandover: { recipientSessionId: resultRecipientSessionId, reachable: true } } : {}),
            ...(cause ? { cause } : {}),
            kind: 'workflow_run',
            managedWorkflowState: source.run.state,
            workflowOriginSessionId: source.run.origin?.originSessionId,
            title: source.title,
            agentId: null,
            facts: [...(source.time ? [source.time] : []), ...progressFacts(progress, input.describeProgress)],
            ...(starterSessionId ? { timelineStarterKey: `session:${starterSessionId}` } : {}),
            ...(isTerminalWorkflowRunState(source.run.state)
                ? { timelineEndedAtMs: source.run.finishedAt ? Date.parse(source.run.finishedAt) : null } : {}),
            timelineStartedAtMs: source.run.createdAt ? Date.parse(source.run.createdAt) : null,
            outcomeAtMs: source.run.finishedAt ? Date.parse(source.run.finishedAt) : null,
            parentKey: null,
            level: 0,
            status: classifyManagedRun(source),
            progress,
            ...(source.run.stepProgress ? { workflowStepProgress: source.run.stepProgress } : {}),
            open: { kind: 'workflow_run', runId },
            ...(stopAddress ? { stopAddress } : {}),
            ...(workflowCapacityRetry ? { workflowCapacityRetry } : {}),
        });
    }

    const { items: sessions, archived: archivedSessions, stalledKeys } = projectReportSessions(input, runsByStarterSession, recordWorking);
    const backgroundRuns: WorkItem[] = [];
    const agents: WorkItem[] = [];
    for (const entry of input.agentEntries) {
        if (input.sessionId === null) break;
        const runId = normalizeId(entry.runId);
        if (runId && input.ownTriggerRunIds.has(runId)) continue;
        // Native members remain the Workflow's own detail and do not become top-level rows.
        if (entry.kind === 'workflow_agent') {
            if (runId && entry.status === 'running' && entry.isActive !== false) recordWorking(runId);
            continue;
        }
        const status = classifyAgentActivity(entry, input.describeAgentStatus(entry));
        const timeline = {
            // Work inside this Session was started by it, or by the agent it runs under.
            timelineStarterKey: entry.parentId !== null ? `agent:${entry.parentId}` : readWorkSessionKey(input.sessionId),
            timelineStartedAtMs: entry.startedAtMs,
            ...(isTerminalAgentActivityStatus(entry.status) ? { timelineEndedAtMs: entry.endedAtMs } : {}),
        };
        if (entry.kind === 'workflow_run') {
            const workflowRunId = runId ?? entry.id;
            if (seenRunIds.has(workflowRunId) || input.handedOverTranscriptRunIds?.has(workflowRunId)) continue;
            seenRunIds.add(workflowRunId);
            const progress = progressFor(workflowRunId);
            workflows.push({
                key: `run:${workflowRunId}`,
                kind: 'workflow_run',
                title: entry.title,
                ...timeline,
                agentId: null,
                facts: progressFacts(progress, input.describeProgress),
                outcomeAtMs: entry.endedAtMs,
                parentKey: null,
                level: 0,
                status,
                progress,
                open: { kind: 'workflow_run', runId: workflowRunId },
            });
            continue;
        }
        if (entry.kind === 'execution_run' && runId) {
            if (seenRunIds.has(runId)) continue;
            seenRunIds.add(runId);
        }
        if (status.state === 'running' && status.bucket === 'working') recordWorking(null);
        const key = `agent:${entry.id}`;
        const runStop = entry.kind === 'execution_run' && runId ? input.runStops?.get(runId) : undefined;
        const stopAddress = runId && runStop
            ? createWorkStopAddress(input, key, { kind: 'background_run', sessionId: input.sessionId, runId, ...runStop }) : undefined;
        const takesMessages = input.readAgentTakesMessages?.(entry.id);
        const changeAddress = entry.kind === 'execution_run' && runId && takesMessages === true && input.canSendAgentMessages
            ? createWorkChangeAddress(input, input.sessionId, runId) : undefined;
        const failure = entry.kind === 'execution_run' && entry.status === 'failed' ? input.readExecutionRunFailure?.(entry.id) : undefined;
        const cause = failure && readWorkExecutionRunFailure(failure, { serverId: input.serverId, sessionId: input.sessionId, isAccountSignedInAgain: input.isAccountSignedInAgain });
        const result = entry.kind === 'execution_run' ? input.readExecutionRunResult?.(entry.id) : undefined;
        // A Run says its kind of work, unless its title does already; what it is doing now is not known here.
        const kindOfWork = describeExecutionRunIntent(result?.intent);
        const about = entry.kind !== 'execution_run' ? entry.metaDetail : kindOfWork === entry.title ? null : kindOfWork;
        const machine = result?.resultHostMachineId ? input.runMachines?.get(result.resultHostMachineId) : undefined;
        const item: WorkItem = {
            key,
            ...(cause ? { cause } : {}),
            ...(result?.resultOutstanding && result.resultRecipientSessionId ? {
                resultHandover: { recipientSessionId: result.resultRecipientSessionId,
                    reachable: machine?.reachability === 'reachable', machineName: machine?.name },
            } : {}),
            ...(result?.resultReturnedAt !== undefined && result.resultRecipientSessionId ? {
                timelineReturn: { atMs: result.resultReturnedAt, recipientKey: readWorkSessionKey(result.resultRecipientSessionId) },
            } : {}),
            kind: entry.kind === 'execution_run' ? 'background_run' : 'agent',
            title: entry.title,
            ...(entry.title === t('runPage.untitledRun') ? { unnamed: true } : {}),
            ...timeline,
            agentId: entry.backendId ?? null,
            facts: about ? [about] : [],
            ...(about && entry.kind !== 'execution_run' ? { doing: about } : {}),
            outcomeAtMs: entry.endedAtMs,
            parentKey: entry.kind === 'subagent' && entry.runId !== null && entry.parentId !== null
                ? `agent:${entry.parentId}` : null,
            level: 0,
            status: cause?.standing ?? status,
            progress: null,
            ...(takesMessages === false ? { takesMessages: false } : {}),
            ...(stopAddress ? { stopAddress } : {}),
            ...(changeAddress ? { changeAddress } : {}),
            open: {
                kind: 'agent_activity', entryId: entry.id, subagentId: entry.subagentId, runId,
                ...(entry.kind === 'subagent' && entry.detailState === 'unloaded' && runId ? { parentRunId: runId } : {}),
            },
        };
        if (item.kind === 'background_run') backgroundRuns.push(item);
        else agents.push(item);
    }

    const projectCommands: WorkItem[] = [];
    const seenOperations = new Set<string>();
    for (const operation of input.actionOperations ?? []) {
        const { snapshot, serverId } = operation;
        const attachment = snapshot.domainRef;
        if (attachment?.kind !== 'projectCommand' || !input.serverId || !input.accountId
            || serverId !== input.serverId
            || snapshot.scope.accountId !== input.accountId
            || (snapshot.scope.sessionId !== input.sessionId && readActionOperationStartedSessionId(snapshot) !== input.sessionId)) continue;
        const key = `operation:${actionOperationAddressKey({ serverId, operationId: snapshot.operationId })}`;
        if (seenOperations.has(key)) continue;
        seenOperations.add(key);
        const origin = attachment.originRun;
        const originRunId = origin?.serverId === serverId ? origin.runId : null;
        if (originRunId && input.ownTriggerRunIds.has(originRunId)) continue;
        const workflowIndex = originRunId ? workflows.findIndex((item) => item.open.kind === 'workflow_run' && item.open.runId === originRunId) : -1;
        const parentKey = workflowIndex >= 0 ? workflows[workflowIndex].key : null;
        const item: WorkItem = {
            key, kind: 'project_command', title: snapshot.title, agentId: null,
            facts: [attachment.cwd], parentKey, level: parentKey ? 1 : 0,
            outcomeAtMs: snapshot.settledAt,
            status: resolveWorkStatusTone({ kind: 'action_operation', facts: {
                state: snapshot.state, observation: resolveActionOperationObservation(snapshot, operation.observation),
                setupReview: snapshot.setupReview,
                word: input.describeOperationStatus?.(operation) ?? snapshot.state,
            } }),
            progress: null, open: { kind: 'action_operation', serverId, operationId: snapshot.operationId }, operation,
        };
        if (item.status.state === 'running' && item.status.bucket === 'working') recordWorking(originRunId);
        if (workflowIndex >= 0) {
            const workflow = workflows[workflowIndex];
            workflows[workflowIndex] = { ...workflow, projectCommands: [...(workflow.projectCommands ?? []), item] };
        } else projectCommands.push(item);
    }

    for (const [index, control] of workflowPauseByIndex) {
        const workingWithinCount = workingCountByRun.get(control.runId) ?? 0;
        workflows[index] = { ...workflows[index], workflowPause: {
            ...control, workingWithinCount, workingBesideCount: workingCount - workingWithinCount,
        } };
    }

    // A Run's start operation carries its setup steps under the Run's own id: one piece of work, already counted by the Run's row.
    const runRowById = new Map(backgroundRuns.flatMap((item) => item.open.kind === 'agent_activity' && item.open.runId ? [[item.open.runId, item] as const] : []));
    const readOwnRunRow = (item: WorkItem) => item.operation?.snapshot.actionId === 'execution.run.start'
        ? runRowById.get(item.operation.snapshot.operationId) : undefined;
    let outstanding = 0;
    let needsYou = 0;
    let questions = 0;
    let stalled = 0;
    for (const item of [...sessions, ...workflows, ...backgroundRuns, ...agents, ...projectCommands]) {
        const runRow = readOwnRunRow(item);
        if (runRow && (isWorkStatusNeedsYou(runRow.status) || !isWorkStatusNeedsYou(item.status))) continue;
        const itemStalled = item.kind === 'session' ? stalledKeys.has(item.key) : item.status.bucket === 'offline';
        if (item.status.bucket === 'needs_you' && !isWorkStatusNeedsYou(item.status)) continue;
        if (item.kind === 'session' ? !isOutstandingSession(item.status.bucket, itemStalled) : !isOutstanding(item.status.bucket)) continue;
        outstanding += 1;
        if (isWorkStatusNeedsYou(item.status)) {
            needsYou += 1;
            if (item.status.attentionType === 'decision') questions += 1;
        }
        if (itemStalled) stalled += 1;
    }

    const pieceWorkers = input.pieceSessions?.map(source => source.archived
        ? archivedWorkItem(source)
        : projectSessionWorkItem(input, source, source.statusFacts,
            [...(source.activity ? [source.activity] : []), ...source.facts], null, 0)) ?? EMPTY_ITEMS;
    const pieceSources = input.sessionId === null ? projectFolderPieces(sessions) : input.pieceSources;
    const projectedPieces = projectWorkPieces(pieceSources, pieceSources?.length
        ? [...sessions, ...workflows, ...backgroundRuns, ...agents, ...projectCommands, ...pieceWorkers] : undefined,
        previous, input.sessionId === null ? undefined : readWorkSessionKey(input.sessionId));
    const retainedPieces = input.savedTaskPiecesRead && projectedPieces.pieces.length === 0
        && previous?.pieces.some(piece => piece.ref.kind === 'task') ? previous : null;
    const pieces = retainedPieces ? {
        pieces: retainedPieces.pieces,
        piecesByWorkerKey: retainedPieces.piecesByWorkerKey,
        pieceKeyByOrigin: retainedPieces.pieceKeyByOrigin,
        pieceCounts: retainedPieces.pieceCounts,
        highestPieceDependencies: retainedPieces.highestPieceDependencies,
        pieceDependencyEdges: retainedPieces.pieceDependencyEdges,
        ...(retainedPieces.flowPhases === undefined ? {} : {
            flowPhases: retainedPieces.flowPhases, phaseDependencyEdges: retainedPieces.phaseDependencyEdges,
        }),
    } : projectedPieces;
    const savedTaskPiecesRead = input.savedTaskPiecesRead === 'loading' && pieces.pieces.length > 0
        ? undefined : input.savedTaskPiecesRead;
    const next: WorkProjection = {
        ...pieces,
        ...(savedTaskPiecesRead ? { savedTaskPiecesRead } : {}),
        sessions: sessions.length === 0 ? EMPTY_ITEMS : sessions,
        workflows: workflows.length === 0 ? EMPTY_ITEMS : workflows,
        backgroundRuns: backgroundRuns.length === 0 ? EMPTY_ITEMS : backgroundRuns,
        agents: agents.length === 0 ? EMPTY_ITEMS : agents,
        ...(pieceWorkers.length === 0 ? {} : { pieceWorkers }),
        projectCommands: projectCommands.length === 0 ? EMPTY_ITEMS : projectCommands,
        archivedSessions: archivedSessions.length === 0 ? EMPTY_ITEMS : archivedSessions,
        summary: {
            ...(pieces.pieces.length > 0 ? { ready: { done: pieces.pieceCounts.done ?? 0, total: pieces.pieces.length } } : {}),
            outstanding,
            needsYou,
            ...(questions > 0 ? { questions } : {}),
            stalled,
            sessions: sessions.length,
            runs: workflows.length + backgroundRuns.length + projectCommands.filter((item) => !readOwnRunRow(item)).length,
        },
    };
    if (!previous) return next;
    const retained: WorkProjection = {
        ...next,
        sessions: retainWorkItems(next.sessions, previous.sessions),
        workflows: retainWorkItems(next.workflows, previous.workflows),
        backgroundRuns: retainWorkItems(next.backgroundRuns, previous.backgroundRuns),
        agents: retainWorkItems(next.agents, previous.agents),
        ...(next.pieceWorkers ? { pieceWorkers: retainWorkItems(next.pieceWorkers, previous.pieceWorkers ?? EMPTY_ITEMS) } : {}),
        projectCommands: retainWorkItems(next.projectCommands, previous.projectCommands),
        archivedSessions: retainWorkItems(next.archivedSessions, previous.archivedSessions),
        summary: areWorkSummariesEqual(next.summary, previous.summary) ? previous.summary : next.summary,
    };
    return shallow(retained, previous) ? previous : retained;
}

/** Compare the closed row projection, not its sources: fresh owner facts still reach changed rows. */
function retainWorkItems(next: readonly WorkItem[], previous: readonly WorkItem[]): readonly WorkItem[] {
    const byKey = new Map(previous.map((item) => [item.key, item]));
    const retained = next.map((item) => {
        const old = byKey.get(item.key);
        if (!old) return item;
        const projectCommands = item.projectCommands && old.projectCommands
            ? retainWorkItems(item.projectCommands, old.projectCommands) : item.projectCommands;
        if (item.kind === old.kind && item.title === old.title && item.unnamed === old.unnamed && item.agentId === old.agentId
            && item.machineId === old.machineId && shallow(item.resultHandover, old.resultHandover)
            && item.parentKey === old.parentKey && item.level === old.level && item.operation === old.operation
            && item.managerSessionId === old.managerSessionId && item.startedByRun === old.startedByRun
            && shallow(item.folderSession, old.folderSession)
            && item.managedWorkflowState === old.managedWorkflowState && item.workflowStepRunId === old.workflowStepRunId
            && item.workflowOriginSessionId === old.workflowOriginSessionId
            && item.timelineStarterKey === old.timelineStarterKey
            && item.timelineStartedAtMs === old.timelineStartedAtMs && item.timelineEndedAtMs === old.timelineEndedAtMs
            && shallow(item.timelineReturn, old.timelineReturn)
            && (item.atMs ?? null) === (old.atMs ?? null)
            && item.personExplicitStopAtMs === old.personExplicitStopAtMs
            && item.outcomeAtMs === old.outcomeAtMs && item.settled === old.settled
            && shallow(item.usageLimit, old.usageLimit) && retainDeep(old.cause, item.cause) === old.cause && item.stalled === old.stalled
            && shallow(item.facts, old.facts) && shallow(item.status, old.status) && shallow(item.progress, old.progress)
            && retainDeep(old.workflowStepProgress, item.workflowStepProgress) === old.workflowStepProgress
            && shallow(item.steps, old.steps) && item.takesMessages === old.takesMessages && item.quietSinceMs === old.quietSinceMs
            && shallow(item.workflowPause, old.workflowPause)
            && shallow(item.workflowCapacityRetry, old.workflowCapacityRetry)
            && item.stopAddress?.leadSessionId === old.stopAddress?.leadSessionId
            && shallow(item.stopAddress?.target, old.stopAddress?.target)
            && item.changeAddress?.leadSessionId === old.changeAddress?.leadSessionId
            && item.changeAddress?.expectedAccountId === old.changeAddress?.expectedAccountId
            && shallow(item.changeAddress?.target, old.changeAddress?.target)
            && item.stopScope?.sessionsBelow === old.stopScope?.sessionsBelow
            && item.stopScope?.runsBelow === old.stopScope?.runsBelow
            && shallow(item.stopScope?.smallHelpers, old.stopScope?.smallHelpers)
            && shallow(item.stopScope?.backgroundCommands, old.stopScope?.backgroundCommands)
            && shallow(item.open, old.open) && projectCommands === old.projectCommands) return old;
        return projectCommands === item.projectCommands ? item : { ...item, projectCommands };
    });
    return shallow(retained, previous) ? previous : retained;
}

export function areWorkSummariesEqual(a: WorkSummary, b: WorkSummary): boolean {
    return a.outstanding === b.outstanding
        && shallow(a.ready, b.ready)
        && a.needsYou === b.needsYou
        && a.questions === b.questions
        && a.stalled === b.stalled
        && a.sessions === b.sessions
        && a.runs === b.runs;
}

/**
 * Context-menu intents retain admitted provenance and never infer a Session from tool text.
 * Stop is a target, not settlement; its mounted consumer uses useActionOperationStopControl.
 */
export function resolveWorkItemContextActions(item: WorkItem) {
    const operation = item.operation;
    const snapshot = operation?.snapshot;
    return {
        open: item.open,
        transcript: operation && snapshot?.scope.sessionId
            ? { serverId: operation.serverId, sessionId: snapshot.scope.sessionId } : null,
        stop: operation && snapshot && canRequestActionOperationStop(snapshot, operation.observation)
            ? { serverId: operation.serverId, machineId: snapshot.scope.machineId, operationId: snapshot.operationId } : null,
    };
}

export type WorkStateGroups = Readonly<{
    needsYou: readonly WorkItem[];
    working: readonly WorkItem[];
    recent: readonly WorkItem[];
    /** Archived Sessions this one led: after everything live, never nested under a live lead. */
    archived: readonly WorkItem[];
}>;

type LiveWorkStateGroupKey = Exclude<keyof WorkStateGroups, 'archived'>;

/** It waits for somebody, failed or stopped before it was done, so no list folds it away. */
export function isWorkUnsettled(item: WorkItem): boolean {
    const { questionWaiting, lastAttempt } = readWorkItemGroupInput(item);
    return questionWaiting === true || lastAttempt !== undefined || item.status.bucket === 'offline';
}

/** What is unsettled first, each row together with the rows under it; otherwise the order stays. */
function listUnsettledFirst(items: readonly WorkItem[]): readonly WorkItem[] {
    const blocks: WorkItem[][] = [];
    for (const item of items) {
        if (item.level === 0 || blocks.length === 0) blocks.push([item]);
        else blocks.at(-1)!.push(item);
    }
    const unsettled = blocks.filter(block => block.some(isWorkUnsettled));
    return unsettled.length === 0 ? items : [...unsettled, ...blocks.filter(block => !unsettled.includes(block))].flat();
}

/**
 * The Work list reads by state on every surface (INT r0.5 §6 I4, lab `convo-W1/W8full`): what needs the
 * person, what is still going, and the rest — finished, idle or offline — under Recent.
 * Each group lists every kind — Sessions, then background runs, workflow runs and the agents working
 * inside the Session — and the row's mark and subtitle say which kind it is.
 *
 * A report stays nested under its lead only when the lead sits in the same group; otherwise it starts
 * its own line there instead of hanging under a row that is elsewhere. Items whose level holds keep
 * their identity, so their rows do not re-render.
 */
export function groupWorkByState(projection: WorkProjection, previous?: WorkStateGroups | null): WorkStateGroups {
    const groups: Record<LiveWorkStateGroupKey, WorkItem[]> = { needsYou: [], working: [], recent: [] };
    const placed = new Map<string, Readonly<{ group: LiveWorkStateGroupKey; level: number }>>();
    const runHelpersByParent = new Map<string, WorkItem[]>();
    for (const item of [...projection.sessions, ...projection.backgroundRuns, ...projection.workflows, ...projection.agents, ...projection.projectCommands]) {
        // A paused Workflow has not ended: it stays with the work in progress, where its row lets it go on.
        const group = item.kind === 'workflow_run' && item.status.state === 'paused' ? 'working'
            : item.status.bucket === 'needs_you' && !isWorkStatusNeedsYou(item.status)
                ? 'recent' : readSessionWorkStateGroupV1(item.status.bucket);
        const parent = item.parentKey ? placed.get(item.parentKey) : undefined;
        if (item.kind === 'agent' && item.parentKey && parent) {
            const helpers = runHelpersByParent.get(item.parentKey);
            const child = { ...item, level: parent.level + 1 };
            if (helpers) helpers.push(child);
            else runHelpersByParent.set(item.parentKey, [child]);
            continue;
        }
        const level = parent && parent.group === group ? parent.level + 1 : 0;
        placed.set(item.key, { group, level });
        groups[group].push(level === item.level ? item : { ...item, level });
    }
    const withRunHelpers = (items: readonly WorkItem[]): readonly WorkItem[] => {
        if (items.length === 0) return EMPTY_ITEMS;
        if (runHelpersByParent.size === 0) return items;
        return items.flatMap((item) => {
            const helpers = runHelpersByParent.get(item.key);
            return helpers ? [item, ...helpers] : [item];
        });
    };
    const next = {
        needsYou: withRunHelpers(groups.needsYou),
        working: withRunHelpers(groups.working),
        recent: listUnsettledFirst(withRunHelpers(groups.recent)),
        archived: projection.archivedSessions,
    };
    if (!previous) return next;
    const retained = { needsYou: retainWorkItems(next.needsYou, previous.needsYou), working: retainWorkItems(next.working, previous.working),
        recent: retainWorkItems(next.recent, previous.recent), archived: retainWorkItems(next.archived, previous.archived) };
    return shallow(retained, previous) ? previous : retained;
}
