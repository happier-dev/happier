import { createHash, randomBytes } from "node:crypto";
import Fastify from "fastify";
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import {
    ACCOUNT_PASSWORD_ENROLL_PATH_V1,
    ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1,
    PasswordMutationPreparationResponseV1Schema,
    createPasswordMutationChallengeSigningInputV1,
    createPasswordCredentialTargetDigestV1,
    encodePasswordCredentialFieldV1,
    type PasswordMutationChallengeV1,
    type PasswordWrappedRecoverySecretV1,
} from "@happier-dev/protocol";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { emailPasswordAuthMethodModule } from "@/app/auth/methods/modules/emailPasswordAuthMethodModule";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { enrollAccountPassword, prepareKeyedPlainAccountPasswordEnroll, requestAccountPasswordEnrollmentEmail, fetchAccountSecurity, prepareE2eeAccountPasswordChange, submitAccountPasswordChange } from "../../../../../../ui/sources/sync/api/auth/accountSecurity";
import { authRoutes } from "./authRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { deriveNativeEmailPasswordAuthenticationKey, deriveNativeEmailPasswordKeys, openNativeEmailPasswordEnvelope, prepareNativeEmailPasswordCredential } from "../../../../../../cli/src/auth/nativeEmailPasswordCrypto";
import { derivePasswordKeys, openPasswordEnvelope, sealPasswordEnvelope } from "../../../../../../ui/sources/auth/password/passwordEnvelope";
import { loginEmailPassword } from "../../../../../../ui/sources/auth/password/loginEmailPassword";
import { provisionEmailPasswordAccount } from "../../../../../../ui/sources/auth/password/provisionEmailPasswordAccount";
import { derivePasswordAuthenticationKey, preparePasswordSignInKey } from "../../../../../../ui/sources/auth/password/preparePasswordCredential";
import { authenticatePlainPassword, preloginEmailPassword, unlockEmailPassword } from "../../../../../../ui/sources/sync/api/auth/emailPassword";
import { requestNativeEmailVerification, requestNativePasswordReset, submitNativePasswordReset } from "../../../../../../ui/sources/sync/api/auth/nativeAuthEmail";
import { requestAccountEncryptionFirstKeyPasswordProof } from "../../../../../../ui/sources/sync/ops/account/accountEncryptionFirstKeyExternalAuth";
import { createE2eePasswordMutationChallengeProofV1 } from "@happier-dev/protocol/auth/accountSecurityCrypto";
import { authGetTokenAtEndpoint } from "../../../../../../ui/sources/auth/flows/getToken";
import type { ServerFetch } from "../../../../../../ui/sources/sync/http/client";
import { installProductionPasswordKdfWorkerBoundary } from "../../../../../../ui/sources/dev/testkit/mocks/passwordKdfWorker";

// Use the UI's Node adapters at genuine platform boundaries; client request
// preparation, password envelopes, signing and canonical binding remain real.
vi.mock("../../../../../../ui/sources/platform/cryptoRandom", async () =>
    await import("../../../../../../ui/sources/platform/cryptoRandom.node"));
vi.mock("../../../../../../ui/sources/platform/digest", async () =>
    await import("../../../../../../ui/sources/platform/digest.node"));

vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    return { ...actual, randomBytes: vi.fn(actual.randomBytes) };
});

