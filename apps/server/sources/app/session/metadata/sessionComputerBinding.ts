import { resolveCanonicalMachineId } from '@happier-dev/protocol/machines/identity/canonicalMachineId';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveEffectiveMachineAccessForMachinesInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

type SessionComputerBindingRow = Readonly<{
    accountId: string;
    encryptionMode: string;
    metadataLayoutVersion: number | bigint;
    originKind: string;
    runtimeMachineTarget?: unknown;
}>;

export function hasSessionComputerBindingCandidate(session: SessionComputerBindingRow, viewerAccountId: string): boolean {
    return session.runtimeMachineTarget != null
        && Number(session.metadataLayoutVersion) === SESSION_METADATA_LAYOUT_VERSION_V1
        && (session.accountId !== viewerAccountId || (session.encryptionMode === 'e2ee' && session.originKind === 'run_step'));
}

/** A Session recipient or the owner of an encrypted Workflow step can route input using the accepted
 * publisher placement. A step's owner metadata may still be sealed to its Run. The hint names only
 * a Machine the viewer can already use. Machine admission still decides each call.
 */
export async function readSessionComputerBindingsInTx(tx: Tx, params: Readonly<{
    accountId: string;
    sessions: readonly (SessionComputerBindingRow & Readonly<{ id: string }>)[];
}>): Promise<ReadonlyMap<string, NonNullable<V2SessionRecord['computerMachineBinding']>>> {
    const retainedTargets = params.sessions.flatMap(session => {
        if (!hasSessionComputerBindingCandidate(session, params.accountId)) return [];
        const target = readRetainedSessionMachineBinding({ ...session, runtimeMachineTarget: session.runtimeMachineTarget });
        return target ? [target] : [];
    });
    if (!retainedTargets.length) return new Map();

    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const targets = retainedTargets.filter(target => target.homeId === homeId);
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
