import { resolveSessionMessageSendAdmission, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { dispatchSessionMessages } from '@happier-dev/protocol/actions/executor/session/messages';
import type { SessionMessageSendAuthoredInput } from '@happier-dev/protocol/actions/specs/session/messages';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { AgentPermissionIntentV1Schema } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';

import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import { projectPendingInputAdmissionResult } from '@/app/session/pending/pendingMessageService';

import { readHomeCloudAgentInputPictures } from './homeCloudAgentCatalog';
import { readRetainedHomeCloudSelection } from './prepareAdmittedHomeCloudRuntime';
import { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import type { PrivateBrokerSendAdmission } from '@/app/deployments/privateBroker/privateBrokerSessionContract';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { admitHomeCloudBrokerSend } from './admitHomeCloudBrokerSend';
import { enqueueAdmittedHomeCloudInput } from './enqueueAdmittedHomeCloudInput';
import { projectHomeCloudActionContext, type HomeCloudRequester } from './homeCloudRequester';

/** Bind the Session Action's ordinary Send projection to Home Pending. */
export async function executeAdmittedHomeCloudSend(params: Readonly<{
    input: SessionMessageSendAuthoredInput;
    context: ActionExecutorContext;
    placement: HomeSessionRuntimePlacement;
    requester: HomeCloudRequester;
    sendMetadata?: SessionOwnerMetadataV1;
    reportPublicationFailure(error: unknown): void;
}>): Promise<ActionExecuteResult> {
    const { input, placement, requester } = params;
    const uploadIds = 'homePictureUploadIds' in input ? input.homePictureUploadIds : undefined;
    const brokerStartOperationId = params.sendMetadata?.runtime?.cloudBrokerStartOperationId;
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
        acceptsHomePictureUploadIds: true,
        acceptsBrokerSessionSelection: brokerStartOperationId !== undefined,
        deps: {
            async sessionSendMessage(send) {
                const unsupportedInput = send.recipient ? 'delivery to a Run'
                    : send.reply && send.reply !== 'none' ? 'waiting for or returning a reply through Send'
                    : send.source ? 'plugin input sources'
                    : send.attachments ? 'plugin attachments'
                    : send.messageMeta?.[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1] !== undefined
                        ? 'structured commands or references. Send the message as plain text'
                        : null;
                if (unsupportedInput) {
                    return { ok: false, errorCode: 'unsupported_operation', effectAttempted: false,
                        error: `This Home Cloud Session does not support ${unsupportedInput}.` };
                }
                if (send.providerConnectionId != null) {
                    return { ok: false, errorCode: 'model_selection_invalid', effectAttempted: false,
                        error: 'This Home Cloud Session cannot use a model from a Provider Connection.' };
                }
                const messageMeta = {
                    ...send.messageMeta,
                    ...(send.displayText === undefined ? {} : { displayText: send.displayText }),
                    ...(send.modelOverride === undefined ? {} : { model: send.modelOverride }),
                };
                if (!send.localId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                send.signal?.throwIfAborted();
                let pictureLimits: Awaited<ReturnType<typeof readHomeCloudAgentInputPictures>> = undefined;
                if (uploadIds) {
                    const metadata = await readAdmittedHomeCloudOwnerMetadata({
                        sessionId: placement.sessionId, ownerAccountId: placement.accountId,
                    });
                    const selection = metadata && readRetainedHomeCloudSelection(metadata.ownerEnvelope.v, metadata.hasTurn);
                    pictureLimits = selection ? await readHomeCloudAgentInputPictures(selection.identity) : undefined;
                    if (!pictureLimits) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
                    if (uploadIds.length > pictureLimits.maxCount) {
                        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                    }
                }
                let brokerSendAdmission: PrivateBrokerSendAdmission | undefined;
                if (brokerStartOperationId) {
                    const result = await admitHomeCloudBrokerSend({
                        requester, placement, startOperationId: brokerStartOperationId, signal: send.signal,
                    });
                    if (!result.ok) return result;
                    brokerSendAdmission = result.result;
                }
                const result = await enqueueAdmittedHomeCloudInput({
                    placement, requester: { ...requester, brokerSendAdmission }, localId: send.localId,
                    text: send.message, requestedAction: send.requestedAction,
                    messageMeta: send.modelSelection ? withSessionMessageModelSelectionV1(messageMeta, send.modelSelection) : messageMeta,
                    pictures: uploadIds && pictureLimits ? {
                        scope: { kind: 'session', sessionId: placement.sessionId }, uploadIds, maxFileBytes: pictureLimits.maxFileBytes,
                    } : undefined,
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