it("preserves the fixed v1 bytes and opens envelopes across App and CLI", async () => {
    await installProductionPasswordKdfWorkerBoundary();
    const password = "a password with spaces 🗝";
    const kdf = {
        algorithm: "argon2id13", salt: "AAAAAAAAAAAAAAAAAAAAAA",
        opsLimit: 3, memLimitBytes: 64 * 1024 * 1024, outputBytes: 32,
    } as const;
    // Captured with both original clients at 4cd2da23cb08e8c008ba3c72ef2b0e7fdcdce2bb.
    const expectedKeyDigest = "25de4027ca24c16482f1f38497312221eec384dd8c083fc872c258ccb1560c5e";
    const originalAppEnvelope = {
        v: 1, kdf, accountSigningPublicKey: "0EqyMnQrtKs6E2i9RhXk5tAiSrcaAWuvhSCjMsl3hzc",
        cipher: {
            algorithm: "aes256gcm", nonce: "BwcHBwcHBwcHBwcH",
            ciphertext: "W3ZjalN6RfUuEWyibCT3YEyAOi7GpB1ukBXDOZpLR99BbMwVrtKIzG-A1NBqs_cw",
        },
    };
    const originalCliEnvelope = {
        ...originalAppEnvelope,
        cipher: {
            algorithm: "aes256gcm", nonce: "CQkJCQkJCQkJCQkJ",
            ciphertext: "tFzCqQfnccCSg8KoPvJO_S26ByiDIoQBMvpbrPWIU6hY3pDbSs0yxi44I77Lo8cP",
        },
    };
    const secret = new Uint8Array(32).fill(17);
    const app = await derivePasswordKeys(password, kdf);
    const cli = await deriveNativeEmailPasswordKeys({ password, kdf });
    try {
        const appEnvelope = await sealPasswordEnvelope({
            secret, kdf, wrapKey: app.wrapKey, nonce: new Uint8Array(12).fill(7),
        });
        vi.mocked(randomBytes)
            .mockImplementationOnce(() => Buffer.alloc(16))
            .mockImplementationOnce(() => Buffer.alloc(12, 9));
        const cliCredential = await prepareNativeEmailPasswordCredential({ password, secret });
        const digest = (keys: typeof app) =>
            createHash("sha256").update(keys.wrapKey).update(keys.authKey).digest("hex");
        expect(digest(app)).toBe(expectedKeyDigest);
        expect(digest(cli)).toBe(expectedKeyDigest);
        // The original readers opened these exact bytes from the other client.
        expect(appEnvelope).toEqual(originalAppEnvelope);
        expect(cliCredential.envelope).toEqual(originalCliEnvelope);
        expect(cliCredential.authKey === encodePasswordCredentialFieldV1(cli.authKey)).toBe(true);
        for (const envelope of [originalAppEnvelope, originalCliEnvelope, appEnvelope, cliCredential.envelope]) {
            const appSecret = await openPasswordEnvelope(envelope, app.wrapKey);
            try {
                expect(appSecret.every((byte, index) => byte === secret[index])).toBe(true);
            } finally {
                appSecret.fill(0);
            }
            const cliSecret = openNativeEmailPasswordEnvelope(envelope, cli.wrapKey);
            try {
                expect(cliSecret.every((byte, index) => byte === secret[index])).toBe(true);
            } finally {
                cliSecret.fill(0);
            }
        }

        const wrongApp = await derivePasswordKeys("a wrong password", kdf);
        const wrongCli = await deriveNativeEmailPasswordKeys({ password: "a wrong password", kdf });
        try {
            await expect(openPasswordEnvelope(originalCliEnvelope, wrongApp.wrapKey))
                .rejects.toThrow("password_authentication_failed");
            expect(() => openNativeEmailPasswordEnvelope(originalAppEnvelope, wrongCli.wrapKey))
                .toThrow("password_authentication_failed");
        } finally {
            wrongApp.wrapKey.fill(0);
            wrongApp.authKey.fill(0);
            wrongCli.wrapKey.fill(0);
            wrongCli.authKey.fill(0);
        }
    } finally {
        app.wrapKey.fill(0);
        app.authKey.fill(0);
        cli.wrapKey.fill(0);
        cli.authKey.fill(0);
        secret.fill(0);
        vi.mocked(randomBytes).mockReset();
        vi.unstubAllGlobals();
    }
});


