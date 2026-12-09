import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { SessionInputMachineTargetV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { resolveEffectiveMachineAccessForMachinesInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

let resolvedStoredMachineTargetSchema: typeof SessionInputMachineTargetV1Schema | null = null;
function getStoredMachineTargetSchema(): typeof SessionInputMachineTargetV1Schema {
    if (resolvedStoredMachineTargetSchema === null) {
        const stored = createStoredReadSchema(SessionInputMachineTargetV1Schema);
        void stored._zod;
        resolvedStoredMachineTargetSchema = getResolvedLazyDefinitionValue(
            stored,
        ) as typeof SessionInputMachineTargetV1Schema;
    }
    return resolvedStoredMachineTargetSchema;
}

/** C79: an admitted Session recipient who holds a grant on the Session's Machine receives this routing
 * hint: the same audience that may start a Session there (`session.spawn_new` admits Use, machineAccess.ts),
 * so a guest's Fork or input can name it. It tells them only which Machine they can already see runs a
 * Session they can already read. The accepted publisher placement supplies identity; no owner envelope
 * is opened or copied. This is disclosure, not admission: Machine admission still decides every call.
 */
export async function readSessionComputerBindingsInTx(tx: Tx, params: Readonly<{
    accountId: string;
    sessions: readonly Pick<V2SessionRecord, 'id' | 'ownerAccountId' | 'metadataLayoutVersion'>[];
}>): Promise<ReadonlyMap<string, NonNullable<V2SessionRecord['computerMachineBinding']>>> {
    const ids = [...new Set(params.sessions
        .filter(session => session.ownerAccountId !== params.accountId && session.metadataLayoutVersion === 1)
        .map(session => session.id))];
    if (!ids.length) return new Map();

    const rowsWithTarget: Array<{ id: string; accountId: string; runtimeMachineTarget: unknown }> = [];
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.session.findMany({
            where: { id: { in: [...chunk] } },
            select: { id: true, accountId: true, runtimeMachineTarget: true },
        });
        for (const row of rows) {
            if (row.runtimeMachineTarget != null) rowsWithTarget.push(row);
        }
    }
    if (!rowsWithTarget.length) return new Map();

    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const targetSchema = getStoredMachineTargetSchema();
    const targets = rowsWithTarget.flatMap(row => {
        const target = targetSchema.safeParse(row.runtimeMachineTarget);
        return target.success && target.data.sessionId === row.id && target.data.accountId === row.accountId
            && target.data.homeId === homeId ? [target.data] : [];
    });
    if (!targets.length) return new Map();

    const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, {
        machineIds: [...new Set(targets.map(target => target.machineId))],
        accountIds: [params.accountId],
    });
    return new Map(targets.filter(target => access.get(target.machineId)?.get(params.accountId) != null)
        .map(target => [target.sessionId, { homeId: target.homeId, machineId: target.machineId }]));
}
