import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { InternalTaskBaseUnavailableV1, InternalTaskStartAdmissionV1, InternalTaskStartBaseV1 } from '@happier-dev/plugin-sdk/protocol';
import type {
    PluginActionInputById,
    PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import { ActionFailureCauseV1Schema, isPluginError } from '@happier-dev/plugin-sdk/errors';
import { completeSessionInputLifecycleV1, runSessionInputDestinationV1, spawnSessionInputDestinationV1, projectSessionInputLifecycleFailureV1, projectSessionInputSpawnFailureV1, isSessionInputClearlyRefusedV1,
    bindPlanWithAPanelSubjectsV1, PortableComposerAttachmentV1Schema, SessionServerStartSpawnDraftV1Schema, projectSessionSpawnNewActionInputV2, type SessionId, type SessionSpawnManagerV1 } from '@happier-dev/plugin-sdk/sessions';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { canRetryTriageOutsideTakeV1, type TriageEntrySessionDeliveryFailureV1, type TriageStartEntrySessionInputV1,
    type TriageStartEntrySessionOpenPendingV1 } from '../actions/entrySessionProtocol.js';
import type { TriageOutsideTakeRefusalRowV1, TriageOutsideTaskTakeV1Schema } from '../actions/taskTakeProtocol.js';
import type { TriageSessionDeliveryFailureDetailV1 } from '../actions/configuredActionRunProtocol.js';
import type { TriageNewSessionFailureV1 } from '../ui/header/newSessionSeedCommand.js';

import { TRIAGE_DISPLAY_NAME } from '../displayName.js';
import { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '../composer/attachmentValue.js';
import { sameTriageEntryReference } from '../corpus/identity/components.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import { triageEntrySessionTitle, type TriageEntrySessionLinkDisplayV1 } from './entrySessionLinks.js';
import {
    deliverEntrySessionInput,
    planEntrySessionInput,
    type TriageEntrySessionDeliveryOutcomeV1,
    type TriageEntrySessionDeliveryRequestV1,
} from './entrySessionDelivery.js';
import { openLinkedSession, type TriageSessionActionInvokerV1 } from './entrySessionOpen.js';
import {
    materializationDirectory,
    materializationWorkspaceFacts,
    resolveEntrySessionWorkspace,
    TRIAGE_WORKSPACE_MODE_MATERIALIZATION_V1,
    TRIAGE_WORKSPACE_PREPARATION_REFUSED_V1,
    type TriageEntrySessionWorkspaceFactsV1,
    type TriageResolvedMaterializationV1,
    type TriageReviewWorkspacePreparationDepsV1,
    type TriageWorkspaceMaterializationV1,
    type TriageWorkspaceModeV1,
    type TriageWorkspacePreparationFailureV1,
} from './entrySessionWorkspace.js';

export type {
    TriageEntrySessionWorkspaceFactsV1,
    TriageResolvedMaterializationV1,
    TriageReviewWorkspacePreparationRequestV1,
    TriageWorkspaceMaterializationV1,
    TriageWorkspaceModeV1,
    TriageWorkspacePreparationFailureV1,
} from './entrySessionWorkspace.js';
export type { TriageEntrySessionLinkDisplayV1 } from './entrySessionLinks.js';
export type {
    TriageEntrySessionDeliveryOutcomeV1,
    TriageEntrySessionDeliveryRequestV1,
} from './entrySessionDelivery.js';

type SessionSpawnInput = PluginActionInputById['session.spawn_new'];
type HomeSessionSpawnRequestV1 = Omit<
    Extract<SessionSpawnInput, { sessionPlacement: { kind: 'home' } }>,
    'creationKey' | 'initialInput' | 'title'
>;

/**
 * The generic spawn members a Triage start may choose, and no others.
 *
 * `creationKey` and `directory` are owned here so one start has exactly one
 * identity and one working directory. The three below are structurally absent
 * because a Triage start is routing, not Session authoring: a caller's own title
 * (this owner names the Session after its entry), startup instructions this plugin does not own, and a second
 * checkout draft competing with the source-owned preparation.
 *
 * Neither legacy `initialMessage` nor caller-supplied `initialInput` is
 * admitted. Once the Session exists and its durable Triage link has committed,
 * the start owner sends the pressed action's resolved Prompt Library body and
 * declared entry attachments through the one canonical Session-input Action
 * (`PLAN.md` §0a A4/A4a). Orchestrate this may include a labelled entry brief in
 * the user's editable prompt (owner amendment r0.5-X). The declared `entry`
 * attachment still supplies authoritative facts at dispatch time.
 */
const PROHIBITED_SPAWN_MEMBERS = [
    'title',
    'initialMessage',
    'initialInput',
    'agentSessionStartupInstructionsV1',
    'checkoutCreationDraft',
] as const;

export type TriageSessionSpawnRequestV1 = Extract<
    TriageStartEntrySessionInputV1['destination'], { kind: 'new' }
>['spawn'] | HomeSessionSpawnRequestV1;

function isHomeSpawn(spawn: TriageSessionSpawnRequestV1): spawn is HomeSessionSpawnRequestV1 {
    return 'sessionPlacement' in spawn && spawn.sessionPlacement?.kind === 'home';
}

/**
 * Strips the prohibited members even when a caller carried them in an
 * unnarrowed value. The type says a caller cannot bypass the canonical initial
 * input planner or seed a second workspace; this makes the running code say it
 * too.
 */
function withoutProhibitedSpawnMembers<T extends TriageSessionSpawnRequestV1>(
    spawn: T,
): Omit<T, (typeof PROHIBITED_SPAWN_MEMBERS)[number]> {
    const candidate: T & Partial<Record<(typeof PROHIBITED_SPAWN_MEMBERS)[number], unknown>> = { ...spawn };
    for (const member of PROHIBITED_SPAWN_MEMBERS) delete candidate[member];
    return candidate;
}

export type TriageEntrySessionDestinationV1 =
    | Readonly<{ kind: 'existing'; sessionId: SessionId; serverId?: string;
        /** Internal accepted-Session projection; never a caller-supplied path choice. */
        workspace?: TriageEntrySessionWorkspaceFactsV1;
        /** Set only after the selected source's native read-only checkout verification. */
        verifiedReviewWorkspace?: true }>
    | Readonly<{
        kind: 'new';
        creationKey: string;
        spawn: TriageSessionSpawnRequestV1;
        materialization: TriageWorkspaceMaterializationV1;
    }>
    | Extract<TriageStartEntrySessionInputV1['destination'], { kind: 'crew' }>;

/**
 * A bulk owner may retain the final navigation while it finishes the rest of a
 * unit or batch. Omitting this keeps the ordinary single-entry contract:
 * link, deliver, then immediately open.
 */
export type TriageEntrySessionFinalOpenV1 = 'deferred' | 'suppressed';

export type TriageSessionStartRequestV1 = Readonly<{
    manager?: SessionSpawnManagerV1;
    entryRef?: TriageEntryRefV1;
    /**
     * The entry as the caller's device-local projection rendered it. The link
     * freezes a display path from it; nothing durable holds one to read.
     */
    display?: TriageEntrySessionLinkDisplayV1;
    /**
     * What the pressed action declared it needs on disk. It is the gate's ONE
     * input: the entry's workflow subject decided which actions were offered at
     * all, and re-deciding here from the subject a second time is what let the
     * surface and the gate disagree about one press.
     */
    workspaceMode: TriageWorkspaceModeV1;
    destination: TriageEntrySessionDestinationV1;
    /** The Task start admission retained across a creation retry. */
    taskStart?: InternalTaskStartAdmissionV1;
    /** ORC r0.5-X: birth planning uses the final prompt delivered after linking. */
    orchestrate?: true;
    /**
     * What the pressed action configured to deliver once the Session exists.
     *
     * Absent means the press delivers nothing through this start — a `compose`
     * action, whose whole point is that the reader looks first, places its text
     * and attachment in that Session's own composer and sends nothing.
     */
    delivery?: TriageEntrySessionDeliveryRequestV1;
    /**
     * Retains the generic final-open phase for the caller that owns a real
     * batch. `deferred` means that caller opens this exact linked Session after
     * its remaining unit work settles; `suppressed` means the batch has no
     * honest single Session to open. Ordinary starts omit it and still open.
     */
    finalOpen?: TriageEntrySessionFinalOpenV1;
}>;

/** Legacy entry callers keep their required identity; repository handoffs have none. */
export type TriageEntrySessionStartRequestV1 = TriageSessionStartRequestV1 & Readonly<{
    entryRef: TriageEntryRefV1;
    display: TriageEntrySessionLinkDisplayV1;
}>;

export type TriageEntrySessionRejectionReasonV1 = Extract<
    import('../actions/entrySessionProtocol.js').TriageStartEntrySessionResultV1, { type: 'rejected' }
>['reason'];

export type TriageEntrySessionDispositionV1 = ReturnType<
    typeof import('../actions/entrySessionProtocol.js').TriageEntrySessionDispositionV1Schema.parse
>;

type TriageTaskClaimReceiptV1 = import('../actions/entrySessionProtocol.js').TriageTaskClaimReceiptV1;
type TodoOutsideTakeFailureV1 = import('@happier-dev/plugin-sdk/protocol').TodoOutsideTakeFailureV1;
type AttachmentClaim = Readonly<{ entryRef: TriageEntryRefV1; receipt: TriageTaskClaimReceiptV1; claimOwnedByCall?: true }>;
type TaskReleaseFailure = NonNullable<TriageStartEntrySessionOpenPendingV1['taskReleaseFailures']>[number];

type EmptySessionRestart = Readonly<{
    restartRequired: true;
    cleanupFailure?: TriageNewSessionFailureV1;
}>;

export type TriageEntrySessionStartResultV1 = (
    | Readonly<{
        type: 'opened';
        sessionId: SessionId;
        disposition: TriageEntrySessionDispositionV1;
        workspace: TriageEntrySessionWorkspaceFactsV1;
        /** The Message-send owner's own verdict on the structured delivery. */
        delivery: TriageEntrySessionDeliveryOutcomeV1;
    }>
    | Readonly<{
        /** Linked and delivered; this caller explicitly retained final navigation. */
        type: 'linked';
        sessionId: SessionId;
        disposition: TriageEntrySessionDispositionV1;
        workspace: TriageEntrySessionWorkspaceFactsV1;
        delivery: TriageEntrySessionDeliveryOutcomeV1;
        finalOpen: TriageEntrySessionFinalOpenV1;
    }>
    | Readonly<{
        type: 'linkPending';
        taskStart?: InternalTaskStartAdmissionV1;
        takeRefusal?: string;
        baseUnavailable?: InternalTaskBaseUnavailableV1;
        outsideTake?: TodoOutsideTakeFailureV1;
        failure?: TriageNewSessionFailureV1;
        sessionId: SessionId;
        disposition: TriageEntrySessionDispositionV1;
        workspace: TriageEntrySessionWorkspaceFactsV1;
        delivery?: TriageEntrySessionDeliveryOutcomeV1;
    }> & Partial<EmptySessionRestart>
    | Readonly<{
        type: 'openPending';
        retryDelivery?: true;
        takeExpectedVersion?: number;
        taskReleaseFailures?: readonly TaskReleaseFailure[];
        failure?: TriageNewSessionFailureV1;
        sessionId: SessionId;
        disposition: TriageEntrySessionDispositionV1;
        workspace: TriageEntrySessionWorkspaceFactsV1;
        delivery: TriageEntrySessionDeliveryOutcomeV1;
    }> & Partial<EmptySessionRestart>
    | Readonly<{
        type: 'creationPending';
        creationKey: string;
        outcome: 'accepted' | 'unknown';
        workspace: TriageEntrySessionWorkspaceFactsV1;
        taskStart?: InternalTaskStartAdmissionV1;
    }>
    | Readonly<{
        type: 'creationFailed';
        failureCode: Extract<PluginActionResultById['session.spawn_new'], { type: 'error' }>['code'];
        failureCause?: ReturnType<typeof ActionFailureCauseV1Schema.parse>;
        spawnFailure: JsonValue;
        committedSessionId?: SessionId;
        taskStart?: InternalTaskStartAdmissionV1;
        creationKey: string;
        workspace: TriageEntrySessionWorkspaceFactsV1;
    }>
    | Readonly<{
        type: 'workspacePreparationFailed';
        failure?: TriageNewSessionFailureV1;
        reason: TriageWorkspacePreparationFailureV1['reason'];
        retryable: boolean;
    }>
    | Readonly<{ type: 'rejected'; reason: TriageEntrySessionRejectionReasonV1 }>
) & Readonly<{
    serverId?: string;
    outsideTakeRefusals?: readonly TriageOutsideTakeRefusalRowV1[];
    deliveryResult?: PluginActionResultById['session.message.send'];
    deliveryFailure?: TriageEntrySessionDeliveryFailureV1;
    linkTag?: string;
    taskClaim?: TriageTaskClaimReceiptV1;
}>;

export type TriageEntrySessionDepsV1 = Readonly<{
    /** The composed source/corpus relationship owner supplied by the invocation. */
    linkSession: (input: Readonly<{
        entryRef: TriageEntryRefV1; display: TriageEntrySessionLinkDisplayV1;
        sessionId: string; sourceInstanceId?: string; taskStart?: InternalTaskStartAdmissionV1;
    }>) => Promise<Readonly<{ status: 'linked'; linkTag?: string; taskClaim?: TriageTaskClaimReceiptV1; claimOwnedByCall?: true; taskStartBase?: InternalTaskStartBaseV1 }
        | { status: 'failed'; failure?: TriageNewSessionFailureV1; takeRefusal?: string; baseUnavailable?: InternalTaskBaseUnavailableV1 }>>;
    keepSessionOnOutsideTakeRefusal?: true;
    takeOutsideTask?: (sessionId: SessionId) => Promise<
        Readonly<{ status: 'taken'; receipt: TriageTaskClaimReceiptV1; claimOwnedByCall?: true }> | TodoOutsideTakeFailureV1>;
    takeOutsideAttachment?: (
        sessionId: SessionId, attachment: TriageEntrySessionDeliveryRequestV1['attachments'][number],
        take: ReturnType<typeof TriageOutsideTaskTakeV1Schema.parse>, deliveryKey: string,
    ) => ReturnType<NonNullable<TriageEntrySessionDepsV1['takeOutsideTask']>>;
    releaseTaskClaim?: (sessionId: SessionId, receipt: TriageTaskClaimReceiptV1, entryRef?: TriageEntryRefV1) => Promise<
        { kind: 'released'; version: number } | { kind: 'failed'; code: string }>;
    taskDraft?: Readonly<{
        apply(): Promise<boolean>;
        onReleaseFailure(failure: TriageNewSessionFailureV1): void;
    }>;
    execute: TriageSessionActionInvokerV1;
    onDeliveryFailure?: (detail: TriageSessionDeliveryFailureDetailV1) => void;
    /**
     * The selected source contribution's admitted preparation operation and the
     * host execution for it. Absent when nothing about the current selection can
     * prepare a worktree; a pull-request Fix then fails closed rather than
     * reaching for another route.
     */
    prepareReviewWorkspace?: TriageReviewWorkspacePreparationDepsV1;
    signal?: AbortSignal;
}>;

/**
 * Link, then deliver, then open — unless the batch owner retained final open.
 *
 * The delivery sits between the link and the open on purpose (`PLAN.md` §0a
 * A4a). Opening a Session navigates the client away from Triage and retires the
 * surface that used to be responsible for delivering; a send that runs first
 * cannot be lost to that navigation, and the open is the last thing that
 * happens rather than the thing that pre-empts the work.
 *
 * A delivery outcome never changes the start's own verdict. The Session exists,
 * is linked and opens whatever admission said; the two facts are reported side
 * by side so a reader is never told the start failed because their prompt was
 * refused, nor told everything worked when it was.
 */
type LinkedSessionDeliveryInput = Readonly<{
    sessionId: SessionId;
    serverId?: string;
    disposition: TriageEntrySessionDispositionV1;
    workspace: TriageEntrySessionWorkspaceFactsV1;
    taskStart?: InternalTaskStartAdmissionV1;
    delivery?: TriageEntrySessionDeliveryRequestV1;
    settledDelivery?: Exclude<TriageEntrySessionDeliveryOutcomeV1, 'outcomeUnknown'>;
    finalOpen?: TriageEntrySessionFinalOpenV1;
}>;

/** Source preparation and links surround the Session owner's one destination
 * lifecycle; initial creation and same-key creation retries share its verdict. */
async function completeEntrySessionDestination(
    deps: TriageEntrySessionDepsV1,
    input: Omit<LinkedSessionDeliveryInput, 'sessionId' | 'disposition'> & Readonly<{
        entryRef?: TriageEntryRefV1;
        display?: TriageEntrySessionLinkDisplayV1;
        reportServerId?: true;
        destination: Readonly<{ kind: 'existing'; sessionId: SessionId; serverId?: string; disposition: TriageEntrySessionDispositionV1 }>
            | Readonly<{ kind: 'new'; spawn: SessionSpawnInput; creationKey: string }>;
    }>,
): Promise<TriageEntrySessionStartResultV1> {
    const destination = input.destination;
    const completed = await runSessionInputDestinationV1(destination.kind === 'existing'
        ? { kind: 'existing', session: { sessionId: destination.sessionId, ...(destination.serverId === undefined ? {} : { serverId: destination.serverId }) } }
        : { kind: 'new', spawn: destination.spawn }, {
        spawn: async (spawn) => ({
            ok: true, result: await spawnSessionInputDestinationV1({ execute: deps.execute, spawn, signal: deps.signal }),
        }),
        complete: async (session, creation) => {
            const result = await linkDeliverThenOpen(deps, {
                entryRef: input.entryRef, display: input.display, workspace: input.workspace,
                sessionId: session.sessionId, serverId: session.serverId,
                disposition: destination.kind === 'existing' ? destination.disposition : creation!.disposition,
                ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
                ...(input.taskStart === undefined ? {} : { taskStart: input.taskStart }),
                ...(input.settledDelivery === undefined ? {} : { settledDelivery: input.settledDelivery }),
                ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
            });
            // The creator's receipt and a Take refusal before delivery prove this start owns an empty Session.
            // A retained link/open resume can carry a Session id without proving its Send history.
            const hasTaskChoices = result.type === 'linkPending' && result.outsideTake?.status === 'task_choices';
            const allTakesRefused = result.outsideTakeRefusals?.length === input.delivery?.attachments.length
                && result.outsideTakeRefusals?.every(({ refusal }) => !canRetryTriageOutsideTakeV1(refusal)) === true;
            const restart = !hasTaskChoices && result.type === 'linkPending' && result.disposition === 'created' && result.delivery === undefined
                && (allTakesRefused || result.takeRefusal !== undefined
                    || (deps.keepSessionOnOutsideTakeRefusal !== true
                        && result.outsideTake !== undefined && !canRetryTriageOutsideTakeV1(result.outsideTake)
                        && !(result.outsideTake.status === 'refused' && result.outsideTake.reason === 'approvalRequired')))
                ? await putAwayEmptySession(deps, session) : undefined;
            return {
                ...result, ...restart,
                ...((input.reportServerId === true || hasTaskChoices) && session.serverId !== undefined ? { serverId: session.serverId } : {}),
            };
        },
    }, deps.signal);
    if (completed.kind === 'completed') return completed.result;
    const result = completed.result;
    // Only a new destination reaches a native creation settlement.
    const creationKey = destination.kind === 'new' ? destination.creationKey : undefined;
    if (result.type === 'pending') return {
        type: 'creationPending', creationKey: creationKey!, outcome: result.outcome, workspace: input.workspace,
        ...(input.taskStart === undefined ? {} : { taskStart: input.taskStart }),
    };
    const failure = projectSessionInputSpawnFailureV1(result);
    // Keep the creator's public refusal for the host presenter. Native launch text stays on the Machine.
    const spawnFailure = {
        type: result.type, code: result.code, retryable: result.retryable, ...failure,
        ...('agentId' in result && result.agentId !== undefined ? { agentId: result.agentId } : {}),
        ...('incompatibleTarget' in result && result.incompatibleTarget !== undefined ? { incompatibleTarget: result.incompatibleTarget } : {}),
        ...('reason' in result ? { reason: result.reason } : {}),
        ...('details' in result ? { details: result.details } : {}),
    };
    return {
        type: 'creationFailed', failureCode: result.code,
        ...failure, spawnFailure, creationKey: creationKey!, workspace: input.workspace,
        // Only the validated spawn failure receipt carries an optional committed Session ID.
        ...('sessionId' in result && result.sessionId !== undefined ? {
            committedSessionId: result.sessionId as SessionId,
            ...(input.taskStart === undefined ? {} : { taskStart: input.taskStart }),
        } : {}),
    };
}

const LINK_SESSION_CONCURRENCY = 8;

async function linkDeliverThenOpen(
    deps: TriageEntrySessionDepsV1,
    input: LinkedSessionDeliveryInput & Readonly<{
        entryRef?: TriageEntryRefV1;
        display?: TriageEntrySessionLinkDisplayV1;
    }>,
): Promise<TriageEntrySessionStartResultV1> {
    const outsideTakeRefusals: TriageOutsideTakeRefusalRowV1[] = [];
    const attachmentClaims: AttachmentClaim[] = [];
    let delivery = input.delivery;
    if (delivery !== undefined && input.settledDelivery === undefined
        && delivery.attachments.some(attachment => attachment.take !== undefined)) {
        const attachments = [];
        for (const attachment of delivery.attachments) {
            const take = attachment.take;
            const result = take === undefined ? undefined
                : await deps.takeOutsideAttachment?.(input.sessionId, attachment, take, delivery.idempotencyKey)
                    ?? { status: 'unavailable' as const };
            if (result !== undefined && result.status !== 'taken') {
                outsideTakeRefusals.push({ entryRef: attachment.entryRef, refusal: result });
                if (result.status === 'uncertain') break;
                continue;
            }
            attachments.push(attachment);
            if (result !== undefined) attachmentClaims.push({ entryRef: attachment.entryRef, ...result });
        }
        if (outsideTakeRefusals.length > 0) {
            if (attachments.length === 0 || outsideTakeRefusals.some(({ refusal }) => refusal.status === 'uncertain')) return {
                type: 'linkPending', sessionId: input.sessionId, disposition: input.disposition, workspace: input.workspace,
                outsideTakeRefusals,
            };
            delivery = { ...delivery, attachments };
        }
    }
    const takeOutcomes = outsideTakeRefusals.length === 0 ? {} : { outsideTakeRefusals };
    const requiredByKey = new Map<string, Readonly<{
        entryRef: TriageEntryRefV1;
        display: TriageEntrySessionLinkDisplayV1;
    }>>();
    const sourceInstanceByKey = new Map<string, string>();
    const primaryKey = input.entryRef === undefined ? undefined : triageEntryRowKey(input.entryRef);
    if (input.entryRef !== undefined && input.display !== undefined && primaryKey !== undefined
        && !outsideTakeRefusals.some(({ entryRef }) => triageEntryRowKey(entryRef) === primaryKey)) {
        requiredByKey.set(primaryKey, {
            entryRef: input.entryRef,
            display: input.display,
        });
    }
    for (const candidate of delivery?.attachments ?? []) {
        const key = triageEntryRowKey(candidate.entryRef);
        if (candidate.sourceInstanceId !== undefined && !sourceInstanceByKey.has(key)) {
            sourceInstanceByKey.set(key, candidate.sourceInstanceId);
        }
        if (!requiredByKey.has(key)) {
            requiredByKey.set(key, candidate);
        }
    }
    const requiredLinks = [...requiredByKey.entries()];
    const results: Array<Awaited<ReturnType<NonNullable<TriageEntrySessionDepsV1['linkSession']>>> | undefined> =
        new Array(requiredLinks.length);
    if (requiredLinks.length > 0) {
        let nextIndex = 0;
        const workerCount = Math.min(LINK_SESSION_CONCURRENCY, requiredLinks.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
            while (nextIndex < requiredLinks.length) {
                const currentIndex = nextIndex;
                nextIndex += 1;
                const [key, requiredLink] = requiredLinks[currentIndex]!;
                const sourceInstanceId = sourceInstanceByKey.get(key);
                results[currentIndex] = await deps.linkSession?.({
                    ...requiredLink,
                    sessionId: input.sessionId,
                    ...(sourceInstanceId === undefined ? {} : { sourceInstanceId }),
                    ...(input.taskStart === undefined ? {} : { taskStart: input.taskStart }),
                });
            }
        }));
    }
    let linkTag: string | undefined;
    let taskClaim: TriageTaskClaimReceiptV1 | undefined;
    let claimOwnedByCall: true | undefined;
    let taskStartBase: InternalTaskStartBaseV1 | undefined;
    for (let index = 0; index < requiredLinks.length; index += 1) {
        const [key] = requiredLinks[index]!;
        const link = results[index];
        if (link?.status !== 'linked') {
            // No structured input is admitted until every relationship its
            // attachments require is durable. Retrying starts this idempotent
            // set again; already committed links keep their original row.
            return {
                type: 'linkPending',
                ...(input.taskStart === undefined ? {} : { taskStart: input.taskStart }),
                ...takeOutcomes,
                ...(link?.takeRefusal === undefined ? {} : { takeRefusal: link.takeRefusal }),
                ...(link?.baseUnavailable === undefined ? {} : { baseUnavailable: link.baseUnavailable }),
                ...(link?.failure === undefined ? {} : { failure: link.failure }),
                sessionId: input.sessionId,
                disposition: input.disposition,
                workspace: input.workspace,
                ...(input.settledDelivery === undefined ? {} : { delivery: input.settledDelivery }),
            };
        }
        if (primaryKey !== undefined && key === primaryKey) {
            linkTag = link.linkTag;
            taskClaim = link.taskClaim;
            claimOwnedByCall = link.claimOwnedByCall;
            taskStartBase = link.taskStartBase;
        }
    }
    if (input.disposition === 'existing' && delivery !== undefined && taskStartBase !== undefined && 'ref' in taskStartBase) {
        const baseInstruction = `Task base branch: ${taskStartBase.ref}`;
        delivery = { ...delivery, text: delivery.text === undefined ? baseInstruction : `${delivery.text}\n\n${baseInstruction}` };
    }
    const result = await deliverThenOpen(deps, { ...input, delivery }, linkTag, taskClaim, claimOwnedByCall, attachmentClaims);
    return { ...result, ...takeOutcomes };
}

