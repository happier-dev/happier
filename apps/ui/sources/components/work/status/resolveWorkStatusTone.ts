import { readUiSessionAwarenessWorkStatus } from '@/sync/domains/session/attention/runtimePresentation';
import type { UiSessionAwarenessProjection } from '@/sync/domains/session/awareness/sessionAwareness';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { describeManagedLifecycleState } from '@/components/settings/machines/managed/managedLifecyclePresentation';
import { isInProgressAgentActivityStatus, isTerminalAgentActivityStatus, type AgentActivityStatusV1 } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityStatusV1';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { readSessionManagedSessionsPresentationV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { SessionAwarenessPresentationFactsV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import type { SessionManagedSessionsV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { resolveFollowDeliveryV1, type InboxItemAttentionTypeV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1, type WorkflowInvocationLifecycleV1, type WorkflowRunStateV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { classifyWorkerUpdateEventV1, composeExecutionRunWorkerUpdateHeadlineV1, composeSessionWorkerUpdateHeadlineV1, composeWorkflowRunWorkerUpdateHeadlineV1, type WorkerUpdateHeadlineFactsV1, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { ActionOperationSnapshotV1, ActionOperationStateV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { PluginWorkItemCategoryV1 } from '@happier-dev/protocol/plugins/contributions/workItems';

import {
    HAPPIER_WORK_STATUS_BUCKETS,
    HAPPIER_WORK_STATUS_SEMANTIC_TONE,
    joinHappierFacts,
    type HappierWorkStatusBucket,
    type HappierWorkStatusPresentation,
    type HappierWorkStatusTone,
} from '@happier-dev/plugin-ui/presentation';

