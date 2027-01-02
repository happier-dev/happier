import { isInternalTaskReferenceV1, isOutsideTaskSubjectV1 } from '../internalTasks/identity.js';
import { INTERNAL_TASK_DATA_UNAVAILABLE_V1 } from '../internalTasks/failure.js';
import { readInternalTaskStartV1 } from '../internalTasks/source.js';
import { readInternalTaskStartTextV1 } from '../internalTasks/taskStart.js';
import { releaseInternalTaskForSession, takeInternalTaskForSession } from '../internalTasks/takeForSession.js';
import { executeInContext } from './contextActions.js';
import { REVIEW_START_ACTION_ID } from './actionIdsReview.js';
import { readCurrentPrepareReviewWorkspace, verifyTriagePullRequestReviewWorkspace } from './entryReviewWorkspace.js';
import { readTriageAdmittedSourceIndexV1 } from './accountDataSources.js';
import { admitTriageOutsideTaskForImprove, observeTriageOutsideTaskSource, takeTriageOutsideTaskForSession } from './outsideTaskTake.js';
import { readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { PluginError, type JsonValue, type PluginInvocationContext, } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionHandler, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError } from '@happier-dev/plugin-sdk/errors';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import {
    type TriageVerifyReviewWorkspaceResultV1,
} from '@happier-dev/triage-protocol/v1';
import { internalTaskBaseUnavailableV1, projectNativeJsonValueForTransport, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { readReviewStartActionResultV1, ReviewStartInputSchema } from '@happier-dev/plugin-sdk/reviews';
import { prepareSessionStartV1, readSessionAcceptedMachineWorkspace, type SessionAuthoringCheckoutCreationDraftV1, SessionIdSchema, SessionStatusActionResultV1Schema, SessionMessageSendResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/sessions';

import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1 } from '../ui/header/newSessionSeedCommand.js';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { configuredSourceInstanceIsOwnedBy, findConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { readTriageNativeFixPullRequests } from './fixPullRequests.js';
import {
    readFixPullRequestChoices, readFixPullRequestSources, readTriageCoLinkedEntries, resolveFixPullRequests,
} from '../corpus/marks/fixPullRequests.js';
import type { TriageTaskClaimReceiptV1 } from './taskTakeProtocol.js';
import { setAdmittedReview } from '../corpus/marks/setPinned.js';
import { renderSourceQualifiedId, sameTriageEntryReference } from '../corpus/identity/components.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { createTriageSourceSessionRelations } from '../sessions/sourceSessionRelations.js';
import type { TriageSessionActionIdV1, TriageSessionActionInvokerV1 } from '../sessions/entrySessionOpen.js';
import {
    materializationWorkspaceFacts,
    preparedReviewWorkspaceFactsFor,
    type TriageReviewWorkspacePreparationDepsV1,
} from '../sessions/entrySessionWorkspace.js';
import {
    resumeEntrySessionStart,
    startEntrySession,
    type TriageEntrySessionDestinationV1,
    type TriageEntrySessionPendingPhaseV1,
    type TriageEntrySessionStartResultV1,
} from '../sessions/entrySessionOrchestrator.js';
import type {
    TriageStartEntrySessionActionResultV1,
    TriageStartEntrySessionInputV1,
    TriageStartEntrySessionResultV1,
    TriageStartPullRequestReviewInputV1,
    TriageStartPullRequestReviewResultV1,
    TriageUnlinkEntryFromSessionActionInputV1,
    TriageUnlinkEntryFromSessionActionResultV1,
    TriageVerifyExistingReviewWorkspaceInputV1,
    TriageVerifyExistingReviewWorkspaceResultV1,
} from './entrySessionProtocol.js';

/** Verifies an existing accepted checkout through the selected source's one native verifier. */
export function createTriageVerifyExistingReviewWorkspaceActionHandler(): TriageDataActionHandler<
    TriageVerifyExistingReviewWorkspaceInputV1, TriageVerifyExistingReviewWorkspaceResultV1
> {
    return async (input, context) => {
        const unavailable = { kind: 'unavailable' as const };
        const options = { signal: context.signal };
        let rawStatus: unknown;
        let sources: Awaited<ReturnType<typeof readTriageAdmittedSourceIndexV1>>;
        try {
            [rawStatus, sources] = await Promise.all([
                context.services.actions.execute('session.status.get',
                    { sessionId: input.session.sessionId, includeAcceptedWorkspace: true }, options),
                readTriageAdmittedSourceIndexV1(context),
            ]);
        } catch (error) {
            if (context.signal.aborted) return unavailable;
            const failure = projectTriageNewSessionFailureV1(error);
            return { ...unavailable, ...(failure === undefined ? {} : { failure }) };
        }
        const status = SessionStatusActionResultV1Schema.safeParse(rawStatus);
        if (!status.success || status.data.ok === false || status.data.session.id !== input.session.sessionId) return unavailable;
        const accepted = status.data.acceptedWorkspace;
        if (accepted === undefined || accepted.checkout.serverId !== input.session.serverId) return unavailable;
        const placement = readSessionAcceptedMachineWorkspace(accepted);
        if (placement.kind === 'unavailable') return unavailable;
        if (placement.kind !== 'machine') return { ...unavailable, failure: { codes: [placement.kind] } };
        const { checkout } = placement.workspace;
        const operation = sources.get(renderSourceQualifiedId(input.entryRef.source))?.operations.verifyReviewWorkspace;
        if (operation === undefined) return unavailable;
        const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
        const row = await findConfiguredSourceInstanceRow(sourceInstances, input.sourceInstanceId, {
            signal: context.signal,
            accountDataSources: readAccountDataSourceRecordsV1(sources),
        });
        if (row === null || row.value.lifecycle !== CORPUS_SOURCE_INSTANCE_LIFECYCLE.active
            || !configuredSourceInstanceIsOwnedBy(row.value, input.entryRef.source)) return unavailable;
        const instance = row.value.configured;
        const verified: TriageVerifyReviewWorkspaceResultV1 = await context.services.actions.executeAdmittedTargetedOperation(operation, {
            v: 1, instance, entryRef: input.entryRef, lastKnownLocator: input.lastKnownLocator, observed: input.observed,
            workspace: { serverId: checkout.serverId, machineId: checkout.machineId, rootPath: checkout.rootPath },
            prepared: { kind: 'acceptedCheckout', repositoryPath: checkout.rootPath },
        }, { ...options, ...('account' in instance.binding ? { expectedSelectedConnectedAccountRef: instance.binding.account } : {}) });
        if (context.signal.aborted) return unavailable;
        if (verified.kind !== 'verified') {
            const failure = projectTriageNewSessionFailureV1(verified.failure);
            return { ...unavailable, ...(failure === undefined ? {} : { failure }) };
        }
        return { kind: 'verified', checkout };
    };
}

/**
 * The registered Session-start and unlink transport.
 *
 * This is not a second orchestrator. `startEntrySession` still owns the
 * workspace-mode gate, the materialization decision, the one creation key it
 * is handed, the create-versus-rejoin consumption, the idempotent link and the
 * canonical open; `unlinkEntryFromSession` still owns the removal. This module
 * carries a mounted surface's settled choice to them and projects their own
 * verdict back — which is what the header press had no way to reach.
 *
 * It writes no Session state, derives no Session id, mints no creation key,
 * seeds no draft and sends no Message. Every phase-local outcome is returned as
 * the owner produced it, so the surface can retry exactly the phase that failed.
 */

export type TriageEntrySessionActionDepsV1 = Readonly<{
    /** The host invoker for the two generic Session Actions this start consumes. */
    execute: TriageSessionActionInvokerV1;
    linkSession: import('../sessions/entrySessionOrchestrator.js').TriageEntrySessionDepsV1['linkSession'];
    takeOutsideTask?: import('../sessions/entrySessionOrchestrator.js').TriageEntrySessionDepsV1['takeOutsideTask'];
    takeOutsideAttachment?: import('../sessions/entrySessionOrchestrator.js').TriageEntrySessionDepsV1['takeOutsideAttachment'];
    keepSessionOnOutsideTakeRefusal?: true;
    releaseTaskClaim?: import('../sessions/entrySessionOrchestrator.js').TriageEntrySessionDepsV1['releaseTaskClaim'];
    taskDraft?: import('../sessions/entrySessionOrchestrator.js').TriageEntrySessionDepsV1['taskDraft'];
    /** The exact current selected source operation for a pull-request start. */
    prepareReviewWorkspace?: TriageReviewWorkspacePreparationDepsV1;
    existingPlacement?: Pick<Extract<TriageEntrySessionDestinationV1, { kind: 'existing' }>, 'workspace' | 'verifiedReviewWorkspace'>;
    signal?: AbortSignal;
}>;

/**
 * Carries the caller's settled destination into the orchestrator's own
 * vocabulary.
 *
 * The materialization arms travel unchanged; nothing here invents a directory,
 * upgrades a reference-only Ask into a project, or constructs a pull-request
 * preparation route outside the selected admitted source operation.
 */
function destinationFrom(
    destination: TriageStartEntrySessionInputV1['destination'],
    existingPlacement?: TriageEntrySessionActionDepsV1['existingPlacement'],
): TriageEntrySessionDestinationV1 {
    if (destination.kind === 'existing') {
        return { kind: 'existing', sessionId: destination.sessionId, serverId: destination.serverId, ...existingPlacement };
    }
    if (destination.kind === 'crew') return destination;
    return {
        kind: 'new',
        creationKey: destination.creationKey,
        spawn: {
            // The closed Action carrier already selected the allowed recipe
            // fields. Forward them whole so this adapter cannot drop a choice.
            ...destination.spawn,
        },
        materialization: destination.materialization,
    };
}

function startResumeServerId(input: Pick<TriageStartEntrySessionInputV1, 'destination' | 'resume'>): string | undefined {
    const { destination, resume } = input;
    if (destination.kind === 'new') return destination.spawn.executionTarget.serverId;
    if (destination.kind === 'existing') return destination.serverId;
    return resume?.phase === 'linkPending' || resume?.phase === 'openPending' ? resume.serverId : undefined;
}

/**
 * Projects the orchestrator's verdict onto the wire.
 *
 * Ordinary workspace facts stay at the start owner. A selected-PR open carries
 * only its bounded continuation, and only when the source prepared a worktree
 * whose local HEAD is eligible for the separately owned formal review start.
 */
export function projectTriageEntrySessionStartResultV1(
    result: TriageEntrySessionStartResultV1,
    input: Pick<TriageStartEntrySessionInputV1, 'destination' | 'resume' | 'take' | 'delivery'>,
): TriageStartEntrySessionResultV1 {
    const deliveryResult = result.deliveryResult === undefined ? {} : {
        deliveryResult: SessionMessageSendResultV1ProtocolSchema.parse(result.deliveryResult),
    };
    const deliveryFailure = result.deliveryFailure === undefined ? {} : { deliveryFailure: result.deliveryFailure };
    const serverId = result.serverId ?? startResumeServerId(input);
    const sessionAddress = 'sessionId' in result && serverId !== undefined
        && (input.destination.kind === 'crew' || input.take !== undefined
            || (input.delivery?.returnResult === true && input.destination.kind === 'new'))
        ? { sessionAddress: { serverId, sessionId: result.sessionId } } : {};
    const outsideTakeRefusals = result.outsideTakeRefusals === undefined ? {} : { outsideTakeRefusals: result.outsideTakeRefusals };
    const taskClaim = result.taskClaim === undefined ? {} : { taskClaim: result.taskClaim };
    const linkReceipt = result.linkTag === undefined ? {} : { linkTag: result.linkTag };
    const takeVersion = (result.type === 'openPending' ? result.takeExpectedVersion : undefined)
        ?? (input.resume?.phase === 'creationPending' ? undefined : input.resume?.takeExpectedVersion);
    const takeExpectedVersion = takeVersion === undefined ? {} : { takeExpectedVersion: takeVersion };
    const restart = (result.type === 'openPending' || result.type === 'linkPending') && result.restartRequired === true
        ? { restartRequired: true as const, ...(result.cleanupFailure === undefined ? {} : { cleanupFailure: result.cleanupFailure }) }
        : {};
    switch (result.type) {
        case 'opened': {
            const review = reviewContinuationFor(input, result);
            const preparedReviewWorkspace = result.delivery === 'outcomeUnknown'
                ? preparedReviewWorkspaceForWire(result.workspace)
                : undefined;
            return {
                v: 1,
                type: result.type,
                ...outsideTakeRefusals, ...deliveryResult, ...deliveryFailure, ...sessionAddress, ...linkReceipt, ...taskClaim,
                sessionId: result.sessionId,
                disposition: result.disposition,
                // The Message-send owner's verdict on the structured delivery,
                // carried out as it answered. The surface cannot ask again: the
                // send happened inside this start, before the open.
                delivery: result.delivery,
                ...(review === undefined ? {} : { review }),
                ...(preparedReviewWorkspace === undefined ? {} : { preparedReviewWorkspace }),
            };
        }
        case 'openPending': {
            const retryDelivery = result.retryDelivery === true ? { retryDelivery: true as const } : {};
            const preparedReviewWorkspace = preparedReviewWorkspaceForWire(result.workspace);
            return {
                v: 1,
                type: result.type,
                ...(result.failure === undefined ? {} : { failure: result.failure }),
                ...outsideTakeRefusals, ...deliveryResult, ...deliveryFailure, ...sessionAddress, ...linkReceipt, ...taskClaim, ...retryDelivery, ...takeExpectedVersion,
                ...(result.taskReleaseFailures === undefined ? {} : { taskReleaseFailures: result.taskReleaseFailures }),
                ...restart,
                sessionId: result.sessionId,
                disposition: result.disposition,
                delivery: result.delivery,
                ...(preparedReviewWorkspace === undefined ? {} : { preparedReviewWorkspace }),
            };
        }
        case 'linked': {
            const review = reviewContinuationFor(input, result);
            const preparedReviewWorkspace = result.finalOpen === 'deferred' || result.delivery === 'outcomeUnknown'
                ? preparedReviewWorkspaceForWire(result.workspace)
                : undefined;
            return {
                v: 1,
                type: 'linked',
                ...outsideTakeRefusals, ...deliveryResult, ...deliveryFailure, ...sessionAddress, ...linkReceipt, ...taskClaim,
                sessionId: result.sessionId,
                disposition: result.disposition,
                delivery: result.delivery,
                finalOpen: result.finalOpen,
                ...(review === undefined ? {} : { review }),
                ...(preparedReviewWorkspace === undefined ? {} : { preparedReviewWorkspace }),
            };
        }
        case 'linkPending': {
            // Nothing was delivered, because nothing is delivered into a Session
            // this entry is not linked to yet.
            const preparedReviewWorkspace = preparedReviewWorkspaceForWire(result.workspace);
            return {
                v: 1,
                type: result.type,
                ...outsideTakeRefusals, ...deliveryResult, ...sessionAddress, ...linkReceipt, ...takeExpectedVersion, ...restart,
                ...(result.takeRefusal === undefined ? {} : { takeRefusal: result.takeRefusal }),
                ...(result.taskStart === undefined ? {} : { taskStart: result.taskStart }),
                ...(result.baseUnavailable === undefined ? {} : { baseUnavailable: result.baseUnavailable }),
                ...(result.outsideTake === undefined ? {} : { outsideTake: result.outsideTake }),
                sessionId: result.sessionId,
                disposition: result.disposition,
                ...(result.failure === undefined ? {} : { failure: result.failure }),
                ...(result.delivery === undefined ? {} : { delivery: result.delivery }),
                ...(preparedReviewWorkspace === undefined ? {} : { preparedReviewWorkspace }),
            };
        }
        case 'creationPending': {
            const preparedReviewWorkspace = preparedReviewWorkspaceForWire(result.workspace);
            return {
                v: 1,
                type: 'creationPending',
                outcome: result.outcome,
                ...(result.taskStart === undefined ? {} : { taskStart: result.taskStart }),
                ...(preparedReviewWorkspace === undefined ? {} : { preparedReviewWorkspace }),
            };
        }
        case 'creationFailed': {
            const preparedReviewWorkspace = result.committedSessionId === undefined
                ? undefined
                : preparedReviewWorkspaceForWire(result.workspace);
            return {
                v: 1,
                type: 'creationFailed',
                failureCode: result.failureCode,
                spawnFailure: result.spawnFailure,
                ...(result.taskStart === undefined ? {} : { taskStart: result.taskStart }),
                ...(input.destination.kind !== 'crew' || result.committedSessionId === undefined
                    ? {} : { committedSessionId: result.committedSessionId }),
                ...(result.failureCause === undefined ? {} : { failureCause: result.failureCause }),
                ...(preparedReviewWorkspace === undefined ? {} : { preparedReviewWorkspace }),
            };
        }
        case 'workspacePreparationFailed':
            return {
                v: 1,
                type: 'workspacePreparationFailed',
                reason: result.reason,
                retryable: result.retryable,
                ...(result.failure === undefined ? {} : { failure: result.failure }),
            };
        case 'rejected':
            return { v: 1, type: 'rejected', reason: result.reason };
    }
}

/** Carries source-returned facts across a start retry without rerunning SCM. */
function preparedReviewWorkspaceForWire(
    workspace: Extract<
        TriageEntrySessionStartResultV1,
        Readonly<{ type: 'opened' | 'linked' | 'creationPending' | 'creationFailed' | 'linkPending' | 'openPending' }>
    >['workspace'],
) {
    if (workspace.kind !== 'preparedReviewWorkspace') return undefined;
    return {
        repositoryPath: workspace.directory,
        branch: workspace.branch,
        created: workspace.created,
        pullRequest: workspace.pullRequest,
        currentness: workspace.currentness,
    };
}

/**
 * Projects the one live continuation from a source-prepared selected PR. This
 * is deliberately narrower than the prepared workspace facts: review scope is
 * recreated only after the source rereads the PR immediately before
 * `review.start`, and its generic producer remains the sole parser of the
 * opaque pull-request reference.
 */
function reviewContinuationFor(
    input: Pick<TriageStartEntrySessionInputV1, 'destination'>,
    result: Extract<
        TriageEntrySessionStartResultV1,
        Readonly<{ type: 'opened' | 'linked' }>
    >,
): NonNullable<Extract<
    TriageStartEntrySessionResultV1,
    Readonly<{ type: 'opened' | 'linked' }>
>['review']> | undefined {
    if (input.destination.kind !== 'new'
        || input.destination.materialization.kind !== 'reviewWorkspace'
        || result.workspace.kind !== 'preparedReviewWorkspace'
        || result.workspace.reviewEligibility.status !== 'eligible') {
        return undefined;
    }
    const request = input.destination.materialization.request;
    if (request.workspace === null) return undefined;
    return {
        instance: request.instance,
        entryRef: request.entryRef,
        lastKnownLocator: request.lastKnownLocator,
        observed: request.observed,
        workspace: request.workspace,
        repositoryPath: result.workspace.directory,
        pullRequest: result.workspace.pullRequest,
    };
}

/**
 * The workspace facts a resumed phase re-reports, read from the one owner.
 *
 * A resume repeats a phase of a start that already happened, so the facts it
 * echoes are the ones that start settled on. Reference/project facts derive
 * from the original materialization. A prepared selected-PR result is carried
 * back only by the pending result itself, so retrying link/open cannot re-run
 * a source-owned local materialization.
 */
function resumedWorkspaceFacts(
    destination: TriageStartEntrySessionInputV1['destination'],
    resume: NonNullable<TriageStartEntrySessionInputV1['resume']>,
): TriageEntrySessionPendingPhaseV1['workspace'] | undefined {
    if (destination.kind !== 'new') {
        return { kind: 'referenceOnly' };
    }
    if (destination.materialization.kind !== 'reviewWorkspace') {
        return materializationWorkspaceFacts(destination.materialization);
    }
    const prepared = resume.preparedReviewWorkspace;
    if (prepared === undefined) return undefined;
    return preparedReviewWorkspaceFactsFor({
        kind: 'prepared',
        repositoryPath: prepared.repositoryPath,
        branch: prepared.branch,
        created: prepared.created,
        pullRequest: prepared.pullRequest,
        currentness: prepared.currentness,
    }, destination.materialization.request.observed);
}

function isJsonRecord(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function takeLinkedIssueForPullRequestImprove(
    { review, sessionId, fixIssue }: TriageStartPullRequestReviewInputV1,
    context: PluginInvocationContext,
) {
    const collections = bindCorpusCollections(requireTriageAccountStorage(context));
    const sourceRelations = createTriageSourceSessionRelations(context, collections);
    const linkRead = { collections, sourceRelations, signal: context.signal };
    const readChoices = (entryRef: typeof review.entryRef) => readFixPullRequestChoices({ ...linkRead, entryRef });
    const refuseRead = (error: unknown): never => {
        throwIfAborted(context.signal);
        throw new PluginError(isPluginError(error) ? { ...error.data, effectAttempted: false }
            : { code: 'action_failed', effectAttempted: false });
    };
    const view = await sourceRelations.readSources({ entryRef: fixIssue?.entryRef ?? review.entryRef })
        .catch((error: unknown) => {
            throwIfAborted(context.signal);
            if (fixIssue !== undefined) refuseRead(error);
            return undefined;
        });
    if (view === undefined) return;
    const { sources, configured } = view;
    const workflowSubjectOf = (entryRef: typeof review.entryRef) => sources.get(renderSourceQualifiedId(entryRef.source))
        ?.descriptor.kinds.find(kind => kind.id === entryRef.kindId)?.workflowSubject ?? null;
    const projection = { workflowSubjectOf, observationOf: () => null };
    const hasPullRequest = (links: Parameters<typeof resolveFixPullRequests>[0]) =>
        resolveFixPullRequests(links, projection).candidates.some(({ entryRef }) => sameTriageEntryReference(entryRef, review.entryRef));

    let issue = fixIssue;
    if (issue === undefined) {
        const { coLinked, incomplete } = await readTriageCoLinkedEntries({ ...linkRead, entryRef: review.entryRef });
        if (incomplete) return;
        const knownIssues = coLinked.filter(link => isOutsideTaskSubjectV1(workflowSubjectOf(link.entryRef)));
        const linkedIssues = await Promise.all(knownIssues.map(async link => {
            const choice = await readChoices(link.entryRef);
            return hasPullRequest({ ...choice, incomplete: false,
                coLinked: [{ ...link, entryRef: review.entryRef }] }) ? link : undefined;
        })).catch(() => { throwIfAborted(context.signal); return undefined; });
        if (linkedIssues === undefined) return;
        const [only, ...others] = linkedIssues.filter(link => link !== undefined);
        if (only?.sourceInstanceId === undefined || others.length > 0) return;
        issue = { entryRef: only.entryRef, sourceInstanceId: only.sourceInstanceId };
    }
    const explicitLinks = fixIssue === undefined ? undefined
        : await readFixPullRequestSources({ ...linkRead, entryRef: fixIssue.entryRef, requireComplete: true }).catch(refuseRead);
    if (explicitLinks?.dismissed.some(entryRef => sameTriageEntryReference(entryRef, review.entryRef))) {
        throw new PluginError({ code: 'sourceUnavailable', effectAttempted: false });
    }

    const source = await observeTriageOutsideTaskSource(issue, context);
    if (source.kind === 'unavailable') {
        if (fixIssue === undefined) return;
        throw new PluginError({ code: source.failure?.codes[0] ?? 'sourceUnavailable',
            effectAttempted: false, retryable: source.retryable,
            ...(source.failure === undefined ? {} : { details: projectNativeJsonValueForTransport(source.failure) }),
        });
    }
    if (fixIssue !== undefined && explicitLinks !== undefined) {
        const instance = configured.records.find(({ value }) => configuredSourceInstanceIsOwnedBy(value, fixIssue.entryRef.source)
            && value.configured.instance.sourceInstanceId === fixIssue.sourceInstanceId)?.value.configured;
        if (instance === undefined || !isOutsideTaskSubjectV1(workflowSubjectOf(fixIssue.entryRef))) {
            throw new PluginError({ code: 'sourceUnavailable', effectAttempted: false });
        }
        if (!hasPullRequest(explicitLinks)) {
            const native = await readTriageNativeFixPullRequests({
                v: 1, entryRef: fixIssue.entryRef, sourceContext: { instance, lastKnownLocator: source.locator },
            }, {
                sourceRelations,
                execute: (operation, input, options) => context.services.actions.executeAdmittedTargetedOperation(operation, input, options),
                signal: context.signal,
            });
            if (native.incomplete) {
                throw new PluginError({ code: native.nativeFailure?.code ?? 'sourceUnavailable', effectAttempted: false,
                    ...(native.nativeFailure === undefined ? {} : { details: projectNativeJsonValueForTransport(native.nativeFailure) }),
                });
            }
            if (!hasPullRequest({ ...explicitLinks, native: native.candidates })) {
                throw new PluginError({ code: 'sourceUnavailable', effectAttempted: false });
            }
        }
    }
    const take = await admitTriageOutsideTaskForImprove({ entryRef: issue.entryRef, title: source.title, sessionId }, context);
    if (take === undefined) return;
    if (take.status === 'taken') return take.claimOwnedByCall === true ? take.receipt : undefined;
    if (take.status === 'held_by_owned_session') {
        throw new PluginError({ code: take.take.status, effectAttempted: false,
            details: projectNativeJsonValueForTransport({ take: take.take, openHolder: true }) });
    }
    throw new PluginError({ code: 'reason' in take ? take.reason : take.status,
        ...('message' in take && take.message !== undefined ? { message: take.message } : {}),
        ...(take.status === 'uncertain' ? {} : { effectAttempted: false }),
        details: projectNativeJsonValueForTransport(take) });
}

async function releaseRefusedImproveClaim(
    claim: TriageTaskClaimReceiptV1 | undefined,
    sessionId: TriageStartPullRequestReviewInputV1['sessionId'],
    context: PluginInvocationContext,
    refusal: PluginError,
): Promise<PluginError> {
    if (claim?.task === undefined) return refusal;
    const release = await releaseInternalTaskForSession(claim.task, sessionId, claim, context)
        .catch(error => ({ kind: 'failed' as const, code: isPluginError(error) ? error.code : 'action_failed' }));
    if (release.kind === 'released') return refusal;
    return new PluginError({ ...refusal.data, diagnostics: [
        ...(refusal.data.diagnostics ?? []), { code: release.code, severity: 'error' },
    ] });
}

/**
 * The terminal selected-PR review transition: one carrier-backed reread,
 * generic scope production, then the incumbent generic Review owner. Authoring
 * has already settled; selected-source verification remains adjacent to start.
 */
export function createTriageStartPullRequestReviewActionHandler(): ActionHandler<
    TriageStartPullRequestReviewInputV1,
    TriageStartPullRequestReviewResultV1
> {
    return async (input, context: PluginInvocationContext) => {
        const compositionInput = input.reviewInput;
        if (!isJsonRecord(compositionInput)) {
            return { v: 1, status: 'refused', reason: 'reviewRejected' };
        }
        const rulePaths = input.review.selectedPaths;
        const requestedPaths = [compositionInput.selectedPaths, compositionInput.selectedFiles].flatMap(value =>
            Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);
        const selectedPaths = rulePaths && requestedPaths.length > 0
            ? rulePaths.filter(path => requestedPaths.includes(path)) : rulePaths;
        if (selectedPaths?.length === 0) return { v: 1, status: 'refused', reason: 'reviewRejected' };
        // The selected PR owns the Session, checkout, and comparison.
        const admission = ReviewStartInputSchema.safeParse({
            ...compositionInput,
            cwd: input.review.repositoryPath, scope: 'changes',
            comparisonId: input.comparisonId, scmReviewScope: undefined, scmPullRequestReviewScope: undefined,
            ...(selectedPaths === undefined ? {} : { selectedPaths, selectedFiles: undefined }),
            ...(input.review.inlineThreshold === undefined ? {} : { inlineThreshold: input.review.inlineThreshold }),
            sessionId: input.sessionId,
            source: input.comparisonSource,
            changeType: 'committed',
            base: { kind: 'commit', baseCommit: input.review.observed.baseSha },
        });
        if (!admission.success) return { v: 1, status: 'refused', reason: 'reviewRejected' };
        const verified = await verifyTriagePullRequestReviewWorkspace(input, context,
            (input.comparisonSource !== undefined || admission.data.outputs?.includes('walkthrough') === true)
                && input.comparisonId === undefined);
        if (verified.status !== 'verified') {
            const { sourceResult: _sourceResult, ...refusal } = verified;
            return refusal;
        }
        const claim = admission.data.then === 'improve' ? await takeLinkedIssueForPullRequestImprove(input, context) : undefined;
        const reviewStartInput = {
            ...admission.data,
            scmPullRequestReviewScope: verified.scope,
            ...(verified.comparisonId === undefined ? {} : { comparisonId: verified.comparisonId }),
        };
        // Projection omits optional undefined members without changing the validated native Action shape.
        const fanout = await context.services.actions.execute(REVIEW_START_ACTION_ID,
            projectNativeJsonValueForTransport(reviewStartInput) as typeof reviewStartInput,
            context.signal === undefined ? undefined : { signal: context.signal }).catch(async (error: unknown) => {
            if (!isPluginError(error) || error.data.effectAttempted !== false || isActionOutcomeUnknownErrorCodeV1(error.code)) throw error;
            throw await releaseRefusedImproveClaim(claim, input.sessionId, context, error);
        });
        const parsed = readReviewStartActionResultV1(fanout, admission.data);
        let relationFailure: TriageNewSessionFailureV1 | undefined;
        if (parsed.reviewRound !== undefined) {
            // The Review is admitted; its relation is recorded from the receipt so no reader has to infer it.
            // A failed relation write stays visible beside that receipt and cannot invite another Review start.
            try {
                const relation = await setAdmittedReview({
                    collections: bindCorpusCollections(requireTriageAccountStorage(context)),
                    entryRef: input.review.entryRef,
                    displayAtMark: { title: input.review.lastKnownLocator.displayPath ?? input.review.entryRef.entryId,
                        scopeLabel: input.review.entryRef.collisionScope },
                    admittedReview: parsed.reviewRound, nowMs: Date.now(),
                    ...(context.signal === undefined ? {} : { signal: context.signal }),
                });
                if (relation.status === 'conflict') relationFailure = { codes: ['conflict'] };
            } catch (error) {
                relationFailure = projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] };
            }
        }
        if (parsed.kind === 'native' && parsed.runs.length === 0) {
            const [firstRefusal, ...otherRefusals] = parsed.failed;
            // A person-only Review has no executable reviewers and can still be admitted.
            if (firstRefusal !== undefined) {
                const refusal = new PluginError({
                    code: firstRefusal.errorCode,
                    effectAttempted: false,
                    // The launch owner's typed cause reaches the caller unchanged.
                    ...(parsed.startRefusal?.failureCause === undefined ? {} : { failureCause: parsed.startRefusal.failureCause }),
                    diagnostics: otherRefusals.map(({ errorCode }) => ({ code: errorCode, severity: 'error' as const })),
                    details: projectNativeJsonValueForTransport({
                        reviewResult: fanout, review: parsed.reviewRound, failure: relationFailure,
                    }),
                });
                throw await releaseRefusedImproveClaim(claim, input.sessionId, context, refusal);
            }
        }
        if (parsed.kind !== 'outcome_unknown' || parsed.reviewRound !== undefined) {
            return { v: 1, status: 'accepted', reviewResult: projectNativeJsonValueForTransport(fanout),
                ...(parsed.kind === 'outcome_unknown' || parsed.kind === 'native' && parsed.failed.length > 0 ? { partial: true } : {}),
                ...(relationFailure === undefined ? {} : { failure: relationFailure }),
                ...(parsed.reviewRound === undefined ? {} : { review: parsed.reviewRound }) };
        }
        // The caller can still open the existing Session after an uncertain start.
        const answer = projectNativeJsonValueForTransport(fanout);
        const items = isJsonRecord(answer) && Array.isArray(answer.results) ? answer.results : [];
        throw new PluginError({
            code: 'action_outcome_unknown',
            details: answer,
            diagnostics: items.flatMap(item => typeof item === 'object' && item !== null
                && !Array.isArray(item) && item.ok === false && typeof item.errorCode === 'string'
                ? [{ code: item.errorCode, severity: 'error' as const }] : []),
        });
    };
}

function effectiveTriageSessionTake(input: TriageStartEntrySessionInputV1): TriageStartEntrySessionInputV1['take'] {
    const { take, resume } = input;
    if (take !== undefined && 'expectedVersion' in take && resume?.phase !== 'creationPending'
        && resume?.takeExpectedVersion !== undefined) {
        return { expectedVersion: resume.takeExpectedVersion, ...(take.base === undefined ? {} : { base: take.base }) };
    }
    return take;
}

export async function startTriageEntrySession(
    input: TriageStartEntrySessionInputV1,
    deps: TriageEntrySessionActionDepsV1,
): Promise<TriageStartEntrySessionResultV1> {
    const orchestratorDeps = {
        execute: deps.execute,
        linkSession: deps.linkSession,
        takeOutsideAttachment: deps.takeOutsideAttachment,
        ...(deps.takeOutsideTask === undefined ? {} : { takeOutsideTask: deps.takeOutsideTask }),
        ...(deps.keepSessionOnOutsideTakeRefusal === true ? { keepSessionOnOutsideTakeRefusal: true as const } : {}),
        ...(deps.releaseTaskClaim === undefined ? {} : { releaseTaskClaim: deps.releaseTaskClaim }),
        ...(deps.taskDraft === undefined ? {} : { taskDraft: deps.taskDraft }),
        ...(deps.prepareReviewWorkspace === undefined
            ? {}
            : { prepareReviewWorkspace: deps.prepareReviewWorkspace }),
        ...(deps.signal ? { signal: deps.signal } : {}),
    };
    const delivery = input.delivery === undefined
        ? undefined
        : {
            ...(input.delivery.text === undefined ? {} : { text: input.delivery.text }),
            attachments: input.delivery.attachments,
            idempotencyKey: input.delivery.idempotencyKey,
            ...(input.delivery.forgeEvidence === undefined ? {} : { forgeEvidence: input.delivery.forgeEvidence }),
            ...(input.delivery.returnResult === undefined ? {} : { returnResult: input.delivery.returnResult }),
        };

    // A resume is not a second start path. It reaches the incumbent phase-retry
    // owner with the caller's retained identity. Link/open resumes never spawn;
    // a creation-pending resume re-enters the canonical creator under the same
    // creation key so it can rejoin, rather than creating a second logical
    // Session. Nothing rematerializes and no new creation key is minted. A selected-PR retry
    // carries the source result that its own previous pending response returned;
    // a raw caller that lacks it fails closed rather than invoking SCM again.
    // A Crew has no Triage materialization to recover. A creation retry
    // uses its original native selector and creation key.
    if (input.resume && !(input.resume.phase === 'creationPending' && input.destination.kind === 'crew')) {
        if (input.resume.phase !== 'creationPending' && input.take !== undefined && 'kind' in input.take
            && ((input.destination.kind === 'existing' && input.resume.sessionId !== input.destination.sessionId)
                || (input.resume.taskClaim !== undefined && (input.resume.taskClaim.task === undefined
                    || input.resume.taskClaim.attempt.sessionId !== input.resume.sessionId)))) {
            return { v: 1, type: 'linkPending', sessionId: input.resume.sessionId, disposition: input.resume.disposition,
                outsideTake: { status: 'refused', reason: 'invalid_input' } };
        }
        const take = effectiveTriageSessionTake(input);
        if (input.resume.phase !== 'creationPending' && take !== undefined && 'expectedVersion' in take) {
            const { sessionId, taskClaim } = input.resume;
            if ((input.destination.kind === 'existing' && sessionId !== input.destination.sessionId)
                || (taskClaim !== undefined && (taskClaim.attempt.sessionId !== sessionId
                    || taskClaim.version !== take.expectedVersion + 1))) {
                return { v: 1, type: 'linkPending', sessionId, disposition: input.resume.disposition,
                    takeRefusal: 'invalid_input', failure: { codes: ['invalid_input'] } };
            }
        }
        const workspace = resumedWorkspaceFacts(input.destination, input.resume);
        if (workspace === undefined) {
            return {
                v: 1,
                type: 'workspacePreparationFailed',
                reason: 'refused',
                retryable: false,
            };
        }
        const pending = input.resume.phase === 'creationPending'
            ? (() => {
                const destination = destinationFrom(input.destination);
                if (destination.kind !== 'new') return undefined;
                const directory = workspace.kind === 'referenceOnly'
                    ? destination.materialization.kind === 'reviewWorkspace'
                        ? undefined
                        : destination.materialization.directory
                    : workspace.directory;
                return directory === undefined ? undefined : {
                    type: 'creationPending' as const,
                    creationKey: destination.creationKey,
                    spawn: destination.spawn,
                    directory,
                    workspace,
                    ...(input.resume.taskStart === undefined ? {} : { taskStart: input.resume.taskStart }),
                };
            })()
            : {
                // The existing Session's Task receipt supplies the same admitted branch on a send retry.
                type: input.resume.delivery === undefined && (deps.takeOutsideAttachment !== undefined
                    || (take !== undefined && (input.resume.taskClaim === undefined
                        || (delivery !== undefined && input.destination.kind === 'existing' && 'expectedVersion' in take))))
                    ? 'linkPending' as const : input.resume.phase,
                sessionId: input.resume.sessionId,
                disposition: input.resume.disposition,
                workspace,
                ...(input.resume.taskClaim === undefined ? {} : { taskClaim: input.resume.taskClaim }),
                ...(input.resume.taskStart === undefined ? {} : { taskStart: input.resume.taskStart }),
                ...(input.resume.delivery === undefined
                    ? {}
                    : { settledDelivery: input.resume.delivery }),
            };
        if (pending === undefined) {
            return { v: 1, type: 'workspacePreparationFailed', reason: 'refused', retryable: false };
        }
        return projectTriageEntrySessionStartResultV1(await resumeEntrySessionStart(orchestratorDeps, {
            entryRef: input.entryRef,
            display: input.display,
            pending,
            serverId: startResumeServerId(input),
            ...(delivery === undefined ? {} : { delivery }),
            ...(input.orchestrate === undefined ? {} : { orchestrate: input.orchestrate }),
            ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
            ...(input.manager === undefined ? {} : { manager: input.manager }),
        }), input);
    }

    const result = await startEntrySession(orchestratorDeps, {
        // Passed through exactly as the caller's projection produced it, for the
        // same reason the link Action does: the link's address is derived from
        // this reference, so a reference this module rebuilt could address a
        // second row for one relationship.
        entryRef: input.entryRef,
        display: input.display,
        workspaceMode: input.workspaceMode,
        destination: destinationFrom(input.destination, deps.existingPlacement),
        ...(input.taskStart === undefined ? {} : { taskStart: input.taskStart }),
        ...(input.orchestrate === undefined ? {} : { orchestrate: input.orchestrate }),
        ...(delivery === undefined ? {} : { delivery }),
        ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
        ...(input.manager === undefined ? {} : { manager: input.manager }),
    });
    return projectTriageEntrySessionStartResultV1(result, input);
}

type SessionApprovalReceipt = Exclude<TriageStartEntrySessionActionResultV1, TriageStartEntrySessionResultV1>;

/** Leaves the start phases when one of their Session Actions waits for approval. */
class SessionActionApprovalDeferred extends Error {
    constructor(readonly receipt: SessionApprovalReceipt) {
        super('triage:sessionAction:approvalDeferred');
    }
}

/** Runs the common start phases in the invocation that owns this preparation. */
export async function startTriageEntrySessionInContext(
    input: TriageStartEntrySessionInputV1,
    context: Parameters<typeof createTriageSourceSessionRelations>[0] & Parameters<typeof requireTriageAccountStorage>[0],
    prepareReviewWorkspace?: TriageReviewWorkspacePreparationDepsV1,
    existingPlacement?: TriageEntrySessionActionDepsV1['existingPlacement'],
    taskDraft?: TriageEntrySessionActionDepsV1['taskDraft'],
): Promise<TriageStartEntrySessionResultV1> {
    const take = effectiveTriageSessionTake(input);
    const takeWillDeliver = take !== undefined && 'kind' in take && input.delivery !== undefined
        && (input.resume === undefined || input.resume.phase === 'creationPending' || input.resume.delivery === undefined);
    if (takeWillDeliver) {
        const source = await observeTriageOutsideTaskSource(input, context);
        if (source.kind === 'unavailable') {
            return { v: 1, type: 'workspacePreparationFailed', reason: source.retryable ? 'failed' : 'refused',
                retryable: source.retryable, ...(source.failure === undefined ? {} : { failure: source.failure }) };
        }
    }
    const retainedTaskStart = input.resume?.taskStart ?? (input.approvalArtifactId === undefined ? undefined : input.taskStart);
    const preparedTaskStart = input.destination.kind !== 'existing' && isInternalTaskReferenceV1(input.entryRef)
        ? retainedTaskStart !== undefined
            ? prepareSessionStartV1({
                taskStart: { status: 'applied' as const, start: retainedTaskStart },
                checkoutCreation: { kind: 'git_worktree', displayName: 'session', baseRef: null, automatic: true } satisfies SessionAuthoringCheckoutCreationDraftV1,
            })
            : input.resume === undefined && input.approvalArtifactId === undefined && take !== undefined && 'expectedVersion' in take
                ? prepareSessionStartV1({
                    taskStart: await readInternalTaskStartV1(input.entryRef, context, take),
                    checkoutCreation: { kind: 'git_worktree', displayName: 'session', baseRef: null, automatic: true } satisfies SessionAuthoringCheckoutCreationDraftV1,
                })
                : undefined
        : undefined;
    const refusal = preparedTaskStart?.ok === false ? preparedTaskStart.refusal : undefined;
    if (refusal) {
        if (refusal.status === 'refused' && !('baseUnavailable' in refusal)) {
            return { v: 1, type: 'creationFailed', failureCode: refusal.reason };
        }
        return { v: 1, type: 'workspacePreparationFailed', reason: refusal.status === 'failed' ? 'failed' : 'refused',
            retryable: refusal.status === 'failed' || refusal.status === 'unavailable',
            failure: { codes: ['reason' in refusal ? refusal.reason : INTERNAL_TASK_DATA_UNAVAILABLE_V1.code] },
            ...('baseUnavailable' in refusal && refusal.baseUnavailable !== undefined ? { baseUnavailable: refusal.baseUnavailable } : {}) };
    }
    const admittedTaskStart = preparedTaskStart?.ok === true ? preparedTaskStart : undefined;
    const collections = bindCorpusCollections(requireTriageAccountStorage(context));
    const relations = createTriageSourceSessionRelations(context, collections);
    const hasAttachmentTakes = input.delivery?.attachments.some(attachment => attachment.take !== undefined) === true;
    const result = await startTriageEntrySession({
        ...input,
        taskStart: admittedTaskStart?.admission,
    }, {
        ...(hasAttachmentTakes ? {
            takeOutsideAttachment: async (sessionId, attachment, take, deliveryKey) => {
                const source = await observeTriageOutsideTaskSource(attachment, context);
                if (source.kind === 'unavailable') return {
                    status: source.retryable ? 'failed' : 'refused',
                    reason: source.failure?.codes[0] ?? 'unavailable',
                };
                const takeInput = {
                    sessionId, entryRef: attachment.entryRef, title: take.title, archivedTake: take.archivedTake,
                    takeKey: JSON.stringify([deliveryKey, triageEntryRowKey(attachment.entryRef)]),
                };
                const result = await takeTriageOutsideTaskForSession(takeInput, context);
                return result.status === 'uncertain' ? await takeTriageOutsideTaskForSession(takeInput, context) : result;
            },
        } : {}),
        ...(taskDraft === undefined ? {} : { taskDraft }),
        releaseTaskClaim: (sessionId, receipt, entryRef = input.entryRef) =>
            releaseInternalTaskForSession(receipt.task ?? entryRef, sessionId, receipt, context),
        linkSession: async (link) => {
            if (take !== undefined && 'expectedVersion' in take && sameTriageEntryReference(link.entryRef, input.entryRef)) {
                const deliveryKey = input.delivery?.idempotencyKey;
                const takeKey = input.takeKey ?? deliveryKey
                    ?? (input.destination.kind === 'existing' ? undefined : input.destination.creationKey);
                const admission = link.taskStart ?? admittedTaskStart?.admission;
                const result = await takeInternalTaskForSession(link.entryRef, link.sessionId, take, takeKey, context,
                    input.destination.kind === 'existing' ? { kind: 'existing', admission }
                        : admission === undefined ? undefined : { kind: 'new', admission });
                // A refused follow-up can’t undo the Take for an earlier delivery.
                if (result.status === 'linked' && (deliveryKey !== undefined || taskDraft !== undefined) && input.takeKey !== undefined
                    && result.taskClaim.beforeTake === undefined) {
                    const { claimOwnedByCall: _earlierTake, ...linked } = result;
                    return linked;
                }
                return result;
            }
            const result = await relations.write({ ...link,
                sourceInstanceId: link.sourceInstanceId ?? (sameTriageEntryReference(link.entryRef, input.entryRef) ? input.sourceInstanceId : undefined),
                linked: true }).catch((error: unknown) => {
                if (!isPluginError(error)) throw error;
                return { status: 'failed', failure: error } as const;
            });
            if (result.status === 'linked') return result;
            const failure = result.status === 'failed' ? projectTriageNewSessionFailureV1(result.failure) : undefined;
            return { status: 'failed', ...(failure === undefined ? {} : { failure }) };
        },
        ...(takeWillDeliver ? {
            ...(take.archivedTake === undefined ? {} : { keepSessionOnOutsideTakeRefusal: true as const }),
            takeOutsideTask: (sessionId: string) => takeTriageOutsideTaskForSession({
                sessionId, entryRef: input.entryRef, title: take.title, archivedTake: take.archivedTake,
                takeKey: input.delivery?.idempotencyKey ?? (input.destination.kind === 'new' ? input.destination.creationKey : undefined),
                replay: input.resume?.phase !== 'creationPending' ? input.resume?.taskClaim?.task : undefined,
            }, context),
        } : {}),
        execute: async (actionId, actionInput, options) => {
            const answered: { [Id in TriageSessionActionIdV1]?: PluginActionResultById[Id] } = {};
            if (actionId === 'session.spawn_new' && input.approvalArtifactId !== undefined) {
                // The earlier press asked already: take up its answer instead of asking again.
                const asked = await context.services.actions.execute('approval.request.get',
                    { artifactId: input.approvalArtifactId }, options ?? {});
                // A request that can't be read yet is still waiting too.
                if (isPluginActionApprovalRequestCreated(asked) || asked.request.status === 'open'
                    || asked.request.status === 'approved' || asked.request.status === 'executing') throw new SessionActionApprovalDeferred({
                    kind: 'approval_request_created', artifactId: input.approvalArtifactId, actionId,
                    ...(retainedTaskStart === undefined ? {} : { taskStart: retainedTaskStart }),
                });
                const { request } = asked;
                if (request.status === 'executed' && request.execution?.ok === true) {
                    // The host recorded this Action's own checked result.
                    const created = request.execution.result as PluginActionResultById['session.spawn_new'];
                    if ('type' in created && created.type === 'success') answered['session.spawn_new'] = created;
                }
            }
            const earlier = answered[actionId];
            if (earlier !== undefined) return earlier;
            const result = await context.services.actions.execute(
                actionId,
                actionId === 'session.spawn_new' && admittedTaskStart?.base !== undefined
                    ? { ...actionInput, checkoutCreationDraft: admittedTaskStart.checkoutCreation }
                    : actionInput,
                {
                    ...options,
                    ...(admittedTaskStart?.provenance.base === undefined ? {} : { sessionStartBaseProvenance: admittedTaskStart.provenance.base }),
                    ...(admittedTaskStart?.admission === undefined ? {} : { admittedTaskStart: admittedTaskStart.admission }),
                },
            );
            if (isPluginActionApprovalRequestCreated(result)) {
                throw new SessionActionApprovalDeferred({
                    ...result,
                    ...(admittedTaskStart?.admission === undefined ? {} : { taskStart: admittedTaskStart.admission }),
                });
            }
            return result;
        },
        ...(prepareReviewWorkspace === undefined ? {} : { prepareReviewWorkspace }),
        ...(existingPlacement === undefined ? {} : { existingPlacement }),
        ...(context.signal ? { signal: context.signal } : {}),
    });
    if (result.type === 'creationFailed' && result.failureCause?.errorCode === 'ref_unavailable'
        && admittedTaskStart?.base?.source === 'predecessor') {
        const refusal = internalTaskBaseUnavailableV1(admittedTaskStart.base.predecessor);
        return { ...result, failureCode: refusal.reason, baseUnavailable: refusal.baseUnavailable };
    }
    return result;
}

export function createTriageStartEntrySessionActionHandler(): ActionHandler<
    TriageStartEntrySessionInputV1,
    TriageStartEntrySessionActionResultV1
> {
    return async (input, context: PluginInvocationContext) => {
        const prepareReviewWorkspace = input.destination.kind === 'new' && input.destination.materialization.kind === 'reviewWorkspace'
            ? await readCurrentPrepareReviewWorkspace(input.destination.materialization.request, input.prepareReviewWorkspaceSelection, context)
            : undefined;
        let { delivery } = input;
        if (delivery?.configuredText && delivery.text === undefined) {
            const text = isInternalTaskReferenceV1(input.entryRef) ? await readInternalTaskStartTextV1({ executeAction: executeInContext(context) }, { signal: context.signal }) : null;
            if (text === null) return { v: 1, type: 'creationFailed', failureCode: 'instruction_unavailable' };
            delivery = { ...delivery, text };
        }
        try {
            return await startTriageEntrySessionInContext({
                ...input,
                ...(delivery === undefined ? {} : { delivery }),
            }, context, typeof prepareReviewWorkspace === 'string' ? undefined : prepareReviewWorkspace);
        } catch (error) {
            // Nothing exists yet while creation waits; the host shows the receipt as the surface's pending approval.
            if (error instanceof SessionActionApprovalDeferred && error.receipt.actionId === 'session.spawn_new') return error.receipt;
            throw error;
        }
    };
}

export function createTriageUnlinkEntryFromSessionActionHandler(): TriageDataActionHandler<
    TriageUnlinkEntryFromSessionActionInputV1,
    TriageUnlinkEntryFromSessionActionResultV1
> {
    return async (input, context: TriageDataActionContext) => {
        const sessionId = SessionIdSchema.parse(input.sessionId);
        const result = await createTriageSourceSessionRelations(context,
            bindCorpusCollections(requireTriageAccountStorage(context))).write({ ...input,
            sessionId, linked: false });
        if (result.status === 'failed') throw result.failure;
        return { v: 1, status: result.status === 'linked' ? 'failed' : result.status };
    };
}
