import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    computeTeamCredentialConnectedAccountSourceVersionV1,
    computeTeamCredentialSourceMemberKeyV1,
    createTeamCredentialDirectMaterialStoredV1,
} from '@happier-dev/protocol/teams';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol';
import { ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { TEAM_BILLING_CHECKOUT_PATH, TEAM_SEATS_GET_ACTION_ID_V1 } from '@happier-dev/protocol/teams';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createServiceAccountTokenIdentityFields } from '@/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { registerAlwaysOnAddOnRoutes } from '@/app/billing/registerAlwaysOnAddOnRoutes';
import { configuredHomeMonitorWhere } from '@/app/workers/homeMonitorStorage';
import { registerTeamBillingRoutes } from '@/app/billing/registerTeamBillingRoutes';
import { initEncrypt } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { listTeamCredentialExternalApiKeysInTx } from './credentials/externalApiKey';
import { readTeamCredentialPreparationInTx } from './credentials/recipientMaterial';
import { registerTeamCredentialResourceRoutes } from './credentials/registerTeamCredentialResourceRoutes';
import { completeDirectoryProjection } from './directory/directoryProjectionRepository';
import { readTeamSummaryCountsInTx } from './teamSummaryCounts';

const TEST_CONTRIBUTION_CONTRACT_VERSION = 'artifact-example-1';
const TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION = computeCanonicalDomainSeparatedDigest(
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    [TEST_CONTRIBUTION_CONTRACT_VERSION],
);

