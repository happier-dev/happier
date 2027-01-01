import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol";
import type { AccountEncryptionMigrateUnsignedRequest } from "@happier-dev/protocol/account/encryptionMigrate";
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from "@happier-dev/protocol/auth/keyChallenge";
import { deriveEd25519KeyPair, signEd25519Message } from "@happier-dev/protocol/crypto/ed25519";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { signAccountMlDsa65, signInitialAccountMlDsa65Proof } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    createFirstAccountPqEnrollmentFromRecoverySecretV1,
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
    enrollAccountSigningKeyFromRecoverySecretV1,
    type AccountPqEnrollmentMutationRequestV1,
} from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { AccountEncryptionCurrentnessResponseSchema, AccountScopedResealCompletionResponseSchema } from "@happier-dev/protocol/account/encryptionMode";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding, signAccountPqModeConversion } from "@/testkit/accountEncryption";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createHomeKeySignIn } from "@/testkit/homeKeySignIn";
import { registerKeyChallengeAuthRoute } from "../auth/registerKeyChallengeAuthRoute";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { accountRoutes } from "./accountRoutes";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "pq-enrollment-admission-", initAuth: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1", AUTH_REQUIRED_LOGIN_PROVIDERS: "",
            HAPPIER_CANONICAL_SERVER_URL: "https://pq-enrollment-admission.example.test" } });
}, 120_000);

it("rejects Restricted-Machine-bound enrollment without the incumbent signing key and preserves the Account PQ key", async () => {
    // Owner provisioning retains no recovery or incumbent signing secret in the Machine fixture.
    const account = await db.account.create({ data: {
        ...createSignedAccountContentBinding(), encryptionMode: "e2ee",
    } });
    const token = await auth.createToken(account.id, undefined, {
        signIn: "new", kind: "terminal", authority: "account_automation",
    });
    const principal = await auth.verifyToken(token);
    if (!principal?.signIn) throw new Error("Expected recorded sign-in");
    await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: account.id, signInId: principal.signIn.id,
        accessClass: "restricted", metadata: "{}",
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
    } });
    const unrelatedSecret = randomBytes(32);
    const unrelated = deriveEd25519KeyPair(unrelatedSecret);
    const candidate = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: await getOrCreateServerIdentityId(), accountId: account.id,
        recoverySecret: unrelatedSecret, randomBytes,
    });
    await withAuthenticatedTestApp(accountRoutes, async app => {
        const headers = { authorization: `Bearer ${token}` };
        const prepared = await app.inject({ method: "PATCH", url: "/v1/account/encryption", headers,
            payload: { operation: "prepare_pq_enrollment" } });
        expect(prepared.statusCode).toBe(200);
        const ready = AccountPqEnrollmentMutationResponseV1Schema.parse(prepared.json());
        if (ready.status !== "ready") throw new Error("Expected PQ enrollment preparation");
        const { status, ...facts } = ready;
        const binding = { ...candidate.binding, ...facts };
        const response = await app.inject({ method: "PATCH", url: "/v1/account/encryption", headers,
            payload: {
                operation: "enroll_pq", mlDsa65Pk: binding.mlDsa65Pk, xWingDraft11Pk: binding.xWingDraft11Pk,
                incumbentSignature: encodeBase64(signEd25519Message(
                    createAccountPqEnrollmentSigningInput(binding), unrelated.secretKey,
                ), "base64url"),
                // Possession is valid for this Account's prepared binding; only incumbent authority is absent.
                possessionSignature: encodeBase64(await signAccountMlDsa65(
                    createAccountPqPossessionSigningInput(binding), deriveAccountSigningSeedV2(unrelatedSecret), randomBytes,
                ), "base64url"),
            } });
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: "account_pq_enrollment_conflict" });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: {
            pqSigningPublicKey: true,
        } })).toEqual({ pqSigningPublicKey: account.pqSigningPublicKey });
    }, { authentication: "real" });
}, 120_000);
afterAll(async () => { await harness.close(); });

