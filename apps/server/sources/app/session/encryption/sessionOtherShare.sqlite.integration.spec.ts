import { randomBytes, randomUUID } from "node:crypto";
import { sealSavedSecretResourceStoredContentV1 } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import {
    ACCOUNT_RECOVERY_ROTATION_PATH_V1,
    computeAccountPqBindingDigestV1,
    computeAccountRecoveryHistoryDigestV1,
    createAccountRecoveryRotationContinuationV1,
    createAccountRecoveryRotationPossessionSigningInputV1,
} from "@happier-dev/protocol/auth/accountRecoveryRotation";
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from "@happier-dev/protocol/auth/keyChallenge";
import { sealAccountRecoveryHistoryV1 } from "@happier-dev/protocol/auth/recoveryHistoryV1";
import { verifyAccountPqCurrentBinding } from "@happier-dev/protocol/crypto/accountPqCurrentBinding";
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput, verifyAccountPqEnrollmentV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { createAccountKvCipher } from "@happier-dev/protocol/crypto/accountKvCipher";
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext, sealLegacyQuotaSnapshotAccountScopedCiphertext, type AccountScopedBlobKind } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { ACCOUNT_SCOPED_KIND_BYTE, ACCOUNT_SCOPED_BLOB_V2_PREFIX } from "@happier-dev/protocol/crypto/accountScopedCipherEnvelope";
import { openSessionDataKeyBundle, openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0, sealSessionMessageDataKeyBundle } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { decryptSecretValueForAccount, resealAccountSettingsSecretsForWrite, type SecretStringV1 } from "@happier-dev/protocol/crypto/settingsSecretStringsV1";
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { SessionDataKeyEnvelopePageV1Schema } from "@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes";
import { sealSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1";
import { SessionReadBatchResponseV1Schema } from "@happier-dev/protocol/sessions/read/sessionReadBatchV1";
import { addSessionShareRecipientsV1, encodeSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1";
import { PrepareSessionGrantRecipientResponseV1Schema } from "@happier-dev/protocol/sessions/access/sessionAccessOperationsV1";
import { materializeSessionInitialAccessCreateFields } from "@happier-dev/protocol/sessions/access/sessionInitialAccessCreateV1";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { computeMachineOwnerEnvelopeFingerprintV1 } from "@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, projectVerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { setSavedSecretResourceGrantsInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { joinArtifactSignedInLinkAccessInTx } from "@/app/artifacts/artifactAccessService";
import { createArtifact, migrateArtifactAccountEncryptionInTx, updateArtifact } from "@/app/artifacts/artifactWriteService";
import { storePlainArtifactDbBytes } from "@/app/artifacts/artifactStoredContent";
import { migrateDiscussionAccountEncryptionInTx } from "@/app/discussions/accountEncryptionMigration";
import { validateInitialDiscussionGrantsInTx } from "@/app/discussions/accessService";
import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountEncryptionCurrentness";
import { admitAccountPqEnrollmentInTx, readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { commitMachineRecipientKeyEnvelopesInTx, setMachineAccessGrantInTx } from "@/app/machines/machineAccess";
import { resolveEffectiveSessionAccess } from "@/app/session/access/sessionAccess";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { pruneAgedAccountChangesOnce } from "@/app/retention/rules/accountChangeRetentionRule";
import { currentAccountStoredContentCompatibilityHeaders } from "@/app/api/testkit/accountStoredContentCompatibility";
import { registerSessionCreateOrLoadRoute } from "@/app/api/routes/session/registerSessionCreateOrLoadRoute";
import { registerSessionDataKeyEnvelopeRoutes } from "@/app/api/routes/session/registerSessionDataKeyEnvelopeRoutes";
import { registerSessionMessageRoutes } from "@/app/api/routes/session/registerSessionMessageRoutes";
import { registerSessionReadBatchRoute } from "@/app/api/routes/session/registerSessionReadBatchRoute";
import { registerSessionAccessGrantRoutes } from "@/app/api/routes/session/registerSessionAccessGrantRoutes";
import { auth } from "@/app/auth/auth";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { storeWorkflowRunInitialKeyEnvelopesInTx } from "@/app/workflows/workflowRunAccess";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { PluginManifestV2Schema } from "@happier-dev/protocol";
import { PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1, sealPluginCollectionPrivatePayloadV1 } from "@happier-dev/protocol/plugins/data/collectionsV1";
import { readPluginsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { migrateAccountJsonKvEncryptionInTx } from "@/app/kv/migrateAccountJsonKvEncryptionInTx";
import { applyPluginCollectionAccountEncryptionTransitionInTx } from "@/app/plugins/data/collections/accountEncryptionTransition";
import { mutatePluginCollectionInTx } from "@/app/plugins/data/collections/mutation";
import { setCollectionGrant } from "@/app/plugins/data/collections/sharingAccessService";
import { setTaskGrantInTx } from "@/app/todos/taskAccessService";

import { readSessionDataKeyEnvelopeInTx, writeSessionDataKeyEnvelopeInTx } from "./sessionDataKeyEnvelopePersistence";
import { applySessionDataKeyEnvelopes } from "./sessionDataKeyEnvelopeService";


describe("protected Session share", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-session-other-share-", initAuth: true, initEncrypt: true, env: {
            HAPPIER_SERVER_IDENTITY_ID: "srv_session_other_share",
            HAPPIER_PUBLIC_SERVER_URL: "https://rotation.example.test",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_SHARING_SESSION__ENABLED: "1",
            AUTH_REQUIRED_LOGIN_PROVIDERS: "",
        } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it("recovers only the original sharer’s current due grant after Account change retention", async () => {
        const owner = await createRotatedE2eeAccount();
        const ready = await createRotatedE2eeAccount();
        const recoverySecret = randomBytes(32);
        const signer = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const waiting = await db.account.create({ data: {
            publicKey: Buffer.from(signer.publicKey).toString("hex"), encryptionMode: "e2ee",
        } });
        await db.userRelationship.createMany({ data: [ready.accountId, waiting.id].map(toUserId => ({
            fromUserId: owner.accountId, toUserId, status: "friend",
        })) });
        const dataKey = randomBytes(32);
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
            suite: "self", purpose: "session", contentRoot: owner.rotatedRoot, dataKey, randomBytes,
        });
        const readyAdmission = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [ready.accountId]))).get(ready.accountId);
        if (!readyAdmission) throw new Error("Missing enrolled recipient");
        const kem = await loadXWingDraft11();
        const readyEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({
            recipient: readyAdmission.recipient, dataKey, kem, purpose: "session", randomBytes,
        });
        const sharedMetadata = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, dataKey), "base64");
        const ownerMetadata = JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
            material: { type: "legacy", secret: owner.retiredContent.secretKey, contentRoot: owner.rotatedRoot },
            ownerMetadata: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
        }));
        const [current, revoked] = await Promise.all(["current", "revoked"].map(async tag => {
            const row = await db.session.create({ data: { accountId: owner.accountId, tag, metadata: sharedMetadata,
                ownerMetadata, metadataLayoutVersion: 1, encryptionMode: "e2ee", currentStorageState: "hosted" } });
            expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, {
                sessionId: row.id, recipientAccountId: owner.accountId, suite: "self",
                encryptedDataKey: ownerEnvelope, markRecipientChanged: false,
            }))).toEqual({ ok: true });
            return row;
        }));
        const headers = { ...currentAccountStoredContentCompatibilityHeaders, "x-test-user-id": owner.accountId };
        const register = (app: Parameters<typeof registerSessionAccessGrantRoutes>[0]) => {
            registerSessionAccessGrantRoutes(app);
            registerSessionDataKeyEnvelopeRoutes(app);
            registerSessionMessageRoutes(app);
            registerSessionReadBatchRoute(app);
            changesRoutes(app);
        };
        const expectedMessage = { role: "user", content: { type: "text", text: "Shared before enrollment" } };
        const { seq: staleCursor } = await db.account.findUniqueOrThrow({ where: { id: owner.accountId }, select: { seq: true } });
        await withAuthenticatedTestApp(register, async app => {
            const subject = { kind: "account", accountId: waiting.id };
            const grant = (sessionId: string, subject: { kind: string; accountId: string }, accountEnvelopeInput?: object) =>
                app.inject({ method: "POST", url: "/v2/sessions/access-grants/set", headers,
                    payload: { sessionId, subject, accessLevel: "view", canApprovePermissions: false, accountEnvelopeInput } });
            const readyGrant = await grant(current.id, { kind: "account", accountId: readyEnvelope.recipientAccountId }, {
                v: 1, encryptedDataKey: readyEnvelope.encryptedDataKey,
                recipientContentPublicKeyFingerprint: readyEnvelope.recipientContentPublicKeyFingerprint,
            });
            expect(readyGrant.statusCode, readyGrant.body).toBe(200);
            for (const session of [current, revoked]) {
                const pending = await grant(session.id, subject);
                expect(pending.statusCode, pending.body).toBe(200);
            }
            const message = await app.inject({ method: "POST", url: `/v2/sessions/${current.id}/messages`, headers,
                payload: { localId: randomUUID(), messageRole: "user",
                    content: { t: "encrypted", c: encodeBase64(await sealSessionMessageDataKeyBundle(expectedMessage, dataKey), "base64") } } });
            expect(message.statusCode, message.body).toBe(200);
        });
        const grants = await db.sessionGrant.findMany({ where: { accountId: waiting.id }, select: { id: true, sessionId: true } });
        const grantId = (sessionId: string) => {
            const grant = grants.find(candidate => candidate.sessionId === sessionId);
            if (!grant) throw new Error("Missing waiting direct grant");
            return grant.id;
        };
        // The Account now has a signed classical content binding from setup. Enrollment below
        // must use the real proof and publication owners, and must not write either Session key.
        await db.account.update({ where: { id: waiting.id }, data: createSignedAccountContentBinding(undefined, signer) });
        await enrollE2eeFixtureAccount(waiting.id, recoverySecret);
        const peerHeaders = { ...headers, "x-test-user-id": waiting.id };
        const seek = { sessionIds: [current.id], accessProjectionVersion: 1,
            includeTurns: false, includeSnapshot: true, includeMessages: true };
        await withAuthenticatedTestApp(register, async app => {
            expect(await db.sessionDataKeyEnvelope.count({ where: { recipientAccountId: waiting.id } })).toBe(0);
            const waitingResponse = await app.inject({ method: "POST", url: "/v2/sessions/read-batch", headers: peerHeaders, payload: seek });
            expect(waitingResponse.statusCode, waitingResponse.body).toBe(200);
            expect(SessionReadBatchResponseV1Schema.parse(waitingResponse.json()).results[0]?.detail)
                .toMatchObject({ status: 200, body: { session: { dataEncryptionKey: null } } });
            const removed = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/remove", headers,
                payload: { sessionId: revoked.id, subject: { kind: "account", accountId: waiting.id } } });
            expect(removed.statusCode, removed.body).toBe(200);
        });
        await pruneAgedAccountChangesOnce({ cutoff: new Date(), batchSize: 1_000, dryRun: false });
        await withAuthenticatedTestApp(register, async app => {
            const paths = { ready: `/v2/sessions/${current.id}/data-key/envelopes`, revoked: `/v2/sessions/${revoked.id}/data-key/envelopes` };
            const expired = await app.inject({ method: "GET", url: `/v2/changes?after=${staleCursor}`, headers });
            expect(expired.statusCode, expired.body).toBe(410);
            expect(expired.json()).toMatchObject({ error: "cursor-gone" });
            const duePath = "/v2/sessions/data-key/envelopes/due";
            const census = () => app.inject({ method: "GET", url: duePath, headers });
            const due = await census();
            expect(due.statusCode, due.body).toBe(200);
            const { items, nextCursor } = due.json();
            expect(nextCursor).toBeNull();
            expect(items).toEqual([expect.objectContaining({ sessionId: current.id, recipient: expect.objectContaining({
                kind: "account", directGrantId: grantId(current.id), accountId: waiting.id,
            }) })]);
            const first = await app.inject({ method: "GET", url: `${duePath}?limit=1`, headers });
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json().nextCursor).toEqual(expect.any(String));
            const second = await app.inject({
                method: "GET", url: `${duePath}?limit=1&cursor=${encodeURIComponent(first.json().nextCursor)}`, headers,
            });
            expect(second.statusCode, second.body).toBe(200);
            expect(second.json().nextCursor).toBeNull();
            expect([...first.json().items, ...second.json().items]).toEqual(items);
            const crossAccount = await app.inject({ method: "GET", url: duePath, headers: peerHeaders });
            expect(crossAccount.statusCode, crossAccount.body).toBe(200);
            expect(crossAccount.json()).toMatchObject({ items: [] });
            const terminal = await app.inject({ method: "GET", url: duePath, headers: { ...headers, "x-test-auth-token-kind": "terminal" } });
            expect(terminal.statusCode).toBe(403);
            const recipient = items[0]?.recipient?.currentRecipient;
            if (!recipient) throw new Error("The repair worklist omitted the current recipient");
            const verified = await verifyAccountPqCurrentBinding(recipient.signedXWingRecipient, {
                homeId: await getOrCreateServerIdentityId(), accountId: waiting.id, ed25519Pk: recipient.recipientEd25519Pk,
            });
            if (!verified) throw new Error("The worklist recipient failed its current binding proof");
            const callerResponse = await app.inject({ method: "POST", url: "/v2/sessions/read-batch", headers, payload: seek });
            expect(callerResponse.statusCode, callerResponse.body).toBe(200);
            const callerDetail = SessionReadBatchResponseV1Schema.parse(callerResponse.json()).results[0]?.detail;
            if (callerDetail?.status !== 200 || !callerDetail.body.session.dataEncryptionKey) throw new Error("Missing sharer key");
            const opened = openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(callerDetail.body.session.dataEncryptionKey, "base64"),
                contentRoot: owner.rotatedRoot, purpose: "session",
            });
            if (!opened) throw new Error("Sharer could not open the Session key");
            const entry = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: projectVerifiedOtherResourceRecipientV1(verified.binding), dataKey: opened, kem, purpose: "session", randomBytes,
            });
            const patch = (path: string, directGrantId: string) => app.inject({ method: "PATCH", url: path, headers,
                payload: { delivery: { kind: "account", directGrantId }, entries: [entry] } });
            const declined = await patch(paths.revoked, grantId(revoked.id));
            expect(declined.statusCode).toBe(409);
            expect(declined.json()).toEqual({ error: "recipient_changed" });
            const applied = await patch(paths.ready, grantId(current.id));
            expect(applied.statusCode, applied.body).toBe(200);
            expect(applied.json()).toEqual({ appliedCount: 1 });
            const cleared = await census();
            expect(cleared.statusCode, cleared.body).toBe(200);
            expect(cleared.json()).toMatchObject({ items: [], nextCursor: null });
        });

        await withAuthenticatedTestApp(register, async app => {
            const response = await app.inject({ method: "POST", url: "/v2/sessions/read-batch", headers: peerHeaders, payload: seek });
            expect(response.statusCode, response.body).toBe(200);
            const result = SessionReadBatchResponseV1Schema.parse(response.json()).results[0];
            if (result?.detail?.status !== 200 || result.messages?.status !== 200 || !result.detail.body.session.dataEncryptionKey) {
                throw new Error("Reopened Session did not serve its repaired envelope and transcript");
            }
            const opened = openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(result.detail.body.session.dataEncryptionKey, "base64"), kem, purpose: "session",
                recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))),
            });
            if (!opened) throw new Error("The peer could not open the repaired Session key");
            expect(await Promise.all(result.messages.body.messages.map(message => {
                if (message.content.t !== "encrypted") throw new Error("Expected encrypted Session content");
                return openSessionDataKeyBundle(decodeBase64(message.content.c, "base64"), opened);
            }))).toEqual([{ status: "authenticated", value: expectedMessage }]);
        });
    });

    it.each(["Team fanout", "a direct grant", "Team fanout followed by a direct edit"] as const)(
      "opens and reopens a legacy-owner Session shared through %s", async (share) => {
        const direct = share === "a direct grant";
        const editAfterFanout = share === "Team fanout followed by a direct edit";
        const ownerKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: "e2ee",
        } });
        const reader = await createRotatedE2eeAccount({});
        const outsider = await db.account.create({ data: {
            ...createSignedAccountContentBinding(), encryptionMode: "e2ee",
        } });
        const team = await db.team.create({ data: { name: "Legacy owner Session readers" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: "owner" },
            { teamId: team.id, accountId: reader.accountId, role: "member" },
        ] });
        if (direct || editAfterFanout) {
            await db.userRelationship.create({
                data: { fromUserId: owner.id, toUserId: reader.accountId, status: "friend" },
            });
        }
        const headers = async (accountId: string) => ({
            ...currentAccountStoredContentCompatibilityHeaders,
            authorization: `Bearer ${await auth.createToken(accountId, undefined, {
                signIn: { none: "readiness" }, kind: "account", authority: "present_user",
            })}`,
        });
        const [ownerHeaders, readerHeaders, outsiderHeaders] = await Promise.all([
            headers(owner.id), headers(reader.accountId), headers(outsider.id),
        ]);
        const dataKey = randomBytes(32);
        const ownerWrap = sealEncryptedDataKeyEnvelopeV1({
            suite: "legacy", purpose: "session", dataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes,
        });
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            material: { type: "legacy", secret: ownerKeys.secretKey },
            ownerMetadata: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
        });
        const kem = await loadXWingDraft11();
        const sharedMetadata = addSessionShareRecipientsV1({ v: 1 }, direct ? [] : [{ kind: "team", teamId: team.id }]);
        const sealedSharedMetadata = encodeBase64(await sealSessionDataKeyBundleV0(sharedMetadata, dataKey), "base64");

        await withAuthenticatedTestApp(app => {
            registerSessionAccessGrantRoutes(app);
            registerSessionCreateOrLoadRoute(app);
            registerSessionDataKeyEnvelopeRoutes(app);
            registerSessionMessageRoutes(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const birth = await app.inject({
                method: "POST", url: "/v1/sessions", headers: ownerHeaders,
                payload: {
                    tag: randomUUID(), metadataLayoutVersion: 1, encryptionMode: "e2ee",
                    sharedMetadata: { ciphertext: sealedSharedMetadata }, ownerMetadata,
                    dataEncryptionKey: encodeBase64(ownerWrap, "base64"),
                    ...(direct ? {} : { initialAccess: { grants: [
                        { subject: { kind: "team", teamId: team.id }, accessLevel: "view", canApprovePermissions: false },
                    ] } }),
                },
            });
            expect(birth.statusCode, birth.body).toBe(200);
            const { id: sessionId, dataEncryptionKey: birthWrap } = birth.json().session;
            expect(birthWrap).toBe(encodeBase64(ownerWrap, "base64"));
            const keyForFanout = openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(birthWrap, "base64"), recipientSecretKeyOrSeed: ownerKeys.secretKey,
            });
            if (!keyForFanout) throw new Error("The owner could not open the legacy Session key");
            const wrapsUrl = `/v2/sessions/${sessionId}/data-key/envelopes`;
            const readRecipientBinding = async () => {
                if (direct) {
                    const prepared = await app.inject({
                        method: "POST", url: "/v2/sessions/access-grants/list", headers: ownerHeaders,
                        payload: { sessionId, recipientAccountId: reader.accountId, prepareRecipientEnvelope: true },
                    });
                    expect(prepared.statusCode, prepared.body).toBe(200);
                    const binding = prepared.json();
                    expect(binding).toMatchObject({ kind: "other", recipientAccountId: reader.accountId });
                    return { signedXWingRecipient: binding.pqEnrollment, recipientEd25519Pk: binding.recipientEd25519Pk };
                }
                const page = await app.inject({ method: "GET", url: wrapsUrl, headers: ownerHeaders });
                expect(page.statusCode, page.body).toBe(200);
                const census = SessionDataKeyEnvelopePageV1Schema.parse(page.json());
                const item = census.status === "required" && census.items.find(row => row.recipientAccountId === reader.accountId);
                if (!item || !item.currentRecipient) throw new Error("The Team reader was missing a binding in the real census");
                return item.currentRecipient;
            };
            const currentRecipient = await readRecipientBinding();
            const verified = await verifyAccountPqCurrentBinding(currentRecipient.signedXWingRecipient, {
                homeId: await getOrCreateServerIdentityId(), accountId: reader.accountId,
                ed25519Pk: currentRecipient.recipientEd25519Pk,
            });
            if (!verified) throw new Error("The reader's prepared binding signature did not verify");
            const wrap = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: projectVerifiedOtherResourceRecipientV1(verified.binding),
                dataKey: keyForFanout, kem, purpose: "session", randomBytes,
            });
            const writeDirectGrant = async (accessLevel: "view" | "edit") => {
                const written = await app.inject({
                    method: "POST", url: "/v2/sessions/access-grants/set", headers: ownerHeaders,
                    payload: {
                        sessionId, subject: { kind: "account", accountId: reader.accountId },
                        accessLevel, canApprovePermissions: false,
                        accountEnvelopeInput: { v: 1, encryptedDataKey: wrap.encryptedDataKey,
                            recipientContentPublicKeyFingerprint: wrap.recipientContentPublicKeyFingerprint },
                    },
                });
                expect(written.statusCode, written.body).toBe(200);
                expect(written.json()).toMatchObject({ grant: { accessLevel } });
            };
            if (direct) await writeDirectGrant("view");
            else {
                const written = await app.inject({
                    method: "PATCH", url: wrapsUrl, headers: ownerHeaders, payload: { entries: [wrap] },
                });
                expect(written.statusCode, written.body).toBe(200);
                expect(written.json()).toEqual({ appliedCount: 1 });
            }

            const writeMessage = async (text: string) => {
                const value = { role: "user", content: { type: "text", text } };
                const payload = { localId: randomUUID(), messageRole: "user",
                    content: { t: "encrypted", c: encodeBase64(await sealSessionMessageDataKeyBundle(value, keyForFanout), "base64") } };
                const response = await app.inject({
                    method: "POST", url: `/v2/sessions/${sessionId}/messages`, headers: ownerHeaders, payload,
                });
                expect(response.statusCode, response.body).toBe(200);
                return value;
            };
            const readBatch = async (as: typeof ownerHeaders, afterSeq?: number) => {
                const response = await app.inject({
                    method: "POST", url: "/v2/sessions/read-batch", headers: as,
                    payload: {
                        sessionIds: [sessionId], accessProjectionVersion: 1, includeTurns: false, includeMessages: true,
                        includeSnapshot: afterSeq === undefined,
                        ...(afterSeq === undefined ? {} : { messageAfterSeqs: [afterSeq] }),
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                return SessionReadBatchResponseV1Schema.parse(response.json()).results[0]!;
            };
            const openWrap = (result: Awaited<ReturnType<typeof readBatch>>) => {
                expect(result.detail?.status, JSON.stringify(result.detail)).toBe(200);
                if (result.detail?.status !== 200 || !result.detail.body.session.dataEncryptionKey) {
                    throw new Error("The Session read did not return the reader's wrap");
                }
                expect(result.detail.body.session.dataEncryptionKey).toBe(wrap.encryptedDataKey);
                const opened = openEncryptedDataKeyEnvelopeV1({
                    envelope: decodeBase64(result.detail.body.session.dataEncryptionKey, "base64"),
                    recipient: reader.currentRecipient, kem, purpose: "session",
                });
                if (!opened) throw new Error("The reader could not open their OTHER wrap");
                return opened;
            };
            const openMessages = async (result: Awaited<ReturnType<typeof readBatch>>, key: Uint8Array) => {
                expect(result.messages?.status, JSON.stringify(result.messages)).toBe(200);
                if (result.messages?.status !== 200) throw new Error("The Session read did not return messages");
                return Promise.all([...result.messages.body.messages].sort((a, b) => a.seq - b.seq).map(async message => {
                    if (message.content.t !== "encrypted") throw new Error("Expected an encrypted Session message");
                    const opened = await openSessionDataKeyBundle(decodeBase64(message.content.c, "base64"), key);
                    if (opened.status !== "authenticated") throw new Error("Could not open the encrypted Session message");
                    return opened.value;
                }));
            };
            const first = await writeMessage("First message");
            const initialRead = await readBatch(readerHeaders);
            const readerKey = openWrap(initialRead);
            expect(await openMessages(initialRead, readerKey)).toEqual([first]);
            if (initialRead.messages?.status !== 200) throw new Error("Missing first message");
            const afterFirst = initialRead.messages.body.messages[0]!.seq;

            if (editAfterFanout) await writeDirectGrant("edit");
            const second = await writeMessage("Later message");
            expect(await openMessages(await readBatch(readerHeaders, afterFirst), readerKey)).toEqual([second]);
            const reopened = await readBatch(readerHeaders);
            expect(await openMessages(reopened, openWrap(reopened))).toEqual([first, second]);

            const unrelated = await readBatch(outsiderHeaders);
            expect(unrelated.detail?.status).toBe(404);
            expect(unrelated.messages?.status).toBe(404);
        }, { authentication: "real" });
    });

    it("prepares only the admitted current binding for an eligible Session creator", async () => {
        const owner = await createRotatedE2eeAccount({ seed: 51 });
        const recipient = await createRotatedE2eeAccount({ seed: 52 });
        const stranger = await db.account.create({ data: {
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey), encryptionMode: "e2ee",
        } });
        await db.userRelationship.create({ data: {
            fromUserId: owner.accountId, toUserId: recipient.accountId, status: "friend",
        } });

        const classical = await db.account.create({ data: {
            ...createSignedAccountContentBinding(), encryptionMode: "e2ee",
        } });
        const inconsistent = await db.account.create({ data: {
            ...createSignedAccountContentBinding(), encryptionMode: "e2ee", xWingContentPublicKey: Buffer.alloc(1216),
        } });
        await db.userRelationship.createMany({ data: [classical.id, inconsistent.id].map(toUserId => ({
            fromUserId: owner.accountId, toUserId, status: "friend",
        })) });

        await withAuthenticatedTestApp(registerSessionAccessGrantRoutes, async app => {
            const prepare = (actorAccountId: string, recipientAccountId = recipient.accountId) => app.inject({
                method: "POST",
                url: "/v2/sessions/access-grants/prepare-initial-recipient",
                headers: { "x-test-user-id": actorAccountId, "x-happier-account-stored-content-protocol": "2" },
                payload: { recipientAccountId },
            });
            const admitted = await prepare(owner.accountId);
            expect(admitted.statusCode, admitted.body).toBe(200);
            const proof = PrepareSessionGrantRecipientResponseV1Schema.parse(admitted.json());
            if (proof.kind !== "other") throw new Error("Expected the recipient’s current signed binding");
            expect(proof.recipientAccountId).toBe(recipient.accountId);
            const verified = await verifyAccountPqCurrentBinding(proof.pqEnrollment, {
                homeId: await getOrCreateServerIdentityId(), accountId: recipient.accountId,
                ed25519Pk: proof.recipientEd25519Pk,
            });
            expect(verified?.binding.xWingDraft11Pk).toBe(encodeBase64(recipient.currentRecipient.publicKey, "base64url"));
            const classicalProof = await prepare(owner.accountId, classical.id);
            expect(classicalProof.statusCode, classicalProof.body).toBe(200);
            const classicalBinding = PrepareSessionGrantRecipientResponseV1Schema.parse(classicalProof.json());
            expect(classicalBinding).toStrictEqual({
                kind: "unavailable", recipientAccountId: classical.id, reason: "encryption_setup_required",
            });
            const inconsistentProof = await prepare(owner.accountId, inconsistent.id);
            expect(inconsistentProof.statusCode, inconsistentProof.body).toBe(200);
            expect(inconsistentProof.json()).toStrictEqual({
                kind: "unavailable", recipientAccountId: inconsistent.id, reason: "encryption_inconsistent",
            });
            const unrelated = await prepare(stranger.id);
            expect(unrelated.statusCode).toBe(400);
            expect(unrelated.json()).toEqual({ error: "session_access_subject_ineligible" });
            expect(await db.session.count({ where: { accountId: owner.accountId } })).toBe(0);
        });
    });

    it("starts a shared Session with an enrolled recipient and leaves another grant waiting for setup", async () => {
        const ownerKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: "e2ee",
        } });
        const dataKey = tweetnacl.randomBytes(32);
        const kem = await loadXWingDraft11();
        const prepareEnvelope = async (accountId: string) => {
            const current = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]));
            const verifiedRecipient = current.get(accountId)?.recipient;
            if (!verifiedRecipient) throw new Error("Expected a verified current recipient");
            return prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: verifiedRecipient, dataKey, kem, purpose: "session", randomBytes,
            });
        };
        let beforeRotation: Awaited<ReturnType<typeof prepareEnvelope>> | undefined;
        const recipient = await createRotatedE2eeAccount({ seed: 54, beforeRotation: async accountId => {
            beforeRotation = await prepareEnvelope(accountId);
        } });
        if (!beforeRotation) throw new Error("Expected the outgoing signed recipient");
        const outgoingWrap = beforeRotation;
        const classicalKeys = tweetnacl.box.keyPair();
        const classical = await db.account.create({ data: {
            ...createSignedAccountContentBinding(classicalKeys.publicKey), encryptionMode: "e2ee",
        } });
        await db.userRelationship.createMany({ data: [recipient.accountId, classical.id].map(toUserId => ({
            fromUserId: owner.id, toUserId, status: "friend",
        })) });
        const classicalWrap = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: "legacy", purpose: "session", dataKey, recipientPublicKey: classicalKeys.publicKey, randomBytes,
        }));
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
            suite: "legacy", purpose: "session", dataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes,
        });
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            material: { type: "legacy", secret: ownerKeys.secretKey },
            ownerMetadata: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
        });
        const team = await db.team.create({ data: { name: "Initial direct grant team" } });
        await db.teamMembership.create({ data: { accountId: owner.id, teamId: team.id, role: "owner" } });
        const headers = { ...currentAccountStoredContentCompatibilityHeaders, "x-test-user-id": owner.id };
        const accountGrant = (accountId: string) => ({
            subject: { kind: "account", accountId }, accessLevel: "view", canApprovePermissions: false,
        } as const);
        const sharedMetadata = addSessionShareRecipientsV1({ v: 1 }, [{ kind: "team", teamId: team.id }]);
        const sealedSharedMetadata = encodeBase64(await sealSessionDataKeyBundleV0(sharedMetadata, dataKey), "base64");
        const readyGrant = accountGrant(recipient.accountId);
        const waitingGrant = accountGrant(classical.id);

        await withAuthenticatedTestApp(app => {
            registerSessionCreateOrLoadRoute(app);
            registerSessionAccessGrantRoutes(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const commit = (tag: string, grants: unknown) => app.inject({
                method: "POST", url: "/v1/sessions", headers,
                payload: { tag, metadataLayoutVersion: 1, encryptionMode: "e2ee", ownerMetadata,
                    sharedMetadata: { ciphertext: sealedSharedMetadata }, dataEncryptionKey: encodeBase64(ownerEnvelope, "base64"),
                    initialAccess: { grants } },
            });
            const stale = await commit("stale-direct-at-birth", [{ ...readyGrant, accountEnvelopeInput: {
                v: 1, encryptedDataKey: outgoingWrap.encryptedDataKey,
                recipientContentPublicKeyFingerprint: outgoingWrap.recipientContentPublicKeyFingerprint,
            } }]);
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: "recipient_changed" });
            const legacy = await commit("legacy-direct-at-birth", [{ ...waitingGrant, accountEnvelopeInput: {
                v: 1, encryptedDataKey: classicalWrap,
            } }]);
            expect.soft(legacy.statusCode, legacy.body).toBe(400);
            expect.soft(legacy.json()).toEqual({ error: "recipient_key_unavailable" });
            expect.soft(await db.session.count({ where: { accountId: owner.id } })).toBe(0);

            const materialized = await materializeSessionInitialAccessCreateFields({
                fields: { initialAccess: { grants: [readyGrant, waitingGrant, {
                    subject: { kind: "team", teamId: team.id }, accessLevel: "view", canApprovePermissions: false,
                }] } },
                sessionEncryptionMode: "e2ee", sessionDataKey: dataKey, randomBytes,
                homeId: await getOrCreateServerIdentityId(),
                readRecipient: async recipientAccountId => {
                    const prepared = await app.inject({
                        method: "POST", url: "/v2/sessions/access-grants/prepare-initial-recipient", headers,
                        payload: { recipientAccountId },
                    });
                    expect(prepared.statusCode, prepared.body).toBe(200);
                    return prepared.json();
                },
            });
            const created = await commit("mixed-direct-and-team-at-birth", materialized.initialAccess?.grants);
            expect(created.statusCode, created.body).toBe(200);
            const { id: sessionId } = created.json().session;
            const read = async (accountId: string) => {
                const response = await app.inject({ method: "POST", url: "/v2/sessions/read-batch",
                    headers: { ...headers, "x-test-user-id": accountId },
                    payload: { sessionIds: [sessionId], accessProjectionVersion: 1,
                        includeSnapshot: true, includeMessages: false, includeTurns: false },
                });
                expect(response.statusCode, response.body).toBe(200);
                return SessionReadBatchResponseV1Schema.parse(response.json()).results[0]?.detail;
            };
            const ready = await read(recipient.accountId);
            if (ready?.status !== 200 || !ready.body.session.dataEncryptionKey) throw new Error("Missing initial recipient key");
            expect(openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(ready.body.session.dataEncryptionKey, "base64"), purpose: "session", kem,
                recipient: recipient.currentRecipient,
            })).toEqual(dataKey);
            expect(await read(classical.id)).toMatchObject({ status: 200, body: { session: { dataEncryptionKey: null } } });
            expect(await db.sessionGrant.findFirst({ where: { sessionId, accountId: classical.id } })).toMatchObject({
                accessLevel: "view", canApprovePermissions: false,
            });
        });
    });

    it("commits an admitted Account OTHER tuple with access and requires the current binding on regrant", async () => {
        const ownerClassicalKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(ownerClassicalKeys.publicKey), encryptionMode: "e2ee" } });
        const predecessorRecoverySecret = tweetnacl.randomBytes(32);
        const signer = tweetnacl.sign.keyPair.fromSeed(predecessorRecoverySecret);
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
        const predecessorContentRoot = deriveAccountContentRootV2(predecessorRecoverySecret);
        const mlDsaSeed = deriveAccountSigningSeedV2(predecessorRecoverySecret);
        const xWingRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(predecessorContentRoot));
        const mlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(mlDsaSeed), "base64url");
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
        await withAuthenticatedTestApp(app => {
            registerSessionAccessGrantRoutes(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const post = (operation: "list" | "set" | "remove", body: object, actorAccountId = owner.id) => app.inject({
                method: "POST", url: `/v2/sessions/access-grants/${operation}`,
                headers: { "x-test-user-id": actorAccountId, "x-happier-account-stored-content-protocol": "2" },
                payload: { sessionId: session.id, ...body },
            });
            const grant = { subject: { kind: "account", accountId: recipient.id }, accessLevel: "view", canApprovePermissions: false };
            const v0 = sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session',
                suite: 'legacy',
                recipientPublicKey: legacyContentPublicKey, dataKey: ownerOpenedKey, randomBytes: tweetnacl.randomBytes,
            });
            const prepareBody = { recipientAccountId: recipient.id, prepareRecipientEnvelope: true };
            const waiting = await post("list", prepareBody);
            expect(waiting.statusCode, waiting.body).toBe(200);
            expect.soft(PrepareSessionGrantRecipientResponseV1Schema.parse(waiting.json())).toEqual({
                kind: "unavailable", recipientAccountId: recipient.id, reason: "encryption_setup_required",
            });
            const refused = await post("set", { ...grant, accountEnvelopeInput: { v: 1, encryptedDataKey: encodeBase64(v0) } });
            expect.soft(refused.statusCode, refused.body).toBe(400);
            expect.soft(refused.json()).toEqual({ error: "recipient_key_unavailable" });
            const pending = await post("set", grant);
            expect.soft(pending.statusCode, pending.body).toBe(200);
            expect.soft(await db.sessionGrant.count({ where: { sessionId: session.id, accountId: recipient.id } })).toBe(1);
            expect.soft(await db.sessionDataKeyEnvelope.count({ where: { sessionId: session.id, recipientAccountId: recipient.id } })).toBe(0);
            expect((await post("remove", { subject: grant.subject })).statusCode).toBe(200);

            // Preserve a predecessor grant and key on a Session whose metadata is already readable.
            const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
                material: { type: "legacy", secret: ownerClassicalKeys.secretKey },
                ownerMetadata: { v: 1 }, randomBytes,
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
            });
            const predecessorSession = await db.session.create({ data: {
                accountId: owner.id, tag: "predecessor-session-repair",
                metadata: encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, dataKey), "base64"),
                metadataLayoutVersion: 1, ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(ownerMetadata),
                encryptionMode: "e2ee", currentStorageState: "hosted",
            } });
            const predecessorOwnerEnvelope = sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session',
                suite: 'legacy',
                dataKey, recipientPublicKey: ownerClassicalKeys.publicKey, randomBytes,
            });
            expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, {
                sessionId: predecessorSession.id, recipientAccountId: owner.id, encryptedDataKey: predecessorOwnerEnvelope,
                markRecipientChanged: false,
            }))).toEqual({ ok: true });
            await inTx(async tx => {
                await tx.sessionGrant.create({ data: { principalKind: "account", sessionId: predecessorSession.id,
                    accountId: recipient.id, createdByAccountId: owner.id, accessLevel: "view", effectiveAt: null,
                } });
                expect(await writeSessionDataKeyEnvelopeInTx(tx, {
                    sessionId: predecessorSession.id, recipientAccountId: recipient.id, encryptedDataKey: v0,
                    markRecipientChanged: false,
                })).toEqual({ ok: true });
            });
            const reopened = await app.inject({ method: "POST", url: "/v2/sessions/read-batch",
                headers: { ...currentAccountStoredContentCompatibilityHeaders, "x-test-user-id": recipient.id },
                payload: { sessionIds: [predecessorSession.id], accessProjectionVersion: 1,
                    includeSnapshot: true, includeMessages: false, includeTurns: false },
            });
            expect(reopened.statusCode, reopened.body).toBe(200);
            const retainedDetail = SessionReadBatchResponseV1Schema.parse(reopened.json()).results[0]?.detail;
            expect(retainedDetail?.status).toBe(200);
            if (retainedDetail?.status !== 200 || !retainedDetail.body.session.dataEncryptionKey) throw new Error("Missing retained recipient key");
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(retainedDetail.body.session.dataEncryptionKey, "base64"),
                recipientSecretKeyOrSeed: legacyContentKeys.secretKey,
            })).toEqual(dataKey);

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

            const ordinary = await post("list", { recipientAccountId: recipient.id });
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect(ordinary.body).not.toContain("pqEnrollment");
            expect((await post("list", { prepareRecipientEnvelope: true })).statusCode).toBe(400);
            const preparation = await post("list", prepareBody);
            expect(preparation.statusCode, preparation.body).toBe(200);
            expect(preparation.json()).toStrictEqual({
                kind: "other", recipientAccountId: recipient.id, recipientEd25519Pk: prepare.ed25519Pk, pqEnrollment: admitted.enrollment,
            });
            const verified = await verifyAccountPqEnrollmentV1(preparation.json().pqEnrollment, {
                homeId, accountId: recipient.id, ed25519Pk: prepare.ed25519Pk,
            });
            if (!verified) throw new Error("Missing verified preparation");
            const kem = await loadXWingDraft11();
            const recipientProjection = projectVerifiedOtherResourceRecipientV1(verified.binding);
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
            expect(stored.recipientContentPublicKeyFingerprint).toBe(other.recipientContentPublicKeyFingerprint);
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
            const recoverySecret = tweetnacl.randomBytes(32);
            const rotatedContentRoot = deriveAccountContentRootV2(recoverySecret);
            const rotatedMlDsaSeed = deriveAccountSigningSeedV2(recoverySecret);
            const rotatedRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(rotatedContentRoot));
            const rotatedMlDsaKey = await deriveAccountMlDsa65PublicKey(rotatedMlDsaSeed);
            const history = sealAccountRecoveryHistoryV1({
                scope: { homeId, accountId: recipient.id, locator: signer.publicKey },
                recoverySecret, legacyContentKey: legacyContentKeys.secretKey,
                legacySecretboxKey: predecessorRecoverySecret, predecessorContentRoots: [predecessorContentRoot],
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
            const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: recipient.id, kind: "account" }));
            const token = await auth.createToken(recipient.id, undefined, {
                signIn: { existing: signInId }, kind: "account", authority: "present_user",
            });
            await withAuthenticatedTestApp(registerAccountEncryptionRoutes, async rotationApp => {
                const postRotation = (payload: object) => rotationApp.inject({
                    method: "POST", url: ACCOUNT_RECOVERY_ROTATION_PATH_V1,
                    headers: { authorization: `Bearer ${token}` }, payload,
                });
                const issued = await postRotation({ operation: "challenge", facts: rotatedBinding });
                expect(issued.statusCode, issued.body).toBe(200);
                const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json().challenge);
                const operation = createAccountRecoveryRotationContinuationV1(rotatedBinding);
                const signingInput = createKeyChallengeProofSigningInputV3({
                    proofSuite: "ml-dsa-65", purpose: operation.kind, credentialKind: "account", locator: signer.publicKey,
                    continuation: operation.digest, challenge: { ...challenge, expectedAccountId: recipient.id },
                });
                const committed = await postRotation({
                    operation: "commit", binding: rotatedBinding, challengeId: challenge.challengeId,
                    historyCapsule: encodeBase64(history, "base64url"), passwordEnvelope: null,
                    signature: encodeBase64(await signAccountMlDsa65(signingInput, mlDsaSeed, randomBytes), "base64url"),
                    possessionSignature: rotatedProof.possessionSignature,
                });
                expect(committed.statusCode, committed.body).toBe(200);
                expect(committed.json()).toEqual({ status: "rotated" });
            }, { authentication: "real" });
            const rotatedMaterial = { type: "legacy" as const, secret: recoverySecret,
                contentRoot: rotatedContentRoot, legacyContentKey: legacyContentKeys.secretKey };
            const currentMaterial = { type: "contentRoot" as const, contentRoot: rotatedContentRoot };
            const predecessorMaterial = { type: "dataKey" as const, machineKey: legacyContentKeys.secretKey };
            const rotatedRow = await db.account.findUniqueOrThrow({ where: { id: recipient.id }, select: accountEncryptionCurrentnessSelect });
            const currentness = projectAccountEncryptionCurrentnessFromRow(rotatedRow);
            expect(currentness?.accountScopedWriteV2At).toEqual(expect.any(Number));
            const activated = { material: rotatedMaterial, accountScopedWriteV2At: currentness?.accountScopedWriteV2At, randomBytes };
            const payload = { retained: false };
            const kinds = Object.keys(ACCOUNT_SCOPED_KIND_BYTE) as AccountScopedBlobKind[];
            for (const kind of kinds) {
                // The old quota frame has a separate compatibility owner and no current writer.
                if (kind === "connected_service_quota_snapshot") continue;
                const current = sealAccountScopedBlobCiphertext({ ...activated, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: activated.accountScopedWriteV2At ?? null }), kind, payload });
                expect(openAccountScopedBlobCiphertext({ kind, ciphertext: current, material: currentMaterial }), kind)
                    .toMatchObject({ format: "account_scoped_v2", value: payload });
                expect(() => sealAccountScopedBlobCiphertext({ ...activated, kind, payload, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }), kind)
                    .toThrow(expect.objectContaining({ code: "re_link_required" }));
            }
            expect(() => sealLegacyQuotaSnapshotAccountScopedCiphertext({ material: rotatedMaterial, payload, randomBytes }))
                .toThrow(expect.objectContaining({ code: "re_link_required" }));
            const nestedSettingsSecret = resealAccountSettingsSecretsForWrite<SecretStringV1>({
                _isSecretValue: true, value: "current nested Settings secret",
            }, undefined, {
                ...activated, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: activated.accountScopedWriteV2At ?? null }),
            })!;
            expect(nestedSettingsSecret.encryptedValue?.t).toBe("enc-v2");
            expect(decryptSecretValueForAccount(nestedSettingsSecret, currentMaterial))
                .toBe("current nested Settings secret");
            const rawKv = { mode: "e2ee" as const, randomBytes, dataKeyCipher: (key: Uint8Array) => ({
                seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
                open: (encoded: string) => openSessionDataKeyBundleV0(decodeBase64(encoded), key),
            }) };
            const currentKv = createAccountKvCipher({ ...rawKv, material: activated.material,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: activated.accountScopedWriteV2At ?? null }) });
            const predecessorWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
            const retainedKv = createAccountKvCipher({ ...rawKv, material: predecessorMaterial, writePolicy: predecessorWritePolicy });
            const retiredKv = createAccountKvCipher({ ...rawKv, material: rotatedMaterial, writePolicy: predecessorWritePolicy });
            const row = await currentKv.seal(payload);
            const nested = await currentKv.sealEncrypted(payload);
            expect(nested.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
            expect(await currentKv.open(row)).toEqual({ value: payload });
            expect(await currentKv.open(nested)).toEqual({ value: payload });
            expect(await currentKv.open(await retainedKv.seal({ retained: true }))).toEqual({ value: { retained: true } });
            await expect(retiredKv.seal(payload)).rejects.toMatchObject({ code: "re_link_required" });
            await expect(retiredKv.sealEncrypted(payload)).rejects.toMatchObject({ code: "re_link_required" });
            const ownerArtifactKey = randomBytes(32);
            const staleArtifactWrap = sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: ownerArtifactKey,
                recipientPublicKey: legacyContentPublicKey, randomBytes });
            const currentArtifactWrap = sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "artifact", dataKey: ownerArtifactKey,
                contentRoot: rotatedContentRoot, randomBytes });
            const ownerProvenanceKey = randomBytes(32);
            const staleProvenanceWrap = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy',
                purpose: 'artifact-provenance', dataKey: ownerProvenanceKey,
                recipientPublicKey: legacyContentPublicKey, randomBytes });
            const sealProvenance = (artifactId: string, bodyVersion: number) => sealSessionDataKeyBundleV0({
                v: 1, artifactId, bodyVersion, provenance: { savedBy: { kind: "person", accountId: recipient.id } },
            }, ownerProvenanceKey);
            const plainArtifactId = randomUUID();
            const plainHeader = encodePlainArtifactStoredContent({ title: "Plain before conversion" });
            const plainBody = encodePlainArtifactStoredContent({ body: "Plain before conversion" });
            const plainProvenance = encodePlainArtifactStoredContent({
                v: 1, artifactId: plainArtifactId, bodyVersion: 1, provenance: { savedBy: { kind: "person", accountId: recipient.id } },
            });
            const storePlainField = (field: "header" | "body" | "provenance", encoded: string) => {
                const stored = storePlainArtifactDbBytes({
                    accountId: recipient.id, artifactId: plainArtifactId, field, content: decodeBase64(encoded),
                });
                if (!stored) throw new Error("Expected guarded Plain Artifact fixture");
                return new Uint8Array(stored);
            };
            await db.artifact.create({ data: { id: plainArtifactId, accountId: recipient.id, seq: 1,
                headerVersion: 1, bodyVersion: 1, dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                header: storePlainField("header", plainHeader), body: storePlainField("body", plainBody),
                provenance: storePlainField("provenance", plainProvenance),
            } });
            const converted = { artifactId: plainArtifactId, expectedHeaderVersion: 1, expectedBodyVersion: 1,
                expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, expectedProvenance: plainProvenance,
                expectedProvenanceDataEncryptionKey: null, revisions: [], recipientKeyEnvelopes: [], blobs: [],
                header: encodeBase64(await sealSessionDataKeyBundleV0({ title: "Converted" }, ownerArtifactKey)),
                body: encodeBase64(await sealSessionDataKeyBundleV0({ body: "Converted" }, ownerArtifactKey)),
                dataEncryptionKey: encodeBase64(currentArtifactWrap),
                provenance: encodeBase64(await sealProvenance(plainArtifactId, 2)),
                provenanceDataEncryptionKey: encodeBase64(staleProvenanceWrap),
            };
            expect.soft(await inTx(tx => migrateArtifactAccountEncryptionInTx({ tx, accountId: recipient.id,
                fromMode: "plain", toMode: "e2ee", directive: { action: "migrate", items: [converted] },
            }))).toEqual({ status: "invalid_content" });
            expect.soft(await db.artifact.findUnique({ where: { id: plainArtifactId }, select: {
                bodyVersion: true, provenanceDataEncryptionKey: true,
            } })).toEqual({ bodyVersion: 1, provenanceDataEncryptionKey: null });
            const currentArtifactFingerprint = projectVerifiedOtherResourceRecipientV1(rotatedBinding).bindingFingerprint;
            const createOwnerArtifact = async (artifactId: string, dataEncryptionKey: Uint8Array, writeStaleProvenance?: true,
                fingerprint = currentArtifactFingerprint) => createArtifact({
                actorUserId: recipient.id, artifactId, dataEncryptionKey, expectedOwnerContentPublicKeyFingerprint: fingerprint,
                header: await sealSessionDataKeyBundleV0({ title: "Artifact after rotation" }, ownerArtifactKey),
                body: await sealSessionDataKeyBundleV0({ body: "Current custody" }, ownerArtifactKey),
                ...(writeStaleProvenance ? {
                    provenanceDataEncryptionKey: staleProvenanceWrap, provenance: await sealProvenance(artifactId, 1),
                } : {}),
            });
            const staleArtifactId = randomUUID();
            expect.soft(await createOwnerArtifact(staleArtifactId, staleArtifactWrap)).toMatchObject({ ok: false, error: "invalid-params" });
            expect.soft(await db.artifact.findUnique({ where: { id: staleArtifactId } })).toBeNull();
            const staleProvenanceArtifactId = randomUUID();
            expect.soft(await createOwnerArtifact(staleProvenanceArtifactId, currentArtifactWrap, true))
                .toMatchObject({ ok: false, error: "invalid-params" });
            expect.soft(await db.artifact.findUnique({ where: { id: staleProvenanceArtifactId } })).toBeNull();
            const wrongBindingArtifactId = randomUUID();
            expect.soft(await createOwnerArtifact(wrongBindingArtifactId, currentArtifactWrap, undefined,
                computeContentPublicKeyFingerprint(legacyContentPublicKey))).toMatchObject({ ok: false, error: "invalid-params" });
            expect.soft(await db.artifact.findUnique({ where: { id: wrongBindingArtifactId } })).toBeNull();
            const currentArtifactId = randomUUID();
            expect(await createOwnerArtifact(currentArtifactId, currentArtifactWrap)).toMatchObject({ ok: true });
            expect.soft(await updateArtifact({ actorUserId: recipient.id, artifactId: currentArtifactId,
                body: { expectedVersion: 1, bytes: await sealSessionDataKeyBundleV0({ body: "Add provenance" }, ownerArtifactKey) },
                provenanceDataEncryptionKey: staleProvenanceWrap, provenance: await sealProvenance(currentArtifactId, 2),
            })).toMatchObject({ ok: false, error: "invalid-params" });
            const storedArtifact = await db.artifact.findUniqueOrThrow({ where: { id: currentArtifactId } });
            expect.soft(storedArtifact.bodyVersion).toBe(1);
            expect.soft(storedArtifact.provenanceDataEncryptionKey).toBeNull();
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: storedArtifact.dataEncryptionKey,
                contentRoot: rotatedContentRoot, purpose: "artifact" })).toEqual(new Uint8Array(ownerArtifactKey));
            const discussionOwner = await createRotatedE2eeAccount({ seed: 39 });
            const discussionOwnerKeys = discussionOwner.retiredContent;
            await db.userRelationship.create({ data: {
                fromUserId: discussionOwner.accountId, toUserId: recipient.id, status: "friend",
            } });
            const discussionOwnerBinding = await inTx(async tx =>
                (await readCurrentAccountResourceRecipientsInTx(tx, [discussionOwner.accountId])).get(discussionOwner.accountId));
            if (!discussionOwnerBinding) throw new Error("Missing current Discussion owner binding");
            const discussionOwnerEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: discussionOwnerBinding.recipient, dataKey, kem, purpose: "discussion", randomBytes,
            });
            const currentDiscussionRecipientEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: projectVerifiedOtherResourceRecipientV1(rotatedBinding), dataKey, kem,
                purpose: "discussion", randomBytes,
            });
            const encodeRecipientKey = (recipientPublicKey: Uint8Array) =>
                encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey, recipientPublicKey, randomBytes }));
            const validateDiscussionGrants = (recipientKeyEnvelope: typeof currentDiscussionRecipientEnvelope) =>
                inTx(tx => validateInitialDiscussionGrantsInTx(tx, {
                    actorAccountId: discussionOwner.accountId, authentication: createPresentUserSessionAccessAuthentication(),
                    request: {
                        participants: [{ kind: "account", accountId: recipient.id }],
                        dataEncryptionKey: discussionOwnerEnvelope.encryptedDataKey,
                        expectedOwnerContentPublicKeyFingerprint: discussionOwnerEnvelope.recipientContentPublicKeyFingerprint,
                        recipientKeyEnvelopes: [recipientKeyEnvelope],
                    },
                }));
            expect(await validateDiscussionGrants(currentDiscussionRecipientEnvelope)).toMatchObject({ ok: true });
            expect(await validateDiscussionGrants({
                recipientAccountId: recipient.id, encryptedDataKey: encodeRecipientKey(legacyContentPublicKey),
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(legacyContentPublicKey),
            })).toEqual({ ok: false, error: "discussion_invalid_recipient_envelope" });
            const newPredecessorEnvelope = encodeRecipientKey(legacyContentPublicKey);
            const predecessorFingerprint = computeContentPublicKeyFingerprint(legacyContentPublicKey);
            const taskId = randomUUID();
            const privateTask = { t: "encrypted", c: nested };
            const task = await db.userKVStore.create({ data: {
                accountId: recipient.id, key: `todo.${taskId}`, version: 1,
                value: new TextEncoder().encode(JSON.stringify(privateTask)),
            } });
            const taskGrant = await inTx(async tx => setTaskGrantInTx(tx, {
                actorAccountId: recipient.id, ownerAccountId: recipient.id, taskId,
                authentication: createPresentUserSessionAccessAuthentication(),
                request: {
                    principal: { kind: "account", accountId: discussionOwner.accountId }, accessLevel: "edit",
                    promotion: {
                        expectedVersion: 1,
                        content: { t: "encrypted", k: "task", c: encodeBase64(await sealSessionDataKeyBundleV0(payload, dataKey)) },
                        ownerKeyEnvelope: { recipientAccountId: recipient.id, encryptedDataKey: newPredecessorEnvelope,
                            recipientContentPublicKeyFingerprint: predecessorFingerprint },
                        recipientKeyEnvelopes: [],
                    },
                },
            }));
            expect.soft(taskGrant).toEqual({ ok: false, error: "task_invalid_recipient_envelope" });
            expect.soft(await db.taskKeyEnvelope.count({ where: { taskId: task.id } })).toBe(0);
            expect.soft(await db.taskGrant.count({ where: { taskId: task.id } })).toBe(0);
            expect.soft(await db.userKVStore.findUniqueOrThrow({ where: { id: task.id }, select: { version: true } }))
                .toEqual({ version: 1 });
            const manifest = PluginManifestV2Schema.parse({
                schemaVersion: 2, id: "example.rotation-sharing", version: "1.0.0", displayName: "Rotation fixture",
                engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 },
                contributes: { accountCollections: [{
                    id: "records", schemaVersion: 1, rowIdField: "id",
                    schema: { type: "object", properties: {
                        id: { type: "string", maxLength: 256 }, title: { type: "string", maxLength: 256 },
                        note: { type: "string", maxLength: 256 },
                    }, required: ["id", "title", "note"], additionalProperties: false },
                    serverReadable: ["title"],
                    indexes: [{ id: "by-title", fields: [{ field: "title", direction: "asc" }] }],
                }] },
            });
            await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: recipient.id, input: { manifest } });
            const collectionId = "records";
            const contract = await db.pluginCollectionContract.findFirstOrThrow({ where: { pluginId: manifest.id, collectionId } });
            const address = { pluginId: manifest.id, collectionId, rowId: randomUUID(), ownerAccountId: recipient.id };
            const authentication = createPresentUserSessionAccessAuthentication();
            const privatePayload = { note: "Current Account payload" };
            const created = await inTx(tx => mutatePluginCollectionInTx({
                tx, accountId: recipient.id, authentication, deployment: readPluginsFeatureEnv(process.env).collectionLimits,
                request: {
                    pluginId: address.pluginId, collectionId,
                    writerContext: { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest },
                    operations: [{
                        kind: "put", rowId: address.rowId, expectedRevision: "absent", expectedAbsenceEpoch: 0,
                        content: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                            ...activated, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: activated.accountScopedWriteV2At ?? null }), kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1, payload: privatePayload,
                        }) },
                        projection: { title: "Current Account row" },
                    }],
                },
            }));
            expect(created.status).toBe("updated");
            const collectionRow = await db.pluginCollectionRow.findFirstOrThrow({
                where: { accountId: recipient.id, pluginId: address.pluginId, collectionId, rowId: address.rowId },
            });
            await expect.soft(setCollectionGrant(recipient.id, {
                ...address, principal: { kind: "account", accountId: discussionOwner.accountId }, accessLevel: "edit", expectedRevision: 1,
                promotion: {
                    expectedRevision: 1,
                    content: { t: "encrypted", k: "collection", c: sealPluginCollectionPrivatePayloadV1({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        material: { type: "dataKey", machineKey: dataKey }, payload: privatePayload, randomBytes,
                    }) },
                    ownerKeyEnvelope: { recipientAccountId: recipient.id, encryptedDataKey: newPredecessorEnvelope,
                        recipientContentPublicKeyFingerprint: predecessorFingerprint },
                    recipientKeyEnvelopes: [],
                },
            }, authentication)).rejects.toMatchObject({ code: "collection_invalid_recipient_envelope" });
            expect.soft(await db.pluginCollectionKeyEnvelope.count({ where: { rowDbId: collectionRow.id } })).toBe(0);
            expect.soft(await db.pluginCollectionGrant.count({ where: { rowDbId: collectionRow.id } })).toBe(0);
            expect.soft(await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: collectionRow.id }, select: { revision: true } }))
                .toEqual({ revision: 1 });

            expect.soft(await inTx(tx => validateInitialDiscussionGrantsInTx(tx, {
                actorAccountId: recipient.id, authentication: createPresentUserSessionAccessAuthentication(),
                request: { dataEncryptionKey: newPredecessorEnvelope,
                    expectedOwnerContentPublicKeyFingerprint: predecessorFingerprint },
            }))).toEqual({ ok: false, error: "recipient_key_unavailable" });

            const plainDiscussionOwner = await db.account.create({ data: { encryptionMode: "plain" } });
            const title = { t: "plain", v: { v: 1, title: "Conversion with a rotated member" } } as const;
            const plainDiscussion = await db.discussion.create({ data: {
                ownerAccountId: plainDiscussionOwner.id, createdByAccountId: plainDiscussionOwner.id, encryptionMode: "plain",
                creationLocalId: randomUUID(), creationEqualityEvidenceV1: { kind: "plainDigest", digest: "A".repeat(43) },
                titleContent: title, dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), lastMessageAt: new Date(),
            }});
            await db.discussionGrant.create({ data: { discussionId: plainDiscussion.id, principalKind: "account",
                accountId: recipient.id, createdByAccountId: plainDiscussionOwner.id, accessLevel: "view" } });
            expect.soft(await inTx(tx => migrateDiscussionAccountEncryptionInTx(tx, {
                accountId: plainDiscussionOwner.id, fromMode: "plain", toMode: "e2ee", directive: { items: [{
                    discussionId: plainDiscussion.id, expectedTitleContent: title, titleContent: { t: "encrypted", c: "opaque-title" },
                    expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, dataEncryptionKey: encodeRecipientKey(discussionOwnerKeys.publicKey),
                    messages: [], recipientKeyEnvelopes: [{ recipientAccountId: recipient.id,
                        encryptedDataKey: newPredecessorEnvelope, recipientContentPublicKeyFingerprint: predecessorFingerprint }],
                }] },
            }))).toEqual({ status: "migration_incomplete" });
            expect.soft(await db.discussion.findUnique({ where: { id: plainDiscussion.id }, select: { encryptionMode: true, keyEnvelopes: true } }))
                .toEqual({ encryptionMode: "plain", keyEnvelopes: [] });

            const migrationOwnerFingerprint = computeContentPublicKeyFingerprint(discussionOwnerKeys.publicKey);
            const migrationKeys = [{
                recipientAccountId: plainDiscussionOwner.id, encryptedDataKey: encodeRecipientKey(discussionOwnerKeys.publicKey),
                recipientContentPublicKeyFingerprint: migrationOwnerFingerprint,
            }, {
                recipientAccountId: recipient.id, encryptedDataKey: newPredecessorEnvelope,
                recipientContentPublicKeyFingerprint: predecessorFingerprint,
            }];
            const migrationAccount = {
                accountId: plainDiscussionOwner.id, fromMode: "plain", toMode: "e2ee",
                ownerContentPublicKeyFingerprint: migrationOwnerFingerprint,
            } as const;
            const plainTaskId = randomUUID();
            const plainTask = await db.userKVStore.create({ data: {
                accountId: migrationAccount.accountId, key: `todo.${plainTaskId}`, version: 1,
                value: new TextEncoder().encode(JSON.stringify({
                    t: "plain", v: { id: plainTaskId, title: "Shared plain Task", done: false, createdAt: 1, updatedAt: 1 },
                })),
            } });
            await db.taskGrant.create({ data: { principalKind: "account", taskId: plainTask.id,
                accountId: recipient.id, accessLevel: "edit", createdByAccountId: migrationAccount.accountId } });
            const encryptedTask = { t: "encrypted", k: "task", c: encodeBase64(await sealSessionDataKeyBundleV0(payload, dataKey)) };
            expect.soft(await inTx(tx => migrateAccountJsonKvEncryptionInTx({
                ...migrationAccount, tx, namespace: "todo", directive: { action: "migrate", items: [{
                    key: plainTask.key, expectedVersion: plainTask.version, value: encodeBase64(new TextEncoder().encode(JSON.stringify(encryptedTask))),
                    recipientKeyEnvelopes: migrationKeys,
                }] },
            }))).toEqual({ status: "migration_incomplete" });
            expect.soft(await db.taskKeyEnvelope.count({ where: { taskId: plainTask.id } })).toBe(0);
            expect.soft(await db.userKVStore.findUniqueOrThrow({ where: { id: plainTask.id } })).toEqual(plainTask);

            await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: migrationAccount.accountId, input: { manifest } });
            const migratingRowId = randomUUID();
            const sourceEnvelope = { t: "plain", v: privatePayload } as const;
            expect((await inTx(tx => mutatePluginCollectionInTx({
                tx, accountId: migrationAccount.accountId, authentication, deployment: readPluginsFeatureEnv(process.env).collectionLimits,
                request: {
                    pluginId: manifest.id, collectionId,
                    writerContext: { schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest },
                    operations: [{
                        kind: "put", rowId: migratingRowId, expectedRevision: "absent", expectedAbsenceEpoch: 0,
                        content: sourceEnvelope, projection: { title: "Shared plain Collection row" },
                    }],
                },
            }))).status).toBe("updated");
            const migratingRow = await db.pluginCollectionRow.findFirstOrThrow({
                where: { accountId: migrationAccount.accountId, pluginId: manifest.id, collectionId, rowId: migratingRowId },
            });
            await db.pluginCollectionGrant.create({ data: { principalKind: "account", rowDbId: migratingRow.id,
                accountId: recipient.id, accessLevel: "edit", createdByAccountId: migrationAccount.accountId } });
            expect.soft(await inTx(tx => applyPluginCollectionAccountEncryptionTransitionInTx({
                ...migrationAccount, tx, limits: { participantLimit: 8, encodedByteLimit: 1024n * 1024n },
                directive: { action: "migrate", items: [{
                    pluginId: manifest.id, collectionId, rowId: migratingRowId,
                    expectedRevision: migratingRow.revision, schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest,
                    sourceEnvelope, targetEnvelope: { t: "encrypted", k: "collection", c: sealPluginCollectionPrivatePayloadV1({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        material: { type: "dataKey", machineKey: dataKey }, payload: privatePayload, randomBytes,
                    }) },
                    recipientKeyEnvelopes: migrationKeys,
                }] },
            }))).toEqual({ status: "invalid_content" });
            expect.soft(await db.pluginCollectionKeyEnvelope.count({ where: { rowDbId: migratingRow.id } })).toBe(0);
            expect.soft(await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: migratingRow.id } })).toEqual(migratingRow);

            await expect(applySessionDataKeyEnvelopes({
                actorAccountId: owner.id, sessionId: predecessorSession.id, authentication: createPresentUserSessionAccessAuthentication(),
                entries: [{ recipientAccountId: recipient.id, encryptedDataKey: newPredecessorEnvelope }],
            })).resolves.toEqual({ ok: false, error: "invalid_request" });
            await expect(applySessionDataKeyEnvelopes({
                actorAccountId: owner.id, sessionId: predecessorSession.id, authentication: createPresentUserSessionAccessAuthentication(),
                entries: [{ recipientAccountId: recipient.id, encryptedDataKey: other.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: other.recipientContentPublicKeyFingerprint }],
            })).resolves.toEqual({ ok: false, error: "recipient_changed" });
            expect(await inTx(tx => readSessionDataKeyEnvelopeInTx(tx, {
                sessionId: predecessorSession.id, recipientAccountId: recipient.id,
            }))).toEqual(v0);

            const machineOwnerEnvelope = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session',
                suite: 'legacy',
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
                recipientKeyEnvelopes: [prepareVerifiedOtherResourceRecipientEnvelopeV1({
                    recipient: recipientProjection, dataKey, kem, purpose: "machine", randomBytes,
                })],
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

            const secretId = crypto.randomUUID();
            const secret = await db.savedSecretResource.create({ data: {
                id: secretId, ownerAccountId: owner.id, displayName: "Example secret", kind: "token", encryptionMode: "e2ee",
                storedContent: JSON.stringify(sealSavedSecretResourceStoredContentV1({
                    mode: "e2ee", resourceId: secretId, resourceDataKey: dataKey, randomBytes,
                    content: { v: 1, name: "Example secret", kind: "token", value: "example" },
                })),
            } });
            const secretGrant = await inTx(tx => setSavedSecretResourceGrantsInTx(tx, {
                accountId: owner.id, authentication: { authenticationAuthority: "present_user" },
                resourceId: secret.id, expectedRevision: secret.revision,
                accountGrants: [recipient.id], teamGrants: [], groupGrants: [],
                keyEnvelopes: [{
                    recipientAccountId: recipient.id,
                    recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(legacyContentPublicKey),
                    encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey, recipientPublicKey: legacyContentPublicKey, randomBytes }),
                }],
            }));
            expect.soft(secretGrant).toEqual({ ok: false, error: "invalid_resource" });
            expect.soft(await db.savedSecretResourceKeyEnvelope.count({ where: { resourceId: secret.id } })).toBe(0);

            const retained = await db.session.create({ data: {
                accountId: owner.id, tag: "legacy-session-other-share", metadata: "{}",
                encryptionMode: "e2ee", currentStorageState: "hosted",
            } });
            const legacyRegrant = await post("set", { ...grant, sessionId: retained.id, accountEnvelopeInput: {
                v: 1, encryptedDataKey: encodeBase64(v0, "base64"),
            } });
            expect(legacyRegrant.statusCode, legacyRegrant.body).toBe(400);
            expect(legacyRegrant.json()).toStrictEqual({ error: "invalid_request" });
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
                kind: "other", recipientAccountId: recipient.id, recipientEd25519Pk: prepare.ed25519Pk, pqEnrollment: rotatedProof,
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
            const updated = await readStoredEnvelope();
            expect(updated.recipientContentPublicKeyFingerprint).toBe(newEnvelope.recipientContentPublicKeyFingerprint);
            expect(updated.recipientContentPublicKeyFingerprint).not.toBe(stored.recipientContentPublicKeyFingerprint);
            expect(openEncryptedDataKeyEnvelopeV1({
                envelope: updated.encryptedDataKey, recipient: rotatedRecipient, kem, purpose: "session",
            })).toEqual(dataKey);
        });
    });
});