/** Puts away an empty Session owned by this start and reports cleanup separately. */
async function putAwayEmptySession(
    deps: TriageEntrySessionDepsV1,
    input: Pick<LinkedSessionDeliveryInput, 'sessionId' | 'serverId'>,
): Promise<EmptySessionRestart> {
    try {
        await deps.execute('session.archive', { sessionId: input.sessionId }, {
            ...(input.serverId === undefined ? {} : { sessionAddress: { serverId: input.serverId, sessionId: input.sessionId } }),
            ...(deps.signal === undefined ? {} : { signal: deps.signal }),
        });
        return { restartRequired: true };
    } catch (error) {
        const failure = projectSessionInputLifecycleFailureV1(error) ?? { codes: ['action_failed'] };
        if (failure.codes.includes('session_not_found') || failure.codes.includes('session_access_session_not_found')) {
            return { restartRequired: true };
        }
        return { restartRequired: true, cleanupFailure: failure };
    }
}

async function giveBackTaskClaim(
    release: NonNullable<TriageEntrySessionDepsV1['releaseTaskClaim']>,
    sessionId: SessionId,
    receipt: TriageTaskClaimReceiptV1,
    entryRef?: TriageEntryRefV1,
): Promise<{ version: number } | { failure: TriageNewSessionFailureV1 }> {
    try {
        const result = await release(sessionId, receipt, entryRef);
        return result.kind === 'released' ? { version: result.version } : { failure: { codes: [result.code] } };
    } catch (error) {
        return { failure: projectSessionInputLifecycleFailureV1(error) ?? { codes: ['action_failed'] } };
    }
}