describe("Account Security real client proof → registered HTTP consumer", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "account-security-client-proof-", initAuth: true,
            env: {
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "true",
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: "true",
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "true",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "true",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_SERVER_IDENTITY_ID: "srv_security_home" } });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    async function openPasswordHome(sentBodies: string[] = []) {
        const mailLinks: string[] = [];
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        featuresRoutes(app);
        authRoutes(app, {
            authEmailDelivery: {
                isReady: async () => true,
                deliver: async message => {
                    if (message.kind === "native_email_verification") mailLinks.push(message.verifyUrl);
                    if (message.kind === "plain_password_reset") mailLinks.push(message.resetUrl);
                    return { status: "sent" };
                },
            },
            isEmailDeliveryReady: () => true,
            resolveApplicationLinkTarget: async () => ({
                applicationOrigin: "https://app.example.test", homeTarget: "opaque-home-target", serverId: "home",
            }),
        });
        await app.ready();
        await installProductionPasswordKdfWorkerBoundary();
        const origin = "https://home.example.test";
        const request: ServerFetch = async (path, init) => {
            const headers = new Headers(init?.headers);
            const body = typeof init?.body === "string" ? init.body : undefined;
            if (body !== undefined) sentBodies.push(body);
            const response = await app.inject({
                method: init?.method === "POST" ? "POST" : "GET",
                url: new URL(path, origin).pathname,
                headers: Object.fromEntries(headers),
                ...(body !== undefined ? { payload: body } : {}),
            });
            return new Response(response.body, {
                status: response.statusCode, headers: { "content-type": "application/json" },
            });
        };
        const target = {
            endpointUrl: origin, canonicalServerUrl: origin, addressAnchorUrl: origin, serverId: "home",
            serverIdentityId: "srv_security_home",
            homeCarrier: {
                endpointId: "test-home", readObservedPath: () => "relay" as const, request,
                createWebSocket: () => { throw new Error("unexpected WebSocket"); },
            },
        };
        const withToken = (token: string): ServerFetch => (path, init) => {
            const headers = new Headers(init?.headers);
            headers.set("Authorization", `Bearer ${token}`);
            return request(path, { ...init, headers });
        };
        const lastMailToken = () => {
            const link = mailLinks.at(-1);
            if (!link) throw new Error("authentication mail missing");
            return new URL(link).pathname.split("/").at(-1)!;
        };
        return { app, origin, target, withToken, mailLinks, lastMailToken, request };
    }

    it.each(["plain", "e2ee"] as const)("uses only derived keys from new App and CLI sign-ins for a %s Account", async (mode) => {
        const original = "\ufefffirst password with spaces 🗝";
        const changed = "changed password with spaces";
        const reset = "reset password with spaces";
        const email = `password-client-${mode}@example.test`;
        const sentBodies: string[] = [];
        const { app, target, withToken, mailLinks, lastMailToken, request } = await openPasswordHome(sentBodies);
        const assertSignIn = async (password: string, accountId: string) => {
            const result = await loginEmailPassword({ target, email, password });
            expect(await auth.verifyToken(result.token)).toMatchObject({ userId: accountId });
            const { kdf } = await preloginEmailPassword(request, email);
            const authKey = await deriveNativeEmailPasswordAuthenticationKey({ password, kdf });
            if (mode === "plain") {
                const cli = await authenticatePlainPassword(request, { v: 1, email, authKey });
                expect(await auth.verifyToken(cli.token)).toMatchObject({ userId: accountId });
            } else {
                const unlocked = await unlockEmailPassword(request, { v: 1, email, authKey });
                expect(unlocked.expectedAccountId).toBe(accountId);
            }
            return result.token;
        };
        try {
            await requestNativeEmailVerification(request, { email });
            const provisioned = await provisionEmailPasswordAccount({
                target, email, password: original, accountMode: mode,
                admission: { kind: "native_email_verification", token: lastMailToken() },
            });
            if (mode === "plain") {
                const token = await assertSignIn(original, provisioned.accountId);
                const authenticated = withToken(token);
                const security = await fetchAccountSecurity(authenticated);
                if (!security.password.kdf || !security.password.revision) throw new Error("password projection missing");
                const currentAuthKey = await derivePasswordAuthenticationKey(original, security.password.kdf);
                const proof = await requestAccountEncryptionFirstKeyPasswordProof({
                    request, token, authKey: currentAuthKey,
                    requestDigest: `aemrb1_${encodePasswordCredentialFieldV1(new Uint8Array(32).fill(3))}`,
                });
                expect(proof.provider).toBe("email_password");
                await submitAccountPasswordChange(authenticated, {
                    v: 1, kind: "plain", expectedCredentialRevision: security.password.revision, currentAuthKey,
                    newPasswordKey: await preparePasswordSignInKey(changed),
                });
                await assertSignIn(changed, provisioned.accountId);
                await db.accountPasswordCredential.update({
                    where: { accountId: provisioned.accountId },
                    data: { credential: {
                        v: 1, kind: "plain_password_hash",
                        hash: await hashPasswordMaterial(new TextEncoder().encode(changed)),
                    } },
                });
                await expect(loginEmailPassword({ target, email, password: changed })).rejects.toMatchObject({
                    status: 401, code: "authentication_failed",
                });
                await requestNativePasswordReset(request, email);
                expect(mailLinks).toHaveLength(2);
                await submitNativePasswordReset(request, { token: lastMailToken(), password: reset });
                await assertSignIn(reset, provisioned.accountId);
            } else {
                await assertSignIn(original, provisioned.accountId);
            }
            provisioned.recoverySecret?.fill(0);
            expect(sentBodies.some(body => [original, changed, reset].some(password => body.includes(password)))).toBe(false);
        } finally {
            vi.unstubAllGlobals();
            await app.close();
        }
    }, 60_000);

    it("adds a password to a Plain Account using its own device key", async () => {
        const { app, origin, target, withToken, mailLinks, lastMailToken } = await openPasswordHome();
        const secret = new Uint8Array(32).fill(27);
        const otherSecret = new Uint8Array(32).fill(28);
        const email = "plain-device-password@example.test";
        const password = "a plain device account password";
        try {
            const credentials = await authGetTokenAtEndpoint({ ...target, secret });
            const signIn = await auth.verifyToken(credentials.token);
            if (!signIn) throw new Error("account sign-in missing");
            const accountId = signIn.userId;
            const authenticated = withToken(credentials.token);
            expect(await fetchAccountSecurity(authenticated)).toMatchObject({
                encryptionMode: "plain", nativeEmail: null, password: { status: "not_enrolled" },
            });
            await requestAccountPasswordEnrollmentEmail(authenticated, { email });
            expect(mailLinks).toHaveLength(1);
            const verificationToken = lastMailToken();
            let preparation: unknown;
            const audience = { origin, serverIdentityId: target.serverIdentityId };
            const enrollment = await prepareKeyedPlainAccountPasswordEnroll(async (path, init) => {
                const response = await authenticated(path, init);
                if (path === ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1 && response.ok) {
                    preparation = await response.clone().json();
                }
                return response;
            }, { accountId, secret, expectedAudience: audience, normalizedNativeEmail: email, newPassword: password, verificationToken });
            const { challenge, proofSuite } = PasswordMutationPreparationResponseV1Schema.parse(preparation);
            if (!challenge) throw new Error("Plain Account password mutation challenge missing");
            const mutation = {
                v: 1, action: "connect", accountId, expectedCredentialRevision: null,
                normalizedNativeEmail: email, newCredentialDigest: createPasswordCredentialTargetDigestV1(enrollment.targetCredential),
            } as const;
            const otherSignIn = await auth.createToken(accountId, undefined, {
                signIn: "new", kind: "account", authority: "present_user",
            });
            const withoutKey = withToken(otherSignIn);
            await expect(requestAccountPasswordEnrollmentEmail(withoutKey, { email, accountKeyAvailable: false }))
                .rejects.toMatchObject({ status: 403, code: "reauthentication_required" });
            expect(mailLinks).toHaveLength(1);
            const { reauthentication: _reauthentication, ...missingProof } = enrollment;
            expect((await withoutKey(ACCOUNT_PASSWORD_ENROLL_PATH_V1, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(missingProof),
            })).status).toBe(400);
            const foreignProof = await createE2eePasswordMutationChallengeProofV1(
                otherSecret, challenge, audience, mutation, (length) => new Uint8Array(length).fill(42), proofSuite,
            );
            await expect(enrollAccountPassword(withoutKey, { ...enrollment, reauthentication: foreignProof }))
                .rejects.toMatchObject({ status: 403, code: "reauthentication_required" });
            const challengeWhere = { id: challenge.challengeId };
            expect(await db.keyChallengeV2.findUnique({ where: challengeWhere })).toMatchObject({ consumedAt: null });
            await expect(enrollAccountPassword(authenticated, enrollment)).resolves.toMatchObject({ status: "enrolled" });
            expect(await db.keyChallengeV2.findUnique({ where: challengeWhere })).toMatchObject({ consumedAt: expect.any(Date) });
            await expect(enrollAccountPassword(authenticated, enrollment))
                .rejects.toMatchObject({ status: 409, code: "conflict" });
            const freshSignIn = await loginEmailPassword({ target, email, password });
            expect(await auth.verifyToken(freshSignIn.token)).toMatchObject({ userId: accountId });
            expect(await fetchAccountSecurity(withToken(freshSignIn.token))).toMatchObject({
                encryptionMode: "plain", nativeEmail: email, password: { status: "enrolled" },
            });
        } finally {
            secret.fill(0);
            otherSecret.fill(0);
            vi.unstubAllGlobals();
            await app.close();
        }
    }, 60_000);

    it("refuses enrollment mail when a Plain Account has no usable proof", async () => {
        const { app, withToken, mailLinks } = await openPasswordHome();
        try {
            const account = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
            const token = await auth.createToken(account.id, undefined, {
                signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user",
            });
            await expect(requestAccountPasswordEnrollmentEmail(withToken(token), { email: "plain-no-proof@example.test" }))
                .rejects.toMatchObject({ status: 403, code: "reauthentication_required" });
            expect(mailLinks).toHaveLength(0);
        } finally {
            vi.unstubAllGlobals();
            await app.close();
        }
    });

    it.each(["change", "recover"] as const)("accepts the real client %s proof, refuses substitution and replay, and preserves Account keys", async (action) => {
        // Both public keys contain URL-safe alphabet characters, so this test
        // cannot accidentally pass the incompatible standard-base64 decoder.
        const secret = new Uint8Array(32).fill(action === "change" ? 18 : 19);
        const signing = tweetnacl.sign.keyPair.fromSeed(secret);
        const account = await db.account.create({ data: {
            encryptionMode: "e2ee", publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
        } });
        const email = `${action}@example.test`;
        await db.accountIdentity.create({ data: { accountId: account.id, provider: "email", providerUserId: email, profile: {} } });
        const field = (length: number, fill: number) => encodePasswordCredentialFieldV1(new Uint8Array(length).fill(fill));
        const envelope: PasswordWrappedRecoverySecretV1 = {
            v: 1, accountSigningPublicKey: encodePasswordCredentialFieldV1(signing.publicKey),
            kdf: { algorithm: "argon2id13", salt: field(16, 1), opsLimit: 3, memLimitBytes: 67108864, outputBytes: 32 },
            cipher: { algorithm: "aes256gcm", nonce: field(12, 2), ciphertext: field(48, 3) },
        };
        const initialCredential = { v: 1 as const, kind: "e2ee_password_envelope" as const, envelope,
            authVerifier: { v: 1 as const, hash: await hashPasswordMaterial(new Uint8Array(32).fill(4)) } };
        await db.accountPasswordCredential.create({ data: { accountId: account.id, credential: initialCredential } });
        const token = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user" });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        // Exercise the production auth-method registration, challenge route, schema,
        // transaction and consumer. Only the HTTP carrier is in-process.
        emailPasswordAuthMethodModule.registerRoutes(app);
        await app.ready();
        let issuedChallenge: PasswordMutationChallengeV1 | null = null;
        const request = async (path: string, init?: RequestInit) => {
            const response = await app.inject({ method: "POST", url: path,
                headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
                payload: String(init?.body ?? "") });
            if (path === ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1 && response.statusCode === 200) {
                const preparation = PasswordMutationPreparationResponseV1Schema.parse(response.json());
                if ("challenge" in preparation) issuedChallenge = preparation.challenge ?? null;
            }
            return new Response(response.body, { status: response.statusCode });
        };
        try {
            const prepared = await prepareE2eeAccountPasswordChange(request, {
                action, accountId: account.id, expectedCredentialRevision: 1, normalizedNativeEmail: email,
                secret, expectedAudience: { origin: "https://home.example.test", serverIdentityId: "srv_security_home" },
                newPassword: "correct horse battery staple",
                // KDF execution is covered by its real cryptographic owner suite;
                // this seam begins with its canonical prepared envelope/authKey.
                preparedCredentialMaterial: { envelope, authKey: field(32, 8) },
            });
            const mutation = async (body: unknown) => app.inject({ method: "POST", url: "/v1/account/password/change",
                headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, payload: JSON.stringify(body) });
            const substituted = await mutation({ ...prepared, action: action === "change" ? "recover" : "change" });
            expect(substituted.statusCode).toBe(403);
            const nonCanonical = await mutation({ ...prepared, proof: { ...prepared.proof, signature: `${prepared.proof.signature}=` } });
            expect(nonCanonical.statusCode).toBe(403);
            if (!issuedChallenge) throw new Error("mutation_challenge_not_issued");
            // Even a correctly signed proof made with the authentication key
            // alone cannot replace the Account recovery/signing authority.
            const authenticationOnly = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(8));
            const authenticationOnlyProof = {
                challengeId: prepared.proof.challengeId,
                publicKey: encodePasswordCredentialFieldV1(authenticationOnly.publicKey),
                signature: encodePasswordCredentialFieldV1(tweetnacl.sign.detached(
                    createPasswordMutationChallengeSigningInputV1(issuedChallenge), authenticationOnly.secretKey,
                )),
            };
            authenticationOnly.secretKey.fill(0);
            const authKeyOnly = await mutation({ ...prepared, proof: authenticationOnlyProof });
            expect(authKeyOnly.statusCode).toBe(403);
            expect(await db.keyChallengeV2.findUnique({ where: { id: prepared.proof.challengeId } })).toMatchObject({ consumedAt: null });
            // A typed failure never interpolates the credential-bearing request.
            let failure: { status?: number; code?: string } | null = null;
            try { await submitAccountPasswordChange(request, prepared); } catch (error) {
                if (!(error instanceof Error) || !("code" in error) || !("status" in error)) throw error;
                failure = { code: typeof error.code === "string" ? error.code : undefined,
                    status: typeof error.status === "number" ? error.status : undefined };
            }
            expect(failure).toBeNull();
            const stored = await db.accountPasswordCredential.findUnique({ where: { accountId: account.id } });
            expect(stored?.revision).toBe(2);
            expect(JSON.stringify(stored?.credential) === JSON.stringify(prepared.targetCredential)).toBe(true);
            const currentAccount = await db.account.findUnique({ where: { id: account.id } });
            expect(currentAccount?.publicKey === account.publicKey).toBe(true);
            expect(currentAccount?.encryptionMode).toBe("e2ee");
            expect(await db.keyChallengeV2.findUnique({ where: { id: prepared.proof.challengeId } })).toMatchObject({ consumedAt: expect.any(Date) });
            const replay = await mutation(prepared);
            expect(replay.statusCode).toBe(409);
        } finally { secret.fill(0); signing.secretKey.fill(0); await app.close(); }
    });
});