// ORCH-RUNTIME-1213: only PQ enrollment and selected reseal use ordinary person admission.
it.each([
    { name: "app", kind: "account", authority: "present_user", machine: false },
    { name: "CLI", kind: "terminal", authority: "account_automation", machine: false },
    { name: "daemon Account", kind: "account", authority: "present_user", machine: true },
    { name: "daemon terminal", kind: "terminal", authority: "account_automation", machine: true },
] as const)("admits $name enrollment and reseal without granting other Account Security writes", async credential => {
    const recoverySecret = randomBytes(32);
    const incumbent = deriveEd25519KeyPair(recoverySecret);
    const account = await db.account.create({ data: {
        ...createSignedAccountContentBinding(undefined, incumbent), encryptionMode: "e2ee",
    } });
    const token = await auth.createToken(account.id, undefined, {
        signIn: "new", kind: credential.kind, authority: credential.authority,
    });
    if (credential.machine) {
        const principal = await auth.verifyToken(token);
        if (!principal?.signIn) throw new Error("Expected recorded sign-in");
        await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
            signInId: principal.signIn.id, metadata: "{}",
            // This admission fixture holds no encrypted Machine content awaiting root upgrade.
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") } });
    }
    const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: await getOrCreateServerIdentityId(), accountId: account.id, recoverySecret, randomBytes,
    });
    const enrollment = { operation: "enroll_pq" as const, mlDsa65Pk: proof.binding.mlDsa65Pk,
        xWingDraft11Pk: proof.binding.xWingDraft11Pk,
        incumbentSignature: proof.incumbentSignature, possessionSignature: proof.possessionSignature };
    const reseal = { expectedSettingsVersion: account.settingsVersion,
        accountXWingPk: proof.binding.xWingDraft11Pk, credentials: [] };
    await withAuthenticatedTestApp(accountRoutes, async app => {
        const headers = { authorization: `Bearer ${token}` };
        const requests = [
            { method: "PATCH" as const, url: "/v1/account/encryption", payload: { operation: "prepare_pq_enrollment" } },
            { method: "PATCH" as const, url: "/v1/account/encryption", payload: enrollment },
            { method: "POST" as const, url: "/v1/account/encryption/reseal/complete", payload: reseal },
        ];
        // The app credential is the positive control for exactly the same real routes and storage.
        for (const [index, request] of requests.entries()) {
            const response = await app.inject({ ...request, headers });
            expect.soft(response.statusCode, `${credential.name} ${request.url} ${index}`).toBe(200);
            if (response.statusCode === 200) {
                const schema = index === 2 ? AccountScopedResealCompletionResponseSchema : AccountPqEnrollmentMutationResponseV1Schema;
                schema.parse(response.json());
            }
        }
        const other = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const otherToken = await auth.createToken(other.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const directoryToken = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account_directory", authority: "present_user" });
        const otherComputerToken = await auth.createToken(account.id, { otherComputer: { v: 1, machineId: "another-persons-computer" } },
            { signIn: "new", kind: "terminal", authority: "account_automation" });
        for (const request of requests) {
            const absent = await app.inject(request);
            expect(absent.statusCode).toBe(401);
            const otherComputer = await app.inject({ ...request, headers: { authorization: `Bearer ${otherComputerToken}` } });
            expect(otherComputer.statusCode, request.url).toBe(403);
            expect(otherComputer.json()).toEqual({ error: "present_user_required" });

            const directory = await app.inject({ ...request, headers: { authorization: `Bearer ${directoryToken}` } });
            if (request.method === "PATCH") {
                expect(directory.statusCode).toBe(200);
                const result = AccountPqEnrollmentMutationResponseV1Schema.parse(directory.json());
                expect(result.status).toBe("enrolled");
                if (result.status === "enrolled") expect(result.enrollment.binding.accountId).toBe(account.id);
            } else {
                expect(directory.statusCode).toBe(403);
                expect(directory.json()).toEqual({ error: "present_user_required" });
            }
            const foreign = await app.inject({ ...request, headers: { authorization: `Bearer ${otherToken}` } });
            if ("operation" in request.payload && request.payload.operation === "prepare_pq_enrollment") {
                expect(foreign.statusCode).toBe(200);
                expect(foreign.json()).toMatchObject({ status: "ready", accountId: other.id });
            } else {
                expect(foreign.statusCode).toBe(409);
            }
        }
        expect(await db.account.findUniqueOrThrow({ where: { id: other.id }, select: {
            pqSigningPublicKey: true, accountScopedResealComplete: true,
        } })).toEqual({ pqSigningPublicKey: null, accountScopedResealComplete: false });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: {
            accountScopedResealComplete: true,
        } })).toEqual({ accountScopedResealComplete: true });
    }, { authentication: "real" });
}, 120_000);

