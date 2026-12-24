import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { createSavedSecretWriteRecipient } from "@/testkit/savedSecretWriteRecipient";
import * as envelopeFormat from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import * as accountKeyBinding from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { SavedSecretResourceEnvelopeCensusResponseV1Schema, SavedSecretResourceOwedEnvelopeCensusResponseV1Schema } from "@happier-dev/protocol/account/settings/savedSecretCatalogV1";
import { openSavedSecretResourceStoredContentV1, sealSavedSecretResourceRecipientEnvelopesV1, sealSavedSecretResourceStoredContentV1 } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import tweetnacl from "tweetnacl";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SavedSecretResourceMaterialsResponseV1Schema } from "@happier-dev/protocol";
import { registerSavedSecretResourceRoutes } from "@/app/api/routes/account/registerSavedSecretResourceRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { readDatabaseTransactionConfigFromEnv } from "@/config/databaseTransactions";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { inTx } from "@/storage/inTx";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    createSavedSecretResourceInTx,
    listOwedSavedSecretResourceEnvelopesInTx,
    listSavedSecretResourceEnvelopeCensusInTx,
    listSavedSecretResourceMaterialsForAccountInTx,
    setSavedSecretResourceGrantsInTx,
} from "./savedSecretResourceService";

describe("Saved Secret resource audience lifecycle (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-saved-secret-audience-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.savedSecretResourceKeyEnvelope.deleteMany(),
            () => db.savedSecretGroupGrant.deleteMany(),
            () => db.savedSecretTeamGrant.deleteMany(),
            () => db.savedSecretAccountGrant.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createPlainResource(ownerAccountId: string, accountGrants: readonly string[] = []) {
        return inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: ownerAccountId,
            resourceId: "resource_audience_lifecycle",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "value" },
            },
            accountGrants,
        }));
    }

    it("atomically replaces direct grants and removes future material access from a removed recipient", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const removed = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const added = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        await db.userRelationship.createMany({
            data: [
                { fromUserId: owner.id, toUserId: removed.id, status: "friend" },
                { fromUserId: owner.id, toUserId: added.id, status: "friend" },
            ],
        });
        expect(await createPlainResource(owner.id, [removed.id])).toMatchObject({ ok: true });

        const replaced = await inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_audience_lifecycle",
            expectedRevision: 1,
            accountGrants: [added.id],
            teamGrants: [],
            groupGrants: [],
        }));

        expect(replaced).toEqual({ ok: true, value: { resourceId: "resource_audience_lifecycle", revision: 2 } });
        await expect(db.savedSecretAccountGrant.findMany({
            where: { resourceId: "resource_audience_lifecycle" },
            select: { accountId: true },
        })).resolves.toEqual([{ accountId: added.id }]);
        await expect(inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, removed.id))).resolves.toEqual([]);
        await expect(inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, added.id)))
            .resolves.toHaveLength(1);
        await expect(db.accountChange.findMany({
            where: { entityId: "resource_audience_lifecycle", kind: "savedSecretResource" },
            select: { accountId: true },
        })).resolves.toEqual(expect.arrayContaining([
            { accountId: owner.id },
            { accountId: removed.id },
            { accountId: added.id },
        ]));
    });

    it("validates the full replacement before CAS and leaves the old audience intact on rejection", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const retained = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const unrelated = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: retained.id, status: "friend" },
        });
        expect(await createPlainResource(owner.id, [retained.id])).toMatchObject({ ok: true });

        const rejected = await inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_audience_lifecycle",
            expectedRevision: 1,
            accountGrants: [unrelated.id],
            teamGrants: [],
            groupGrants: [],
        }));

        expect(rejected).toEqual({ ok: false, error: "forbidden" });
        await expect(db.savedSecretResource.findUniqueOrThrow({
            where: { id: "resource_audience_lifecycle" },
            select: { revision: true },
        })).resolves.toEqual({ revision: 1 });
        await expect(db.savedSecretAccountGrant.findMany({
            where: { resourceId: "resource_audience_lifecycle" },
            select: { accountId: true },
        })).resolves.toEqual([{ accountId: retained.id }]);
    });

    it("keeps audience widening with the source owner, not a Team administrator", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const manager = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({ data: { name: "Managed team" }, select: { id: true } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "member" },
                { teamId: team.id, accountId: manager.id, role: "admin" },
            ],
        });
        expect(await createPlainResource(owner.id)).toMatchObject({ ok: true });

        const result = await inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
            accountId: manager.id,
            resourceId: "resource_audience_lifecycle",
            expectedRevision: 1,
            accountGrants: [],
            teamGrants: [team.id],
            groupGrants: [],
        }));

        // The administrator has no access to the owner's private resource, so it learns nothing about it.
        expect(result).toEqual({ ok: false, error: "resource_not_found" });
        await expect(db.savedSecretTeamGrant.count()).resolves.toBe(0);
    });

    // Coordination 2026-11-07 17:04Z: an explicit Group grant admits guests; a Team grant does not.
    it("admits Guests through explicit Group grants but not Team grants, and admits members through both", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_TEAMS__ENABLED: "1" });
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const guest = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({ data: { name: "Guest audience" }, select: { id: true } });
        const ownerMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner" },
            select: { id: true },
        });
        const guestMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: guest.id, role: "guest" },
            select: { id: true },
        });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const memberMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Explicit guests") },
            select: { id: true },
        });
        await db.teamGroupMembership.createMany({
            data: [
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: ownerMembership.id },
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id },
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id },
            ],
        });

        const created = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_guest_scope",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "value" },
            },
            teamGrants: [],
            groupGrants: [group.id],
        }));
        expect(created).toMatchObject({ ok: true });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        registerSavedSecretResourceRoutes(app);
        const guestToken = await createAccountTokenForTests(guest.id, { kind: "account", authority: "present_user" });
        const readGuestMaterial = async (expectedRevision: number) => app.inject({
            method: "GET",
            url: `/v1/account/saved-secrets/resources/materials?resourceId=resource_guest_scope&expectedRevision=${expectedRevision}`,
            headers: { authorization: `Bearer ${guestToken}` },
        });
        try {
            const groupMaterial = await readGuestMaterial(1);
            expect(groupMaterial.statusCode).toBe(200);
            expect(SavedSecretResourceMaterialsResponseV1Schema.parse(groupMaterial.json()).resources)
                .toMatchObject([{ storedContent: { t: "plain", v: { value: "value" } } }]);
            // Listing also exercises the audience predicate that exact material reads bypass.
            await expect(inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, guest.id)))
                .resolves.toMatchObject([{ storedContent: { t: "plain", v: { value: "value" } } }]);
            await expect(inTx(tx => listSavedSecretResourceMaterialsForAccountInTx(tx, member.id, undefined, ["resource_guest_scope"])))
                .resolves.toHaveLength(1);
            await expect(db.accountChange.findMany({
                where: { entityId: "resource_guest_scope", kind: "savedSecretResource", accountId: guest.id },
                select: { accountId: true },
            })).resolves.toEqual([{ accountId: guest.id }]);

            await db.accountChange.deleteMany({ where: { accountId: guest.id } });

            const groupRemoved = await inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
                accountId: owner.id,
                resourceId: "resource_guest_scope",
                expectedRevision: 1,
                accountGrants: [],
                teamGrants: [team.id],
                groupGrants: [],
            }));
            expect(groupRemoved).toMatchObject({ ok: true });
            const teamMaterial = await readGuestMaterial(2);
            expect(teamMaterial.statusCode).toBe(404);
            expect(teamMaterial.json()).toEqual({ error: "resource_not_found" });
            await expect(inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, guest.id)))
                .resolves.toEqual([]);
            await expect(inTx(tx => listSavedSecretResourceMaterialsForAccountInTx(tx, member.id, undefined, ["resource_guest_scope"])))
                .resolves.toMatchObject([{ storedContent: { t: "plain", v: { value: "value" } } }]);
            await expect(db.accountChange.findMany({
                where: { entityId: "resource_guest_scope", kind: "savedSecretResource", accountId: guest.id },
                select: { accountId: true },
            })).resolves.toEqual([{ accountId: guest.id }]);

            await db.userRelationship.create({
                data: { fromUserId: owner.id, toUserId: guest.id, status: "friend" },
            });
            expect(await inTx(tx => setSavedSecretResourceGrantsInTx(tx, {
                accountId: owner.id,
                resourceId: "resource_guest_scope",
                expectedRevision: 2,
                accountGrants: [guest.id],
                teamGrants: [team.id],
                groupGrants: [],
            }))).toMatchObject({ ok: true });
            const directMaterial = await readGuestMaterial(3);
            expect(directMaterial.statusCode).toBe(200);
            expect(SavedSecretResourceMaterialsResponseV1Schema.parse(directMaterial.json()).resources)
                .toMatchObject([{ storedContent: { t: "plain", v: { value: "value" } } }]);
        } finally {
            await app.close();
        }
    });

    it("includes explicit Group guests in the envelope census but excludes Team-only guests and inactive members", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const guest = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const member = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const team = await db.team.create({ data: { name: "Envelope audience" } });
        const memberships = await Promise.all([
            db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: "guest" } }),
            db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } }),
        ]);
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Explicit audience") } });
        await db.teamGroupMembership.createMany({ data: memberships.map(membership => ({
            teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id,
        })) });
        // The census reads persisted audience metadata, not ciphertext or key material.
        for (const arm of ["team", "group"] as const) {
            await db.savedSecretResource.create({ data: {
                id: `resource_census_${arm}`, ownerAccountId: owner.id, displayName: "Envelope census",
                kind: "token", encryptionMode: "e2ee", storedContent: "{}",
                ...(arm === "team"
                    ? { teamGrants: { create: { teamId: team.id, createdByAccountId: owner.id } } }
                    : { groupGrants: { create: { teamGroupId: group.id, createdByAccountId: owner.id } } }),
            } });
        }
        async function recipientIds(arm: "team" | "group") {
            const census = await inTx(tx => listSavedSecretResourceEnvelopeCensusInTx(tx, {
                accountId: owner.id, resourceId: `resource_census_${arm}`, limit: 20,
            }));
            expect(census.ok).toBe(true);
            return census.ok ? census.value.recipients.map(recipient => recipient.account.accountId).sort() : [];
        }
        await expect(recipientIds("team")).resolves.toEqual([owner.id, member.id].sort());
        await expect(recipientIds("group")).resolves.toEqual([owner.id, guest.id, member.id].sort());
        await db.teamMembership.update({ where: { id: memberships[0].id }, data: { status: "suspended" } });
        await expect(recipientIds("group")).resolves.toEqual([owner.id, member.id].sort());
        await db.teamMembership.update({ where: { id: memberships[0].id }, data: { status: "active" } });
        await db.account.update({ where: { id: guest.id }, data: { status: "suspended" } });
        await expect(recipientIds("group")).resolves.toEqual([owner.id, member.id].sort());
    });
    it("delivers a mixed Team secret through its real census and repairs the pending peer on enrollment", async () => {
        const owner = await createSavedSecretWriteRecipient(96);
        const ready = await createSavedSecretWriteRecipient(97);
        const pending = await db.account.create({ data: { encryptionMode: "e2ee",
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey) } });
        const team = await db.team.create({ data: { name: "Mixed secret audience", memberships: { create: [
            { accountId: owner.id, role: "owner" },
            { accountId: ready.id, role: "member" },
            { accountId: pending.id, role: "member" },
        ] } } });
        const resourceId = "mixed_team_secret";
        const dataKey = tweetnacl.randomBytes(32);
        const content = { v: 1 as const, name: "Mixed secret", kind: "token" as const, value: "private-token" };
        const ownerEnvelope = await owner.seal(dataKey);
        const storedContent = sealSavedSecretResourceStoredContentV1({
            resourceId, mode: "e2ee", content, resourceDataKey: dataKey, randomBytes: tweetnacl.randomBytes,
        });
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId, displayName: content.name, kind: content.kind, encryptionMode: "e2ee",
            storedContent, teamGrants: [team.id], keyEnvelopes: [ownerEnvelope],
        }))).toMatchObject({ ok: true, value: { revision: 1 } });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        registerSavedSecretResourceRoutes(app);
        const authorizationHeaders = async (accountId: string) => ({
            authorization: `Bearer ${await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user" })}`,
        });
        try {
            const headers = await authorizationHeaders(owner.id);
            const readCensus = async () => {
                const response = await app.inject({ method: "GET",
                    url: `/v1/account/saved-secrets/resources/envelope-census?resourceId=${resourceId}`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return SavedSecretResourceEnvelopeCensusResponseV1Schema.parse(response.json());
            };
            const repair = async (census: Awaited<ReturnType<typeof readCensus>>, accountId: string) => {
                const keyEnvelopes = await sealSavedSecretResourceRecipientEnvelopesV1({
                    recipients: census.recipients, resourceDataKey: dataKey, randomBytes: tweetnacl.randomBytes,
                    purpose: "saved-secret", homeId: owner.homeId, actor: { accountId: owner.id }, admits: () => true,
                });
                expect(keyEnvelopes.map(envelope => envelope.recipientAccountId)).toEqual([accountId]);
                const response = await app.inject({ method: "POST",
                    url: "/v1/account/saved-secrets/resources/envelopes/repair", headers,
                    payload: { resourceId, expectedRevision: census.revision, keyEnvelopes } });
                expect(response.statusCode, response.body).toBe(200);
            };
            const reopen = async (peer: typeof ready) => {
                if (!peer.rotated) throw new Error("Expected enrolled Saved Secret recipient");
                const response = await app.inject({ method: "GET",
                    url: `/v1/account/saved-secrets/resources/materials?resourceId=${resourceId}`,
                    headers: await authorizationHeaders(peer.id) });
                expect(response.statusCode, response.body).toBe(200);
                const [row] = SavedSecretResourceMaterialsResponseV1Schema.parse(response.json()).resources;
                if (!row || !("recipientEnvelope" in row) || !row.recipientEnvelope || !row.storedContent) {
                    throw new Error("Expected complete Saved Secret material");
                }
                const key = envelopeFormat.openEncryptedDataKeyEnvelopeV1({
                    envelope: decodeBase64(row.recipientEnvelope.encryptedDataKey, "base64"),
                    recipient: peer.rotated.currentRecipient, purpose: "saved-secret", kem: await loadXWingDraft11(),
                });
                if (!key) throw new Error("Expected a readable Saved Secret envelope");
                try {
                    expect(openSavedSecretResourceStoredContentV1({ resourceId, mode: "e2ee",
                        resourceDataKey: key, storedContent: row.storedContent })).toEqual(content);
                } finally {
                    key.fill(0);
                }
            };
            const before = await readCensus();
            expect(before.recipients.find(row => row.account.accountId === pending.id)).toMatchObject({
                readiness: { status: "unavailable", reason: "encryption_setup_required" }, envelopeStatus: "missing",
            });
            await repair(before, ready.id);
            await reopen(ready);
            const late = await createSavedSecretWriteRecipient(98, pending.id);
            await repair(await readCensus(), late.id);
            await reopen(late);
            expect((await readCensus()).recipients.every(row => row.envelopeStatus === "prepared")).toBe(true);
        } finally {
            dataKey.fill(0);
            await app.close();
        }
    });

    // The Saved Secrets repair sweep asks once for everything this custodian owes, not once per resource.
    it("answers every owned E2EE resource's owed envelopes in one read, omitting resources that owe nothing", async () => {
        const owner = await createSavedSecretWriteRecipient(124);
        const ready = await createSavedSecretWriteRecipient(125);
        const other = await createSavedSecretWriteRecipient(126);
        const unready = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const dataKey = tweetnacl.randomBytes(32);
        const [ownerEnvelope, memberEnvelope, otherEnvelope] = await Promise.all([
            owner.seal(dataKey), ready.seal(dataKey), other.seal(dataKey),
        ]);
        const resource = (
            id: string, ownerAccountId: string, encryptionMode: "e2ee" | "plain",
            grants: readonly string[], envelopes: readonly (typeof ownerEnvelope)[],
        ) => db.savedSecretResource.create({ data: { id, ownerAccountId, displayName: id, kind: "token", encryptionMode, storedContent: "{}",
            accountGrants: { create: grants.map(accountId => ({ accountId, createdByAccountId: ownerAccountId })) },
            keyEnvelopes: { create: [...envelopes] } } });
        await resource("owes_ready", owner.id, "e2ee", [ready.id, unready.id], [ownerEnvelope]);
        await resource("all_prepared", owner.id, "e2ee", [ready.id], [ownerEnvelope, memberEnvelope]);
        await resource("unshared", owner.id, "e2ee", [], [ownerEnvelope]);
        await resource("plain_shared", owner.id, "plain", [ready.id], []);
        await resource("someone_elses", other.id, "e2ee", [ready.id], [otherEnvelope]);
        const team = await db.team.create({ data: { name: "Prepared recipients at scale" } });
        const members = Array.from({ length: 198 }, () => ({ id: crypto.randomUUID(), encryptionMode: "plain" }));
        await db.account.createMany({ data: members });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: ready.id, role: "member" },
            ...members.map(({ id }) => ({ teamId: team.id, accountId: id, role: "member" as const })),
        ] });
        const preparedIds = Array.from({ length: 1_001 }, (_, index) => `large_prepared_${index}`);
        await db.savedSecretResource.createMany({ data: preparedIds.map(id => ({
            id, ownerAccountId: owner.id, displayName: id, kind: "token", encryptionMode: "e2ee", storedContent: "{}",
        })) });
        await db.savedSecretTeamGrant.createMany({ data: preparedIds.map(resourceId => ({
            resourceId, teamId: team.id, createdByAccountId: owner.id,
        })) });
        await db.savedSecretResourceKeyEnvelope.createMany({ data: preparedIds.flatMap(resourceId => [
            { resourceId, ...ownerEnvelope }, { resourceId, ...memberEnvelope },
        ]) });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        registerSavedSecretResourceRoutes(app);
        const authorization = `Bearer ${await createAccountTokenForTests(owner.id, { kind: "account", authority: "present_user" })}`;
        const queries: string[] = [];
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, event => queries.push(event.query));
        const bindings = vi.spyOn(accountKeyBinding, "verifyAccountContentKeyBindingV1");
        const envelopes = vi.spyOn(envelopeFormat, "parseEncryptedDataKeyEnvelopeV1");
        try {
            // Bind query events to the same SQLite client that actually runs the read.
            // The HTTP route owns a separate production read-only connection.
            const timing = readDatabaseTransactionConfigFromEnv(process.env, "sqlite");
            const resources = await client.$transaction(tx => listOwedSavedSecretResourceEnvelopesInTx(tx, { accountId: owner.id }),
                { maxWait: timing.maxWaitMs, timeout: timing.timeoutMs });
            const census = SavedSecretResourceOwedEnvelopeCensusResponseV1Schema.parse({ resources });
            expect(census.resources.map(row => ({ resourceId: row.resourceId, recipients: row.recipients.map(recipient => recipient.account.accountId) })))
                .toEqual([{ resourceId: "owes_ready", recipients: [ready.id] }]);
            expect(census.resources[0]).toMatchObject({ revision: 1, recipients: [{ readiness: { status: "available" }, envelopeStatus: "missing" }] });
            const reads = queries.filter(query => /^\s*(SELECT|WITH)\b/i.test(query));
            // Activated reads also verify the candidate Accounts in one signed-recipient query.
            expect(reads).toHaveLength(owner.rotated ? 3 : 2);
            expect(bindings.mock.calls.length).toBeLessThanOrEqual(1);
            expect(envelopes).not.toHaveBeenCalled();
            expect(reads.some(query => query.includes('"encryptedDataKey"'))).toBe(false);
            const response = await app.inject({ method: "GET", url: "/v1/account/saved-secrets/resources/envelope-census/owed",
                headers: { authorization } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual(census);
            await db.savedSecretResourceKeyEnvelope.create({ data: { resourceId: "owes_ready", ...memberEnvelope } });
            bindings.mockClear();
            const settled = await app.inject({ method: "GET", url: "/v1/account/saved-secrets/resources/envelope-census/owed",
                headers: { authorization } });
            expect(settled.json()).toEqual({ resources: [] });
            expect(bindings).not.toHaveBeenCalled();
        } finally {
            bindings.mockRestore();
            envelopes.mockRestore();
            await client.$disconnect();
            await app.close();
        }
    });
});
