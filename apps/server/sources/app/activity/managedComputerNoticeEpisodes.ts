import { DEFAULT_MANAGED_MACHINE_DELETION_REMINDER_LEAD_TIME_MS } from '@happier-dev/protocol/account/settings/machineRetentionDefaultsV1';
import type { ManagedComputerNoticeSourceV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { createHash } from 'node:crypto';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { db } from '@/storage/db';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readTeamCredentialManagerIdsByTeamInTx } from '@/app/teams/memberships/capabilities';
import { log } from '@/utils/logging/log';
import { submitHomeAlert } from './remoteAlerts/submitHomeAlert';
import { STOPPED_COMPUTER_FILES_DELETION_NOTICE_TITLE, writeManagedComputerNoticeInTx } from './writeManagedComputerNotice';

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

async function settleEpisodeInTx(tx: Tx, accountId: string, source: ManagedComputerNoticeSourceV1, key: string, phase: Phase,
    onOpened?: () => Promise<unknown>,
) {
    if (phase === 'recovered') {
        await tx.simpleCache.deleteMany({ where: { key } });
    } else if (!await tx.simpleCache.findUnique({ where: { key }, select: { key: true } })) {
        if (!await writeManagedComputerNoticeInTx(tx, accountId, source)) return false;
        await tx.simpleCache.create({ data: { key, value: 'open' } });
        if (onOpened) afterTx(tx, onOpened);
    }
    return true;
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
    await publishEpisodeWithLock(accountId, source, key, phase);
}

async function publishEpisodeWithLock(accountId: string, source: ManagedComputerNoticeSourceV1, key: string, phase: Phase,
    onOpened?: () => Promise<unknown>,
) {
    return inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [accountId], { intent: 'exclusive' });
        return settleEpisodeInTx(tx, accountId, source, key, phase, onOpened);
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

export type StoppedComputerFilesDeletion = Readonly<{
    managedMachineId: string;
    custodianAccountId: string;
    teamId: string | null;
    deleteAt: number;
}>;

export function readStoppedComputerFilesDeletionWarningAt(deleteAt: number): number {
    return deleteAt - DEFAULT_MANAGED_MACHINE_DELETION_REMINDER_LEAD_TIME_MS;
}

/** Home lifecycle sends this beside the sweep. The deletion date identifies a stop episode. */
export async function reportStoppedComputerFilesDeletionNotices(computers: readonly StoppedComputerFilesDeletion[]): Promise<boolean> {
    const onFailure = () => log({ module: 'managed-computer-notice', level: 'warn', cause: 'stopped_files_delete' },
        'Computer notice could not be recorded');
    try {
        const teamIds = computers.flatMap(computer => computer.teamId ? [computer.teamId] : []);
        const managers = teamIds.length > 0
            ? await inReadSnapshot(tx => readTeamCredentialManagerIdsByTeamInTx(tx, teamIds))
            : undefined;
        const episodes = computers.flatMap(({ custodianAccountId, teamId, managedMachineId, deleteAt }) => {
            const recipients = new Set([custodianAccountId, ...(teamId ? managers?.get(teamId) ?? [] : [])]);
            return Array.from(recipients, accountId => {
                const isCustodian = accountId === custodianAccountId;
                const source = { kind: 'host', topic: 'managed_computer', cause: 'stopped_files_delete',
                    target: { kind: 'managed_machine', id: managedMachineId }, deleteAt,
                    ...(!isCustodian && teamId ? { teamId } : {}) } as const;
                return { accountId, source, key: readEpisodeKey(accountId, source, [managedMachineId, String(deleteAt)]),
                    push: isCustodian && teamId !== null };
            });
        });
        const sent = new Set<string>();
        for (const chunk of portableQueryChunks({ values: episodes.map(episode => episode.key), bindingsPerValue: 1 })) {
            const active = await db.simpleCache.findMany({ where: { key: { in: [...chunk] } }, select: { key: true } });
            for (const { key } of active) sent.add(key);
        }
        let recorded = true;
        for (const { accountId, source, key, push } of episodes) {
            if (sent.has(key)) continue;
            const onOpened = push ? () => submitHomeAlert({
                accountId, event: 'service_health', body: STOPPED_COMPUTER_FILES_DELETION_NOTICE_TITLE,
                logModule: 'managed-computer-notice',
                readData: async () => ({ accountId, managedId: source.target.id, homeServerIdentityId: await getOrCreateServerIdentityId() }),
            }) : undefined;
            const published = await publishEpisodeWithLock(accountId, source, key, 'open', onOpened).catch(() => false);
            if (!published) {
                onFailure();
                recorded = false;
            }
        }
        return recorded;
    } catch {
        onFailure();
        return false;
    }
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
