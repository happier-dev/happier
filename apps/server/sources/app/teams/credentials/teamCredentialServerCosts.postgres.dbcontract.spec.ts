import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Fastify } from '@/app/api/types';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { authorizeTeamCredentialUsageSubjectInTx } from './resourceUsageSubject';
import { readTeamCredentialBrokerReadiness } from './brokerReadiness';
import { projectTeamCredentialUsageLimitsInTx } from './teamCredentialUsageLimits';
import { recordTeamCredentialAdmissionUsageEventInTx } from '@/app/usage/usageWriteService';

const statements = vi.hoisted(() => [] as string[]);

vi.mock('@/storage/prismaClientConstruction', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prismaClientConstruction')>();
    return {
        ...actual,
        createDefaultPrismaClient: (...[url, provider, options]: Parameters<typeof actual.createDefaultPrismaClient>) =>
            actual.createDefaultPrismaClient(url, provider, {
                ...options,
                onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
            }),
    };
});

function readsFrom(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*SELECT\\b[\\s\\S]*\\bFROM\\s+"(?:public"\\.)?"?${table}"`, 'i').test(sql));
}

function insertsInto(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*INSERT\\s+INTO\\s+"(?:public"\\.)?"?${table}"`, 'i').test(sql));
}

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Team credential server read and admission costs (PostgreSQL)', () => {
    let adminId: string;
    let custodianId: string;
    let memberAccountId: string;
    let teamId: string;
    let membershipId: string;
    const machineIds: string[] = [];
    const resourceIds: string[] = [];
    const groupIds: string[] = [];

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
        const [admin, custodian, memberAccount, team] = await Promise.all([
            db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } }),
            db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } }),
            db.team.create({ data: { name: `Cost Team ${randomUUID()}` } }),
        ]);
        adminId = admin.id;
        custodianId = custodian.id;
        memberAccountId = memberAccount.id;
        teamId = team.id;

        await db.teamMembership.create({ data: { teamId, accountId: custodianId, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId, accountId: memberAccountId, role: 'member' } });
        membershipId = membership.id;

        for (let i = 0; i < 6; i++) {
            const group = await db.teamGroup.create({ data: { teamId, name: `Group ${i}` } });
            groupIds.push(group.id);
        }

        for (let i = 0; i < 10; i++) {
            const machineId = randomUUID();
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: custodianId,
                    metadata: '{}',
                    active: true,
                    operationProtocolCapabilities: {
                        providerBrokerIngress: { protocolVersions: [1] },
                        irohMachineEndpoint: { protocolVersions: [1], endpointId: `${i}`.padStart(64, 'a') },
                    },
                    operationProtocolCapabilitiesRevision: 1,
                },
            });
            machineIds.push(machineId);
            const resource = await db.teamCredentialResource.create({
                data: {
                    teamId,
                    custodianAccountId: custodianId,
                    displayName: `Brokered ${i}`,
                    enabled: true,
                    disclosureCeiling: 'brokered_only',
                    sessionUsePolicy: 'personal_allowed',
                    brokerMachineId: machineId,
                    allMembersDeliveryMode: '["brokered"]',
                    sourceBindingJson: JSON.stringify({
                        v: 1,
                        kind: 'provider_connection',
                        connectionId: `conn-${i}`,
                        connectionSecurityFingerprint: `connection-security:v1:conn-${i}`,
                        credentialSlotId: 'apiKey',
                    }),
                    groupGrants: { create: { teamGroupId: groupIds[i % groupIds.length]!, deliveryMode: '["brokered"]' } },
                    memberGrants: { create: { teamMembershipId: membershipId, deliveryMode: '["brokered"]' } },
                },
            });
            resourceIds.push(resource.id);
        }
    });

    afterAll(async () => {
        if (teamId) await db.team.delete({ where: { id: teamId } }).catch(() => {});
        if (machineIds.length > 0) await db.machine.deleteMany({ where: { id: { in: machineIds } } }).catch(() => {});
        await db.account.deleteMany({ where: { id: { in: [adminId, custodianId, memberAccountId].filter(Boolean) } } }).catch(() => {});
        await shutdownDbClient();
    });

    it('checks Home-level directUsePossible without scanning TeamCredentialGroupGrant or TeamCredentialMemberGrant tables', async () => {
        statements.length = 0;
        const result = await inReadSnapshot(tx => authorizeTeamCredentialUsageSubjectInTx(tx, adminId, {
            subject: { kind: 'home' },
            window: '7d',
        }, { authenticationAuthority: 'present_user', authenticationEvidence: [] }));
        expect(result).toMatchObject({ ok: true, resourceIds: null, directUsePossible: false });
        // Bounded existence checks only (LIMIT 1), never full-table scans of all resources or grants.
        for (const table of ['TeamCredentialResource', 'TeamCredentialGroupGrant', 'TeamCredentialMemberGrant']) {
            for (const sql of readsFrom(table)) {
                expect(sql, `${table} query must be bounded with LIMIT`).toMatch(/\bLIMIT\b/i);
            }
        }

        // Real-change control: adding a single direct grant flips directUsePossible to true.
        const directResource = await db.teamCredentialResource.create({
            data: {
                teamId,
                custodianAccountId: custodianId,
                displayName: 'Direct Resource',
                enabled: true,
                disclosureCeiling: 'direct_allowed',
                sessionUsePolicy: 'personal_allowed',
                brokerMachineId: machineIds[0]!,
                allMembersDeliveryMode: '["brokered","direct"]',
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: 'provider_connection',
                    connectionId: 'conn-direct',
                    connectionSecurityFingerprint: 'connection-security:v1:conn-direct',
                    credentialSlotId: 'apiKey',
                }),
            },
        });
        try {
            const updated = await inReadSnapshot(tx => authorizeTeamCredentialUsageSubjectInTx(tx, adminId, {
                subject: { kind: 'home' },
                window: '7d',
            }, { authenticationAuthority: 'present_user', authenticationEvidence: [] }));
            expect(updated).toMatchObject({ ok: true, resourceIds: null, directUsePossible: true });
        } finally {
            await db.teamCredentialResource.delete({ where: { id: directResource.id } });
        }
    });

    it('reads all distinct broker Machines in one batch query in readTeamCredentialBrokerReadiness', async () => {
        const resources = resourceIds.map((id, i) => ({
            id,
            custodianAccountId: custodianId,
            brokerMachineId: machineIds[i]!,
            brokerPoolId: null,
        }));
        const presence = new Map([[custodianId, {
            state: 'known' as const,
            machineIds: new Set(machineIds),
        }]]);
        statements.length = 0;
        const readiness = await readTeamCredentialBrokerReadiness({} as Fastify, resources, presence);
        expect(readiness.unavailable.size).toBe(0);
        expect(readiness.candidateMachineIds.size).toBe(10);
        expect(readsFrom('Machine').length, `Machine SELECTs: ${readsFrom('Machine').length}`).toBe(1);
    });

    it('skips unused TeamCredentialResource and TeamGroupMembership queries in projectTeamCredentialUsageLimitsInTx', async () => {
        const limit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resourceIds[0]!,
                subjectKind: 'team_group',
                subjectId: groupIds[0]!,
                metric: 'inference_requests',
                period: 'day',
                maximum: '100',
                enabled: true,
            },
        });
        try {
            statements.length = 0;
            const evaluation = await inReadSnapshot(tx => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resourceIds[0]!,
                actorAccountId: adminId,
                limits: [{
                    id: limit.id,
                    resourceId: limit.resourceId,
                    subjectKind: 'team_group',
                    subjectId: limit.subjectId,
                    metric: 'inference_requests',
                    period: 'day',
                    maximum: Number(limit.maximum),
                    enabled: limit.enabled,
                    createdAt: limit.createdAt,
                }],
            }));
            expect(evaluation.ok).toBe(true);
            expect(readsFrom('TeamCredentialResource').length).toBe(0);
            expect(readsFrom('TeamGroupMembership').length).toBe(0);
        } finally {
            await db.teamCredentialUsageLimit.delete({ where: { id: limit.id } });
        }
    });

    it('batches team group attribution inserts into one INSERT in recordTeamCredentialAdmissionUsageEventInTx', async () => {
        statements.length = 0;
        const result = await inTx(tx => recordTeamCredentialAdmissionUsageEventInTx(tx, {
            accountId: memberAccountId,
            sessionId: null,
            turnId: null,
            observedAt: new Date(),
            externalKey: `admission-cost-${randomUUID()}`,
            modelId: 'gpt-5',
            authority: {
                kind: 'teamCredentialAdmission',
                requestingAccountId: memberAccountId,
                resourceId: resourceIds[0]!,
                externalApiKeyId: null,
                sourceCredentialId: null,
                workerMachineId: machineIds[0]!,
                brokerMachineId: machineIds[0]!,
                deliveryMode: 'brokered',
                executionRunId: null,
                groupIds,
            },
        }));
        expect(result.created).toBe(true);
        expect(insertsInto('UsageEventTeamCredentialGroupAttribution').length).toBe(1);
    });
});