/** Every linked start/retry shares the same delivery and final-navigation decision. */
async function deliverThenOpen(
    deps: TriageEntrySessionDepsV1,
    input: LinkedSessionDeliveryInput,
    linkTag?: string,
    taskClaim?: TriageTaskClaimReceiptV1,
    claimOwnedByCall?: true,
    attachmentClaims: readonly AttachmentClaim[] = [],
): Promise<TriageEntrySessionStartResultV1> {
    if (deps.takeOutsideTask !== undefined && input.settledDelivery === undefined && input.delivery !== undefined) {
        const take = await deps.takeOutsideTask(input.sessionId);
        if (take.status !== 'taken') return {
            type: 'linkPending', sessionId: input.sessionId, disposition: input.disposition, workspace: input.workspace,
            outsideTake: take, ...(linkTag === undefined ? {} : { linkTag }),
        };
        taskClaim = take.receipt;
        claimOwnedByCall = take.claimOwnedByCall;
    }
    const requested = input.delivery;
    const hasTaskClaims = taskClaim !== undefined || attachmentClaims.length > 0;
    const taskReleaseFailures: TaskReleaseFailure[] = [];
    let retryDelivery = false;
    let restart: EmptySessionRestart | undefined;
    let takeExpectedVersion: number | undefined;
    let releaseFailure: TriageNewSessionFailureV1 | undefined;
    let deliveryFailure: TriageEntrySessionDeliveryFailureV1 | undefined;
    const releasePrimaryClaim = async () => {
        if (deps.releaseTaskClaim === undefined || taskClaim === undefined || claimOwnedByCall !== true) return;
        const release = await giveBackTaskClaim(deps.releaseTaskClaim, input.sessionId, taskClaim);
        if ('failure' in release) releaseFailure = release.failure;
        else {
            if (taskClaim.task === undefined) takeExpectedVersion = release.version;
            taskClaim = undefined;
        }
    };
    if (taskClaim !== undefined && deps.taskDraft !== undefined && !await deps.taskDraft.apply()) {
        await releasePrimaryClaim();
        if (releaseFailure !== undefined) deps.taskDraft.onReleaseFailure(releaseFailure);
    }
    const result = await completeSessionInputLifecycleV1({
        context: { sessionId: input.sessionId, disposition: input.disposition, workspace: input.workspace,
            ...(linkTag === undefined ? {} : { linkTag }) },
        ...(input.settledDelivery === undefined ? {} : { settledDelivery: input.settledDelivery }),
        ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
        ...(requested === undefined ? {} : { deliver: async () => {
            let deliveryResult: PluginActionResultById['session.message.send'] | undefined;
            const delivery = await deliverEntrySessionInput({
                execute: deps.execute,
                sessionId: input.sessionId,
                serverId: input.serverId,
                delivery: requested,
                claimedTasks: [
                    ...(deps.takeOutsideTask === undefined ? [] : [{ task: taskClaim?.task }]),
                    ...attachmentClaims.map(({ entryRef, receipt }) => ({ entryRef, task: receipt.task })),
                ],
                onResult: (result) => {
                    if (requested.returnResult === true
                        || (hasTaskClaims && isSessionInputClearlyRefusedV1(result))) {
                        deliveryResult = result;
                    }
                },
                ...(deps.onDeliveryFailure === undefined ? {} : { onFailure: deps.onDeliveryFailure }),
                ...(deps.signal ? { signal: deps.signal } : {}),
            }).catch((error: unknown) => {
                // Receipt-requesting handoffs retain recovery at their own boundary.
                if ((requested.returnResult === true && !hasTaskClaims) || !isPluginError(error) || !isSessionInputClearlyRefusedV1(error.data)) throw error;
                const diagnostic = projectSessionInputLifecycleFailureV1(error);
                if (diagnostic === undefined) throw error;
                deliveryFailure = { diagnostic, ...(error.data.failureCause === undefined ? {} : { failureCause: error.data.failureCause }) };
                return 'rejected' as const;
            });
            const refused = isSessionInputClearlyRefusedV1({ status: delivery });
            retryDelivery = hasTaskClaims
                && (refused || delivery === 'failed' || delivery === 'cancelled' || delivery === 'outcomeUnknown');
            if (refused && deps.releaseTaskClaim !== undefined) {
                await releasePrimaryClaim();
                for (const { entryRef, receipt, claimOwnedByCall } of attachmentClaims) {
                    if (claimOwnedByCall !== true) continue;
                    const release = await giveBackTaskClaim(deps.releaseTaskClaim, input.sessionId, receipt, entryRef);
                    if ('failure' in release) taskReleaseFailures.push({ entryRef, failure: release.failure });
                }
            }
            if (refused && retryDelivery && taskClaim === undefined && attachmentClaims.length === 0 && input.disposition === 'created') {
                restart = await putAwayEmptySession(deps, input);
            }
            return { delivery, ...(deliveryResult === undefined ? {} : { deliveryResult }) };
        } }),
        open: () => retryDelivery ? Promise.resolve({ status: 'failed' }) : openLinkedSession({ execute: deps.execute, sessionId: input.sessionId,
            ...(input.serverId === undefined ? {} : { serverId: input.serverId }),
            ...(deps.signal ? { signal: deps.signal } : {}),
        }),
    });
    // A resumed Start already settled the owning call and cannot give the Take back.
    const retainedClaim = taskClaim === undefined ? undefined : { attempt: taskClaim.attempt, version: taskClaim.version,
        ...(taskClaim.task === undefined ? {} : { task: taskClaim.task }),
        ...(result.delivery === 'accepted' || result.delivery === 'alreadyAccepted'
            ? taskClaim.beforeTake === undefined ? {} : { beforeTake: taskClaim.beforeTake } : {}) };
    return {
        ...result,
        ...(retainedClaim === undefined ? {} : { taskClaim: retainedClaim }),
        ...(retryDelivery ? { type: 'openPending' as const, retryDelivery: true as const,
            ...(taskReleaseFailures.length === 0 ? {} : { taskReleaseFailures }),
        } : {}),
        ...restart,
        ...(takeExpectedVersion === undefined ? {} : { takeExpectedVersion }),
        ...(releaseFailure === undefined ? {} : { failure: releaseFailure }),
        ...(deliveryFailure === undefined ? {} : { deliveryFailure }),
    };
}

