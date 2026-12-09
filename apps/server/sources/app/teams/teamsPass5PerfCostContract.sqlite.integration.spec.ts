import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import { serializePrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    plainPrivateLabel,
    prepareE2eePrivateLabelForAccount,
    storedPlainPrivateLabel,
} from '@/testkit/privateLabelFixture';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createTeamCredentialResourceInTx } from './credentials/resourceCreate';
import { setTeamPolicyInTx } from './policy';
import { repairTeamLabelEnvelopesInTx } from './labelEnvelopes';
import { createTeamWorkosConnection } from './identity/teamWorkosAdministration';
import {
    createIdentityProviderInstanceInTx,
    setIdentityProviderInstanceEnabledInTx,
} from '@/app/auth/providers/managed/identityProviderInstanceLifecycle';
import { createTeamIdentityConnectionInTx } from './identity/teamIdentityConnectionLifecycle';

const TEST_AUTHENTICATION = {
    env: process.env,
    authenticationAuthority: 'present_user',
    authenticationEvidence: [],
} as const;

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

async function createE2eeAccount() {
    const signing = tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();
    return db.account.create({
        data: {
            encryptionMode: 'e2ee',
            publicKey: Buffer.from(signing.publicKey).toString('hex'),
            contentPublicKey: new Uint8Array(content.publicKey),
            contentPublicKeySig: signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey: content.publicKey,
            }),
        },
    });
}

