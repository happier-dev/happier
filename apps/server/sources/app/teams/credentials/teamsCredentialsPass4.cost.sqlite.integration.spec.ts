import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
    ConnectedServiceAuthGroupPolicyV1Schema,
} from '@happier-dev/protocol';
import {
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    computeTeamCredentialPoolMemberSourceVersionV1,
    computeTeamCredentialConnectedAccountSourceVersionV1,
    computeTeamCredentialSourceMemberKeyV1,
    createTeamCredentialDirectMaterialStoredV1,
} from '@happier-dev/protocol/teams';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    createLegacyCredentialFixtureIdentity,
    createLegacyGroupFixtureIdentity,
    createLegacyGroupMemberFixtureIdentity,
} from '@/app/api/routes/connect/testkit/qualifiedConnectedAccountFixtureIdentity';
import { listTeamCredentialSourceCandidatesInTx } from './resourceSourceCandidates';
import {
    createTeamCredentialExternalApiKeyInTx,
    revokeAllTeamCredentialExternalApiKeysInTx,
    revokeTeamCredentialExternalApiKeysForMembershipInTx,
} from './externalApiKey';
import {
    retainEntitledTeamCredentialRecipientMaterialInTx,
    upsertTeamCredentialRecipientMaterialsBatchInTx,
} from './recipientMaterial';
import {
    acquireTeamCredentialBrokerPoolAdmissionInTx,
    clearTeamCredentialBrokerPoolReferencesInTx,
} from './resourceBrokerPoolLifecycle';