/**
 * The phase a settled start stopped at, and everything a retry of it needs.
 *
 * It is stated rather than extracted from the result union because a resume
 * needs strictly less than a verdict carries. A link/open retry retains a
 * delivery verdict only when Message send already settled; an absent verdict is
 * the explicit instruction to ask the canonical Message-send owner again.
 */
export type TriageEntrySessionPendingPhaseV1 =
    | Readonly<{
        type: 'creationPending';
        creationKey: string;
        spawn: TriageSessionSpawnRequestV1;
        directory: string | Readonly<{ kind: 'managed' }>;
        workspace: TriageEntrySessionWorkspaceFactsV1;
        taskStart?: InternalTaskStartAdmissionV1;
    }>
    | Readonly<{
        type: 'linkPending' | 'openPending';
        sessionId: SessionId;
        disposition: TriageEntrySessionDispositionV1;
        workspace: TriageEntrySessionWorkspaceFactsV1;
        taskClaim?: TriageTaskClaimReceiptV1;
        taskStart?: InternalTaskStartAdmissionV1;
        settledDelivery?: Exclude<TriageEntrySessionDeliveryOutcomeV1, 'outcomeUnknown'>;
    }>;

/**
 * Retries exactly the phase that failed, and nothing earlier.
 *
 * A pending link retries the idempotent link, delivers if Message send has not
 * settled and then opens; a pending open likewise asks admission only when no
 * settled verdict was retained, then re-invokes `session.open` with the same
 * stable id. Neither respawns, rematerializes, reseeds a draft or mints a second
 * identity for one press. Creation never carries Triage input: after a
 * same-key rejoin settles, the durable link still commits before the one
 * idempotent Session-input admission call.
 *
 * The re-delivery is safe by construction rather than by a remembered verdict:
 * the same key rejoins the same durable input, so an accepted send answers
 * `alreadyAccepted` and an unknown one settles. Keeping a per-phase memory of
 * what Message send last said, only to decide whether to ask again, would be state
 * this path does not need.
 */
