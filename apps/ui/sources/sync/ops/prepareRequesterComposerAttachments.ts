import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecuteFailureError, parseActionExecuteFailure, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { INTERNAL_TASK_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import {
    prepareComposerAttachmentDispatchContextsForSendV1,
    type ComposerAttachmentDraftV1,
} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';
import { renderTaskVerificationInstructionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { internalTaskAddressFromRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import {
    isInternalTaskReferenceV1,
    projectInternalTaskObservationContentV1,
    projectTriageDispatchContext,
    TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
    TriageComposerEntryIdentityValueV1Schema,
} from '@happier-dev/triage-protocol/v1';

import { readActionMachineAtHome } from '@/sync/api/externalActionAccountTransport';
import { readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { storage } from '@/sync/domains/state/storage';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';

function attachmentReadRefusal(code: string): Error {
    return createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false });
}

/** The step a refused send names, so every surface says the attachment couldn't be read. */
const ATTACHMENT_READ_FAILURE_PHASE = 'session.message.attachment_read';

/** The owner's code, details and request id stay; only the step is added. */
function nameAttachmentRead(error: unknown): Error {
    const failure = parseActionExecuteFailure(error instanceof HappyError ? error.cause : error)
        ?? { ok: false as const, ...normalizeActionExecutorThrownError(error) };
    const cause = failure.failureCause === undefined ? null : readActionFailureCauseV1(failure.failureCause);
    const failureCause = cause && !('kind' in cause) ? { ...cause, phase: ATTACHMENT_READ_FAILURE_PHASE }
        : { phase: ATTACHMENT_READ_FAILURE_PHASE, errorClass: 'Error' as const, errorCode: failure.errorCode, httpStatus: null };
    // The submit owner keeps the cause, details and request id of the App's own error only.
    return new HappyError(failure.error, error instanceof HappyError && error.canTryAgain, {
        code: failure.errorCode, details: failure.details, failureCause,
        effectAttempted: failure.effectAttempted, requestId: failure.requestId, cause: { ...failure, failureCause },
    });
}

export function isTriageEntryAttachment(attachment: ComposerAttachmentDraftV1): boolean {
    return buildQualifiedPluginContributionKey(attachment.attachment)
        === buildQualifiedPluginContributionKey(TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1)
        && !readSessionInputForgeEvidenceAttachmentV1(attachment.value);
}

/** Read selected entries through the App's exact Account when the Session runs on somebody else's Machine. */
export async function prepareRequesterComposerAttachments(input: Readonly<{
    attachments: readonly ComposerAttachmentDraftV1[];
    scope: ServerAccountScope;
    machineId: string;
    signal?: AbortSignal;
    account?: LazyActionAccountContext;
    machineAtHome?: Awaited<ReturnType<typeof readActionMachineAtHome>>;
}>): Promise<readonly ComposerAttachmentDraftV1[]> {
    const { attachments, scope, machineId, signal } = input;
    if (!attachments.some(attachment => attachment.presentation.dispatchContext === undefined && isTriageEntryAttachment(attachment))) {
        return attachments;
    }
    const cached = resolveMachineForActiveServerFromState(storage.getState(), machineId, scope);
    // The guest can open this Session before the App has loaded its Machine list.
    let target = input.machineAtHome ? input.machineAtHome.machine : cached;
    if (!input.machineAtHome && !cached?.access) {
        const account = input.account ?? await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try {
            target = (await readActionMachineAtHome(account, machineId, signal)).machine;
        } finally {
            if (!input.account) account.dispose();
        }
    }
    if (readForeignMachineRole(target, scope.accountId) === undefined) return attachments;
    return readRequesterComposerAttachments({ attachments, scope, signal });
}

/** Read the sender's Tasks when the caller has already established where the Session runs. */
export async function readRequesterComposerAttachments({ attachments, scope, signal }: Readonly<{
    attachments: readonly ComposerAttachmentDraftV1[];
    scope: ServerAccountScope;
    signal?: AbortSignal;
}>): Promise<readonly ComposerAttachmentDraftV1[]> {
    if (!attachments.some(attachment => attachment.presentation.dispatchContext === undefined && isTriageEntryAttachment(attachment))) {
        return attachments;
    }
    const execute = createFrontDoorActionExecute();
    const context = {
        serverId: scope.serverId,
        expectedAccountId: scope.accountId,
        surface: 'ui' as const,
        actionCaller: { kind: 'host' as const },
        signal,
    };
    return await prepareComposerAttachmentDispatchContextsForSendV1({
        attachments,
        requesterSide: true,
        read: async attachment => {
            if (!isTriageEntryAttachment(attachment)) return undefined;
            const parsed = TriageComposerEntryIdentityValueV1Schema.safeParse(attachment.value);
            if (!parsed.success) throw attachmentReadRefusal('attachment_unavailable');
            const { entryRef, sourceInstance, lastKnownLocator } = parsed.data;
            if (buildQualifiedPluginContributionKey(entryRef.source) !== buildQualifiedPluginContributionKey(sourceInstance.source)) {
                throw attachmentReadRefusal('attachment_unavailable');
            }

            if (isInternalTaskReferenceV1(entryRef)) {
                const address = internalTaskAddressFromRefV1(entryRef, scope.accountId);
                if (!address) throw attachmentReadRefusal('attachment_unavailable');
                const result = await execute(INTERNAL_TASK_READ_ACTION_ID_V1, address, context);
                requireActionSuccess(result);
                const read = InternalTaskReadOutputSchema.parse(result.result);
                if (read.status !== 'applied') {
                    throw attachmentReadRefusal('reason' in read ? read.reason : 'attachment_unavailable');
                }
                return projectTriageDispatchContext({
                    entryRef,
                    ...projectInternalTaskObservationContentV1(read.todo),
                    verificationInstruction: renderTaskVerificationInstructionV1(read.todo.howTested),
                });
            }

            const { readTriageExactEntryObservation } = await import('@happier-dev/plugins-triage/entries');
            const observation = await readTriageExactEntryObservation({
                executeAction: async (localId, input) => {
                    const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                        action: { pluginId: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.pluginId, localId }, input,
                    }, context);
                    requireActionSuccess(result);
                    return result.result;
                },
            }, entryRef, { sourceInstanceId: sourceInstance.sourceInstanceId, lastKnownLocator }, {
                signal, includeTaskFields: true, required: true,
            }).catch((error: unknown) => {
                if (!isPluginError(error)) throw error;
                const refusal = {
                    ok: false, errorCode: error.code, error: error.message, details: error.data,
                    failureCause: error.data.failureCause, effectAttempted: error.data.effectAttempted,
                } as const;
                throw new HappyError(error.message, error.retryable, {
                    code: error.code, details: error.details, failureCause: error.data.failureCause,
                    effectAttempted: error.data.effectAttempted, cause: refusal,
                });
            });
            if (!observation) throw attachmentReadRefusal('attachment_unavailable');
            return projectTriageDispatchContext({
                entryRef,
                snapshot: observation.outcome.snapshot,
                locator: observation.outcome.locator,
                body: observation.taskFields?.body,
                verificationInstruction: renderTaskVerificationInstructionV1(observation.taskFields?.howTested),
            });
        },
    }).catch((error: unknown) => {
        // A withdrawn send is no refusal.
        if (signal?.aborted) throw error;
        throw nameAttachmentRead(error);
    });
}
