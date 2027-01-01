import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";

import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";
import tweetnacl from "tweetnacl";
import { eventRouter } from "@/app/events/eventRouter";
import { addTeamMemberForActorInTx } from "@/app/teams/memberships/memberAdministration";
import { decodeBase64 } from "privacy-kit";
import { admitTeamMemberInTx } from "@/app/teams/memberships/membershipService";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, enrollE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture, sealSessionGrantEnvelopeFixture } from "@/testkit/accountEncryption";
import { applyMembershipSessionDataKeyEnvelopes, readMembershipSessionDataKeyEnvelopePage } from "./membershipSessionDataKeyEnvelopeService";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { writeSessionDataKeyEnvelopeInTx } from "./sessionDataKeyEnvelopePersistence";
import { publishSessionRecipientReadinessWake, readSessionDataKeyEnvelopeDuePage } from "./sessionDataKeyEnvelopeService";

describe("Session envelope due storage", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        const provider = process.env.HAPPIER_DB_PROVIDER;
        if (provider === "postgres" || provider === "mysql") {
            const testUrl = process.env[provider === "postgres" ? "HAPPIER_TEST_POSTGRES_DATABASE_URL" : "HAPPIER_TEST_MYSQL_DATABASE_URL"];
            if (!testUrl || testUrl !== process.env.DATABASE_URL) throw new Error("Disposable database required");
            if (provider === "postgres") initDbPostgres();
            else await initDbMysql();
            await db.$connect();
        } else sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-session-envelope-due-" });
    }, 120_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); else await db.$disconnect(); });

    async function createOwnedSession(owner: Awaited<ReturnType<typeof createRotatedE2eeAccount>>, dataKey = randomBytes(32)) {
        const session = await db.session.create({ data: { accountId: owner.accountId, tag: randomUUID(), metadata: "{}",
            metadataLayoutVersion: 1, encryptionMode: "e2ee", currentStorageState: "hosted" } });
        expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, {
            sessionId: session.id, recipientAccountId: owner.accountId, suite: "self", markRecipientChanged: false,
            encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "session",
                contentRoot: owner.rotatedRoot, dataKey, randomBytes }),
        }))).toEqual({ ok: true });
        return session;
    }

    it("lists and wakes a direct Session sharer until access is removed", async () => {
        const owner = await createRotatedE2eeAccount();
        const recipient = await createRotatedE2eeAccount();
        await db.userRelationship.create({ data: { fromUserId: owner.accountId, toUserId: recipient.accountId, status: "friend" } });
        const session = await createOwnedSession(owner);
        const grant = await db.sessionGrant.create({ data: { principalKind: "account", sessionId: session.id,
            accountId: recipient.accountId, createdByAccountId: owner.accountId, accessLevel: "view" } });
        const readDue = (actorAccountId: string) => readSessionDataKeyEnvelopeDuePage({
            actorAccountId, query: { limit: 10 }, authentication: createPresentUserSessionAccessAuthentication(),
        });
        expect(await readDue(owner.accountId)).toEqual({ nextCursor: null, embeds: [], items: [{ sessionId: session.id,
            recipient: expect.objectContaining({ kind: "account", directGrantId: grant.id, accountId: recipient.accountId }) }] });
        expect(await readDue(recipient.accountId)).toEqual({ items: [], embeds: [], nextCursor: null });
        const readRepairMark = () => db.accountChange.findFirst({
            where: { accountId: owner.accountId, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            select: { cursor: true },
        });
        await publishSessionRecipientReadinessWake(recipient.accountId);
        const mark = await readRepairMark();
        expect(mark).toEqual({ cursor: expect.any(Number) });

        await db.sessionGrant.delete({ where: { id: grant.id } });
        expect(await readDue(owner.accountId)).toEqual({ items: [], embeds: [], nextCursor: null });
        await publishSessionRecipientReadinessWake(recipient.accountId);
        expect(await readRepairMark()).toEqual(mark);
    });

    it("wakes a Project owner when its Source audience includes the enrolled recipient", async () => {
        const owner = await createRotatedE2eeAccount();
        const recipient = await createRotatedE2eeAccount();
        await db.projectSource.create({ data: {
            name: randomUUID(), createdByAccountId: owner.accountId,
            owner: { kind: "account", accountId: owner.accountId }, attachments: [],
            audience: [{ principal: { kind: "account", accountId: recipient.accountId }, level: "view" }],
        } });

        expect(await db.accountChange.findFirst({
            where: { accountId: owner.accountId, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            select: { cursor: true },
        })).toBeNull();
        await publishSessionRecipientReadinessWake(recipient.accountId);
        await expect(db.accountChange.findFirst({
            where: { accountId: owner.accountId, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            select: { cursor: true },
        })).resolves.toEqual({ cursor: expect.any(Number) });
    });

    afterAll(() => vi.unstubAllEnvs());

    it("discovers late Team history for the Session owner who is a regular member", async () => {
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        const sharer = await createRotatedE2eeAccount();
        const teamOwner = await createRotatedE2eeAccount();
        const lateMember = await createEnrolledE2eeFixtureAccount();
        const fromJoinMember = await createEnrolledE2eeFixtureAccount();
        const team = await db.team.create({ data: { name: randomUUID() } });
        const join = async (accountId: string, role: "owner" | "member", historyAccess: "all_existing" | "from_membership" = "all_existing") => {
            const result = await inTx(tx => admitTeamMemberInTx(tx, { teamId: team.id, accountId, role, historyAccess }));
            if (!result.ok || result.outcome === "seat_pending") throw new Error("team admission failed");
            return result.membership.teamMembershipId;
        };
        await join(teamOwner.accountId, "owner");
        await join(sharer.accountId, "member");
        const dataKey = randomBytes(32);
        const session = await createOwnedSession(sharer, dataKey);
        await db.sessionGrant.create({ data: { principalKind: "team", sessionId: session.id, teamId: team.id,
            createdByAccountId: sharer.accountId, accessLevel: "view", effectiveAt: new Date(1) } });
        const teamMembershipId = await join(lateMember.id, "member");
        const fromJoinMembershipId = await join(fromJoinMember.id, "member", "from_membership");
        const subject = { kind: "team" as const, teamId: team.id, teamMembershipId };
        const authentication = createPresentUserSessionAccessAuthentication();
        const readDue = (actorAccountId: string) => readSessionDataKeyEnvelopeDuePage({
            actorAccountId, query: { limit: 10 }, authentication, includeTeamHistory: true,
        });
        expect(await readMembershipSessionDataKeyEnvelopePage({ actorAccountId: sharer.accountId, subject,
            authentication, query: { state: "action_required", limit: 10 } })).toMatchObject({
            ok: true, page: { status: "ready", items: [expect.objectContaining({ sessionId: session.id })] },
        });
        const due = (await readDue(sharer.accountId)).teamMembers;
        expect(due ?? []).toContainEqual({ teamId: team.id, teamMembershipId, recipientAccountId: lateMember.id });
        expect(due).not.toContainEqual(expect.objectContaining({ teamMembershipId: fromJoinMembershipId }));
        expect((await readDue(lateMember.id)).teamMembers).toEqual([]);
        const { v: _version, ...sealed } = await sealSessionGrantEnvelopeFixture(lateMember.id, dataKey);
        expect(await applyMembershipSessionDataKeyEnvelopes({ actorAccountId: sharer.accountId, subject, authentication,
            request: { recipientAccountId: lateMember.id, entries: [{ sessionId: session.id, ...sealed }] } })).toEqual({ ok: true, appliedCount: 1 });
        const row = await db.sessionDataKeyEnvelope.findUniqueOrThrow({ where: {
            sessionId_recipientAccountId: { sessionId: session.id, recipientAccountId: lateMember.id },
        } });
        expect(new Uint8Array(row.encryptedDataKey)).toEqual(new Uint8Array(decodeBase64(sealed.encryptedDataKey)));
        expect(await lateMember.openDataKey(new Uint8Array(row.encryptedDataKey), "session")).toEqual(new Uint8Array(dataKey));
        expect((await readDue(sharer.accountId)).teamMembers).not.toContainEqual(expect.objectContaining({ teamMembershipId }));
    });

    it("wakes the open App of a regular Team sharer when an admitted recipient enrolls", async () => {
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        const sharer = await createRotatedE2eeAccount();
        const owner = await createRotatedE2eeAccount();
        const recoverySecret = randomBytes(32);
        const { id: recipientAccountId } = await db.account.create({ data: {
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)),
            encryptionMode: "e2ee",
        } });
        const team = await db.team.create({ data: { name: randomUUID() } });
        await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: owner.accountId, role: "owner", historyAccess: "all_existing",
        }));
        await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: sharer.accountId, role: "member", historyAccess: "all_existing",
        }));
        const sessions = await Promise.all([0, 1].map(async () => {
            const dataKey = randomBytes(32);
            const session = await createOwnedSession(sharer, dataKey);
            await db.sessionGrant.create({ data: {
                principalKind: "team", sessionId: session.id, teamId: team.id, createdByAccountId: sharer.accountId,
                accessLevel: "view", effectiveAt: new Date(1),
            } });
            return { sessionId: session.id, dataKey };
        }));
        const authentication = createPresentUserSessionAccessAuthentication();
        const due = () => readSessionDataKeyEnvelopeDuePage({
            actorAccountId: sharer.accountId, query: { limit: 10 }, authentication, includeTeamHistory: true,
        });
        const teamCursor = async () => (await db.accountChange.findFirstOrThrow({
            where: { accountId: sharer.accountId, kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            select: { cursor: true },
        })).cursor;
        const added = await inTx(tx => addTeamMemberForActorInTx(tx, {
            teamId: team.id, actorAccountId: owner.accountId, accountId: recipientAccountId,
            role: "member", historyAccess: "all_existing",
        }));
        expect(added).toMatchObject({ ok: true, value: { id: expect.any(String) } });
        if (!added.ok || !("value" in added)) throw new Error("member was not admitted");
        const teamMembershipId = added.value.id;
        const joinCursor = await teamCursor();
        expect((await due()).teamMembers).not.toContainEqual(expect.objectContaining({ teamMembershipId }));

        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        const sharerWakes = () => emitUpdate.mock.calls.flatMap(([update]) => {
            const body = update.payload.body;
            return update.userId === sharer.accountId && body.t === "account-change"
                && (body.changeKinds?.includes("share") || body.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1))
                ? [body] : [];
        });
        try {
            await enrollE2eeFixtureAccount(recipientAccountId, recoverySecret);
            await expect.poll(() => sharerWakes().some(body => body.changeKinds?.includes("share")),
                { timeout: 10_000 }).toBe(true);
            expect((await due()).teamMembers).toContainEqual({ teamId: team.id, teamMembershipId, recipientAccountId });
            expect(sharerWakes()).toEqual([expect.objectContaining({
                changeKinds: expect.arrayContaining(["account", "share"]),
                entityIds: expect.arrayContaining([TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]),
            })]);
            const enrollmentCursor = await teamCursor();
            expect(enrollmentCursor).toBeGreaterThan(joinCursor);

            const entries = await Promise.all(sessions.map(async ({ sessionId, dataKey }) => {
                const { v: _version, ...sealed } = await sealSessionGrantEnvelopeFixture(recipientAccountId, dataKey);
                return { sessionId, ...sealed };
            }));
            expect(await applyMembershipSessionDataKeyEnvelopes({
                actorAccountId: sharer.accountId, subject: { kind: "team", teamId: team.id, teamMembershipId },
                authentication, request: { recipientAccountId, entries },
            })).toEqual({ ok: true, appliedCount: 2 });
            expect((await due()).teamMembers).not.toContainEqual(expect.objectContaining({ teamMembershipId }));
            await publishSessionRecipientReadinessWake(recipientAccountId);
            expect(await teamCursor()).toBeGreaterThan(enrollmentCursor);
            expect(sharerWakes().slice(1)).toEqual([expect.objectContaining({
                changeKinds: ["account"],
                entityIds: [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1],
            })]);
        } finally {
            emitUpdate.mockRestore();
        }
    });

    it("wakes the open App of a regular Team sharer who has shared only a Document", async () => {
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        const sharer = await createRotatedE2eeAccount();
        const owner = await createRotatedE2eeAccount();
        const outsider = await createRotatedE2eeAccount();
        const recoverySecret = randomBytes(32);
        const { id: recipientAccountId } = await db.account.create({ data: {
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)),
            encryptionMode: "e2ee",
        } });
        const team = await db.team.create({ data: { name: randomUUID() } });
        await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: owner.accountId, role: "owner", historyAccess: "all_existing",
        }));
        await inTx(tx => admitTeamMemberInTx(tx, {
            teamId: team.id, accountId: sharer.accountId, role: "member", historyAccess: "all_existing",
        }));
        const key = await sealResourceRecipientEnvelopeFixture(sharer.accountId, "artifact", randomBytes(32));
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(), accountId: sharer.accountId, kind: "document",
            header: randomBytes(32), body: randomBytes(32),
            dataEncryptionKey: Buffer.from(decodeBase64(key.encryptedDataKey)),
        } });
        await db.artifactGrant.create({ data: {
            artifactId: artifact.id, principalKind: "team", teamId: team.id,
            createdByAccountId: sharer.accountId, accessLevel: "view",
        } });
        const added = await inTx(tx => addTeamMemberForActorInTx(tx, {
            teamId: team.id, actorAccountId: owner.accountId, accountId: recipientAccountId,
            role: "member", historyAccess: "all_existing",
        }));
        expect(added).toMatchObject({ ok: true, value: { id: expect.any(String) } });

        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        const teamWakes = () => emitUpdate.mock.calls.flatMap(([update]) => {
            const body = update.payload.body;
            return body.t === "account-change" && body.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)
                ? [update.userId] : [];
        });
        try {
            await enrollE2eeFixtureAccount(recipientAccountId, recoverySecret);
            await expect.poll(() => teamWakes().sort(), { timeout: 10_000 })
                .toEqual([owner.accountId, sharer.accountId].sort());
            expect(teamWakes()).not.toContain(outsider.accountId);
        } finally {
            emitUpdate.mockRestore();
        }
    });

    it("wakes a direct Document sharer once for two current grants and skips retired or withdrawn shares", async () => {
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        const sharer = await createRotatedE2eeAccount();
        const formerSharer = await createRotatedE2eeAccount();
        const retiringSharer = await createRotatedE2eeAccount();
        const recoverySecret = randomBytes(32);
        const { id: recipientAccountId } = await db.account.create({ data: {
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)),
            encryptionMode: "e2ee",
        } });

        const shareDocument = async (accountId: string) => {
            const key = await sealResourceRecipientEnvelopeFixture(accountId, "artifact", randomBytes(32));
            const artifact = await db.artifact.create({ data: {
                id: randomUUID(), accountId, kind: "document",
                header: randomBytes(32), body: randomBytes(32),
                dataEncryptionKey: Buffer.from(decodeBase64(key.encryptedDataKey)),
            } });
            return db.artifactGrant.create({ data: {
                artifactId: artifact.id, principalKind: "account", accountId: recipientAccountId,
                createdByAccountId: accountId, accessLevel: "view",
            } });
        };
        await shareDocument(sharer.accountId);
        await shareDocument(sharer.accountId);
        const withdrawn = await shareDocument(formerSharer.accountId);
        await db.artifactGrant.delete({ where: { id: withdrawn.id } });
        const retiring = await shareDocument(retiringSharer.accountId);
        await db.artifact.update({ where: { id: retiring.artifactId }, data: { deletedAt: new Date() } });

        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        try {
            await enrollE2eeFixtureAccount(recipientAccountId, recoverySecret);
            await expect.poll(() => emitUpdate.mock.calls.flatMap(([update]) => {
                const body = update.payload.body;
                return body.t === "account-change" && body.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)
                    ? [update.userId] : [];
            }), { timeout: 10_000 }).toEqual([sharer.accountId]);
            expect(await db.accountChange.findMany({
                where: { accountId: { in: [formerSharer.accountId, retiringSharer.accountId] },
                    kind: "account", entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            })).toEqual([]);
        } finally {
            emitUpdate.mockRestore();
        }
    });

    it("wakes only the live direct Account grant owners across the storage schema", async () => {
        const recipient = await createEnrolledE2eeFixtureAccount();
        const createOwner = () => db.account.create({ data: { encryptionMode: "plain" } });
        const fixtures = {
            SavedSecretAccountGrant: async () => {
                const owner = await createOwner();
                await db.savedSecretResource.create({ data: {
                    ownerAccountId: owner.id, displayName: "Shared secret", kind: "apiKey", encryptionMode: "plain",
                    storedContent: JSON.stringify({ t: "plain", v: "fixture" }),
                    accountGrants: { create: { accountId: recipient.id, createdByAccountId: owner.id } },
                } });
                return owner.id;
            },
            TeamCredentialAccountGrant: async () => {
                const owner = await createOwner();
                const disabledOwner = await createOwner();
                const withdrawnOwner = await createOwner();
                const createResource = (custodianAccountId: string, enabled = true) => db.teamCredentialResource.create({ data: {
                    custodianAccountId, enabled, displayName: "Shared sign-in", disclosureCeiling: "direct_allowed",
                    sessionUsePolicy: "personal_allowed", sourceBindingJson: "{}",
                    accountGrants: { create: { accountId: recipient.id, deliveryMode: "direct" } },
                } });
                await createResource(owner.id);
                await createResource(owner.id);
                await createResource(disabledOwner.id, false);
                const withdrawn = await createResource(withdrawnOwner.id);
                await db.teamCredentialAccountGrant.delete({ where: { resourceId_accountId: {
                    resourceId: withdrawn.id, accountId: recipient.id,
                } } });
                return owner.id;
            },
        };
        const schema = readFileSync(new URL("../../../../prisma/schema.prisma", import.meta.url), "utf8");
        const accountGrantModels = [...schema.matchAll(/^model (\w*AccountGrant) \{/gm)].map(([, model]) => model);
        expect(Object.keys(fixtures).sort()).toEqual(accountGrantModels.sort());
        const owners = await Promise.all(Object.values(fixtures).map(createFixture => createFixture()));
        const emit = vi.spyOn(eventRouter, "emitUpdate");
        try {
            await publishSessionRecipientReadinessWake(recipient.id);
            expect(emit.mock.calls.flatMap(([event]) => event.payload.body.t === "account-change"
                ? [event.userId] : []).sort()).toEqual(owners.sort());
        } finally {
            emit.mockRestore();
        }
    });

    it("stores an Embed envelope with or without a key and removes it with its parent key or Session", async () => {
        const owner = await createRotatedE2eeAccount();
        const token = () => db.accountApiToken.create({ data: { id: randomUUID(), accountId: owner.accountId,
            displayPrefix: "hap_v1_fixture", secretDigest: randomUUID(), label: "{}" } });
        const [firstToken, secondToken] = [await token(), await token()];
        const session = await createOwnedSession(owner);
        const read = () => db.sessionEmbedDataKeyEnvelope.findMany({ where: { sessionId: session.id },
            orderBy: { embedTokenId: "asc" }, select: { embedTokenId: true, encryptedDataKey: true } });
        await db.sessionEmbedDataKeyEnvelope.createMany({ data: [firstToken, secondToken].map(({ id }) => ({
            sessionId: session.id, embedTokenId: id, encryptedDataKey: null })) });
        expect((await read()).map(row => row.encryptedDataKey)).toEqual([null, null]);
        // Longer than MySQL's plain BLOB prefix, so a truncated column type would show here.
        const bytes = new Uint8Array(randomBytes(70_000));
        await db.sessionEmbedDataKeyEnvelope.update({ where: { sessionId_embedTokenId: { sessionId: session.id, embedTokenId: firstToken.id } },
            data: { encryptedDataKey: bytes } });
        await db.accountApiToken.delete({ where: { id: secondToken.id } });
        const [remaining, ...rest] = await read();
        expect(rest).toEqual([]);
        expect(remaining?.embedTokenId).toBe(firstToken.id);
        expect(Buffer.from(remaining!.encryptedDataKey!).equals(Buffer.from(bytes))).toBe(true);
        await db.session.delete({ where: { id: session.id } });
        expect(await db.sessionEmbedDataKeyEnvelope.count({ where: { embedTokenId: firstToken.id } })).toBe(0);
    });
});
