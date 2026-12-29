import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { log } from '@/log';
import { hasSessionMessageAtHome } from '@/sync/api/session/sessionMessageInvocationApi';
import { isPendingMessageInDelivery } from '@/sync/domains/pending/pendingTranscriptProjection';
import { resolvePendingMutationIdentity } from '@/sync/engine/pending/pendingQueueV2';
import { sync } from '@/sync/sync';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { preparePendingCloudInputPress } from './pendingEdit';
import type { LazyActionAccountContext } from './actionAccountContext';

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
        const projected = await resolveInput();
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
            ({ target, localId } = await resolveInput());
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
            result = await sync.sendPendingMessageNow(input.sessionId, {
                localId, createdAt: target.createdAt, rawRecord: target.rawRecord, text: target.text,
                displayText: target.displayText, deliveryIntent: input.deliveryIntent,
            }, {
                ...owner,
                ...(canReauthorize ? { prepareRetainedInput: async session => {
                    const prepareBrokerPress = preparePendingCloudInputPress({
                        account, session, context: input.context, signal: input.context.signal,
                        personAuthoredInApp: true, isCurrent,
                    });
                    if (prepareBrokerPress) {
                        await sync.updatePendingMessage(session.id, localId, retained.text, undefined, {
                            ...owner, session, prepareBrokerPress,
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