describe('W17-D server teams, credentials, and billing scaling contracts (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'w17d-test-master-secret');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', 'true');
        vi.stubEnv('AUTH_REQUIRED_LOGIN_PROVIDERS', '');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w17d-scaling-',
            initAuth: true,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: 'true',
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
        await initEncrypt();
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
        vi.unstubAllEnvs();
    });

    it('Cut 1: completeDirectoryProjection avoids O(N^2) nested admission and skips unchanged group contributions', async () => {
        const memberCount = 18;
        const groupCount = 3;
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const members = await Promise.all(Array.from({ length: memberCount }, () =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
        ));
        const team = await db.team.create({
            data: {
                name: 'W17D Directory Scale Team',
                memberships: { create: { accountId: owner.id, role: 'owner' } },
            },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'team', sessionId: session.id, teamId: team.id, accessLevel: 'view', effectiveAt: new Date(), createdByAccountId: owner.id },
        });

        const firstRunId = `run-${randomUUID()}`;
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: 'workos_sso',
                displayName: 'WorkOS',
                enabled: true,
                config: { v: 1, kind: 'workos_sso' },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                externalReference: { v: 1 },
                settings: { v: 1 },
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: 'workos_directory',
                state: 'initializing',
                displayName: 'Okta Directory',
                externalSourceKey: `workos:${randomUUID()}`,
                bindingConfig: { v: 1, kind: 'workos_directory', workosDirectoryId: `dir_${randomUUID()}` },
                teamIdentityConnectionId: connection.id,
                activeReconcileRunId: firstRunId,
                activeReconcileStartedAt: new Date(),
            },
        });

        const groups = await Promise.all(Array.from({ length: groupCount }, (_, index) =>
            db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`Eng-${index}`) },
            }),
        ));
        for (let index = 0; index < groupCount; index++) {
            const extGroupId = `ext-group-${index}`;
            await db.teamDirectoryGroup.create({
                data: {
                    directorySourceId: source.id,
                    externalGroupId: extGroupId,
                    externalDisplayName: `Eng-${index}`,
                    state: 'active',
                    lastSeenReconcileRunId: firstRunId,
                },
            });
            await db.teamExternalGroupBinding.create({
                data: {
                    teamId: team.id,
                    teamGroupId: groups[index]!.id,
                    directorySourceId: source.id,
                    externalGroupId: extGroupId,
                    bindingMode: 'native_target',
                },
            });
        }
        for (let index = 0; index < memberCount; index++) {
            const extUserId = `ext-user-${index}`;
            await db.teamProvisionedIdentity.create({
                data: {
                    directorySourceId: source.id,
                    teamId: team.id,
                    externalUserId: extUserId,
                    state: 'active',
                    boundAccountId: members[index]!.id,
                    lastSeenReconcileRunId: firstRunId,
                },
            });
            for (let g = 0; g < groupCount; g++) {
                await db.teamDirectoryGroupMember.create({
                    data: {
                        directorySourceId: source.id,
                        externalGroupId: `ext-group-${g}`,
                        externalUserId: extUserId,
                        lastSeenReconcileRunId: firstRunId,
                    },
                });
            }
        }

        // Initial admission populates all 18 memberships and 54 group contributions.
        const initial = await completeDirectoryProjection({
            sourceId: source.id,
            reconcileRunId: firstRunId,
            observedManualSyncRequestedAt: null,
        });
        expect(initial).toEqual({ applied: true });
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(memberCount + 1);
        expect(await db.teamGroupMembershipExternalContribution.count({
            where: { binding: { directorySourceId: source.id } },
        })).toBe(memberCount * groupCount);

        // Steady-state full sync (zero real changes) must avoid O(N^2) nested admission & unchanged group writes.
        const secondRunId = `run-${randomUUID()}`;
        await db.teamDirectorySource.update({
            where: { id: source.id },
            data: { state: 'initializing', activeReconcileRunId: secondRunId, activeReconcileStartedAt: new Date() },
        });
        await db.teamProvisionedIdentity.updateMany({
            where: { directorySourceId: source.id },
            data: { lastSeenReconcileRunId: secondRunId },
        });
        await db.teamDirectoryGroup.updateMany({
            where: { directorySourceId: source.id },
            data: { lastSeenReconcileRunId: secondRunId },
        });
        await db.teamDirectoryGroupMember.updateMany({
            where: { directorySourceId: source.id },
            data: { lastSeenReconcileRunId: secondRunId },
        });

        const steady = await captureSqlTelemetry(() => completeDirectoryProjection({
            sourceId: source.id,
            reconcileRunId: secondRunId,
            observedManualSyncRequestedAt: null,
        }));
        expect(steady.result).toEqual({ applied: true });
        console.info('W17D_CUT1_STEADY_SQLITE', {
            members: memberCount,
            groups: groupCount,
            ormCount: steady.summary!.ormCount,
            sqlCount: steady.summary!.sqlCount,
            txCount: steady.summary!.txCount,
        });
        expect(steady.summary!.ormCount).toBeLessThanOrEqual(160);

        // Real delta: remove 1 member from group 0 and add 1 new member to group 0; verify transitions still apply.
        const newcomer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const thirdRunId = `run-${randomUUID()}`;
        await db.teamDirectorySource.update({
            where: { id: source.id },
            data: { state: 'initializing', activeReconcileRunId: thirdRunId, activeReconcileStartedAt: new Date() },
        });
        await db.teamProvisionedIdentity.updateMany({
            where: { directorySourceId: source.id },
            data: { lastSeenReconcileRunId: thirdRunId },
        });
        await db.teamProvisionedIdentity.create({
            data: {
                directorySourceId: source.id,
                teamId: team.id,
                externalUserId: 'ext-user-new',
                state: 'active',
                boundAccountId: newcomer.id,
                lastSeenReconcileRunId: thirdRunId,
            },
        });
        await db.teamDirectoryGroup.updateMany({
            where: { directorySourceId: source.id },
            data: { lastSeenReconcileRunId: thirdRunId },
        });
        await db.teamDirectoryGroupMember.updateMany({
            where: {
                directorySourceId: source.id,
                NOT: { externalGroupId: 'ext-group-0', externalUserId: 'ext-user-0' },
            },
            data: { lastSeenReconcileRunId: thirdRunId },
        });
        await db.teamDirectoryGroupMember.create({
            data: {
                directorySourceId: source.id,
                externalGroupId: 'ext-group-0',
                externalUserId: 'ext-user-new',
                lastSeenReconcileRunId: thirdRunId,
            },
        });

        const delta = await completeDirectoryProjection({
            sourceId: source.id,
            reconcileRunId: thirdRunId,
            observedManualSyncRequestedAt: null,
        });
        expect(delta).toEqual({ applied: true });
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: newcomer.id } },
        })).not.toBeNull();
        expect(await db.teamGroupMembershipExternalContribution.count({
            where: { binding: { directorySourceId: source.id } },
        })).toBe(memberCount * groupCount);
    });

    it('Cut 2: PUT direct-material batches N recipients in O(1) reads + batched creates, and preparation stays bounded', async () => {
        const recipientCount = 20;
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const recipients = await Promise.all(Array.from({ length: recipientCount }, () =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
        ));
        const team = await db.team.create({
            data: {
                name: 'W17D Direct Material Team',
                memberships: {
                    create: [
                        { accountId: custodian.id, role: 'owner' },
                        ...recipients.map(recipient => ({ accountId: recipient.id, role: 'member' as const })),
                    ],
                },
            },
        });
        const service = { pluginId: 'example.cloud', localId: 'cloud' };
        const accountKey = `acct-${randomUUID()}`;
        const sourceAccount = { service, accountId: accountKey };
        const authenticationModeId = 'api-key';
        const written = await mutateQualifiedConnectedServiceCredential({
            accountId: custodian.id,
            ref: sourceAccount,
            authenticationModeId,
            expectedCredentialRevision: null,
            content: { t: 'plain', v: { v: 1, values: { token: 'shared-token' } } },
            metadata: { scopes: [] },
            directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
            contributionContractVersion: TEST_CONTRIBUTION_CONTRACT_VERSION,
        });
        if (written.status !== 'written') throw new Error(`Expected credential write, got ${written.status}`);
        const credentialRevision = written.credentialRevision;
        const credential = await db.serviceAccountToken.findFirstOrThrow({
            where: {
                accountId: custodian.id,
                ...createServiceAccountTokenIdentityFields({ ref: sourceAccount, authenticationModeId }),
            },
        });
        const source = {
            v: 1 as const,
            kind: 'connected_account' as const,
            target: { kind: 'account' as const, account: sourceAccount },
            credentialIncarnation: credential.id,
        };
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel('Shared GitHub Token'),
                sourceBindingJson: JSON.stringify(source),
                disclosureCeiling: 'direct_allowed',
                sessionUsePolicy: 'personal_allowed',
                allMembersDeliveryMode: 'direct',
            },
        });
        const sourceMember = { kind: 'connected_account' as const, service, connectedAccountId: accountKey };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceVersion = computeTeamCredentialConnectedAccountSourceVersionV1({
            sourceAccountId: accountKey,
            credentialIncarnation: credential.id,
            sourceMember,
            credentialRevision,
            configurationRevision: null,
            authenticationModeId,
            contributionContractVersion: TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION,
        });

        const app = createAuthenticatedTestApp();
        registerTeamCredentialResourceRoutes(app, process.env);
        await app.ready();
        try {
            const items = recipients.map(recipient => ({
                recipientAccountId: recipient.id,
                sourceMemberKey,
                sourceVersion,
                recipientMode: 'plain' as const,
                recipientContentPublicKeyFingerprint: null,
                stored: createTeamCredentialDirectMaterialStoredV1({
                    recipientMode: 'plain',
                    payload: {
                        v: 1 as const,
                        domain: 'happier.team-credential-direct-material' as const,
                        homeServerIdentityId: 'home-w17d',
                        teamId: team.id,
                        resourceId: resource.id,
                        resourceRevision: resource.revision,
                        recipientAccountId: recipient.id,
                        sourceMember,
                        sourceVersion,
                        material: {
                            kind: 'qualified_connected_account' as const,
                            credential: { v: 1 as const, values: { token: 'shared-token' } },
                            configuration: null,
                            authenticationModeId,
                        },
                    },
                }),
                expectedResourceRevision: resource.revision,
                expectedStoredSourceVersion: null,
                expectedPublishedSourceVersion: null,
            }));

            const upload = await captureSqlTelemetry(() => app.inject({
                method: 'PUT',
                url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                headers: { 'x-test-user-id': custodian.id },
                payload: { items },
            }));
            expect(upload.result.statusCode).toBe(200);
            const body = upload.result.json() as { results: Array<{ status: string; recipientAccountId: string }> };
            expect(body.results).toHaveLength(recipientCount);
            expect(body.results.every(entry => entry.status === 'stored')).toBe(true);
            console.info('W17D_CUT2_DIRECT_MATERIAL_SQLITE', {
                recipients: recipientCount,
                ormCount: upload.summary!.ormCount,
                sqlCount: upload.summary!.sqlCount,
                txCount: upload.summary!.txCount,
            });
            // Previously 1005 ORM ops (per-item locks/reads/writes); batched path stays O(1) reads
            // + batched creates (SQLite also runs 1 seq update per recipient in markAccountChanged).
            expect(upload.summary!.ormCount).toBeLessThanOrEqual(75);

            // Idempotent replay of exact same tuples produces stored with zero writes and stays bounded.
            const replayItems = items.map(item => ({
                ...item,
                expectedStoredSourceVersion: sourceVersion,
                expectedPublishedSourceVersion: sourceVersion,
            }));
            const replay = await captureSqlTelemetry(() => app.inject({
                method: 'PUT',
                url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                headers: { 'x-test-user-id': custodian.id },
                payload: { items: replayItems },
            }));
            expect(replay.result.statusCode).toBe(200);
            expect(replay.result.json().results.every((entry: { status: string }) => entry.status === 'stored')).toBe(true);
            expect(replay.summary!.ormCount).toBeLessThanOrEqual(55);

            // Preparation readiness check stays bounded and sees exactly 1 pending (the custodian, who is also in allMembers).
            const prep = await captureSqlTelemetry(() => inReadSnapshot(tx => readTeamCredentialPreparationInTx(tx, {
                actorAccountId: custodian.id,
                teamId: team.id,
                resourceId: resource.id,
            })));
            expect(prep.result).toEqual({
                ok: true,
                status: 'not_ready',
                reason: 'preparation_pending',
                counts: { pending: 1 },
            });
            expect(prep.summary!.ormCount).toBeLessThanOrEqual(15);
        } finally {
            await app.close();
        }
    });

    it('Cut 3: readTeamSummaryCountsInTx returns exact counts without archivedAt timestamp GROUP BY row explosion', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const suspended = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const teamA = await db.team.create({
            data: {
                name: 'W17D Counts A',
                memberships: {
                    create: [
                        { accountId: owner.id, role: 'owner', status: 'active' },
                        { accountId: suspended.id, role: 'member', status: 'suspended' },
                    ],
                },
            },
        });
        const teamB = await db.team.create({
            data: {
                name: 'W17D Counts B',
                memberships: { create: [{ accountId: owner.id, role: 'owner', status: 'active' }] },
            },
        });
        await db.teamGroup.createMany({
            data: [
                { teamId: teamA.id, name: storedPlainPrivateLabel('Active 1'), archivedAt: null },
                { teamId: teamA.id, name: storedPlainPrivateLabel('Active 2'), archivedAt: null },
                ...Array.from({ length: 20 }, (_, i) => ({
                    teamId: teamA.id,
                    name: storedPlainPrivateLabel(`Archived ${i}`),
                    archivedAt: new Date(Date.now() - (i + 1) * 60_000),
                })),
            ],
        });
        const future = new Date(Date.now() + 3_600_000);
        const past = new Date(Date.now() - 3_600_000);
        await db.teamInvitation.createMany({
            data: [
                { teamId: teamA.id, role: 'member', historyAccess: 'from_membership', createdByAccountId: owner.id, tokenHash: Buffer.from(randomUUID()), expiresAt: future },
                { teamId: teamA.id, role: 'member', historyAccess: 'from_membership', createdByAccountId: owner.id, tokenHash: Buffer.from(randomUUID()), expiresAt: past },
                { teamId: teamA.id, role: 'member', historyAccess: 'from_membership', createdByAccountId: owner.id, tokenHash: Buffer.from(randomUUID()), expiresAt: future, revokedAt: past },
                { teamId: teamA.id, role: 'member', historyAccess: 'from_membership', createdByAccountId: owner.id, tokenHash: Buffer.from(randomUUID()), expiresAt: future, acceptedAt: past },
            ],
        });

        const queryClient = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        const sqlQueries: string[] = [];
        onDbClientQuery(queryClient, event => sqlQueries.push(event.query));
        await queryClient.$connect();
        try {
            const counts = await queryClient.$transaction(tx => readTeamSummaryCountsInTx(tx as never, [teamA.id, teamB.id]));
            expect(counts.get(teamA.id)).toEqual({
                members: 2,
                suspendedMembers: 1,
                groups: 2,
                archivedGroups: 20,
                waitingInvitations: 1,
            });
            expect(counts.get(teamB.id)).toEqual({
                members: 1,
                suspendedMembers: 0,
                groups: 0,
                archivedGroups: 0,
                waitingInvitations: 0,
            });
            // Must never GROUP BY raw archivedAt timestamp on TeamGroup (which returns 1 row per archived group).
            expect(sqlQueries.some(q => q.includes('TeamGroup') && /GROUP BY[\s\S]*archivedAt/i.test(q))).toBe(false);
        } finally {
            await queryClient.$disconnect();
        }
    });

    it('Cut 4: listTeamCredentialExternalApiKeysInTx avoids N+1 auth qualification queries on a restricted Team', async () => {
        const keyCount = 14;
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const members = await Promise.all(Array.from({ length: keyCount }, () =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } }),
        ));
        const team = await db.team.create({
            data: {
                name: 'W17D Restricted Key Team',
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
                memberships: {
                    create: [
                        { accountId: owner.id, role: 'owner' },
                        ...members.map(member => ({ accountId: member.id, role: 'member' as const })),
                    ],
                },
            },
            include: { memberships: true },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: owner.id,
                displayName: storedPlainPrivateLabel('Broker Key Resource'),
                sourceBindingJson: JSON.stringify({
                    kind: 'provider_connection',
                    providerId: 'openai',
                    connectionId: 'conn-1',
                    connectionSecurityFingerprint: 'fp-1',
                    credentialSlotId: 'slot-1',
                }),
                disclosureCeiling: 'brokered_only',
                sessionUsePolicy: 'personal_allowed',
                allMembersDeliveryMode: 'brokered',
            },
        });
        const memberMemberships = team.memberships.filter(m => m.accountId !== owner.id);
        await db.teamCredentialExternalApiKey.createMany({
            data: memberMemberships.map((membership, index) => ({
                id: randomUUID(),
                resourceId: resource.id,
                teamMembershipId: membership.id,
                label: storedPlainPrivateLabel(`Key ${index}`),
                displayPrefix: `hapek_v1_${String(index).padStart(8, '0')}`,
                secretDigest: randomUUID(),
                ...(index % 2 === 0
                    ? { authenticationEvidence: { v: 1, evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] } }
                    : {}),
            })),
        });

        const listed = await captureSqlTelemetry(() => inReadSnapshot(tx => listTeamCredentialExternalApiKeysInTx(tx, {
            actorAccountId: owner.id,
            resourceId: resource.id,
            authentication: {
                authenticationAuthority: 'present_user',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
        })));
        expect(listed.result.ok).toBe(true);
        if (!listed.result.ok) throw new Error('expected ok');
        expect(listed.result.keys).toHaveLength(keyCount);
        const satisfiedCount = listed.result.keys.filter(k => k.authenticationStatus === 'satisfied').length;
        const requiredCount = listed.result.keys.filter(k => k.authenticationStatus === 'authentication_required').length;
        expect(satisfiedCount).toBe(keyCount / 2);
        expect(requiredCount).toBe(keyCount / 2);
        console.info('W17D_CUT4_EXTERNAL_KEYS_SQLITE', {
            keys: keyCount,
            ormCount: listed.summary!.ormCount,
            sqlCount: listed.summary!.sqlCount,
        });
        // Previously ~6 * 14 = 84+ ORM ops; shared capture keeps this constant O(1).
        expect(listed.summary!.ormCount).toBeLessThanOrEqual(24);
    });

    it('Cut 5: team billing avoids duplicate Team reads and Always-On refusal counts occupancy once', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({
            data: {
                name: 'W17D Billing Team',
                memberships: { create: { accountId: owner.id, role: 'owner' } },
            },
        });
        const productId = '34c6bbff-168b-45a7-a383-d9a54ea1cdad';
        const env = {
            ...process.env,
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_PLANS__ENABLED: '1',
            POLAR_ACCESS_TOKEN: 'polar_oat_w17d_test',
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1,
                graceDays: 90,
                plans: [{
                    id: 'plus',
                    name: 'Plus',
                    limits: {
                        sessionRetentionDays: 365,
                        subagentRetentionDays: 30,
                        toolOutputRetentionDays: null,
                        pinnedSessions: 4,
                        artifactStorageBytes: null,
                    },
                    prices: [{ interval: 'month', amountMinor: 1000, currency: 'usd', polarProductId: '11111111-1111-4111-8111-111111111111' }],
                }],
                supporter: null,
                alwaysOn: {
                    planId: 'plus',
                    managedServers: { polarProductId: '22222222-2222-4222-8222-222222222222', amountMinor: 500 },
                    serverMonitors: { polarProductId: '33333333-3333-4333-8333-333333333333', amountMinor: 500 },
                },
                teams: {
                    freeSeats: 3,
                    limitsFromPlanId: 'plus',
                    polarProductId: productId,
                    seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }],
                },
            }),
        };

        const app = createAuthenticatedTestApp();
        registerTeamBillingRoutes(app, {
            env,
            canVerifyCheckout: true,
            polar: {
                listSubscriptionsForTeam: vi.fn(async () => []),
                changeTeamSubscriptionUnits: vi.fn(async () => ({ units: 1 })),
                prepareTeamCustomer: vi.fn(async () => 'ready' as const),
                createTeamCheckout: vi.fn(async () => ({ url: 'https://polar.sh/checkout/w17d' })),
                createTeamCustomerSession: vi.fn(),
                revokeSubscription: vi.fn(),
                cancelSubscriptionAtPeriodEnd: vi.fn(),
                resumeSubscription: vi.fn(),
            },
        });
        registerAlwaysOnAddOnRoutes(app, {
            env,
            polar: {
                listSubscriptionsForRef: vi.fn(async () => [{
                    id: 'sub-always-on-1',
                    product_id: '33333333-3333-4333-8333-333333333333',
                    status: 'active',
                    units: 2,
                    current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
                    metadata: { reference_id: owner.id },
                }]),
                createCheckout: vi.fn(async () => ({ url: 'https://polar.sh/checkout/addon' })),
                revokeSubscription: vi.fn(async () => undefined),
                changeSubscriptionUnits: vi.fn(async () => ({ units: 1 })),
            } as unknown as Parameters<typeof registerAlwaysOnAddOnRoutes>[1]['polar'],
        });
        await app.ready();
        try {
            const seatsRead = await captureSqlTelemetry(() => app.inject({
                method: 'POST',
                url: homeDomainActionPathForMethod(TEAM_SEATS_GET_ACTION_ID_V1, 'POST'),
                headers: { 'x-test-user-id': owner.id },
                payload: { v: 1, teamId: team.id },
            }));
            expect(seatsRead.result.statusCode).toBe(200);
            const teamSelectsInSeats = (seatsRead.summary!.sqlFingerprints ?? [])
                .filter(f => f.verb === 'SELECT' && f.table === 'Team')
                .reduce((sum, f) => sum + f.count, 0);
            expect(teamSelectsInSeats).toBe(1);

            const checkout = await captureSqlTelemetry(() => app.inject({
                method: 'POST',
                url: TEAM_BILLING_CHECKOUT_PATH.replace(':teamId', team.id),
                headers: { 'x-test-user-id': owner.id },
            }));
            expect(checkout.result.statusCode).toBe(200);
            const teamSelectsInCheckout = (checkout.summary!.sqlFingerprints ?? [])
                .filter(f => f.verb === 'SELECT' && f.table === 'Team')
                .reduce((sum, f) => sum + f.count, 0);
            expect(teamSelectsInCheckout).toBe(1);

            await db.account.update({
                where: { id: owner.id },
                data: {
                    plan: 'plus',
                    planSource: 'polar',
                    planEndsAt: new Date(Date.now() + 86_400_000),
                },
            });
            // Create 2 active monitors so decreasing to 0 fails on the active-count check cleanly.
            const automation = await db.automation.create({
                data: {
                    accountId: owner.id,
                    name: 'Monitor 1',
                    enabled: true,
                    targetType: 'new_session',
                    templateCiphertext: '{}',
                },
            });
            await db.automationTrigger.createMany({
                data: [
                    {
                        automationId: automation.id,
                        kind: configuredHomeMonitorWhere.kind,
                        enabled: true,
                        eventPluginId: configuredHomeMonitorWhere.eventPluginId,
                        eventLocalId: configuredHomeMonitorWhere.eventLocalId,
                        sourceSelectorId: 'monitor-1',
                        sourceContractVersion: 1,
                        observationTransport: 'checkpointedPull',
                        definitionEnvelope: '{}',
                    },
                    {
                        automationId: automation.id,
                        kind: configuredHomeMonitorWhere.kind,
                        enabled: true,
                        eventPluginId: configuredHomeMonitorWhere.eventPluginId,
                        eventLocalId: configuredHomeMonitorWhere.eventLocalId,
                        sourceSelectorId: 'monitor-2',
                        sourceContractVersion: 1,
                        observationTransport: 'checkpointedPull',
                        definitionEnvelope: '{}',
                    },
                ],
            });
            const decrease = await captureSqlTelemetry(() => app.inject({
                method: 'POST',
                url: homeDomainActionPathForMethod(ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, 'POST'),
                headers: { 'x-test-user-id': owner.id },
                payload: { addOn: 'serverMonitors', units: 0 },
            }));
            console.log('W17D_CUT5_BILLING_SQLITE', {
                teamSelectsInSeats,
                teamSelectsInCheckout,
                decreaseStatus: decrease.result.statusCode,
                decreaseTxCount: decrease.summary!.txCount,
                decreaseOrmCount: decrease.summary!.ormCount,
                decreaseSqlCount: decrease.summary!.sqlCount,
            });
            expect(decrease.result.statusCode).toBe(409);
            expect(decrease.result.json()).toMatchObject({ error: 'server_monitor_limit', current: 2 });
            // Preflight precedes the provider read. Admission checks occupancy under the capacity lock.
            expect(decrease.summary!.txCount).toBe(2);
            const occupancyQueries = (decrease.summary!.sqlFingerprints ?? [])
                .filter(f => f.verb === 'SELECT' && f.table === 'AutomationTrigger')
                .reduce((sum, f) => sum + f.count, 0);
            expect(occupancyQueries).toBe(1);
        } finally {
            await app.close();
        }
    });
});
