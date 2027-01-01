import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AccountNoticeArtifactBodyV1Schema } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { createAccountScopedCryptoMaterialSnapshotV1 } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { openBoxBundle } from "@happier-dev/protocol/crypto/boxBundle";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { openXWingBoxV1 } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { PluginWebhookDeliveryContentV1Schema } from "@happier-dev/protocol/plugins/webhooks/deliveryV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { signMachineInstallationBindingV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";
import { prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1 } from "@happier-dev/protocol/workflows/workflowRunDataKeyV1";
import { projectVerifiedOtherResourceRecipientV1, resolveVerifiedResourceRecipientV1,
    sealAccountRecipientDataKey, sealResourceRecipientKeyEnvelopesV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { verifyAccountPqCurrentBinding } from "@happier-dev/protocol/crypto/accountPqCurrentBinding";
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema,
    SavedSecretResourceRecipientEnvelopeV1Schema } from "@happier-dev/protocol/account/settings/savedSecretCatalogV1";
import { readAccountPqModeConversionBindingInTx, readCurrentAccountPqBindingInTx,
    readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx, readResourceRecipientEnvelopeRejectionV1,
    readTargetOwnerRecipientEnvelopeRejectionV1 } from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import tweetnacl from "tweetnacl";

import { readArtifactAccountEncryptionMigrationInventoryInTx } from "@/app/artifacts/artifactAccountEncryptionMigrationInventory";
import { commitArtifactRecipientKeyEnvelopesInTx } from "@/app/artifacts/artifactAccessService";
import { projectCurrentResourceRecipientEnvelope, projectResourceRecipientCensusRow, projectResourceRecipientEnvelope,
    validateResourceAccountEncryptionMigrationKeysInTx, validateResourceRecipientKeyEnvelopes } from "@/app/teams/resourceGrantAccess";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { RECIPIENT_READINESS_SELECT } from "@/app/session/encryption/sessionDataKeyRecipientProjection";
import { ResourceCurrentAccountRecipientV1Schema, ResourceRecipientCensusRowV1Schema } from "@happier-dev/protocol/teams/resourceGrantAccessV1";
import { writeAccountNotice } from "@/app/activity/writeAccountNotice";
import { createPluginWebhookStoredEnvelopeV1 } from "@/app/plugins/webhooks/storedEnvelope";
import { readAccountSealRecipientInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { readWorkflowRunKeyProjectionInTx, readWorkflowRunRecipientCensusInTx, storeWorkflowRunInitialKeyEnvelopesInTx } from "@/app/workflows/workflowRunAccess";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqliteTransactionModes } from "@/testkit/observeSqliteRequests";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";


