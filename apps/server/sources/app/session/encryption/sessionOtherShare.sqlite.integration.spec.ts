import { randomBytes } from "node:crypto";
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { computeMachineOwnerEnvelopeFingerprintV1 } from "@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1";
import { joinArtifactSignedInLinkAccessInTx } from "@/app/artifacts/artifactAccessService";
import { commitMachineRecipientKeyEnvelopesInTx, setMachineAccessGrantInTx } from "@/app/machines/machineAccess";
import { storeWorkflowRunInitialKeyEnvelopesInTx } from "@/app/workflows/workflowRunAccess";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { computeAccountPqBindingDigestV1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from "@happier-dev/protocol/auth/accountRecoveryRotation";
import { sealAccountRecoveryHistoryV1 } from "@happier-dev/protocol/auth/recoveryHistoryV1";
import { verifyAccountPqCurrentBinding } from "@happier-dev/protocol/crypto/accountPqCurrentBinding";
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput, verifyAccountPqEnrollmentV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, projectVerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { validateInitialDiscussionGrantsInTx } from "@/app/discussions/accessService";
import { admitAccountPqEnrollmentInTx } from "@/app/encryption/accountContentKeyAdmission";
import { resolveEffectiveSessionAccess } from "@/app/session/access/sessionAccess";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { registerSessionAccessGrantRoutes } from "@/app/api/routes/session/registerSessionAccessGrantRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { readSessionDataKeyEnvelopeInTx, writeSessionDataKeyEnvelopeInTx } from "./sessionDataKeyEnvelopePersistence";
import { applySessionDataKeyEnvelopes } from "./sessionDataKeyEnvelopeService";

vi.mock("@happier-dev/protocol/crypto/pqcWriterActivation", () => ({ pqcWriterActivationEnabled: true }));

describe("protected Session share", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-session-other-share-", initAuth: false });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it("commits an admitted Account OTHER tuple with access and requires the current binding on regrant", async () => {
        const ownerClassicalKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(ownerClassicalKeys.publicKey), encryptionMode: "e2ee" } });
        const signer = tweetnacl.sign.keyPair();
        const legacyContentKeys = tweetnacl.box.keyPair();
        const legacyContentPublicKey = legacyContentKeys.publicKey;
        const recipient = await db.account.create({ data: {
            publicKey: Buffer.from(signer.publicKey).toString("hex"),
            encryptionMode: "e2ee",
            contentPublicKey: Buffer.from(legacyContentPublicKey),
            contentPublicKeySig: signAccountContentKeyBindingV1({
                contentPublicKey: legacyContentPublicKey, accountSigningSecretKey: signer.secretKey,
            }),
        } });
        await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: "other-share", metadata: "{}",
            encryptionMode: "e2ee", currentStorageState: "hosted" } });
        const homeId = await getOrCreateServerIdentityId();
        const mlDsaSeed = tweetnacl.randomBytes(32);
        const xWingRecipient = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
        const mlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(mlDsaSeed), "base64url");
        const prepare = await inTx(tx => admitAccountPqEnrollmentInTx(tx, recipient.id, { operation: "prepare_pq_enrollment" }));
        if (prepare.status !== "ready") throw new Error("Missing recipient enrollment facts");
        expect(prepare.homeId).toBe(homeId);
        const binding = { v: 1 as const, homeId, accountId: recipient.id, ed25519Pk: prepare.ed25519Pk,
            predecessorInstallations: prepare.predecessorInstallations, mlDsa65Pk,
            xWingDraft11Pk: encodeBase64(xWingRecipient.publicKey, "base64url") };
        const admitted = await inTx(async tx => admitAccountPqEnrollmentInTx(tx, recipient.id, {
            operation: "enroll_pq",
            mlDsa65Pk,
            xWingDraft11Pk: binding.xWingDraft11Pk,
            incumbentSignature: encodeBase64(tweetnacl.sign.detached(
                createAccountPqEnrollmentSigningInput(binding), signer.secretKey), "base64url"),
            possessionSignature: encodeBase64(await signAccountMlDsa65(
                createAccountPqPossessionSigningInput(binding), mlDsaSeed, randomBytes), "base64url"),
        }));
        if (admitted.status !== "enrolled") throw new Error("Could not write signed recipient enrollment");

        const dataKey = tweetnacl.randomBytes(32);
        const ownerContentRoot = tweetnacl.randomBytes(32);
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
            suite: "self", purpose: "session", contentRoot: ownerContentRoot, dataKey, randomBytes: tweetnacl.randomBytes,
        });
        expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, {
            sessionId: session.id, recipientAccountId: owner.id, suite: "self",
            encryptedDataKey: ownerEnvelope, markRecipientChanged: false,
        }))).toEqual({ ok: true });

        const ownerStoredEnvelope = await inTx(tx => readSessionDataKeyEnvelopeInTx(tx, {
            sessionId: session.id, recipientAccountId: owner.id,
        }));
        const ownerOpenedKey = ownerStoredEnvelope && openEncryptedDataKeyEnvelopeV1({
            envelope: ownerStoredEnvelope, contentRoot: ownerContentRoot, purpose: "session",
        });
        if (!ownerOpenedKey) throw new Error("Could not open the owner SELF tuple");
        await withAuthenticatedTestApp(registerSessionAccessGrantRoutes, async app => {
            const post = (operation: "list" | "set" | "remove", body: object, actorAccountId = owner.id) => app.inject({
                method: "POST", url: `/v2/sessions/access-grants/${operation}`,
                headers: { "x-test-user-id": actorAccountId, "x-happier-account-stored-content-protocol": "2" },
                payload: { sessionId: session.id, ...body },
            });
            const ordinary = await post("list", { recipientAccountId: recipient.id });
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect(ordinary.body).not.toContain("pqEnrollment");
            const prepareBody = { recipientAccountId: recipient.id, prepareRecipientEnvelope: true };
            expect((await post("list", { prepareRecipientEnvelope: true })).statusCode).toBe(400);
            const preparation = await post("list", prepareBody);
            expect(preparation.statusCode, preparation.body).toBe(200);
            expect(preparation.json()).toStrictEqual({
                recipientAccountId: recipient.id, recipientEd25519Pk: prepare.ed25519Pk, pqEnrollment: admitted.enrollment,
            });
            const verified = await verifyAccountPqEnrollmentV1(preparation.json().pqEnrollment, {
                homeId, accountId: recipient.id, ed25519Pk: prepare.ed25519Pk,
            });
            if (!verified) throw new Error("Missing verified preparation");
            const kem = await loadXWingDraft11();
            const recipientProjection = projectVerifiedOtherResourceRecipientV1(verified.binding);
            const grant = { subject: { kind: "account", accountId: recipient.id }, accessLevel: "view", canApprovePermissions: false };
            const seal = () => {
                const { encryptedDataKey, recipientContentPublicKeyFingerprint } = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                    recipient: recipientProjection, dataKey: ownerOpenedKey, kem, purpose: "session", randomBytes: tweetnacl.randomBytes,
                });
                return { v: 1, encryptedDataKey, recipientContentPublicKeyFingerprint };
            };
            const read = () => inTx(tx => resolveEffectiveSessionAccess(tx, {
                authentication: createPresentUserSessionAccessAuthentication(), accountId: recipient.id, sessionId: session.id,
            }));
            const readStoredEnvelope = () => db.sessionDataKeyEnvelope.findUniqueOrThrow({
                where: { sessionId_recipientAccountId: { sessionId: session.id, recipientAccountId: recipient.id } },
            });
            const v0 = sealEncryptedDataKeyEnvelopeV1({
                recipientPublicKey: legacyContentPublicKey, dataKey: ownerOpenedKey, randomBytes: tweetnacl.randomBytes,
            });
            const predecessor = await post("set", { ...grant, accountEnvelopeInput: { v: 1, encryptedDataKey: encodeBase64(v0, "base64") } });
            expect(predecessor.statusCode, predecessor.body).toBe(400);
            expect(await read()).toBeNull();

            const other = seal();
            const stale = await post("set", { ...grant, accountEnvelopeInput: {
                ...other, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(new Uint8Array(32).fill(41)),
            } });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: "recipient_changed" });
            expect(await read()).toBeNull();
            const written = await post("set", { ...grant, accountEnvelopeInput: other });
            expect(written.statusCode, written.body).toBe(200);
            expect(await read()).toMatchObject({ capabilities: { readTranscript: true } });
            const forbidden = await post("list", prepareBody, recipient.id);
            expect(forbidden.statusCode, forbidden.body).toBe(403);
            const stored = await readStoredEnvelope();
            expect(openEncryptedDataKeyEnvelopeV1({
                envelope: stored.encryptedDataKey, recipient: xWingRecipient, kem, purpose: "session",
            })).toEqual(dataKey);

            expect((await post("remove", { subject: grant.subject })).statusCode).toBe(200);
            expect(await read()).toBeNull();
            expect((await readStoredEnvelope()).encryptedDataKey).toEqual(stored.encryptedDataKey);
            const bare = await post("set", grant);
            expect(bare.statusCode, bare.body).toBe(400);
            expect(bare.json()).toEqual({ error: "recipient_envelope_required" });
            expect((await post("set", { ...grant, accountEnvelopeInput: seal() })).statusCode).toBe(200);
            expect(await read()).toMatchObject({ capabilities: { readTranscript: true } });

            expect((await post("remove", { subject: grant.subject })).statusCode).toBe(200);
            const predecessorSession = await db.session.create({ data: {
                accountId: owner.id, tag: "predecessor-session-repair", metadata: "{}",
                encryptionMode: "e2ee", currentStorageState: "hosted",
            } });
            const predecessorOwnerEnvelope = sealEncryptedDataKeyEnvelopeV1({
                dataKey, recipientPublicKey: ownerClassicalKeys.publicKey, randomBytes,
            });
            expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, {
                sessionId: predecessorSession.id, recipientAccountId: owner.id, encryptedDataKey: predecessorOwnerEnvelope,
                markRecipientChanged: false,
            }))).toEqual({ ok: true });
            const predecessorGrant = await post("set", { ...grant, sessionId: predecessorSession.id, accountEnvelopeInput: {
                v: 1, encryptedDataKey: encodeBase64(v0),
            } });
            expect(predecessorGrant.statusCode, predecessorGrant.body).toBe(200);
            const rotatedMlDsaSeed = tweetnacl.randomBytes(32);
            const rotatedRecipient = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
            const rotatedMlDsaKey = await deriveAccountMlDsa65PublicKey(rotatedMlDsaSeed);
            const recoverySecret = tweetnacl.randomBytes(32);
            const history = sealAccountRecoveryHistoryV1({
                scope: { homeId, accountId: recipient.id, locator: signer.publicKey },
                recoverySecret, legacyContentKey: legacyContentKeys.secretKey,
                legacySecretboxKey: signer.secretKey.subarray(0, 32), predecessorContentRoots: [tweetnacl.randomBytes(32)],
                randomBytes: tweetnacl.randomBytes,
            });
            const rotatedBinding = {
                v: 2 as const, homeId, accountId: recipient.id, ed25519Pk: prepare.ed25519Pk,
                mlDsa65Pk: encodeBase64(rotatedMlDsaKey, "base64url"),
                xWingDraft11Pk: encodeBase64(rotatedRecipient.publicKey, "base64url"),
                previousBindingDigest: computeAccountPqBindingDigestV1(admitted.enrollment),
                historyDigest: computeAccountRecoveryHistoryDigestV1(history),
                expectedPasswordRevision: null, passwordEnvelopeDigest: null,
            };
            const rotatedProof = { binding: rotatedBinding, possessionSignature: encodeBase64(await signAccountMlDsa65(
                createAccountRecoveryRotationPossessionSigningInputV1(rotatedBinding), rotatedMlDsaSeed, randomBytes,
            ), "base64url") };
            // Supply the durable output of Account rotation while exercising the real grant HTTP routes.
            await db.account.update({ where: { id: recipient.id }, data: {
                pqRecoveryRotationProofV1: rotatedProof, pqRecoveryHistoryCapsule: Buffer.from(history),
                pqSigningPublicKey: Buffer.from(rotatedMlDsaKey), xWingContentPublicKey: Buffer.from(rotatedRecipient.publicKey),
            } });
            const rotatedContentRoot = deriveAccountContentRootV2(recoverySecret);
            const rotatedMaterial = { type: "legacy" as const, secret: recoverySecret,
                contentRoot: rotatedContentRoot, legacyContentKey: legacyContentKeys.secretKey };
            for (const kind of ["account_settings", "project_setup_trust", "plugin_collection_private_payload"] as const) {
                const input = { kind, material: rotatedMaterial, payload: { retained: false }, randomBytes };
                const current = sealAccountScopedBlobCiphertext({ ...input, accountScopedWriteV2At: 1 });
                expect(openAccountScopedBlobCiphertext({
                    kind, ciphertext: current, material: { type: "contentRoot", contentRoot: rotatedContentRoot },
                })).toMatchObject({ format: "account_scoped_v2", value: input.payload });
            }
            const discussionOwnerKeys = tweetnacl.box.keyPair();
            const discussionOwner = await db.account.create({ data: { encryptionMode: "e2ee",
                ...createSignedAccountContentBinding(discussionOwnerKeys.publicKey) } });
            await db.userRelationship.create({ data: { fromUserId: discussionOwner.id, toUserId: recipient.id, status: "friend" } });
            const encodeRecipientKey = (recipientPublicKey: Uint8Array) =>
                encodeBase64(sealEncryptedDataKeyEnvelopeV1({ dataKey, recipientPublicKey, randomBytes }));
            const admission = await inTx(tx => validateInitialDiscussionGrantsInTx(tx, {
                actorAccountId: discussionOwner.id, authentication: createPresentUserSessionAccessAuthentication(),
                request: {
                    participants: [{ kind: "account", accountId: recipient.id }],
                    dataEncryptionKey: encodeRecipientKey(discussionOwnerKeys.publicKey),
                    expectedOwnerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(discussionOwnerKeys.publicKey),
                    recipientKeyEnvelopes: [{ recipientAccountId: recipient.id, encryptedDataKey: encodeRecipientKey(legacyContentPublicKey),
                        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(legacyContentPublicKey) }],
                },
            }));
            expect(admission).toEqual({ ok: false, error: "discussion_invalid_recipient_envelope" });
            const newPredecessorEnvelope = encodeRecipientKey(legacyContentPublicKey);
            await expect(applySessionDataKeyEnvelopes({
                actorAccountId: owner.id, sessionId: predecessorSession.id, authentication: createPresentUserSessionAccessAuthentication(),
                entries: [{ recipientAccountId: recipient.id, encryptedDataKey: newPredecessorEnvelope }],
            })).resolves.toEqual({ ok: false, error: "recipient_changed" });
            expect(await inTx(tx => readSessionDataKeyEnvelopeInTx(tx, {
                sessionId: predecessorSession.id, recipientAccountId: recipient.id,
            }))).toEqual(v0);

            const machineOwnerEnvelope = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                dataKey, recipientPublicKey: ownerClassicalKeys.publicKey, randomBytes,
            }));
            const machine = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId: owner.id, metadata: "encrypted-metadata",
                daemonState: "encrypted-state", dataEncryptionKey: machineOwnerEnvelope,
            } });
            await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id, machineId: machine.id, principal: { kind: "account", accountId: recipient.id }, level: "view",
            }))).resolves.toMatchObject({ kind: "saved", readiness: "key_pending" });
            await expect(inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, {
                actorAccountId: owner.id, machineId: machine.id,
                expectedMachineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(machineOwnerEnvelope),
                expectedCallerDataEncryptionKey: encodeBase64(machineOwnerEnvelope),
                expectedMetadataVersion: machine.metadataVersion, expectedDaemonStateVersion: machine.daemonStateVersion,
                recipientKeyEnvelopes: [{ recipientAccountId: recipient.id, encryptedDataKey: encodeRecipientKey(legacyContentPublicKey),
                    recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(legacyContentPublicKey) }],
            }))).resolves.toEqual({ kind: "refused", code: "recipient_binding_changed" });
            expect(await db.machineKeyEnvelope.count({ where: { machineId: machine.id } })).toBe(0);

            const predecessorRecipientEnvelope = {
                recipientAccountId: recipient.id, encryptedDataKey: encodeRecipientKey(legacyContentPublicKey),
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(legacyContentPublicKey),
            };
            const artifact = await db.artifact.create({ data: {
                id: crypto.randomUUID(), accountId: owner.id, header: new Uint8Array([1]), body: new Uint8Array([1]),
                dataEncryptionKey: machineOwnerEnvelope,
            } });
            const artifactJoin = await inTx(tx => joinArtifactSignedInLinkAccessInTx(tx, {
                artifactId: artifact.id, authorAccountId: owner.id, actorAccountId: recipient.id, encryptionMode: "e2ee",
                keyEnvelope: predecessorRecipientEnvelope,
            }));
            const runId = crypto.randomUUID();
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: { version: 1, inputs: [], defaults: {}, blocks: [
                    { kind: "wait", id: "answer", document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } },
                ] },
                context: {
                    source: { kind: "inline", sourceArtifactId: artifact.id }, inputs: {}, machineId: machine.id,
                    executionTarget: { kind: "session" },
                    workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                    origin: { kind: "direct" }, authorization: { principal: { kind: "host" } },
                },
            });
            const run = await db.automationRun.create({ data: {
                id: runId, accountId: recipient.id, originKind: "direct", causeKind: null, state: "queued",
                scheduledAt: new Date(), dueAt: new Date(), sourceArtifactId: artifact.id, workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: "e2ee", binding: { v: 1, purpose: "accepted_snapshot", accountId: recipient.id, runId },
                    acceptedSnapshot, runDataKey: dataKey, randomBytes,
                })),
            } });
            const runAdmission = await inTx(tx => storeWorkflowRunInitialKeyEnvelopesInTx(tx, {
                actorAccountId: recipient.id, runId: run.id, sourceArtifactId: artifact.id, visibleTeamId: null,
                encryptionMode: "e2ee", recipientKeyEnvelopes: [predecessorRecipientEnvelope],
            })).then(() => null, (error: unknown) => error);
            expect.soft(artifactJoin).toEqual({ ok: false, error: "recipient_key_changed" });
            expect.soft(runAdmission).toMatchObject({ code: "content_unavailable" });
            expect.soft(await db.artifactGrant.count({ where: { artifactId: artifact.id } })).toBe(0);
            expect.soft(await db.workflowRunDataKeyEnvelope.count({ where: { runId: run.id } })).toBe(0);

            const retained = await db.session.create({ data: {
                accountId: owner.id, tag: "legacy-session-other-share", metadata: "{}",
                encryptionMode: "e2ee", currentStorageState: "hosted",
            } });
            const legacyRegrant = await post("set", { ...grant, sessionId: retained.id, accountEnvelopeInput: {
                v: 1, encryptedDataKey: encodeBase64(v0, "base64"),
            } });
            expect(legacyRegrant.statusCode, legacyRegrant.body).toBe(400);
            expect(legacyRegrant.json()).toStrictEqual({ error: "recipient_key_unavailable" });
            await expect(db.sessionDataKeyEnvelope.count({ where: {
                sessionId: retained.id, recipientAccountId: recipient.id,
            } })).resolves.toBe(0);
            const staleAfterRotation = await post("set", { ...grant, accountEnvelopeInput: seal() });
            expect(staleAfterRotation.statusCode, staleAfterRotation.body).toBe(409);
            expect(staleAfterRotation.json()).toEqual({ error: "recipient_changed" });
            expect(await read()).toBeNull();
            const newPreparation = await post("list", prepareBody);
            expect(newPreparation.statusCode, newPreparation.body).toBe(200);
            expect(newPreparation.json()).toEqual({
                recipientAccountId: recipient.id, recipientEd25519Pk: prepare.ed25519Pk, pqEnrollment: rotatedProof,
            });
            const newProof = await verifyAccountPqCurrentBinding(newPreparation.json().pqEnrollment, {
                homeId, accountId: recipient.id, ed25519Pk: prepare.ed25519Pk,
            });
            if (!newProof) throw new Error("Missing verified rotated recipient proof");
            const newEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: projectVerifiedOtherResourceRecipientV1(newProof.binding),
                dataKey: ownerOpenedKey, kem, purpose: "session", randomBytes: tweetnacl.randomBytes,
            });
            const freshAfterRotation = await post("set", { ...grant, accountEnvelopeInput: {
                v: 1, encryptedDataKey: newEnvelope.encryptedDataKey,
                recipientContentPublicKeyFingerprint: newEnvelope.recipientContentPublicKeyFingerprint,
            } });
            expect(freshAfterRotation.statusCode, freshAfterRotation.body).toBe(200);
            expect(openEncryptedDataKeyEnvelopeV1({
                envelope: (await readStoredEnvelope()).encryptedDataKey, recipient: rotatedRecipient, kem, purpose: "session",
            })).toEqual(dataKey);
        });
    });
});
