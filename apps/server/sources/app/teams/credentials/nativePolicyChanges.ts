import type { Prisma } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { invalidateManagedMachinesInTx, readManagedMachinesPolicyPublicationAccountIdsInTx } from '@/app/machines/managed/managedRows';

/** Capture the controller identities before FK cascade. Existing managed
 * publication delivers the wake after commit; reconnect reconstructs missed work. */
type NativePolicyScope =
    Readonly<{ sessionIds: readonly string[] }> | Readonly<{ resourceIds: readonly string[] }>
    | Readonly<{ accountId: string }>;

async function readNativePolicyMachinesInTx(tx: Tx, input: NativePolicyScope) {
    const scopes: Prisma.SessionTeamCredentialBindingWhereInput[] = [];
    if ('accountId' in input) {
        const sessions = await tx.session.findMany({
            where: { accountId: input.accountId },
            select: { id: true },
        });
        for (const ids of portableQueryChunks({ values: sessions.map(row => row.id), bindingsPerValue: 1 })) {
            scopes.push({ sessionId: { in: [...ids] } });
        }
        const resources = await tx.teamCredentialResource.findMany({
            where: { custodianAccountId: input.accountId },
            select: { id: true },
        });
        for (const ids of portableQueryChunks({ values: resources.map(row => row.id), bindingsPerValue: 1 })) {
            scopes.push({ resourceId: { in: [...ids] } });
        }
    } else {
        const field = 'sessionIds' in input ? 'sessionId' : 'resourceId';
        const values = [...new Set('sessionIds' in input ? input.sessionIds : input.resourceIds)];
        for (const ids of portableQueryChunks({ values, bindingsPerValue: 1 })) {
            scopes.push({ [field]: { in: [...ids] } });
        }
    }
    const managedIds = new Set<string>();
    for (const scope of scopes) {
        const rows = await tx.sessionTeamCredentialBinding.findMany({
            where: { ...scope, nativeManagedId: { not: null } }, select: { nativeManagedId: true },
        });
        for (const row of rows) if (row.nativeManagedId) managedIds.add(row.nativeManagedId);
    }
    const machines = [];
    for (const ids of portableQueryChunks({ values: [...managedIds], bindingsPerValue: 1 })) {
        machines.push(...await tx.managedMachine.findMany({ where: { id: { in: [...ids] } } }));
    }
    return machines;
}

export async function readNativeCredentialPolicyPublicationAccountIdsInTx(tx: Tx, input: NativePolicyScope): Promise<string[]> {
    const machines = await readNativePolicyMachinesInTx(tx, input);
    return readManagedMachinesPolicyPublicationAccountIdsInTx(tx, machines);
}

export async function publishNativeCredentialPolicyChangesInTx(tx: Tx, input: NativePolicyScope): Promise<void> {
    await (await prepareNativeCredentialPolicyChangesInTx(tx, input))();
}

/** Conditional deletes capture before cascade and publish only after their CAS wins. */
export async function prepareNativeCredentialPolicyChangesInTx(tx: Tx, input: NativePolicyScope): Promise<() => Promise<void>> {
    const machines = await readNativePolicyMachinesInTx(tx, input);
    return () => invalidateManagedMachinesInTx(tx, machines);
}
