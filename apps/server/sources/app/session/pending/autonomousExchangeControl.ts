import { AutonomousExchangeStateV1Schema, applyAutonomousExchangeControlV1,
    readAutonomousExchangeAdmissionV1, type AutonomousExchangeControlRequestV1,
    type AutonomousExchangeStateV1, type AutonomousExchangeStatusV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { isAutonomousExchangeRootReceiptForAccount } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { normalizePendingDeliveryStatusV1, type PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { autonomousCheckInPendingWhere, pendingQueueCountChange } from './pendingQueueVisibility';
import { pendingDeliveryStatusToPersistence } from './pendingDeliveryPersistence';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';

import { applyPendingSessionStateChange } from '@/app/session/pending/applyPendingSessionStateChange';
import { emitPendingChanged } from '@/app/session/pending/publishPendingMutation';
import { resolveSessionAccountChangePublications } from '@/app/session/changeTracking/markAccountChangesForSessionAccounts';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { inReadSnapshot, inTx, transactionResult, TransactionReplayRequiredError } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readAutonomousExchangeParticipantsInTx } from './readAutonomousExchangeParticipants';

let resolvedStoredAutonomousExchangeStateSchema: typeof AutonomousExchangeStateV1Schema | null = null;
function getStoredAutonomousExchangeStateSchema(): typeof AutonomousExchangeStateV1Schema {
    if (resolvedStoredAutonomousExchangeStateSchema === null) {
        const stored = createStoredReadSchema(AutonomousExchangeStateV1Schema);
        void stored._zod;
        resolvedStoredAutonomousExchangeStateSchema = getResolvedLazyDefinitionValue(
            stored,
        ) as typeof AutonomousExchangeStateV1Schema;
    }
    return resolvedStoredAutonomousExchangeStateSchema;
}

type ExchangeResult =
    | Readonly<{ ok: true } & AutonomousExchangeStatusV1>
    | Readonly<{ ok: false; error: 'not-found' | 'forbidden' | 'conflict' }>;
type PendingPublication = Readonly<{
    sessionId: string;
    pendingCount: number;
    pendingBlockedCount: number;
    pendingVersion: number;
    recipientCursors: Awaited<ReturnType<typeof applyPendingSessionStateChange>>['recipientCursors'];
    recipient?: Readonly<{ kind: 'execution_run'; runId: string }>;
}>;

function revision(value: bigint): string {
    return `session-message-row-revision:v1:${value.toString(10)}`;
}

/** Read the Account-local root; inherited dependent rows are never control owners. */
export async function readAutonomousExchangeControl(params: Readonly<{
    actorUserId: string; sessionId: string; originInputLocalId: string;
}>): Promise<ExchangeResult> {
    return inReadSnapshot(async tx => {
        const row = await tx.sessionMessage.findUnique({
            where: { sessionId_localId: { sessionId: params.sessionId, localId: params.originInputLocalId } },
            select: { rowRevision: true, autonomousExchangeState: true, inputAdmissionReceipt: true,
                autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true,
                session: { select: { accountId: true, archivedAt: true } } },
        });
        if (!row) return { ok: false, error: 'not-found' };
        if (row.session.accountId !== params.actorUserId || row.session.archivedAt !== null) return { ok: false, error: 'forbidden' };
        const state = getStoredAutonomousExchangeStateSchema().safeParse(row.autonomousExchangeState);
        if (!isAutonomousExchangeRootReceiptForAccount(row.inputAdmissionReceipt, params.actorUserId, params.sessionId)
            || !state.success || row.autonomousExchangeRootSessionId !== null
                && (row.autonomousExchangeRootSessionId !== params.sessionId || row.autonomousExchangeRootLocalId !== params.originInputLocalId))
            return { ok: false, error: 'conflict' };
        const participants = readAutonomousExchangeAdmissionV1(state.data) === 'check_in'
            ? await readAutonomousExchangeParticipantsInTx(tx, params.actorUserId,
                { sessionId: params.sessionId, localId: params.originInputLocalId }, state.data.observedStarts)
            : undefined;
        return { ok: true, state: state.data, observedRevision: revision(row.rowRevision),
            ...(participants ? { participants } : {}) };
    }, { transactionClass: 'session-exchange-status' });
}

/** CAS on the original input makes a retried control occurrence unable to grant a later window. */
export async function controlAutonomousExchange(params: Readonly<{
    actorUserId: string; sessionId: string; originInputLocalId: string;
    request: AutonomousExchangeControlRequestV1;
}>): Promise<ExchangeResult> {
    const outcome = await inTx(async tx => {
        const readRoot = () => tx.sessionMessage.findUnique({
            where: { sessionId_localId: { sessionId: params.sessionId, localId: params.originInputLocalId } },
            select: { id: true, rowRevision: true, autonomousExchangeState: true, inputAdmissionReceipt: true,
                autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true,
                session: { select: { accountId: true, archivedAt: true } } },
        });
        // Refuse an unrelated caller before discovering or locking dependents.
        // This fast rejection does not replace admission under the held locks.
        const discoveredRoot = await readRoot();
        if (!discoveredRoot) return { result: { ok: false, error: 'not-found' } as const, publications: [] };
        if (discoveredRoot.session.accountId !== params.actorUserId || discoveredRoot.session.archivedAt !== null)
            return { result: { ok: false, error: 'forbidden' } as const, publications: [] };
        const readUnstarted = () => tx.sessionPendingMessage.findMany({
            where: { autonomousExchangeRootSessionId: params.sessionId,
                autonomousExchangeRootLocalId: params.originInputLocalId,
                autonomousExchangeCause: 'agent_session',
                status: 'queued', OR: params.request.control === 'stop'
                    ? [{ deliveryState: null }, autonomousCheckInPendingWhere]
                    : [autonomousCheckInPendingWhere] },
            select: { id: true, sessionId: true, localId: true, targetExecutionRunId: true,
                status: true, deliveryState: true, deliveryBlockedReason: true },
        });
        const captured = await readUnstarted();
        const sessionIds = [...new Set([params.sessionId, ...captured.map(pending => pending.sessionId)])];
        // Root and dependent children share one resource-first admission, even
        // when the dependent input has no current Follow edge to its root.
        await acquireSessionAccountCursorLocksInTx(tx, sessionIds, [params.actorUserId]);
        // Discovery confers no control authority. Admit the root's lifecycle,
        // receipt and revision after the complete Session set is held.
        const row = await readRoot();
        if (!row) return { result: { ok: false, error: 'not-found' } as const, publications: [] };
        if (row.session.accountId !== params.actorUserId || row.session.archivedAt !== null)
            return { result: { ok: false, error: 'forbidden' } as const, publications: [] };
        const state = getStoredAutonomousExchangeStateSchema().safeParse(row.autonomousExchangeState);
        if (!isAutonomousExchangeRootReceiptForAccount(row.inputAdmissionReceipt, params.actorUserId, params.sessionId)
            || !state.success || row.autonomousExchangeRootSessionId !== null
                && (row.autonomousExchangeRootSessionId !== params.sessionId || row.autonomousExchangeRootLocalId !== params.originInputLocalId)
            || revision(row.rowRevision) !== params.request.observedRevision
            || state.data.stopped || params.request.control !== 'stop'
                && readAutonomousExchangeAdmissionV1(state.data) !== 'check_in') {
            return { result: { ok: false, error: 'conflict' } as const, publications: [] };
        }
        const unstarted = await readUnstarted();
        const admittedSessions = new Set(sessionIds);
        if (unstarted.some(pending => !admittedSessions.has(pending.sessionId))) {
            throw new TransactionReplayRequiredError('session-account-audience-changed');
        }

        const next = applyAutonomousExchangeControlV1(state.data, { kind: params.request.control });
        const updated = await tx.sessionMessage.updateMany({
            where: { id: row.id, rowRevision: row.rowRevision },
            data: { autonomousExchangeState: next, rowRevision: { increment: BigInt(1) } },
        });
        if (updated.count !== 1) return { result: { ok: false, error: 'conflict' } as const, publications: [] };

        const target: PendingDeliveryStatusV1 = params.request.control === 'stop'
            ? { status: 'discarded', reason: 'autonomous_exchange_stopped' }
            : { status: 'queued' };
        if (unstarted.length > 0) {
            const updateData = {
                ...pendingDeliveryStatusToPersistence(target),
                ...(params.request.control === 'stop'
                    ? { discardedAt: new Date() }
                    : { providerAction: null }),
            };
            for (const ids of portableQueryChunks({ values: unstarted.map(pending => pending.id), bindingsPerValue: 1, fixedBindings: 8 })) {
                await tx.sessionPendingMessage.updateMany({
                    where: { id: { in: [...ids] } },
                    data: updateData,
                });
            }
        }
        const bySession = new Map<string, {
            targets: Set<string | null>;
            pendingCountDelta: number;
            pendingBlockedCountDelta: number;
        }>();
        for (const pending of unstarted) {
            const { sessionId, targetExecutionRunId: runId } = pending;
            const change = pendingQueueCountChange(runId, normalizePendingDeliveryStatusV1(pending), target);
            const counts = bySession.get(sessionId);
            if (counts) {
                counts.targets.add(runId);
                counts.pendingCountDelta += change.pendingCountDelta;
                counts.pendingBlockedCountDelta += change.pendingBlockedCountDelta;
            } else {
                bySession.set(sessionId, { targets: new Set([runId]), ...change });
            }
        }
        const publications: PendingPublication[] = [];
        for (const [sessionId, { targets, ...change }] of bySession) {
            // Recipient refreshes all carry the committed Session total, even if they arrive out of order.
            const pendingState = await applyPendingSessionStateChange({ tx, sessionId, ...change });
            for (const runId of targets) {
                publications.push({ sessionId, ...pendingState,
                    ...(runId !== null ? { recipient: { kind: 'execution_run' as const, runId } } : {}) });
            }
        }
        return transactionResult(() => ({
            result: { ok: true, state: next,
                observedRevision: revision(row.rowRevision + BigInt(1)) } as const,
            publications: publications.map(publication => ({
                ...publication,
                recipientCursors: resolveSessionAccountChangePublications(publication.recipientCursors),
            })),
        }));
    }, { isolationLevel: 'ReadCommitted' });
    if (outcome.publications.length > 0) {
        await Promise.all(outcome.publications.map(publication =>
            emitPendingChanged({ sessionId: publication.sessionId, changedByAccountId: params.actorUserId,
                pendingCount: publication.pendingCount, pendingBlockedCount: publication.pendingBlockedCount,
                pendingVersion: publication.pendingVersion, recipientCursors: publication.recipientCursors,
                ...(publication.recipient ? { recipient: publication.recipient } : {}) }),
        ));
    }
    return outcome.result;
}
