import { MachineAccessGrantsListResultV1Reader } from '@happier-dev/protocol/machines/machineAccessV1';

type MachineAccessTarget = Readonly<{ machineId: string; custodianAccountId: string }>;

function readManagedMachineAccess(raw: unknown, target: MachineAccessTarget) {
    const parsed = MachineAccessGrantsListResultV1Reader.safeParse(raw);
    return parsed.success && !('kind' in parsed.data) && parsed.data.machineId === target.machineId && parsed.data.custodian.accountId === target.custodianAccountId
        && parsed.data.canManage && parsed.data.access.accessState === 'ready' ? parsed.data : null;
}

/** The other people who have Full access to this Machine now, as their Home decided it. */
export function readAccountIdsWithFullMachineAccess(raw: unknown, target: MachineAccessTarget): ReadonlySet<string> {
    return new Set(readManagedMachineAccess(raw, target)?.grants.flatMap(grant => grant.audience)
        .flatMap(person => person.effectiveAccessClass === 'full' ? [person.accountId] : []));
}

/** Use only the requested labels, including when an older Home returns its full roster. */
export function projectMachineRequesterDisplayIdentities(raw: unknown, target: MachineAccessTarget, requesterAccountIds: readonly string[]) {
    const access = readManagedMachineAccess(raw, target);
    if (!access) return null;
    const requested = new Set(requesterAccountIds);
    return { identities: access.currentRequesterDisplayIdentities && new Map(access.currentRequesterDisplayIdentities
        .filter(identity => requested.has(identity.accountId)).map(identity => [identity.accountId, identity])) };
}
