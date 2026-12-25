import type { Tx } from '@/storage/inTx';
import { resolveCurrentMachineRecipientAccountIdsInTx, resolveEffectiveMachineAccessForMachinesInTx } from '@/app/machines/machineAccess';

/** A guest may act only for its own row. A shared Account daemon needs the owner's scoped control proof. */
export async function resolveSignedManagedAccountExecutorInTx<TMachine extends Readonly<{
    id: string; accountId: string; kind: string; managedResource: { id: string } | null;
}>>(tx: Tx, machine: TMachine | null,
custody: Readonly<{ custodianAccountId: string; managedId?: string; enrolledMachineId?: string | null; ownerControlProof?: boolean }>): Promise<TMachine | null> {
    if (!machine) return null;
    if (machine.id === custody.enrolledMachineId && machine.managedResource?.id === custody.managedId) return machine;
    if (machine.kind !== 'persistent' || machine.accountId !== custody.custodianAccountId || machine.managedResource) return null;
    if (custody.ownerControlProof) return machine;
    const recipients = await resolveCurrentMachineRecipientAccountIdsInTx(tx, machine.id);
    return recipients.every(accountId => accountId === custody.custodianAccountId) ? machine : null;
}

/**
 * The computer whose Agent may have the Home make one new computer for a Session: a person's own, whoever else uses it,
 * or a cloud computer of theirs with the full sign-in that nobody else can manage. Whoever manages a computer reaches its
 * sign-in; with separate users, the default on a new cloud computer, whoever may only use it doesn't. It gains nothing
 * over any other cloud computer.
 */
export async function resolveHomeMadeSessionCallerInTx(tx: Tx, machineId: string | undefined, accountId: string): Promise<{ id: string } | null> {
    const machine = machineId ? await tx.machine.findUnique({ where: { id: machineId }, select: { id: true, accountId: true, kind: true,
        accessClass: true, managedResource: { select: { id: true, custodianAccountId: true, desired: true, creationState: true, archivedAt: true } } } }) : null;
    const guest = machine?.managedResource;
    if (!guest) return resolveSignedManagedAccountExecutorInTx(tx, machine, { custodianAccountId: accountId, ownerControlProof: true });
    if (machine.kind !== 'persistent' || machine.accountId !== accountId || machine.accessClass !== 'full' || guest.custodianAccountId !== accountId
        || guest.desired === 'delete' || guest.creationState !== 'active' || guest.archivedAt) return null;
    const others = (await resolveCurrentMachineRecipientAccountIdsInTx(tx, machine.id)).filter(recipient => recipient !== accountId);
    if (others.length === 0) return machine;
    const roles = (await resolveEffectiveMachineAccessForMachinesInTx(tx, { machineIds: [machine.id], accountIds: others })).get(machine.id);
    return others.some(other => roles?.get(other) === 'manage') ? null : machine;
}
