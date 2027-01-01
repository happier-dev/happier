import { randomBytes } from "node:crypto";
import Fastify from "fastify";
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { createKeyChallengeProofSigningInputV3, KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM } from "@happier-dev/protocol/auth/keyChallenge";
import {
    encodePasswordCredentialFieldV1,
    KeyChallengeV2IssueResponseSchema,
    NativeEmailPasswordUnlockResponseV1Schema,
    signAccountContentKeyBindingV1,
    type KeyChallengeV2IssueResponse,
} from "@happier-dev/protocol";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { issueKeyChallengeV2 } from "@/app/auth/keyChallengeV2";
import { authRoutes } from "./authRoutes";

/**
 * Deciding checks for 02.05 §5 "verified native-method evidence through
 * finalization": only a Key Challenge the unlock boundary issued after
 * verifying the derived authentication key may finalize into a credential
 * that records `email_password`. Recovery-key login over the same Account and
 * the same signing identity must record only `key_challenge`.
 */
describe("native password credential provenance through Key Challenge finalization", () => {
    let harness: LightSqliteHarness;
    const authKey = new Uint8Array(32).fill(53);

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-native-password-provenance-", initAuth: true,
            env: {
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "true",
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_CANONICAL_SERVER_URL: "https://provenance.example.test",
                HAPPIER_SERVER_IDENTITY_ID: "srv_provenance_home",
            },
        });
    }, 120_000);
    afterAll(async () => { await harness.close(); });
    afterEach(() => { harness.resetEnv(); });

    function createApp() {
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        authRoutes(app);
        return app;
    }

    /** One E2EE Account whose signing secret the test retains so it can answer challenges. */
    async function createEnrolledAccount(email: string) {
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = tweetnacl.box.keyPair().publicKey;
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey, contentPublicKey,
        });
        const account = await db.account.create({ data: {
            encryptionMode: "e2ee",
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: Buffer.from(contentPublicKey),
            contentPublicKeySig: Buffer.from(contentPublicKeySig),
        } });
        await db.accountIdentity.create({ data: {
            accountId: account.id, provider: "email", providerUserId: email, profile: {},
        } });
        await db.accountPasswordCredential.create({ data: {
            accountId: account.id,
            credential: {
                v: 1, kind: "e2ee_password_envelope",
                envelope: {
                    v: 1, accountSigningPublicKey: encodePasswordCredentialFieldV1(new Uint8Array(signing.publicKey)),
                    kdf: {
                        algorithm: "argon2id13", salt: encodePasswordCredentialFieldV1(new Uint8Array(16).fill(9)),
                        opsLimit: 3, memLimitBytes: 64 * 1024 * 1024, outputBytes: 32,
                    },
                    cipher: {
                        algorithm: "aes256gcm", nonce: encodePasswordCredentialFieldV1(new Uint8Array(12).fill(5)),
                        ciphertext: encodePasswordCredentialFieldV1(new Uint8Array(48).fill(3)),
                    },
                },
                authVerifier: { v: 1, hash: await hashPasswordMaterial(authKey) },
            },
        } });
        return { account, signing, contentPublicKey, contentPublicKeySig };
    }

    function redeemPayload(
        enrolled: Awaited<ReturnType<typeof createEnrolledAccount>>,
        challenge: KeyChallengeV2IssueResponse,
        credentialKind: "account" | "terminal" | "account_directory" = "account",
    ) {
        const { origin, serverIdentityId } = challenge.audience;
        if (!serverIdentityId) throw new Error("challenge audience is missing its server identity");
        const signature = tweetnacl.sign.detached(
            createKeyChallengeProofSigningInputV3({
                proofSuite: "ed25519", purpose: credentialKind === "account_directory" ? credentialKind : "account",
                credentialKind, locator: enrolled.signing.publicKey,
                challenge: { ...challenge, audience: { origin, serverIdentityId }, expectedAccountId: enrolled.account.id },
            }),
            enrolled.signing.secretKey,
        );
        return {
            ...(credentialKind === "terminal" ? { credentialKind } : {}),
            proofSuite: "ed25519" as const,
            challengeId: challenge.challengeId,
            publicKey: privacyKit.encodeBase64(new Uint8Array(enrolled.signing.publicKey)),
            signature: privacyKit.encodeBase64(new Uint8Array(signature)),
            expectedAccountId: enrolled.account.id,
            contentPublicKey: privacyKit.encodeBase64(new Uint8Array(enrolled.contentPublicKey)),
            contentPublicKeySig: privacyKit.encodeBase64(new Uint8Array(enrolled.contentPublicKeySig)),
        };
    }

    it.each([
        { address: "https://provenance.example.test", email: "provenance@example.test" },
        { address: "", email: "provenance-without-address@example.test" },
        { address: "http://127.0.0.1:8080", publicAddress: "https://public-provenance.example.test", requestPublic: true,
            email: "provenance-public@example.test" },
        { address: "http://127.0.0.1:8080", publicAddress: "https://public-provenance.example.test",
            email: "provenance-legacy-public@example.test" },
    ])("stamps email_password only for the challenge the verified unlock issued for '$email'", async ({ address, publicAddress, requestPublic, email }) => {
        harness.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: address, HAPPIER_PUBLIC_SERVER_URL: publicAddress });
        const enrolled = await createEnrolledAccount(email);
        const app = createApp();
        await app.ready();
        try {
            const unlockResponse = await app.inject({ method: "POST", url: "/v1/auth/email/unlock",
                ...(requestPublic && publicAddress ? { query: { [KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM]: publicAddress } } : {}),
                ...(publicAddress ? { headers: { host: new URL(publicAddress).host } } : {}),
                payload: { v: 1, email, authKey: encodePasswordCredentialFieldV1(authKey) } });
            expect(unlockResponse.statusCode, unlockResponse.body).toBe(200);
            const unlocked = NativeEmailPasswordUnlockResponseV1Schema.parse(unlockResponse.json());
            expect(unlocked.expectedAccountId).toBe(enrolled.account.id);
            expect(unlocked.challenge.audience.origin).toBe(requestPublic ? publicAddress : address || null);

            const redeemed = await app.inject({ method: "POST", url: "/v1/auth",
                payload: redeemPayload(enrolled, unlocked.challenge, "terminal") });
            expect(redeemed.statusCode, redeemed.body).toBe(200);
            const verified = await auth.verifyToken(redeemed.json().token);
            expect(verified).toMatchObject({
                userId: enrolled.account.id,
                authTokenKind: "terminal",
                authenticationEvidence: [{ kind: "home_method", methodId: "email_password" }],
            });

            // The proof is one-time: the same unlock challenge cannot mint a
            // second password-qualified credential.
            const replayed = await app.inject({ method: "POST", url: "/v1/auth",
                payload: redeemPayload(enrolled, unlocked.challenge) });
            expect(replayed.statusCode).toBe(401);
        } finally { await app.close(); }
    });

    it("redeems the exact password unlock as ML-DSA after Account signing enrollment", async () => {
        const email = "pq-provenance@example.test";
        const enrolled = await createEnrolledAccount(email);
        const pqSeed = new Uint8Array(32).fill(109);
        await db.account.update({ where: { id: enrolled.account.id }, data: {
            pqSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(pqSeed)),
        } });
        const app = createApp();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/auth/email/unlock", payload: {
                v: 1, email, authKey: encodePasswordCredentialFieldV1(authKey),
            } });
            expect(response.statusCode).toBe(200);
            // A successful password unlock may select the required proof without making
            // enrollment discoverable at the public challenge issuer.
            expect(response.json()).toMatchObject({ proofSuite: "ml-dsa-65", expectedAccountId: enrolled.account.id });
            const unlocked = NativeEmailPasswordUnlockResponseV1Schema.parse(response.json());
            const input = createKeyChallengeProofSigningInputV3({
                proofSuite: "ml-dsa-65", purpose: "account", credentialKind: "terminal",
                locator: enrolled.signing.publicKey,
                challenge: { ...unlocked.challenge, expectedAccountId: unlocked.expectedAccountId },
            });
            const signature = await signAccountMlDsa65(input, pqSeed, randomBytes);
            const payload = redeemPayload(enrolled, unlocked.challenge, "terminal");
            expect((await app.inject({ method: "POST", url: "/v1/auth", payload })).statusCode).toBe(401);
            const redeemed = await app.inject({ method: "POST", url: "/v1/auth", payload: {
                ...payload, proofSuite: "ml-dsa-65", signature: privacyKit.encodeBase64(signature),
            } });
            expect(redeemed.statusCode).toBe(200);
            expect(await auth.verifyToken(redeemed.json().token)).toMatchObject({
                userId: enrolled.account.id, authTokenKind: "terminal",
                authenticationEvidence: [{ kind: "home_method", methodId: "email_password" }],
            });
        } finally { await app.close(); }
    });

    it("does not stamp password provenance from a replaced native identity with the same email and revision", async () => {
        const email = "replaced-provenance@example.test";
        const enrolled = await createEnrolledAccount(email);
        const app = createApp();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/auth/email/unlock", payload: {
                v: 1, email, authKey: encodePasswordCredentialFieldV1(authKey),
            } });
            expect(response.statusCode, response.body).toBe(200);
            const unlocked = NativeEmailPasswordUnlockResponseV1Schema.parse(response.json());
            await db.accountIdentity.delete({ where: { accountId_provider: { accountId: enrolled.account.id, provider: "email" } } });
            await db.accountIdentity.create({ data: { accountId: enrolled.account.id, provider: "email", providerUserId: email, profile: {} } });
            const redeemed = await app.inject({ method: "POST", url: "/v1/auth", payload: redeemPayload(enrolled, unlocked.challenge) });
            expect(redeemed.statusCode, redeemed.body).toBe(200);
            // The Account key still proves ordinary recovery-key login, but
            // the removed native factor cannot qualify this credential.
            expect(await auth.verifyToken(redeemed.json().token)).toMatchObject({
                userId: enrolled.account.id,
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
        } finally { await app.close(); }
    });

    it("keeps native E2EE login reachable but refuses ordinary key login when that deployment method is disabled", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0" });
        const enrolled = await createEnrolledAccount("native-without-key-login@example.test");
        const app = createApp();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/auth/email/unlock", payload: {
                v: 1, email: "native-without-key-login@example.test", authKey: encodePasswordCredentialFieldV1(authKey),
            } });
            expect(response.statusCode, response.body).toBe(200);
            const unlocked = NativeEmailPasswordUnlockResponseV1Schema.parse(response.json());
            const redeemed = await app.inject({ method: "POST", url: "/v1/auth", payload: redeemPayload(enrolled, unlocked.challenge) });
            expect(redeemed.statusCode, redeemed.body).toBe(200);
            expect(await auth.verifyToken(redeemed.json().token)).toMatchObject({
                userId: enrolled.account.id,
                authenticationEvidence: [{ kind: "home_method", methodId: "email_password" }],
            });
            const ordinaryChallenge = await app.inject({ method: "POST", url: "/v1/auth/challenge",
                payload: { expectedAccountId: enrolled.account.id } });
            expect(ordinaryChallenge.statusCode, ordinaryChallenge.body).toBe(200);
            const refused = await app.inject({ method: "POST", url: "/v1/auth", payload: redeemPayload(
                enrolled, KeyChallengeV2IssueResponseSchema.parse(ordinaryChallenge.json()),
            ) });
            expect(refused.statusCode, refused.body).toBe(403);
            expect((await app.inject({ method: "POST", url: "/v1/auth/account-directory/challenge", payload: {} })).statusCode).toBe(404);
        } finally { await app.close(); }
    });

    it("signs in to the account service by password, and by password only, when recovery-key sign-in is switched off", async () => {
        const email = "directory-without-key-login@example.test";
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0" });
        const enrolled = await createEnrolledAccount(email);
        const app = createApp();
        const unlock = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/auth/email/unlock", payload: {
                v: 1, email, authKey: encodePasswordCredentialFieldV1(authKey), credentialTarget: "account_directory",
            } });
            expect(response.statusCode, response.body).toBe(200);
            const { directoryChallenge } = NativeEmailPasswordUnlockResponseV1Schema.parse(response.json());
            if (!directoryChallenge) throw new Error("the unlock issued no account service challenge");
            return directoryChallenge;
        };
        const redeem = (challenge: KeyChallengeV2IssueResponse) => app.inject({
            method: "POST", url: "/v1/auth/account-directory", payload: redeemPayload(enrolled, challenge, "account_directory"),
        });
        try {
            const challenge = await unlock();
            const redeemed = await redeem(challenge);
            expect(redeemed.statusCode, redeemed.body).toBe(200);
            expect(await auth.verifyToken(redeemed.json().token)).toMatchObject({
                userId: enrolled.account.id, authTokenKind: "account_directory",
                authenticationEvidence: [{ kind: "home_method", methodId: "email_password" }],
            });
            expect((await redeem(challenge)).statusCode).toBe(401);

            // The recovery key alone stays refused, also with a challenge whose password has changed since.
            const withoutPassword = await issueKeyChallengeV2({
                purpose: "account_directory", expectedAccountId: enrolled.account.id, env: process.env,
            });
            if (!withoutPassword?.audience.serverIdentityId) throw new Error("no challenge");
            const refused = await redeem(KeyChallengeV2IssueResponseSchema.parse(withoutPassword));
            expect(refused.statusCode, refused.body).toBe(403);
            const stale = await unlock();
            await db.accountPasswordCredential.update({
                where: { accountId: enrolled.account.id }, data: { revision: { increment: 1 } },
            });
            const staleRefused = await redeem(stale);
            expect(staleRefused.statusCode, staleRefused.body).toBe(403);
        } finally { await app.close(); }
    });

    it("preserves recovery-key evidence when renewing a sign-in on a Home that offers it", async () => {
        const enrolled = await createEnrolledAccount("recovery-only@example.test");
        const app = createApp();
        await app.ready();
        try {
            const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge",
                payload: { expectedAccountId: enrolled.account.id } });
            expect(issued.statusCode, issued.body).toBe(200);
            const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
            const redeemed = await app.inject({ method: "POST", url: "/v1/auth",
                payload: redeemPayload(enrolled, challenge) });
            expect(redeemed.statusCode, redeemed.body).toBe(200);
            const verified = await auth.verifyToken(redeemed.json().token);
            expect(verified).toMatchObject({
                userId: enrolled.account.id,
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const headers = { authorization: `Bearer ${redeemed.json().token}` };
            const renewalChallenge = await app.inject({ method: "POST", url: "/v1/auth/challenge",
                payload: { expectedAccountId: enrolled.account.id } });
            expect(renewalChallenge.statusCode, renewalChallenge.body).toBe(200);
            const renewed = await app.inject({ method: "POST", url: "/v1/auth", headers,
                payload: redeemPayload(enrolled, KeyChallengeV2IssueResponseSchema.parse(renewalChallenge.json())) });
            expect(renewed.statusCode, renewed.body).toBe(200);
            expect(await auth.verifyToken(renewed.json().token)).toMatchObject({
                signIn: { id: verified?.signIn?.id },
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
        } finally { await app.close(); }
    });

    it("mints no password-qualified challenge when the derived key fails to verify", async () => {
        const enrolled = await createEnrolledAccount("failed-proof@example.test");
        const app = createApp();
        await app.ready();
        try {
            const rejected = await app.inject({ method: "POST", url: "/v1/auth/email/unlock",
                payload: { v: 1, email: "failed-proof@example.test",
                    authKey: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(1)) } });
            expect(rejected.statusCode).toBe(401);
            expect(await db.keyChallengeV2.count({
                where: { expectedAccountId: enrolled.account.id },
            })).toBe(0);
        } finally { await app.close(); }
    });

    it("cannot carry another Account's verified unlock evidence", async () => {
        const enrolled = await createEnrolledAccount("bound@example.test");
        const other = await createEnrolledAccount("other@example.test");
        const app = createApp();
        await app.ready();
        try {
            const unlocked = NativeEmailPasswordUnlockResponseV1Schema.parse((await app.inject({
                method: "POST", url: "/v1/auth/email/unlock",
                payload: { v: 1, email: "bound@example.test", authKey: encodePasswordCredentialFieldV1(authKey) },
            })).json());
            // `other` signs the challenge that was bound to `enrolled`.
            const redeemed = await app.inject({ method: "POST", url: "/v1/auth",
                payload: redeemPayload(other, unlocked.challenge) });
            expect(redeemed.statusCode).toBe(401);
        } finally { await app.close(); }
    });

    it.each(["revision_changed", "revision_only_evidence", "incomplete_evidence"])("does not stamp stale password evidence: %s", async (reason) => {
        const email = `stale-proof-${reason}@example.test`;
        const enrolled = await createEnrolledAccount(email);
        const app = createApp();
        await app.ready();
        try {
            const unlocked = NativeEmailPasswordUnlockResponseV1Schema.parse((await app.inject({
                method: "POST", url: "/v1/auth/email/unlock",
                payload: { v: 1, email, authKey: encodePasswordCredentialFieldV1(authKey) },
            })).json());
            if (reason === "revision_changed") {
                await db.accountPasswordCredential.update({
                    where: { accountId: enrolled.account.id }, data: { revision: { increment: 1 } },
                });
            } else {
                await db.keyChallengeV2.update({ where: { id: unlocked.challenge.challengeId }, data: {
                    verifiedNativeMethodId: reason === "revision_only_evidence"
                        ? "email_password:v1:1"
                        : 'email_password:v1:{"credentialRevision":1}',
                } });
            }
            const redeemed = await app.inject({ method: "POST", url: "/v1/auth",
                payload: redeemPayload(enrolled, unlocked.challenge) });
            expect(redeemed.statusCode, redeemed.body).toBe(200);
            expect(await auth.verifyToken(redeemed.json().token)).toMatchObject({
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
        } finally { await app.close(); }
    });
});
