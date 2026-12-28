import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import type { Fastify } from "@/app/api/types";
import { projectTeamCredentialBrokerAdministrationReadiness } from "./registerTeamCredentialResourceRoutes";
import { resolveTeamCredentialEntitlementInTx } from "./resourceAccess";
import { setTeamCredentialAudienceInTx } from "./resourceAudience";
import { countTeamCredentialResourcesInTx, readTeamCredentialCatalogInTx, readTeamCredentialResourceAdministrationInTx } from './resourceRead';
import { createDbMaintenanceClient, onDbClientQuery, type PrismaClientType } from '@/storage/prisma';
import { readTeamCredentialResourceCandidatesInTx } from './resourceCandidateRead';

function createQueryClient(): Promise<PrismaClientType> {
    return createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
}

describe("Team credential transactional entitlement", () => {
    let harness: LightSqliteHarness;
    let queryClient: PrismaClientType;
    let originalTransaction: typeof db.$transaction;
    const queries: string[] = [];
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-resource-access-", initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1' } });
        queryClient = await createQueryClient();
        onDbClientQuery(queryClient, event => queries.push(event.query));
        await queryClient.$connect();
        originalTransaction = db.$transaction;
        // Trace the real persistent boundary; entitlement, feature and catalog owners remain real.
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(queryClient.$transaction, queryClient, args);
        } });
    }, 180_000);
    afterAll(async () => {
        if (originalTransaction) db.$transaction = originalTransaction;
        await queryClient?.$disconnect();
        await harness?.close();
    });

    it("re-reads Group, Account, custodian and Team lifecycle on an existing resource", async () => {
        const custodian = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Credential access" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "guest" } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Developers") } });
        await db.teamGroupMembership.create({ data: {
            teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true,
        } });
        const broker = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: custodian.id, metadata: '{}', kind: 'persistent',
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: "Shared connection",
            brokerMachineId: broker.id,
            disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "provider_connection", connectionId: "pc_source", connectionSecurityFingerprint: "connection-security:v1:source", credentialSlotId: "apiKey" }),
            groupGrants: { create: { teamGroupId: group.id, deliveryMode: "brokered" } },
        } });
        const resolve = () => inTx(tx => resolveTeamCredentialEntitlementInTx(tx, { resourceId: resource.id, accountId: recipient.id }));
        await expect(resolve()).resolves.toMatchObject({ ok: true, mayBroker: true, mayReceiveDirect: false });
        const resolveForAutomation = () => inTx(tx => resolveTeamCredentialEntitlementInTx(tx, {
            resourceId: resource.id, accountId: recipient.id, purpose: 'armed_automation',
        }));
        await expect(resolveForAutomation()).resolves.toEqual({ ok: false, reason: 'access_removed' });

        const setAutomationScope = (actorAccountId: string, expectedRevision: number, allowed: boolean) => inTx(tx =>
            setTeamCredentialAudienceInTx(tx, {
                actorAccountId, authentication: { authenticationAuthority: 'present_user' },
                input: { resourceId: resource.id, expectedRevision, allMembersAllowedRoutes: null,
                    groupGrants: [], memberGrants: [],
                    automationScope: { grant: { kind: 'team_group', teamGroupId: group.id }, allowed },
                },
            }));
        await expect(setAutomationScope(recipient.id, resource.revision, true)).resolves.toEqual({ ok: false, error: 'resource_forbidden' });
        const admin = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: admin.id, role: 'admin' } });
        const optedIn = await setAutomationScope(admin.id, resource.revision, true);
        expect(optedIn.ok).toBe(true);
        if (!optedIn.ok) throw new Error(optedIn.error);
        const readAdministration = (actorAccountId: string, includeAutomationScopes?: true) => inTx(tx =>
            readTeamCredentialResourceAdministrationInTx(tx, {
                resourceId: resource.id, actorAccountId, authentication: { authenticationAuthority: 'present_user' },
                includeAutomationScopes,
            }));
        const adminView = { ok: true, resource: {
            automationScopes: [{ grant: { kind: 'team_group', teamGroupId: group.id }, allowed: true }],
        } };
        await expect(readAdministration(admin.id, true)).resolves.toMatchObject(adminView);
        await expect(readAdministration(custodian.id, true)).resolves.toMatchObject(adminView);
        // The person who shared it gets the same answer from the route's own projection.
        const app = { machineDaemonPresence: undefined, forwardRpcForUser: async () => ({ ok: false, error: 'offline' }) } as unknown as Fastify;
        for (const viewer of [admin, custodian]) {
            const read = await readAdministration(viewer.id, true);
            if (!read.ok) throw new Error(read.error);
            await expect(projectTeamCredentialBrokerAdministrationReadiness(app, viewer.id,
                [read.resource], new Map([[read.resource.id, read.readinessResource]]))).resolves.toMatchObject([adminView.resource]);
        }
        await expect(readAdministration(recipient.id, true)).resolves.toMatchObject({ ok: false, error: 'not_found_or_not_visible' });
        await expect(readAdministration(admin.id)).resolves.not.toMatchObject(adminView);
        await expect(resolveForAutomation()).resolves.toMatchObject({ ok: true, allowedRoutes: ['brokered'], mayReceiveDirect: false });
        const editAudience = (expectedRevision: number, includeGroup: boolean) => inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: admin.id, authentication: { authenticationAuthority: 'present_user' },
            input: {
                resourceId: resource.id, expectedRevision, allMembersAllowedRoutes: null,
                groupGrants: includeGroup ? [{ teamGroupId: group.id, allowedRoutes: ['brokered'] }] : [],
                memberGrants: [],
            },
        }));
        const retained = await editAudience(optedIn.revision, true);
        expect(retained).toMatchObject({ ok: true });
        if (!retained.ok) throw new Error(retained.error);
        await expect(resolveForAutomation()).resolves.toMatchObject({ ok: true, allowedRoutes: ['brokered'], mayReceiveDirect: false });
        const withdrawn = await editAudience(retained.revision, false);
        expect(withdrawn).toMatchObject({ ok: true });
        if (!withdrawn.ok) throw new Error(withdrawn.error);
        const restored = await editAudience(withdrawn.revision, true);
        expect(restored).toMatchObject({ ok: true });
        if (!restored.ok) throw new Error(restored.error);
        await expect(resolveForAutomation()).resolves.toEqual({ ok: false, reason: 'access_removed' });
        await expect(setAutomationScope(admin.id, restored.revision, true)).resolves.toMatchObject({ ok: true });
        await expect(setAutomationScope(custodian.id, restored.revision, false)).resolves.toMatchObject({ ok: true });
        await expect(resolveForAutomation()).resolves.toEqual({ ok: false, reason: 'access_removed' });
        await expect(resolve()).resolves.toMatchObject({ ok: true, mayBroker: true, mayReceiveDirect: false });

        await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
        await expect(resolve()).resolves.toEqual({ ok: false, reason: "access_removed" });
        await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: null } });
        await db.account.update({ where: { id: recipient.id }, data: { status: "suspended" } });
        await expect(resolve()).resolves.toEqual({ ok: false, reason: "access_removed" });
        await db.account.update({ where: { id: recipient.id }, data: { status: "active" } });
        await db.account.update({ where: { id: custodian.id }, data: { status: "suspended" } });
        await expect(resolve()).resolves.toEqual({ ok: false, reason: "source_owner_required" });
        await db.account.update({ where: { id: custodian.id }, data: { status: "active" } });
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        await expect(resolve()).resolves.toEqual({ ok: false, reason: "access_removed" });
    });

    it("excludes guests from Team-wide access and never transfers an exact grant to a new membership lifetime", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const guest = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Guest credential access" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const firstMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: "guest" } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Guest-scoped connection",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            allMembersDeliveryMode: "brokered",
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: "provider_connection",
                connectionId: "pc_guest",
                connectionSecurityFingerprint: "connection-security:v1:guest",
                credentialSlotId: "apiKey",
            }),
        } });
        const resolve = () => inTx(tx => resolveTeamCredentialEntitlementInTx(tx, {
            resourceId: resource.id,
            accountId: guest.id,
        }));

        await expect(resolve()).resolves.toEqual({ ok: false, reason: "access_removed" });
        await db.teamCredentialMemberGrant.create({ data: {
            resourceId: resource.id,
            teamMembershipId: firstMembership.id,
            deliveryMode: "brokered",
        } });
        await expect(resolve()).resolves.toMatchObject({
            ok: true,
            matchedGrants: [{ kind: "team_member", teamMembershipId: firstMembership.id }],
        });

        // A named grant remains usable on Team Free, but cannot confer paid Team
        // credential access without a seated role.
        await db.team.update({ where: { id: team.id }, data: { paidSeats: 1 } });
        await expect(resolve()).resolves.toEqual({ ok: false, reason: "team_seat_required" });
        await db.team.update({ where: { id: team.id }, data: { paidSeats: 0 } });

        await db.teamMembership.delete({ where: { id: firstMembership.id } });
        const rejoinedMembership = await db.teamMembership.create({ data: {
            teamId: team.id,
            accountId: guest.id,
            role: "guest",
        } });
        expect(rejoinedMembership.id).not.toBe(firstMembership.id);
        expect(await db.teamCredentialMemberGrant.count({ where: { resourceId: resource.id } })).toBe(0);
        await expect(resolve()).resolves.toEqual({ ok: false, reason: "access_removed" });
    });

    it('selects a recipient page across 1001 Teams without expanding entitlement SQL per Team', async () => {
        const [actor, custodian] = await Promise.all(Array.from({ length: 2 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const teamIds = Array.from({ length: 1001 }, () => crypto.randomUUID());
        await db.team.createMany({ data: teamIds.map(id => ({ id, name: 'Discovery query shape' })) });
        for (let offset = 0; offset < teamIds.length; offset += 100) {
            await db.teamMembership.createMany({ data: teamIds.slice(offset, offset + 100).flatMap(teamId => [
                { teamId, accountId: actor.id, role: 'member' },
                { teamId, accountId: custodian.id, role: 'owner' },
            ]) });
        }
        const base = { teamId: teamIds[0]!, displayName: storedPlainPrivateLabel('Connection'),
            sourceBindingJson: '{}', disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            allMembersDeliveryMode: 'brokered' };
        const own = await db.teamCredentialResource.create({ data: { ...base, id: `aa-${crypto.randomUUID()}`,
            custodianAccountId: actor.id } });
        const received = await db.teamCredentialResource.create({ data: { ...base, id: `zz-${crypto.randomUUID()}`,
            custodianAccountId: custodian.id } });
        const read = () => inTx(tx => readTeamCredentialResourceCandidatesInTx(tx, {
            selection: { kind: 'recipient', accountId: actor.id, teamIds }, after: null, limit: 1,
        }));
        queries.length = 0;
        expect((await read()).map(row => row.id)).toEqual([received.id]);
        const pageQueries = queries.filter(query => query.includes('TeamCredentialResource'));
        // One portable Team-id chunk per SQL parameter window plus only the selected page hydration.
        expect(pageQueries.length).toBeLessThanOrEqual(3);
        expect(pageQueries.every(query => (query.match(/\?/g) ?? []).length <= 999)).toBe(true);
        await db.teamCredentialResource.update({ where: { id: received.id }, data: { allMembersDeliveryMode: null } });
        expect(await read()).toEqual([]);
        expect(await db.teamCredentialResource.findUnique({ where: { id: own.id } })).not.toBeNull();
    });

    it('counts the recipient catalog through Group withdrawal and retained unavailable source states', async () => {
        const [custodian, recipient, administrator] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Recipient count' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: custodian.id, role: 'owner' },
            { teamId: team.id, accountId: recipient.id, role: 'member' },
            { teamId: team.id, accountId: administrator.id, role: 'admin' },
        ] });
        const membership = await db.teamMembership.findUniqueOrThrow({ where: {
            teamId_accountId: { teamId: team.id, accountId: recipient.id },
        } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Readers') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
            teamMembershipId: membership.id, nativeContribution: true } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: storedPlainPrivateLabel('Connection'),
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'provider_connection', connectionId: 'missing-source',
                connectionSecurityFingerprint: 'connection-security:v1:missing', credentialSlotId: 'apiKey' }),
            groupGrants: { create: { teamGroupId: group.id, deliveryMode: 'brokered' } },
        } });
        const assertCatalog = async (actorAccountId: string, expected: number, scope = 'group') => inTx(async tx => {
            const input = { teamId: team.id, actorAccountId,
                authentication: { authenticationAuthority: 'present_user' as const } };
            queries.length = 0;
            const count = await countTeamCredentialResourcesInTx(tx, input);
            const resourceQueries = queries.filter(query => query.includes('TeamCredentialResource'));
            expect(resourceQueries).toHaveLength(1);
            expect(resourceQueries[0]).toMatch(/\bCOUNT\s*\(/i);
            expect(resourceQueries[0]).not.toContain('displayName');
            expect(resourceQueries[0]).not.toContain('sourceBindingJson');
            const page = await readTeamCredentialCatalogInTx(tx, input);
            expect(count).toEqual({ ok: true, count: expected });
            expect(page.ok).toBe(true);
            if (page.ok) {
                expect(page.page.resources).toHaveLength(expected);
                for (const entry of page.page.resources) expect(entry.sharedWithTeamScope).toBe(scope);
                return page.page.resources;
            }
        });
        await assertCatalog(recipient.id, 1);
        await assertCatalog(administrator.id, 0);
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { allMembersDeliveryMode: 'brokered' } });
        await assertCatalog(administrator.id, 1, 'team');
        await assertCatalog(recipient.id, 1, 'team_and_group');
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { enabled: false } });
        await assertCatalog(recipient.id, 0);
        await db.account.update({ where: { id: custodian.id }, data: { status: 'suspended' } });
        await assertCatalog(recipient.id, 1, 'team_and_group');
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
            displayName: '{"content":{"t":"encrypted","c":"bad"},"recipients":[]}',
        } });
        const malformedLabel = await assertCatalog(recipient.id, 1, 'team_and_group');
        expect(malformedLabel?.[0]).toMatchObject({
            id: resource.id, displayName: null, readiness: { kind: 'resource_corrupt' },
            recoveryAction: 'source_owner_action', mayBroker: false, mayReceiveDirect: false,
        });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { allMembersDeliveryMode: null } });
        await assertCatalog(administrator.id, 0);
        await assertCatalog(recipient.id, 1, 'group');
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { allMembersDeliveryMode: 'brokered' } });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { displayName: storedPlainPrivateLabel('Connection') } });
        await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
        await assertCatalog(recipient.id, 1, 'team');
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { allMembersDeliveryMode: null } });
        await assertCatalog(recipient.id, 0);
    });
});