export async function resumeEntrySessionStart(
    deps: TriageEntrySessionDepsV1,
    input: Readonly<{
        entryRef?: TriageEntryRefV1;
        display?: TriageEntrySessionLinkDisplayV1;
        pending: TriageEntrySessionPendingPhaseV1;
        serverId?: string;
        delivery?: TriageEntrySessionDeliveryRequestV1;
        orchestrate?: true;
        finalOpen?: TriageEntrySessionFinalOpenV1;
        manager?: SessionSpawnManagerV1;
    }>,
): Promise<TriageEntrySessionStartResultV1> {
    const pending = input.pending;
    const delivery = input.delivery;
    if (pending.type === 'creationPending') {
        if (input.orchestrate === true) {
            const reason = orchestrationRejection(pending.spawn, input.entryRef, delivery);
            if (reason !== null) return { type: 'rejected', reason };
        }
        return completeEntrySessionDestination(deps, {
            entryRef: input.entryRef,
            display: input.display,
            destination: { kind: 'new', creationKey: pending.creationKey, spawn: {
                ...entrySpawnSelection(pending.spawn, pending.directory, input.orchestrate, delivery, input.display, input.manager),
                creationKey: pending.creationKey,
            } },
            workspace: pending.workspace,
            ...(pending.taskStart === undefined ? {} : { taskStart: pending.taskStart }),
            ...(delivery === undefined ? {} : { delivery }),
            ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
        });
    }
    if (pending.type === 'linkPending') {
        return await linkDeliverThenOpen(deps, {
            entryRef: input.entryRef,
            display: input.display,
            sessionId: pending.sessionId,
            serverId: input.serverId,
            disposition: pending.disposition,
            workspace: pending.workspace,
            ...(pending.taskStart === undefined ? {} : { taskStart: pending.taskStart }),
            ...(pending.settledDelivery === undefined
                ? delivery === undefined ? {} : { delivery }
                : { settledDelivery: pending.settledDelivery }),
            ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
        });
    }
    return await deliverThenOpen(deps, {
        sessionId: pending.sessionId,
        serverId: input.serverId,
        disposition: pending.disposition,
        workspace: pending.workspace,
        ...(delivery === undefined ? {} : { delivery }),
        ...(pending.settledDelivery === undefined ? {} : { settledDelivery: pending.settledDelivery }),
        ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
    }, undefined, pending.taskClaim);
}

