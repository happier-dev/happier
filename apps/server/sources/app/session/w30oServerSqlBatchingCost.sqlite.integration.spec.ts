import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { deleteOwnedSession } from './delete/deleteOwnedSession';
import { readSessionManagedSubtreeSessionIdsInTx } from './follow/sessionManagerSubtree';
import { mutateSessionDraft } from '@/app/account/sessionDrafts/sessionDraftService';
import { listTeamCredentialUsageLimitsInTx } from '@/app/teams/credentials/resourceLimits';
import { updateTeamCredentialResourceInTx } from '@/app/teams/credentials/resourceUpdate';
import { setTeamCredentialAudienceInTx, validateTeamCredentialAudienceDraftInTx } from '@/app/teams/credentials/resourceAudience';
import { recordVerifiedPolarOrdersInTx, recordVerifiedPolarTeamOrders } from '@/app/billing/revenueLedger';
import { applyVerifiedMachineRegistrationReplacement } from '@/app/machines/applyVerifiedMachineRegistrationReplacement';
import type { PolarOrder } from '@/app/billing/polarClient';

const TEAM_AUTH = {
    env: process.env,
    authenticationAuthority: 'present_user',
    authenticationEvidence: [],
} as const;

const MUTATION_ID = '00000000-0000-4000-8000-000000000001';

function makePlainSessionDraftContent(sessionId: string, text: string) {
    return {
        t: 'plain' as const,
        v: {
            v: 1 as const,
            address: { kind: 'session' as const, sessionId },
            document: {
                v: 1 as const,
                composer: {
                    text: { mutationId: MUTATION_ID, value: text },
                    mentions: { mutationId: MUTATION_ID, value: [] },
                    attachments: { mutationId: MUTATION_ID, value: [] },
                },
                target: {
                    kind: 'session' as const,
                    routing: {
                        recipient: { mutationId: MUTATION_ID, value: null },
                        agentContinuation: { mutationId: MUTATION_ID, value: null },
                        executionRunDelivery: { mutationId: MUTATION_ID, value: null },
                    },
                },
                extensions: {},
            },
        },
    };
}

function sqlTableVerbCount(
    summary: Awaited<ReturnType<typeof captureSqlTelemetry>>['summary'],
    verb: string,
    table: string,
): number {
    return (summary?.sqlFingerprints ?? [])
        .filter((entry) => entry.verb === verb && entry.table === table)
        .reduce((acc, entry) => acc + entry.count, 0);
}

