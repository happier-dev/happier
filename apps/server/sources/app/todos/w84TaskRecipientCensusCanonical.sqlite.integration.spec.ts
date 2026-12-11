import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import {
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
} from "@happier-dev/protocol/crypto/accountPqEnrollment";
import {
    deriveAccountContentRootV2,
    deriveAccountSigningSeedV2,
    deriveAccountXWingSeedV1,
} from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";

import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observePrismaReads } from "@/testkit/observePrismaReads";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import {
    admitAccountPqEnrollmentInTx,
    readCurrentAccountResourceRecipientsInTx,
} from "@/app/encryption/accountContentKeyAdmission";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { readTaskAccountEncryptionInventoryInTx } from "./accountEncryptionMigration";
import {
    listOwedTaskRecipientCensusesInTx,
    readTaskRecipientCensusInTx,
} from "./taskAccessService";

const encodeB64Url = (value: Uint8Array) => Buffer.from(value).toString("base64url");

describe("W84 L12 — Canonical per-task recipient census in batch migration & owed census (SQLite)", () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${"t".repeat(32)}`;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w84-task-census-canonical-",
            initAuth: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function createE2eeAccount(options: Readonly<{ enrollPq?: boolean; seedByte?: number }> = {}) {
        const seed = new Uint8Array(32).fill(options.seedByte ?? 31);
        const signing = tweetnacl.sign.keyPair.fromSeed(seed);
        const content = tweetnacl.box.keyPair();
        const classicalFingerprint = computeContentPublicKeyFingerprint(content.publicKey);
        const account = await db.account.create({
            data: {
                encryptionMode: "e2ee",
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                contentPublicKey: new Uint8Array(content.publicKey),
                contentPublicKeySig: signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey,
                    contentPublicKey: content.publicKey,
                }),
            },
        });
        if (!options.enrollPq) {
            return {
                id: account.id,
                contentPublicKey: content.publicKey,
                classicalFingerprint,
                xWingPublicKey: null as Uint8Array | null,
                pqBindingFingerprint: null as string | null,
            };
        }
        const activeHomeId = await getOrCreateServerIdentityId(process.env);
        const prepared = await inTx((tx) =>
            admitAccountPqEnrollmentInTx(tx, account.id, { operation: "prepare_pq_enrollment" }),
        );
        if (prepared.status !== "ready") throw new Error("Expected PQ enrollment preparation ready");
        const root = deriveAccountContentRootV2(seed);
        const signingSeed = deriveAccountSigningSeedV2(seed);
        const xWingRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
        const binding = {
            v: 1 as const,
            homeId: activeHomeId,
            accountId: account.id,
            ed25519Pk: prepared.ed25519Pk,
            predecessorInstallations: prepared.predecessorInstallations,
            mlDsa65Pk: encodeB64Url(await deriveAccountMlDsa65PublicKey(signingSeed)),
            xWingDraft11Pk: encodeB64Url(xWingRecipient.publicKey),
        };
        const enrolled = await inTx(async (tx) =>
            admitAccountPqEnrollmentInTx(tx, account.id, {
                operation: "enroll_pq",
                mlDsa65Pk: binding.mlDsa65Pk,
                xWingDraft11Pk: binding.xWingDraft11Pk,
                incumbentSignature: encodeB64Url(
                    tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), signing.secretKey),
                ),
                possessionSignature: encodeB64Url(
                    await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes),
                ),
            }),
        );
        if (enrolled.status !== "enrolled") throw new Error("Expected PQ enrollment to succeed");
        const currentRecipient = await inReadSnapshot(async (tx) =>
            (await readCurrentAccountResourceRecipientsInTx(tx, [account.id])).get(account.id),
        );
        if (!currentRecipient) throw new Error("Expected enrolled PQ current recipient");
        return {
            id: account.id,
            contentPublicKey: content.publicKey,
            classicalFingerprint,
            xWingPublicKey: xWingRecipient.publicKey,
            pqBindingFingerprint: currentRecipient.recipient.bindingFingerprint,
        };
    }

    it("keeps batch recipients scoped to each Task and marks predecessor wraps for current preparation", async () => {
        const owner = await createE2eeAccount({ seedByte: 41 });
        const peer = await createE2eeAccount({ enrollPq: true, seedByte: 42 });
        const otherViewer = await createE2eeAccount({ enrollPq: true, seedByte: 43 });
        const kem = await loadXWingDraft11();

        const task1Id = `t1-other-${randomUUID()}`;
        const task2Id = `t2-legacy-${randomUUID()}`;
        const task3Id = `t3-unpromoted-${randomUUID()}`;

        const dataKey1 = tweetnacl.randomBytes(32);
        const dataKey2 = tweetnacl.randomBytes(32);

        const row1 = await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `todo.${task1Id}`,
                value: new TextEncoder().encode(JSON.stringify({ t: "encrypted", k: "task", c: "cipher-t1" })),
            },
        });
        const row2 = await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `todo.${task2Id}`,
                value: new TextEncoder().encode(JSON.stringify({ t: "encrypted", k: "task", c: "cipher-t2" })),
            },
        });
        const row3 = await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `todo.${task3Id}`,
                value: new TextEncoder().encode(JSON.stringify({ t: "encrypted", c: "account-sealed-t3" })),
            },
        });

        await db.taskGrant.createMany({
            data: [
                {
                    taskId: row1.id,
                    principalKind: "account",
                    accountId: peer.id,
                    accessLevel: "edit",
                    createdByAccountId: owner.id,
                },
                {
                    taskId: row2.id,
                    principalKind: "account",
                    accountId: peer.id,
                    accessLevel: "edit",
                    createdByAccountId: owner.id,
                },
                {
                    taskId: row3.id,
                    principalKind: "account",
                    accountId: otherViewer.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            ],
        });

        const ownerEnv1 = sealEncryptedDataKeyEnvelopeV1({
            purpose: "task",
            suite: "legacy",
            dataKey: dataKey1,
            recipientPublicKey: owner.contentPublicKey,
            randomBytes: tweetnacl.randomBytes,
        });
        const peerOtherEnv1 = sealEncryptedDataKeyEnvelopeV1({
            purpose: "task",
            suite: "other",
            dataKey: dataKey1,
            recipientPublicKey: peer.xWingPublicKey!,
            kem,
            randomBytes: tweetnacl.randomBytes,
        });

        const ownerEnv2 = sealEncryptedDataKeyEnvelopeV1({
            purpose: "task",
            suite: "legacy",
            dataKey: dataKey2,
            recipientPublicKey: owner.contentPublicKey,
            randomBytes: tweetnacl.randomBytes,
        });
        const peerLegacyEnv2 = sealEncryptedDataKeyEnvelopeV1({
            purpose: "task",
            suite: "legacy",
            dataKey: dataKey2,
            recipientPublicKey: peer.contentPublicKey,
            randomBytes: tweetnacl.randomBytes,
        });

        await db.taskKeyEnvelope.createMany({
            data: [
                {
                    taskId: row1.id,
                    recipientAccountId: owner.id,
                    encryptedDataKey: ownerEnv1,
                    recipientContentPublicKeyFingerprint: owner.classicalFingerprint,
                },
                {
                    taskId: row1.id,
                    recipientAccountId: peer.id,
                    encryptedDataKey: peerOtherEnv1,
                    recipientContentPublicKeyFingerprint: peer.pqBindingFingerprint!,
                },
                {
                    taskId: row2.id,
                    recipientAccountId: owner.id,
                    encryptedDataKey: ownerEnv2,
                    recipientContentPublicKeyFingerprint: owner.classicalFingerprint,
                },
                {
                    taskId: row2.id,
                    recipientAccountId: peer.id,
                    encryptedDataKey: peerLegacyEnv2,
                    recipientContentPublicKeyFingerprint: peer.classicalFingerprint,
                },
            ],
        });

        // 1. Canonical single-task censuses from taskAccessService.
        const [canonical1, canonical2, canonical3] = await inReadSnapshot(async (tx) => {
            const c1 = await readTaskRecipientCensusInTx(tx, {
                actorAccountId: owner.id,
                ownerAccountId: owner.id,
                taskId: task1Id,
            });
            const c2 = await readTaskRecipientCensusInTx(tx, {
                actorAccountId: owner.id,
                ownerAccountId: owner.id,
                taskId: task2Id,
            });
            const c3 = await readTaskRecipientCensusInTx(tx, {
                actorAccountId: owner.id,
                ownerAccountId: owner.id,
                taskId: task3Id,
            });
            return [c1, c2, c3] as const;
        });

        expect(canonical1.ok).toBe(true);
        expect(canonical2.ok).toBe(true);
        expect(canonical3.ok).toBe(true);
        if (!canonical1.ok || !canonical2.ok || !canonical3.ok) throw new Error("Expected canonical censuses");

        const { taskId: _t1, ...expectedResource1 } = canonical1.value;
        const { taskId: _t2, ...expectedResource2 } = canonical2.value;
        const { taskId: _t3, ...expectedResource3 } = canonical3.value;

        // The current request can prepare T2 even though only T1 has a current envelope.
        const canonicalPeer1 = expectedResource1.recipients.find((r) => r.recipientAccountId === peer.id)!;
        expect(canonicalPeer1.contentPublicKeyFingerprint).toBe(peer.pqBindingFingerprint);
        expect(canonicalPeer1.signedXWingRecipient).toBeDefined();
        expect(canonicalPeer1.encryptedDataKey).toBe(privacyKit.encodeBase64(peerOtherEnv1));

        const canonicalPeer2 = expectedResource2.recipients.find((r) => r.recipientAccountId === peer.id)!;
        expect(canonicalPeer2.contentPublicKeyFingerprint).toBe(peer.pqBindingFingerprint);
        expect(canonicalPeer2.signedXWingRecipient).toBeDefined();
        expect(canonicalPeer2.encryptedDataKey).toBeNull();
        expect(expectedResource3.recipients.map(recipient => recipient.recipientAccountId).sort())
            .toEqual([owner.id, otherViewer.id].sort());

        const historical = await inReadSnapshot(tx => readTaskRecipientCensusInTx(tx, {
            actorAccountId: peer.id, ownerAccountId: owner.id, taskId: task2Id,
        }));
        expect(historical).toMatchObject({ ok: true, value: {
            callerDataEncryptionKey: privacyKit.encodeBase64(peerLegacyEnv2),
        } });

        // 2. Batch migration inventory must match canonical single-task census field-for-field on every task
        //    while remaining O(1) in query count (no N+1).
        const inventory = await inReadSnapshot(async (tx) => {
            const observed = observePrismaReads(tx, ["userKVStore", "account", "taskKeyEnvelope"]);
            const res = await readTaskAccountEncryptionInventoryInTx(observed.tx, owner.id);
            expect(observed.reads.filter((r) => r === "userKVStore.findFirst")).toHaveLength(0);
            expect(observed.reads.filter((r) => r === "userKVStore.findMany").length).toBeLessThanOrEqual(2);
            expect(observed.reads.filter((r) => r === "taskKeyEnvelope.findMany")).toHaveLength(1);
            // 1 readiness findMany + 1 current-recipient findMany across the whole batch.
            expect(observed.reads.filter((r) => r === "account.findMany").length).toBeLessThanOrEqual(2);
            return res;
        });

        const item1 = inventory.items.find((i) => i.key === `todo.${task1Id}`);
        const item2 = inventory.items.find((i) => i.key === `todo.${task2Id}`);
        const item3 = inventory.items.find((i) => i.key === `todo.${task3Id}`);

        expect(item1?.resource).toEqual(expectedResource1);
        expect(item2?.resource).toEqual(expectedResource2);
        expect(item3?.resource).toEqual(expectedResource3);

        // Only the promoted Task with a predecessor wrap owes the peer a new envelope.
        const owed = await inReadSnapshot((tx) => listOwedTaskRecipientCensusesInTx(tx, owner.id));
        expect(owed.items.map(item => ({
            taskId: item.taskId, recipientIds: item.recipients.map(recipient => recipient.recipientAccountId),
        }))).toEqual([{ taskId: task2Id, recipientIds: [peer.id] }]);
    });
});
