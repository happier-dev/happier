import type { ConnectedServiceUsageNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { AccountNoticeArtifactHeaderV1Schema, AccountNoticeArtifactBodyV1Schema, type AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

export const usageNoticeFixture = {
    topic: 'connected_service_usage', kind: 'credit_expiry', serviceId: 'happier.agent.codex',
    profileId: 'profile-a', issueFingerprint: 'credit-a',
    evidence: { recordId: 'paug_v1_record_a', creditId: 'credit-a', expiresAtMs: 9_000,
        observedAtMs: 2_000, previousObservedAtMs: 1_000 },
} satisfies ConnectedServiceUsageNotificationV1;

type DecryptedArtifactFixture = Extract<DecryptedArtifact, { isDecrypted: true }>;
type ArtifactFixtureWithHeader<Header extends DecryptedArtifactFixture['header']> =
    DecryptedArtifactFixture & { header: Header };

export function createUsageNoticeArtifactFixture<Header extends DecryptedArtifactFixture['header']>(
    overrides: Partial<DecryptedArtifactFixture> & { header: Header },
): ArtifactFixtureWithHeader<Header>;
export function createUsageNoticeArtifactFixture(
    overrides?: Partial<DecryptedArtifactFixture>,
): DecryptedArtifactFixture;
export function createUsageNoticeArtifactFixture(
    overrides: Partial<DecryptedArtifactFixture> = {},
): DecryptedArtifactFixture {
    const header = overrides.header ?? { v: 1, kind: 'usage_notice.v1',
        title: 'Reset credit expires soon', status: 'open', notice: usageNoticeFixture };
    return {
        id: 'notice-owned', ownerAccountId: 'account-a', access: 'owner', publicAudience: 'none',
        isDecrypted: true, title: header.title, header, rawHeader: header,
        body: JSON.stringify({ v: 1, notice: usageNoticeFixture }),
        headerVersion: 3, bodyVersion: 2, seq: 1, createdAt: 1_000, updatedAt: 2_000,
        ...overrides,
    };
}

export function createAccountNoticeArtifactFixture(
    overrides: Omit<Partial<DecryptedArtifactFixture>, 'header'> & {
        header?: Partial<NonNullable<DecryptedArtifact['header']>>;
    } = {},
): ArtifactFixtureWithHeader<AccountNoticeArtifactHeaderV1> {
    const content = AccountNoticeArtifactBodyV1Schema.parse({ v: 1,
        source: { kind: 'plugin', pluginId: 'acme.review', itemId: 'review-42' },
        type: 'update', resolved: false, page: { pageId: 'reviews', subPath: '42' },
    });
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...content,
        kind: 'account_notice.v1', title: 'Review requested', status: 'open', ...overrides.header,
    });
    return createUsageNoticeArtifactFixture({ ...overrides, header, rawHeader: header,
        body: overrides.body ?? JSON.stringify(AccountNoticeArtifactBodyV1Schema.parse({
            v: header.v, source: header.source, type: header.type, resolved: header.resolved,
            page: header.page, body: header.body, notice: header.notice, healthPhase: header.healthPhase,
            environmentHealth: header.environmentHealth,
            investigation: header.investigation,
            recoveryChoices: header.recoveryChoices,
            reviewAttention: header.reviewAttention,
            noticeActivity: header.noticeActivity,
            communityIndexReportId: header.communityIndexReportId,
            teamUsageBudget: header.teamUsageBudget,
            signInId: header.signInId,
            suggestion: header.suggestion,
        })),
    });
}

/** C1's strict health notice shape, served through the same private Artifact fixture. */
export function createServiceHealthNoticeArtifactFixture(
    serverId: string,
    overrides: Parameters<typeof createAccountNoticeArtifactFixture>[0] = {},
): ArtifactFixtureWithHeader<AccountNoticeArtifactHeaderV1> {
    const service = { kind: 'deployment', machineId: 'machine', environmentId: 'environment',
        environmentInstanceId: 'instance', composeService: 'web', serviceId: 'instance/web' } as const;
    return createAccountNoticeArtifactFixture({ ...overrides, header: {
        title: 'Payments service needs attention', source: { kind: 'host', topic: 'service_health', subject: service },
        page: { kind: 'host', page: 'machine_service', machine: { serverId, machineId: service.machineId }, service,
            environment: { serverId, projectSourceId: 'project', environmentId: service.environmentId } },
        healthPhase: 'open', type: 'update', ...overrides.header,
    } });
}
