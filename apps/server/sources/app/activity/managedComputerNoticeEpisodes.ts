import type { ManagedComputerNoticeSourceV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { createHash } from 'node:crypto';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';
import { writeManagedComputerNoticeInTx } from './writeManagedComputerNotice';

type Phase = 'open' | 'recovered';
type ComputerCondition = Readonly<{
    managedMachineId: string;
    phase: Phase;
} & ({ cause: 'ssh_host_key_changed' } | { cause: 'provider_sign_in'; credentialResourceId: string })>;

export const managedComputerNoticeAccountPrefix = (accountId: string) => `managed-computer-notice:${encodeURIComponent(accountId)}:`;

export function eraseManagedComputerNoticeEpisodesForAccountInTx(tx: Tx, accountId: string) {
    return tx.simpleCache.deleteMany({ where: { key: { startsWith: managedComputerNoticeAccountPrefix(accountId) } } });
}

function readEpisodeKey(accountId: string, source: ManagedComputerNoticeSourceV1, subject: readonly string[]) {
    return managedComputerNoticeAccountPrefix(accountId) + createHash('sha256').update(JSON.stringify([source.cause, ...subject])).digest('hex');
}

async function settleEpisodeInTx(tx: Tx, accountId: string, source: ManagedComputerNoticeSourceV1, key: string, phase: Phase) {
    if (phase === 'recovered') {
        await tx.simpleCache.deleteMany({ where: { key } });
    } else if (!await tx.simpleCache.findUnique({ where: { key }, select: { key: true } })
        && await writeManagedComputerNoticeInTx(tx, accountId, source)) {
        await tx.simpleCache.create({ data: { key, value: 'open' } });
    }
}

/** Called inside the pairing or trust-refusal transaction under the Account publication lock. */
export function settleMachineRepairTrustEpisodeInTx(tx: Tx, accountId: string, machineId: string, phase: Phase) {
    const source = { kind: 'host', topic: 'managed_computer', cause: 'ssh_host_key_changed',
        target: { kind: 'machine', id: machineId } } as const;
    return settleEpisodeInTx(tx, accountId, source, readEpisodeKey(accountId, source, ['machine', machineId]), phase);
}

async function publishEpisode(accountId: string, source: ManagedComputerNoticeSourceV1,
    subject: readonly string[], phase: Phase) {
    const key = readEpisodeKey(accountId, source, subject);
    const active = await db.simpleCache.findUnique({ where: { key }, select: { key: true } });
    if (Boolean(active) === (phase === 'open')) return;
    await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [accountId], { intent: 'exclusive' });
        await settleEpisodeInTx(tx, accountId, source, key, phase);
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}

export async function reportManagedComputerCondition(input: ComputerCondition) {
    try {
        const owner = await db.managedMachine.findUnique({
            where: { id: input.managedMachineId }, select: { custodianAccountId: true, archivedAt: true, enrolledMachineId: true },
        });
        if (!owner || owner.archivedAt) return;
        const subject = input.cause === 'provider_sign_in'
            ? [input.credentialResourceId] : [input.managedMachineId];
        const managed = { kind: 'managed_machine', id: input.managedMachineId } as const;
        const target = owner.enrolledMachineId ? { kind: 'machine' as const, id: owner.enrolledMachineId } : managed;
        const identity = { kind: 'host', topic: 'managed_computer' } as const;
        const source = input.cause === 'provider_sign_in'
            ? { ...identity, cause: input.cause, target, reconnect: managed }
            : { ...identity, cause: input.cause, target };
        await publishEpisode(owner.custodianAccountId, source, subject, input.phase);
    } catch {
        // A delivery error must not replace the worker's typed result.
        log({ module: 'managed-computer-notice', level: 'warn', cause: input.cause }, 'Computer notice could not be recorded');
    }
}

export function reportUnmatchedProviderComputerNotice(input: Readonly<{
    recipientAccountId: string;
    connectionId: string;
    provider: PluginContributionIdentityV1;
    serverId: string;
    /** Only for a Team's own provider connection. */
    teamId?: string;
    phase: Phase;
}>): Promise<void> {
    return publishEpisode(input.recipientAccountId, {
        kind: 'host', topic: 'managed_computer', cause: 'unmatched_provider_resource',
        target: { kind: 'provider', provider: input.provider, serverId: input.serverId, providerId: input.connectionId,
            ...(input.teamId ? { teamId: input.teamId } : {}) },
    }, [input.connectionId], input.phase);
}

type ComputeSpendingLimitTarget = Extract<ManagedComputerNoticeSourceV1, { cause: 'spending_limit' }>['target'];

/** Compute calls this after its refusal transaction ends, for each person who can change the limit. */
export async function reportComputeSpendingLimitNotice(input: Readonly<{
    recipientAccountId: string;
    subject: string;
    phase: Phase;
} & ComputeSpendingLimitTarget>): Promise<void> {
    const { recipientAccountId, subject, phase, ...target } = input;
    // The period is part of the subject. Changing a limit during that period must not send it again.
    if (phase === 'recovered') return;
    try {
        await publishEpisode(recipientAccountId, {
            kind: 'host', topic: 'managed_computer', cause: 'spending_limit', target,
        }, [target.period, subject], phase);
    } catch {
        log({ module: 'managed-computer-notice', level: 'warn', cause: 'spending_limit' }, 'Computer notice could not be recorded');
    }
}