/** The one refusal each mode produces when it was sent another mode's workspace. */
const MODE_MISMATCH_REJECTION_V1 = Object.freeze({
    reference_only: 'referenceOnlyModeRequiresReferenceOnlyWorkspace',
    repository: 'repositoryModeRequiresSelectedProject',
    pull_request: 'pullRequestModeRequiresPreparedWorkspace',
}) satisfies Readonly<Record<TriageWorkspaceModeV1, TriageEntrySessionRejectionReasonV1>>;

/**
 * The one workspace-mode gate, evaluated before any provider, creator, link or
 * navigation call.
 *
 * It validates one thing: that the materialization the caller sent is the one
 * its declared mode names, read from the single pairing table both ends share
 * (`entrySessionWorkspace.ts#TRIAGE_WORKSPACE_MODE_MATERIALIZATION_V1`). The
 * three approved pairings are unchanged — a reference-only action never
 * materializes a workspace, a pull-request action demands the source-prepared
 * review workspace, and every repository action runs in the project the reader
 * selected — but they are now stated once instead of derived here from an
 * intent label and the entry's workflow subject.
 *
 * An existing Session may satisfy the requirement through its canonical
 * accepted workspace projection, or the handoff's admitted workspace-independent
 * placement. This never chooses or changes the Session's directory.
 */
