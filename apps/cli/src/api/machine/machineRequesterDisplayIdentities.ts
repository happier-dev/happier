import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

/** Use only the requested labels, including when an older Home returns its full roster. */
export function projectMachineRequesterDisplayIdentities(raw: unknown,
    target: Readonly<{ machineId: string; custodianAccountId: string }>, requesterAccountIds: readonly string[],
) {
    const parsed = MachineAccessGrantsListResponseV1Schema.safeParse(raw);
    if (!parsed.success) return null;
    const access = parsed.data;
    if (access.machineId !== target.machineId || access.custodian.accountId !== target.custodianAccountId
        || !access.canManage || access.access.accessState !== 'ready') return null;
    const requested = new Set(requesterAccountIds);
    return { identities: access.currentRequesterDisplayIdentities && new Map(access.currentRequesterDisplayIdentities
        .filter(identity => requested.has(identity.accountId)).map(identity => [identity.accountId, identity])) };
}
