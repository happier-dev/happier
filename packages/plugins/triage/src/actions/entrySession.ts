import { isInternalTaskReferenceV1 } from '../internalTasks/identity.js';
import { readInternalTaskStartTextV1 } from '../internalTasks/taskStart.js';
import { releaseInternalTaskForSession, takeInternalTaskForSession } from '../internalTasks/takeForSession.js';
import { executeInContext } from './contextActions.js';
import { REVIEW_START_ACTION_ID } from './actionIdsReview.js';
import { readCurrentPrepareReviewWorkspace, verifyTriagePullRequestReviewWorkspace } from './entryReviewWorkspace.js';
import { readTriageAdmittedSourceIndexV1 } from './accountDataSources.js';
import { createTriageReobserveEntryActionHandler } from './reobserveEntry.js';
import { isRetryableTriageSourceFailureV1 } from '../sourceResourceFailure.js';
import { readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { PluginError, type JsonValue, type PluginInvocationContext, } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionHandler, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import {
    type TriageVerifyReviewWorkspaceResultV1,
} from '@happier-dev/triage-protocol/v1';
import { projectNativeJsonValueForTransport, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { readReviewStartActionResultV1, ReviewStartInputSchema } from '@happier-dev/plugin-sdk/reviews';
import { readSessionAcceptedMachineWorkspace, SessionIdSchema, SessionStatusActionResultV1Schema, SessionMessageSendResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/sessions';

import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1 } from '../ui/header/newSessionSeedCommand.js';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { configuredSourceInstanceIsOwnedBy, findConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { setAdmittedReview } from '../corpus/marks/setPinned.js';
import { renderSourceQualifiedId, sameTriageEntryReference } from '../corpus/identity/components.js';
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
    releaseTaskClaim?: import('../sessions/entrySessionOrchestrator.js').TriageEntrySessionDepsV1['releaseTaskClaim'];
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

function startResumeServerId(input: TriageStartEntrySessionInputV1): string | undefined {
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
function projectStartResult(
    result: TriageEntrySessionStartResultV1,
    input: TriageStartEntrySessionInputV1,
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
    const taskClaim = result.taskClaim === undefined ? {} : { taskClaim: result.taskClaim };
    const linkReceipt = result.linkTag === undefined ? {} : { linkTag: result.linkTag };
    const takeVersion = (result.type === 'openPending' ? result.takeExpectedVersion : undefined)
        ?? (input.resume?.phase === 'creationPending' ? undefined : input.resume?.takeExpectedVersion);
    const takeExpectedVersion = takeVersion === undefined ? {} : { takeExpectedVersion: takeVersion };
    switch (result.type) {
        case 'opened': {
            const review = reviewContinuationFor(input, result);
            const preparedReviewWorkspace = result.delivery === 'outcomeUnknown'
                ? preparedReviewWorkspaceForWire(result.workspace)
                : undefined;
            return {
                v: 1,
                type: result.type,
                ...deliveryResult, ...deliveryFailure, ...sessionAddress, ...linkReceipt, ...taskClaim,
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
                ...deliveryResult, ...deliveryFailure, ...sessionAddress, ...linkReceipt, ...taskClaim, ...retryDelivery, ...takeExpectedVersion,
                ...(result.restartRequired === true ? { restartRequired: true } : {}),
                ...(result.cleanupFailure === undefined ? {} : { cleanupFailure: result.cleanupFailure }),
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
                ...deliveryResult, ...deliveryFailure, ...sessionAddress, ...linkReceipt, ...taskClaim,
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
                ...deliveryResult, ...sessionAddress, ...linkReceipt, ...takeExpectedVersion,
                ...(result.takeRefusal === undefined ? {} : { takeRefusal: result.takeRefusal }),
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
    input: TriageStartEntrySessionInputV1,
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
        const reviewStartInput = {
            ...admission.data,
            scmPullRequestReviewScope: verified.scope,
            ...(verified.comparisonId === undefined ? {} : { comparisonId: verified.comparisonId }),
        };
        // Projection omits optional undefined members without changing the validated native Action shape.
        const fanout = await context.services.actions.execute(REVIEW_START_ACTION_ID,
            projectNativeJsonValueForTransport(reviewStartInput) as typeof reviewStartInput,
            context.signal === undefined ? undefined : { signal: context.signal });
        const parsed = readReviewStartActionResultV1(fanout, admission.data);
        let relationFailure: TriageNewSessionFailureV1 | undefined;
        if (parsed.kind !== 'outcome_unknown' && parsed.reviewRound !== undefined) {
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
                throw new PluginError({
                    code: firstRefusal.errorCode,
                    // The launch owner's typed cause reaches the caller unchanged.
                    ...(parsed.startRefusal?.failureCause === undefined ? {} : { failureCause: parsed.startRefusal.failureCause }),
                    diagnostics: otherRefusals.map(({ errorCode }) => ({ code: errorCode, severity: 'error' as const })),
                    details: projectNativeJsonValueForTransport({
                        reviewResult: fanout, review: parsed.reviewRound, failure: relationFailure,
                    }),
                });
            }
        }
        if (parsed.kind !== 'outcome_unknown') {
            return { v: 1, status: 'accepted', reviewResult: projectNativeJsonValueForTransport(fanout),
                ...(parsed.kind === 'native' && parsed.failed.length > 0 ? { partial: true } : {}),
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
        return { expectedVersion: resume.takeExpectedVersion };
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
        ...(deps.takeOutsideTask === undefined ? {} : { takeOutsideTask: deps.takeOutsideTask }),
        ...(deps.releaseTaskClaim === undefined ? {} : { releaseTaskClaim: deps.releaseTaskClaim }),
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
                };
            })()
            : {
                type: input.take !== undefined && input.resume.taskClaim === undefined && input.resume.delivery === undefined
                    ? 'linkPending' as const : input.resume.phase,
                sessionId: input.resume.sessionId,
                disposition: input.resume.disposition,
                workspace,
                ...(input.resume.taskClaim === undefined ? {} : { taskClaim: input.resume.taskClaim }),
                ...(input.resume.delivery === undefined
                    ? {}
                    : { settledDelivery: input.resume.delivery }),
            };
        if (pending === undefined) {
            return { v: 1, type: 'workspacePreparationFailed', reason: 'refused', retryable: false };
        }
        return projectStartResult(await resumeEntrySessionStart(orchestratorDeps, {
            entryRef: input.entryRef,
            display: input.display,
            pending,
            serverId: startResumeServerId(input),
            ...(delivery === undefined ? {} : { delivery }),
            ...(input.orchestrate === undefined ? {} : { orchestrate: input.orchestrate }),
            ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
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
        ...(input.orchestrate === undefined ? {} : { orchestrate: input.orchestrate }),
        ...(delivery === undefined ? {} : { delivery }),
        ...(input.finalOpen === undefined ? {} : { finalOpen: input.finalOpen }),
    });
    return projectStartResult(result, input);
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
): Promise<TriageStartEntrySessionResultV1> {
    const take = effectiveTriageSessionTake(input);
    const takeWillDeliver = take !== undefined && 'kind' in take && input.delivery !== undefined
        && (input.resume === undefined || input.resume.phase === 'creationPending' || input.resume.delivery === undefined);
    if (takeWillDeliver) {
        const observed = input.sourceInstanceId === undefined || isInternalTaskReferenceV1(input.entryRef)
            ? undefined
            : await createTriageReobserveEntryActionHandler()({
                v: 1, entryRef: input.entryRef, sourceInstanceId: input.sourceInstanceId,
            }, context);
        // A corpus link can hold a submitted reference even if the tracker refused the read.
        // Confirm source access before creating a Session or looking up any matching Tasks.
        if (observed?.kind !== 'observed' || observed.observation.outcome.kind !== 'present') {
            const sourceFailure = observed?.kind === 'unavailable' ? observed.failure
                : observed?.kind === 'observed' && observed.observation.outcome.kind === 'unresolved'
                    ? observed.observation.outcome.failure : undefined;
            const retryable = sourceFailure !== undefined && isRetryableTriageSourceFailureV1(sourceFailure);
            const failure = sourceFailure === undefined
                ? observed?.kind === 'present_content_withheld' ? { codes: [observed.reason] } : undefined
                : { codes: [sourceFailure.code], source: sourceFailure,
                    ...(sourceFailure.requestId === undefined ? {} : { requestId: sourceFailure.requestId }) };
            return { v: 1, type: 'workspacePreparationFailed', reason: retryable ? 'failed' : 'refused',
                retryable, ...(failure === undefined ? {} : { failure }) };
        }
    }
    const collections = bindCorpusCollections(requireTriageAccountStorage(context));
    const relations = createTriageSourceSessionRelations(context, collections);
    return await startTriageEntrySession(input, {
        releaseTaskClaim: (sessionId, receipt) => releaseInternalTaskForSession(receipt.task ?? input.entryRef, sessionId, receipt, context),
        linkSession: async (link) => {
            if (take !== undefined && 'expectedVersion' in take && sameTriageEntryReference(link.entryRef, input.entryRef)) {
                const takeKey = input.delivery?.idempotencyKey ?? (input.destination.kind === 'existing' ? undefined : input.destination.creationKey);
                return takeInternalTaskForSession(link.entryRef, link.sessionId, take, takeKey, context);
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
            takeOutsideTask: async (sessionId: string) => {
                const attempt = { sessionId };
                const takeKey = input.delivery?.idempotencyKey ?? (input.destination.kind === 'new' ? input.destination.creationKey : undefined);
                if (!takeKey) return { status: 'refused', reason: 'invalid_input' } as const;
                const replay = input.resume?.phase !== 'creationPending' ? input.resume?.taskClaim?.task : undefined;
                const answer = await context.services.actions.execute('tasks.internal.create', {
                    fields: { title: take.title, about: input.entryRef },
                    claim: { kind: 'take', attemptBinding: attempt, takeKey, ...(replay === undefined ? {} : { replay }) },
                }, context.signal === undefined ? {} : { signal: context.signal }).catch((error: unknown) => {
                    if (!isPluginError(error)) throw error;
                    return { status: error.data.effectAttempted === false ? 'failed' : 'uncertain', reason: error.code } as const;
                });
                if (isPluginActionApprovalRequestCreated(answer)) {
                    return { status: 'refused', reason: 'approvalRequired' } as const;
                }
                if (answer.status === 'plan_applied') return { status: 'uncertain', reason: 'task_receipt_incomplete' } as const;
                if (answer.status === 'task_claimed' || answer.status === 'task_choices' || answer.status === 'unavailable') return answer;
                if (answer.status !== 'applied') return { status: answer.status, reason: answer.reason,
                    ...('task' in answer ? { task: answer.task } : {}) };
                if (answer.todo.version === undefined) return { status: 'uncertain', reason: 'task_receipt_incomplete' } as const;
                return { status: 'taken', receipt: { attempt, version: answer.todo.version,
                    task: { ownerAccountId: answer.todo.ownerAccountId ?? answer.scope.accountId, taskId: answer.todo.id } },
                    ...('claimOwnedByCall' in answer && answer.claimOwnedByCall === true ? { claimOwnedByCall: true } : {}) } as const;
            },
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
                actionInput,
                options ?? {},
            );
            if (isPluginActionApprovalRequestCreated(result)) {
                throw new SessionActionApprovalDeferred(result);
            }
            return result;
        },
        ...(prepareReviewWorkspace === undefined ? {} : { prepareReviewWorkspace }),
        ...(existingPlacement === undefined ? {} : { existingPlacement }),
        ...(context.signal ? { signal: context.signal } : {}),
    });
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
            return await startTriageEntrySessionInContext({ ...input, ...(delivery === undefined ? {} : { delivery }) }, context,
                typeof prepareReviewWorkspace === 'string' ? undefined : prepareReviewWorkspace);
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