function rejectionFor(
    request: TriageSessionStartRequestV1,
): TriageEntrySessionRejectionReasonV1 | null {
    const destination = request.destination;
    if (request.orchestrate === true) {
        const reason = orchestrationRejection(
            destination.kind === 'new' ? destination.spawn : undefined, request.entryRef, request.delivery,
        );
        if (reason !== null) return reason;
    }
    if (destination.kind === 'existing') {
        if (request.workspaceMode === 'reference_only' || destination.workspace?.kind === 'referenceOnly') return null;
        return (destination.workspace?.kind === 'selectedProject'
            && (request.workspaceMode === 'repository' || destination.verifiedReviewWorkspace === true))
            || destination.workspace?.kind === 'preparedReviewWorkspace'
            ? null : 'existingSessionRequiresReferenceOnlyMode';
    }
    const required = TRIAGE_WORKSPACE_MODE_MATERIALIZATION_V1[request.workspaceMode];
    const materializationKind = destination.kind === 'crew' ? 'referenceOnly' : destination.materialization.kind;
    if (materializationKind !== required) {
        return MODE_MISMATCH_REJECTION_V1[request.workspaceMode];
    }
    if (destination.kind === 'new' && destination.materialization.kind === 'reviewWorkspace'
        && (request.entryRef === undefined || !sameTriageEntryReference(
            request.entryRef,
            destination.materialization.request.entryRef,
        ))) {
        return 'pullRequestWorkspaceEntryMismatch';
    }
    return null;
}

function orchestrationRejection(
    spawn: TriageSessionSpawnRequestV1 | undefined,
    entryRef: TriageEntryRefV1 | undefined,
    delivery: TriageEntrySessionDeliveryRequestV1 | undefined,
): TriageEntrySessionRejectionReasonV1 | null {
    if (spawn !== undefined && isHomeSpawn(spawn)) return 'orchestrationRequiresComputer';
    return spawn !== undefined && entryRef !== undefined && delivery !== undefined && Boolean(delivery.text?.trim())
        && delivery.attachments.some((attachment) => sameTriageEntryReference(entryRef, attachment.entryRef))
        ? null : 'orchestrationRequiresNewSessionWithEntryInput';
}

function entrySpawnTitle(
    delivery: TriageEntrySessionDeliveryRequestV1 | undefined,
    display: TriageEntrySessionLinkDisplayV1 | undefined,
): { title?: string } {
    const title = triageEntrySessionTitle(delivery !== undefined && delivery.attachments.length > 1
        ? delivery.attachments.map(attachment => attachment.display) : [display]);
    return title === undefined ? {} : { title };
}

