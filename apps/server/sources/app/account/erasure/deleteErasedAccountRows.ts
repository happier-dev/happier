import { readMachineAccessKeySessionBindingsByMachineInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { eventRouter } from '@/app/events/eventRouter';
import { deleteMessageReactionsForMessageIdsInTx } from '@/app/expressions/deleteMessageReactions';
import { applyMachineAccessImpactsInTx, captureMachineAccessImpactsInTx } from '@/app/machines/machineAccessEffects';
import type { DeleteAccountForErasureResult } from '@/app/plugins/data/accountDataErase';
import { deleteRetiredAccountSessionsInTx } from '@/app/session/delete/deleteOwnedSession';
import { refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { readDatabaseTransactionTimeoutsFromEnv } from '@/config/databaseTransactions';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { isTransactionDeadlineExceededError } from '@/storage/transactionErrors';
import { warn } from '@/utils/logging/log';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

/** The audience and Sessions the Account fences were taken for. */
export type ErasedAccountScope = Readonly<{
    ownedSessionIds: readonly string[];
    scopedLifecycleSessionIds: readonly string[];
    machineAccountIds: readonly string[];
}>;

type StageInput = Readonly<{
    accountId: string;
    /** Present when the stage asked for the complete audience admission. */
    scope: ErasedAccountScope | null;
}>;
/** Deletes up to `limit` rows; fewer than `limit` means nothing is left. */
type DeleteNext = (limit: number) => Promise<number>;
type Stage = Readonly<{
    name: string;
    /** Deleting these rows tells other people, so their cursors must be fenced first. */
    audience?: true;
    begin: (tx: Tx, input: StageInput) => DeleteNext | Promise<DeleteNext>;
}>;

/**
 * Rows deleted by one round of statements. The slowest measured delete, a
 * reference without an index in a Home with 350,000 changes, took 30 ms per row,
 * so 100 rows stay well inside the transaction limit. A slower one halves it, see below.
 */
const rowsPerRound = 100;

const stages: readonly Stage[] = [
    { name: 'session_messages', begin: (tx, { accountId }) => async limit => {
        const rows = await tx.sessionMessage.findMany({ where: { session: { accountId } }, take: limit, select: { id: true } });
        const ids = rows.map(row => row.id);
        await deleteMessageReactionsForMessageIdsInTx(tx, ids);
        await tx.sessionMessage.deleteMany({ where: { id: { in: ids } } });
        return ids.length;
    } },
    { name: 'sessions', audience: true, begin: (tx, { accountId, scope }) => {
        const remaining = [...scope!.ownedSessionIds];
        return async limit => {
            const sessionIds = remaining.splice(0, limit);
            await deleteRetiredAccountSessionsInTx(tx, {
                accountId, sessionIds, scopedLifecycleSessionIds: scope!.scopedLifecycleSessionIds,
            });
            return sessionIds.length;
        };
    } },
    { name: 'machines', audience: true, begin: async (tx, { accountId, scope }) => {
        // The final purge reviews managed resources by the Machines behind them, so those stay until then.
        const candidates = (await tx.machine.findMany({ where: { accountId, managedResource: null }, select: { id: true } }))
            .map(machine => machine.id);
        const controllers = new Set<string | null>();
        for (const ids of portableQueryChunks({ values: candidates, bindingsPerValue: 1, fixedBindings: 1 })) {
            for (const row of await tx.managedMachine.findMany({ where: { controllerMachineId: { in: [...ids] } },
                select: { controllerMachineId: true } })) controllers.add(row.controllerMachineId);
        }
        const remaining = candidates.filter(id => !controllers.has(id));
        return async limit => {
            const machineIds = remaining.splice(0, limit);
            await deleteErasedAccountMachinesInTx(tx, { accountId, machineIds, machineAccountIds: scope!.machineAccountIds });
            return machineIds.length;
        };
    } },
    { name: 'artifacts', begin: (tx, { accountId }) => async limit => {
        // Release-references removed locators only after their objects were deleted.
        const rows = await tx.artifact.findMany({ where: { accountId, blobs: { none: {} } }, take: limit,
            select: { id: true } });
        await tx.artifact.deleteMany({ where: { id: { in: rows.map(row => row.id) } } });
        return rows.length;
    } },
    { name: 'usage_events', begin: (tx, { accountId }) => async limit => {
        const rows = await tx.usageEvent.findMany({ where: { accountId }, take: limit,
            select: { id: true, teamCredentialResourceId: true, observedAt: true } });
        await tx.usageEvent.deleteMany({ where: { id: { in: rows.map(row => row.id) } } });
        const shared = rows.filter(row => row.teamCredentialResourceId !== null);
        await refreshTeamCredentialUsageCountersInTx(tx, {
            resourceIds: [...new Set(shared.map(row => row.teamCredentialResourceId!))],
            changedObservedAts: shared.map(row => row.observedAt),
        });
        return rows.length;
    } },
    // After the raw rows, so nothing counts them again. Deleting a conversation deletes its counts.
    { name: 'usage_counts', begin: (tx, { accountId }) => async limit => {
        const rows = await tx.usageCountedConversation.findMany({ where: { accountId }, take: limit, select: { id: true } });
        await tx.usageCountedConversation.deleteMany({ where: { id: { in: rows.map(row => row.id) } } });
        return rows.length;
    } },
    { name: 'usage_count_sources', begin: (tx, { accountId }) => async limit => {
        const rows = await tx.usageCountedSource.findMany({ where: { accountId }, take: limit, select: { id: true } });
        await tx.usageCountedSource.deleteMany({ where: { id: { in: rows.map(row => row.id) } } });
        return rows.length;
    } },
    { name: 'plugin_materializations', begin: (tx, { accountId }) => async limit => {
        const rows = await tx.pluginMachineMaterialization.findMany({ where: { accountId }, take: limit, select: { id: true } });
        return (await tx.pluginMachineMaterialization.deleteMany({ where: { id: { in: rows.map(row => row.id) } } })).count;
    } },
    { name: 'key_values', begin: (tx, { accountId }) => async limit => {
        const rows = await tx.userKVStore.findMany({ where: { accountId }, take: limit, select: { id: true } });
        return (await tx.userKVStore.deleteMany({ where: { id: { in: rows.map(row => row.id) } } })).count;
    } },
    { name: 'account_changes', begin: (tx, { accountId }) => async limit => {
        const rows = await tx.accountChange.findMany({ where: { accountId }, orderBy: { cursor: 'asc' }, take: limit,
            select: { cursor: true } });
        const last = rows.at(-1);
        if (last) await tx.accountChange.deleteMany({ where: { accountId, cursor: { lte: last.cursor } } });
        return rows.length;
    } },
];

/** Deletes Machines of an erased Account whose grants are already withdrawn. */
export async function deleteErasedAccountMachinesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineIds: readonly string[];
    machineAccountIds: readonly string[];
}>): Promise<void> {
    const { accountId } = input;
    if (input.machineIds.length === 0) return;
    const machineIds = [...input.machineIds];
    const impacts = await captureMachineAccessImpactsInTx(tx, {
        machineIds, accountIds: input.machineAccountIds.filter(id => id !== accountId),
    });
    const bindings = await readMachineAccessKeySessionBindingsByMachineInTx(tx, { accountId, machineIds });
    for (const chunk of portableQueryChunks({ values: machineIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const ids = [...chunk];
        await tx.accessKey.deleteMany({ where: { machineId: { in: ids } } });
        await tx.homeAdministrationEvent.deleteMany({ where: { targetKind: 'machine', targetId: { in: ids } } });
        await tx.machine.deleteMany({ where: { accountId, id: { in: ids } } });
    }
    await applyMachineAccessImpactsInTx(tx, { impacts: impacts.values() });
    afterTx(tx, () => {
        for (const machineId of machineIds) {
            eventRouter.disconnectMachineAndSessionSockets({
                accountId, machineId, sessionBindings: bindings.get(machineId) ?? [],
            });
        }
    });
}

/** The erasure owner's admission ended the erasure with this answer. */
export type StoppedErasure = Readonly<{
    status: 'stopped';
    result: Exclude<DeleteAccountForErasureResult, { status: 'deleted' }>;
}>;

/**
 * Deletes a retired Account's growing collections in committed steps, so no
 * transaction depends on how much the Account holds. The rows that are left are
 * the only progress record: a crash, a restart or the next sweep continues there.
 *
 * `admit` repeats the erasure owner's fence and lifecycle check in every step.
 */
export async function deleteErasedAccountRows(input: Readonly<{
    accountId: string;
    admit: (tx: Tx, audience: boolean) => Promise<
        Readonly<{ status: 'admitted'; scope: ErasedAccountScope | null }> | StoppedErasure>;
    /** A request answers "being deleted" after this long; the retention sweep has no such end. */
    maxElapsedMs?: number;
}>): Promise<Readonly<{ status: 'finished' | 'unfinished' }> | StoppedErasure> {
    const { timeoutMs } = readDatabaseTransactionTimeoutsFromEnv(process.env, getDbProviderFromEnv(process.env, 'postgres'));
    // Other people's writes wait for the fences, so a step ends long before the transaction limit does.
    const stepMs = timeoutMs / 10;
    const startedAtMs = Date.now();
    let rows = rowsPerRound;
    let next = 0;
    while (next < stages.length) {
        if (input.maxElapsedMs !== undefined && Date.now() - startedAtMs >= input.maxElapsedMs) return { status: 'unfinished' };
        const first = next;
        const audience = stages[first]!.audience === true;
        let current = first;
        try {
            const step = await inTx(async tx => {
                const stepStartedAtMs = Date.now();
                current = first;
                const admission = await input.admit(tx, audience);
                if (admission.status === 'stopped') return admission;
                for (; current < stages.length; current += 1) {
                    const stage = stages[current]!;
                    if (stage.audience && !audience) break;
                    const deleteNext = await stage.begin(tx, { ...input, scope: admission.scope });
                    while (await deleteNext(rows) === rows) {
                        if (Date.now() - stepStartedAtMs >= stepMs) return { status: 'continue' as const, next: current };
                    }
                    if (Date.now() - stepStartedAtMs >= stepMs) return { status: 'continue' as const, next: current + 1 };
                }
                return { status: 'continue' as const, next: current };
            }, { isolationLevel: 'ReadCommitted', transactionClass: 'account-erasure.delete-rows' });
            if (step.status === 'stopped') return step;
            next = step.next;
        } catch (error) {
            if (isTransactionDeadlineExceededError(error) && rows > 1) {
                rows = Math.floor(rows / 2);
                continue;
            }
            // Committed steps stay done. The next sweep tries this stage once more.
            warn({ module: 'account-erasure', reason: 'delete_rows_failed', accountId: input.accountId,
                stage: stages[current]?.name, rows, ...readUnexpectedActionErrorDiagnosticV1(error) },
                'Account erasure stopped at a step that could not be deleted');
            return { status: 'unfinished' };
        }
    }
    return { status: 'finished' };
}