describe('W30-O server SQL batching & narrow-select cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness;
    const sessionAuth = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w30o-sqlcost-',
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_PLANS__ENABLED: '1',
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.billingRevenueEntry.deleteMany(),
            () => db.teamCredentialActivityEvent.deleteMany(),
            () => db.teamCredentialRecipientMaterial.deleteMany(),
            () => db.teamCredentialUsageLimit.deleteMany(),
            () => db.teamCredentialMemberGrant.deleteMany(),
            () => db.teamCredentialGroupGrant.deleteMany(),
            () => db.teamCredentialResource.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.sessionFollowEdge.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('batches session draft lifecycle tombstone sweeps across all shared recipients in deleteOwnedSession', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const recipients = await Promise.all(
            Array.from({ length: 12 }, () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })),
        );
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `del-draft-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain', active: false },
        });
        await db.sessionGrant.createMany({
            data: recipients.map((recipient) => ({
                sessionId: session.id,
                principalKind: 'account',
                accountId: recipient.id,
                accessLevel: 'edit',
                canApprovePermissions: false,
                createdByAccountId: owner.id,
            })),
        });

        // Seed 2 actual drafts (owner + recipient[0]) while 11 recipients have no drafts.
        const draftAddress = { kind: 'session' as const, sessionId: session.id };
        const draftContent = makePlainSessionDraftContent(session.id, 'unsent draft');
        const ownerDraft = await mutateSessionDraft({
            accountId: owner.id,
            address: draftAddress,
            expectedRevision: 'absent',
            content: draftContent,
            authentication: sessionAuth,
        });
        expect(ownerDraft.status).toBe('updated');
        const recipDraft = await mutateSessionDraft({
            accountId: recipients[0]!.id,
            address: draftAddress,
            expectedRevision: 'absent',
            content: draftContent,
            authentication: sessionAuth,
        });
        expect(recipDraft.status).toBe('updated');

        // BEFORE: 13 recipients => 13 UserKVStore SELECT sweeps + 2 KV CAS reads + 2 post-CAS re-reads = 17 UserKVStore SELECTs.
        // AFTER: 1 batched UserKVStore SELECT sweep across all 13 recipients + 2 KV CAS reads + 1 batched post-CAS re-read = <= 4 UserKVStore SELECTs.
        const measured = await captureSqlTelemetry(() => deleteOwnedSession({
            sessionId: session.id,
            ownerAccountId: owner.id,
            reason: 'user_request',
        }));

        expect(measured.result).toEqual({ ok: true });
        expect(sqlTableVerbCount(measured.summary, 'SELECT', 'UserKVStore')).toBeLessThanOrEqual(4);

        // Both drafts must have been tombstoned (value === null).
        const remainingNonNullDrafts = await db.userKVStore.count({
            where: {
                accountId: { in: [owner.id, ...recipients.map((r) => r.id)] },
                value: { not: null },
            },
        });
        expect(remainingNonNullDrafts).toBe(0);
    });

    it('skips teamCredentialGroupGrant/MemberGrant reads when listing empty or non-token usage limits', async () => {
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Limit cost team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: 'admin' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'member' } });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: 'Shared provider',
                disclosureCeiling: 'brokered_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: '{}',
                allMembersDeliveryMode: 'brokered',
            },
        });

        // Case 1: Empty limits page.
        // BEFORE: ran TeamCredentialGroupGrant SELECT + TeamCredentialMemberGrant SELECT.
        // AFTER: 0 grant queries, 0 UsageAccountingProjection queries.
        const emptyMeasured = await captureSqlTelemetry(() => inTx((tx) => listTeamCredentialUsageLimitsInTx(tx, {
            actorAccountId: manager.id,
            resourceId: resource.id,
            authentication: TEAM_AUTH,
        })));
        expect(emptyMeasured.result).toEqual({ ok: true, limits: [], nextCursor: null });
        expect(sqlTableVerbCount(emptyMeasured.summary, 'SELECT', 'TeamCredentialGroupGrant')).toBe(0);
        expect(sqlTableVerbCount(emptyMeasured.summary, 'SELECT', 'TeamCredentialMemberGrant')).toBe(0);
        expect(sqlTableVerbCount(emptyMeasured.summary, 'SELECT', 'UsageAccountingProjection')).toBe(0);

        // Case 2: Non-token (inference_requests) limit page.
        await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: 'resource',
                subjectId: '',
                period: 'day',
                metric: 'inference_requests',
                maximum: '100',
            },
        });
        const nonTokenMeasured = await captureSqlTelemetry(() => inTx((tx) => listTeamCredentialUsageLimitsInTx(tx, {
            actorAccountId: manager.id,
            resourceId: resource.id,
            authentication: TEAM_AUTH,
        })));
        expect(nonTokenMeasured.result.ok).toBe(true);
        if (nonTokenMeasured.result.ok) {
            expect(nonTokenMeasured.result.limits).toHaveLength(1);
        }
        expect(sqlTableVerbCount(nonTokenMeasured.summary, 'SELECT', 'TeamCredentialGroupGrant')).toBe(0);
        expect(sqlTableVerbCount(nonTokenMeasured.summary, 'SELECT', 'TeamCredentialMemberGrant')).toBe(0);
    });

    it('batches new TeamCredentialUsageLimit inserts and eliminates duplicate TeamCredentialResource UPDATE + Account read in resourceUpdate & resourceAudience', async () => {
        const custodianAdmin = await db.account.create({ data: { encryptionMode: 'plain' } });
        const members = await Promise.all(
            Array.from({ length: 10 }, () => db.account.create({ data: { encryptionMode: 'plain' } })),
        );
        const team = await db.team.create({ data: { name: 'Update batch team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodianAdmin.id, role: 'admin' } });
        const memberships = await Promise.all(
            members.map((m) => db.teamMembership.create({ data: { teamId: team.id, accountId: m.id, role: 'member' } })),
        );
        const machine = await db.machine.create({
            data: {
                id: `broker-${randomUUID()}`,
                accountId: custodianAdmin.id,
                kind: 'persistent',
                metadata: '{}',
                metadataVersion: 1,
                active: true,
                operationProtocolCapabilities: {
                    providerBrokerIngress: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodianAdmin.id,
                displayName: 'Batch limits provider',
                disclosureCeiling: 'brokered_only',
                sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: 'provider_connection',
                    connectionId: 'pc_source',
                    connectionSecurityFingerprint: 'connection-security:v1:source',
                    credentialSlotId: 'apiKey',
                }),
                allMembersDeliveryMode: 'brokered',
                brokerMachineId: machine.id,
            },
        });

        // 1) validateTeamCredentialAudienceDraftInTx with 0 groupGrants: 0 TeamGroup queries.
        const audienceDraftMeasured = await captureSqlTelemetry(() => inTx((tx) => validateTeamCredentialAudienceDraftInTx(tx, {
            teamId: team.id,
            deliveryPolicy: { preferredAllowedModes: ['brokered'] },
            brokerPlacement: { kind: 'machine', machineId: machine.id },
            audience: {
                allMembersAllowedRoutes: ['brokered'],
                groupGrants: [],
                memberGrants: [],
            },
        })));
        expect(audienceDraftMeasured.result).toEqual({ ok: true });
        expect(sqlTableVerbCount(audienceDraftMeasured.summary, 'SELECT', 'TeamGroup')).toBe(0);

        // 2) setTeamCredentialAudienceInTx as active custodian who is a team member: skips duplicate Account lookup and empty TeamGroup lookup.
        const audienceSetMeasured = await captureSqlTelemetry(() => inTx((tx) => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: custodianAdmin.id,
            input: {
                resourceId: resource.id,
                expectedRevision: 0,
                allMembersAllowedRoutes: ['brokered'],
                groupGrants: [],
                memberGrants: [{ teamMembershipId: memberships[0]!.id, allowedRoutes: ['brokered'] }],
            },
            authentication: TEAM_AUTH,
        })));
        expect(audienceSetMeasured.result).toEqual({ ok: true, resourceId: resource.id, revision: 1 });
        expect(sqlTableVerbCount(audienceSetMeasured.summary, 'SELECT', 'TeamGroup')).toBe(0);

        // 3) updateTeamCredentialResourceInTx disabling resource: folds directSourceVersionsJson into the single updateMany (1 TeamCredentialResource UPDATE instead of 2).
        const disableMeasured = await captureSqlTelemetry(() => inTx((tx) => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: custodianAdmin.id,
            patch: {
                resourceId: resource.id,
                expectedRevision: 1,
                enabled: false,
            },
            authentication: TEAM_AUTH,
        })));
        expect(disableMeasured.result).toEqual({ ok: true, resourceId: resource.id, revision: 2 });
        expect(sqlTableVerbCount(disableMeasured.summary, 'UPDATE', 'TeamCredentialResource')).toBe(1);

        // 4) Replacement creating 10 new limits: 1 batched createMany INSERT instead of 10 individual INSERTs.
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel('Engineering') },
        });
        const limitsMeasured = await captureSqlTelemetry(() => inTx((tx) => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: custodianAdmin.id,
            patch: {
                resourceId: resource.id,
                expectedRevision: 2,
                replacement: {
                    enabled: false,
                    allMembersAllowedRoutes: ['brokered'],
                    groupGrants: [{ teamGroupId: group.id, allowedRoutes: ['brokered'] }],
                    memberGrants: [],
                    usageLimitDelta: {
                        deleteIds: [],
                        upserts: members.map((m) => ({
                            subjectKind: 'team_member' as const,
                            subjectId: m.id,
                            period: 'day' as const,
                            metric: 'inference_requests' as const,
                            maximum: '50',
                            enabled: true,
                        })),
                    },
                },
            },
            authentication: TEAM_AUTH,
        })));
        expect(limitsMeasured.result).toEqual({ ok: true, resourceId: resource.id, revision: 3 });
        expect(sqlTableVerbCount(limitsMeasured.summary, 'INSERT', 'TeamCredentialUsageLimit')).toBe(1);
        const createdLimits = await db.teamCredentialUsageLimit.count({ where: { resourceId: resource.id } });
        expect(createdLimits).toBe(10);
    });

    it('batches Polar order recording via chunked findMany + createMany and skips zero-match team order transactions', async () => {
        const plansEnv: NodeJS.ProcessEnv = {
            ...process.env,
            HAPPIER_FEATURE_PLANS__ENABLED: 'true',
            HAPPIER_PLANS__CONFIG: 'cloud',
            POLAR_ACCESS_TOKEN: 'test-token',
        };
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const orders: PolarOrder[] = Array.from({ length: 16 }, (_, idx) => ({
            id: `ord-${idx}`,
            status: 'paid',
            paid: true,
            net_amount: 1000 + idx,
            currency: 'USD',
            created_at: '2026-10-01T00:00:00.000Z',
            customer: { external_id: account.id },
            metadata: { reference_id: account.id },
            product: { metadata: { happier_kind: 'pro' } },
        }));

        // First sync: 16 orders => 1 SELECT + 1 batched INSERT (2 ORM calls vs 16 upserts).
        const firstSync = await captureSqlTelemetry(() => inTx((tx) =>
            recordVerifiedPolarOrdersInTx(tx, orders, account.id, plansEnv),
        ));
        expect(firstSync.summary?.ormCount ?? 99).toBeLessThanOrEqual(2);
        expect(sqlTableVerbCount(firstSync.summary, 'INSERT', 'BillingRevenueEntry')).toBe(1);
        expect(await db.billingRevenueEntry.count({ where: { accountId: account.id } })).toBe(16);

        // Repeat sync: all 16 orders already exist => 1 SELECT + 0 INSERTs.
        const repeatSync = await captureSqlTelemetry(() => inTx((tx) =>
            recordVerifiedPolarOrdersInTx(tx, orders, account.id, plansEnv),
        ));
        expect(repeatSync.summary?.ormCount ?? 99).toBeLessThanOrEqual(1);
        expect(sqlTableVerbCount(repeatSync.summary, 'INSERT', 'BillingRevenueEntry')).toBe(0);

        // Team orders with 0 matching orders: 0 ORM calls (does not even open a transaction).
        const emptyTeamSync = await captureSqlTelemetry(() =>
            recordVerifiedPolarTeamOrders('team-missing', orders, plansEnv),
        );
        expect(emptyTeamSync.summary?.ormCount ?? 0).toBe(0);
        expect(emptyTeamSync.summary?.txCount ?? 0).toBe(0);
    });

    it('batches old + replacement Machine reads into 1 narrow SELECT in applyVerifiedMachineRegistrationReplacement', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const oldMachine = await db.machine.create({
            data: { id: `m-old-${randomUUID()}`, accountId: account.id, metadata: '{"big":"payload"}', active: false },
        });
        const newMachine = await db.machine.create({
            data: { id: `m-new-${randomUUID()}`, accountId: account.id, metadata: '{"big":"payload2"}', active: true },
        });

        await db.machine.update({
            where: { accountId_id: { accountId: account.id, id: oldMachine.id } },
            data: { replacedByMachineId: newMachine.id },
        });

        // BEFORE: 2 separate wide SELECT * Machine.findFirst queries.
        // AFTER: 1 narrow 7-column Machine.findMany query.
        const measured = await captureSqlTelemetry(() => inTx((tx) => applyVerifiedMachineRegistrationReplacement({
            tx,
            accountId: account.id,
            replacesMachineId: oldMachine.id,
            replacementMachineId: newMachine.id,
            reason: 'auto_rebind',
        })));

        expect(measured.result).toEqual({ status: 'alreadyApplied', replacesMachineId: oldMachine.id });
        expect(measured.summary?.ormCount).toBe(1);
        expect(sqlTableVerbCount(measured.summary, 'SELECT', 'Machine')).toBe(1);
    });

    it('skips redundant second Session.findMany in readSessionManagedSubtreeSessionIdsInTx when only root is reachable', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const root = await db.session.create({
            data: { accountId: account.id, tag: `mgr-root-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });

        // BEFORE: 1 root Session SELECT + 1 SessionFollowEdge SELECT + 1 redundant Session SELECT re-reading root (2 Session SELECTs).
        // AFTER: 1 narrow root Session SELECT + 1 SessionFollowEdge SELECT + 0 second Session SELECT (1 Session SELECT).
        const measured = await captureSqlTelemetry(() => inReadSnapshot((tx) => readSessionManagedSubtreeSessionIdsInTx(tx, {
            accountId: account.id,
            rootSessionId: root.id,
            authentication: sessionAuth,
        })));

        expect(measured.result).toEqual([root.id]);
        expect(sqlTableVerbCount(measured.summary, 'SELECT', 'Session')).toBe(1);
    });
});
