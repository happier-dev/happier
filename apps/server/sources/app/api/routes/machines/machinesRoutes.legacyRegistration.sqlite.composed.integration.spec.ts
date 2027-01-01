import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountSignIns";
import { MACHINE_PAIRING_STATUS_QUERY_V1 } from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import { MachineReadBatchResponseV1Schema } from "@happier-dev/protocol/machines/machineReadBatchV1";
import { AutomationV3RunDetailSchema, AutomationV3RunListResponseSchema, AutomationV3RunMutationResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { AutomationOccurrenceKeyV1Schema, AutomationRunExecutionInputV1Schema, deriveAccountMachineKeyFromRecoverySecret, materializeWorkflowAcceptedSnapshotV1, openAutomationTemplateStoredV1 } from "@happier-dev/protocol";
import { z } from "zod/mini";
import { convertLegacyAutomationRecipeToInlineWorkflowV1 } from "@happier-dev/protocol/automations/automationLegacyWorkflowV1";
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED } from "@happier-dev/protocol/testing/accountScopedCipherFixtures";
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1 } from "@happier-dev/protocol/workflows/workflowRunDataKeyV1";
import { WorkflowRunRecipientCensusResponseV1Schema } from "@happier-dev/protocol/workflows/workflowRunKeyV1";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { admitDueAutomationScheduleTriggerTx } from "@/app/automations/automationRunQueueService";
import { admitAutomationRunTx } from "@/app/automations/automationRunAdmissionService";
import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { runWithServerHttpBaseUrl } from "../../../../../../cli/src/api/client/serverHttpBaseUrl";
import { createAutomationClaimClient } from "../../../../../../cli/src/daemon/automation/automationClaimClient";
import { signPluginInstallationPublisherHeader } from "../../../../../../cli/src/plugins/installations/publisherProof";
import { installAxiosFastifyAdapter } from "../../../../../../cli/src/testkit/http/axiosAdapter";
import { registerAutomationV3Routes } from "../automations/registerAutomationV3Routes";
import { registerWorkflowRunStorageRoutes } from "../automations/registerWorkflowRunStorageRoutes";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReleasedTokenGenerator } from "../../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createCanonicalJsonSigningInput } from "@happier-dev/protocol/crypto/canonicalJson";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { AccountPqEnrollmentMutationResponseV1Schema, computeAccountPqEnrollmentPredecessorInstallationId, createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput, enrollAccountFromRecoverySecretV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { openTerminalProvisioningV3Response, sealTerminalProvisioningV3Payload } from "@happier-dev/protocol/crypto/terminalProvisioningV2";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { openMachineContentRootDeliveryV1, preparePendingMachineContentRootDeliveryV1, sealMachineContentRootDeliveryV1 } from "@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1";
import {
    computeMachineContentRootRequestIdV1, createMachineContentRootAcknowledgementInputV1,
    createMachineContentRootAccountKeyProofV1, createMachineContentRootDirectAcknowledgementInputV1, signMachineContentRootRequestV1,
} from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";
import { MachineInstallationIdentityV1Schema, signMachineInstallationPredecessorProof } from "@happier-dev/protocol/machines/identity/installationIdentity";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { signMachineInstallationBindingV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";
import {
    createPluginInstallationManifestPublisherSigningInputV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
} from "@happier-dev/protocol/plugins/installations/manifests";
import type { Socket } from "socket.io";
import { auth } from "@/app/auth/auth";
import { eventRouter, type ClientConnection, type UpdatePayload } from "@/app/events/eventRouter";
import { admitAccountPqEnrollmentInTx } from "@/app/encryption/accountContentKeyAdmission";
import { applyMachineReplacement } from "@/app/machines/applyMachineReplacement";
import { listPendingMachineContentRootIdsInTx } from "@/app/machines/machineContentRootReadiness";
import { createSessionMachineAccessKeyInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { hasCurrentSessionScopedMachineAccessInTx } from "@/app/api/socket/sessionScopedBinding";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import {
    readCurrentMachinePredecessorInstallationInTx,
    readMachinePredecessorInstallationsInTx,
} from "@/app/machines/machinePredecessorInstallations";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { createAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerAccountEncryptionRoutes } from "../account/registerAccountEncryptionRoutes";
import { registerTerminalAuthRequestRoutes } from "../auth/registerTerminalAuthRequestRoutes";
import { resolveTerminalAuthRequestPolicyFromEnv, terminalAuthRequestExpiresAt } from "../auth/terminalAuthRequestPolicy";
import { registerAccountSignInRoutes } from "../auth/registerAccountSignInRoutes";
import { registerRefreshCredentialRoute } from "../auth/registerRefreshCredentialRoute";
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, AccountSignInsListOutputSchema } from "@happier-dev/protocol/auth/accountSignIns";
import { AccountRefreshCredentialResponseV1Schema } from "@happier-dev/protocol/auth/refreshCredential";
import { machinesRoutes } from "./machinesRoutes";


describe("Machine installation registration at the 0.3 cutover", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    const seed = "machine-cutover-test-auth";

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-machine-cutover-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HANDY_MASTER_SECRET: seed, AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1", HAPPIER_FEATURE_WORKFLOWS__ENABLED: "1",
            },
        });
        // Computers are bound to an Account under the Home's own identity.
        await getOrCreateServerIdentityId();
        app = createAuthenticatedTestApp({ authentication: "real" });
        machinesRoutes(app);
        registerAccountSignInRoutes(app);
        registerRefreshCredentialRoute(app);
        registerAccountEncryptionRoutes(app);
        const terminalAuthPolicy = resolveTerminalAuthRequestPolicyFromEnv(process.env);
        registerTerminalAuthRequestRoutes(app, { terminalAuthPolicy,
            isTerminalAuthExpired: createdAt => Date.now() > terminalAuthRequestExpiresAt(createdAt, terminalAuthPolicy),
        });
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        await app.ready();
    }, 120_000);
    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    /** The released template, sealed in the same 0.2 format to another Account's key. */
    function resealReleasedTemplate(machineKey: Uint8Array): string {
        const releasedKey = deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(7));
        const envelope = JSON.parse(AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED);
        const opened = openAccountScopedBlobCiphertext({ kind: "automation_template_payload", source: "trusted_stored_field",
            material: { type: "dataKey", machineKey: releasedKey }, ciphertext: envelope.payloadCiphertext });
        if (!opened) throw new Error("Expected the released template to open");
        return JSON.stringify({ ...envelope, payloadCiphertext: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }), kind: "automation_template_payload",
            material: { type: "dataKey", machineKey }, payload: opened.value, randomBytes: length => new Uint8Array(randomBytes(length)) }) });
    }

    const installationKeys = (named: ReturnType<typeof installationKeyPairFixture>, held = named) => ({
        installationPublicKey: Buffer.from(held.ed25519PublicKey).toString("base64url"),
        installationMlDsa65PublicKey: Buffer.from(named.publicKey).toString("base64url"),
    });

    async function fixture(binding = createSignedAccountContentBinding()) {
        const account = await db.account.create({
            data: { ...binding, encryptionMode: "e2ee" },
        });
        // The 0.2 Terminal issuer passes only { user, extras: { session } } to privacy-kit.
        const issuer = await createReleasedTokenGenerator({ service: "handy", seed });
        const session = randomUUID();
        const legacyBearer = await issuer.new({ user: account.id, extras: { session } });
        const register = (token: string, payload: Record<string, unknown>) => app.inject({
            method: "POST",
            url: "/v1/machines",
            headers: { authorization: `Bearer ${token}` },
            payload,
        });
        const id = randomUUID();
        const installationId = randomUUID();
        const installation = installationKeyPairFixture();
        const proposal = (key = installation, machineId = id, newInstallationId = installationId, replacesMachineId?: string) => {
            const replacement = replacesMachineId ? { replacesMachineId, replacementReason: "reauth" as const } : {};
            const named = { installationId: newInstallationId, ...installationKeys(key), ...replacement };
            return {
                id: machineId,
                metadata: "opaque-predecessor-metadata",
                ...named,
                installationProof: signMachineInstallationProof({
                    payload: { version: 1, accountId: account.id, machineId, ...named }, privateKey: key.secretKey,
                }),
            };
        };
        /** What a 0.2 computer sends at its first 0.3 start: its new key, signed with the key its row has. */
        const firstProposal = (key = installation, machineId = id, namedInstallationId = installationId, named = key) => {
            const keys = installationKeys(named, key);
            return {
                ...proposal(key, machineId, namedInstallationId), ...keys,
                installationProof: signMachineInstallationPredecessorProof({
                    payload: { version: 1, accountId: account.id, machineId, installationId: namedInstallationId, ...keys },
                    privateKey: key.secretKey,
                }),
            };
        };
        const storePredecessor = (key?: Uint8Array) => db.machine.create({
            data: {
                id, accountId: account.id, metadata: proposal().metadata, active: false,
                installationKeyIsPredecessor: true,
                ...(key ? { installationId, installationPublicKey: new Uint8Array(key) } : {}),
            },
        });
        return { account, issuer, legacyBearer, register, id, installation, proposal, firstProposal, storePredecessor };
    }

    it("links an admitted predecessor registration so Remove ends its pairing", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        const registered = await f.register(f.legacyBearer, f.firstProposal());
        expect(registered.statusCode, registered.body).toBe(200);
        expect(await auth.verifyTokenForRoute(f.legacyBearer)).not.toBeNull();
        const person = await auth.createToken(f.account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const removed = await app.inject({ method: "POST", url: `/v1/machines/${f.id}/revoke`, headers: { authorization: `Bearer ${person}` } });
        expect(removed.statusCode, removed.body).toBe(200);
        expect(await auth.verifyTokenForRoute(f.legacyBearer)).toBeNull();
        expect(await auth.verifyTokenForRoute(person)).not.toBeNull();
    });

    it("reports pairing required only for the offline computer whose legacy sign-in ended", async () => {
        const f = await fixture();
        const legacy = await f.storePredecessor();
        const terminal = await auth.createToken(f.account.id, undefined, { signIn: "new", kind: "terminal", authority: "account_automation" });
        const currentId = randomUUID();
        const registration = await f.register(terminal, { id: currentId, metadata: "opaque-current-metadata" });
        expect(registration.statusCode, registration.body).toBe(200);
        await db.machine.update({ where: { id: currentId }, data: { active: false } });

        const person = await auth.createToken(f.account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${person}` };
        async function readPairingStatus() {
            const response = await app.inject({
                method: "POST",
                url: `/v1/machines/read-batch?${MACHINE_PAIRING_STATUS_QUERY_V1}=1`,
                headers,
                payload: { machineIds: [legacy.id, currentId] },
            });
            expect(response.statusCode, response.body).toBe(200);
            return MachineReadBatchResponseV1Schema.parse(response.json()).results.map(result => {
                if (result.status !== "found") throw new Error(`Expected Machine ${result.machineId}`);
                return { id: result.machineId, active: result.machine.active, pairingRequired: result.machine.pairingRequired };
            });
        }

        expect(await readPairingStatus()).toEqual([
            { id: legacy.id, active: false, pairingRequired: undefined },
            { id: currentId, active: false, pairingRequired: undefined },
        ]);
        const signedOut = await app.inject({ method: "POST", url: ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1, headers, payload: {} });
        expect(signedOut.statusCode, signedOut.body).toBe(200);
        expect(await readPairingStatus()).toEqual([
            { id: legacy.id, active: false, pairingRequired: true },
            { id: currentId, active: false, pairingRequired: undefined },
        ]);
    });

    it("refuses an ordinary sign-in for an encrypted Account's Home-provided computer", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        await db.managedMachine.create({ data: {
            homeId: 'legacy-registration-home', custodianAccountId: f.account.id,
            admittedActionRequestId: randomUUID(), admittedInput: {}, enrolledMachineId: f.id,
            launch: { content: { t: 'plain', v: { funding: { kind: 'home' } } } },
            retention: {}, wakeOnAcceptedMessage: false,
        } });
        const registered = await f.register(f.legacyBearer, f.firstProposal());
        expect(registered.statusCode, registered.body).toBe(403);
        expect(registered.json()).toMatchObject({ error: 'credential_scope_denied' });
    });

    it.each([1, 2])("keeps an upgraded sign-in after %i automatic replacements and old Machine removals", async replacementCount => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        const predecessor = await f.register(f.legacyBearer, f.firstProposal());
        expect(predecessor.statusCode, predecessor.body).toBe(200);
        const upgraded = await app.inject({
            method: "POST", url: "/v1/auth/refresh/bootstrap",
            headers: { authorization: `Bearer ${f.legacyBearer}` },
        });
        expect(upgraded.statusCode, upgraded.body).toBe(200);
        const { token } = AccountRefreshCredentialResponseV1Schema.parse(upgraded.json());
        const signInId = (await auth.verifyTokenForRoute(token))?.signIn?.id;
        if (!signInId) throw new Error("Expected upgraded recorded sign-in");
        expect(await db.terminalSignInMachine.findFirst({
            where: { accountId: f.account.id, machineId: f.id, terminalSignInId: signInId, endedAt: null },
        })).not.toBeNull();
        const bound = await f.register(token, f.proposal());
        expect(bound.statusCode, bound.body).toBe(200);
        let replacementId = f.id;
        let intermediateId: string | undefined;
        for (let index = 0; index < replacementCount; index++) {
            const previousId = replacementId;
            replacementId = randomUUID();
            const replaced = await f.register(token, f.proposal(installationKeyPairFixture(), replacementId, randomUUID(), previousId));
            expect(replaced.statusCode, replaced.body).toBe(200);
            expect(replaced.json()).toMatchObject({ machineReplacement: { status: "applied" } });
            expect(await db.machine.findUniqueOrThrow({ where: { id: previousId }, select: { signInId: true } }))
                .toEqual({ signInId: null });
            expect(await db.machine.findUniqueOrThrow({ where: { id: replacementId }, select: { signInId: true } }))
                .toEqual({ signInId });
            expect(await db.terminalSignInMachine.findMany({ where: { accountId: f.account.id, machineId: replacementId } }))
                .toEqual([]);
            if (previousId !== f.id) intermediateId = previousId;
        }
        const holder = await auth.createToken(f.account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const remove = (machineId: string) => app.inject({
            method: "POST", url: `/v1/machines/${machineId}/revoke`, headers: { authorization: `Bearer ${holder}` },
        });
        if (intermediateId) {
            const removedIntermediate = await remove(intermediateId);
            expect(removedIntermediate.statusCode, removedIntermediate.body).toBe(200);
            expect(await auth.verifyTokenForRoute(token)).not.toBeNull();
        }
        const removed = await remove(f.id);
        expect(removed.statusCode, removed.body).toBe(200);
        expect(await auth.verifyTokenForRoute(f.legacyBearer)).toBeNull();
        expect(await auth.verifyTokenForRoute(token)).not.toBeNull();
        const reconnect = await f.register(token, { id: replacementId, metadata: "replacement-reconnect" });
        expect(reconnect.statusCode, reconnect.body).toBe(200);
        const removedReplacement = await remove(replacementId);
        expect(removedReplacement.statusCode, removedReplacement.body).toBe(200);
        expect(await auth.verifyTokenForRoute(token)).toBeNull();
        expect(await auth.verifyTokenForRoute(holder)).not.toBeNull();
    });

    it("projects the persisted Access class through opted-in Machine readers", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        const token = await auth.createToken(f.account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const headers = { authorization: `Bearer ${token}`, "x-happier-machine-access-class": "1" };
        const path = `/v1/machines/${f.id}`;
        const full = await app.inject({ method: "GET", url: path, headers });
        expect(full.statusCode, full.body).toBe(200);
        expect.soft(full.json().machine.accessClass).toBe("full");

        await db.machine.update({ where: { id: f.id }, data: { accessClass: "restricted" } });
        const exact = await app.inject({ method: "GET", url: path, headers });
        const list = await app.inject({ method: "GET", url: "/v1/machines", headers });
        const batch = await app.inject({
            method: "POST", url: "/v1/machines/read-batch", headers, payload: { machineIds: [f.id] },
        });
        expect(exact.statusCode, exact.body).toBe(200);
        expect(list.statusCode, list.body).toBe(200);
        expect(batch.statusCode, batch.body).toBe(200);
        expect.soft(exact.json().machine.accessClass).toBe("restricted");
        expect.soft(list.json()).toEqual([expect.objectContaining({ id: f.id, accessClass: "restricted" })]);
        expect.soft(batch.json().results).toEqual([
            expect.objectContaining({ machineId: f.id, machine: expect.objectContaining({ accessClass: "restricted" }) }),
        ]);

        const legacy = await app.inject({ method: "POST", url: "/v1/machines/read-batch",
            headers: { authorization: `Bearer ${token}` }, payload: { machineIds: [f.id] },
        });
        expect(legacy.statusCode, legacy.body).toBe(200);
        expect(legacy.json().results[0].machine).not.toHaveProperty("accessClass");
    });

    it("rejects a correctly signed predecessor upgrade request until Account enrollment exists", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        const request = {
            v: 1,
            homeId: await getOrCreateServerIdentityId(),
            accountId: f.account.id,
            machineId: f.id,
            installationId: f.proposal().installationId,
            installationEd25519Pk: f.proposal().installationPublicKey,
            signInId: null,
            xwingPk: Buffer.alloc(1216, 5).toString("base64url"),
        };
        const installationSignature = Buffer.from(tweetnacl.sign.detached(Buffer.from(
            createCanonicalJsonSigningInput({ domain: "happier:machine-content-root-request:v1", request }),
        ), f.installation.secretKey)).toString("base64url");
        const response = await app.inject({
            method: "POST",
            url: `/v1/machines/${f.id}/content-root-upgrade`,
            headers: { authorization: `Bearer ${f.legacyBearer}` },
            payload: { op: "request", request, installationSignature },
        });
        expect(response.statusCode, response.body).toBe(409);
    });

    it("does not treat a shared legacy bearer or a replayed Q signature as installation proof for GET", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        expect((await f.register(f.legacyBearer, f.firstProposal())).statusCode).toBe(200);
        const other = await fixture();
        const otherId = other.proposal().installationId;
        await db.machine.create({ data: {
            id: other.id, accountId: f.account.id, metadata: "second-predecessor",
            installationKeyIsPredecessor: true, installationId: otherId,
            installationPublicKey: new Uint8Array(other.installation.ed25519PublicKey),
            installationMlDsa65PublicKey: new Uint8Array(other.installation.publicKey),
        } });
        const path = `/v1/machines/${f.id}/content-root-upgrade`;
        const sameBearer = { authorization: `Bearer ${f.legacyBearer}` };
        function get(proof?: string) {
            return app.inject({ method: "GET", url: path, headers: {
                ...sameBearer,
                ...(proof ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof } : {}),
            } });
        }
        const proof = {
            v: 1 as const, alg: "ml-dsa-65-machine-installation-v1" as const,
            machineId: other.id, installationId: otherId, issuedAt: Date.now(), nonce: randomUUID(),
            method: "GET" as const, path,
            bodySha256Base64Url: createHash("sha256").update("null").digest("base64url"),
        };
        const secondInstallationProof = Buffer.from(JSON.stringify({ proof: {
            ...proof,
            signatureBase64Url: Buffer.from(signMachineInstallationMessage(
                createPluginInstallationManifestPublisherSigningInputV1({ proof }),
                other.installation.secretKey,
            )).toString("base64url"),
        } })).toString("base64url");
        const qSignature = Buffer.from(tweetnacl.sign.detached(Buffer.from(createCanonicalJsonSigningInput({
            domain: "happier:machine-content-root-request:v1",
            request: { v: 1, homeId: await getOrCreateServerIdentityId(), accountId: f.account.id, machineId: f.id,
                installationId: f.proposal().installationId, installationEd25519Pk: f.proposal().installationPublicKey,
                signInId: null, xwingPk: Buffer.alloc(1216, 5).toString("base64url") },
        })), f.installation.secretKey)).toString("base64url");
        const responses = await Promise.all([get(), get(secondInstallationProof), get(qSignature)]);
        expect(responses.map(response => response.statusCode), responses.map(response => response.body).join("\n"))
            .toEqual([403, 403, 403]);
    });

    it.each(["acknowledgement", "revocation", "signOutEverywhere", "replacement", "removal", "restriction"] as const)(
        "enforces access to the exact admitted capsule after %s",
        async outcome => {
            const recoverySecret = randomBytes(32);
            const incumbent = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
            const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
            const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
            const f = await fixture({
                publicKey: Buffer.from(incumbent.publicKey).toString("hex"),
                contentPublicKey,
                contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: incumbent.secretKey, contentPublicKey }),
            });
            await f.storePredecessor(f.installation.ed25519PublicKey);
            expect((await f.register(f.legacyBearer, f.firstProposal())).statusCode).toBe(200);
            const offlineMachineId = randomUUID();
            const offlineInstallationId = randomUUID();
            const offlineInstallation = installationKeyPairFixture();
            if (outcome === "replacement" || outcome === "removal") {
                await db.machine.create({ data: {
                    id: offlineMachineId, accountId: f.account.id, metadata: "offline-predecessor",
                    active: false, installationKeyIsPredecessor: true,
                    installationId: offlineInstallationId, installationPublicKey: offlineInstallation.ed25519PublicKey,
                } });
            }
            await getOrCreateServerIdentityId();
            const prepare = await inTx(tx => admitAccountPqEnrollmentInTx(tx, f.account.id, { operation: "prepare_pq_enrollment" }));
            if (prepare.status !== "ready") throw new Error("Expected enrollment preparation");
            const { homeId, accountId, ed25519Pk, predecessorInstallations } = prepare;
            const signing = deriveAccountSigningSeedV2(recoverySecret);
            const accountRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
            const mlDsa65Pk = encode(await deriveAccountMlDsa65PublicKey(signing));
            const xWingDraft11Pk = encode(accountRecipient.publicKey);
            const binding = { v: 1 as const, homeId, accountId, ed25519Pk, predecessorInstallations, mlDsa65Pk, xWingDraft11Pk };
            const possessionSignature = encode(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signing, randomBytes));
            const admitted = await inTx(tx => admitAccountPqEnrollmentInTx(tx, f.account.id, {
                operation: "enroll_pq", mlDsa65Pk, xWingDraft11Pk,
                incumbentSignature: encode(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), incumbent.secretKey)),
                possessionSignature,
            }));
            if (admitted.status !== "enrolled") throw new Error("Expected enrolled binding");
            const holder = await auth.createToken(f.account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
            const path = `/v1/machines/${f.id}/content-root-upgrade`;
            const post = (body: object, bearer = f.legacyBearer) => app.inject({
                method: "POST", url: path, headers: { authorization: `Bearer ${bearer}` }, payload: body,
            });
            const installationId = f.proposal().installationId;
            const installationRecipient = await createXWingDraft11Recipient(randomBytes(32));
            const request = {
                v: 1 as const, homeId, accountId, machineId: f.id, installationId, signInId: null,
                installationEd25519Pk: encode(f.installation.ed25519PublicKey), xwingPk: encode(installationRecipient.publicKey),
            };
            // A request left waiting by an earlier 0.3 build has no key proof. The computer replaces it with one that has.
            const unproven = { op: "request" as const, request,
                installationSignature: signMachineContentRootRequestV1(request, f.installation.secretKey) };
            const operation = { ...unproven,
                accountKeyProof: createMachineContentRootAccountKeyProofV1(request, deriveAccountMachineKeyFromRecoverySecret(recoverySecret)) };
            const readWaiting = async () => (await app.inject({ method: "GET", url: path, headers: { authorization: `Bearer ${holder}` } })).json().slot;
            for (const [sent, waiting] of [[unproven, unproven], [operation, operation], [unproven, operation]] as const) {
                const requested = await post(sent);
                expect(requested.statusCode, requested.body).toBe(200);
                expect(requested.json()).toEqual({ phase: "pending" });
                expect(await readWaiting()).toEqual({ phase: "pending", request: waiting });
            }
            const sealed = await sealMachineContentRootDeliveryV1({
                operation, enrollment: admitted.enrollment, expectedAccount: binding, recoverySecret, randomBytes,
                installed: { machineId: f.id, installationId, publicKey: f.installation.ed25519PublicKey },
            });
            if (!sealed) throw new Error("Expected a sealed daemon root");
            const delivery = await post({ op: "deliver", sealed: { ...sealed, capsule: encode(sealed.capsule) } }, holder);
            expect(delivery.statusCode, delivery.body).toBe(200);
            expect(delivery.json()).toEqual({ phase: "delivered" });

            const createReadProof = () => {
                const proof = {
                    v: 1 as const, alg: "ml-dsa-65-machine-installation-v1" as const,
                    machineId: f.id, installationId, issuedAt: Date.now(), nonce: randomUUID(), method: "GET" as const, path,
                    bodySha256Base64Url: createHash("sha256").update("null").digest("base64url"),
                };
                return encode(Buffer.from(JSON.stringify({ proof: {
                    ...proof, signatureBase64Url: encode(signMachineInstallationMessage(
                        createPluginInstallationManifestPublisherSigningInputV1({ proof }), f.installation.secretKey)),
                } })));
            };
            const proofHeader = createReadProof();
            const get = (bearer: string, header?: string) => app.inject({
                method: "GET", url: path, headers: { authorization: `Bearer ${bearer}`,
                    ...(header ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: header } : {}) },
            });
            const readSignIns = (query = "") => app.inject({
                method: "POST",
                url: `/v1/account/sign-ins/list${query}`,
                headers: { authorization: `Bearer ${holder}` },
                payload: {},
            });
            if (outcome === "acknowledgement" || outcome === "restriction") {
                const ordinary = await readSignIns();
                expect(ordinary.statusCode, ordinary.body).toBe(200);
                expect(ordinary.json()).not.toHaveProperty("upgradeBlockingMachineIds");
                const devices = await readSignIns("?includeUpgradeBlockers=1");
                expect(devices.statusCode, devices.body).toBe(200);
                expect(devices.json().upgradeBlockingMachineIds).toEqual([f.id]);
            }

            const byDaemon = await get(f.legacyBearer, proofHeader);
            expect(byDaemon.statusCode, byDaemon.body).toBe(200);
            expect(byDaemon.json()).toMatchObject({ slot: { phase: "delivered", sealed: { capsule: encode(sealed.capsule) } } });
            const byHolder = await get(holder);
            expect(byHolder.statusCode, byHolder.body).toBe(200);
            expect(byHolder.json()).toMatchObject({ slot: null });

            const ack = { op: "acknowledge", delivery: sealed.delivery,
                installationSignature: encode(tweetnacl.sign.detached(
                    createMachineContentRootAcknowledgementInputV1(sealed.delivery), f.installation.secretKey)) };
            if (outcome === "restriction") {
                // Seed a retained slot across the class change so the delivery boundary
                // proves its own refusal independently of conversion clearing the slot.
                await db.machine.update({ where: { id: f.id }, data: { accessClass: "restricted" } });
                const blockers = await readSignIns("?includeUpgradeBlockers=1");
                expect(blockers.statusCode, blockers.body).toBe(200);
                expect.soft(blockers.json().upgradeBlockingMachineIds).toEqual([]);
                expect.soft(await inTx(tx => readMachinePredecessorInstallationsInTx(tx, accountId))).toEqual([]);
                const holderRead = await get(holder);
                expect.soft(holderRead.statusCode).toBe(403);
                expect.soft(holderRead.json()).toEqual({ error: "machine_upgrade_forbidden" });
                expect.soft((await get(f.legacyBearer, createReadProof())).statusCode).toBe(403);
                expect.soft((await post({ op: "deliver", sealed: { ...sealed, capsule: encode(sealed.capsule) } }, holder)).statusCode).toBe(403);
                expect.soft((await post(operation)).statusCode).toBe(403);
                expect.soft((await post(ack)).statusCode).toBe(403);
                return;
            }
            const readSwitch = async () => (await db.account.findUniqueOrThrow({
                where: { id: accountId }, select: { accountScopedWriteV2At: true },
            })).accountScopedWriteV2At;
            if (outcome === "signOutEverywhere") {
                // Withdrawing every sign-in withdraws the last blocking reader, like revoke-one and legacy sign-out.
                await auth.signOutEverywhere(accountId);
                expect(await readSwitch()).toEqual(expect.any(Date));
                expect((await db.machine.findUniqueOrThrow({ where: { id: f.id } })).contentRootUpgradeV1).toBeNull();
                return;
            }
            if (outcome === "revocation") {
                const response = await app.inject({ method: "POST", url: `/v1/machines/${f.id}/revoke`,
                    headers: { authorization: `Bearer ${holder}` } });
                expect(response.statusCode, response.body).toBe(200);
                expect(await readSwitch()).toEqual(expect.any(Date));
                // Its first registration tied the 0.2 sign-in to this computer, so removing the computer ends that sign-in.
                expect((await post(ack)).statusCode).toBe(401);
                expect((await get(f.legacyBearer, proofHeader)).statusCode).toBe(401);
                expect((await db.machine.findUniqueOrThrow({ where: { id: f.id } })).contentRootUpgradeV1).toBeNull();
                return;
            }
            let accountFenceStatements = 0;
            const stopObserving = observePrismaRequests(db, { before: request => {
                if (!request.args || typeof request.args !== "object" || !("query" in request.args)) return;
                const query = request.args.query;
                if (typeof query === "string" && (
                    query.includes('SET "settingsVersion" = "settingsVersion"') || query.includes('FROM "Account" WHERE "id" = $1 FOR UPDATE')
                )) accountFenceStatements++;
            } });
            const accepted = await post(ack).finally(stopObserving);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toEqual({ phase: "ready" });
            if (outcome === "acknowledgement") {
                expect(accountFenceStatements).toBe(1);
                const devices = await readSignIns("?includeUpgradeBlockers=1");
                expect(devices.statusCode, devices.body).toBe(200);
                expect(devices.json().upgradeBlockingMachineIds).toEqual([]);
            }
            expect(await readSwitch()).toEqual(outcome === "acknowledgement" ? expect.any(Date) : null);
            if (outcome === "removal") {
                // The confirmed computer is not enough: the one never seen again holds the switch until the person removes it.
                expect((await readSignIns("?includeUpgradeBlockers=1")).json().upgradeBlockingMachineIds).toEqual([offlineMachineId]);
                const removed = await app.inject({ method: "POST", url: `/v1/machines/${offlineMachineId}/revoke`,
                    headers: { authorization: `Bearer ${holder}` } });
                expect(removed.statusCode, removed.body).toBe(200);
                expect(await readSwitch()).toEqual(expect.any(Date));
                expect((await readSignIns("?includeUpgradeBlockers=1")).json().upgradeBlockingMachineIds).toEqual([]);
            }
            if (outcome === "replacement") {
                await inTx(tx => applyMachineReplacement({
                    tx, accountId, oldMachineId: offlineMachineId, replacementMachineId: f.id,
                    reason: "manual_repair", source: "manual", actorUserId: accountId,
                }));
                const switched = await readSwitch();
                expect(switched).toEqual(expect.any(Date));
                const undo = await app.inject({
                    method: "DELETE", url: `/v1/machines/${offlineMachineId}/replacement`,
                    headers: { authorization: `Bearer ${holder}` },
                });
                expect(undo.statusCode, undo.body).toBe(200);
                expect(await readSwitch()).toEqual(switched);
                const fresh = await auth.createToken(accountId, undefined, {
                    signIn: "new", kind: "terminal", authority: "account_automation",
                });
                const signInId = (await auth.verifyToken(fresh))?.signIn?.id;
                if (!signInId) throw new Error("Expected current terminal sign-in");
                const repairProof = {
                    version: 1 as const, accountId, machineId: offlineMachineId,
                    installationId: offlineInstallationId, ...installationKeys(offlineInstallation), rePairSignInId: signInId,
                };
                const repaired = await f.register(fresh, {
                    id: offlineMachineId, metadata: "offline-predecessor",
                    installationId: offlineInstallationId, ...installationKeys(offlineInstallation),
                    rePairSignIn: true,
                    installationProof: signMachineInstallationPredecessorProof({ payload: repairProof, privateKey: offlineInstallation.secretKey }),
                });
                expect(repaired.statusCode, repaired.body).toBe(200);
                expect(repaired.json()).toMatchObject({ machineSignInRePair: true });

                const upgradedRequest = {
                    ...request, machineId: offlineMachineId, installationId: offlineInstallationId,
                    signInId, installationEd25519Pk: encode(offlineInstallation.ed25519PublicKey),
                };
                const directAck = {
                    v: 1 as const, source: "local-recovery" as const, accountXWingPk: xWingDraft11Pk,
                    requestId: computeMachineContentRootRequestIdV1(upgradedRequest),
                };
                const acknowledgement = createMachineContentRootDirectAcknowledgementInputV1(directAck);
                const payload = {
                    op: "acknowledge", ack: directAck,
                    request: {
                        op: "request", request: upgradedRequest,
                        installationSignature: signMachineContentRootRequestV1(upgradedRequest, offlineInstallation.secretKey),
                    },
                    installationSignature: encode(tweetnacl.sign.detached(acknowledgement, offlineInstallation.secretKey)),
                };
                const submitDirectAck = (accountSignature?: string) => app.inject({
                    method: "POST", url: `/v1/machines/${offlineMachineId}/content-root-upgrade`,
                    headers: { authorization: `Bearer ${fresh}` },
                    payload: { ...payload, accountSignature },
                });
                const pairedAck = { ...directAck, source: "paired" as const };
                const paired = await app.inject({
                    method: "POST", url: `/v1/machines/${offlineMachineId}/content-root-upgrade`,
                    headers: { authorization: `Bearer ${fresh}` },
                    payload: { ...payload, ack: pairedAck, installationSignature: encode(tweetnacl.sign.detached(
                        createMachineContentRootDirectAcknowledgementInputV1(pairedAck), offlineInstallation.secretKey,
                    )) },
                });
                expect(paired.statusCode, paired.body).toBe(403);
                expect(paired.json()).toEqual({ error: "machine_upgrade_forbidden" });
                expect((await db.machine.findUniqueOrThrow({ where: { id: offlineMachineId } })).contentRootUpgradeV1).toBeNull();
                expect((await submitDirectAck()).statusCode).toBe(403);
                const ready = await submitDirectAck(encode(await signAccountMlDsa65(acknowledgement, signing, randomBytes)));
                expect(ready.statusCode, ready.body).toBe(200);
                expect(ready.json()).toEqual({ phase: "ready" });
                expect(await readSwitch()).toEqual(switched);
            }
            expect((await post(ack)).json()).toEqual({ phase: "ready" });
            const { contentRootUpgradeV1 } = await db.machine.findUniqueOrThrow({ where: { id: f.id } });
            expect(contentRootUpgradeV1).toMatchObject({ phase: "ready", acknowledgement: sealed.delivery });
            expect(contentRootUpgradeV1).not.toHaveProperty("sealed");
            expect((await get(f.legacyBearer, proofHeader)).statusCode).toBe(200);
            await db.machine.update({ where: { id: f.id }, data: { contentRootUpgradeV1: {
                phase: "ready", request: operation,
                acknowledgement: { ...sealed.delivery, accountXWingPk: encode(installationRecipient.publicKey) },
                installationSignature: ack.installationSignature,
            } } });
            expect((await get(holder)).statusCode).toBe(403);
        },
    );

    it("still waits for a recently used 0.2 computer after five weeks asleep", async () => {
        const enrollmentTime = Date.now();
        const dayMs = 24 * 60 * 60 * 1000;
        const recoverySecret = randomBytes(32);
        const incumbent = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
        const first = await fixture({
            publicKey: Buffer.from(incumbent.publicKey).toString("hex"), contentPublicKey,
            contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: incumbent.secretKey, contentPublicKey }),
        });
        await first.storePredecessor(first.installation.ed25519PublicKey);
        const accountId = first.account.id;
        const daysAgo = (days: number) => new Date(enrollmentTime - days * dayMs);
        const longUnusedMachineId = randomUUID();
        await db.machine.create({ data: { id: longUnusedMachineId, accountId, metadata: "long unused", active: false,
            installationKeyIsPredecessor: true, installationId: randomUUID(),
            installationPublicKey: installationKeyPairFixture().ed25519PublicKey, lastActiveAt: daysAgo(45) } });
        const issuer = await createReleasedTokenGenerator({ service: "handy", seed });
        const second = { id: randomUUID(), installationId: randomUUID(), installation: installationKeyPairFixture(),
            legacyBearer: await issuer.new({ user: accountId, extras: { session: randomUUID() } }) };
        await db.machine.create({ data: { id: second.id, accountId, metadata: "switched-off", active: false, lastActiveAt: daysAgo(10),
            installationKeyIsPredecessor: true, installationId: second.installationId,
            installationPublicKey: new Uint8Array(second.installation.ed25519PublicKey) } });

        // The App is opened for the first time: it sets the Account up. The second computer is off.
        await getOrCreateServerIdentityId();
        await enrollAccountFromRecoverySecretV1({ homeId: await getOrCreateServerIdentityId(), accountId, recoverySecret, randomBytes,
            credentialIsCurrent: async () => true, mutate: async request => {
                const result = await inTx(tx => admitAccountPqEnrollmentInTx(tx, accountId, request));
                if (result.status !== "ready" && result.status !== "enrolled") throw new Error(`Expected the setup, got ${result.status}`);
                return result;
            } });
        const { pqEnrollmentPredecessorInstallations } = await db.account.findUniqueOrThrow({
            where: { id: accountId }, select: { pqEnrollmentPredecessorInstallations: true },
        });
        expect.soft(pqEnrollmentPredecessorInstallations).toEqual([
            computeAccountPqEnrollmentPredecessorInstallationId(first.id, first.installation.ed25519PublicKey),
            computeAccountPqEnrollmentPredecessorInstallationId(second.id, second.installation.ed25519PublicKey),
        ].sort());
        const holder = await auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const homeId = await getOrCreateServerIdentityId();
        const send = (machineId: string, bearer: string, payload: object) => app.inject({ method: "POST",
            url: `/v1/machines/${machineId}/content-root-upgrade`, headers: { authorization: `Bearer ${bearer}` }, payload });
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
        /** One computer's own request, the App's delivery at its next opening, and the computer's confirmation. */
        const receiveKey = async (computer: Readonly<{ id: string; installationId: string; installation: ReturnType<typeof installationKeyPairFixture>; legacyBearer: string }>) => {
            const seed = randomBytes(32);
            const request = { v: 1 as const, homeId, accountId, machineId: computer.id, installationId: computer.installationId, signInId: null,
                installationEd25519Pk: encode(computer.installation.ed25519PublicKey), xwingPk: encode((await createXWingDraft11Recipient(seed)).publicKey) };
            const asked = await send(computer.id, computer.legacyBearer, { op: "request", request,
                installationSignature: signMachineContentRootRequestV1(request, computer.installation.secretKey),
                accountKeyProof: createMachineContentRootAccountKeyProofV1(request, machineKey) });
            expect(asked.json(), asked.body).toEqual({ phase: "pending" });
            expect(await inTx(tx => listPendingMachineContentRootIdsInTx(tx, accountId)), "the App finds it when it opens").toEqual([computer.id]);
            const waiting = await app.inject({ method: "GET", url: `/v1/machines/${computer.id}/content-root-upgrade`,
                headers: { authorization: `Bearer ${holder}` } });
            const delivered = await preparePendingMachineContentRootDeliveryV1({ state: waiting.json(), homeId, accountId, machineId: computer.id,
                recoverySecret, randomBytes });
            if (!delivered) throw new Error("Expected the App to seal the key for this computer");
            const delivery = await send(computer.id, holder, delivered);
            expect(delivery.json(), delivery.body).toEqual({ phase: "delivered" });
            const confirmed = await send(computer.id, computer.legacyBearer, { op: "acknowledge", delivery: delivered.sealed.delivery,
                installationSignature: encode(tweetnacl.sign.detached(
                    createMachineContentRootAcknowledgementInputV1(delivered.sealed.delivery), computer.installation.secretKey)) });
            expect(confirmed.json(), confirmed.body).toEqual({ phase: "ready" });
        };
        const connect = (computer: Readonly<{ id: string; installationId: string; installation: ReturnType<typeof installationKeyPairFixture>; legacyBearer: string }>, proposal = first.proposal) =>
            first.register(computer.legacyBearer, proposal(computer.installation, computer.id, computer.installationId));
        const readWriteRule = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId } })).accountScopedWriteV2At;
        const readPairingStatus = async () => {
            const response = await app.inject({ method: "POST", url: `/v1/machines/read-batch?${MACHINE_PAIRING_STATUS_QUERY_V1}=1`,
                headers: { authorization: `Bearer ${holder}` }, payload: { machineIds: [longUnusedMachineId] } });
            expect(response.statusCode, response.body).toBe(200);
            const [result] = MachineReadBatchResponseV1Schema.parse(response.json()).results;
            if (!result || result.status !== "found") throw new Error("Expected the long-unused Machine");
            return result.machine.pairingRequired;
        };
        const on = { id: first.id, installationId: first.proposal().installationId, installation: first.installation, legacyBearer: first.legacyBearer };

        await receiveKey(on);
        expect((await connect(on, first.firstProposal)).statusCode).toBe(200);
        // Content stays readable for the computer that is off: the Account keeps its older write rule until that one has the key.
        expect(await readWriteRule()).toBeNull();
        expect(await readPairingStatus()).toBeUndefined();

        const readBlockers = () => app.inject({
            method: "POST", url: ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
            headers: { authorization: `Bearer ${holder}` }, payload: { includeUpgradeBlockers: true },
        });
        const blockers = await readBlockers();
        expect(blockers.statusCode, blockers.body).toBe(200);
        expect.soft(AccountSignInsListOutputSchema.parse(blockers.json()).upgradeBlockingMachineIds).toEqual([second.id]);

        const clock = vi.spyOn(Date, "now").mockReturnValue(enrollmentTime + 35 * dayMs);
        onTestFinished(() => { clock.mockRestore(); });
        const afterSleep = await readBlockers();
        expect(afterSleep.statusCode, afterSleep.body).toBe(200);
        expect.soft(AccountSignInsListOutputSchema.parse(afterSleep.json()).upgradeBlockingMachineIds).toEqual([second.id]);
        expect(await readWriteRule()).toBeNull();

        // The second computer starts with 0.3 and its existing 0.2 sign-in.
        const late = await connect(second, first.firstProposal);
        expect(late.statusCode, late.body).toBe(200);
        await receiveKey(second);
        expect.soft(await readWriteRule()).toEqual(expect.any(Date));
        expect(await readPairingStatus()).toBe(true);
        for (const computer of [on, second]) expect((await connect(computer)).statusCode, "both keep their sign-in").toBe(200);
    });

    it("keeps a long unused 0.2 computer and its Session when the user pairs it again", async () => {
        const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
        const recoverySecret = randomBytes(32);
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const f = await fixture(createSignedAccountContentBinding(contentPublicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)));
        const accountId = f.account.id;
        const homeId = await getOrCreateServerIdentityId();
        const installationId = f.proposal().installationId;
        const holder = await auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const holderHeaders = { authorization: `Bearer ${holder}` };

        const dataKey = randomBytes(32);
        const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({
            suite: "legacy", purpose: "machine", recipientPublicKey: contentPublicKey, dataKey, randomBytes,
        });
        await f.storePredecessor(f.installation.ed25519PublicKey);
        await db.machine.update({ where: { id: f.id }, data: {
            lastActiveAt: new Date(Date.now() - 45 * 24 * 60 * 60 * 1000), dataEncryptionKey,
        } });
        const session = await db.session.create({
            data: { accountId, tag: "predecessor-session", metadata: "encrypted-session", encryptionMode: "e2ee" },
        });
        const access = await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
            accountId, machineId: f.id, sessionId: session.id, data: "sealed-session-key",
        }));
        expect(access).toMatchObject({ ok: true });

        await enrollAccountFromRecoverySecretV1({ homeId, accountId, recoverySecret, randomBytes,
            credentialIsCurrent: async () => true, mutate: async payload => {
                const response = await app.inject({
                    method: "PATCH", url: "/v1/account/encryption", headers: holderHeaders, payload,
                });
                expect(response.statusCode, response.body).toBe(200);
                return AccountPqEnrollmentMutationResponseV1Schema.parse(response.json());
            } });
        const switched = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: {
            accountScopedWriteV2At: true, pqEnrollmentPredecessorInstallations: true,
        } });
        expect.soft(switched.pqEnrollmentPredecessorInstallations).toEqual([]);
        expect.soft(switched.accountScopedWriteV2At).toEqual(expect.any(Date));

        const current = { metadata: "new-registration-metadata", dataEncryptionKey: Buffer.from(dataEncryptionKey).toString("base64") };
        const proposal = { ...f.firstProposal(), ...current };
        const reconnect = await f.register(f.legacyBearer, proposal);
        expect.soft(reconnect.statusCode).toBe(409);
        expect.soft(reconnect.json().reason).toBe("machine_registration_sign_in_required");
        const upgradeUrl = `/v1/machines/${f.id}/content-root-upgrade`;
        const recipient = await createXWingDraft11Recipient(randomBytes(32));
        const legacyRequest = { v: 1 as const, homeId, accountId, machineId: f.id, installationId, signInId: null,
            installationEd25519Pk: encode(f.installation.ed25519PublicKey), xwingPk: encode(recipient.publicKey) };
        const legacyDelivery = await app.inject({
            method: "POST", url: upgradeUrl, headers: { authorization: `Bearer ${f.legacyBearer}` }, payload: {
                op: "request", request: legacyRequest,
                installationSignature: signMachineContentRootRequestV1(legacyRequest, f.installation.secretKey),
                accountKeyProof: createMachineContentRootAccountKeyProofV1(legacyRequest, machineKey),
            },
        });
        expect.soft(legacyDelivery.statusCode).toBe(403);

        const terminal = tweetnacl.box.keyPair();
        const pairingSecret = randomBytes(32);
        const publicKey = Buffer.from(terminal.publicKey).toString("base64");
        const createdAtMs = Date.now();
        const requested = await app.inject({
            method: "POST", url: "/v1/auth/request", payload: {
                publicKey, supportsV2: true, claimSecretHash: createHash("sha256").update(pairingSecret).digest("base64url"),
            },
        });
        expect(requested.statusCode, requested.body).toBe(200);
        const { expiresAt } = z.object({ state: z.literal("requested"), expiresAt: z.number() }).parse(requested.json());
        const claim = () => app.inject({ method: "POST", url: "/v1/auth/request/claim",
            payload: { publicKey, claimSecret: encode(pairingSecret) } });
        const pending = await claim();
        expect(pending.statusCode, pending.body).toBe(200);
        expect(pending.json()).toEqual({ state: "requested" });

        const transcript = { terminalEphemeralPublicKey: terminal.publicKey, pairingSecret, createdAtMs, expiresAtMs: expiresAt };
        const sealed = sealTerminalProvisioningV3Payload({ ...transcript, contentPrivateKey: machineKey, contentRoot, randomBytes });
        const approved = await app.inject({
            method: "POST", url: "/v1/auth/response", headers: holderHeaders,
            payload: { publicKey, responseKind: "dataKey", response: Buffer.from(sealed).toString("base64") },
        });
        expect(approved.statusCode, approved.body).toBe(200);
        const acquired = await claim();
        expect(acquired.statusCode, acquired.body).toBe(200);
        const paired = z.object({
            state: z.literal("authorized"), token: z.string(), response: z.string(),
        }).parse(acquired.json());
        const material = openTerminalProvisioningV3Response({
            ...transcript, recipientSecretKey: terminal.secretKey, nowMs: Date.now(), payload: Buffer.from(paired.response, "base64"),
        });
        if (material?.type !== "dataKey" || !material.contentRoot) throw new Error("Expected approved encrypted Account material");
        expect(material.contentRoot).toEqual(new Uint8Array(contentRoot));
        expect(material.key).toEqual(new Uint8Array(machineKey));

        const registered = await f.register(paired.token, proposal);
        expect(registered.statusCode, registered.body).toBe(200);
        expect(registered.json()).toMatchObject({ machine: { id: f.id } });
        const signInId = (await auth.verifyToken(paired.token))?.signIn?.id;
        if (!signInId) throw new Error("Expected the claimed terminal sign-in");
        const request = { ...legacyRequest, signInId };
        const accountRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(material.contentRoot));
        const ack = { v: 1 as const, source: "paired" as const, requestId: computeMachineContentRootRequestIdV1(request),
            accountXWingPk: encode(accountRecipient.publicKey) };
        const acknowledged = await app.inject({
            method: "POST", url: upgradeUrl, headers: { authorization: `Bearer ${paired.token}` }, payload: {
                op: "acknowledge", ack, request: {
                    op: "request", request, installationSignature: signMachineContentRootRequestV1(request, f.installation.secretKey),
                },
                installationSignature: encode(tweetnacl.sign.detached(
                    createMachineContentRootDirectAcknowledgementInputV1(ack), f.installation.secretKey)),
            },
        });
        expect(acknowledged.statusCode, acknowledged.body).toBe(200);
        expect(acknowledged.json()).toEqual({ phase: "ready" });
        const again = await f.register(paired.token, { ...f.proposal(), ...current });
        expect(again.statusCode, again.body).toBe(200);
        const machines = await db.machine.findMany({ where: { accountId }, select: {
            id: true, signInId: true, replacedByMachineId: true, metadata: true, dataEncryptionKey: true,
        } });
        expect(machines).toEqual([{ id: f.id, signInId, replacedByMachineId: null, metadata: f.proposal().metadata, dataEncryptionKey }]);
        const envelope = machines[0]?.dataEncryptionKey;
        if (!envelope) throw new Error("Expected the persisted Machine data key envelope");
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: material.key }))
            .toEqual(new Uint8Array(dataKey));
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { metadata: true } }))
            .toEqual({ metadata: session.metadata });
        expect(await db.accessKey.findMany({ where: { accountId }, select: { machineId: true, sessionId: true, data: true } }))
            .toEqual([{ machineId: f.id, sessionId: session.id, data: "sealed-session-key" }]);
        expect(await inTx(tx => hasCurrentSessionScopedMachineAccessInTx({ tx, accountId, machineId: f.id, sessionId: session.id })))
            .toBe(true);
    });

    it("publishes and reopens the retained scheduled snapshot with a ready Machine while the Account stamp is pending", async () => {
        const recoverySecret = new Uint8Array(32).fill(7);
        const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const accountContentBinding = createSignedAccountContentBinding(contentPublicKey, signing);
        const f = await fixture(accountContentBinding);
        const offline = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        expect((await f.register(f.legacyBearer, f.firstProposal())).statusCode).toBe(200);
        await db.machine.create({ data: {
            id: offline.id, accountId: f.account.id, metadata: "offline-predecessor", active: false,
            installationKeyIsPredecessor: true, installationId: offline.proposal().installationId,
            installationPublicKey: new Uint8Array(offline.installation.ed25519PublicKey),
        } });
        const admittedAt = new Date();
        const dueAt = new Date(admittedAt.getTime() - 1_000);
        // Restore the captured 0.2 template bytes, then let the current queue admit the Run and its assignment.
        const automationId = "b".repeat(43);
        const automation = await db.automation.create({ data: {
            id: automationId, accountId: f.account.id, name: "Retained schedule", enabled: true,
            targetType: "existing_session", templateVersion: 3,
            templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
            assignments: { create: { machineId: f.id, enabled: true } },
            triggers: { create: { id: automationId, kind: "schedule", enabled: true, scheduleKind: "interval", everyMs: 60_000, nextRunAt: dueAt } },
        }, select: { id: true, triggers: { select: { id: true, revision: true } } } });
        const trigger = automation.triggers[0]!;
        const occurrence = await inTx(tx => admitDueAutomationScheduleTriggerTx({ tx, triggerId: trigger.id,
            expectedRevision: trigger.revision, expectedNextRunAt: dueAt, now: admittedAt }));
        expect(occurrence).toMatchObject({ kind: "admitted", run: { state: "queued", attempt: 0 } });
        if (occurrence?.kind !== "admitted") throw new Error("Expected the retained scheduled occurrence");
        const runId = occurrence.run.id;
        expect(await db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: { scheduledAt: true, dueAt: true, legacyManualIdempotencyKey: true },
        })).toEqual({ scheduledAt: admittedAt, dueAt, legacyManualIdempotencyKey: null });
        const holder = await auth.createToken(f.account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const listPath = `/v3/automations/${automationId}/runs`;
        const headers = { authorization: `Bearer ${holder}` };
        // Released Run rows use revision zero and their padded, truncated Run/Automation ID.
        const [migrated] = await db.$queryRaw<Array<{ occurrenceKey: string }>>`
            UPDATE "AutomationRun"
            SET "causeTriggerRevision" = 0,
                "occurrenceKey" = substr("id" || '_' || "automationId" || '___________________________________________', 1, 43),
                "executionInputEnvelope" = NULL
            WHERE "id" = ${runId}
            RETURNING "occurrenceKey"
        `;
        if (!migrated) throw new Error("Expected the retained scheduled Run row");
        const { occurrenceKey } = migrated;
        expect(occurrenceKey.endsWith("b")).toBe(true);
        expect(AutomationOccurrenceKeyV1Schema.safeParse(occurrenceKey).success).toBe(false);
        const beforeEnrollment = await app.inject({ method: "GET", url: `${listPath}/${runId}`, headers });
        expect(beforeEnrollment.statusCode, beforeEnrollment.body).toBe(200);
        expect.soft(AutomationV3RunDetailSchema.parse(beforeEnrollment.json())).toMatchObject({
            id: runId, state: "queued", attempt: 0,
            retainedReadinessHold: { reason: "recipient_unavailable", recipientReason: "encryption_setup_required" },
        });
        const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
        const installationId = f.proposal().installationId;
        const origin = "https://machine-cutover.test";
        onTestFinished(installAxiosFastifyAdapter({ app, origin }));
        const identity = MachineInstallationIdentityV1Schema.parse({ version: 1, installationId, createdAt: Date.now(),
            publicKey: encode(f.installation.ed25519PublicKey), privateKey: encode(f.installation.secretKey) });
        const client = runWithServerHttpBaseUrl(origin, () => createAutomationClaimClient({ token: holder,
            createPublisherHeader: request => signPluginInstallationPublisherHeader({ ...request, identity, machineId: f.id }) }));
        const claim = () => client.claimRun({ machineId: f.id, scope: "execution", leaseDurationMs: 30_000 });
        expect((await claim()).run, "An unenrolled Account cannot lease this retained scheduled Run").toBeNull();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId },
            select: { state: true, attempt: true, executionInputEnvelope: true },
        })).toEqual({ state: "queued", attempt: 0, executionInputEnvelope: null });
        const observeClaimWakes = (targetMachineId: string) => {
            const updates: UpdatePayload[] = [];
            const socket = { data: {}, emit(event: string, payload: UpdatePayload) {
                if (event === "update" && payload.body.t === "automation-run-updated") updates.push(payload);
            } } as unknown as Socket;
            const connection: ClientConnection = { connectionType: "machine-scoped", userId: f.account.id, machineId: targetMachineId, socket };
            eventRouter.addConnection(f.account.id, connection);
            onTestFinished(() => eventRouter.removeConnection(f.account.id, connection));
            return updates;
        };
        const selectedWakes = observeClaimWakes(f.id);
        const nearbyMachineWakes = observeClaimWakes(offline.id);
        const pendingWake = expect.objectContaining({
            t: "automation-run-updated", runId, state: "queued", attempt: 0, targetMachineId: f.id,
        });
        const enrollment = await enrollE2eeFixtureAccount(f.account.id, recoverySecret);
        expect.soft(selectedWakes.map(({ body }) => body), "Account enrollment wakes the original scheduled Run once").toEqual([pendingWake]);
        expect(nearbyMachineWakes).toEqual([]);
        const binding = enrollment.binding;
        const { homeId, accountId } = binding;
        const [listed, detailed] = await Promise.all([
            app.inject({ method: "GET", url: listPath, headers }),
            app.inject({ method: "GET", url: `${listPath}/${runId}`, headers }),
        ]);
        expect.soft(listed.statusCode, listed.body).toBe(200);
        expect.soft(detailed.statusCode, detailed.body).toBe(200);
        if (listed.statusCode !== 200 || detailed.statusCode !== 200) return;
        const expectedRun = { id: runId, attempt: 0, state: "queued", cause: {
            kind: "trigger", triggerKind: "schedule", triggerId: automationId, triggerRevision: 0,
            occurrenceKey, occurredAt: dueAt.getTime(), evidence: { scheduledFor: dueAt.getTime() },
        } };
        expect(AutomationV3RunListResponseSchema.parse(listed.json()).runs).toMatchObject([expectedRun]);
        const detail = AutomationV3RunDetailSchema.parse(detailed.json());
        expect.soft(detail).toMatchObject({ ...expectedRun, retainedReadinessHold: {
            reason: "machine_delivery_pending", machineId: f.id,
        } });
        const originWhere = encodeAutomationRunCause(detail.cause);
        expect(await db.automationRun.findFirstOrThrow({
            where: { id: runId, accountId, automationId, originKind: "automation", ...originWhere },
            select: { occurrenceKey: true },
        })).toEqual({ occurrenceKey });
        await expect(inTx(tx => admitAutomationRunTx({
            tx, accountId, automationId, now: dueAt, cause: detail.cause,
        }))).rejects.toBeInstanceOf(z.core.$ZodError);
        const path = `/v1/machines/${f.id}/content-root-upgrade`;
        const post = (body: object, bearer = f.legacyBearer) => app.inject({
            method: "POST", url: path, headers: { authorization: `Bearer ${bearer}` }, payload: body,
        });
        const installationSeed = randomBytes(32);
        const installationRecipient = await createXWingDraft11Recipient(installationSeed);
        onTestFinished(() => { installationSeed.fill(0); installationRecipient.secretKey.fill(0); });
        const request = {
            v: 1 as const, homeId, accountId, machineId: f.id, installationId, signInId: null,
            installationEd25519Pk: encode(f.installation.ed25519PublicKey), xwingPk: encode(installationRecipient.publicKey),
        };
        const operation = { op: "request" as const, request,
            installationSignature: signMachineContentRootRequestV1(request, f.installation.secretKey),
            accountKeyProof: createMachineContentRootAccountKeyProofV1(request, deriveAccountMachineKeyFromRecoverySecret(recoverySecret)) };
        const requested = await post(operation);
        expect(requested.statusCode, requested.body).toBe(200);
        expect(requested.json()).toEqual({ phase: "pending" });
        const sealed = await sealMachineContentRootDeliveryV1({
            operation, enrollment, expectedAccount: binding, recoverySecret, randomBytes,
            installed: { machineId: f.id, installationId, publicKey: f.installation.ed25519PublicKey },
        });
        if (!sealed) throw new Error("Expected a sealed daemon root");
        const delivery = await post({ op: "deliver", sealed: { ...sealed, capsule: encode(sealed.capsule) } }, holder);
        expect(delivery.statusCode, delivery.body).toBe(200);
        expect(delivery.json()).toEqual({ phase: "delivered" });

        const readWriteStamp = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId },
            select: { accountScopedWriteV2At: true } })).accountScopedWriteV2At;
        expect(await readWriteStamp()).toBeNull();
        const storage = (body: object) => app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH, payload: body,
            headers: { authorization: `Bearer ${holder}`, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                signPluginInstallationPublisherHeader({ identity, machineId: f.id, method: "POST", path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body }) } });
        const runDetailPath = `/v3/automations/${automationId}/runs/${runId}`;
        const beforeAck = await app.inject({ method: "GET", url: runDetailPath, headers });
        expect(beforeAck.statusCode, beforeAck.body).toBe(200);
        expect.soft(AutomationV3RunDetailSchema.parse(beforeAck.json())).toMatchObject({
            id: runId, state: "queued", attempt: 0,
            retainedReadinessHold: { reason: "machine_delivery_pending", machineId: f.id },
        });
        expect(beforeEnrollment.headers.etag).toEqual(expect.any(String));
        expect(beforeAck.headers.etag).toEqual(expect.any(String));
        expect.soft(beforeAck.headers.etag).not.toEqual(beforeEnrollment.headers.etag);
        expect((await claim()).run, "An enrolled Account still needs the selected Machine delivery").toBeNull();
        const ack = { op: "acknowledge", delivery: sealed.delivery,
            installationSignature: encode(tweetnacl.sign.detached(
                createMachineContentRootAcknowledgementInputV1(sealed.delivery), f.installation.secretKey)) };
        const acknowledged = await post(ack);
        expect(acknowledged.statusCode, acknowledged.body).toBe(200);
        expect(acknowledged.json()).toEqual({ phase: "ready" });
        expect(selectedWakes.map(({ body }) => body)).toEqual([pendingWake, pendingWake]);
        expect(nearbyMachineWakes).toEqual([]);
        const afterAck = await app.inject({ method: "GET", url: runDetailPath,
            headers: { ...headers, "if-none-match": beforeAck.headers.etag } });
        expect(afterAck.statusCode, afterAck.body).toBe(200);
        const readyDetail = AutomationV3RunDetailSchema.parse(afterAck.json());
        expect(readyDetail).toMatchObject({ id: runId, state: "queued", attempt: 0 });
        expect(readyDetail).not.toHaveProperty("retainedReadinessHold");
        const response = await claim();
        expect(response.run, "the ready selected Machine receives the original retained occurrence").toMatchObject({
            id: runId, attempt: 1, cause: expectedRun.cause,
        });
        const claimed = response.run;
        if (claimed?.recipeKind !== "legacy" || claimed.executionInputEnvelope === null || !("accountCurrentness" in response)) {
            throw new Error("Expected the retained occurrence and Account currentness");
        }
        const claimCurrentness = response.accountCurrentness;
        const executionInput = AutomationRunExecutionInputV1Schema.parse(JSON.parse(claimed.executionInputEnvelope));
        expect(executionInput.origin).toEqual({ kind: "scheduled", scheduledFor: dueAt.getTime() });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { occurrenceKey: true } }))
            .toEqual({ occurrenceKey });
        const contentRoot = await openMachineContentRootDeliveryV1({
            operation, enrollment, expectedAccount: binding, sealed,
            installed: { machineId: f.id, installationId, publicKey: f.installation.ed25519PublicKey },
            installationXWingSeed: installationSeed, legacySecret: machineKey,
        });
        if (!contentRoot || claimCurrentness.mode !== "e2ee") throw new Error("Expected the acknowledged installed root");
        onTestFinished(() => { machineKey.fill(0); contentRoot.fill(0); });
        const material = { type: "dataKey" as const, machineKey, contentRoot };
        const opened = openAutomationTemplateStoredV1({ templateCiphertext: executionInput.templateCiphertext,
            accountMode: "e2ee", material });
        if (!opened.ok) throw new Error(opened.code);
        const converted = convertLegacyAutomationRecipeToInlineWorkflowV1({
            legacyTemplate: { template: opened.template, targetType: executionInput.targetType }, machineId: f.id,
            session: { project: { machineId: f.id, directory: opened.template.directory! },
                executionSelection: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } } },
        });
        if (converted.kind !== "available") throw new Error(converted.reason);
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition: converted.definition,
            context: { source: { kind: "automation", automationId }, inputs: {},
                machineId: f.id, executionTarget: converted.executionTarget,
                workspaceTarget: { project: { machineId: f.id, directory: converted.project.directory,
                    checkoutRootPath: converted.project.directory } },
                authorization: { principal: { kind: "host" } } },
            admission: { kind: "user" }, effects: { resolveTargetAvailability: async () => true,
                admitSessionAuthority: async target => target.address.sessionId === opened.template.existingSessionId,
                resolveSessionTarget: async value => typeof value === "object" && value !== null
                    && "sessionId" in value && value.sessionId === opened.template.existingSessionId
                    && "serverId" in value && typeof value.serverId === "string"
                    ? { address: { serverId: value.serverId, sessionId: String(value.sessionId) }, machineId: f.id } : null },
        });
        expect(accepted, "Materialize the opened frozen occurrence with the complete workspace descriptor").toMatchObject({ ok: true });
        if (!accepted.ok) throw new Error(accepted.error.code);
        const projected = await storage({ operation: "run-key.census", runId: claimed.id, sourceArtifactId: null,
            publisherMachineId: f.id });
        expect(projected.statusCode, projected.body).toBe(200);
        const census = WorkflowRunRecipientCensusResponseV1Schema.parse(projected.json());
        const encryption = { kind: "available" as const, witness: claimCurrentness,
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee", material,
                dataKeyPublicKey: contentPublicKey }) };
        expect(census.ownerWriteRecipient, "the installed writer receives the current owner recipient").toMatchObject({ kind: "other" });
        const wrapped = await prepareWorkflowRunDataKeyV1({ accountId, census, homeId, randomBytes, encryption });
        const { runCrypto } = wrapped;
        if (runCrypto.mode !== "e2ee") throw new Error("Expected a sealed Workflow Run");
        onTestFinished(() => { runCrypto.runDataKey.fill(0); });
        const snapshot = sealWorkflowRunAcceptedEnvelopesV1({ accountId, runId: claimed.id,
            acceptedSnapshot: accepted.snapshot, ...runCrypto, randomBytes });
        const published = await storage({ operation: "accepted-snapshot.resolve", publisherMachineId: f.id,
            runId, automationId, expectedAttempt: claimed.attempt, expectedRevision: claimed.revision,
            accountCurrentness: claimCurrentness, definitionEnvelope: claimed.executionInputEnvelope,
            visibleTeamId: census.visibleTeamId, recipientKeyEnvelopes: wrapped.recipientKeyEnvelopes, ...snapshot });
        expect(published.statusCode, published.body).toBe(200);
        expect(published.json()).toMatchObject({ disposition: "created", run: { id: runId } });
        const reopened = await storage({ operation: "get", runId });
        expect(reopened.statusCode, reopened.body).toBe(200);
        const projection = reopened.json();
        expect(projection).toMatchObject({ run: { id: runId }, acceptedEnvelope: snapshot.acceptedEnvelope });
        const reopenedKey = await resolveWorkflowRunDataKeyV1({ encryption,
            census: WorkflowRunRecipientCensusResponseV1Schema.parse(projection.keyCensus) });
        if (reopenedKey.kind !== "available" || reopenedKey.encryption.runCrypto.mode !== "e2ee") {
            throw new Error("Expected the persisted scheduled snapshot key");
        }
        const readCrypto = reopenedKey.encryption.runCrypto;
        onTestFinished(() => { readCrypto.runDataKey.fill(0); });
        expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...readCrypto,
            binding: { v: 1, purpose: "accepted_snapshot", accountId, runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(projection.acceptedEnvelope) })).toEqual({ kind: "available", content: accepted.snapshot });
        expect(await readWriteStamp()).toBeNull();
    });

    it("publishes and reopens a retained Run Now snapshot after the Account switch", async () => {
        const recoverySecret = new Uint8Array(32).fill(8);
        const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const accountContentBinding = createSignedAccountContentBinding(contentPublicKey, signing);
        const f = await fixture(accountContentBinding);
        await f.storePredecessor(f.installation.ed25519PublicKey);
        expect((await f.register(f.legacyBearer, f.firstProposal())).statusCode).toBe(200);
        // Restore a definition from the released producer, then invoke the current signed Run Now route.
        const automation = await db.automation.create({ data: {
            accountId: f.account.id, name: "Retained Run Now", enabled: true,
            targetType: "existing_session", templateVersion: 3,
            templateCiphertext: resealReleasedTemplate(machineKey),
            assignments: { create: { machineId: f.id, enabled: true } },
        }, select: { id: true } });
        const automationId = automation.id;
        const enrollment = await enrollE2eeFixtureAccount(f.account.id, recoverySecret);
        const binding = enrollment.binding;
        const { homeId, accountId } = binding;
        const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
        const holder = await auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const path = `/v1/machines/${f.id}/content-root-upgrade`;
        const post = (body: object, bearer = f.legacyBearer) => app.inject({
            method: "POST", url: path, headers: { authorization: `Bearer ${bearer}` }, payload: body,
        });
        const installationId = f.proposal().installationId;
        const installationSeed = randomBytes(32);
        const installationRecipient = await createXWingDraft11Recipient(installationSeed);
        onTestFinished(() => { installationSeed.fill(0); installationRecipient.secretKey.fill(0); });
        const request = {
            v: 1 as const, homeId, accountId, machineId: f.id, installationId, signInId: null,
            installationEd25519Pk: encode(f.installation.ed25519PublicKey), xwingPk: encode(installationRecipient.publicKey),
        };
        const operation = { op: "request" as const, request,
            installationSignature: signMachineContentRootRequestV1(request, f.installation.secretKey),
            accountKeyProof: createMachineContentRootAccountKeyProofV1(request, deriveAccountMachineKeyFromRecoverySecret(recoverySecret)) };
        const requested = await post(operation);
        expect(requested.statusCode, requested.body).toBe(200);
        expect(requested.json()).toEqual({ phase: "pending" });
        const sealed = await sealMachineContentRootDeliveryV1({
            operation, enrollment, expectedAccount: binding, recoverySecret, randomBytes,
            installed: { machineId: f.id, installationId, publicKey: f.installation.ed25519PublicKey },
        });
        if (!sealed) throw new Error("Expected a sealed daemon root");
        const delivery = await post({ op: "deliver", sealed: { ...sealed, capsule: encode(sealed.capsule) } }, holder);
        expect(delivery.statusCode, delivery.body).toBe(200);
        expect(delivery.json()).toEqual({ phase: "delivered" });

        const ack = { op: "acknowledge", delivery: sealed.delivery,
            installationSignature: encode(tweetnacl.sign.detached(
                createMachineContentRootAcknowledgementInputV1(sealed.delivery), f.installation.secretKey)) };
        const acknowledged = await post(ack);
        expect(acknowledged.statusCode, acknowledged.body).toBe(200);
        expect(acknowledged.json()).toEqual({ phase: "ready" });
        const readWriteStamp = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId },
            select: { accountScopedWriteV2At: true } })).accountScopedWriteV2At;
        expect(await readWriteStamp()).toEqual(expect.any(Date));
        const invoked = await app.inject({ method: "POST", url: `/v3/automations/${automationId}/run-now`,
            headers: { authorization: `Bearer ${holder}`, "idempotency-key": "retained-manual" } });
        expect(invoked.statusCode, invoked.body).toBe(200);
        const manual = AutomationV3RunMutationResponseSchema.parse(invoked.json()).run;
        expect(manual).toMatchObject({ state: "queued", attempt: 0, cause: { kind: "manual" } });
        const runId = manual.id;
        const origin = "https://machine-cutover.test";
        onTestFinished(installAxiosFastifyAdapter({ app, origin }));
        const identity = MachineInstallationIdentityV1Schema.parse({ version: 1, installationId, createdAt: Date.now(),
            publicKey: encode(f.installation.ed25519PublicKey), privateKey: encode(f.installation.secretKey) });
        const client = runWithServerHttpBaseUrl(origin, () => createAutomationClaimClient({ token: holder,
            createPublisherHeader: request => signPluginInstallationPublisherHeader({ ...request, identity, machineId: f.id }) }));
        const storage = (body: object) => app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH, payload: body,
            headers: { authorization: `Bearer ${holder}`, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                signPluginInstallationPublisherHeader({ identity, machineId: f.id, method: "POST", path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body }) } });
        const response = await client.claimRun({ machineId: f.id, scope: "workflow", leaseDurationMs: 30_000 });
        expect(response.run, "the ready selected Machine receives the original retained Run Now").toMatchObject({ id: runId, attempt: 1 });
        const claimed = response.run;
        if (claimed?.recipeKind !== "legacy" || claimed.executionInputEnvelope === null || !("accountCurrentness" in response)) {
            throw new Error("Expected the retained Run Now and Account currentness");
        }
        const claimCurrentness = response.accountCurrentness;
        const executionInput = AutomationRunExecutionInputV1Schema.parse(JSON.parse(claimed.executionInputEnvelope));
        expect(executionInput.origin).toEqual(manual.cause);
        const contentRoot = await openMachineContentRootDeliveryV1({
            operation, enrollment, expectedAccount: binding, sealed,
            installed: { machineId: f.id, installationId, publicKey: f.installation.ed25519PublicKey },
            installationXWingSeed: installationSeed, legacySecret: machineKey,
        });
        if (!contentRoot || claimCurrentness.mode !== "e2ee") throw new Error("Expected the acknowledged installed root");
        onTestFinished(() => { machineKey.fill(0); contentRoot.fill(0); });
        const material = { type: "dataKey" as const, machineKey, contentRoot };
        const opened = openAutomationTemplateStoredV1({ templateCiphertext: executionInput.templateCiphertext,
            accountMode: "e2ee", material });
        if (!opened.ok) throw new Error(opened.code);
        const converted = convertLegacyAutomationRecipeToInlineWorkflowV1({
            legacyTemplate: { template: opened.template, targetType: executionInput.targetType }, machineId: f.id,
            session: { project: { machineId: f.id, directory: opened.template.directory! },
                executionSelection: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } } },
        });
        if (converted.kind !== "available") throw new Error(converted.reason);
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition: converted.definition,
            context: { source: { kind: "automation", automationId }, inputs: {},
                machineId: f.id, executionTarget: converted.executionTarget,
                workspaceTarget: { project: { machineId: f.id, directory: converted.project.directory,
                    checkoutRootPath: converted.project.directory } },
                authorization: { principal: { kind: "host" } } },
            admission: { kind: "user" }, effects: { resolveTargetAvailability: async () => true,
                admitSessionAuthority: async target => target.address.sessionId === opened.template.existingSessionId,
                resolveSessionTarget: async value => typeof value === "object" && value !== null
                    && "sessionId" in value && value.sessionId === opened.template.existingSessionId
                    && "serverId" in value && typeof value.serverId === "string"
                    ? { address: { serverId: value.serverId, sessionId: String(value.sessionId) }, machineId: f.id } : null },
        });
        expect(accepted, "Materialize the opened frozen occurrence with the complete workspace descriptor").toMatchObject({ ok: true });
        if (!accepted.ok) throw new Error(accepted.error.code);
        const projected = await storage({ operation: "run-key.census", runId: claimed.id, sourceArtifactId: null,
            publisherMachineId: f.id });
        expect(projected.statusCode, projected.body).toBe(200);
        const census = WorkflowRunRecipientCensusResponseV1Schema.parse(projected.json());
        const encryption = { kind: "available" as const, witness: claimCurrentness,
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee", material,
                dataKeyPublicKey: contentPublicKey }) };
        expect(census.ownerWriteRecipient, "the installed writer receives the current owner recipient").toMatchObject({ kind: "other" });
        const wrapped = await prepareWorkflowRunDataKeyV1({ accountId, census, homeId, randomBytes, encryption });
        const { runCrypto } = wrapped;
        if (runCrypto.mode !== "e2ee") throw new Error("Expected a sealed Workflow Run");
        onTestFinished(() => { runCrypto.runDataKey.fill(0); });
        const snapshot = sealWorkflowRunAcceptedEnvelopesV1({ accountId, runId: claimed.id,
            acceptedSnapshot: accepted.snapshot, ...runCrypto, randomBytes });
        const published = await storage({ operation: "accepted-snapshot.resolve", publisherMachineId: f.id,
            runId, automationId, expectedAttempt: claimed.attempt, expectedRevision: claimed.revision,
            accountCurrentness: claimCurrentness, definitionEnvelope: claimed.executionInputEnvelope,
            visibleTeamId: census.visibleTeamId, recipientKeyEnvelopes: wrapped.recipientKeyEnvelopes, ...snapshot });
        expect(published.statusCode, published.body).toBe(200);
        expect(published.json()).toMatchObject({ disposition: "created", run: { id: runId } });
        const reopened = await storage({ operation: "get", runId });
        expect(reopened.statusCode, reopened.body).toBe(200);
        const projection = reopened.json();
        expect(projection).toMatchObject({ run: { id: runId }, acceptedEnvelope: snapshot.acceptedEnvelope });
        const reopenedKey = await resolveWorkflowRunDataKeyV1({ encryption,
            census: WorkflowRunRecipientCensusResponseV1Schema.parse(projection.keyCensus) });
        if (reopenedKey.kind !== "available" || reopenedKey.encryption.runCrypto.mode !== "e2ee") {
            throw new Error("Expected the persisted manual snapshot key");
        }
        const readCrypto = reopenedKey.encryption.runCrypto;
        onTestFinished(() => { readCrypto.runDataKey.fill(0); });
        expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...readCrypto,
            binding: { v: 1, purpose: "accepted_snapshot", accountId, runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(projection.acceptedEnvelope) })).toEqual({ kind: "available", content: accepted.snapshot });
        expect(await readWriteStamp()).toEqual(expect.any(Date));
    });

    it("refuses legacy creation and first installation binding", async () => {
        const f = await fixture();
        const create = await f.register(f.legacyBearer, f.proposal());
        expect(create.statusCode, create.body).toBe(403);
        expect(await db.machine.findUnique({ where: { id: f.id } })).toBeNull();

        await f.storePredecessor();
        const bind = await f.register(f.legacyBearer, f.proposal());
        expect(bind.statusCode, bind.body).toBe(403);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            installationId: null, installationPublicKey: null, installationMlDsa65PublicKey: null, signInId: null,
        });
    });

    it("accepts a legacy incumbent's exact reconnect and refuses a different signing key", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        // Signed for the key the computer had before.
        await db.machine.update({ where: { id: f.id }, data: { installationBinding: { v: 1, earlier: true } } });
        const read = () => db.machine.findUniqueOrThrow({ where: { id: f.id } });
        const stored = { id: f.id, installationId: f.proposal().installationId, signInId: null, installationKeyIsPredecessor: true,
            installationPublicKey: f.installation.ed25519PublicKey };

        // Only the key in the row can name the new one.
        const unnamed = await f.register(f.legacyBearer, f.proposal());
        expect(unnamed.statusCode, unnamed.body).toBe(400);
        expect(await read()).toMatchObject({ ...stored, installationMlDsa65PublicKey: null });

        const first = await f.register(f.legacyBearer, f.firstProposal());
        expect(first.statusCode, first.body).toBe(200);
        const registered = { ...stored, installationMlDsa65PublicKey: f.installation.publicKey, installationBinding: null };
        expect(await read()).toMatchObject(registered);

        const repeated = await f.register(f.legacyBearer, f.firstProposal());
        expect(repeated.statusCode, repeated.body).toBe(400);
        const renamed = await f.register(f.legacyBearer, f.firstProposal(f.installation, f.id, stored.installationId, installationKeyPairFixture()));
        expect(renamed.statusCode, renamed.body).toBe(400);
        const reconnect = await f.register(f.legacyBearer, f.proposal());
        expect(reconnect.statusCode, reconnect.body).toBe(200);
        expect(await read()).toMatchObject(registered);

        // Another key, alone or beside the known 0.2 name, is refused.
        const other = installationKeyPairFixture();
        for (const key of [other, { ...other, ed25519PublicKey: f.installation.ed25519PublicKey }]) {
            const replace = await f.register(f.legacyBearer, f.proposal(key));
            expect([400, 403], replace.body).toContain(replace.statusCode);
        }
        expect(await read()).toMatchObject(registered);
    });

    it("requires re-pairing when an L-only predecessor is restored after the Account switch", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        const before = await f.register(f.legacyBearer, f.firstProposal());
        expect(before.statusCode, before.body).toBe(200);

        const replacementId = randomUUID();
        await db.machine.create({ data: {
            id: replacementId, accountId: f.account.id, metadata: "replacement",
        } });
        await inTx(tx => applyMachineReplacement({
            tx, accountId: f.account.id, oldMachineId: f.id, replacementMachineId: replacementId,
            source: "manual", reason: "manual_repair", actorUserId: f.account.id,
        }));
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } }))
            .toMatchObject({ replacedByMachineId: replacementId });

        // Start from the committed Account write-policy state established by the switch owner.
        await db.account.update({
            where: { id: f.account.id }, data: { accountScopedWriteV2At: new Date() },
        });
        const holder = await auth.createToken(f.account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const undo = await app.inject({
            method: "DELETE", url: `/v1/machines/${f.id}/replacement`,
            headers: { authorization: `Bearer ${holder}` },
        });
        expect(undo.statusCode, undo.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } }))
            .toMatchObject({ replacedByMachineId: null });

        const restored = await f.register(f.legacyBearer, f.proposal());
        expect(restored.statusCode, restored.body).toBe(409);
    });

    it("admits only an independently signed installation X-Wing key on the incumbent registration", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        const firstRecipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(71));
        const otherRecipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(72));
        const encodeRecipient = (publicKey: Uint8Array) => Buffer.from(publicKey).toString("base64url");
        const incumbent = f.proposal();
        const signed = (installationXWingPublicKey: string, sign: typeof signMachineInstallationProof | typeof signMachineInstallationPredecessorProof
            = signMachineInstallationProof) => ({
            ...incumbent, installationXWingPublicKey,
            installationProof: sign({
                payload: { version: 1, accountId: f.account.id, machineId: f.id,
                    installationId: incumbent.installationId, ...installationKeys(f.installation), installationXWingPublicKey },
                privateKey: f.installation.secretKey,
            }),
        });
        const recipient = encodeRecipient(firstRecipient.publicKey);
        const unsigned = await f.register(f.legacyBearer, { ...f.firstProposal(), installationXWingPublicKey: recipient });
        expect(unsigned.statusCode, unsigned.body).toBe(400);
        const first = await f.register(f.legacyBearer, signed(recipient, signMachineInstallationPredecessorProof));
        expect(first.statusCode, first.body).toBe(200);
        const repeat = await f.register(f.legacyBearer, signed(recipient));
        expect(repeat.statusCode, repeat.body).toBe(200);
        const replace = await f.register(f.legacyBearer, signed(encodeRecipient(otherRecipient.publicKey)));
        expect(replace.statusCode, replace.body).toBe(400);
        expect(replace.json()).toMatchObject({ reason: "installation_xwing_recipient_conflict" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            installationKeyIsPredecessor: true,
            signInId: null,
            installationXWingPublicKey: firstRecipient.publicKey,
        });
        const bearer = await auth.createToken(f.account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const selected = (projection: string) => app.inject({
            method: "POST", url: "/v1/machines/read-batch", payload: { machineIds: [f.id] },
            headers: { authorization: `Bearer ${bearer}`, accept: projection },
        });
        // The Home stores the Account's own confirmation of this key without reading it.
        const selfBinding = sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "machine-installation-key-binding",
            contentRoot: tweetnacl.randomBytes(32), dataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes });
        await db.machine.update({ where: { id: f.id }, data: { installationKeySelfBindingV1: new Uint8Array(selfBinding) } });
        const prepared = await selected("application/json;happier-machine-projection=prepared-birth");
        expect(prepared.statusCode, prepared.body).toBe(200);
        expect(prepared.json()).toMatchObject({ results: [{ machineId: f.id, status: "found", machine: {
            installationId: incumbent.installationId, installationXWingPublicKey: recipient,
            installationKeySelfBindingV1: Buffer.from(selfBinding).toString("base64"),
        } }] });
        const ordinary = await selected("application/json");
        expect(ordinary.statusCode, ordinary.body).toBe(200);
        expect(ordinary.json().results[0].machine).not.toHaveProperty("installationXWingPublicKey");
    });

    it("classifies only a live same-Account legacy credential and the offline incumbent key", async () => {
        const f = await fixture();
        const machine = await f.storePredecessor(f.installation.ed25519PublicKey);
        const verified = await auth.verifyTokenForRoute(f.legacyBearer);
        expect(verified?.legacySignIn).toBe(true);
        const installation = {
            installationId: machine.installationId!,
            installationPublicKey: f.installation.ed25519PublicKey,
        };
        const read = (credential = verified!, key = installation.installationPublicKey) => inTx(tx =>
            readCurrentMachinePredecessorInstallationInTx(tx, {
                machineId: machine.id, credential, installation: {
                    ...installation, installationPublicKey: new Uint8Array(key),
                },
            }));
        const member = { machineId: machine.id, ...installation, installationMlDsa65PublicKey: null };
        expect(await inTx(tx => readMachinePredecessorInstallationsInTx(tx, f.account.id))).toEqual([member]);
        expect(await read()).toEqual(member);
        const foreign = await auth.verifyTokenForRoute((await fixture()).legacyBearer);
        expect(await read(foreign!)).toBeNull();
        expect(await read(verified!, installationKeyPairFixture().ed25519PublicKey)).toBeNull();

        await db.account.update({ where: { id: f.account.id }, data: { legacySignInsRevoked: true } });
        expect(await read()).toBeNull();
        expect(await inTx(tx => readMachinePredecessorInstallationsInTx(tx, f.account.id))).toEqual([]);
    });

    it("keeps a 0.3 installation out of the predecessor cohort after automatic replacement and undo", async () => {
        const f = await fixture();
        const terminal = await auth.createToken(f.account.id, undefined, {
            signIn: "new", kind: "terminal", authority: "account_automation",
        });
        const owner = await auth.createToken(f.account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const predecessorCandidate = await f.register(terminal, f.proposal());
        expect(predecessorCandidate.statusCode, predecessorCandidate.body).toBe(200);
        const replacement = await f.register(terminal, f.proposal(installationKeyPairFixture(), randomUUID(), randomUUID(), f.id));
        expect(replacement.statusCode, replacement.body).toBe(200);
        expect(replacement.json()).toMatchObject({ machineReplacement: { status: "applied" } });
        const undo = await app.inject({
            method: "DELETE", url: `/v1/machines/${f.id}/replacement`,
            headers: { authorization: `Bearer ${owner}` },
        });
        expect(undo.statusCode, undo.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            signInId: null, replacedByMachineId: null,
        });
        expect(await inTx(tx => readMachinePredecessorInstallationsInTx(tx, f.account.id))).toEqual([]);
    });

    it("does not report a 0.2 computer as registered while a busy database keeps its first key out", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.ed25519PublicKey);
        // A released sign-in that names no pairing asks for no other write than the key.
        const bearer = await f.issuer.new({ user: f.account.id });
        const read = () => db.machine.findUniqueOrThrow({ where: { id: f.id }, select: { installationMlDsa65PublicKey: true } });
        // Simulate SQLite staying busy until Prisma gives up on the transaction that stores the key.
        const driver: { $transaction<T>(operation: (tx: Tx) => Promise<T>, options?: { timeout?: number; maxWait?: number }): Promise<T> } = db;
        const transaction = driver.$transaction;
        let gaveUp = 0;
        driver.$transaction = (operation, options) => transaction(async (tx: Tx) => {
            const result = await operation(tx);
            const row = await tx.machine.findUniqueOrThrow({ where: { id: f.id }, select: { installationMlDsa65PublicKey: true } });
            if (!row.installationMlDsa65PublicKey) return result;
            gaveUp += 1;
            throw Object.assign(new Error("Operations timed out after 10000ms"), { code: "P1008" });
        }, options);
        try {
            const busy = await f.register(bearer, f.firstProposal());
            expect(gaveUp).toBeGreaterThan(0);
            expect(busy.statusCode, busy.body).toBeGreaterThanOrEqual(500);
        } finally {
            driver.$transaction = transaction;
        }
        expect(await read()).toEqual({ installationMlDsa65PublicKey: null });

        const registered = await f.register(bearer, f.firstProposal());
        expect(registered.statusCode, registered.body).toBe(200);
        expect(await read()).toEqual({ installationMlDsa65PublicKey: f.installation.publicKey });
    });

    it("binds the actual current sign-in as it installs the first key", async () => {
        const f = await fixture();
        await f.storePredecessor();
        const token = await auth.createToken(f.account.id, { session: randomUUID() }, {
            signIn: "new", kind: "terminal", authority: "account_automation",
        });
        const verified = await auth.verifyToken(token);
        expect(verified?.signIn?.id).toBeDefined();
        const bind = await f.register(token, f.proposal());
        expect(bind.statusCode, bind.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            installationPublicKey: f.installation.ed25519PublicKey, installationMlDsa65PublicKey: f.installation.publicKey, signInId: verified?.signIn?.id, installationKeyIsPredecessor: false,
        });
    });

    it("stores the Account-signed installation binding and refuses it once the installation is replaced", async () => {
        const f = await fixture();
        const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
        const seed = 61;
        const recoverySecret = new Uint8Array(32).fill(seed);
        const accountMlDsa65Pk = toB64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const accountRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const contentPublicKeyFingerprint = computeContentPublicKeyFingerprint(accountRecipient.publicKey);
        const dataEncryptionKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "machine", contentRoot,
            dataKey: randomBytes(32), randomBytes })).toString("base64");
        const terminal = await auth.createToken(f.account.id, { session: randomUUID() }, {
            signIn: "new", kind: "terminal", authority: "account_automation",
        });
        const recipient = toB64((await createXWingDraft11Recipient(new Uint8Array(32).fill(62))).publicKey);
        const proposal = (key: ReturnType<typeof installationKeyPairFixture>, installationId: string) => ({
            id: f.id, metadata: "opaque-metadata", dataEncryptionKey, contentPublicKeyFingerprint, installationId,
            ...installationKeys(key), installationXWingPublicKey: recipient,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, accountId: f.account.id, machineId: f.id, installationId, ...installationKeys(key), installationXWingPublicKey: recipient,
                    contentPublicKeyFingerprint },
                privateKey: key.secretKey,
            }),
        });
        const incumbent = proposal(f.installation, randomUUID());
        const payload = {
            v: 1 as const, homeId: await getOrCreateServerIdentityId(), accountId: f.account.id, machineId: f.id,
            installationId: incumbent.installationId, installationMlDsa65Pk: incumbent.installationMlDsa65PublicKey, installationXWingPk: recipient,
        };
        const sign = (machineId: string) => signMachineInstallationBindingV1({
            payload: { ...payload, machineId }, recoverySecret, accountMlDsa65Pk, randomBytes: length => new Uint8Array(randomBytes(length)),
        });
        let binding: Awaited<ReturnType<typeof sign>> = null;
        // The production writers store the enrollment, and later the replaced key, as one complete set.
        await createRotatedE2eeAccount({ seed, existingAccountId: f.account.id, beforeRotation: async () => {
            const moved = await f.register(terminal, { ...incumbent, installationBinding: await sign(randomUUID()) });
            expect(moved.statusCode, moved.body).toBe(400);
            expect(moved.json()).toMatchObject({ reason: "machine_installation_binding_invalid" });

            binding = await sign(f.id);
            const accepted = await f.register(terminal, { ...incumbent, installationBinding: binding });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const again = await f.register(terminal, incumbent);
            expect(again.statusCode, again.body).toBe(200);
            expect((await db.machine.findUniqueOrThrow({ where: { id: f.id } })).installationBinding).toEqual(binding);
            const owner = await auth.createToken(f.account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
            const prepared = await app.inject({
                method: "POST", url: "/v1/machines/read-batch", payload: { machineIds: [f.id] },
                headers: { authorization: `Bearer ${owner}`, accept: "application/json;happier-machine-projection=prepared-birth" },
            });
            expect(prepared.json()).toMatchObject({ results: [{ status: "found", machine: { installationBinding: binding } }] });
        } });
        const rotatedSecret = new Uint8Array(32).fill(seed + 12);
        const rotatedSigningKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(rotatedSecret));
        const afterRotation = await f.register(terminal, { ...incumbent, installationBinding: binding });
        expect(afterRotation.statusCode, afterRotation.body).toBe(200);
        expect(afterRotation.json()).toMatchObject({ installationBindingStatus: "installation_binding_stale" });
        expect((await db.machine.findUniqueOrThrow({ where: { id: f.id } })).installationBinding).toBeNull();
        const replay = await f.register(terminal, { ...incumbent, installationBinding: binding });
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toMatchObject({ installationBindingStatus: "installation_binding_stale" });
        const rotatedBinding = await signMachineInstallationBindingV1({
            payload, recoverySecret: rotatedSecret, accountMlDsa65Pk: toB64(rotatedSigningKey),
            randomBytes: length => new Uint8Array(randomBytes(length)),
        });
        const rebound = await f.register(terminal, { ...incumbent, installationBinding: rotatedBinding });
        expect(rebound.statusCode, rebound.body).toBe(200);
        expect((await f.register(terminal, { ...incumbent, installationBinding: binding })).statusCode).toBe(400);
        expect((await db.machine.findUniqueOrThrow({ where: { id: f.id } })).installationBinding).toEqual(rotatedBinding);

        const replaced = await f.register(terminal, proposal(installationKeyPairFixture(), randomUUID()));
        expect(replaced.statusCode, replaced.body).toBe(200);
        expect((await db.machine.findUniqueOrThrow({ where: { id: f.id } })).installationBinding).toBeNull();
    });
    it("lets this computer's own Account sign-in discard a stale installation binding like a terminal", async () => {
        const recoverySecret = new Uint8Array(32).fill(71);
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey;
        const f = await fixture(createSignedAccountContentBinding(contentPublicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)));
        await f.storePredecessor();
        const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
        const accountMlDsa65Pk = toB64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
        await enrollE2eeFixtureAccount(f.account.id, recoverySecret);
        // A recovery-key login makes an Account sign-in; registration binds it to this Machine.
        const signIn = await auth.createToken(f.account.id, { session: randomUUID() }, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const recipient = toB64((await createXWingDraft11Recipient(new Uint8Array(32).fill(72))).publicKey);
        const incumbent = {
            id: f.id, metadata: f.proposal().metadata, installationId: randomUUID(),
            ...installationKeys(f.installation), installationXWingPublicKey: recipient,
        };
        const withProof = (body: typeof incumbent) => ({ ...body,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, accountId: f.account.id, machineId: f.id, installationId: body.installationId, ...installationKeys(f.installation), installationXWingPublicKey: recipient },
                privateKey: f.installation.secretKey,
            }),
        });
        const binding = await signMachineInstallationBindingV1({
            payload: { v: 1 as const, homeId: await getOrCreateServerIdentityId(), accountId: f.account.id, machineId: f.id,
                installationId: incumbent.installationId, installationMlDsa65Pk: incumbent.installationMlDsa65PublicKey, installationXWingPk: recipient },
            recoverySecret, accountMlDsa65Pk, randomBytes: length => new Uint8Array(randomBytes(length)),
        });
        const accepted = await f.register(signIn, { ...withProof(incumbent), installationBinding: binding });
        expect(accepted.statusCode, accepted.body).toBe(200);

        const rotatedSigningKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(new Uint8Array(32).fill(73)));
        await db.account.update({ where: { id: f.account.id }, data: { pqSigningPublicKey: Buffer.from(rotatedSigningKey) } });
        const afterRotation = await f.register(signIn, { ...withProof(incumbent), installationBinding: binding });
        expect(afterRotation.statusCode, afterRotation.body).toBe(200);
        expect(afterRotation.json()).toMatchObject({ installationBindingStatus: "installation_binding_stale" });
        expect((await db.machine.findUniqueOrThrow({ where: { id: f.id } })).installationBinding).toBeNull();
    });
});
