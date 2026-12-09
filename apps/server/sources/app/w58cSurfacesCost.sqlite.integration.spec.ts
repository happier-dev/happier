import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import type { AccountEncryptionMigrateDiscussionsDirectiveV1 } from "@happier-dev/protocol/discussions/accountEncryptionMigration";
import type { ProjectSourceGrantV1, ProjectSourceOwnerV1 } from "@happier-dev/protocol/projects/sources/projectSourceV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { migrateDiscussionAccountEncryptionInTx } from "@/app/discussions/accountEncryptionMigration";
import { admitProjectSourcePrincipalSelectionInTx } from "@/app/projects/sources/projectSourcePrincipalAccess";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W58-C Server Discussions Migration N+1/P2029 & ProjectSource Principal Access P2029 Cost Contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w58c-server-cost-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. migrateDiscussionAccountEncryptionInTx batches audience + recipient Account reads across 20 discussions (no N+1, no duplicate publication audience re-reads)", async () => {
        const owner = await db.account.create({
            data: { publicKey: `w58c-disc-owner-${randomUUID()}`, encryptionMode: "plain" },
        });
        const recipientKeyPair = tweetnacl.box.keyPair();
        const recipient = await db.account.create({
            data: { publicKey: `w58c-disc-recip-${randomUUID()}`, encryptionMode: "plain" },
        });

        const discussionCount = 20;
        const directiveItems: AccountEncryptionMigrateDiscussionsDirectiveV1["items"] = [];
        const plainTitle = { t: "plain" as const, v: { v: 1 as const, title: "Migration topic" } };
        const plainBody = { t: "plain" as const, v: { v: 1 as const, parts: [{ t: "text" as const, text: "Hello world" }] } };

        for (let i = 0; i < discussionCount; i += 1) {
            const discussionId = `w58c-disc-${owner.id}-${i}`;
            const messageId = `w58c-msg-${owner.id}-${i}`;
            await db.discussion.create({
                data: {
                    id: discussionId,
                    creationLocalId: randomUUID(),
                    creationEqualityEvidenceV1: {},
                    lastMessageAt: new Date(),
                    ownerAccountId: owner.id,
                    createdByAccountId: owner.id,
                    encryptionMode: "plain",
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    titleContent: plainTitle,
                    messageSeq: 1,
                },
            });
            await db.discussionMessage.create({
                data: {
                    id: messageId,
                    discussionId,
                    seq: 1,
                    localId: randomUUID(),
                    requestEqualityEvidenceV1: {},
                    authorAccountId: owner.id,
                    content: plainBody,
                },
            });
            if (i % 2 === 0) {
                await db.discussionGrant.create({
                    data: {
                        discussionId,
                        principalKind: "account",
                        accountId: recipient.id,
                        accessLevel: "view",
                        createdByAccountId: owner.id,
                    },
                });
            }
            const sealedKey = sealEncryptedDataKeyEnvelopeV1({
                purpose: "discussion",
                suite: "legacy",
                dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: recipientKeyPair.publicKey,
                randomBytes: tweetnacl.randomBytes,
            });
            directiveItems.push({
                discussionId,
                expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                dataEncryptionKey: privacyKit.encodeBase64(sealedKey),
                expectedTitleContent: plainTitle,
                titleContent: { t: "encrypted", c: privacyKit.encodeBase64(new Uint8Array([1, 2, 3, i])) },
                messages: [
                    {
                        id: messageId,
                        expectedContent: plainBody,
                        content: { t: "encrypted", c: privacyKit.encodeBase64(new Uint8Array([4, 5, 6, i])) },
                    },
                ],
                recipientKeyEnvelopes: [],
            });
        }

        const t0 = performance.now();
        const { result, summary } = await captureSqlTelemetry(async () =>
            inTx((tx) =>
                migrateDiscussionAccountEncryptionInTx(tx, {
                    accountId: owner.id,
                    fromMode: "plain",
                    toMode: "e2ee",
                    directive: { items: directiveItems },
                }),
            ),
        );
        const elapsedMs = performance.now() - t0;

        expect(result.status).toBe("applied");
        expect(summary).toBeDefined();
        const discussionSelects = countTableVerb(summary!, "SELECT", "Discussion");
        const discussionGrantSelects = countTableVerb(summary!, "SELECT", "DiscussionGrant");
        const accountSelects = countTableVerb(summary!, "SELECT", "Account");
        // eslint-disable-next-line no-console
        console.log(
            `[W58-C BENCH] migrateDiscussionAccountEncryptionInTx (20 discussions): Discussion SELECTs=${discussionSelects}, DiscussionGrant SELECTs=${discussionGrantSelects}, Account SELECTs=${accountSelects}, totalSQL=${summary!.sqlCount}, elapsed=${elapsedMs.toFixed(2)}ms`,
        );

        // Before: 41 Discussion SELECTs (1 readRows + 20 resolveDiscussionAudienceInTx + 20 markDiscussionReadersChangedInTx),
        // 40 DiscussionGrant SELECTs, 80 Account SELECTs, 318 total SQL.
        // After: 2 Discussion SELECTs (1 readRows + 1 batched resolveDiscussionAudiencesInTx),
        // 1 DiscussionGrant SELECT, and <= 30 Account SELECTs (1 batched readiness + 1 owner check + per-discussion markAccountsChanged).
        expect(discussionSelects).toBeLessThanOrEqual(3);
        expect(discussionGrantSelects).toBeLessThanOrEqual(2);
        expect(accountSelects).toBeLessThanOrEqual(30);
    });

    it("2. migrateDiscussionAccountEncryptionInTx writes 300 recipientKeyEnvelopes without SQLite P2029", async () => {
        const owner = await db.account.create({
            data: { publicKey: `w58c-env-owner-${randomUUID()}`, encryptionMode: "plain" },
        });
        const team = await db.team.create({
            data: { name: `W58C Envelope Team ${randomUUID()}` },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
        });

        const recipientCount = 300;
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKeyPair = tweetnacl.box.keyPair();
        const recipientAccounts: Array<{
            id: string;
            publicKey: string;
            encryptionMode: "e2ee";
            status: "active";
            contentPublicKey: Uint8Array<ArrayBuffer>;
            contentPublicKeySig: Uint8Array<ArrayBuffer>;
        }> = [];
        const recipientEnvelopes: AccountEncryptionMigrateDiscussionsDirectiveV1["items"][number]["recipientKeyEnvelopes"] = [];

        for (let i = 0; i < recipientCount; i += 1) {
            const binding = createSignedAccountContentBinding();
            const readiness = deriveAccountRecipientEnvelopeReadinessFromRow({
                publicKey: binding.publicKey,
                encryptionMode: "e2ee",
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySig: binding.contentPublicKeySig,
            });
            if (readiness.status !== "available") throw new Error("unexpected readiness");
            const id = `w58c-env-recip-${team.id}-${i}`;
            recipientAccounts.push({
                id,
                publicKey: binding.publicKey,
                encryptionMode: "e2ee",
                status: "active",
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySig: binding.contentPublicKeySig,
            });
            const sealed = sealEncryptedDataKeyEnvelopeV1({
                purpose: "discussion",
                suite: "legacy",
                dataKey,
                recipientPublicKey: binding.contentPublicKey,
                randomBytes: tweetnacl.randomBytes,
            });
            recipientEnvelopes.push({
                recipientAccountId: id,
                encryptedDataKey: privacyKit.encodeBase64(sealed),
                recipientContentPublicKeyFingerprint: readiness.binding.contentPublicKeyFingerprint,
            });
        }
        for (let i = 0; i < recipientAccounts.length; i += 100) {
            await db.account.createMany({ data: recipientAccounts.slice(i, i + 100) });
        }
        const memberships = recipientAccounts.map((acct) => ({
            teamId: team.id,
            accountId: acct.id,
            role: "member" as const,
            status: "active" as const,
        }));
        for (let i = 0; i < memberships.length; i += 200) {
            await db.teamMembership.createMany({ data: memberships.slice(i, i + 200) });
        }

        const discussionId = `w58c-env-disc-${randomUUID()}`;
        const messageId = `w58c-env-msg-${randomUUID()}`;
        const plainTitle = { t: "plain" as const, v: { v: 1 as const, title: "300-recipient topic" } };
        const plainBody = { t: "plain" as const, v: { v: 1 as const, parts: [{ t: "text" as const, text: "Hello team" }] } };

        await db.discussion.create({
            data: {
                id: discussionId,
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                lastMessageAt: new Date(),
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: "plain",
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                titleContent: plainTitle,
                messageSeq: 1,
            },
        });
        await db.discussionMessage.create({
            data: {
                id: messageId,
                discussionId,
                seq: 1,
                localId: randomUUID(),
                requestEqualityEvidenceV1: {},
                authorAccountId: owner.id,
                content: plainBody,
            },
        });
        await db.discussionGrant.create({
            data: {
                discussionId,
                principalKind: "team",
                teamId: team.id,
                accessLevel: "view",
                createdByAccountId: owner.id,
            },
        });

        const ownerSealedKey = sealEncryptedDataKeyEnvelopeV1({
            purpose: "discussion",
            suite: "legacy",
            dataKey,
            recipientPublicKey: ownerKeyPair.publicKey,
            randomBytes: tweetnacl.randomBytes,
        });

        const t0 = performance.now();
        const result = await inTx((tx) =>
            migrateDiscussionAccountEncryptionInTx(tx, {
                accountId: owner.id,
                fromMode: "plain",
                toMode: "e2ee",
                directive: {
                    items: [
                        {
                            discussionId,
                            expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                            dataEncryptionKey: privacyKit.encodeBase64(ownerSealedKey),
                            expectedTitleContent: plainTitle,
                            titleContent: { t: "encrypted", c: privacyKit.encodeBase64(new Uint8Array([7, 8, 9])) },
                            messages: [
                                {
                                    id: messageId,
                                    expectedContent: plainBody,
                                    content: { t: "encrypted", c: privacyKit.encodeBase64(new Uint8Array([1, 2, 3])) },
                                },
                            ],
                            recipientKeyEnvelopes: recipientEnvelopes,
                        },
                    ],
                },
            }),
        );
        const elapsedMs = performance.now() - t0;

        // eslint-disable-next-line no-console
        console.log(
            `[W58-C BENCH] migrateDiscussionAccountEncryptionInTx (300 recipientKeyEnvelopes): status=${result.status}, elapsed=${elapsedMs.toFixed(2)}ms`,
        );
        expect(result.status).toBe("applied");
        expect(await db.discussionKeyEnvelope.count({ where: { discussionId } })).toBe(recipientCount);
    }, 60_000);

    it("3. admitProjectSourcePrincipalSelectionInTx handles 1,050 requested teams without SQLite P2029", async () => {
        const ownerAccount = await db.account.create({
            data: { publicKey: `w58c-paccess-owner-${randomUUID()}`, encryptionMode: "plain" },
        });
        const teamCount = 1_050;
        const teams = Array.from({ length: teamCount }, (_, i) => ({
            id: `w58c-pteam-${ownerAccount.id}-${i}`,
            name: `Team ${i}`,
        }));
        for (let i = 0; i < teams.length; i += 200) {
            await db.team.createMany({ data: teams.slice(i, i + 200) });
        }

        const owner: ProjectSourceOwnerV1 = { kind: "account", accountId: ownerAccount.id };
        const audience: ProjectSourceGrantV1[] = teams.map((team) => ({
            principal: { kind: "team", teamId: team.id },
            level: "view",
        }));
        const requestedTeamIds = teams.map((team) => team.id);

        const t0 = performance.now();
        const admitted = await inTx((tx) =>
            admitProjectSourcePrincipalSelectionInTx(tx, {
                owner,
                audience,
                accountIds: [],
                teamIds: requestedTeamIds,
                groups: [],
            }),
        );
        const elapsedMs = performance.now() - t0;

        // eslint-disable-next-line no-console
        console.log(
            `[W58-C BENCH] admitProjectSourcePrincipalSelectionInTx (1,050 requested teams): admitted=${admitted}, elapsed=${elapsedMs.toFixed(2)}ms`,
        );
        expect(admitted).toBe(true);
    }, 60_000);
});
