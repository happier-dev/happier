import { resolveSessionMessageSendAdmission, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { dispatchSessionMessages } from '@happier-dev/protocol/actions/executor/session/messages';
import type { SessionMessageSendAuthoredInput } from '@happier-dev/protocol/actions/specs/session/messages';
import { AgentPermissionIntentV1Schema } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';

import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import { projectPendingInputAdmissionResult } from '@/app/session/pending/pendingMessageService';

import { enqueueAdmittedHomeCloudInput } from './enqueueAdmittedHomeCloudInput';
import { projectHomeCloudActionContext, type HomeCloudRequester } from './homeCloudRequester';

/** Bind the Session Action's ordinary Send projection to Home Pending. */
export async function executeAdmittedHomeCloudSend(params: Readonly<{
    input: SessionMessageSendAuthoredInput;
    context: ActionExecutorContext;
    placement: HomeSessionRuntimePlacement;
    requester: HomeCloudRequester;
    reportPublicationFailure(error: unknown): void;
}>): Promise<ActionExecuteResult> {
    const { input, placement, requester } = params;
    const context = projectHomeCloudActionContext(requester, params.context);
    const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const admission = resolveSessionMessageSendAdmission(context,
        'permissionModeOverride' in input ? input.permissionModeOverride : undefined);
    if (!admission.ok) return admission.error;
    const requested = admission.admittedPermissionCeiling ?? admission.permissionModeOverride;
    const permission = requested === undefined ? undefined : AgentPermissionIntentV1Schema.safeParse(requested);
    if (permission && !permission.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    const execution = await dispatchSessionMessages({
        actionId, data: input, parsed: { data: input }, ctx: context,
        sessionMessageSendAdmission: admission,
        dispatchFacts: { executionRunStartDispatched: false, dispatchedPluginSessionInputLocalId: null },
        deps: {
            async sessionSendMessage(send) {
                // The native Cloud publisher accepts ordinary text in its primary Session.
                if (send.recipient || (send.reply && send.reply !== 'none') || send.source || send.attachments
                    || send.modelOverride !== undefined || send.modelSelection || send.providerConnectionId !== undefined
                    || send.messageMeta?.[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1] !== undefined || send.displayText !== undefined) {
                    return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
                }
                if (!send.localId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                send.signal?.throwIfAborted();
                const result = await enqueueAdmittedHomeCloudInput({
                    placement, requester, localId: send.localId, surface: send.callerSurface ?? 'api',
                    text: send.message, requestedAction: send.requestedAction, messageMeta: send.messageMeta,
                    requestedPermissionCeiling: permission?.data, reportPublicationFailure: params.reportPublicationFailure,
                });
                if (!result.ok && 'code' in result && result.code === 'encryption_material_unavailable') {
                    return { ok: false, errorCode: result.code, error: result.code };
                }
                return projectPendingInputAdmissionResult(send.localId, result);
            },
        },
    });
    if (!execution) throw new Error('Session Send dispatch invariant failed');
    return execution;
}