const SERVICE_ID = 'openai-codex' as const;
const TEST_AUTHENTICATION = {
    env: process.env,
    authenticationAuthority: 'present_user',
    authenticationEvidence: [],
} as const;
const TEST_CONTRIBUTION_CONTRACT_VERSION = 'artifact-example-1';
const TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION = computeCanonicalDomainSeparatedDigest(
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    [TEST_CONTRIBUTION_CONTRACT_VERSION],
);

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Teams credentials Pass 4 SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-teams-creds-pass4-cost-',
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.usageEventTeamCredentialGroupAttribution.deleteMany();
        await db.usageEvent.deleteMany();
        await db.sessionTurn.deleteMany();
        await db.session.deleteMany();
        await db.teamCredentialRecipientMaterial.deleteMany();
        await db.teamCredentialActivityEvent.deleteMany();
        await db.teamCredentialExternalApiKey.deleteMany();
        await db.teamCredentialUsageLimit.deleteMany();
        await db.teamCredentialMemberGrant.deleteMany();
        await db.teamCredentialGroupGrant.deleteMany();
        await db.teamCredentialResource.deleteMany();
        await db.connectedServiceAuthGroupMember.deleteMany();
        await db.connectedServiceAuthGroup.deleteMany();
        await db.serviceAccountToken.deleteMany();
        await db.machinePool.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches connected pool source snapshots in listTeamCredentialSourceCandidatesInTx (O(1) vs O(P) queries)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Ada' } });
        const team = await db.team.create({ data: { name: 'Pool Candidates Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'admin' } });

        const POOL_COUNT = 12;
        for (let i = 0; i < POOL_COUNT; i += 1) {
            const groupId = `pool-${i}`;
            const group = await db.connectedServiceAuthGroup.create({
                data: {
                    accountId: owner.id,
                    vendor: SERVICE_ID,
                    groupId,
                    ...createLegacyGroupFixtureIdentity({ serviceId: SERVICE_ID, groupId }),
                    displayName: `Pool ${i}`,
                    policyJson: JSON.stringify(ConnectedServiceAuthGroupPolicyV1Schema.parse({})),
                },
            });
            const profileId = `prof-${i}`;
            const credential = await db.serviceAccountToken.create({
                data: {
                    accountId: owner.id,
                    vendor: SERVICE_ID,
                    profileId,
                    ...createLegacyCredentialFixtureIdentity({ serviceId: SERVICE_ID, profileId }),
                    token: Buffer.from('encrypted'),
                    metadata: {
                        v: 4,
                        storage: 'stored_envelope_v1',
                        credentialRevision: `csr_source_candidate_rev_${String(i).padStart(4, '0')}`,
                        contributionContractVersion: 'artifact-test-1',
                        directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
                        values: { scopes: [] },
                    },
                },
            });
            await db.connectedServiceAuthGroupMember.create({
                data: {
                    groupDbId: group.id,
                    accountId: owner.id,
                    vendor: SERVICE_ID,
                    groupId,
                    profileId,
                    enabled: true,
                    ...createLegacyGroupMemberFixtureIdentity({
                        serviceId: SERVICE_ID,
                        profileId,
                        groupId,
                        credentialId: credential.id,
                    }),
                },
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                listTeamCredentialSourceCandidatesInTx(tx, {
                    actorAccountId: owner.id,
                    teamId: team.id,
                    authentication: TEST_AUTHENTICATION,
                }),
            ),
        );

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.candidates.filter((c) => c.source.kind === 'connected_pool')).toHaveLength(POOL_COUNT);
        }
        expect(summary).not.toBeNull();
        // 1 initial pool list + 1 batched snapshot read = 2 (was 1 + 12 = 13!)
        expect(countTableVerb(summary!, 'SELECT', 'ConnectedServiceAuthGroup')).toBeLessThanOrEqual(2);
    });

    it('batches external API key revocation audit writes and skips empty membership key deletes', async () => {
        const manager = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const emptyMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'External Key Batch Team' } });
        const managerMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: 'owner' } });
        const emptyMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: emptyMember.id, role: 'member' } });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: manager.id,
                displayName: storedPlainPrivateLabel('Provider'),
                disclosureCeiling: 'brokered_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: 'provider_connection',
                    connectionId: 'batch-ext-key',
                    connectionSecurityFingerprint: 'connection-security:v1:batch-ext-key',
                    credentialSlotId: 'apiKey',
                }),
                memberGrants: { create: { teamMembershipId: managerMembership.id, deliveryMode: 'brokered' } },
            },
        });

        const KEY_COUNT = 15;
        for (let i = 0; i < KEY_COUNT; i += 1) {
            const keyId = randomUUID();
            const created = await inTx((tx) =>
                createTeamCredentialExternalApiKeyInTx(tx, {
                    authentication: TEST_AUTHENTICATION,
                    actorAccountId: manager.id,
                    resourceId: resource.id,
                    teamMembershipId: managerMembership.id,
                    keyId,
                    label: plainPrivateLabel(`Key ${i}`),
                    expiresAt: null,
                }),
            );
            expect(created.ok).toBe(true);
        }

        // 1. Revoke all 15 keys: audit events must be batched into 1 INSERT (was 15 individual INSERTs)
        const revokeAll = await captureSqlTelemetry(() =>
            inTx((tx) =>
                revokeAllTeamCredentialExternalApiKeysInTx(tx, {
                    actorAccountId: manager.id,
                    resourceId: resource.id,
                    authentication: TEST_AUTHENTICATION,
                }),
            ),
        );
        expect(revokeAll.result).toEqual({ ok: true, resourceId: resource.id, revokedCount: KEY_COUNT });
        expect(countTableVerb(revokeAll.summary!, 'INSERT', 'TeamCredentialActivityEvent')).toBeLessThanOrEqual(1);
        const revokedAuditCount = await db.teamCredentialActivityEvent.count({
            where: { resourceId: resource.id, kind: 'external_key_revoked' },
        });
        expect(revokedAuditCount).toBe(KEY_COUNT);

        // 2. Revoke keys for a membership with 0 keys: must emit 0 DELETEs (was 1 wasted DELETE)
        const revokeEmpty = await captureSqlTelemetry(() =>
            inTx((tx) =>
                revokeTeamCredentialExternalApiKeysForMembershipInTx(tx, {
                    teamId: team.id,
                    membershipId: emptyMembership.id,
                    actor: { kind: 'system' },
                }),
            ),
        );
        expect(revokeEmpty.result).toBe(0);
        expect(countTableVerb(revokeEmpty.summary!, 'DELETE', 'TeamCredentialExternalApiKey')).toBe(0);
    });

    it('batches connected pool member currentness in upsertTeamCredentialRecipientMaterialsInTx and short-circuits empty retention', async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const recipient = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Direct Pool Batch Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
        const recipientMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });

        const groupId = 'direct-pool';
        const group = await db.connectedServiceAuthGroup.create({
            data: {
                accountId: custodian.id,
                vendor: SERVICE_ID,
                groupId,
                ...createLegacyGroupFixtureIdentity({ serviceId: SERVICE_ID, groupId }),
                displayName: 'Direct Pool',
                policyJson: JSON.stringify(ConnectedServiceAuthGroupPolicyV1Schema.parse({})),
            },
        });

        const MEMBER_COUNT = 10;
        const memberKeys: {
            sourceMember: { kind: 'connected_account'; service: { pluginId: string; localId: string }; connectedAccountId: string };
            authenticationModeId: string;
            sourceMemberKey: string;
            sourceVersion: string;
        }[] = [];
        for (let i = 0; i < MEMBER_COUNT; i += 1) {
            const profileId = `member-${i}`;
            const identity = createLegacyCredentialFixtureIdentity({ serviceId: SERVICE_ID, profileId });
            const credential = await db.serviceAccountToken.create({
                data: {
                    accountId: custodian.id,
                    vendor: SERVICE_ID,
                    profileId,
                    ...identity,
                    token: Buffer.from('encrypted'),
                    metadata: {
                        v: 4,
                        storage: 'stored_envelope_v1',
                        credentialRevision: `csr_direct_pool_member_${String(i).padStart(6, '0')}`,
                        directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
                        contributionContractVersion: TEST_CONTRIBUTION_CONTRACT_VERSION,
                        values: { scopes: [] },
                    },
                },
            });
            await db.connectedServiceAuthGroupMember.create({
                data: {
                    groupDbId: group.id,
                    accountId: custodian.id,
                    vendor: SERVICE_ID,
                    groupId,
                    profileId,
                    enabled: true,
                    ...createLegacyGroupMemberFixtureIdentity({
                        serviceId: SERVICE_ID,
                        profileId,
                        groupId,
                        credentialId: credential.id,
                    }),
                },
            });
            const service = { pluginId: identity.servicePluginId, localId: identity.serviceLocalId };
            const sourceMember = { kind: 'connected_account' as const, service, connectedAccountId: identity.connectedAccountId };
            const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
            const connectedAccountSourceVersion = computeTeamCredentialConnectedAccountSourceVersionV1({
                sourceAccountId: identity.connectedAccountId,
                credentialIncarnation: credential.id,
                sourceMember,
                credentialRevision: `csr_direct_pool_member_${String(i).padStart(6, '0')}`,
                configurationRevision: null,
                authenticationModeId: identity.authenticationModeId,
                contributionContractVersion: TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION,
            });
            const sourceVersion = computeTeamCredentialPoolMemberSourceVersionV1({
                connectedAccountSourceVersion,
                poolIncarnation: group.id,
                memberEnabled: true,
            });
            memberKeys.push({
                sourceMember,
                authenticationModeId: identity.authenticationModeId,
                sourceMemberKey,
                sourceVersion,
            });
        }

        const serviceRef = { pluginId: group.servicePluginId, localId: group.serviceLocalId };
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel('Pool Resource'),
                disclosureCeiling: JSON.stringify({ policy: { preferredAllowedModes: ['direct'] } }),
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: 'connected_pool',
                    target: { kind: 'group', service: serviceRef, groupId },
                    poolIncarnation: group.id,
                }),
                memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: 'direct' } },
            },
        });

        // 1. Short-circuit empty retention (0 rows): should perform 0 entitlement / resource / membership SELECTs and 0 DELETEs
        const emptyRetain = await captureSqlTelemetry(() =>
            inTx((tx) => retainEntitledTeamCredentialRecipientMaterialInTx(tx, { resourceId: resource.id })),
        );
        expect(countTableVerb(emptyRetain.summary!, 'SELECT', 'TeamCredentialRecipientMaterial')).toBe(1);
        expect(countTableVerb(emptyRetain.summary!, 'SELECT', 'TeamCredentialResource')).toBe(0);
        expect(countTableVerb(emptyRetain.summary!, 'SELECT', 'TeamMembership')).toBe(0);
        expect(countTableVerb(emptyRetain.summary!, 'DELETE', 'TeamCredentialRecipientMaterial')).toBe(0);

        // 2. Batch upsert 10 pool member keys: should read pool once and credentials once (was 10 pool + 10 credential SELECTs!)
        const items = memberKeys.map(({ sourceMember, authenticationModeId, sourceMemberKey, sourceVersion }, i) => ({
            recipientAccountId: recipient.id,
            sourceMemberKey,
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null,
            expectedPublishedSourceVersion: null,
            sourceVersion,
            recipientMode: 'plain' as const,
            recipientContentPublicKeyFingerprint: null,
            stored: createTeamCredentialDirectMaterialStoredV1({
                recipientMode: 'plain',
                payload: {
                    v: 1 as const,
                    domain: 'happier.team-credential-direct-material' as const,
                    homeServerIdentityId: 'home',
                    teamId: team.id,
                    resourceId: resource.id,
                    resourceRevision: resource.revision,
                    recipientAccountId: recipient.id,
                    sourceMember,
                    sourceVersion,
                    material: {
                        kind: 'qualified_connected_account' as const,
                        credential: { v: 1 as const, values: { token: `secret-${i}` } },
                        configuration: null,
                        authenticationModeId,
                    },
                },
            }),
        }));

        const batchUpsert = await captureSqlTelemetry(() =>
            inTx((tx) =>
                upsertTeamCredentialRecipientMaterialsBatchInTx(tx, {
                    actorAccountId: custodian.id,
                    teamId: team.id,
                    resourceId: resource.id,
                    items,
                }),
            ),
        );
        expect(batchUpsert.result.ok).toBe(true);
        if (batchUpsert.result.ok) {
            expect(batchUpsert.result.results.every((r) => r.ok)).toBe(true);
        }
        // 1 pool snapshot read (which includes member credentials) + 1 batched identity lookup = <= 2 ServiceAccountToken SELECTs (was 10 pool + 20 credential SELECTs!)
        expect(countTableVerb(batchUpsert.summary!, 'SELECT', 'ConnectedServiceAuthGroup')).toBeLessThanOrEqual(1);
        expect(countTableVerb(batchUpsert.summary!, 'SELECT', 'ServiceAccountToken')).toBeLessThanOrEqual(2);
    });

    it('coalesces multi-Team invalidations in clearTeamCredentialBrokerPoolReferencesInTx into one batched publication', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const pool = await db.machinePool.create({
            data: {
                id: randomUUID(),
                accountId: custodian.id,
                name: storedPlainPrivateLabel('Shared Broker Pool'),
            },
        });
        const TEAM_COUNT = 6;
        const teamIds: string[] = [];
        for (let i = 0; i < TEAM_COUNT; i += 1) {
            const team = await db.team.create({
                data: {
                    name: `Pool Team ${i}`,
                    memberships: { create: { accountId: custodian.id, role: 'member' } },
                },
            });
            teamIds.push(team.id);
            await db.teamCredentialResource.create({
                data: {
                    id: `res-pool-${i}`,
                    teamId: team.id,
                    custodianAccountId: custodian.id,
                    displayName: 'Saved provider',
                    disclosureCeiling: 'brokered_only',
                    sessionUsePolicy: 'personal_allowed',
                    sourceBindingJson: JSON.stringify({
                        v: 1,
                        kind: 'provider_connection',
                        connectionId: `conn-pool-${i}`,
                        connectionSecurityFingerprint: `fp-pool-${i}`,
                        credentialSlotId: 'apiKey',
                    }),
                    brokerPoolId: pool.id,
                },
            });
        }

        const { summary } = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                await acquireTeamCredentialBrokerPoolAdmissionInTx(tx, {
                    custodianAccountId: custodian.id,
                    poolId: pool.id,
                });
                await clearTeamCredentialBrokerPoolReferencesInTx(tx, {
                    custodianAccountId: custodian.id,
                    poolId: pool.id,
                });
            }),
        );

        // Coalesced across all 6 teams: Account updated <= 2 times total (lock/admission + 1 coalesced seq bump; was 7 across 6 loops!)
        expect(countTableVerb(summary!, 'UPDATE', 'Account')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary!, 'SELECT', 'TeamMembership')).toBeLessThanOrEqual(4);

        const remaining = await db.teamCredentialResource.count({
            where: { custodianAccountId: custodian.id, brokerPoolId: pool.id },
        });
        expect(remaining).toBe(0);
    });
});
