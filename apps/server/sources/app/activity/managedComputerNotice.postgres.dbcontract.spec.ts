import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { reportUnmatchedProviderComputerNotice } from './managedComputerNoticeEpisodes';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'managed-computer-notice-', initEncrypt: true });
});
afterAll(async () => { await harness?.close(); });

it('opens one private notice per recipient Account and connection until inventory confirms recovery', async () => {
    const makeAccount = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const [recipient, second, unrelated] = await Promise.all([makeAccount(), makeAccount(), makeAccount()]);
    const provider = { pluginId: 'happier.machine.example', localId: 'example' };
    const input = { recipientAccountId: recipient!.id, connectionId: 'provider-connection', provider, serverId: 'home', teamId: 'team' };
    const count = (accountId: string) => db.artifact.count({ where: { accountId } });

    await reportUnmatchedProviderComputerNotice({ ...input, phase: 'open' });
    await reportUnmatchedProviderComputerNotice({ ...input, phase: 'open' });
    expect(await count(recipient!.id)).toBe(1);
    await reportUnmatchedProviderComputerNotice({ ...input, recipientAccountId: second!.id, phase: 'open' });
    expect(await count(second!.id)).toBe(1);
    expect(await count(unrelated!.id)).toBe(0);
    const artifact = await db.artifact.findFirstOrThrow({ where: { accountId: recipient!.id } });
    const bytes = openArtifactStoredContentBytes({ accountId: recipient!.id, artifactId: artifact.id,
        field: 'header', mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey })!;
    const header = AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(bytes));
    expect(header.source).toEqual({ kind: 'host', topic: 'managed_computer', cause: 'unmatched_provider_resource',
        target: { kind: 'provider', provider, serverId: 'home', providerId: 'provider-connection', teamId: 'team' } });

    await reportUnmatchedProviderComputerNotice({ ...input, phase: 'recovered' });
    await reportUnmatchedProviderComputerNotice({ ...input, phase: 'recovered' });
    expect(await count(recipient!.id)).toBe(1);
    await reportUnmatchedProviderComputerNotice({ ...input, phase: 'open' });
    await reportUnmatchedProviderComputerNotice({ ...input, recipientAccountId: second!.id, phase: 'open' });
    expect(await count(recipient!.id)).toBe(2);
    expect(await count(second!.id)).toBe(1);

    await reportUnmatchedProviderComputerNotice({ ...input, connectionId: 'another-connection', phase: 'open' });
    expect(await count(recipient!.id)).toBe(3);
});

it('publishes each supplied Compute limit period separately after the refusal rolls back', async () => {
    const { reportComputeSpendingLimitNotice } = await import('./managedComputerNoticeEpisodes');
    const { inTx } = await import('@/storage/inTx');
    const makeAccount = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const [recipient, second, unrelated] = await Promise.all([makeAccount(), makeAccount(), makeAccount()]);
    const shared = { recipientAccountId: recipient!.id, serverId: 'origin-home', phase: 'open' } as const;
    const daily = { ...shared, subject: 'home-compute-daily:2040-01-03T00:00:00Z', period: 'day' } as const;
    const monthly = { ...shared, subject: 'provider-entry:2040-01-01T00:00:00Z',
        period: 'month', providerId: 'provider-entry', teamId: 'owning-team' } as const;

    await expect(inTx(async () => { throw new Error('Compute refused the start'); })).rejects.toThrow('Compute refused the start');
    await Promise.all([reportComputeSpendingLimitNotice(daily), reportComputeSpendingLimitNotice(daily)]);
    await reportComputeSpendingLimitNotice(monthly);
    await reportComputeSpendingLimitNotice({ ...daily, recipientAccountId: second!.id });
    await reportComputeSpendingLimitNotice({ ...daily, phase: 'recovered' });
    await reportComputeSpendingLimitNotice(daily);
    await reportComputeSpendingLimitNotice({ ...daily, subject: 'home-compute-daily:2040-01-04T00:00:00Z' });

    const artifacts = await db.artifact.findMany({ where: { accountId: recipient!.id } });
    const sources = artifacts.map(artifact => {
        const bytes = openArtifactStoredContentBytes({ accountId: recipient!.id, artifactId: artifact.id,
            field: 'header', mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey })!;
        const { source } = AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(bytes));
        return source;
    });
    const cause = { kind: 'host', topic: 'managed_computer', cause: 'spending_limit' };
    const dailySource = { ...cause, target: { period: 'day', serverId: shared.serverId } };
    expect(sources).toHaveLength(3);
    expect(sources.filter(source => 'target' in source && 'period' in source.target && source.target.period === 'day'))
        .toEqual([dailySource, dailySource]);
    expect(sources).toContainEqual({ ...cause, target: { period: 'month', serverId: shared.serverId,
        providerId: monthly.providerId, teamId: monthly.teamId } });
    expect(await db.artifact.count({ where: { accountId: second!.id } })).toBe(1);
    expect(await db.artifact.count({ where: { accountId: unrelated!.id } })).toBe(0);
});
