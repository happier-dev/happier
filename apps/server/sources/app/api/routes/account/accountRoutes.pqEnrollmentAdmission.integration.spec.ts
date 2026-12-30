import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { deriveEd25519KeyPair, signEd25519Message } from "@happier-dev/protocol/crypto/ed25519";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    createFirstAccountPqEnrollmentFromRecoverySecretV1,
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
} from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { AccountScopedResealCompletionResponseSchema } from "@happier-dev/protocol/account/encryptionMode";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { accountRoutes } from "./accountRoutes";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "pq-enrollment-admission-", initAuth: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1" } });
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