import type { StatusPillVariant } from '@/components/ui/status/StatusPill';
import type { ManagedMachineV1, ManagedMachineInputRuntimeV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { t } from '@/text';
import { isManagedMachineResourceAbsent, managedCreationState, type ManagedCreationContext } from '@/components/settings/machines/managed/managedCreationPresentation';
import type { ExternalSessionRuntimePresentation } from '@/components/sessions/presentation/externalSessionRuntimePresentation';
import { inboxItemViewV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readWorkStatusPresentationRank } from './workStatusRank';
import type { MachineWorkSummaryState } from '@/components/sharing/machines/machineWorkSummary';
export { readWorkStatusPresentationRank } from './workStatusRank';

/**
 * The shared status presentation is owned by `@happier-dev/plugin-ui/presentation` (plugin authors
 * draw with the same one); these names are this resolver's vocabulary for it, not a second definition.
 * This module owns only the mapping from Happier's own owner facts onto it.
 */
export type WorkStatusBucket = HappierWorkStatusBucket;
export type WorkStatusTone = HappierWorkStatusTone;
export type WorkStatusPresentation = HappierWorkStatusPresentation & Readonly<{
    quietManualStanding?: true;
    /** Keep the owner's informative status word (e.g. "Trying again") instead of substituting a playful working verb. */
    informativeWord?: true;
    /** Owner-projected outcome when the displayed state alone cannot identify it. */
    failedOutcome?: boolean;
    /** A current question or held step, independent of failure attention. */
    hasCurrentRequest?: true;
}>;

/** Background activity describes work inside the Session, not another agent alongside its workers. */
export function isBackgroundOnlyWorkStatus(status: WorkStatusPresentation | null | undefined): boolean {
    return status?.state === 'background_active';
}

/** Attention placement and navigation use the same admitted actionable item type. */
export function isWorkStatusNeedsYou(status: WorkStatusPresentation): boolean {
    return status.bucket === 'needs_you' && status.attentionType !== null && inboxItemViewV1(status.attentionType) === 'needs_you';
}

export function isWorkStatusFailure(status: WorkStatusPresentation): boolean {
    return status.failedOutcome ?? (status.state === 'failed' || status.state === 'dispatch_failed'
        || status.state === 'timedOut' || status.state === 'timeout');
}

/** The `StatusPill` variant for a tone, where a surface states its word as a badge (ring and tint: `workStatusTreatment`). */
export const WORK_STATUS_PILL_VARIANT = HAPPIER_WORK_STATUS_SEMANTIC_TONE satisfies Record<WorkStatusTone, StatusPillVariant>;

/**
 * The state word of a worker update, as its card heads it: "<worker> finished" (lab
 * `cards-T1`/`T2`). Lower-case and descriptive, because it continues the worker's name. The source
 * outcome distinguishes failure from a current request. A workflow state with no card word of its
 * own keeps the run owner's word.
 */
export function describeWorkerUpdateState(update: Pick<WorkerUpdateV1, 'workerKind' | 'ownerState' | 'wake'>): string {
    const event = classifyWorkerUpdateEventV1(update);
    if (event === 'needs_you') return t('sessionWork.workerUpdate.state.needsYou');
    if (event === 'stalled') return t('sessionWork.workerUpdate.state.stalled');
    switch (update.ownerState) {
        case 'needs_input': return t('sessionWork.workerUpdate.state.needsYou');
        case 'stalled': return t('sessionWork.workerUpdate.state.stalled');
        case 'settled': return t('sessionWork.workerUpdate.state.finished');
        case 'published': return t('sessionWork.workerUpdate.state.published');
        case 'succeeded': return t('sessionWork.workerUpdate.state.finished');
        case 'failed': return t('sessionWork.workerUpdate.state.failed');
        case 'cancelled': return t('sessionWork.workerUpdate.state.stopped');
        case 'timeout': return t('sessionWork.workerUpdate.state.timedOut');
        default: return t(`workflows.runState.${update.ownerState}`);
    }
}

/** Cards and rows state the same outcome once, retaining an authored summary when it adds a fact. */
/** The producer's own content-free headline: it says only the outcome, which the state word already says. */
export function isContentFreeWorkerUpdateHeadline(update: WorkerUpdateHeadlineFactsV1): boolean {
    const headline = update.headline.trim();
    if (update.workerKind === 'session') return headline === composeSessionWorkerUpdateHeadlineV1(update);
    if (update.workerKind === 'execution_run') return headline === composeExecutionRunWorkerUpdateHeadlineV1(update.ownerState);
    if (update.workerKind === 'workflow_run') return headline === composeWorkflowRunWorkerUpdateHeadlineV1(update);
    return false;
}

export function describeWorkerUpdateHeadline(
    update: WorkerUpdateHeadlineFactsV1,
    options: Readonly<{ title?: string; stateWord?: string }> = {},
): string {
    const state = options.stateWord ?? describeWorkerUpdateState(update);
    const headline = update.headline.trim();
    // Native pre-fix reports embedded identity and an enum. Match the known identity,
    // not arbitrary plugin-authored text that happens to end with a status word.
    const nativeDefault = isContentFreeWorkerUpdateHeadline(update) || update.workerKind === 'session' && (
        headline === `${options.title ?? update.workerId} · ${update.ownerState}`
        || headline === `${update.workerId} · ${update.ownerState}`
    );
    return joinHappierFacts(state, nativeDefault || headline === options.title ? null : headline);
}

// The approved FIN hold/stop words are presentation inputs until its protocol seam lands.
export type WorkStatusRunState = WorkflowRunStateV1 | 'waiting_for_review' | 'cancel_requested';
export type WorkStatusStepLifecycle = WorkflowInvocationLifecycleV1 | 'waiting_for_review';
export type WorkStatusWorkflowOutcome = 'exhausted' | 'declared' | 'completed_with_failures' | 'not_set_up'
    | 'source_unavailable' | 'target_unavailable';

type WorkflowFacts = Readonly<{
    word: string;
    outcome?: WorkStatusWorkflowOutcome;
    /** Membership supplied by the workflow attention owner, never inferred here. */
    inAttentionWindow?: boolean;
    /** Exact owner-private failure occurrence acknowledgement, projected by the Run owner. */
    failureUnseen?: boolean;
    /** Invocation attention remains actionable after failure acknowledgement. */
    invocationAttentionRequired?: boolean;
    /** Absent means unknown, not offline. */
    machineReachable?: boolean;
    machineName?: string | null;
    /** Classified native state from the managed Machine presentation owner. */
    machineStatus?: WorkStatusPresentation | null;
    workflowCustodyState?: WorkflowRunSummaryV1['workflowCustodyState'];
}>;

/** Where a worker stands, per kind: a Workflow Run keeps its own states apart from a Session's. */
type WorkerUpdateStanding<Update = WorkerUpdateV1> = Update extends WorkerUpdateV1 ? Pick<Update, 'workerKind' | 'ownerState' | 'wake'> : never;

export type WorkStatusInput =
    | Readonly<{ kind: 'task'; facts: Readonly<{
        category: PluginWorkItemCategoryV1 | null;
        word?: string;
        /** Already classified by the same canonical owner; shared column priority selects the visible work. */
        linkedStatuses: readonly WorkStatusPresentation[];
    }> }>
    | Readonly<{ kind: 'action_operation'; facts: Readonly<{
        state: ActionOperationStateV1;
        observation: 'available' | 'reconnecting' | 'unavailable';
        setupReview?: ActionOperationSnapshotV1['setupReview'];
        /** The owner holds a typed review (Agent isolation) for a person to approve. */
        reviewRequired?: boolean;
        word: string;
    }> }>
    | Readonly<{ kind: 'deployment'; facts: Readonly<{
        /** A deployment receipt's state, or one of its steps' states (deployment-protocol owns both vocabularies). */
        state: 'queued' | 'running' | 'running_unverified' | 'succeeded' | 'failed' | 'cancelled'
            | 'outcome_unknown' | 'pending' | 'skipped';
        word: string;
    }> }>
    | Readonly<{ kind: 'worker_update'; facts: Readonly<{
        update: WorkerUpdateStanding;
        /** A needs-you notice the transcript has moved past, or whose ask is over: told in the past tense, no longer asking. */
        earlier?: boolean;
    }> }>
    | Readonly<{ kind: 'workflow_run'; facts: WorkflowFacts & Readonly<{
        state: WorkStatusRunState;
        cancelRequested?: boolean;
        viewerCanAct?: boolean;
        heldStep?: WorkflowRunSummaryV1['heldStep'];
        startWaitReason?: WorkflowRunSummaryV1['startWaitReason'];
    }> }>
    | Readonly<{ kind: 'workflow_step'; facts: WorkflowFacts & Readonly<{ lifecycle: WorkStatusStepLifecycle; runStopPending?: boolean }> }>
    | Readonly<{ kind: 'session'; describeArchivedStop?: boolean; facts: Readonly<{
        word: string;
        archiving?: boolean;
        awareness: SessionAwarenessPresentationFactsV1 & Pick<UiSessionAwarenessProjection, 'waitsForOwner'>;
        viewer?: Pick<SessionViewerProjectionV1, 'attention'> | null;
        attentionType?: InboxItemAttentionTypeV1 | null;
        requestFollowEvent?: Extract<import('@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1').FollowEventV1, { kind: 'needs_you' }>;
        currentRequest?: import('@/sync/domains/session/pending/listPendingSessionRequests').SessionPendingRequest;
        currentRequestRef?: import('@/components/ui/lists/collection/collectionRequestRef').CollectionSessionRequestIdentity | null;
        latestWorkerUpdate?: Readonly<{
            ownerState: Extract<WorkerUpdateV1, { workerKind: 'session' }>['ownerState'];
            createdAt: number;
        }>;
        /** Settlement is supplied by the Session owner, not inferred from a word. */
        settled?: boolean;
    }> }>
    | Readonly<{ kind: 'session_reports'; facts: Readonly<{
        reports: SessionManagedSessionsV1;
        word: string;
    }> }>
    | Readonly<{ kind: 'machine'; facts: Readonly<{
        word: string; online: boolean | null; needsYouCount: number; runningSessionCount: number;
        machineId?: string;
        revokedAt?: number | null;
        /** Home-qualified inventory row for allocation, cleanup and storage diagnostics. */
        managedMachine?: ManagedMachineV1 | null;
        /** Its last operation: a Delete that failed is no longer one that runs. */
        managedOperation?: ManagedCreationContext['operation'];
        deletionController?: ManagedCreationContext['deletionController'];
        /** Home's recipient-safe lifecycle; it grants no power or wake authority. */
        nativeState?: ManagedMachineInputRuntimeV1['state'];
        machineName?: string;
        /** The owner-or-Manage reader's exact current answer; denied falls back to own work only. */
        workSummary?: MachineWorkSummaryState;
    }> }>
    | Readonly<{ kind: 'workflow'; facts: Readonly<{
        word: string; needsYouCount: number; hasActiveRun: boolean;
        lastRunStatus?: WorkStatusPresentation | null;
    }> }>
    | Readonly<{ kind: 'external_agent'; facts: Readonly<{
        externalAgent: ExternalSessionRuntimePresentation['externalAgent'];
        word: string;
    }> }>
    | Readonly<{ kind: 'discussion'; facts: Readonly<{
        attentionReason: 'draft_waiting' | 'approval_pending' | 'mentioned' | null;
        attentionType: InboxItemAttentionTypeV1 | null;
        word?: string;
        /** Who is waiting (the Session behind the draft or request); the line names them when known. */
        agentName?: string | null;
    }> }>
    /** An execution run, sub-agent or teammate, in the agent-activity vocabulary. */
    /** An open health notice (a failed deploy, a failing service or backup): the problem is still there. */
    | Readonly<{ kind: 'health_notice'; facts: Readonly<{ word: string }> }>
    | Readonly<{ kind: 'agent_activity'; facts: Readonly<{ status: AgentActivityStatusV1; isActive?: boolean; machineReachable?: boolean; word: string }> }>;

type StatusShape = Readonly<{ bucket: WorkStatusBucket; tone: WorkStatusTone }>;

/** Native lifecycle overrides connectivity; callers may retain only this rendered result. */
export function resolveManagedMachineWorkStatus(facts: Pick<Extract<WorkStatusInput, { kind: 'machine' }>['facts'],
    'online' | 'managedMachine' | 'managedOperation' | 'deletionController' | 'machineId' | 'revokedAt' | 'nativeState' | 'machineName'>): WorkStatusPresentation | null {
    const managed = facts.managedMachine;
    const hasManagedOwner = managed?.creationState === 'active' && managed.archivedAt === undefined
        && !(typeof facts.revokedAt === 'number' && facts.revokedAt > 0) && facts.machineId
        && managed.enrolledMachineId === facts.machineId;
    const nativeState = facts.nativeState;
    const lifecycle = hasManagedOwner ? managedCreationState(managed, {
        operation: facts.managedOperation, deletionController: facts.deletionController,
    }) : null;
    if (lifecycle?.kind === 'deleting' && lifecycle.notStarted) {
        const deletion = describeManagedLifecycleState(lifecycle);
        return workStatus('stopping', { bucket: 'working', tone: 'neutral' }, deletion.word ?? deletion.line);
    }
    if (lifecycle?.kind === 'stopRefused') return workStatus('stop_refused', { bucket: 'needs_you', tone: 'attention' }, t('managedMachines.creation.stillOn'), 'blocked');
    if (!(typeof facts.revokedAt === 'number' && facts.revokedAt > 0)) {
        if (nativeState === 'stopping') return workStatus('stopping', { bucket: 'working', tone: 'neutral' }, t('managedPower.stopPending'));
        if (nativeState === 'starting') return workStatus('starting', { bucket: 'working', tone: 'neutral' },
            t('managedWake.starting', { machine: facts.machineName ?? (managed
                ? managed.launch?.name ?? getMachineDisplayName({ id: managed.enrolledMachineId ?? managed.id }) : '') }));
        if (nativeState === 'asleep') return workStatus('stopped', { bucket: 'idle', tone: 'neutral' }, t('managedPower.asleep'));
    }
    if (!hasManagedOwner || !lifecycle) return null;
    // Native removal settles the resource even while a retained heartbeat describes its former daemon.
    if (lifecycle.kind === 'notFound') return workStatus('resource_absent', { bucket: 'needs_you', tone: 'attention' }, t('managedMachines.creation.notFoundShort'), 'blocked');
    if (isManagedMachineResourceAbsent(managed)) {
        return workStatus('resource_absent', { bucket: 'needs_you', tone: 'attention' }, t('managedPower.resourceAbsent'), 'blocked');
    }
    if (lifecycle.kind === 'deleting') return workStatus('stopping', { bucket: 'working', tone: 'neutral' }, t('managedMachines.cleanup.running'));
    if (lifecycle.kind === 'cleanupUnknown' || lifecycle.kind === 'cleanupManual' || lifecycle.kind === 'cleanupPending' && managed.cleanup) return workStatus('cleanup_unknown',
        { bucket: 'needs_you', tone: 'attention' }, t(`managedMachines.cleanup.${lifecycle.kind === 'cleanupManual' ? 'manualCause' : 'unknownCause'}`), 'blocked');
    if (!facts.online) {
        const observation = managed.observation;
        if (observation?.storage === 'lost') return workStatus('storage_lost', { bucket: 'needs_you', tone: 'attention' }, t('managedPower.volumeLost'), 'blocked');
        if (!observation || observation.availability !== 'present') return workStatus('unknown', { bucket: 'idle', tone: 'neutral' }, t('status.unknown'));
    }
    return null;
}

/** Semantic tokens only; the shared status renderer owns their drawing. */
function statusGlyph(state: string, bucket: WorkStatusBucket, tone: WorkStatusTone): WorkStatusPresentation['glyph'] {
    // A seen failure turns quiet ink but keeps its shape: it never reads as a finished check.
    if (tone === 'danger' || state === 'failed' || state === 'dispatch_failed') return 'failure';
    if (state === 'permission_required') return 'review';
    if (state === 'usage_limited') return 'waiting';
    if (state === 'stopped' || state === 'cancelled') return 'pause';
    if (state === 'mentioned') return 'mention';
    if (state === 'unread') return 'new';
    if (state === 'locked' || state === 'access_pending') return 'denied';
    if (state === 'content_unavailable' || state === 'recoverable_unservable') return 'unavailable';
    if (bucket === 'needs_you') return 'attention';
    if (bucket === 'working') return 'refresh';
    if (bucket === 'offline') return 'unavailable';
    // Settled work that asks for a look (interrupted, expired, an uncertain outcome) carries the alert mark.
    if (tone === 'attention') return 'failure';
    if (bucket === 'finished') return 'check';
    return undefined;
}

function workStatus(state: string, shape: StatusShape, word: string,
    attentionType: InboxItemAttentionTypeV1 | null = null): WorkStatusPresentation {
    const glyph = shape.tone !== 'danger' && attentionType === 'approval'
        ? 'review' : statusGlyph(state, shape.bucket, shape.tone);
    return { state, bucket: shape.bucket, tone: shape.tone, word, attentionType, ...(glyph ? { glyph } : {}) };
}

const RUN_STATUS: Readonly<Record<WorkStatusRunState, StatusShape>> = {
    queued: { bucket: 'working', tone: 'neutral' },
    claimed: { bucket: 'working', tone: 'neutral' },
    running: { bucket: 'working', tone: 'neutral' },
    pause_requested: { bucket: 'working', tone: 'neutral' },
    cancel_requested: { bucket: 'working', tone: 'neutral' },
    waiting_for_review: { bucket: 'working', tone: 'attention' },
    paused: { bucket: 'idle', tone: 'neutral' },
    interrupted: { bucket: 'idle', tone: 'attention' },
    succeeded: { bucket: 'finished', tone: 'neutral' },
    cancelled: { bucket: 'finished', tone: 'neutral' },
    skipped: { bucket: 'finished', tone: 'neutral' },
    failed: { bucket: 'finished', tone: 'danger' },
    dispatch_failed: { bucket: 'finished', tone: 'danger' },
    expired: { bucket: 'finished', tone: 'attention' },
    missed: { bucket: 'finished', tone: 'attention' },
    outcome_uncertain: { bucket: 'finished', tone: 'attention' },
};

/** Held for review outside the attention window: a date ends the wait, so nobody is asked and nothing works. */
const DATE_WAIT: StatusShape = { bucket: 'idle', tone: 'neutral' };

const STEP_STATUS: Readonly<Record<WorkStatusStepLifecycle, StatusShape>> = {
    pending: { bucket: 'working', tone: 'neutral' },
    waiting_for_capacity: { bucket: 'working', tone: 'neutral' },
    admitting: { bucket: 'working', tone: 'neutral' },
    running: { bucket: 'working', tone: 'neutral' },
    cancel_requested: { bucket: 'working', tone: 'neutral' },
    waiting_for_approval: { bucket: 'working', tone: 'attention' },
    waiting_for_review: { bucket: 'working', tone: 'attention' },
    needs_attention: { bucket: 'working', tone: 'attention' },
    outcome_uncertain: { bucket: 'working', tone: 'attention' },
    completed: { bucket: 'finished', tone: 'neutral' },
    cancelled: { bucket: 'finished', tone: 'neutral' },
    skipped: { bucket: 'finished', tone: 'neutral' },
    superseded: { bucket: 'finished', tone: 'neutral' },
    failed: { bucket: 'finished', tone: 'danger' },
};

/** Presentation settlement mirrors the incumbent lifecycle contract; no state is transitioned. */
export function isTerminalWorkflowRunState(state: WorkflowRunStateV1): boolean {
    return isTerminalAutomationRunStateV3(state);
}

type WorkflowRunStopFacts = Readonly<{
    state: WorkStatusRunState;
    workflowCustodyState?: WorkflowRunSummaryV1['workflowCustodyState'];
    cancelRequested?: boolean;
    machineReachable?: boolean;
}>;

/** Cancellation acceptance does not prove that the Run's physical work stopped. */
export function isWorkflowRunStopPending(facts: WorkflowRunStopFacts): boolean {
    if (facts.state === 'cancel_requested') return true;
    return facts.state === 'cancelled'
        ? facts.workflowCustodyState === 'pending'
        : !isTerminalWorkflowRunState(facts.state) && facts.cancelRequested === true;
}

/** An unreachable Machine cannot currently carry out the accepted Stop. */
export function isWorkflowRunStopping(facts: WorkflowRunStopFacts): boolean {
    return facts.machineReachable !== false && isWorkflowRunStopPending(facts);
}

function presentWorkflowStop(facts: WorkflowFacts): WorkStatusPresentation {
    if (facts.machineStatus) return facts.machineStatus;
    return facts.machineReachable === false
        ? workStatus('disconnected', { bucket: 'offline', tone: 'neutral' }, facts.machineName
            ? t('workflows.run.stopWhenMachineReconnects', { machine: facts.machineName })
            : t('workflows.run.stopWhenMachineReconnectsUnknown'))
        : workStatus('stopping', { bucket: 'working', tone: 'neutral' }, t('workflows.run.stopping'));
}

export function isTerminalWorkflowInvocationLifecycle(lifecycle: WorkflowInvocationLifecycleV1): boolean {
    return STEP_STATUS[lifecycle].bucket === 'finished';
}

function presentWorkflow(state: string, shape: StatusShape, facts: WorkflowFacts): WorkStatusPresentation {
    // Tests whose setup stopped them say nothing about the app: news when unseen, never a failure's rose.
    if (facts.outcome === 'not_set_up' && !(facts.inAttentionWindow === true && facts.invocationAttentionRequired === true)) return {
        ...workStatus(facts.failureUnseen === true ? 'finished_unseen' : 'not_set_up', { bucket: 'finished', tone: 'neutral' }, facts.word,
            facts.failureUnseen === true ? 'update' : null), glyph: 'neutral' };
    if (facts.failureUnseen === true) return workStatus(state,
        { bucket: facts.inAttentionWindow === true && facts.invocationAttentionRequired === true ? 'needs_you' : shape.bucket, tone: 'danger' }, facts.word,
        facts.invocationAttentionRequired === true ? 'decision' : 'update');
    if (facts.inAttentionWindow === true) return workStatus(state,
        { bucket: 'needs_you', tone: 'attention' }, facts.word, 'decision');
    const outcome = facts.outcome;
    const terminal = shape.bucket === 'finished' || outcome === 'source_unavailable';
    if (!terminal && facts.machineStatus) return facts.machineStatus;
    if (!terminal && facts.machineReachable === false) return workStatus('disconnected', { bucket: 'offline', tone: 'neutral' }, facts.word);
    return workStatus(state, {
        bucket: terminal ? 'finished' : shape.bucket,
        tone: outcome === 'completed_with_failures' ? 'danger'
            : outcome === 'source_unavailable' || outcome === 'target_unavailable' ? 'attention'
                : facts.failureUnseen === false && shape.tone === 'danger' ? 'neutral' : shape.tone,
    }, facts.word);
}

/** Maps owner facts into shared presentation. Words and lifecycle decisions stay with their owners. */
export function resolveWorkStatusTone(input: WorkStatusInput): WorkStatusPresentation {
    switch (input.kind) {
        case 'task': {
            for (const bucket of HAPPIER_WORK_STATUS_BUCKETS) {
                const linked = input.facts.linkedStatuses.find(status => status.bucket === bucket);
                if (linked) return linked;
            }
            const category = input.facts.category;
            const bucket = category === 'started' ? 'working'
                : category === 'completed' || category === 'canceled' ? 'finished' : 'idle';
            return workStatus(category ?? 'unknown', { bucket, tone: 'neutral' }, input.facts.word
                ?? (category === null ? t('common.unknown') : t(`workStatus.buckets.${bucket}`)));
        }
        case 'action_operation': {
            const { state, observation, setupReview, reviewRequired, word } = input.facts;
            if (state === 'succeeded' || state === 'failed' || state === 'cancelled') {
                return workStatus(state, { bucket: 'finished', tone: state === 'failed' ? 'danger' : 'neutral' }, word);
            }
            if (setupReview || reviewRequired) return workStatus(state, { bucket: 'needs_you', tone: 'attention' }, word, 'approval');
            return observation === 'available'
                ? workStatus(state, { bucket: 'working', tone: 'neutral' }, word)
                : workStatus(state, { bucket: 'offline', tone: 'attention' }, word);
        }
        case 'health_notice': return workStatus('failing', { bucket: 'finished', tone: 'danger' }, input.facts.word);
        case 'deployment': {
            const { state, word } = input.facts;
            switch (state) {
                case 'queued': case 'running': return workStatus(state, { bucket: 'working', tone: 'neutral' }, word);
                // Uncertain or unverified outcomes ask the person to look; they never read as finished-healthy.
                case 'outcome_unknown': return workStatus(state, { bucket: 'needs_you', tone: 'attention' }, word);
                case 'running_unverified': return workStatus(state, { bucket: 'finished', tone: 'attention' }, word);
                case 'succeeded': return workStatus(state, { bucket: 'finished', tone: 'neutral' }, word);
                case 'failed': return workStatus(state, { bucket: 'finished', tone: 'danger' }, word);
                case 'cancelled': return workStatus(state, { bucket: 'finished', tone: 'neutral' }, word);
                // A step that has not run yet waits; a skipped step is level. Both keep their glyph slot.
                case 'pending': return { ...workStatus(state, { bucket: 'idle', tone: 'neutral' }, word), glyph: 'waiting' };
                case 'skipped': return { ...workStatus(state, { bucket: 'finished', tone: 'neutral' }, word), glyph: 'neutral' };
            }
        }
        case 'worker_update': {
            const { update } = input.facts;
            const word = describeWorkerUpdateState(update);
            const event = classifyWorkerUpdateEventV1(update);
            const asksNow = event === 'needs_you';
            if (input.facts.earlier && asksNow && update.ownerState !== 'failed' && update.ownerState !== 'dispatch_failed') {
                return workStatus(update.ownerState, { bucket: 'finished', tone: 'neutral' }, t('sessionWork.workerUpdate.state.neededYou'));
            }
            const failed = update.ownerState === 'failed' || update.ownerState === 'dispatch_failed';
            if (asksNow) return workStatus(update.ownerState, { bucket: 'needs_you', tone: 'attention' }, word, 'decision');
            if (event === 'stalled') return workStatus('disconnected', { bucket: 'offline', tone: 'neutral' }, word);
            if (update.workerKind === 'workflow_run') return presentWorkflow(update.ownerState, RUN_STATUS[update.ownerState], { word });
            if (update.ownerState === 'needs_input') return workStatus(update.ownerState, { bucket: 'needs_you', tone: 'attention' }, word, 'decision');
            if (update.ownerState === 'stalled') return workStatus('disconnected', { bucket: 'offline', tone: 'neutral' }, word);
            return workStatus(update.ownerState, { bucket: 'finished', tone: failed ? 'danger' : update.ownerState === 'timeout' ? 'attention' : 'neutral' }, word);
        }
        case 'workflow_run': {
            const facts = input.facts;
            // The Run lifecycle owns its headline; unresolved physical cleanup
            // remains separate custody and must not replace a terminal result.
            if (facts.state !== 'cancelled' && isWorkflowRunStopPending(facts)) return presentWorkflowStop(facts);
            // A stopped Run cannot still ask for a hold answer. A retained
            // attention window can lag the parent's terminal observation.
            // Taken by its computer, but no step has begun: it waits there for a free place.
            const state = facts.state === 'running' && facts.startWaitReason === WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1 ? 'waiting_for_capacity' : facts.state;
            const status = presentWorkflow(state, facts.state === 'waiting_for_review' && facts.inAttentionWindow === false
                ? DATE_WAIT : RUN_STATUS[facts.state], facts.state === 'cancelled'
                ? { ...facts, inAttentionWindow: false } : facts);
            const outcome = facts.outcome === 'completed_with_failures' ? true : facts.outcome === 'not_set_up' ? false : undefined;
            const additionalFacts = {
                ...(outcome === undefined ? {} : { failedOutcome: outcome }),
                ...(facts.state !== 'cancelled' && facts.heldStep && facts.viewerCanAct !== false ? { hasCurrentRequest: true as const } : {}),
            };
            if (facts.viewerCanAct !== false || status.tone !== 'attention') return { ...status, ...additionalFacts };
            const waiting = facts.state === 'waiting_for_review'
                || (status.bucket === 'needs_you' && RUN_STATUS[facts.state].bucket === 'working');
            return {
                ...workStatus(facts.state, { bucket: waiting ? 'idle' : RUN_STATUS[facts.state].bucket, tone: 'neutral' },
                    waiting ? t('workStatus.words.waiting') : status.word),
                ...additionalFacts,
            };
        }
        case 'workflow_step': {
            const facts = input.facts;
            if (facts.lifecycle === 'cancel_requested'
                || facts.runStopPending === true && !isTerminalWorkflowInvocationLifecycle(facts.lifecycle)) {
                return presentWorkflowStop(facts);
            }
            return presentWorkflow(facts.lifecycle, facts.lifecycle === 'waiting_for_review' && facts.inAttentionWindow === false
                ? DATE_WAIT : STEP_STATUS[facts.lifecycle], facts);
        }
        case 'session': {
            const { awareness, viewer, settled, word, archiving, requestFollowEvent, latestWorkerUpdate,
                currentRequest, currentRequestRef } = input.facts;
            const attentionType = input.facts.attentionType ?? null;
            const status = readUiSessionAwarenessWorkStatus({
                awareness: { ...awareness, viewer, archiving }, settled, describeArchivedStop: input.describeArchivedStop,
            });
            const actionable = attentionType !== null && inboxItemViewV1(attentionType) === 'needs_you';
            // A retained report can belong to an earlier turn while the Session works or waits for its owner now.
            const activeWork = status.bucket === 'working' || awareness.waitsForOwner
                || status.bucket === 'offline' && awareness.operational.primary === 'working';
            const outcome = !activeWork && latestWorkerUpdate?.ownerState === 'failed' ? { failedOutcome: true } : {};
            if (status.quietManualStanding && !actionable) {
                return { ...workStatus(status.state, status, t('status.keptInAttention'), attentionType), ...outcome, quietManualStanding: true };
            }
            const quietRequest = requestFollowEvent && !resolveFollowDeliveryV1({ policies: [{ preset: 'important' }], event: requestFollowEvent }).person.push;
            const hasCurrentRequest = actionable && (currentRequest || currentRequestRef
                || status.actionRequiredReason === 'request' || viewer?.attention.reasons.includes('user_action_required'));
            return {
                ...workStatus(status.state, {
                    bucket: actionable ? 'needs_you' : status.bucket === 'needs_you' ? 'idle' : status.bucket,
                    tone: status.tone === 'attention' && (!actionable || quietRequest) ? 'neutral' : status.tone,
                }, input.describeArchivedStop && awareness.lifecycle === 'archived' && status.state === 'stopped'
                    ? t('sessionWork.states.stopped') : word, attentionType),
                ...outcome,
                ...(hasCurrentRequest ? { hasCurrentRequest: true } : {}),
                ...(awareness.turnRetry || awareness.waitsForOwner && !actionable ? { informativeWord: true } : {}),
            };
        }
        case 'session_reports': {
            const { reports, word } = input.facts;
            const status = readSessionManagedSessionsPresentationV1(reports);
            const attentionType = reports.needsYou > 0
                ? status.state === 'permission_required' ? 'approval' : 'decision' : null;
            return workStatus(status.state ?? 'waiting', status, word, attentionType);
        }
        case 'machine': {
            const { online, needsYouCount, runningSessionCount, word } = input.facts;
            const managed = resolveManagedMachineWorkStatus(input.facts);
            if (managed) return managed;
            if (!online) {
                return workStatus(online === null ? 'unknown' : 'disconnected', { bucket: online === null ? 'idle' : 'offline', tone: 'neutral' }, word);
            }
            if (needsYouCount > 0) return workStatus('action_required', { bucket: 'needs_you', tone: 'attention' }, word, 'decision');
            if (runningSessionCount === 0 && input.facts.workSummary && input.facts.workSummary.kind !== 'denied') {
                const summary = input.facts.workSummary;
                if (summary.kind !== 'summary' || summary.summary.kind !== 'current' || summary.stale) {
                    return workStatus('unknown', { bucket: 'idle', tone: 'neutral' }, t('common.unknown'));
                }
                if (summary.summary.requesters.some(requester => requester.sessions + requester.tasks + requester.terminals > 0)) {
                    return workStatus('thinking', { bucket: 'working', tone: 'neutral' }, t('workStatus.buckets.working'));
                }
            }
            return workStatus(runningSessionCount > 0 ? 'thinking' : 'waiting', { bucket: runningSessionCount > 0 ? 'working' : 'idle', tone: 'neutral' }, word);
        }
        case 'workflow': {
            const { needsYouCount, hasActiveRun, word, lastRunStatus } = input.facts;
            const aggregate = needsYouCount > 0
                ? workStatus('action_required', { bucket: 'needs_you', tone: 'attention' }, word, 'decision')
                : workStatus(hasActiveRun ? 'running' : 'waiting', { bucket: hasActiveRun ? 'working' : 'idle', tone: 'neutral' }, word);
            if (!lastRunStatus || readWorkStatusPresentationRank(lastRunStatus) <= readWorkStatusPresentationRank(aggregate)) return aggregate;
            return needsYouCount > 0
                ? { ...lastRunStatus, bucket: 'needs_you', attentionType: aggregate.attentionType }
                : lastRunStatus;
        }
        case 'external_agent': {
            const { externalAgent, word } = input.facts;
            const indicator = externalAgent.indicator;
            const status = workStatus(externalAgent.state, {
                bucket: indicator === 'working' ? 'working' : indicator === 'action' ? 'needs_you' : indicator === 'ready' ? 'finished' : 'idle',
                tone: indicator === 'action' ? 'attention' : 'neutral',
            }, word);
            return { ...status, informativeWord: true };
        }
        case 'discussion': {
            const { attentionReason, attentionType } = input.facts;
            const actionable = attentionType !== null && inboxItemViewV1(attentionType) === 'needs_you';
            const name = input.facts.agentName?.trim() || null;
            const word = input.facts.word ?? (attentionReason === 'draft_waiting'
                ? name ? t('session.collaboration.discussion.home.draftWaitingNamed', { name }) : t('session.collaboration.discussion.home.draftWaiting')
                : attentionReason === 'approval_pending'
                    ? name ? t('session.collaboration.discussion.home.approvalPendingNamed', { name }) : t('session.collaboration.discussion.home.approvalPending')
                    : attentionReason === 'mentioned' ? t('session.collaboration.discussion.mentioned') : '');
            return workStatus(attentionReason ?? 'waiting', {
                bucket: actionable ? 'needs_you' : 'idle', tone: actionable ? 'attention' : 'neutral',
            }, word, attentionType);
        }
        case 'agent_activity': {
            // `waiting` is the one status that says a person is the blocker; a terminal status is
            // finished, a failure is danger and a timeout (interrupted, not chosen) is attention, as a
            // worker update's timeout reads; `unknown` claims neither working nor finished.
            const { status, isActive, word } = input.facts;
            if (input.facts.machineReachable === false && !isTerminalAgentActivityStatus(status)) {
                return workStatus('disconnected', { bucket: 'offline', tone: 'neutral' }, word);
            }
            if (status === 'waiting') return workStatus(status, { bucket: 'needs_you', tone: 'attention' }, word, 'decision');
            if (status === 'running' && isActive === false) return workStatus(status, { bucket: 'idle', tone: 'neutral' }, word);
            if (isInProgressAgentActivityStatus(status)) return workStatus(status, { bucket: 'working', tone: 'neutral' }, word);
            if (isTerminalAgentActivityStatus(status)) {
                return workStatus(status, { bucket: 'finished', tone: status === 'failed' ? 'danger' : status === 'timedOut' ? 'attention' : 'neutral' }, word);
            }
            return workStatus(status, { bucket: 'idle', tone: 'neutral' }, word);
        }
    }
}