const readSigningState = (id: string) => db.account.findUniqueOrThrow({ where: { id }, select: {
    encryptionMode: true, contentPublicKey: true, accountScopedWriteV2At: true, pqSigningPublicKey: true, xWingContentPublicKey: true,
    pqEnrollmentIncumbentSignature: true, pqEnrollmentPossessionSignature: true, pqEnrollmentPredecessorInstallations: true,
} });

async function signInHeaders(accountId: string) {
    const existing = await inTx(tx => createAccountSignInInTx(tx, { accountId, kind: "account" }));
    const token = await auth.createToken(accountId, undefined, { signIn: { existing }, kind: "account", authority: "present_user" });
    return { authorization: `Bearer ${token}`,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
}

it("gives a Plain Account with a recovery key its signing key alone and keeps it while encryption goes on and off", async () => {
    const recoverySecret = new Uint8Array(randomBytes(32));
    const signing = deriveEd25519KeyPair(recoverySecret);
    const identity = { ...createSignedAccountContentBinding(undefined, signing), publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)) };
    const { id } = await db.account.create({ data: { ...identity, encryptionMode: "plain" }, select: { id: true } });
    const before = await readSigningState(id);
    const homeId = await getOrCreateServerIdentityId();
    await withAuthenticatedTestApp(app => { accountRoutes(app); registerKeyChallengeAuthRoute(app); }, async app => {
        const headers = await signInHeaders(id);
        const signInWithOldProof = async () => (await app.inject({ method: "POST", url: "/v1/auth",
            payload: await createHomeKeySignIn(app, { signing }) })).statusCode;
        const signInWithNewProof = async () => {
            const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: {} });
            const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
            const proofSuite = "ml-dsa-65";
            const signature = await signInitialAccountMlDsa65Proof(createKeyChallengeProofSigningInputV3({
                proofSuite, purpose: "account", credentialKind: "account", locator: signing.publicKey, challenge,
            }), recoverySecret, randomBytes);
            return (await app.inject({ method: "POST", url: "/v1/auth", payload: { proofSuite, challengeId: challenge.challengeId,
                publicKey: encodeBase64(signing.publicKey, "base64"), signature: encodeBase64(signature, "base64") } })).statusCode;
        };
        const mutate = (payload: AccountPqEnrollmentMutationRequestV1) =>
            app.inject({ method: "PATCH", url: "/v1/account/encryption", headers, payload });
        const enroll = (secret: Uint8Array) => enrollAccountSigningKeyFromRecoverySecretV1({
            homeId, accountId: id, recoverySecret: secret, randomBytes, credentialIsCurrent: async () => true,
            mutate: async body => {
                const response = await mutate(body);
                return response.statusCode === 200 ? AccountPqEnrollmentMutationResponseV1Schema.parse(response.json()) : null;
            },
        });
        const readCurrentness = async () => AccountEncryptionCurrentnessResponseSchema.parse((await app.inject({
            method: "GET", url: "/v1/account/encryption/currentness", headers,
        })).json());

        expect(await signInWithOldProof()).toBe(200);
        expect(await readCurrentness()).toMatchObject({ mode: "plain", signingKeyEnrollmentRequired: true });
        await expect(enroll(new Uint8Array(randomBytes(32)))).rejects.toMatchObject({ code: "account_pq_enrollment_conflict" });
        expect(await readSigningState(id)).toEqual(before);

        await enroll(recoverySecret);
        const enrolled = await readSigningState(id);
        // The signing key and nothing else: no content key, no encrypted write.
        expect(enrolled).toEqual({ ...before, pqSigningPublicKey: expect.any(Uint8Array) });
        const currentness = await readCurrentness();
        expect(currentness).toMatchObject({ mode: "plain", recipientEnvelopeReadiness: { status: "unavailable", reason: "plain_account" } });
        for (const field of ["signingKeyEnrollmentRequired", "pqEnrollmentAvailable", "accountScopedWriteV2At", "signedXWingRecipient"]) {
            expect(currentness).not.toHaveProperty(field);
        }
        await enroll(recoverySecret);
        expect(await readSigningState(id)).toEqual(enrolled);
        expect(await signInWithOldProof()).toBe(401);
        expect(await signInWithNewProof()).toBe(200);

        const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId, accountId: id, recoverySecret, randomBytes });
        const prepared = await mutate({ operation: "prepare_pq_enrollment" });
        expect(prepared.json()).toMatchObject({ status: "ready", mlDsa65Pk: enrollment.binding.mlDsa65Pk });
        const convert = async (toMode: "plain" | "e2ee") => {
            // A new sign-in leaves its notice, which is an Artifact that would need its own conversion.
            await db.artifact.deleteMany({ where: { accountId: id } });
            const current = await db.account.findUniqueOrThrow({ where: { id } });
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
            const assertEmpty = { action: "assert_empty" as const };
            const unsigned = { toMode, expectedAccountVersion: current.seq, expectedSettingsVersion: current.settingsVersion,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                settingsContent: null, connectedServices: assertEmpty, automations: assertEmpty, machines: assertEmpty, todos: assertEmpty,
                artifacts: assertEmpty, sessions: assertEmpty, reviewComments: assertEmpty, sessionOrganization: assertEmpty, pets: assertEmpty,
            } satisfies AccountEncryptionMigrateUnsignedRequest;
            const payload = toMode === "plain" ? unsigned : await signAccountPqModeConversion(unsigned, { id, signing, identity, enrollment,
                recoverySecret, randomBytes: length => new Uint8Array(randomBytes(length)) });
            const response = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload });
            expect(response.statusCode, response.body).toBe(200);
        };
        const { pqSigningPublicKey } = enrolled;
        for (const mode of ["e2ee", "plain", "e2ee"] as const) {
            await convert(mode);
            expect(await readSigningState(id)).toMatchObject({ encryptionMode: mode, pqSigningPublicKey, xWingContentPublicKey: expect.any(Uint8Array) });
            expect(await readCurrentness()).not.toHaveProperty("signingKeyEnrollmentRequired");
            expect(await signInWithOldProof()).toBe(401);
            expect(await signInWithNewProof()).toBe(200);
        }
        // An encrypted Account enrolls all its keys together.
        await expect(enroll(recoverySecret)).rejects.toMatchObject({ code: "account_pq_enrollment_conflict" });
    }, { authentication: "real" });
}, 120_000);

