import { resolveCanonicalMachineId } from '@happier-dev/protocol/machines/identity/canonicalMachineId';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { resolveEffectiveMachineAccessForMachinesInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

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
    const targets = rowsWithTarget.flatMap(row => {
        const target = readRetainedSessionMachineBinding(row);
        return target && target.homeId === homeId ? [target] : [];
    });
    if (!targets.length) return new Map();

    const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, {
        machineIds: [...new Set(targets.map(target => target.machineId))],
        accountIds: [params.accountId],
    });
    return new Map(targets.filter(target => access.get(target.machineId)?.get(params.accountId) != null)
        .map(target => [target.sessionId, { homeId: target.homeId, machineId: target.machineId }]));
}

/** Home's owner-detail decision for continuing a stopped Session through its recorded Machine replacement. */
export async function readSessionReplacementContinuationsInTx(tx: Tx, accountId: string, sessions: readonly Readonly<{
    id: string; accountId: string; active: boolean; archivedAt: Date | null; runtimeMachineTarget?: unknown;
}>[]) {
    const continuations = new Map<string, NonNullable<V2SessionRecord['replacementContinuation']>>();
    const targets = sessions.flatMap(session => {
        if (session.accountId !== accountId || session.active || session.archivedAt !== null) return [];
        const target = readRetainedSessionMachineBinding({ ...session, runtimeMachineTarget: session.runtimeMachineTarget });
        return target ? [target] : [];
    });
    if (!targets.length) return continuations;
    const replacedIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: [...new Set(targets.map(target => target.machineId))], bindingsPerValue: 1, fixedBindings: 1 })) {
        const replaced = await tx.machine.findMany({
            where: { accountId, id: { in: [...chunk] }, replacedByMachineId: { not: null } }, select: { id: true },
        });
        for (const row of replaced) replacedIds.add(row.id);
    }
    if (!replacedIds.size) return continuations;
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const machines = new Map((await tx.machine.findMany({ where: { accountId, kind: 'persistent' },
        select: { id: true, replacedByMachineId: true, revokedAt: true, installationId: true, accessClass: true },
    })).map(row => [row.id, row]));
    for (const target of targets) {
        if (target.homeId !== homeId || !replacedIds.has(target.machineId)) continue;
        const resolution = resolveCanonicalMachineId(target.machineId, machines);
        const successor = resolution?.reason === 'replacement' ? machines.get(resolution.machineId) : undefined;
        if (!successor?.installationId || classifyMachineAvailabilityState(successor) !== 'available') {
            continuations.set(target.sessionId, { status: 'unavailable' });
        } else if (successor.accessClass !== 'full') {
            continuations.set(target.sessionId, { status: 'restricted' });
        } else {
            continuations.set(target.sessionId, { status: 'resume', predecessorMachineId: target.machineId,
                machineId: successor.id, installationId: successor.installationId });
        }
    }
    return continuations;
}