/** Ruling 4 (PQC round 4): after an Account rotates, nothing the Home seals reaches the retired key. */
describe("Home-written seals after Account recovery key rotation", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-server-seals-rotation-", initAuth: true, initEncrypt: true, env: {
            HAPPIER_SERVER_IDENTITY_ID: "srv_server_seals_rotation",
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("projects the independent signing pin only for the exact current Machine installation", async () => {
        const seed = 63;
        const { accountId } = await createRotatedE2eeAccount({ seed });
        const accountBinding = await inReadSnapshot(tx => readCurrentAccountPqBindingInTx(tx, accountId));
        if (!accountBinding) throw new Error("Expected an enrolled Account");
        const { homeId, mlDsa65Pk } = accountBinding.binding;
        const scope = { accountId, machineId: randomUUID(), installationId: randomUUID() };
        const installationMlDsa65PublicKey = new Uint8Array(installationKeyPairFixture().publicKey);
        const installationRecipient = await createXWingDraft11Recipient(randomBytes(32));
        const installationXWingPublicKey = new Uint8Array(installationRecipient.publicKey);
        installationRecipient.secretKey.fill(0);
        const installationMlDsa65Pk = encodeBase64(installationMlDsa65PublicKey, "base64url");
        const installationXWingPk = encodeBase64(installationXWingPublicKey, "base64url");
        const binding = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId, ...scope, installationMlDsa65Pk, installationXWingPk },
            recoverySecret: new Uint8Array(32).fill(seed + 12), accountMlDsa65Pk: mlDsa65Pk, randomBytes,
        });
        if (!binding) throw new Error("Expected a signed installation binding");
        await db.machine.create({ data: { id: scope.machineId, accountId, installationId: scope.installationId,
            metadata: "", installationMlDsa65PublicKey, installationXWingPublicKey, installationBinding: binding } });
        const read = (installation?: typeof scope) => inReadSnapshot(async tx =>
            (await readCurrentAccountResourceRecipientsInTx(tx, [accountId], installation)).get(accountId));
        const current = await read(scope);
        if (!current) throw new Error("Expected the Account recipient");
        const { recipient: _recipient, ...record } = current;
        expect(ResourceCurrentAccountRecipientV1Schema.parse(record).installation).toEqual(binding);
        expect(current.recipientEd25519Pk).not.toBe(installationMlDsa65Pk);
        expect((await read())?.installation).toBeUndefined();
        expect((await read({ ...scope, installationId: randomUUID() }))?.installation).toBeUndefined();
        expect((await read({ ...scope, accountId: randomUUID() }))?.installation).toBeUndefined();

        await db.machine.update({ where: { id: scope.machineId }, data: { installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        expect((await read(scope))?.installation).toBeUndefined();
    });

    it("publishes the signed recipient for the admitted audience and admits only its current envelope", async () => {
        const { accountId, currentRecipient, retiredContent } = await createRotatedE2eeAccount({ seed: 39 });
        const census = await inReadSnapshot(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, { ownerAccountId: accountId }));
        expect(census.recipients).toHaveLength(1);
        const { signedXWingRecipient, recipientEd25519Pk } = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse(census.recipients[0]);
        expect(signedXWingRecipient).toMatchObject({ binding: { v: 2, accountId } });
        const { publicKey } = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { publicKey: true } });
        expect(recipientEd25519Pk).toBe(encodeBase64(Buffer.from(publicKey!, "hex"), "base64url"));
        const proof = await verifyAccountPqCurrentBinding(signedXWingRecipient, {
            homeId: "srv_server_seals_rotation", accountId, ed25519Pk: encodeBase64(Buffer.from(publicKey!, "hex"), "base64url"),
        });
        if (!proof) throw new Error("Expected a verified Account recipient");
        const dataKey = tweetnacl.randomBytes(32);
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: "other", recipient: projectVerifiedOtherResourceRecipientV1(proof.binding) },
            purpose: "saved-secret", dataKey, randomBytes: tweetnacl.randomBytes });
        const { recipientAccountId, ...wireEnvelope } = envelope;
        expect(SavedSecretResourceRecipientEnvelopeV1Schema.parse(wireEnvelope)).toEqual(wireEnvelope);
        const sealed = decodeBase64(envelope.encryptedDataKey);
        expect(openEncryptedDataKeyEnvelopeV1({ envelope: sealed, recipient: currentRecipient,
            purpose: "saved-secret", kem: await loadXWingDraft11() })).toEqual(dataKey);
        expect(openEncryptedDataKeyEnvelopeV1({ envelope: sealed, recipientSecretKeyOrSeed: retiredContent.secretKey })).toBeNull();
        const envelopes = [{ accountId: recipientAccountId, encryptedDataKey: sealed,
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint }];
        expect(readResourceRecipientEnvelopeRejectionV1({ envelopes, recipientsById: census.accountsById })).toBeNull();
        await expect(sealAccountRecipientDataKey({ recipient: { kind: "legacy", recipientAccountId,
            contentPublicKey: retiredContent.publicKey, contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(retiredContent.publicKey) },
            purpose: "saved-secret", dataKey, randomBytes: tweetnacl.randomBytes,
        })).rejects.toMatchObject({ code: "recipient_key_unavailable", reason: "update_required" });
        const legacy = sealEncryptedDataKeyEnvelopeV1({ suite: "legacy", purpose: "saved-secret", dataKey,
            recipientPublicKey: retiredContent.publicKey, randomBytes: tweetnacl.randomBytes });
        expect(readResourceRecipientEnvelopeRejectionV1({ envelopes: [{ ...envelopes[0]!, encryptedDataKey: legacy }],
            recipientsById: census.accountsById })).toBe("malformed_envelope");
        expect(readResourceRecipientEnvelopeRejectionV1({ envelopes: [{
            ...envelopes[0]!, recipientContentPublicKeyFingerprint: "content-public-key-sha256:stale",
        }], recipientsById: census.accountsById })).toBe("fingerprint_mismatch");
    });

    it("admits a conversion envelope against the verified target binding while the persisted Account is Plain", async () => {
        const { accountId } = await createRotatedE2eeAccount({ seed: 40 });
        const current = await inReadSnapshot(tx => readCurrentAccountPqBindingInTx(tx, accountId));
        if (!current) throw new Error("Expected an enrolled Account");
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
        await expect(inReadSnapshot(tx => readCurrentAccountPqBindingInTx(tx, accountId))).resolves.toBeNull();
        await expect(inReadSnapshot(tx => readAccountPqModeConversionBindingInTx(tx, accountId, {
            ...current.proof, possessionSignature: "invalid-proof",
        }))).resolves.toBeNull();
        const target = await inReadSnapshot(tx => readAccountPqModeConversionBindingInTx(tx, accountId, current.proof));
        if (!target) throw new Error("Expected the retained conversion binding");
        const targetRecipient = projectVerifiedOtherResourceRecipientV1(target.binding);
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: "other", recipient: targetRecipient },
            purpose: "saved-secret", dataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes });
        const input = {
            ownerAccountId: accountId,
            ownerContentPublicKeyFingerprint: "content-public-key-sha256:classical",
            envelopes: [{ accountId, encryptedDataKey: decodeBase64(envelope.encryptedDataKey),
                recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint }],
        };
        expect(readTargetOwnerRecipientEnvelopeRejectionV1({ ...input, targetRecipient })).toBeNull();
        expect(readTargetOwnerRecipientEnvelopeRejectionV1(input)).toBe("key_unavailable");
        await expect(inReadSnapshot(tx => validateResourceAccountEncryptionMigrationKeysInTx(tx, {
            ownerAccountId: accountId, toMode: "e2ee", targetRecipient, recipients: [], recipientKeyEnvelopes: [envelope],
        }))).resolves.toBe(true);
        await expect(inReadSnapshot(tx => validateResourceAccountEncryptionMigrationKeysInTx(tx, {
            ownerAccountId: accountId, toMode: "e2ee", recipients: [], recipientKeyEnvelopes: [envelope],
        }))).resolves.toBe(false);
    });

    it("commits an admitted shared resource OTHER key through the common Home write filter", async () => {
        const owner = await createRotatedE2eeAccount({ seed: 56 });
        const receiver = await createRotatedE2eeAccount({ seed: 57 });
        const admitted = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId, receiver.accountId]));
        const currentRecipient = admitted.get(receiver.accountId);
        if (!currentRecipient) throw new Error("Expected an enrolled receiver");
        const account = await db.account.findUniqueOrThrow({ where: { id: receiver.accountId }, select: RECIPIENT_READINESS_SELECT });
        const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
        const access = { ownerAccountId: owner.accountId, level: "owner", encryptionMode: "e2ee" } as const;
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKey = sealEncryptedDataKeyEnvelopeV1({ suite: "legacy", purpose: "artifact", dataKey,
            recipientPublicKey: owner.retiredContent.publicKey, randomBytes: tweetnacl.randomBytes });
        const historical = {
            encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ suite: "legacy", purpose: "artifact", dataKey,
                recipientPublicKey: receiver.retiredContent.publicKey, randomBytes: tweetnacl.randomBytes }),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(receiver.retiredContent.publicKey),
        };
        expect(projectResourceRecipientEnvelope(account, historical, readiness, currentRecipient)).toEqual(historical.encryptedDataKey);
        expect(projectCurrentResourceRecipientEnvelope(account, historical, readiness, currentRecipient)).toBeNull();
        const census = ResourceRecipientCensusRowV1Schema.parse(projectResourceRecipientCensusRow({
            access, ownerDataEncryptionKey: ownerKey, account, readiness, currentRecipient, envelope: historical,
        }));
        expect(census.encryptedDataKey).toBeNull();
        expect(census.recipientEd25519Pk).toBe(encodeBase64(Buffer.from(account.publicKey!, "hex"), "base64url"));
        const homeId = "srv_server_seals_rotation";
        const input = { ...census, homeId, accountId: receiver.accountId };
        await expect(resolveVerifiedResourceRecipientV1(input)).resolves.toEqual(currentRecipient.recipient);
        await expect(resolveVerifiedResourceRecipientV1({ ...input, recipientEd25519Pk: admitted.get(owner.accountId)!.recipientEd25519Pk }))
            .resolves.toBeNull();
        const fanout = { recipients: [census], purpose: "artifact" as const, homeId, dataKey, randomBytes: tweetnacl.randomBytes, admits: () => true,
            actor: { accountId: owner.accountId } };
        const [envelope] = await sealResourceRecipientKeyEnvelopesV1(fanout);
        if (!envelope) throw new Error("Expected the shared sealer to fill the missing receipt");
        await expect(sealResourceRecipientKeyEnvelopesV1({ ...fanout, recipients: [{ ...census, recipientEd25519Pk: undefined }] }))
            .rejects.toMatchObject({ code: "recipient_key_unavailable" });
        expect(validateResourceRecipientKeyEnvelopes([envelope])).toBe(true);
        const artifact = await db.artifact.create({ data: {
            id: crypto.randomUUID(), accountId: owner.accountId, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: ownerKey,
        } });
        await db.artifactGrant.create({ data: { principalKind: "account", artifactId: artifact.id,
            accountId: receiver.accountId, accessLevel: "view", createdByAccountId: owner.accountId } });
        const commit = (item: typeof envelope) => inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, {
            actorAccountId: owner.accountId, artifactId: artifact.id, expectedDataEncryptionKey: encodeBase64(ownerKey),
            recipientKeyEnvelopes: [item],
        }));
        await expect(commit({ ...envelope, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(receiver.retiredContent.publicKey) }))
            .resolves.toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [receiver.accountId] } });
        await expect(commit({ ...envelope, ...historical, encryptedDataKey: encodeBase64(historical.encryptedDataKey) }))
            .resolves.toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [receiver.accountId] } });
        await expect(commit(envelope)).resolves.toMatchObject({
            ok: true, value: { appliedRecipientAccountIds: [receiver.accountId], skippedRecipientAccountIds: [] },
        });
        const row = await db.artifactKeyEnvelope.findFirstOrThrow({ where: { artifactId: artifact.id, recipientAccountId: receiver.accountId } });
        expect(openEncryptedDataKeyEnvelopeV1({ envelope: row.encryptedDataKey, recipient: receiver.currentRecipient,
            purpose: "artifact", kem: await loadXWingDraft11() })).toEqual(dataKey);
        expect(projectCurrentResourceRecipientEnvelope(account, row, readiness, currentRecipient)).toEqual(new Uint8Array(row.encryptedDataKey));
        await db.artifactGrant.deleteMany({ where: { artifactId: artifact.id } });
        await expect(commit(envelope)).resolves.toMatchObject({
            ok: true, value: { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [receiver.accountId] },
        });
    });

    it("delivers an Account notice that only the current Account key opens", async () => {
        const rotated = await createRotatedE2eeAccount({ seed: 41 });
        const body = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source: { kind: "host", topic: "account_sign_in" },
            type: "update", resolved: false, signInId: "sign-in-after-rotation" });
        const { result: artifactId, readSnapshots, writeTransactions } = await captureSqliteTransactionModes("Account",
            () => writeAccountNotice({ accountId: rotated.accountId, title: "New sign-in", body, logModule: "test" }));
        expect(readSnapshots).toBe(0);
        expect(writeTransactions).toBe(1);
        expect(artifactId).not.toBeNull();
        const inventory = await inReadSnapshot(tx => readArtifactAccountEncryptionMigrationInventoryInTx({
            tx, accountId: rotated.accountId, limit: 10,
        }));
        const notice = inventory?.items.find(item => item.id === artifactId);
        if (!notice) throw new Error("Missing the Home notice from the conversion inventory");
        const envelope = decodeBase64(notice.dataEncryptionKey);
        const kem = await loadXWingDraft11();
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: rotated.retiredContent.secretKey })).toBeNull();
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipient: rotated.currentRecipient,
            purpose: "artifact", kem })).toBeNull();
        expect(notice).toMatchObject({ dataKeyPurpose: "account-notice" });
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipient: rotated.currentRecipient,
            purpose: "account-notice", kem })).toHaveLength(32);
    });

    it("seals webhook delivery content to the current Account key", async () => {
        const rotated = await createRotatedE2eeAccount({ seed: 43 });
        const content = PluginWebhookDeliveryContentV1Schema.parse({ v: 1, receivedAtMs: 1, contentType: "application/json",
            headers: [], rawBodyBytes: 2, rawBodyBase64: "e30=", verified: { verifier: "capabilityUrl_v1", providerDeliveryId: "d-1" } });
        const recipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, rotated.accountId));
        const stored = await createPluginWebhookStoredEnvelopeV1({ recipient, content });
        if (!stored.ok || stored.envelope.t === "plain") throw new Error("Expected sealed webhook content");
        const sealed = decodeBase64(stored.envelope.c, "base64");
        expect(openBoxBundle({ bundle: sealed, recipientSecretKeyOrSeed: rotated.retiredContent.secretKey })).toBeNull();
        expect(openXWingBoxV1({ envelope: sealed, recipient: rotated.currentRecipient, purpose: "webhook-delivery",
            context: new Uint8Array(0), kem: await loadXWingDraft11() })).not.toBeNull();
    });

    it("admits and projects a Workflow Run owner key for the current signed Account recipient", async () => {
        const { accountId, rotatedRoot, retiredContent } = await createRotatedE2eeAccount({ seed: 47 });
        const now = new Date();
        const createRun = (id: string) => db.automationRun.create({ data: {
            id, accountId, originKind: "direct", causeKind: null, state: "queued", scheduledAt: now, dueAt: now,
            workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "opaque-to-key-storage",
        } });
        const runId = crypto.randomUUID();
        const admission = { actorAccountId: accountId, runId, sourceArtifactId: null, visibleTeamId: null, encryptionMode: "e2ee" as const };
        const census = await inReadSnapshot(tx => readWorkflowRunRecipientCensusInTx(tx, admission));
        const { mode, contentKeyFingerprint, version } = census.ownerAccountCurrentness;
        if (mode !== "e2ee" || contentKeyFingerprint === null) throw new Error("Expected the rotated Account witness");
        const encryption = { kind: "available" as const, witness: { mode, contentKeyFingerprint, version },
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee", material: {
                type: "legacy", secret: tweetnacl.randomBytes(32), legacyContentKey: retiredContent.secretKey, contentRoot: rotatedRoot,
            } }) };
        const dataKey = tweetnacl.randomBytes(32);
        const retired = {
            recipientAccountId: accountId,
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(retiredContent.publicKey),
            encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: "workflow-run", suite: "legacy",
                dataKey, recipientPublicKey: retiredContent.publicKey, randomBytes: tweetnacl.randomBytes })),
        };
        await createRun(runId);
        await expect(inTx(tx => storeWorkflowRunInitialKeyEnvelopesInTx(tx,
            { ...admission, recipientKeyEnvelopes: [retired] }))).rejects.toMatchObject({ code: "content_unavailable" });

        // A retained classical row remains available to the owner after rotation.
        const historical = await createRun(crypto.randomUUID());
        await db.workflowRunDataKeyEnvelope.create({ data: { ...retired, runId: historical.id, encryptedDataKey: decodeBase64(retired.encryptedDataKey) } });
        const oldCensus = await inReadSnapshot(tx => readWorkflowRunKeyProjectionInTx(tx, { actorAccountId: accountId, runId: historical.id }));
        expect(oldCensus.callerDataEncryptionKey).toBe(retired.encryptedDataKey);
        await expect(resolveWorkflowRunDataKeyV1({ encryption, census: oldCensus })).resolves.toMatchObject({
            kind: "available", encryption: { runCrypto: { mode: "e2ee", runDataKey: dataKey } },
        });

        const { runCrypto, recipientKeyEnvelopes } = await prepareWorkflowRunDataKeyV1({ accountId, encryption, census, randomBytes: tweetnacl.randomBytes });
        await inTx(tx => storeWorkflowRunInitialKeyEnvelopesInTx(tx, { ...admission, recipientKeyEnvelopes }));
        const stored = await inReadSnapshot(tx => readWorkflowRunKeyProjectionInTx(tx, admission));
        expect(stored.callerDataEncryptionKey).toBe(recipientKeyEnvelopes[0].encryptedDataKey);
        await expect(resolveWorkflowRunDataKeyV1({ encryption, census: stored })).resolves.toMatchObject({
            kind: "available", encryption: { runCrypto },
        });
    });
});
