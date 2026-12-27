import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";

import { decodeBase64 } from "privacy-kit";
import { admitTeamMemberInTx } from "@/app/teams/memberships/membershipService";
import { createEnrolledE2eeFixtureAccount, sealSessionGrantEnvelopeFixture } from "@/testkit/accountEncryption";
import { applyMembershipSessionDataKeyEnvelopes, readMembershipSessionDataKeyEnvelopePage } from "./membershipSessionDataKeyEnvelopeService";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { writeSessionDataKeyEnvelopeInTx } from "./sessionDataKeyEnvelopePersistence";
import { readSessionDataKeyEnvelopeDuePage } from "./sessionDataKeyEnvelopeService";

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

    it("lists a waiting direct recipient for its sharer until access is removed", async () => {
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
        await db.sessionGrant.delete({ where: { id: grant.id } });
        expect(await readDue(owner.accountId)).toEqual({ items: [], embeds: [], nextCursor: null });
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