it("leaves a Plain Account without a recovery key as it is", async () => {
    const { id } = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
    const before = await db.account.findUniqueOrThrow({ where: { id } });
    await withAuthenticatedTestApp(accountRoutes, async app => {
        const headers = await signInHeaders(id);
        const currentness = await app.inject({ method: "GET", url: "/v1/account/encryption/currentness", headers });
        expect(currentness.json()).toMatchObject({ mode: "plain", signingKeyFingerprint: null });
        expect(currentness.json()).not.toHaveProperty("signingKeyEnrollmentRequired");
        let refusal: number | undefined;
        await expect(enrollAccountSigningKeyFromRecoverySecretV1({
            homeId: await getOrCreateServerIdentityId(), accountId: id, recoverySecret: new Uint8Array(randomBytes(32)), randomBytes,
            credentialIsCurrent: async () => true,
            mutate: async payload => {
                refusal = (await app.inject({ method: "PATCH", url: "/v1/account/encryption", headers, payload })).statusCode;
                return null;
            },
        })).rejects.toMatchObject({ code: "account_pq_enrollment_conflict" });
        expect(refusal).toBe(409);
        expect(await db.account.findUniqueOrThrow({ where: { id } })).toMatchObject({
            pqSigningPublicKey: null, xWingContentPublicKey: null, publicKey: before.publicKey, encryptionMode: "plain" });
    }, { authentication: "real" });
}, 120_000);
