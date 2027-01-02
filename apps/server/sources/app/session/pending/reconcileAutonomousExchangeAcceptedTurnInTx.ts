import { AutonomousExchangeStateV1Schema, applyAutonomousExchangeAcceptedTurnV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { isAutonomousExchangeRootReceiptForAccount } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { AUTONOMOUS_EXCHANGE_ROOT_STATE_SELECT, readAutonomousExchangeRootAfterMessageMissInTx,
    updatePendingAutonomousExchangeRootInTx } from './pendingAutonomousExchangeRoot';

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

function rootPairKey(sessionId: string, localId: string): string {
    return `${sessionId.length}:${sessionId}:${localId}`;
}

/** Count the provider-accepted Run input, or join primary acceptance to its published Turn. */
export async function reconcileAutonomousExchangeAcceptedTurnInTx(
    tx: Tx,
    params: Readonly<{ sessionId: string; turnId: string }> & (
        | Readonly<{ targetExecutionRunId: string; startingInputId?: never }>
        | Readonly<{ targetExecutionRunId?: never; startingInputId?: string }>
    ),
): Promise<void> {
    const targetExecutionRunId = params.targetExecutionRunId ?? null;
    if (targetExecutionRunId === null && !await tx.sessionTurn.findUnique({
        where: { sessionId_turnId: { sessionId: params.sessionId, turnId: params.turnId } },
        select: { id: true },
    })) return;
    if (params.startingInputId) {
        // Pending remains the exact original-input custody owner until retirement.
        // ACK and Turn begin can arrive in either order, so stamp whichever row exists.
        await tx.sessionPendingMessage.updateMany({
            where: { sessionId: params.sessionId, localId: params.startingInputId,
                targetExecutionRunId: null, turnStartWitnessId: null },
            data: { turnStartWitnessId: params.turnId },
        });
        // This witness does not publish a transcript edit. Keep the revision already sent to clients.
        const { sql, identifier } = storageSql();
        await tx.$executeRaw(sql.sql`
            UPDATE ${identifier('SessionMessage')}
            SET ${identifier('turnStartWitnessId')} = ${params.turnId}
            WHERE ${identifier('sessionId')} = ${params.sessionId}
                AND ${identifier('localId')} = ${params.startingInputId}
                AND ${identifier('targetExecutionRunId')} IS NULL
                AND ${identifier('turnStartWitnessId')} IS NULL
        `);
    }
    const inputs = await tx.sessionMessage.findMany({
        where: { sessionId: params.sessionId, acceptedTurnId: params.turnId,
            targetExecutionRunId, ...(targetExecutionRunId === null ? { turnStartWitnessId: params.turnId } : {}),
            acceptedTurnCounted: false, autonomousExchangeCause: 'agent_session',
            autonomousExchangeRootSessionId: { not: null },
            autonomousExchangeRootLocalId: { not: null },
            acceptedTurnKind: { in: ['newTurn', 'followUp'] },
        },
        select: { id: true, acceptedTurnKind: true,
            autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true },
        orderBy: { seq: 'asc' },
    });
    if (inputs.length === 0) return;

    const session = await tx.session.findUnique({ where: { id: params.sessionId }, select: { accountId: true } });
    if (!session) return;

    const uniqueRootPairs = new Map<string, Readonly<{ rootSessionId: string; rootLocalId: string }>>();
    for (const input of inputs) {
        if (!input.autonomousExchangeRootSessionId || !input.autonomousExchangeRootLocalId || !input.acceptedTurnKind) continue;
        const key = rootPairKey(input.autonomousExchangeRootSessionId, input.autonomousExchangeRootLocalId);
        if (!uniqueRootPairs.has(key)) {
            uniqueRootPairs.set(key, {
                rootSessionId: input.autonomousExchangeRootSessionId,
                rootLocalId: input.autonomousExchangeRootLocalId,
            });
        }
    }
    if (uniqueRootPairs.size === 0) return;

    const countedRoots = new Set<string>();
    for (const pairs of portableQueryChunks({ values: [...uniqueRootPairs.values()], bindingsPerValue: 2, fixedBindings: 6 })) {
        const duplicates = await tx.sessionMessage.findMany({
            where: {
                sessionId: params.sessionId,
                acceptedTurnId: params.turnId,
                targetExecutionRunId,
                acceptedTurnCounted: true,
                OR: pairs.map(pair => ({
                    autonomousExchangeRootSessionId: pair.rootSessionId,
                    autonomousExchangeRootLocalId: pair.rootLocalId,
                })),
            },
            select: { autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true },
        });
        for (const dup of duplicates) {
            if (dup.autonomousExchangeRootSessionId && dup.autonomousExchangeRootLocalId) {
                countedRoots.add(rootPairKey(dup.autonomousExchangeRootSessionId, dup.autonomousExchangeRootLocalId));
            }
        }
    }

    const uncountedRootPairs = [...uniqueRootPairs.entries()]
        .filter(([key]) => !countedRoots.has(key))
        .map(([, pair]) => pair);
    if (uncountedRootPairs.length === 0) return;

    const rootsByKey = new Map<string, Readonly<{
        id: string;
        rowRevision: bigint;
        inputAdmissionReceipt: unknown;
        autonomousExchangeState: unknown;
        session: Readonly<{ accountId: string }>;
    }>>();
    for (const pairs of portableQueryChunks({ values: uncountedRootPairs, bindingsPerValue: 2, fixedBindings: 3 })) {
        const roots = await tx.sessionMessage.findMany({
            where: {
                OR: pairs.map(pair => ({ sessionId: pair.rootSessionId, localId: pair.rootLocalId })),
            },
            select: { ...AUTONOMOUS_EXCHANGE_ROOT_STATE_SELECT, sessionId: true, localId: true, rowRevision: true },
        });
        for (const root of roots) {
            if (root.localId !== null) {
                rootsByKey.set(rootPairKey(root.sessionId, root.localId), root);
            }
        }
    }

    const storedStateSchema = getStoredAutonomousExchangeStateSchema();
    const countedInputIds: string[] = [];
    const pendingRootUpdates: Array<Readonly<{
        id: string;
        rowRevision: bigint;
        next: ReturnType<typeof applyAutonomousExchangeAcceptedTurnV1>;
    }>> = [];
    for (const input of inputs) {
        const rootSessionId = input.autonomousExchangeRootSessionId;
        const rootLocalId = input.autonomousExchangeRootLocalId;
        if (!rootSessionId || !rootLocalId || !input.acceptedTurnKind) continue;
        const key = rootPairKey(rootSessionId, rootLocalId);
        if (countedRoots.has(key)) continue;
        const committedRoot = rootsByKey.get(key);
        const root = committedRoot ? { storage: 'message' as const, ...committedRoot }
            : await readAutonomousExchangeRootAfterMessageMissInTx(tx, { sessionId: rootSessionId, localId: rootLocalId });
        // Only the receiving Account's root can count its native starts. A
        // foreign cause carries neither its actor nor its private preference.
        if (!root || root.session.accountId !== session.accountId
            || !isAutonomousExchangeRootReceiptForAccount(root.inputAdmissionReceipt, session.accountId, rootSessionId)) continue;
        const parsedState = storedStateSchema.safeParse(root.autonomousExchangeState);
        if (!parsedState.success) continue;
        const next = applyAutonomousExchangeAcceptedTurnV1(parsedState.data, {
            cause: 'agent_session', deliveryKind: input.acceptedTurnKind === 'followUp' ? 'followUp' : 'newTurn',
            turnId: params.turnId, startsNewTurn: true,
        });
        if (root.storage === 'pending') {
            await updatePendingAutonomousExchangeRootInTx(tx, root, next);
        } else {
            pendingRootUpdates.push({ id: root.id, rowRevision: root.rowRevision, next });
        }
        countedRoots.add(key);
        countedInputIds.push(input.id);
    }

    if (pendingRootUpdates.length === 1 || typeof tx.$executeRaw !== 'function') {
        for (const update of pendingRootUpdates) {
            const updated = await tx.sessionMessage.updateMany({
                where: { id: update.id, rowRevision: update.rowRevision },
                data: { autonomousExchangeState: update.next, rowRevision: { increment: BigInt(1) } },
            });
            if (updated.count !== 1) throw new TransactionReplayRequiredError('autonomous-exchange-root-changed');
        }
    } else if (pendingRootUpdates.length > 1) {
        const { sql, identifier } = storageSql();
        const provider = getDbProviderFromEnv(process.env, 'postgres');
        const table = identifier('SessionMessage');
        const idCol = identifier('id');
        const revCol = identifier('rowRevision');
        const stateCol = identifier('autonomousExchangeState');
        const updatedAtCol = identifier('updatedAt');
        const now = new Date();
        // Each root row binds id + state in CASE WHEN plus id + rowRevision in WHERE (4 bindings/item, +1 fixed for updatedAt).
        for (const chunk of portableQueryChunks({ values: pendingRootUpdates, bindingsPerValue: 4, fixedBindings: 1 })) {
            const whenClauses = chunk.map((update) => {
                const serialized = JSON.stringify(update.next);
                const jsonValue = provider === 'postgres'
                    ? sql.sql`CAST(${serialized} AS jsonb)`
                    : provider === 'mysql'
                        ? sql.sql`CAST(${serialized} AS JSON)`
                        : sql.sql`${serialized}`;
                return sql.sql`WHEN ${idCol} = ${update.id} THEN ${jsonValue}`;
            });
            const whereClauses = chunk.map((update) =>
                sql.sql`(${idCol} = ${update.id} AND ${revCol} = ${update.rowRevision})`,
            );
            const affected = await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${stateCol} = CASE ${sql.join(whenClauses, ' ')} ELSE ${stateCol} END,
                    ${revCol} = ${revCol} + 1,
                    ${updatedAtCol} = ${now}
                WHERE ${sql.join(whereClauses, ' OR ')}
            `);
            if (Number(affected) !== chunk.length) {
                throw new TransactionReplayRequiredError('autonomous-exchange-root-changed');
            }
        }
    }

    for (const ids of portableQueryChunks({ values: countedInputIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.sessionMessage.updateMany({
            where: { id: { in: [...ids] } },
            data: { acceptedTurnCounted: true },
        });
    }
}