/** The single spawn selection for initial creation and same-key creation retries. */
function entrySpawnSelection(
    spawn: TriageSessionSpawnRequestV1,
    directory: string | Readonly<{ kind: 'managed' }>,
    orchestrate: true | undefined,
    delivery: TriageEntrySessionDeliveryRequestV1 | undefined,
    display: TriageEntrySessionLinkDisplayV1 | undefined,
    manager: SessionSpawnManagerV1 | undefined,
): SessionSpawnInput {
    const titleChoice = entrySpawnTitle(delivery, display);
    const managerField = manager === undefined ? {} : { manager };
    if (isHomeSpawn(spawn)) return { ...withoutProhibitedSpawnMembers(spawn), ...titleChoice, ...managerField };
    // The retained carrier is a New Session recipe, not an Action operand.
    // Materialization supplies the real path before canonical admission and
    // the Session owner's Section projection run for both create and rejoin.
    const { fixCheckout, ...draft } = withoutProhibitedSpawnMembers(spawn);
    const selection = { ...projectSessionSpawnNewActionInputV2(SessionServerStartSpawnDraftV1Schema.parse({
        ...draft, directory: typeof directory === 'string' ? { kind: 'path', path: directory } : directory,
        ...titleChoice,
    })), ...(fixCheckout ? { fixCheckout } : {}), ...managerField };
    if (orchestrate !== true || !('executionTarget' in selection)) return selection;
    // Both creation paths admit the text and entry attachments before selecting a spawn.
    const input = planEntrySessionInput(delivery!);
    if (input.kind !== 'input') return selection;
    const subjects = input.attachments.map(({ attachmentLocalId, value }, index) => PortableComposerAttachmentV1Schema.parse({
        v: 1,
        instanceId: String(index),
        attachment: { pluginId: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.pluginId, localId: attachmentLocalId },
        ...value,
        presentation: { ...value.presentation, typeLabel: TRIAGE_DISPLAY_NAME },
    }));
    return {
        ...selection,
        roleId: 'orchestrator',
        initialTriggers: [{
            target: { kind: 'inline', definition: bindPlanWithAPanelSubjectsV1(subjects) },
            trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } },
            inputs: { request: input.text },
            onComplete: { kind: 'originating_session' },
        }],
    };
}

type ResolvedMaterialization =
    | Readonly<{ status: 'resolved'; materialization: TriageResolvedMaterializationV1 }>
    | Readonly<{ status: 'failed'; failure: TriageWorkspacePreparationFailureV1 }>;

/**
 * Turns the user's settled choice into the one directory a Session may be
 * created in. Only the pull-request arm reaches SCM, and it reaches it through
 * the selected source's admitted operation — never a provider registry, a forge
 * adapter, a clone, or a directory this module picked.
 */
async function resolveMaterialization(
    deps: TriageEntrySessionDepsV1,
    materialization: TriageWorkspaceMaterializationV1,
): Promise<ResolvedMaterialization> {
    if (materialization.kind !== 'reviewWorkspace') {
        return { status: 'resolved', materialization };
    }
    const preparation = deps.prepareReviewWorkspace;
    if (preparation === undefined) {
        return { status: 'failed', failure: TRIAGE_WORKSPACE_PREPARATION_REFUSED_V1 };
    }
    const prepared = await resolveEntrySessionWorkspace(
        deps.signal ? { ...preparation, signal: deps.signal } : preparation,
        materialization.request,
    );
    return prepared.status === 'prepared'
        ? {
            status: 'resolved',
            materialization: { kind: 'preparedReviewWorkspace', facts: prepared.facts },
        }
        : prepared;
}

export async function startEntrySession(
    deps: TriageEntrySessionDepsV1,
    request: TriageSessionStartRequestV1,
): Promise<TriageEntrySessionStartResultV1> {
    const rejection = rejectionFor(request);
    if (rejection) return { type: 'rejected', reason: rejection };

    const destination = request.destination;
    const completion = {
        entryRef: request.entryRef,
        display: request.display,
        ...(request.delivery === undefined ? {} : { delivery: request.delivery }),
        ...(request.finalOpen === undefined ? {} : { finalOpen: request.finalOpen }),
        ...(request.taskStart === undefined ? {} : { taskStart: request.taskStart }),
    };
    if (destination.kind === 'existing') {
        return completeEntrySessionDestination(deps, {
            ...completion,
            destination: { kind: 'existing', sessionId: destination.sessionId,
                ...(destination.serverId === undefined ? {} : { serverId: destination.serverId }), disposition: 'existing' },
            workspace: destination.workspace ?? { kind: 'referenceOnly' },
        });
    }
    if (destination.kind === 'crew') {
        const { creationKey, crewId, crewRowId } = destination;
        // The native creator resolves the saved Crew's placement and Agent.
        return completeEntrySessionDestination(deps, {
            ...completion,
            reportServerId: true,
            destination: { kind: 'new', creationKey, spawn: {
                creationKey, crewId,
                ...(crewRowId === undefined ? {} : { crewRowId }),
                ...entrySpawnTitle(request.delivery, request.display),
            } },
            workspace: { kind: 'referenceOnly' },
        });
    }

    // Preparation runs before anything durable exists. A refusal or failure here
    // creates no Session, derives no Session id, writes no link and opens
    // nothing — the user is told what stopped, not handed half a start.
    const resolved = await resolveMaterialization(deps, destination.materialization);
    if (resolved.status === 'failed') {
        return {
            type: 'workspacePreparationFailed',
            reason: resolved.failure.reason,
            retryable: resolved.failure.retryable,
            ...(resolved.failure.failure === undefined ? {} : { failure: resolved.failure.failure }),
        };
    }

    const workspace = materializationWorkspaceFacts(resolved.materialization);
    const spawnInput: SessionSpawnInput = {
        ...entrySpawnSelection(destination.spawn, materializationDirectory(resolved.materialization), request.orchestrate, request.delivery, request.display, request.manager),
        creationKey: destination.creationKey,
    };
    return completeEntrySessionDestination(deps, {
        ...completion,
        destination: { kind: 'new', creationKey: destination.creationKey, spawn: spawnInput },
        workspace,
    });
}
