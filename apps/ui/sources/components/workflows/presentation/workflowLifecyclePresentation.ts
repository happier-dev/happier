import {
    isWorkflowInvocationInAttentionV1,
    WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1,
    type WorkflowInvocationLifecycleV1,
    type WorkflowProgressEnvelopeV1,
    type WorkflowRunStateV1,
    workflowWaitDateSettlementReasonV1,
    type WorkflowRunInvocationIndexV1,
    type WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { IconName } from '@/components/ui/icons/Icon';
import type { StatusPillVariant } from '@/components/ui/status/StatusPill';
import {
    isTerminalWorkflowInvocationLifecycle,
    isTerminalWorkflowRunState,
    isWorkflowRunStopping,
    isWorkflowRunStopPending,
    resolveWorkStatusTone,
    WORK_STATUS_PILL_VARIANT,
    type WorkStatusPresentation,
} from '@/components/work/status/resolveWorkStatusTone';
import { isSkippedScheduleDate, isWorkflowRunReviewWait, readWorkflowRunWorkStatusFacts, workflowLifecycleAwaitsDecision, workflowRunWaitingWord, type WorkflowRunWorkStatusContext, type WorkflowRunWorkStatusSummary } from '@/components/work/status/workflowWorkStatusFacts';
import { formatWorkflowWaitTime } from '@/sync/domains/workflows/workflowWaitDate';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { supportsWorkflowAnotherRoundV1 } from '@happier-dev/protocol/workflows';

export { isTerminalWorkflowRunState, isWorkflowRunStopping, isWorkflowRunStopPending };
export { workflowLifecycleAwaitsDecision };

/** The Run page and inline band consume the same boundary-resume availability. */
export function canResumeWorkflowRunBoundary(params: Readonly<{
    run: Pick<WorkflowRunSummaryV1, 'availability'>;
    canEdit: boolean;
}>): boolean {
    return params.canEdit && params.run.availability.resumeBoundary;
}

type WorkflowRunReplayAvailability = Readonly<{
    run: WorkflowRunSummaryV1;
    canEdit: boolean;
    hasAcceptedContext: boolean;
    source?: NonNullable<WorkflowRunGetResultV1['acceptedContext']>['source'];
    testStep?: WorkflowRunGetResultV1['testStep'];
    repeatExactly?: boolean;
    cancelRequested?: boolean;
    /**
     * The Run's Machine contact, when known. Run again repeats this Run on that Machine, so while it is unreachable
     * the replay would fail the same way: the page's one next step is its reconnect, not a second button.
     */
    machineReachable?: boolean;
    /** The Run's own computer is gone, and running again makes a new one: there is no reconnect to wait for. */
    makesNewMachine?: boolean;
}>;

function canReplayWorkflowRun(params: WorkflowRunReplayAvailability): boolean {
    return params.testStep === undefined && params.run.machineId !== null && (params.machineReachable !== false || params.makesNewMachine === true)
        && params.canEdit && params.hasAcceptedContext
        && !(params.source?.kind === 'repo' && params.source.commit !== undefined)
        && !isWorkflowRunStopPending({ ...params.run, cancelRequested: params.cancelRequested });
}

export type WorkflowRunReuseAvailability = Readonly<{
    /** The terminal Run can open the reuse review, including a fresh private period. */
    canOpenReuse: boolean;
    /** The reuse review can offer the accepted Run as an exact repeat. */
    canRepeatExactly: boolean;
    /** Its steps were changed while it ran, so it is repeated with its last or its first ones instead. */
    canRepeatChosenSteps: boolean;
}>;

export function resolveWorkflowRunReuseAvailability(
    params: WorkflowRunReplayAvailability,
): WorkflowRunReuseAvailability {
    const canOpenReuse = isTerminalWorkflowRunState(params.run.state) && canReplayWorkflowRun(params);
    return { canOpenReuse, canRepeatExactly: canOpenReuse && params.repeatExactly !== false,
        canRepeatChosenSteps: canOpenReuse && params.repeatExactly === false };
}

/** A Run in progress offers a replay only in its menu. */
export function canStartRunningWorkflowRunAgain(params: WorkflowRunReplayAvailability): boolean {
    return params.repeatExactly !== false && params.run.state === 'running' && canReplayWorkflowRun(params);
}

/**
 * The Machine page a failure points at: administrator access turned off, or a setup this Machine can't support
 * (a native prerequisite it doesn't have), which only a different setup changes.
 */
export type WorkflowFailureRemedy = 'configure_admin_access' | 'review_machine_setup';

/** The button that opens a failure's remedy, in the Run header and on the failed step alike. */
export function formatWorkflowFailureRemedyLabel(remedy: WorkflowFailureRemedy): string {
    return remedy === 'configure_admin_access' ? t('workflows.recovery.configureAdminAccess')
        : t('workflows.recovery.reviewMachineSetup');
}

/** The one action a Run's header leads with; every other eligible action stays secondary (UX §1, §3.3). */
export type WorkflowRunPrimaryAction = 'outcome' | 'resume' | 'run_again' | 'remedy' | 'start_machine' | 'stop' | null;

/**
 * One dominant action per state. A failed Run's way forward is to run it again, so Run again leads
 * there and See failures stays beside it, unless its failure names a Machine setting to change first
 * (running again unchanged would fail the same way). A finished Run leads with its outcome (Open
 * result, See failures); one that finished without a result to open stays calm, with no filled
 * primary. Resume keeps completed work, so it leads ahead of a replay.
 */
export function resolveWorkflowRunPrimaryAction(params: Readonly<{
    state: WorkflowRunStateV1;
    terminalOutcome: 'open_result' | 'see_failures' | 'result_absent' | null;
    canResume: boolean;
    canRunAgain: boolean;
    canStop: boolean;
    /** The failure's Machine-setting remedy, from the recovery presenter's typed reading. */
    remedy?: WorkflowFailureRemedy | null;
    /**
     * Resuming is decided elsewhere: its Machine is away, so the choices are not known until it reconnects, or the
     * failed step open beside the Run offers them.
     */
    resumeChoicesPending?: boolean;
    /** The page offers to start the Run's sleeping Machine; the Run goes on from there. */
    canStartMachine?: boolean;
}>): WorkflowRunPrimaryAction {
    if (params.state === 'failed') {
        if (params.remedy != null) return 'remedy';
        if (params.canResume) return 'resume';
        if (params.canRunAgain) return 'run_again';
    }
    if (params.canStartMachine === true && !params.canResume) return 'start_machine';
    if (params.terminalOutcome === 'result_absent') return null;
    if (params.terminalOutcome !== null) return 'outcome';
    if (params.canResume) return 'resume';
    if (params.state !== 'succeeded' && params.canRunAgain) return 'run_again';
    // An interrupted Run with nothing to resume moves on only by being stopped (then run again), so
    // Stop is its one primary (07 §6.1, FIN-DESIGN-REVIEW H3). While its Machine is away the resume choices are
    // not known yet: its next step is that Machine's return, which the page says, so Stop stays bordered (U8 R4 A4).
    return params.state === 'interrupted' && params.canStop && params.resumeChoicesPending !== true ? 'stop' : null;
}

/** Another round adds the authored continuation contract to ordinary replay eligibility. */
export function canStartWorkflowAnotherRound(params: WorkflowRunReplayAvailability & Readonly<{
    definition: Pick<WorkflowDefinitionV1, 'inputs'> | null;
    supportsAnotherRound?: boolean;
}>): boolean {
    return isTerminalWorkflowRunState(params.run.state) && canReplayWorkflowRun(params)
        && (params.definition ? supportsWorkflowAnotherRoundV1(params.definition) : params.supportsAnotherRound === true);
}

/**
 * The one neutral presenter for the managed Workflow invocation lifecycle.
 *
 * Parent Run state and per-invocation lifecycle are two different closed
 * contracts (UX §3.4). This module owns the second one only, and it owns it
 * completely: label and visual marker live here, while semantic tone delegates
 * to the shared Work presenter so
 * Run detail, Flow and the Workflows collection cannot drift apart or render
 * every lifecycle identically.
 *
 * Two rules are structural rather than stylistic:
 *
 * 1. **Colour is never the sole carrier.** Every lifecycle pairs its semantic
 *    colour with a distinct marker, so the difference survives monochrome,
 *    increased contrast and colour-blind reading.
 * 2. **Nothing here decides a lifecycle.** The value always comes from the
 *    canonical server projection; this module only describes it.
 *
 * Observed native-agent activity keeps its own separate owners
 * (`workflowStatusIcon.tsx` / `workflowStatusLabel.ts`): those render
 * `SessionWorkflowRunStatusV1`, an observation contract that deliberately
 * cannot represent managed lifecycle. They are not a competing mapping for this
 * one, and merging them would be exactly the status guesser plan 04 §3.1
 * forbids.
 */

/** The lifecycles the server's `attention: 'required'` predicate treats as actionable. */
export const WORKFLOW_ATTENTION_LIFECYCLES: readonly WorkflowInvocationLifecycleV1[] = WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1;

/**
 * What leads the status.
 *
 * `activity` means the canonical spinner: work this Run owns is genuinely in
 * flight right now. Everything else is a static glyph, because a spinner beside
 * settled or queued work claims motion that is not happening.
 */
export type WorkflowLifecycleMarker =
    | Readonly<{ kind: 'activity' }>
    | Readonly<{ kind: 'icon'; icon: IconName }>;

export type WorkflowLifecyclePresentation = Readonly<{
    lifecycle: WorkflowInvocationLifecycleV1;
    label: string;
    variant: StatusPillVariant;
    marker: WorkflowLifecycleMarker;
    /** Mirrors the server predicate; it is not a second attention decision. */
    attention: boolean;
    /** Settled: this row will not change again without an explicit new attempt. */
    terminal: boolean;
    /**
     * The row's Stop cause is the whole Run's: the page already says it once, so the row keeps its
     * mark and leaves the sentence to the page. A standalone step Stop (no pending Run stop) speaks for itself.
     */
    inheritsRunStop: boolean;
}>;

type WorkflowLifecycleShape = Readonly<{
    marker: WorkflowLifecycleMarker;
}>;

const ACTIVITY: WorkflowLifecycleMarker = { kind: 'activity' };

function icon(name: IconName): WorkflowLifecycleMarker {
    return { kind: 'icon', icon: name };
}

/** Work on a sleeping computer keeps its place but does not move. */
function markerOnMachine(marker: WorkflowLifecycleMarker, machineStatus: WorkStatusPresentation | null | undefined): WorkflowLifecycleMarker {
    return marker === ACTIVITY && machineStatus?.state === 'stopped' ? icon('pause-circle') : marker;
}

/**
 * The complete marker table. It is a record rather than a switch so a
 * Protocol addition fails to compile here — at the one owner — instead of
 * silently falling through to a neutral circle in three screens.
 */
const WORKFLOW_LIFECYCLE_SHAPES: Readonly<Record<WorkflowInvocationLifecycleV1, WorkflowLifecycleShape>> = {
    pending: { marker: icon('clock') },
    waiting_for_capacity: { marker: icon('hourglass') },
    admitting: { marker: ACTIVITY },
    running: { marker: ACTIVITY },
    waiting_for_approval: { marker: icon('hand') },
    waiting_for_review: { marker: icon('hand') },
    needs_attention: { marker: icon('warning-circle') },
    completed: { marker: icon('check-circle') },
    failed: { marker: icon('x-circle') },
    skipped: { marker: icon('minus-circle') },
    // Stopping is not yet stopped, but it is the same concept: like pause, the request and its end share
    // the ended mark and the word tells them apart. An outline square read as an empty checkbox (DESIGN-14 D6).
    cancel_requested: { marker: icon('stop-circle') },
    cancelled: { marker: icon('stop-circle') },
    outcome_uncertain: { marker: icon('question') },
    superseded: { marker: icon('arrow-clockwise') },
};

/**
 * What the row is, when its authored block is known. A held **Wait for you**
 * step shares the review hold's lifecycle but not its word (07 §6.2): it reads
 * "Waiting for you", and "Waiting for your review" stays reserved for review
 * holds. Tone, marker and attention are the lifecycle's and do not change.
 */
export type WorkflowInvocationLifecycleContext = Readonly<{
    blockKind?: string | null;
    inAttentionWindow?: false;
    machineReachable?: boolean;
    machineName?: string | null;
    /** The managed computer's own state while it is not running: work in flight on it stands still. */
    machineStatus?: WorkStatusPresentation;
    runStopPending?: boolean;
}>;

export function isWorkflowWaitForYouHold(
    lifecycle: WorkflowInvocationLifecycleV1,
    context?: WorkflowInvocationLifecycleContext,
): boolean {
    return lifecycle === 'waiting_for_review' && context?.blockKind === 'wait';
}

/** A step whose own Session waits without a permission request asks the person a question, not for an approval. */
export function isWorkflowQuestionHold(lifecycle: WorkflowInvocationLifecycleV1, progress: WorkflowProgressEnvelopeV1 | null | undefined): boolean {
    return lifecycle === 'waiting_for_approval' && progress?.execution?.kind === 'session' && progress.sessionPermissionPending !== true;
}

export function resolveWorkflowInvocationWorkStatus(
    lifecycle: WorkflowInvocationLifecycleV1,
    context?: WorkflowInvocationLifecycleContext,
): WorkStatusPresentation {
    const structural = classifyWorkflowInvocationCoverage(context?.blockKind) === 'structural';
    const quietWait = context?.inAttentionWindow === false && workflowLifecycleAwaitsDecision(lifecycle);
    const label = quietWait ? workflowRunWaitingWord()
        : structural && lifecycle === 'needs_attention'
        ? t('workflows.runState.interrupted')
        : isWorkflowWaitForYouHold(lifecycle, context)
        ? t('workflows.review.waitTitle')
        : t(`workflows.invocationState.${lifecycle}`);
    const attention = !quietWait && !structural && WORKFLOW_ATTENTION_LIFECYCLES.includes(lifecycle);
    return resolveWorkStatusTone({ kind: 'workflow_step', facts: { ...context, lifecycle, word: label, inAttentionWindow: attention,
        machineStatus: context?.runStopPending || WORKFLOW_LIFECYCLE_SHAPES[lifecycle].marker === ACTIVITY ? context?.machineStatus : undefined } });
}

export function describeWorkflowInvocationLifecycle(
    lifecycle: WorkflowInvocationLifecycleV1,
    context?: WorkflowInvocationLifecycleContext,
): WorkflowLifecyclePresentation & Pick<WorkflowRunStatePresentation, 'variant'> {
    const shape = WORKFLOW_LIFECYCLE_SHAPES[lifecycle];
    const status = resolveWorkflowInvocationWorkStatus(lifecycle, context);
    return {
        lifecycle,
        label: status.word,
        variant: WORK_STATUS_PILL_VARIANT[status.tone],
        marker: status.bucket === 'idle' && workflowLifecycleAwaitsDecision(lifecycle)
            ? WORKFLOW_LIFECYCLE_SHAPES.pending.marker : markerOnMachine(shape.marker, context?.machineStatus),
        attention: status.bucket === 'needs_you',
        terminal: isTerminalWorkflowInvocationLifecycle(lifecycle),
        inheritsRunStop: context?.runStopPending === true
            && (lifecycle === 'cancel_requested' || !isTerminalWorkflowInvocationLifecycle(lifecycle)),
    };
}

/**
 * The parent Run state — a different closed contract, mapped separately.
 *
 * It lives beside the invocation table rather than merged into it so both stay
 * exhaustive and neither can be used where the other belongs. Callers that
 * compose a terminal outcome sentence ("Completed with failures") pass their own
 * label; this owner never invents a terminal state the server did not report.
 */
export type WorkflowRunStatePresentation = Readonly<{
    state: WorkflowRunStateV1;
    label: string;
    variant: (typeof WORK_STATUS_PILL_VARIANT)[WorkStatusPresentation['tone']];
    marker: WorkflowLifecycleMarker;
    terminal: boolean;
    /** A known parent hold, or neutral attention when its reason is not projected. */
    attentionLabel: string | null;
}>;

/** Nothing is known about the app yet: an open, broken ring instead of a verdict (QA lab `qsetup`). */
export const NOT_SET_UP_MARKER: WorkflowLifecycleMarker = icon('circle-dashed');

const WORKFLOW_RUN_STATE_SHAPES: Readonly<Record<
    WorkflowRunStateV1,
    Readonly<{ marker: WorkflowLifecycleMarker }>
>> = {
    queued: { marker: icon('clock') },
    claimed: { marker: ACTIVITY },
    running: { marker: ACTIVITY },
    succeeded: { marker: icon('check-circle') },
    failed: { marker: icon('x-circle') },
    cancelled: { marker: icon('stop-circle') },
    pause_requested: { marker: icon('pause-circle') },
    paused: { marker: icon('pause-circle') },
    interrupted: { marker: icon('warning-circle') },
    waiting_for_review: { marker: icon('hand') },
    expired: { marker: icon('hourglass') },
    dispatch_failed: { marker: icon('warning') },
    skipped: { marker: icon('minus-circle') },
    missed: { marker: icon('minus-circle') },
    outcome_uncertain: { marker: icon('question') },
};

type WorkflowPoolCapacityWait = NonNullable<WorkflowProgressEnvelopeV1['poolCapacityWait']>;

/**
 * What a step row says when its outcome's owner knows more than its lifecycle: a reviewer's coverage, a test's
 * outcome. It replaces the lifecycle's word and mark everywhere the row is drawn.
 */
export type WorkflowRecordedStatus = Pick<WorkflowLifecyclePresentation, 'label' | 'variant' | 'marker'> & Readonly<{
    /** For the opened step's header, where `label` isn't the right length: the whole sentence, or the word alone when the cause stands below it. */
    detail?: string;
    /** Why, where the word alone leaves it open: a step's row says `detail` beside its name and this on a line of its own. */
    reason?: string;
    /** The mark alone doesn't say it, so a row that shows only marks says this one's word too. */
    named: boolean;
}>;

/** What fits beside a step's name when its row says the reason below it. */
export function describeWorkflowStatusBesideName(status: WorkflowRecordedStatus | undefined): WorkflowRecordedStatus | undefined {
    return status?.reason === undefined || status.detail === undefined ? status : { ...status, label: status.detail };
}

/** A Wait's date where it says more than the lifecycle: one only the date ends, and one its date ended. */
export function describeWorkflowWaitDateStatus(
    lifecycle: WorkflowInvocationLifecycleV1,
    wait: WorkflowProgressEnvelopeV1['wait'],
): WorkflowRecordedStatus | null {
    if (wait?.waitEndsAt === undefined) return null;
    const time = formatWorkflowWaitTime(wait.waitEndsAt);
    if (lifecycle === 'waiting_for_review' && wait.dateOnly) return { variant: 'neutral', marker: WORKFLOW_LIFECYCLE_SHAPES.pending.marker, named: true,
        label: t('workflows.review.waitUntil', { time }), detail: t('workflows.review.waitingUntil', { time }) };
    switch (workflowWaitDateSettlementReasonV1(lifecycle, wait)) {
        case 'wait_expired': return { variant: 'neutral', marker: WORKFLOW_LIFECYCLE_SHAPES.skipped.marker, named: true, label: t('workflows.review.noAnswer') };
        case 'wait_date_reached': return { variant: 'neutral', marker: WORKFLOW_LIFECYCLE_SHAPES.completed.marker, named: true, label: t('workflows.review.waitedUntil', { time }) };
        default: return null;
    }
}

/** Two computers by name still fit one line of a phone. */
const ROOM_WAIT_NAMES = 2;

/** What this device knows of the computers a step waits for. */
export type WorkflowRoomWaitMachines = Readonly<{ names: Readonly<Record<string, string>>; offlineIds: readonly string[] }>;
const NO_ROOM_WAIT_MACHINES: WorkflowRoomWaitMachines = { names: {}, offlineIds: [] };

/** Why the computers of a step's pool can't take it: "Studio is busy · Laptop reached its session limit". */
export function describeWorkflowRoomWaitReason(wait: WorkflowPoolCapacityWait, machines: WorkflowRoomWaitMachines = NO_ROOM_WAIT_MACHINES): string {
    const machineNames = machines.names;
    // The Home sends the same word for a computer that is off.
    const readCause = ({ machineId, reason }: WorkflowPoolCapacityWait['blockers'][number]) => reason === 'session_target_reached' ? 'sessionLimit'
        : machines.offlineIds.includes(machineId) ? 'offline' : 'busy';
    return (['busy', 'offline', 'sessionLimit'] as const).flatMap(key => {
        const blocked = wait.blockers.filter(blocker => readCause(blocker) === key);
        if (blocked.length === 0) return [];
        const named = blocked.flatMap(({ machineId }) => machineNames[machineId] ?? []).slice(0, ROOM_WAIT_NAMES);
        const more = blocked.length - named.length;
        const names = named.length === 0 ? t('workflows.run.roomWait.unnamed', { count: more })
            : joinList(more === 0 ? named : [...named, t('workflows.run.roomWait.more', { count: more })]);
        return [t(`workflows.run.roomWait.${key}`, { names, count: blocked.length })];
    }).join(' · ');
}

/** A step that waits for a computer of its pool. The Workflow's own limit keeps the lifecycle's word. */
export function describeWorkflowRoomWaitStatus(
    lifecycle: WorkflowInvocationLifecycleV1,
    wait: WorkflowPoolCapacityWait | undefined,
    machines?: WorkflowRoomWaitMachines,
): WorkflowRecordedStatus | null {
    if (lifecycle !== 'waiting_for_capacity' || wait === undefined) return null;
    const title = t('workflows.run.roomWait.title');
    const reason = describeWorkflowRoomWaitReason(wait, machines);
    return { variant: 'neutral', marker: WORKFLOW_LIFECYCLE_SHAPES.waiting_for_capacity.marker, named: true,
        label: `${title} · ${reason}`, detail: title, reason };
}

/** The computers those sentences name. */
export function listWorkflowRoomWaitMachineIds(
    invocations: readonly Pick<WorkflowRunInvocationIndexV1, 'id' | 'lifecycle'>[],
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1> | undefined,
): readonly string[] {
    return invocations.flatMap(({ id, lifecycle }) => lifecycle !== 'waiting_for_capacity' ? []
        : progressById?.get(id)?.poolCapacityWait?.blockers.map(blocker => blocker.machineId) ?? []);
}

export function describeWorkflowRunState(
    run: WorkflowRunStateV1 | WorkflowRunWorkStatusSummary,
    context?: WorkflowRunWorkStatusContext,
): WorkflowRunStatePresentation {
    const summary = typeof run === 'string' ? { state: run } : run;
    const facts = readWorkflowRunWorkStatusFacts(summary, context);
    const { state } = summary;
    const shape = WORKFLOW_RUN_STATE_SHAPES[isSkippedScheduleDate(summary) ? 'skipped' : state];
    const status = resolveWorkStatusTone({ kind: 'workflow_run', facts });
    return {
        state,
        label: status.word,
        variant: WORK_STATUS_PILL_VARIANT[status.tone],
        // A known hold does not claim starting motion while the parent summary
        // catches up. A running parent may still own concurrent work.
        marker: facts.inAttentionWindow === true && (state === 'queued' || state === 'claimed' || context?.approvalOnly === true)
            ? WORKFLOW_RUN_STATE_SHAPES.waiting_for_review.marker
            // A Run that finished with failed steps isn't a success, and didn't fail as a whole either.
            : facts.outcome === 'completed_with_failures' ? icon('warning-circle')
            : facts.outcome === 'not_set_up' ? NOT_SET_UP_MARKER
            : isWorkflowRunReviewWait({ state, invocationAttentionRequired: facts.invocationAttentionRequired }, facts.inAttentionWindow)
                ? WORKFLOW_RUN_STATE_SHAPES.queued.marker
            // Nothing starts on an offline Machine: the Run waits for it, as a queued one does.
            : state === 'claimed' && status.state === 'disconnected' ? WORKFLOW_RUN_STATE_SHAPES.queued.marker
            : markerOnMachine(shape.marker, facts.machineStatus),
        terminal: isTerminalWorkflowRunState(state) && !isWorkflowRunStopPending(facts),
        attentionLabel: state === 'waiting_for_review' && facts.inAttentionWindow !== false ? t('workflows.review.waitTitle')
            : status.bucket === 'needs_you' ? t('workStatus.buckets.needs_you') : null,
    };
}

/**
 * How a physical attempt counter reads to a person.
 *
 * The index counts attempts from zero as a canonical decimal string; people
 * count from one. Activity rows, Flow occurrences, the selected detail and
 * their accessible names all read this one owner, so a retried step is
 * "Attempt 2" everywhere. The counter is 64-bit on the server, so it is
 * incremented as a BigInt and never passed through a JS number.
 */
export function describeWorkflowInvocationAttempt(attempt: string, lastAttempt?: string): Readonly<{
    label: string;
    /** True for every attempt after the first, which is the only one worth calling out. */
    retried: boolean;
}> {
    const ordinal = /^\d+$/.test(attempt) ? BigInt(attempt) + 1n : null;
    const total = lastAttempt !== undefined && /^\d+$/.test(lastAttempt) ? BigInt(lastAttempt) + 1n : null;
    return {
        label: ordinal !== null && total !== null && total >= ordinal
            ? t('workflows.run.attemptOfTotal', { attempt: ordinal.toString(), total: total.toString() })
            : t('workflows.run.attempt', { attempt: ordinal?.toString() ?? attempt }),
        retried: attempt !== '0',
    };
}

/** Classification comes from the frozen definition/opened runtime structure owner. */
export type WorkflowInvocationCoverageKind = 'executable' | 'structural' | 'unknown';

/** The invocation structure and its status share one executable/structural classification. */
export function classifyWorkflowInvocationCoverage(blockKind: string | null | undefined, isFrame = false): WorkflowInvocationCoverageKind {
    if (isFrame) return 'structural';
    if (blockKind === undefined || blockKind === null) return 'unknown';
    return blockKind === 'step' || blockKind === 'action' || blockKind === 'wait' || blockKind === 'code' ? 'executable' : 'structural';
}

/** Structural stop custody is not a request for the person to review a step. */
export function isWorkflowAttentionInvocation(
    invocation: Pick<WorkflowRunInvocationIndexV1, 'lifecycle' | 'waitDateOnly'>,
    coverageKind: WorkflowInvocationCoverageKind | undefined,
    runState?: WorkflowRunStateV1,
    cancelRequested?: boolean,
): boolean {
    return cancelRequested !== true && runState !== 'cancelled' && coverageKind === 'executable' && isWorkflowInvocationInAttentionV1(invocation);
}

/** Observed leaf counts are not totals until the read and classification are complete. */
export type WorkflowRunCoverage = Readonly<{
    observedLeafCounts: Readonly<{ completed: number; failed: number; attention: number }>;
    coverage: 'partial' | 'complete';
    knownFailure: boolean;
    approvalOnly?: true;
}>;

function compareDecimalAttempts(left: string, right: string): number {
    let li = 0;
    while (li < left.length - 1 && left.charCodeAt(li) === 48) li += 1;
    let ri = 0;
    while (ri < right.length - 1 && right.charCodeAt(ri) === 48) ri += 1;
    const lLen = left.length - li;
    const rLen = right.length - ri;
    if (lLen !== rLen) return lLen - rLen;
    for (let i = 0; i < lLen; i += 1) {
        const diff = left.charCodeAt(li + i) - right.charCodeAt(ri + i);
        if (diff !== 0) return diff;
    }
    return 0;
}

/** One current physical attempt per invocation slot. */
export function indexCurrentWorkflowInvocationSlots<T extends Pick<WorkflowRunInvocationIndexV1, 'parentRecordId' | 'memberOrdinal' | 'attempt'>>(
    invocations: readonly T[],
): ReadonlyMap<string, T> {
    const currentBySlot = new Map<string, T>();
    for (const invocation of invocations) {
        const slot = invocation.parentRecordId === null
            ? `\u0000${invocation.memberOrdinal}`
            : `${invocation.parentRecordId}\u0001${invocation.memberOrdinal}`;
        const current = currentBySlot.get(slot);
        if (current === undefined || compareDecimalAttempts(invocation.attempt, current.attempt) > 0) {
            currentBySlot.set(slot, invocation);
        }
    }
    return currentBySlot;
}

/**
 * The attempt a step's card stands for: the newest one of the same occurrence. A Resume may give a step
 * a new parent row, so an occurrence is recognised by where it stands, never by its parent. Without a
 * selected row, several occurrences (the items of a loop) have no one attempt that speaks for them.
 */
export function resolveCurrentWorkflowAttempt<T extends Readonly<{ attempt?: string }>>(
    rows: readonly T[],
    selected: T | undefined,
    sameOccurrence: (left: T, right: T) => boolean,
): T | undefined {
    const anchor = selected ?? rows[0];
    if (anchor === undefined) return undefined;
    let newest = anchor;
    let ambiguous = false;
    for (const row of rows) {
        if (row === anchor) continue;
        if (!sameOccurrence(anchor, row)) {
            if (selected === undefined) return undefined;
            continue;
        }
        const difference = compareDecimalAttempts(row.attempt ?? '0', newest.attempt ?? '0');
        if (difference > 0) {
            newest = row;
            ambiguous = false;
        } else if (difference === 0) ambiguous = true;
    }
    return ambiguous ? selected : newest;
}

export function summarizeWorkflowInvocationCoverage(
    invocations: readonly Pick<WorkflowRunInvocationIndexV1, 'id' | 'parentRecordId' | 'memberOrdinal' | 'attempt' | 'lifecycle'>[],
    evidence: Readonly<{
        kindsByInvocationId: ReadonlyMap<string, WorkflowInvocationCoverageKind>;
        historyComplete: boolean;
        runState?: WorkflowRunStateV1;
        cancelRequested?: boolean;
        knownFailure?: boolean;
        permissionInvocationId?: string;
    }>,
): WorkflowRunCoverage {
    const currentBySlot = indexCurrentWorkflowInvocationSlots(invocations);
    let completed = 0;
    let failed = 0;
    let attention = 0;
    let awaitingApproval = false;
    let otherWork = false;
    let coverage: WorkflowRunCoverage['coverage'] = evidence.historyComplete ? 'complete' : 'partial';
    let knownFailure = evidence.knownFailure === true || evidence.runState === 'failed';
    for (const invocation of currentBySlot.values()) {
        if (invocation.lifecycle === 'superseded') continue;
        if (invocation.lifecycle === 'failed') knownFailure = true;
        const kind = evidence.kindsByInvocationId.get(invocation.id) ?? 'unknown';
        if (kind === 'unknown') coverage = 'partial';
        if (kind !== 'executable') continue;
        if (invocation.lifecycle === 'completed') completed += 1;
        if (invocation.lifecycle === 'failed') failed += 1;
        if (isWorkflowAttentionInvocation(invocation, kind, evidence.runState, evidence.cancelRequested)) attention += 1;
        if (invocation.lifecycle === 'waiting_for_approval' && invocation.id !== evidence.permissionInvocationId) awaitingApproval = true;
        else if (invocation.lifecycle !== 'pending' && !isTerminalWorkflowInvocationLifecycle(invocation.lifecycle)) otherWork = true;
    }
    return { observedLeafCounts: { completed, failed, attention }, coverage, knownFailure,
        ...(coverage === 'complete' && awaitingApproval && !otherWork ? { approvalOnly: true as const } : {}) };
}
