import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { SessionSpawnNewHomeActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewHomeActionSuccessV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY, HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { log } from '@/log';
import { canRequestBrokerStartRetry } from '@/sync/domains/pending/readBrokerStartRetryCandidate';
import { randomUUID } from '@/platform/randomUUID';
import { executeAccountHomeCloudAction, isLegacyHomeCloudStartFirstInput, readHomeCloudSendOptions, readRetainedHomeCloudCredentialSelection } from '@/sync/api/externalActionAccountTransport';
import { hasSessionMessageAtHome } from '@/sync/api/session/sessionMessageInvocationApi';
import { isPendingMessageInDelivery } from '@/sync/domains/pending/pendingTranscriptProjection';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { deriveSessionAuthoringSnapshot } from '@/sync/domains/sessionAuthoring/deriveSessionAuthoringSnapshot';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { resolvePendingMutationIdentity } from '@/sync/engine/pending/pendingQueueV2';
import { sync } from '@/sync/sync';
import { preparePendingCloudInputPress } from './pendingEdit';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

type PendingSendNowInput = Parameters<NonNullable<ActionExecutorDeps['sessionPendingSendNow']>>[0];

async function retryRetainedBrokerStart(
    account: LazyActionAccountContext,
    { context, sessionId }: PendingSendNowInput,
    session: Session,
    localId: string,
    target: PendingMessage,
) {
    const ownerMetadata = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata;
    if (!ownerMetadata?.runtime?.cloudBrokerStartOperationId) return undefined;
    const { cloudBrokerStartOperationId: operationId, cloudBrokerStartLaunchV1: launch, allowedTools, unlistedTools } = ownerMetadata.runtime;
    const refused = () => createActionExecuteFailureError({ ok: false, errorCode: 'broker_signer_unavailable',
        error: 'broker_signer_unavailable', effectAttempted: false });
    if (!launch) {
        if (isLegacyHomeCloudStartFirstInput(sessionId, localId)) throw refused();
        return undefined;
    }
    if (!canRequestBrokerStartRetry(target, session)) return undefined;
    const selection = readRetainedHomeCloudCredentialSelection(ownerMetadata);
    const metadata = readSessionOwnerMetadataView(session);
    if (!selection || !metadata) throw refused();
    const { permissionMode, permissionModeUpdatedAt, modelId, modelUpdatedAt } = deriveSessionAuthoringSnapshot({ session });
    const mode = readAcpSessionModeIntentFromMetadata(metadata);
    const { providerEnvironment, providerSessionResume } = launch;
    const pictureIds = readRecord(readRecord(target.rawRecord).meta)[HOME_PICTURE_UPLOAD_IDS_META_KEY];
    const pictures = pictureIds === undefined ? undefined : HomePictureUploadIdsV1Schema.safeParse(pictureIds);
    if (pictures?.success === false) throw refused();
    return await withActionAccountRequestSignal(account, context.signal, async signal => {
        const parsed = SessionSpawnNewHomeActionInputV2Schema.safeParse({
            ...selection,
            sessionPlacement: { kind: 'home' },
            directory: { kind: 'managed' },
            brokerRetryOf: { operationId, sessionId, localId },
            initialInput: { text: target.text },
            ...(pictures ? { homePictureUploadIds: pictures.data } : {}),
            ...(allowedTools ? { allowedTools } : {}),
            ...(unlistedTools ? { unlistedTools } : {}),
            configuration: {
                ...(providerEnvironment ? { providerEnvironment } : {}),
                ...(providerSessionResume ? { providerSessionResume } : {}),
                mode: { value: mode?.modeId ?? null, updatedAtMs: mode?.updatedAt ?? 0 },
                model: { value: modelId, updatedAtMs: modelUpdatedAt ?? 0 },
                permissionIntent: { value: permissionMode ?? 'default', updatedAtMs: permissionModeUpdatedAt ?? 0 },
                options: modelId ? await readHomeCloudSendOptions(account, ownerMetadata, metadata, modelId, signal) : {},
            },
        });
        if (!parsed.success) throw refused();
        const result = await executeAccountHomeCloudAction({
            account, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: parsed.data, requestId: randomUUID(), context, signal,
        });
        if (!result.ok) throw createActionExecuteFailureError(result);
        const receipt = SessionSpawnNewHomeActionSuccessV1Schema.safeParse(result.result);
        const disposition = receipt.success && receipt.data.sessionId === sessionId ? receipt.data.initialInput : undefined;
        if ((disposition?.status === 'accepted' || disposition?.status === 'alreadyAccepted') && disposition.localId === localId) {
            return { type: 'retry_scheduled' } as const;
        }
        const errorCode = disposition?.status === 'rejected' || disposition?.status === 'outcomeUnknown'
            ? disposition.code : 'outcome_unknown';
        throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode,
            ...(disposition?.status === 'rejected' ? { effectAttempted: false } : {}) });
    });
}