describe('Teams Pass 5 SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-teams-pass5-cost-',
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
        await db.teamCredentialActivityEvent.deleteMany();
        await db.teamCredentialUsageLimit.deleteMany();
        await db.teamCredentialMemberGrant.deleteMany();
        await db.teamCredentialGroupGrant.deleteMany();
        await db.teamCredentialResource.deleteMany();
        await db.teamIdentityConnection.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await db.machineGrant.deleteMany();
        await db.machinePoolMember.deleteMany();
        await db.machinePool.deleteMany();
        await db.machine.deleteMany();
        await db.teamGroupMembership.deleteMany();
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches usage-limit subject validation in createTeamCredentialResourceInTx (O(1) vs O(L) queries)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const team = await db.team.create({ data: { name: 'Limits Scale Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });

        const GROUP_COUNT = 12;
        const MEMBER_COUNT = 12;
        const groupIds: string[] = [];
        for (let i = 0; i < GROUP_COUNT; i++) {
            const g = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`Group ${i}`) },
            });
            groupIds.push(g.id);
        }
        const memberAccountIds: string[] = [];
        for (let i = 0; i < MEMBER_COUNT; i++) {
            const acc = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: acc.id, role: 'member' } });
            memberAccountIds.push(acc.id);
        }

        const source = TeamCredentialSourceBindingV1Schema.parse({
            v: 1,
            kind: 'provider_connection',
            connectionId: 'limits-scale-source',
            connectionSecurityFingerprint: 'connection-security:v1:limits-scale',
            credentialSlotId: 'apiKey',
        });

        const usageLimits = [
            ...groupIds.map((groupId) => ({
                subjectKind: 'team_group' as const,
                subjectId: groupId,
                period: 'month' as const,
                metric: 'inference_requests' as const,
                maximum: '100',
                enabled: true,
            })),
            ...memberAccountIds.map((accountId) => ({
                subjectKind: 'team_member' as const,
                subjectId: accountId,
                period: 'month' as const,
                metric: 'inference_requests' as const,
                maximum: '50',
                enabled: true,
            })),
        ];

        const brokerMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                metadata: '{}',
                active: true,
                operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });

        const resourceId = randomUUID();
        const telemetry = await captureSqlTelemetry(async () =>
            inTx((tx) =>
                createTeamCredentialResourceInTx(tx, {
                    actorAccountId: owner.id,
                    authentication: TEST_AUTHENTICATION,
                    teamId: team.id,
                    resourceId,
                    displayName: plainPrivateLabel('Batched Limits Resource'),
                    deliveryPolicy: { preferredAllowedModes: ['brokered'] },
                    source,
                    sessionUsePolicy: 'personal_allowed',
                    brokerPlacement: { kind: 'machine', machineId: brokerMachine.id },
                    requestPolicy: null,
                    allMembersAllowedRoutes: ['brokered'],
                    groupGrants: [],
                    memberGrants: [],
                    usageLimits,
                }),
            ),
        );

        expect(telemetry.result).toEqual({ ok: true, resourceId, revision: 0 });
        expect(telemetry.summary).not.toBeNull();
        const selectTeamGroup = countTableVerb(telemetry.summary!, 'SELECT', 'TeamGroup');
        const selectTeamMembership = countTableVerb(telemetry.summary!, 'SELECT', 'TeamMembership');
        // Cost contract: 24 limits (12 group + 12 member) batch into 1 TeamGroup read (was 12) and O(1) TeamMembership reads (was 20).
        expect(selectTeamGroup).toBeLessThanOrEqual(2);
        expect(selectTeamMembership).toBeLessThanOrEqual(9);

        const persistedLimits = await db.teamCredentialUsageLimit.count({ where: { resourceId } });
        expect(persistedLimits).toBe(GROUP_COUNT + MEMBER_COUNT);
    });

    it('batches managed group placement checks in setTeamPolicyInTx (O(1) vs O(G) queries)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const member = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const team = await db.team.create({ data: { name: 'Policy Placement Team' } });
        const ownerMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: 'owner' },
        });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: 'member' },
        });

        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, metadata: '{}', active: true },
        });
        await db.machineGrant.create({
            data: {
                machineId: machine.id,
                principalKind: 'team',
                teamId: team.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const GROUP_COUNT = 12;
        const groupDefaults: Record<string, { placement: { kind: 'machine'; target: { serverId: string; machineId: string } } }> = {};
        for (let i = 0; i < GROUP_COUNT; i++) {
            const g = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`Placement Group ${i}`) },
            });
            await db.teamGroupMembership.createMany({
                data: [
                    { teamId: team.id, teamGroupId: g.id, teamMembershipId: ownerMembership.id },
                    { teamId: team.id, teamGroupId: g.id, teamMembershipId: memberMembership.id },
                ],
            });
            groupDefaults[g.id] = { placement: { kind: 'machine', target: { serverId: 'home-test', machineId: machine.id } } };
        }

        const telemetry = await captureSqlTelemetry(async () =>
            inTx((tx) =>
                setTeamPolicyInTx(tx, {
                    teamId: team.id,
                    actorAccountId: owner.id,
                    authentication: TEST_AUTHENTICATION,
                    managedDefaults: {
                        team: { placement: { kind: 'machine', target: { serverId: 'home-test', machineId: machine.id } } },
                        groups: groupDefaults,
                    },
                }),
            ),
        );

        expect(telemetry.result.ok).toBe(true);
        expect(telemetry.summary).not.toBeNull();
        const selectGroupMemberships = countTableVerb(telemetry.summary!, 'SELECT', 'TeamGroupMembership');
        const selectMachines = countTableVerb(telemetry.summary!, 'SELECT', 'Machine');
        // Cost contract: 12 changed groups + 1 team placement resolve in O(1) TeamGroupMembership queries (3 vs RED 14) and O(1) Machine queries.
        expect(selectGroupMemberships).toBeLessThanOrEqual(3);
        expect(selectMachines).toBeLessThanOrEqual(2);

        // Behavioral contract: an inaccessible machine for any group member still fails closed.
        const privateMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, metadata: '{}', active: true },
        });
        const firstGroupId = Object.keys(groupDefaults)[0]!;
        const refused = await inTx((tx) =>
            setTeamPolicyInTx(tx, {
                teamId: team.id,
                actorAccountId: owner.id,
                authentication: TEST_AUTHENTICATION,
                managedDefaults: {
                    team: { placement: { kind: 'machine', target: { serverId: 'home-test', machineId: machine.id } } },
                    groups: {
                        ...groupDefaults,
                        [firstGroupId]: { placement: { kind: 'machine', target: { serverId: 'home-test', machineId: privateMachine.id } } },
                    },
                },
            }),
        );
        expect(refused).toEqual({ ok: false, error: 'managed_default_machine_not_member_usable' });
    });

    it('reads Team publication audience once across N repaired MachinePool labels in repairTeamLabelEnvelopesInTx', async () => {
        const owner = await createE2eeAccount();
        const newcomer = await createE2eeAccount();
        const team = await db.team.create({ data: { name: 'Pool Label Repair Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: newcomer.id, role: 'member' },
            ],
        });

        const POOL_COUNT = 12;
        const labels: Array<{
            binding: { entity: 'machine_pool'; field: 'name'; id: string };
            label: Awaited<ReturnType<typeof prepareE2eePrivateLabelForAccount>>;
        }> = [];
        for (let i = 0; i < POOL_COUNT; i++) {
            const poolId = randomUUID();
            const fullLabel = await prepareE2eePrivateLabelForAccount(
                owner.id,
                { entity: 'machine_pool', field: 'name', id: poolId },
                `Pool ${i}`,
                { accountIds: [newcomer.id] },
            );
            const missingNewcomer = serializePrivateLabelStoredV1({
                ...fullLabel,
                recipients: fullLabel.recipients.filter((r) => r.accountId === owner.id),
            });
            await db.machinePool.create({
                data: { id: poolId, accountId: owner.id, teamId: team.id, name: missingNewcomer },
            });
            labels.push({
                binding: { entity: 'machine_pool', field: 'name', id: poolId },
                label: fullLabel,
            });
        }

        const telemetry = await captureSqlTelemetry(async () =>
            inTx((tx) =>
                repairTeamLabelEnvelopesInTx(
                    tx,
                    owner.id,
                    { teamId: team.id, labels },
                    TEST_AUTHENTICATION,
                ),
            ),
        );

        expect(telemetry.result).toBe('ready');
        expect(telemetry.summary).not.toBeNull();
        const selectTeamMembership = countTableVerb(telemetry.summary!, 'SELECT', 'TeamMembership');
        // Cost contract: repairing 12 pools must not re-read TeamMembership 12 times for pool publication audience.
        expect(selectTeamMembership).toBeLessThanOrEqual(7);

        // Behavioral contract: AccountChange emitted for all 12 pools for both owner and newcomer.
        const poolChanges = await db.accountChange.findMany({
            where: { kind: 'machinePool' },
            select: { accountId: true, entityId: true },
        });
        expect(poolChanges.length).toBe(POOL_COUNT * 2);
    });

    it('batches AccountIdentity namespace-activation checks in createTeamWorkosConnection (O(1) vs O(N) queries)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const team = await db.team.create({ data: { name: 'WorkOS Draft Scan Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });

        const ACTIVATED_COUNT = 12;
        let expectedDraftConnectionId = '';
        await inTx(async (tx) => {
            for (let i = 0; i <= ACTIVATED_COUNT; i++) {
                const createdProvider = await createIdentityProviderInstanceInTx(tx, {
                    env: process.env,
                    owner: { kind: 'team', teamId: team.id },
                    kind: 'workos_sso',
                    displayName: `WorkOS SSO ${i}`,
                    config: { v: 1, kind: 'workos_sso' },
                    secrets: null,
                    createdByAccountId: owner.id,
                });
                if (createdProvider.status !== 'created') throw new Error('Failed to create provider');
                await setIdentityProviderInstanceEnabledInTx(tx, {
                    id: createdProvider.instance.id,
                    owner: { kind: 'team', teamId: team.id },
                    expectedRevision: createdProvider.instance.revision,
                    expectedSecurityRevision: createdProvider.instance.securityRevision,
                    enabled: true,
                });
                const createdConn = await createTeamIdentityConnectionInTx(tx, {
                    teamId: team.id,
                    providerInstanceId: createdProvider.instance.id,
                    externalReference: {
                        v: 1,
                        kind: 'workos_sso',
                        organizationId: null,
                        connectionId: null,
                    },
                    settings: { v: 1, kind: 'workos_sso' },
                    createdByAccountId: owner.id,
                });
                if (createdConn.status !== 'created') throw new Error('Failed to create connection');

                if (i < ACTIVATED_COUNT) {
                    const user = await tx.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
                    await tx.accountIdentity.create({
                        data: {
                            accountId: user.id,
                            provider: createdProvider.instance.id,
                            providerUserId: `workos-user-${i}`,
                        },
                    });
                } else {
                    expectedDraftConnectionId = createdConn.connection.id;
                }
            }
        });

        const telemetry = await captureSqlTelemetry(async () =>
            createTeamWorkosConnection(
                {
                    v: 1,
                    teamId: team.id,
                    actorAccountId: owner.id,
                    authenticationAuthority: 'present_user',
                    authenticationEvidence: [],
                    env: process.env,
                },
                {
                    resolvePlatform: () => ({
                        available: true as const,
                        clientId: 'client_test_dummy',
                        client: {} as never,
                        runtimeFingerprint: 'workos-platform:v1:test',
                    }),
                },
            ),
        );

        expect(telemetry.result.ok).toBe(true);
        if (telemetry.result.ok) {
            expect(telemetry.result.value.id).toBe(expectedDraftConnectionId);
        }
        expect(telemetry.summary).not.toBeNull();
        const selectAccountIdentity = countTableVerb(telemetry.summary!, 'SELECT', 'AccountIdentity');
        // Cost contract: 13 un-enabled WorkOS connections check AccountIdentity in 1 batched query (not 13).
        expect(selectAccountIdentity).toBeLessThanOrEqual(2);
    });
});
