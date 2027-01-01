import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";

import {
    KeyChallengeV2IssueResponseSchema,
    signAccountContentKeyBindingV1,
} from "@happier-dev/protocol";
import { createKeyChallengeProofSigningInputV3 } from "@happier-dev/protocol/auth/keyChallenge";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";

import { createHomeKeySignIn } from "@/testkit/homeKeySignIn";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { endAccountSignIn } from "@/app/auth/endAccountSignIn";
import { AUTH_KEY_CHALLENGE_V2_ERROR_CODES } from "@happier-dev/protocol/auth/errors";
import { digestTeamInvitationToken, mintTeamInvitationToken } from "@/app/teams/invitations/token";

import {
    registerKeyChallengeAuthRoute,
    resolveStableKeyChallengeV2AudienceOrigin,
} from "./registerKeyChallengeAuthRoute";

function createTestApp() {
    return createAuthenticatedTestApp({ authentication: "real" });
}

describe("key-challenge v2 policy and stable audience (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-key-challenge-policy-",
            initAuth: false,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                HAPPIER_CANONICAL_SERVER_URL: "https://stable.example.test/base",
                HAPPIER_PUBLIC_SERVER_URL: "https://public.example.test/edge",
                HAPPIER_SERVER_IDENTITY_ID: "srv_stable_policy_server",
            },
        });
    }, 120_000);

    afterEach(() => {
        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: "https://stable.example.test/base",
            HAPPIER_PUBLIC_SERVER_URL: "https://public.example.test/edge",
            HAPPIER_SERVER_IDENTITY_ID: "srv_stable_policy_server",
        });
    });

    afterAll(async () => {
        await harness.close();
    });

    it("renews only a current, eligible sign-in for the Account proved when key login is disabled", async () => {
        await auth.init();
        const signing = tweetnacl.sign.keyPair();
        const otherSigning = tweetnacl.sign.keyPair();
        const createAccount = (key: tweetnacl.SignKeyPair) => db.account.create({
            data: { publicKey: privacyKit.encodeHex(new Uint8Array(key.publicKey)), encryptionMode: "plain" },
        });
        const account = await createAccount(signing);
        const other = await createAccount(otherSigning);
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        const redeem = async (proof: Parameters<typeof createHomeKeySignIn>[1], token?: string) => app.inject({
            method: "POST",
            url: "/v1/auth",
            ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
            payload: await createHomeKeySignIn(app, proof),
        });
        const existing = { signing, expectedAccountId: account.id, requireExistingAccount: true as const };
        try {
            const signedIn = await redeem(existing);
            expect(signedIn.statusCode).toBe(200);
            const token = (signedIn.json() as { token: string }).token;
            const current = await auth.verifyTokenForRoute(token);
            const signInId = current?.signIn?.id;
            if (!signInId) throw new Error("Missing current sign-in");
            expect(current?.authenticationEvidence).toContainEqual({ kind: "home_method", methodId: "key_challenge" });

            const disabled = { HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0" };
            const providerRequired = { ...disabled, AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0" };
            harness.resetEnv(providerRequired);
            const unlinked = await redeem(existing, token);
            expect(unlinked.statusCode).toBe(403);
            expect(unlinked.json()).toEqual({ error: "provider-required", provider: "github" });
            await db.accountIdentity.create({ data: {
                accountId: account.id, provider: "github", providerUserId: "key-renewal", profile: {},
            } });

            const renewed = await redeem(existing, token);
            expect(renewed.statusCode).toBe(200);
            const replacement = (renewed.json() as { token: string }).token;
            expect(replacement !== token).toBe(true);
            const verified = await auth.verifyTokenForRoute(replacement);
            expect(verified).toMatchObject({
                userId: account.id, authTokenKind: "account", authority: "present_user",
                tokenEpoch: current?.tokenEpoch, signIn: { id: signInId },
            });
            expect(verified?.authenticationEvidence ?? []).toEqual([]);

            harness.resetEnv(disabled);
            for (const proof of [existing, { signing }]) {
                const fresh = await redeem(proof);
                expect(fresh.statusCode).toBe(403);
                expect(fresh.json()).toEqual({ error: "method_not_available" });
            }
            const freshKey = tweetnacl.sign.keyPair();
            const signup = await redeem({ signing: freshKey }, token);
            expect(signup.statusCode).toBe(403);
            expect(signup.json()).toEqual({ error: "signup-disabled" });
            await expect(db.account.findUnique({ where: { publicKey: privacyKit.encodeHex(new Uint8Array(freshKey.publicKey)) } })).resolves.toBeNull();
            const wrongAccount = await redeem({ signing: otherSigning, expectedAccountId: other.id }, token);
            expect(wrongAccount.statusCode).toBe(401);
            expect(wrongAccount.json()).toEqual({ error: "Invalid token" });
            const terminal = await redeem({ ...existing, credentialKind: "terminal" }, token);
            expect(terminal.statusCode).toBe(401);
            expect(terminal.json()).toEqual({ error: "Invalid token" });

            const { exp } = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as { exp: number };
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(new Date((exp + 60) * 1000));
            const expired = await redeem(existing, token);
            expect(expired.statusCode).toBe(403);
            expect(expired.json()).toEqual({ error: "method_not_available" });
            vi.useRealTimers();
            await expect(db.accountSignIn.count({ where: { accountId: { in: [account.id, other.id] } } })).resolves.toBe(1);
            expect(await endAccountSignIn(account.id, async () => signInId)).toBe(true);
            const ended = await redeem(existing, replacement);
            expect(ended.statusCode).toBe(401);
            expect(ended.json()).toEqual({ error: "Invalid token" });
        } finally {
            vi.useRealTimers();
            await app.close();
        }
    });

    it("refuses the current proof of an encrypted Account whose stored content key is incomplete", async () => {
        harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: "srv_pqc_account_incomplete" });
        await auth.init();
        const signing = tweetnacl.sign.keyPair();
        const signingSeed = new Uint8Array(32).fill(85);
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
                encryptionMode: "e2ee",
                contentPublicKey: new Uint8Array(tweetnacl.box.keyPair().publicKey),
                pqSigningPublicKey: new Uint8Array(await deriveAccountMlDsa65PublicKey(signingSeed)),
            },
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        try {
            const issued = await app.inject({
                method: "POST", url: "/v1/auth/challenge", payload: { expectedAccountId: account.id },
            });
            const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
            const proofSuite = "ml-dsa-65";
            const signature = await signAccountMlDsa65(createKeyChallengeProofSigningInputV3({
                proofSuite, purpose: "account", credentialKind: "account", locator: signing.publicKey,
                challenge: { ...challenge, expectedAccountId: account.id },
            }), signingSeed, randomBytes);
            const refused = await app.inject({
                method: "POST", url: "/v1/auth", payload: {
                    publicKey: privacyKit.encodeBase64(signing.publicKey), signature: privacyKit.encodeBase64(signature),
                    proofSuite, challengeId: challenge.challengeId, expectedAccountId: account.id,
                },
            });
            expect(refused.statusCode, refused.body).toBe(401);
            expect(refused.json()).toEqual({ error: "Invalid token" });
            await expect(db.accountSignIn.count({ where: { accountId: account.id } })).resolves.toBe(0);
        } finally {
            await app.close();
        }
    });

    it("refuses a prior proof and accepts the current full-size proof exactly once for the enrolled locator", async () => {
        harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: "srv_pqc_account_prior_proof" });
        await auth.init();
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const signingSeed = new Uint8Array(32).fill(84);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey, contentPublicKey,
        });
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
                encryptionMode: "e2ee",
                contentPublicKey,
                contentPublicKeySig,
                pqSigningPublicKey: new Uint8Array(await deriveAccountMlDsa65PublicKey(signingSeed)),
            },
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        try {
            const issued = await app.inject({
                method: "POST", url: "/v1/auth/challenge", payload: { expectedAccountId: account.id },
            });
            expect(issued.statusCode, issued.body).toBe(200);
            const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
            const signature = tweetnacl.sign.detached(
                createKeyChallengeProofSigningInputV3({
                    proofSuite: "ed25519", purpose: "account", credentialKind: "account", locator: signing.publicKey,
                    challenge: { ...challenge, expectedAccountId: account.id },
                }),
                signing.secretKey,
            );
            const response = await app.inject({
                method: "POST", url: "/v1/auth",
                payload: {
                    publicKey: privacyKit.encodeBase64(signing.publicKey),
                    signature: privacyKit.encodeBase64(signature),
                    challengeId: challenge.challengeId,
                    expectedAccountId: account.id,
                },
            });
            expect(response.statusCode).toBeGreaterThanOrEqual(400);
            await expect(db.accountSignIn.count({ where: { accountId: account.id } })).resolves.toBe(0);
            await expect(db.keyChallengeV2.findUniqueOrThrow({ where: { id: challenge.challengeId } }))
                .resolves.toMatchObject({ consumedAt: null });

            const proofSuite = "ml-dsa-65";
            const proofInput = createKeyChallengeProofSigningInputV3({
                proofSuite, purpose: "account", credentialKind: "account", locator: signing.publicKey,
                challenge: { ...challenge, expectedAccountId: account.id },
            });
            const pqSignature = privacyKit.encodeBase64(await signAccountMlDsa65(proofInput, signingSeed, randomBytes));
            expect(pqSignature).toHaveLength(4412);
            const redeem = () => app.inject({
                method: "POST", url: "/v1/auth", payload: {
                    publicKey: privacyKit.encodeBase64(signing.publicKey),
                    signature: pqSignature,
                    proofSuite,
                    challengeId: challenge.challengeId,
                    expectedAccountId: account.id,
                },
            });
            const accepted = await redeem();
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toMatchObject({ success: true, token: expect.any(String) });
            const replay = await redeem();
            expect(replay.statusCode, replay.body).toBe(401);
            await expect(db.accountSignIn.count({ where: { accountId: account.id } })).resolves.toBe(1);
        } finally {
            await app.close();
        }
    });

    it.each(["/v1/auth", "/v1/auth/account-directory"])("answers a challenge the client chose itself with the typed update requirement at %s", async (url) => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
        });
        const signing = tweetnacl.sign.keyPair();
        const publicKey = privacyKit.encodeHex(new Uint8Array(signing.publicKey));
        const account = await db.account.create({ data: { publicKey, encryptionMode: "plain" } });
        const challenge = new Uint8Array(32).fill(7);
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        try {
            const response = await app.inject({ method: "POST", url, payload: {
                publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)),
                challenge: privacyKit.encodeBase64(challenge),
                signature: privacyKit.encodeBase64(new Uint8Array(tweetnacl.sign.detached(challenge, signing.secretKey))),
            } });
            expect(response.statusCode, response.body).toBe(426);
            expect(response.json()).toEqual({ error: AUTH_KEY_CHALLENGE_V2_ERROR_CODES.required });
            await expect(db.accountSignIn.count({ where: { accountId: account.id } })).resolves.toBe(0);
        } finally {
            await app.close();
        }
    });

    it.each([
        { home: "recommends encryption", storage: "optional", deploymentDefault: "plain",
            policy: { permittedAccountModes: ["plain", "e2ee"], recommendedProvisioningMode: "e2ee" }, born: "e2ee" },
        { home: "permits only encrypted Accounts", storage: "optional", deploymentDefault: "plain",
            policy: { permittedAccountModes: ["e2ee"] }, born: "e2ee" },
        { home: "permits only plain Accounts", storage: "optional", deploymentDefault: "e2ee",
            policy: { permittedAccountModes: ["plain"] }, born: null },
        { home: "still recommends plain after its deployment began to require encryption", storage: "required_e2ee", deploymentDefault: "plain",
            policy: { recommendedProvisioningMode: "plain" }, born: "e2ee" },
        { home: "permits both and recommends none", storage: "optional", deploymentDefault: "plain",
            policy: { permittedAccountModes: ["plain", "e2ee"] }, born: "plain" },
    ])("creates a fresh Key Challenge Account in a mode its Home allows when the Home $home", async ({ storage, deploymentDefault, policy, born }) => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: storage,
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: deploymentDefault,
        });
        await db.homeGovernancePolicy.deleteMany({});
        await db.homeGovernancePolicy.create({ data: { id: "home", authenticationPolicy: { v: 1, ...policy } } });

        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const contentPublicKey = new Uint8Array(content.publicKey);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: new Uint8Array(signing.secretKey),
            contentPublicKey,
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth",
                payload: {
                    ...(await createHomeKeySignIn(app, { signing })),
                    contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                    contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                },
            });
            const persisted = await db.account.findUnique({
                where: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)) },
                select: { encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
            });
            if (born === null) {
                expect(response.statusCode, response.body).toBe(403);
                expect(response.json()).toEqual({ error: "signup-disabled" });
                expect(persisted).toBeNull();
                return;
            }
            expect(response.statusCode, response.body).toBe(200);
            expect(persisted?.encryptionMode).toBe(born);
            if (born === "plain") return;
            expect(Buffer.from(persisted?.contentPublicKey ?? [])).toEqual(Buffer.from(contentPublicKey));
            expect(Buffer.from(persisted?.contentPublicKeySig ?? [])).toEqual(Buffer.from(contentPublicKeySig));
        } finally {
            await app.close();
        }
    });

    it.each([
        { home: "permits only encrypted Accounts", policy: { permittedAccountModes: ["e2ee"] }, born: "e2ee" },
        { home: "admits new Accounts only by invitation", policy: { admission: "invitation_only" }, born: null },
        { home: "names no rule", policy: null, born: "e2ee" },
    ])("applies the Home's rules to a new Account asked for through the account service when the Home $home", async ({ policy, born }) => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
        });
        await db.homeGovernancePolicy.deleteMany({});
        if (policy) await db.homeGovernancePolicy.create({ data: { id: "home", authenticationPolicy: { v: 1, ...policy } } });
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: new Uint8Array(signing.secretKey), contentPublicKey,
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const response = await app.inject({
                method: "POST", url: "/v1/auth/account-directory",
                payload: await createHomeKeySignIn(app, { signing, purpose: "account_directory", contentPublicKey, contentPublicKeySig }),
            });
            expect(response.statusCode, response.body).toBe(born ? 200 : 403);
            const persisted = await db.account.findUnique({
                where: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)) },
                select: { encryptionMode: true },
            });
            expect(persisted?.encryptionMode ?? null).toBe(born);
        } finally {
            await app.close();
        }
    });

    it("forwards the retryable upstream failure to an incumbent device instead of an opaque invalid token", async () => {
        // An already-proven device signing for its own expected Account must be
        // told to retry when the provider catalog is temporarily unreachable;
        // clients follow their sign-out/recovery owner on 401.
        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const contentPublicKey = new Uint8Array(content.publicKey);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: new Uint8Array(signing.secretKey),
            contentPublicKey,
        });
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
                encryptionMode: "e2ee",
                contentPublicKey: Buffer.from(contentPublicKey),
                contentPublicKeySig: Buffer.from(contentPublicKeySig),
            },
        });

        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: "https://stable.example.test/base",
            HAPPIER_PUBLIC_SERVER_URL: "https://public.example.test/edge",
            HAPPIER_SERVER_IDENTITY_ID: "srv_stable_policy_server",
            // A required provider the deployment never registered is exactly the
            // catalog-resolution failure `enforceLoginEligibility` types as 503.
            AUTH_REQUIRED_LOGIN_PROVIDERS: "never-registered-provider",
        });

        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth",
                payload: {
                    ...(await createHomeKeySignIn(app, { signing, expectedAccountId: account.id })),
                    contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                    contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                },
            });
            expect(response.statusCode, response.body).toBe(503);
            expect(response.json()).toMatchObject({ error: "upstream_error" });
        } finally {
            await app.close();
        }
    });

    it("ignores runtime/public URL candidates when resolving the stable audience", () => {
        const env = {
            HAPPIER_CANONICAL_SERVER_URL: "https://stable.example.test/base",
            HAPPIER_PUBLIC_SERVER_URL: "https://public.example.test/edge",
            HAPPIER_RUNTIME_ORIGIN: "http://127.0.0.1:44001",
        } as NodeJS.ProcessEnv;
        expect(resolveStableKeyChallengeV2AudienceOrigin(env)).toBe("https://stable.example.test");
    });

    it.each(["home", "terminal", "directory"] as const)(
        "requires the enrolled ML-DSA-65 proof for the %s credential",
        async (role) => {
            harness.resetEnv({
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: "srv_pqc_account_admission",
            });
            const signing = tweetnacl.sign.keyPair();
            const content = tweetnacl.box.keyPair();
            const pqSeed = new Uint8Array(32).fill(83);
            const contentPublicKeySig = signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey: content.publicKey,
            });
            const account = await db.account.create({
                data: {
                    publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
                    encryptionMode: "e2ee",
                    contentPublicKey: new Uint8Array(content.publicKey),
                    contentPublicKeySig,
                    pqSigningPublicKey: new Uint8Array(await deriveAccountMlDsa65PublicKey(pqSeed)),
                },
            });
            const app = createTestApp();
            registerKeyChallengeAuthRoute(app);
            const path = role === "directory" ? "/v1/auth/account-directory" : "/v1/auth";
            try {
                const issued = await app.inject({
                    method: "POST",
                    url: `${path}/challenge`,
                    payload: { expectedAccountId: account.id },
                });
                expect(issued.statusCode, issued.body).toBe(200);
                const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
                const signature = tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
                    proofSuite: "ed25519", purpose: role === "directory" ? "account_directory" : "account",
                    credentialKind: role === "directory" ? "account_directory" : role,
                    locator: signing.publicKey, challenge: { ...challenge, expectedAccountId: account.id },
                }), signing.secretKey);
                const payload = {
                    challengeId: challenge.challengeId,
                    proofSuite: "ed25519",
                    expectedAccountId: account.id,
                    publicKey: privacyKit.encodeBase64(signing.publicKey),
                    signature: privacyKit.encodeBase64(signature),
                    contentPublicKey: privacyKit.encodeBase64(content.publicKey),
                    contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                    ...(role === "terminal" ? { credentialKind: "terminal" } : {}),
                };
                const result = await app.inject({
                    method: "POST",
                    url: path,
                    payload,
                });
                expect(result.statusCode, result.body).toBe(401);
                await expect(db.keyChallengeV2.findUniqueOrThrow({ where: { id: challenge.challengeId } }))
                    .resolves.toMatchObject({ consumedAt: null });
                await expect(db.accountSignIn.count({ where: { accountId: account.id } })).resolves.toBe(0);

                const pqSignature = await signAccountMlDsa65(createKeyChallengeProofSigningInputV3({
                    proofSuite: "ml-dsa-65",
                    purpose: role === "directory" ? "account_directory" : "account",
                    credentialKind: role === "directory" ? "account_directory" : role === "terminal" ? "terminal" : "account",
                    locator: signing.publicKey,
                    challenge: { ...challenge, expectedAccountId: account.id },
                }), pqSeed, randomBytes);
                // An enrolled Account's content key is already stored, so its proof brings none.
                const { contentPublicKey: _contentPublicKey, contentPublicKeySig: _contentPublicKeySig, ...proofOnly } = payload;
                const pqPayload = {
                    ...proofOnly,
                    proofSuite: "ml-dsa-65",
                    signature: privacyKit.encodeBase64(pqSignature),
                };
                const admitted = await app.inject({ method: "POST", url: path, payload: pqPayload });
                expect(admitted.statusCode, admitted.body).toBe(200);
                const replay = await app.inject({ method: "POST", url: path, payload: pqPayload });
                expect(replay.statusCode, replay.body).toBe(401);
            } finally {
                await app.close();
            }
        },
    );

    it.each(["invitation", "credential"] as const)(
        "rolls back the fresh invitation and one-time challenge after a %s refusal",
        async (failure) => {
            harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: "srv_key_admission" });
            const signing = tweetnacl.sign.keyPair();
            const content = tweetnacl.box.keyPair();
            const publicKeyHex = privacyKit.encodeHex(new Uint8Array(signing.publicKey));
            const invitationToken = mintTeamInvitationToken();
            const team = await db.team.create({ data: { name: "Atomic key admission", admissionMode: "invite_only" } });
            const invitation = await db.teamInvitation.create({
                data: {
                    teamId: team.id,
                    tokenHash: new Uint8Array(digestTeamInvitationToken(invitationToken)),
                    recipientEmailNormalized: "key-admission@example.test",
                    role: "member",
                    historyAccess: "from_membership",
                    expiresAt: new Date(Date.now() + 60_000),
                    ...(failure === "invitation" ? { revokedAt: new Date() } : {}),
                },
            });
            const mailboxCount = await db.accountEmail.count();
            const identityCount = await db.accountIdentity.count();
            const accountCount = await db.account.count();
            const app = createTestApp();
            registerKeyChallengeAuthRoute(app);
            await app.ready();
            try {
                const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: {} });
                expect(issued.statusCode, issued.body).toBe(200);
                const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
                const signature = tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
                    proofSuite: "ed25519", purpose: "account", credentialKind: "account", locator: signing.publicKey, challenge,
                }), signing.secretKey);
                const payload = {
                    publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)),
                    challengeId: challenge.challengeId,
                    proofSuite: "ed25519",
                    signature: privacyKit.encodeBase64(new Uint8Array(signature)),
                    contentPublicKey: privacyKit.encodeBase64(new Uint8Array(content.publicKey)),
                    contentPublicKeySig: privacyKit.encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: new Uint8Array(signing.secretKey),
                        contentPublicKey: new Uint8Array(content.publicKey),
                    })),
                    admission: { kind: "team_invitation", token: invitationToken },
                };
                if (failure === "credential") {
                    // Inject at the persistent DB boundary after membership writes. The
                    // real credential owner must reject this now-inactive fresh Account.
                    await db.$executeRawUnsafe(`CREATE TRIGGER reject_fresh_invitation_credential
                        AFTER INSERT ON "TeamMembership"
                        BEGIN UPDATE "Account" SET "status" = 'disabled' WHERE "id" = NEW."accountId"; END`);
                }
                const response = await app.inject({ method: "POST", url: "/v1/auth", payload });
                expect(response.statusCode, response.body).toBe(403);
                expect(response.json()).not.toHaveProperty("token");
                await expect(db.account.findUnique({ where: { publicKey: publicKeyHex } })).resolves.toBeNull();
                await expect(db.account.count()).resolves.toBe(accountCount);
                await expect(db.accountEmail.count()).resolves.toBe(mailboxCount);
                await expect(db.accountIdentity.count()).resolves.toBe(identityCount);
                await expect(db.teamMembership.count({ where: { teamId: team.id } })).resolves.toBe(0);
                await expect(db.teamInvitation.findUnique({ where: { id: invitation.id } }))
                    .resolves.toMatchObject({ acceptedAt: null, acceptedByAccountId: null });
                await expect(db.keyChallengeV2.findUnique({ where: { id: challenge.challengeId } }))
                    .resolves.toMatchObject({ consumedAt: null });

                if (failure === "credential") {
                    await db.$executeRawUnsafe('DROP TRIGGER "reject_fresh_invitation_credential"');
                    const retried = await app.inject({ method: "POST", url: "/v1/auth", payload });
                    expect(retried.statusCode, retried.body).toBe(200);
                    const account = await db.account.findUniqueOrThrow({ where: { publicKey: publicKeyHex } });
                    expect(account.contentPublicKey).toEqual(new Uint8Array(content.publicKey));
                    await expect(auth.verifyToken(retried.json().token)).resolves.toMatchObject({
                        userId: account.id, authTokenKind: "account", authority: "present_user",
                    });
                    await expect(db.accountEmail.findFirst({ where: { accountId: account.id } }))
                        .resolves.toMatchObject({ normalizedEmail: "key-admission@example.test" });
                    await expect(db.teamMembership.count({ where: { teamId: team.id } })).resolves.toBe(1);
                    await expect(db.teamInvitation.findUnique({ where: { id: invitation.id } }))
                        .resolves.toMatchObject({ acceptedByAccountId: account.id });
                    await expect(db.keyChallengeV2.findUnique({ where: { id: challenge.challengeId } }))
                        .resolves.toMatchObject({ consumedAt: expect.any(Date) });
                    const replay = await app.inject({ method: "POST", url: "/v1/auth", payload });
                    expect(replay.statusCode, replay.body).toBe(401);
                    await expect(db.teamMembership.count({ where: { teamId: team.id } })).resolves.toBe(1);
                }
            } finally {
                if (failure === "credential") {
                    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS "reject_fresh_invitation_credential"');
                }
                await app.close();
            }
        },
    );
});
