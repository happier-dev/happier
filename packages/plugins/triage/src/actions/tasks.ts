import { readAdmittedTriageEntryV1 } from './reobserveEntry.js';
import { admitTaskReviewSelection } from './taskReview.js';
import { setTaskOriginReview } from '../corpus/marks/setPinned.js';
import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';

import { TASK_RETURNED_EVENT_REF_V1 } from '@happier-dev/plugin-sdk/events';
import { TriageEntryRefV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, isPluginActionHandlerInvocationNotStartedAdvisory } from '@happier-dev/plugin-sdk/actions';
import { admitSourceFacts, INTERNAL_TASK_SOURCE_V1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TriageTaskWriteResultV1Schema, isInternalTaskReferenceV1, type TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { configuredSourceInstanceIsOwnedBy, findConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { renderSourceQualifiedId, sameTriageEntryReference, sameTriageSourceIdentity } from '../corpus/identity/components.js';
import { qualifySourceObservation } from '../corpus/fold/qualify.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { createInternalTask } from '../internalTasks/source.js';
import { isTriageHostActionCaller } from './callerSource.js';
import type {
    TriageCreateTaskActionInputV1,
    TriageCreateTaskActionResultV1,
    TriageDeleteTaskActionInputV1,
    TriageDeleteTaskActionResultV1,
    TriageEditTaskActionInputV1,
    TriageTransitionTaskActionInputV1,
} from './tasksProtocol.js';
import { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TriageLinkEntryToSessionActionResultV1Schema } from './sessionLinksProtocol.js';
import { TRIAGE_TASKS_SET_ORIGIN_ERROR_ACTION_LOCAL_ID_V1, TriageSetTaskOriginErrorResultV1Schema } from './taskOriginProtocol.js';
import { triageTaskLinkInvocationFailureV1, triageTaskWriteInvocationFailureV1 } from './taskWriteFailure.js';

type TaskWriteRequest =
    | Readonly<{ role: 'create'; input: TriageCreateTaskActionInputV1;
        prepareCopy?: (recoveryScope: string | undefined) => Promise<{ id: string } | { refusal: string }> }>
    | Readonly<{ role: 'edit'; input: TriageEditTaskActionInputV1 }>
    | Readonly<{ role: 'transition'; input: TriageTransitionTaskActionInputV1 }>;

/** Thin transport: the configured-instance and admitted source owners grant authority;
 * the source's named Action owns authorization, provider writes and settlement. */
export async function writeTask(request: TaskWriteRequest, context: TriageDataActionContext): Promise<TriageTaskWriteResultV1> {
    const caller = context.caller;
    const fromWorkflow = caller?.kind === 'automationRun';
    if (!isTriageHostActionCaller(context)
        && !(caller?.kind === 'plugin' && caller.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1)) {
        const cause = caller?.kind === 'automationRun' ? caller.cause : undefined;
        if (request.role !== 'transition' || request.input.claim !== undefined
            || cause?.kind !== 'trigger' || cause.triggerKind !== 'pluginEvent'
            || !sameTriageSourceIdentity(cause.evidence.eventRef, TASK_RETURNED_EVENT_REF_V1)) {
            return { kind: 'failed', failure: { class: 'permission', code: 'invalidCaller' } };
        }
        const about = TriageEntryRefV1Schema.safeParse(context.readAcceptedWorkflowTriggerEventValue?.(['about']));
        if (!about.success || !sameTriageEntryReference(about.data, request.input.entryRef)) {
            return { kind: 'failed', failure: { class: 'permission', code: 'invalidCaller' } };
        }
    }
    throwIfAborted(context.signal);
    const options = context.signal === undefined ? {} : { signal: context.signal };
    const address = request.role === 'create'
        ? { source: request.input.source, kindId: request.input.kindId }
        : request.input.entryRef;
    const readSetup = async () => {
        const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
        const observation = context.services.targetedContributions.observeForSelf(
            TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated: () => {} },
        );
        try {
            const admitted = await observation.readCurrent(options);
            const sources = indexTriageAdmittedSourcesV1(admitted.contributions);
            const row = await findConfiguredSourceInstanceRow(sourceInstances, request.input.sourceInstanceId, {
                ...options, accountDataSources: readAccountDataSourceRecordsV1(sources),
            });
            throwIfAborted(context.signal);
            return { row, sources, observation };
        } catch (error) {
            observation.dispose();
            throw error;
        }
    };
    let setup: Awaited<ReturnType<typeof readSetup>>;
    try { setup = await readSetup(); }
    catch (error) {
        // No source write has been dispatched; this failure cannot mean that it may have created or changed a task.
        return { kind: 'failed', failure: { class: 'unknown', code: isPluginError(error) ? error.code : 'taskSourceUnavailable' } };
    }
    try {
        const { row, sources } = setup;
        const configured = row?.value.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.active ? row.value.configured : null;
        const source = sources.get(renderSourceQualifiedId(address.source));
        if (configured === null || row === null || !configuredSourceInstanceIsOwnedBy(row.value, address.source) || source === undefined) {
            return { kind: 'failed', failure: { class: 'unsupportedContract', code: 'taskSourceUnavailable' } };
        }
        const kind = source.descriptor.kinds.find((candidate) => candidate.id === address.kindId);
        if (kind?.task !== true) return { kind: 'refused', reason: 'unsupportedKind' };
        if (request.role !== 'create'
            && (request.input.expectedVersion !== undefined && !(request.role === 'edit' && kind.versionedEdits === true)
                || request.role === 'transition' && request.input.claim !== undefined)
            && !isInternalTaskReferenceV1(request.input.entryRef)) {
            return { kind: 'refused', reason: 'unsupportedField' };
        }
        if (request.role !== 'transition') {
            const fields = request.role === 'create' ? kind.taskCapabilities?.createFields : kind.taskCapabilities?.editFields;
            if (Object.keys(request.input.fields).some((field) => !fields?.some((supported) => supported === field)
                || field === 'discussion' && !sameTriageSourceIdentity(address.source, INTERNAL_TASK_SOURCE_V1))) {
                return { kind: 'refused', reason: 'unsupportedField' };
            }
        }

        const acceptResult = (value: unknown): TriageTaskWriteResultV1 => {
            const result = TriageTaskWriteResultV1Schema.parse(value);
            if ('observation' in result && result.observation !== undefined) {
                const qualified = qualifySourceObservation({
                    source: address.source,
                    declaredKindIds: [address.kindId],
                    sourceInstanceId: request.input.sourceInstanceId,
                    observedAtMs: context.invokedAtMs,
                    observation: result.observation,
                    ...(request.role === 'create' ? {} : { requestedEntryRef: request.input.entryRef }),
                });
                if (qualified.status === 'rejected') {
                    // The write already ran. An unrelated observation proves
                    // neither success nor no effect, so never replay it.
                    return { kind: 'uncertain', failure: { class: 'unsupportedContract', code: 'taskObservationMismatch' } };
                }
            }
            return result;
        };
        const invokeWrite = async (operation: () => Promise<unknown>): Promise<TriageTaskWriteResultV1> => {
            try { return acceptResult(await operation()); }
            catch (error) {
                // The source needs the pressing person's review before any write; the
                // host carries this press's review back to their UI and re-presses.
                if (isPluginError(error) && error.code === 'action_interactive_review_required') throw error;
                // A canceled Copy can settle its saved attempt only with the dispatch owner's no-effect proof.
                if (request.role === 'create' && request.prepareCopy && context.signal?.aborted) {
                    return isPluginActionHandlerInvocationNotStartedAdvisory(error) && isPluginError(error)
                        ? { kind: 'refused', reason: error.code } : { kind: 'uncertain' };
                }
                return triageTaskWriteInvocationFailureV1(error);
            }
        };

        // These are exact declared roles, not a provider verb/payload envelope.
        // Original host-issued handles pass through unchanged. There is one call,
        // no replay and no aggregate confirming read after an uncertain write.
        if (request.role === 'create') {
            const operation = source.operations.create;
            if (operation === undefined) return { kind: 'refused', reason: 'unsupportedOperation' };
            if (request.input.initialStatusId !== undefined && kind.taskCapabilities?.initialStatuses === undefined) {
                return { kind: 'refused', reason: 'unsupportedField' };
            }
            const recoveryScope = kind.taskCapabilities?.requestedCreateIdCollisionScope;
            const copy = await request.prepareCopy?.(recoveryScope);
            if (copy && 'refusal' in copy) return { kind: 'refused', reason: copy.refusal };
            const createInput = {
                v: 1 as const, instance: configured, kindId: request.input.kindId, fields: request.input.fields,
                ...(copy === undefined || recoveryScope === undefined ? {} : { requestedId: copy.id }),
                ...(request.input.placeId === undefined ? {} : { placeId: request.input.placeId }),
                ...(request.input.initialStatusId === undefined ? {} : { initialStatusId: request.input.initialStatusId }),
            };
            const nativeJob = sameTriageSourceIdentity(address.source, INTERNAL_TASK_SOURCE_V1)
                && createInput.fields.parent != null && isInternalTaskReferenceV1(createInput.fields.parent);
            const about = request.input.about ?? (nativeJob ? request.input.originError?.entryRef : undefined);
            if (about !== undefined) {
                if (!nativeJob || isInternalTaskReferenceV1(about)) {
                    return { kind: 'refused', reason: 'unsupportedField' };
                }
                return await invokeWrite(() => createInternalTask(createInput, context, about));
            }
            return await invokeWrite(() => context.services.actions.executeAdmittedTargetedOperation(operation, createInput, options));
        }
        const entry = request.input.entryRef;
        let lastKnownLocator = request.input.lastKnownLocator;
        if (fromWorkflow && request.role === 'transition') {
            try {
                const exact = await readAdmittedTriageEntryV1({
                    entryRef: entry, sourceInstanceId: request.input.sourceInstanceId,
                }, source, configured, {
                    executeGet: async (operation, input, getOptions) => admitSourceFacts(await context.services.actions
                        .executeAdmittedTargetedOperation(operation, input, getOptions ?? {})),
                    nowMs: () => context.invokedAtMs,
                }, options);
                if (exact.kind === 'observed' && exact.observation.outcome.kind === 'present') {
                    lastKnownLocator = exact.observation.outcome.locator;
                } else {
                    const failure = exact.kind === 'observed' && exact.observation.outcome.kind === 'unresolved'
                        ? exact.observation.outcome.failure : exact.kind === 'unavailable' ? exact.failure : undefined;
                    return { kind: 'failed', failure: failure ?? { class: 'unsupportedContract',
                        code: exact.kind === 'rejected' || exact.kind === 'present_content_withheld' ? exact.reason : 'taskSourceUnavailable' } };
                }
            } catch (error) {
                return { kind: 'failed', failure: { class: 'unknown', code: isPluginError(error) ? error.code : 'taskSourceUnavailable' } };
            }
        }
        const addressed = {
            v: 1 as const, instance: configured,
            localRef: { kindId: entry.kindId, collisionScope: entry.collisionScope, entryId: entry.entryId },
            ...(lastKnownLocator === undefined ? {} : { lastKnownLocator }),
            ...(request.input.expectedVersion === undefined ? {} : { expectedVersion: request.input.expectedVersion }),
        };
        if (request.role === 'edit') {
            const operation = source.operations.edit;
            if (operation === undefined) return { kind: 'refused', reason: 'unsupportedOperation' };
            return await invokeWrite(() => context.services.actions.executeAdmittedTargetedOperation(operation, {
                ...addressed, fields: request.input.fields,
            }, options));
        }
        const operation = source.operations.transition;
        if (operation === undefined) return { kind: 'refused', reason: 'unsupportedOperation' };
        return await invokeWrite(() => context.services.actions.executeAdmittedTargetedOperation(operation, {
            ...addressed, transitionId: request.input.transitionId,
            ...(request.input.fieldValues === undefined ? {} : { fieldValues: request.input.fieldValues }),
            ...(request.input.claim === undefined ? {} : { claim: request.input.claim }),
        }, options));
    } finally {
        setup.observation.dispose();
    }
}

export function createTriageCreateTaskActionHandler(): TriageDataActionHandler<TriageCreateTaskActionInputV1, TriageCreateTaskActionResultV1> {
    return async (input, context) => {
        if (input.originReview !== undefined) await admitTaskReviewSelection(input.originReview, context);
        const creation = await writeTask({ role: 'create', input }, context);
        // A response-loss create is never replayed, and its uncertain observation cannot authorize a link.
        if (creation.kind !== 'applied' || input.linkSession === undefined && input.originError === undefined && input.originReview === undefined) return creation;
        const entryRef = { source: input.source, ...creation.observation.localRef };
        const attemptLink = async (link: () => Promise<'linked' | 'failed' | 'unknown'>): Promise<{
            status: 'linked' | 'failed' | 'unknown'; failure?: ReturnType<typeof triageTaskLinkInvocationFailureV1>;
        }> => {
            if (context.signal.aborted) return { status: 'failed' as const };
            try {
                return { status: await link() };
            } catch (error) {
                const failure = triageTaskLinkInvocationFailureV1(error);
                return { status: failure.kind === 'refused' ? 'failed' as const : 'unknown' as const, failure };
            }
        };
        const linkSession = input.linkSession;
        const originError = input.originError;
        const originReview = input.originReview;
        const [sessionLink, [originErrorLink, reviewLink]] = await Promise.all([
            linkSession === undefined ? Promise.resolve(undefined) : attemptLink(async () => {
                const result = TriageLinkEntryToSessionActionResultV1Schema.parse(await context.services.actions.execute({
                    pluginId: context.plugin.id, localId: TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1,
                }, {
                    v: 1, sessionId: linkSession, sourceInstanceId: input.sourceInstanceId, entryRef,
                    display: { locator: creation.observation.locator, scopeLabel: creation.observation.snapshot.scopeLabel },
                }, { signal: context.signal }));
                return result.status;
            }),
            // Both originError and originReview mutate the same user-marks row; run them
            // sequentially so an agent passing both does not CAS-collide, while keeping
            // the independent session-links write parallel.
            (async () => {
                const nextOriginErrorLink = originError === undefined ? undefined : await attemptLink(async () => {
                    const result = TriageSetTaskOriginErrorResultV1Schema.parse(await context.services.actions.execute({
                        pluginId: context.plugin.id, localId: TRIAGE_TASKS_SET_ORIGIN_ERROR_ACTION_LOCAL_ID_V1,
                    }, {
                        v: 1, entryRef, originError,
                        displayAtMark: { title: creation.observation.snapshot.title, scopeLabel: creation.observation.snapshot.scopeLabel },
                    }, { signal: context.signal }));
                    return result.status === 'linked' ? 'linked' : 'failed';
                });
                const nextReviewLink = originReview === undefined ? undefined : await attemptLink(async () => {
                    const result = await setTaskOriginReview({
                        collections: bindCorpusCollections(requireTriageAccountStorage(context)), entryRef,
                        viewerAccountId: context.accountScope?.accountId,
                        displayAtMark: { title: creation.observation.snapshot.title, scopeLabel: creation.observation.snapshot.scopeLabel },
                        originReview, nowMs: context.invokedAtMs, signal: context.signal,
                    });
                    return result.status === 'linked' ? 'linked' : 'failed';
                });
                return [nextOriginErrorLink, nextReviewLink] as const;
            })(),
        ]);
        return { kind: 'createdAndLinkAttempted', creation,
            ...(sessionLink === undefined ? {} : { sessionLink: sessionLink.status,
                ...(sessionLink.failure === undefined ? {} : { sessionLinkFailure: sessionLink.failure }) }),
            ...(originErrorLink === undefined ? {} : { originErrorLink: originErrorLink.status,
                ...(originErrorLink.failure === undefined ? {} : { originErrorLinkFailure: originErrorLink.failure }) }),
            ...(reviewLink === undefined ? {} : { reviewLink: reviewLink.status,
                ...(reviewLink.failure === undefined ? {} : { reviewLinkFailure: reviewLink.failure }) }),
        };
    };
}
export function createTriageEditTaskActionHandler(): TriageDataActionHandler<TriageEditTaskActionInputV1, TriageTaskWriteResultV1> {
    return async (input, context) => await writeTask({ role: 'edit', input }, context);
}
export function createTriageTransitionTaskActionHandler(): TriageDataActionHandler<TriageTransitionTaskActionInputV1, TriageTaskWriteResultV1> {
    return async (input, context) => await writeTask({ role: 'transition', input }, context);
}

export const deleteTriageTask: TriageDataActionHandler<TriageDeleteTaskActionInputV1, TriageDeleteTaskActionResultV1> =
    async ({ v: _version, ...request }, context) => {
        const result = await context.services.actions.execute('tasks.internal.delete', request, { signal: context.signal });
        return isPluginActionApprovalRequestCreated(result) ? { status: 'refused', reason: 'approvalRequired' } : result;
    };