/** Retained input and confirmed provider-direct cleanup have one Action owner. */
export function createUiPendingSendNowAction(
    account: LazyActionAccountContext,
    deliverHeldOriginal: (input: Parameters<NonNullable<ActionExecutorDeps['sessionPendingSendNow']>>[0],
        target: NonNullable<Awaited<ReturnType<typeof resolvePendingMutationIdentity>>['target']>) => Promise<unknown>,
    forwarded?: boolean,
): NonNullable<ActionExecutorDeps['sessionPendingSendNow']> {
    return async input => {
        account.assertCurrent();
        const scope = account.accountLifetime.scope;
        const resolveInput = () => resolvePendingMutationIdentity(input.sessionId, input.localId, scope, input.targetExecutionRunId);
        let projected = await resolveInput();
        let { target, localId } = projected;
        const explainsMainSessionRefusal = input.context.surface === 'ui' && isPresentUserHostInvocation(input.context)
            && !input.targetExecutionRunId && input.deliveryIntent !== 'deliver_and_resume';
        const isCurrent = () => account.accountLifetime.isCurrent() && !input.context.signal?.aborted;
        const observeDeliveryAfterRefusal = async (readTarget: () => Promise<typeof target>) => {
            if (!explainsMainSessionRefusal || !isCurrent()) return false;
            try {
                const current = await readTarget();
                if (!isCurrent()) return false;
                if (current) return isPendingMessageInDelivery(current);
                return await hasSessionMessageAtHome({ scope, sessionId: input.sessionId, localId, isCurrent });
            } catch (error) {
                log.log('Failed to verify Pending delivery after a refused send: ' + String(error));
                return false;
            }
        };
        const deliveryObserved = { pendingDeliveryAlreadyUnderway: true } as const;
        account.assertCurrent();
        if (!target) {
            await sync.fetchPendingMessages(input.sessionId, scope, projected.recipient, { accountLifetime: account.accountLifetime });
            account.assertCurrent();
            projected = await resolveInput();
            ({ target, localId } = projected);
            account.assertCurrent();
        }
        if (!target) {
            const deliveryUnderway = await observeDeliveryAfterRefusal(async () => target);
            return { ok: false, errorCode: 'pending_message_not_loaded', error: 'pending_message_not_loaded',
                ...(deliveryUnderway ? { details: deliveryObserved } : {}) };
        }
        const owner = { serverId: account.serverId, accountLifetime: account.accountLifetime,
            ...(input.targetExecutionRunId ? { targetExecutionRunId: input.targetExecutionRunId } : {}) };
        const retained = target;
        const canReauthorize = explainsMainSessionRefusal && !forwarded
            && (input.context.approvedActionReplay?.origin?.caller.kind ?? 'host') === 'host'
            && retained.source === 'server_pending' && !('discardedAt' in retained)
            && retained.recipient?.kind !== 'execution_run' && retained.pendingDeliveryStatus === 'blocked'
            && (retained.pendingDeliveryBlockedReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
                || retained.pendingDeliveryBlockedReason === 'provider_unavailable_before_acceptance');
        let result: Awaited<ReturnType<typeof sync.sendPendingMessageNow>>;
        try {
            if (input.deliveryIntent === 'deliver_and_resume') return await deliverHeldOriginal(input, target);
            const retryBrokerStart = !forwarded && !input.context.approvedActionReplay
                && explainsMainSessionRefusal && input.deliveryIntent === 'interrupt_and_send'
                && !projected.recipient && retained.source === 'server_pending'
                && retained.pendingDeliveryStatus === 'blocked'
                && (retained.pendingDeliveryBlockedReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
                    || retained.pendingDeliveryBlockedReason === 'delivery_outcome_uncertain')
                ? { retryBrokerStart: (session: Session) => retryRetainedBrokerStart(account, input, session, localId, retained) }
                : undefined;
            result = await sync.sendPendingMessageNow(input.sessionId, {
                localId, createdAt: target.createdAt, rawRecord: target.rawRecord, text: target.text,
                displayText: target.displayText, deliveryIntent: input.deliveryIntent,
            }, {
                ...owner,
                ...retryBrokerStart,
                ...(canReauthorize ? { prepareRetainedInput: async session => {
                    const prepareBrokerPress = preparePendingCloudInputPress({
                        account, session, context: input.context, signal: input.context.signal,
                        personAuthoredInApp: true, isCurrent,
                    });
                    if (prepareBrokerPress) {
                        await sync.updatePendingMessage(session.id, localId, retained.text, undefined, {
                            ...owner,
                ...retryBrokerStart, session, prepareBrokerPress,
                        });
                    }
                } } : {}),
            });
        } catch (error) {
            const refusal = parseActionExecuteFailure(error);
            if (refusal) return refusal;
            const code = readRecord(error).code;
            // The Home matched the exact retained input to a provider-accepted transcript entry.
            if (code === 'already-sent') return { type: 'committed', persistence: 'transcript_committed' };
            if ((code === 'not-found' || code === 'action-conflict')
                && await observeDeliveryAfterRefusal(async () => (await resolveInput()).target)) {
                return { ok: false, errorCode: code, error: error instanceof Error ? error.message : code,
                    details: deliveryObserved };
            }
            throw error;
        }
        account.assertCurrent();
        // Only positively confirmed legacy provider delivery retires a legacy row.
        // Durable/acceptance-pending inputs keep their existing custody settlement.
        if (result.type === 'committed' && result.persistence === 'provider_direct' && result.providerAcceptancePending !== true) {
            try { await sync.deletePendingMessage(input.sessionId, target.id, owner); }
            catch (deleteError) {
                account.assertCurrent();
                try { await sync.discardPendingMessage(input.sessionId, target.id, owner); }
                catch { throw deleteError; }
            }
        }
        return result;
    };
}
