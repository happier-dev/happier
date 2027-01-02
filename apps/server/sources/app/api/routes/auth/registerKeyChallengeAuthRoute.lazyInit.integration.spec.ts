import { createMtlsAccountEnrollmentContinuationV1, KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM, KeyChallengeV2IssueResponseSchema, type KeyChallengeV2IssueRequest, type KeyChallengeV2IssueResponse } from "@happier-dev/protocol/auth/keyChallenge";
import { createExternalOAuthFinalizeContinuationV1 } from "@happier-dev/protocol/auth/externalOAuth";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import crypto from "node:crypto";
import {
    signAccountContentKeyBindingV1,
} from "@happier-dev/protocol";

import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createHomeKeySignIn, signHomeKeyChallenge } from "@/testkit/homeKeySignIn";
import { createInferredTailscaleAddress } from "@/testkit/inferredTailscaleAddress";
import { registerKeyChallengeAuthRoute } from "./registerKeyChallengeAuthRoute";
import { registerAuthPingRoute } from "./registerAuthPingRoute";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { registerHomeSettingsRoutes } from "../home/homeSettingsRoutes";
import { homeDomainActionPathForMethod } from "../actions/homeDomainActionRoute";
import { createDisabledAuthEmailDelivery } from "@/app/auth/email/authEmailAdapters";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { digestTeamInvitationToken, mintTeamInvitationToken } from "@/app/teams/invitations/token";

vi.mock("@/utils/logging/log", () => ({ log: vi.fn() }));

function ownedBytes(
    bytes: Uint8Array,
): Uint8Array<ArrayBuffer> {
    const copy =
        new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy;
}

function createTestApp({ trustProxy = false } = {}) {
    const app = Fastify({ logger: false, trustProxy });
    // The production API admission: native Zod request parsing and admitted response encoding.
    enableSchemaValidation(app);
    return app.withTypeProvider<ZodTypeProvider>() as any;
}

function createContentKeyBinding(
    signingSecretKey: Uint8Array,
    contentPublicKey: Uint8Array,
): Uint8Array {
    return signAccountContentKeyBindingV1({
        accountSigningSecretKey: signingSecretKey,
        contentPublicKey: contentPublicKey,
    });
}

function createKeyChallengeV2LoginPayload({ challenge, ...params }: Parameters<typeof signHomeKeyChallenge>[1] & Readonly<{
    challenge: KeyChallengeV2IssueResponse;
}>) {
    return signHomeKeyChallenge(challenge, params);
}

describe("registerKeyChallengeAuthRoute (lazy auth init) (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-key-challenge-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            // The process keeps the first identity it reads, so every case shares this one.
            env: { HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a" },
        });
    }, 120_000);

    afterEach(() => {
        vi.useRealTimers();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("initializes the auth module on demand so /v1/auth succeeds without server bootstrap", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const kp = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing: kp })),
                contentPublicKey: privacyKit.encodeBase64(ownedBytes(contentKey.publicKey)),
                contentPublicKeySig: privacyKit.encodeBase64(ownedBytes(createContentKeyBinding(kp.secretKey, contentKey.publicKey))),
            },
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            success: true,
            token: expect.any(String),
        });

        await app.close();
        harness.resetEnv();
    });

    it("accepts browser key-challenge signups that include content encryption keys", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();

        const contentSignature = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey: contentKey.publicKey,
        });

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing })),
                contentPublicKey: privacyKit.encodeBase64(new Uint8Array(contentKey.publicKey)),
                contentPublicKeySig: privacyKit.encodeBase64(new Uint8Array(contentSignature)),
            },
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            success: true,
            token: expect.any(String),
        });

        await app.close();
        harness.resetEnv();
    });

    it("does not consume a Team invitation or create an Account when Teams is unavailable", async () => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_BUILD_FEATURES_DENY: "",
        });
        const owner = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
        const team = await db.team.create({
            data: { name: "Disabled Teams key challenge", admissionMode: "invite_only" },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner" },
        });
        const invitationToken = mintTeamInvitationToken();
        const invitation = await db.teamInvitation.create({
            data: {
                teamId: team.id,
                tokenHash: Buffer.from(digestTeamInvitationToken(invitationToken)),
                role: "member",
                historyAccess: "from_membership",
                createdByAccountId: owner.id,
                expiresAt: new Date(Date.now() + 60_000),
            },
        });

        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_BUILD_FEATURES_DENY: "teams",
        });

        const signing = tweetnacl.sign.keyPair();
        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing })),
                admission: { kind: "team_invitation", token: invitationToken },
            },
        });

        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: "signup-disabled" });
        expect(await db.account.findUnique({
            where: { publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)) },
        })).toBeNull();
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
        await expect(db.teamInvitation.findUniqueOrThrow({
            where: { id: invitation.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });

        await app.close();
        harness.resetEnv();
    });

    it.each([
        { answer: "joined a Team without paid seats", paidSeats: 0, admitted: true },
        { answer: "waits for approval of a paid seat", paidSeats: 1, admitted: false },
    ])("names the Team only to a fresh invited Account that joined it: $answer", async ({ paidSeats, admitted }) => {
        harness.resetEnv({
            HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__CONFIG: "cloud",
            POLAR_ACCESS_TOKEN: "test-token",
        });
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Paid key Team", admissionMode: "invite_only", paidSeats } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const invitationToken = mintTeamInvitationToken();
        const invitation = await db.teamInvitation.create({ data: {
            teamId: team.id, tokenHash: Buffer.from(digestTeamInvitationToken(invitationToken)), role: "member",
            historyAccess: "from_membership", createdByAccountId: owner.id, expiresAt: new Date(Date.now() + 60_000),
        } });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            const contentKey = tweetnacl.box.keyPair();
            const response = await app.inject({ method: "POST", url: "/v1/auth", payload: {
                ...(await createHomeKeySignIn(app, { signing })),
                contentPublicKey: privacyKit.encodeBase64(ownedBytes(contentKey.publicKey)),
                contentPublicKeySig: privacyKit.encodeBase64(ownedBytes(signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey, contentPublicKey: contentKey.publicKey,
                }))),
                admission: { kind: "team_invitation", token: invitationToken },
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ success: true, token: expect.any(String), teamId: admitted ? team.id : null });
            const account = await db.account.findUniqueOrThrow({
                where: { publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)) },
            });
            expect(await db.teamMembership.count({ where: { teamId: team.id, accountId: account.id } })).toBe(admitted ? 1 : 0);
            expect(await db.teamSeatRequest.count({ where: {
                teamId: team.id, accountId: account.id, invitationId: invitation.id, status: "pending_approval",
            } })).toBe(admitted ? 0 : 1);
        } finally {
            await app.close();
            harness.resetEnv();
        }
    });

    it("creates no encrypted Account without its content key and refuses an existing one that lacks it without touching updatedAt", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const kp = tweetnacl.sign.keyPair();
        const publicKeyB64 = privacyKit.encodeBase64(new Uint8Array(kp.publicKey));
        const publicKeyHex = privacyKit.encodeHex(new Uint8Array(kp.publicKey));


        const res1 = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing: kp })),
            },
        });
        expect(res1.statusCode).toBe(400);
        expect(res1.json()).toEqual({ error: "content_public_key_required" });
        expect(await db.account.findUnique({ where: { publicKey: publicKeyHex } })).toBeNull();

        const existing = await db.account.create({
            data: { publicKey: publicKeyHex, encryptionMode: "e2ee" },
            select: { updatedAt: true },
        });

        await new Promise((resolve) => setTimeout(resolve, 25));

        const res2 = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing: kp })),
            },
        });

        expect(res2.statusCode).toBe(401);
        expect(res2.json()).toEqual({
            error: "Invalid token",
        });

        const afterSecond = await db.account.findUnique({
            where: { publicKey: publicKeyHex },
            select: { updatedAt: true },
        });
        expect(afterSecond?.updatedAt).toBeInstanceOf(Date);
        expect(afterSecond!.updatedAt.getTime()).toBe(existing.updatedAt.getTime());

        await app.close();
        harness.resetEnv();
    });

    it("rejects a different signed content key for an existing account without mutating it", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const originalContentKey = tweetnacl.box.keyPair();
        const replacementContentKey = tweetnacl.box.keyPair();
        const publicKeyHex = privacyKit.encodeHex(new Uint8Array(signing.publicKey));

        const originalSignature = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey: originalContentKey.publicKey,
        });
        const account = await db.account.create({
            data: {
                publicKey: publicKeyHex,
                contentPublicKey: new Uint8Array(originalContentKey.publicKey),
                contentPublicKeySig: new Uint8Array(originalSignature),
            },
            select: { id: true, updatedAt: true },
        });


        const replacementSignature = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey: replacementContentKey.publicKey,
        });
        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing })),
                contentPublicKey: privacyKit.encodeBase64(new Uint8Array(replacementContentKey.publicKey)),
                contentPublicKeySig: privacyKit.encodeBase64(new Uint8Array(replacementSignature)),
            },
        });

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: "content_public_key_mismatch" });
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                contentPublicKey: true,
                contentPublicKeySig: true,
                updatedAt: true,
            },
        })).resolves.toEqual({
            contentPublicKey: new Uint8Array(originalContentKey.publicKey),
            contentPublicKeySig: new Uint8Array(originalSignature),
            updatedAt: account.updatedAt,
        });

        await app.close();
        harness.resetEnv();
    });

    it("signs a Plain Account in without adopting the content key an older client also sends", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
                encryptionMode: "plain",
                contentPublicKey: new Uint8Array(contentKey.publicKey),
                contentPublicKeySig: null,
            },
            select: { id: true },
        });

        const contentSignature = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey: contentKey.publicKey,
        });

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing })),
                contentPublicKey: privacyKit.encodeBase64(new Uint8Array(contentKey.publicKey)),
                contentPublicKeySig: privacyKit.encodeBase64(new Uint8Array(contentSignature)),
            },
        });

        expect(response.statusCode).toBe(200);
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { contentPublicKey: true, contentPublicKeySig: true },
        })).resolves.toEqual({
            contentPublicKey: new Uint8Array(contentKey.publicKey),
            contentPublicKeySig: null,
        });

        await app.close();
        harness.resetEnv();
    });

    it("repairs only the ordinary verified key challenge for an E2EE account missing both content-key fields", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(
            signing.secretKey,
            contentKey.publicKey,
        );
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
                encryptionMode: "e2ee",
                contentPublicKey: null,
                contentPublicKeySig: null,
            },
            select: { id: true },
        });

        const accountBoundResponse = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: await createHomeKeySignIn(app, {
                signing,
                contentPublicKey: contentKey.publicKey,
                contentPublicKeySig,
                expectedAccountId: account.id,
            }),
        });
        expect(accountBoundResponse.statusCode).toBe(401);
        expect(accountBoundResponse.json()).toEqual({
            error: "Invalid token",
        });
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        })).resolves.toEqual({
            contentPublicKey: null,
            contentPublicKeySig: null,
        });

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing })),
                contentPublicKey: privacyKit.encodeBase64(
                    ownedBytes(contentKey.publicKey),
                ),
                contentPublicKeySig: privacyKit.encodeBase64(
                    ownedBytes(contentPublicKeySig),
                ),
            },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            success: true,
            token: expect.any(String),
        });
        const repaired = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        expect(repaired.contentPublicKey).toEqual(
            new Uint8Array(contentKey.publicKey),
        );
        expect(repaired.contentPublicKeySig).toEqual(
            new Uint8Array(contentPublicKeySig),
        );
        const currentness = deriveAccountEncryptionCurrentnessFromRow(repaired);
        expect(currentness.status).toBe("ready");
        if (currentness.status !== "ready") {
            throw new Error("Expected repaired Account encryption currentness");
        }
        expect(currentness.currentness.encryptionMode).toBe("e2ee");

        await app.close();
        harness.resetEnv();
    });

    it("rejects inconsistent persisted E2EE bindings before ordinary or Account-bound token issuance", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(
            signing.secretKey,
            contentKey.publicKey,
        );
        const account = await db.account.create({
            data: {
                publicKey:
                    privacyKit.encodeHex(
                        ownedBytes(signing.publicKey),
                    ),
                encryptionMode: "e2ee",
                contentPublicKey:
                    new Uint8Array(contentKey.publicKey),
                contentPublicKeySig: null,
            },
            select: {
                id: true,
                updatedAt: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        const ordinaryPayload = {
            ...(await createHomeKeySignIn(app, { signing })),
            contentPublicKey:
                privacyKit.encodeBase64(
                    ownedBytes(
                        contentKey.publicKey,
                    ),
                ),
            contentPublicKeySig:
                privacyKit.encodeBase64(
                    ownedBytes(
                        contentPublicKeySig,
                    ),
                ),
        };
        const createToken =
            vi.spyOn(auth, "createToken");

        for (const payload of [
            ordinaryPayload,
            await createHomeKeySignIn(app, {
                signing,
                contentPublicKey:
                    contentKey.publicKey,
                contentPublicKeySig,
                expectedAccountId: account.id,
            }),
        ]) {
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth",
                payload,
            });
            expect(response.statusCode).toBe(401);
            expect(response.json()).toEqual({
                error: "Invalid token",
            });
        }
        expect(createToken).not.toHaveBeenCalled();
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                updatedAt: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        })).resolves.toEqual({
            updatedAt: account.updatedAt,
            contentPublicKey:
                account.contentPublicKey,
            contentPublicKeySig: null,
        });

        createToken.mockRestore();
        await app.close();
        harness.resetEnv();
    });

    it("does not mutate an existing exact signed content-key binding", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();

        const contentSignature = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey: contentKey.publicKey,
        });
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(
                    new Uint8Array(signing.publicKey),
                ),
                contentPublicKey:
                    new Uint8Array(contentKey.publicKey),
                contentPublicKeySig:
                    new Uint8Array(contentSignature),
            },
            select: { id: true },
        });

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...(await createHomeKeySignIn(app, { signing })),
                contentPublicKey: privacyKit.encodeBase64(
                    new Uint8Array(contentKey.publicKey),
                ),
                contentPublicKeySig: privacyKit.encodeBase64(
                    new Uint8Array(contentSignature),
                ),
            },
        });

        expect(response.statusCode).toBe(200);
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        })).resolves.toEqual({
            contentPublicKey:
                new Uint8Array(contentKey.publicKey),
            contentPublicKeySig:
                new Uint8Array(contentSignature),
        });

        await app.close();
        harness.resetEnv();
    });

    it("never provisions an Account from an Account-bound login request", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(
            signing.secretKey,
            contentKey.publicKey,
        );
        const publicKeyHex = privacyKit.encodeHex(
            ownedBytes(signing.publicKey),
        );

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: await createHomeKeySignIn(app, {
                signing,
                contentPublicKey: contentKey.publicKey,
                contentPublicKeySig,
                expectedAccountId: "uncommitted-account-id",
            }),
        });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ error: "Invalid signature" });
        await expect(db.account.findUnique({
            where: { publicKey: publicKeyHex },
        })).resolves.toBeNull();

        await app.close();
        harness.resetEnv();
    });

    it("logs into only the exact committed E2EE Account without changing its keys or mode", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(
            signing.secretKey,
            contentKey.publicKey,
        );
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(
                    ownedBytes(signing.publicKey),
                ),
                encryptionMode: "e2ee",
                contentPublicKey:
                    new Uint8Array(contentKey.publicKey),
                contentPublicKeySig:
                    new Uint8Array(contentPublicKeySig),
            },
            select: {
                id: true,
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        const payload = await createHomeKeySignIn(app, {
            signing,
            contentPublicKey: contentKey.publicKey,
            contentPublicKeySig,
            expectedAccountId: account.id,
        });

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload,
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            success: true,
            token: expect.any(String),
        });
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        })).resolves.toEqual({
            publicKey: account.publicKey,
            encryptionMode: account.encryptionMode,
            contentPublicKey: account.contentPublicKey,
            contentPublicKeySig: account.contentPublicKeySig,
        });

        await app.close();
        harness.resetEnv();
    });

    it("discloses inactive status only after complete Account-bound key proof", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(signing.secretKey, contentKey.publicKey);
        const account = await db.account.create({ data: {
            publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
            encryptionMode: "e2ee", status: "suspended",
            contentPublicKey: new Uint8Array(contentKey.publicKey),
            contentPublicKeySig: new Uint8Array(contentPublicKeySig),
        } });
        const payload = await createHomeKeySignIn(app, {
            signing, contentPublicKey: contentKey.publicKey, contentPublicKeySig, expectedAccountId: account.id,
        });
        const badProof = await app.inject({ method: "POST", url: "/v1/auth", payload: {
            ...payload, signature: privacyKit.encodeBase64(new Uint8Array(64)),
        } });
        expect(badProof.statusCode).toBe(401);
        expect(badProof.json().error).not.toBe("account-disabled");
        const response = await app.inject({ method: "POST", url: "/v1/auth", payload });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({ error: "account-disabled" });
        await app.close();
    });

    it("reports the typed Account-bound eligibility refusal without issuing a token or changing Account bindings", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(
            signing.secretKey,
            contentKey.publicKey,
        );
        const account = await db.account.create({
            data: {
                publicKey:
                    privacyKit.encodeHex(
                        ownedBytes(signing.publicKey),
                    ),
                encryptionMode: "e2ee",
                contentPublicKey:
                    new Uint8Array(contentKey.publicKey),
                contentPublicKeySig:
                    new Uint8Array(contentPublicKeySig),
            },
            select: {
                id: true,
                updatedAt: true,
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        const createToken =
            vi.spyOn(auth, "createToken");
        const accountCountBeforeRequest =
            await db.account.count();

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: await createHomeKeySignIn(app, {
                signing,
                contentPublicKey: contentKey.publicKey,
                contentPublicKeySig,
                expectedAccountId: account.id,
            }),
        });

        // The incumbent arm reports the enforcement owner's verdict exactly as
        // the keyless arm does: only an unvalidatable Account (401) is flattened
        // into the neutral message, so a retryable or provider-required refusal
        // is not mistaken for an invalid credential.
        expect(response.statusCode).toBe(403);
        expect(response.json()).toMatchObject({
            error: "provider-required",
            provider: "github",
        });
        expect(createToken).not.toHaveBeenCalled();
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                updatedAt: true,
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        })).resolves.toEqual({
            updatedAt: account.updatedAt,
            publicKey: account.publicKey,
            encryptionMode: account.encryptionMode,
            contentPublicKey: account.contentPublicKey,
            contentPublicKeySig:
                account.contentPublicKeySig,
        });
        await expect(db.account.count()).resolves.toBe(
            accountCountBeforeRequest,
        );
        await expect(db.accountIdentity.count({
            where: { accountId: account.id },
        })).resolves.toBe(0);

        createToken.mockRestore();
        await app.close();
        harness.resetEnv();
    });

    it("fails Account-bound login generically for wrong Account, key, or content binding with zero mutation", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(
            signing.secretKey,
            contentKey.publicKey,
        );
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(
                    ownedBytes(signing.publicKey),
                ),
                encryptionMode: "e2ee",
                contentPublicKey:
                    new Uint8Array(contentKey.publicKey),
                contentPublicKeySig:
                    new Uint8Array(contentPublicKeySig),
            },
            select: {
                id: true,
                updatedAt: true,
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        const replacementContentKey = tweetnacl.box.keyPair();
        const replacementContentPublicKeySig =
            createContentKeyBinding(
                signing.secretKey,
                replacementContentKey.publicKey,
            );
        const wrongSigning = tweetnacl.sign.keyPair();
        const wrongSigningContentKey = tweetnacl.box.keyPair();
        const wrongSigningContentPublicKeySig =
            createContentKeyBinding(
                wrongSigning.secretKey,
                wrongSigningContentKey.publicKey,
            );
        // A wrong Account or signing key gets the answer of a failed proof. Only the proven key learns that the content key is wrong.
        const requests = [
            await createHomeKeySignIn(app, {
                signing,
                contentPublicKey: contentKey.publicKey,
                contentPublicKeySig,
                expectedAccountId: `${account.id}-wrong`,
            }),
            await createHomeKeySignIn(app, {
                signing,
                contentPublicKey: replacementContentKey.publicKey,
                contentPublicKeySig:
                    replacementContentPublicKeySig,
                expectedAccountId: account.id,
            }),
            await createHomeKeySignIn(app, {
                signing: wrongSigning,
                contentPublicKey:
                    wrongSigningContentKey.publicKey,
                contentPublicKeySig:
                    wrongSigningContentPublicKeySig,
                expectedAccountId: account.id,
            }),
            {
                ...await createHomeKeySignIn(app, {
                    signing,
                    contentPublicKey: contentKey.publicKey,
                    contentPublicKeySig,
                    expectedAccountId: account.id,
                }),
                contentPublicKey: undefined,
                contentPublicKeySig: undefined,
            },
        ];

        for (const [index, payload] of requests.entries()) {
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth",
                payload,
            });
            expect(response.statusCode).toBe(401);
            expect(response.json()).toEqual({
                error: index === 0 || index === 2 ? "Invalid signature" : "Invalid token",
            });
        }

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                updatedAt: true,
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        })).resolves.toEqual({
            updatedAt: account.updatedAt,
            publicKey: account.publicKey,
            encryptionMode: "e2ee",
            contentPublicKey: account.contentPublicKey,
            contentPublicKeySig: account.contentPublicKeySig,
        });
        await expect(db.account.findUnique({
            where: {
                publicKey:
                    privacyKit.encodeHex(
                        ownedBytes(
                            wrongSigning.publicKey,
                        ),
                    ),
            },
        })).resolves.toBeNull();

        await app.close();
        harness.resetEnv();
    });

    it("lets a Plain Account in by its key alone, and nobody else", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        const signing = tweetnacl.sign.keyPair();
        const other = tweetnacl.sign.keyPair();
        const contentKey = tweetnacl.box.keyPair();
        const account = await db.account.create({
            data: { publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)), encryptionMode: "plain" },
        });
        const redeem = async (key: typeof signing) => await app.inject({ method: "POST", url: "/v1/auth",
            payload: await createHomeKeySignIn(app, {
                signing: key, contentPublicKey: contentKey.publicKey,
                contentPublicKeySig: createContentKeyBinding(key.secretKey, contentKey.publicKey),
                expectedAccountId: account.id,
            }) });

        const own = await redeem(signing);
        expect(own.statusCode).toBe(200);
        await expect(auth.verifyTokenForRoute(own.json().token)).resolves.toMatchObject({ userId: account.id, authTokenKind: "account" });
        expect((await redeem(other)).statusCode).toBe(401);
        await expect(db.account.findUniqueOrThrow({ where: { id: account.id } })).resolves.toMatchObject({
            encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null,
        });

        await app.close();
        harness.resetEnv();
    });

    it("names no address in the challenge of a Home without one, and takes nothing from Host", async () => {
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "" });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const headers = { host: "attacker.example.test" };
            const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", headers, payload: {} });
            expect(issued.statusCode, issued.body).toBe(200);
            const challenge = issued.json() as KeyChallengeV2IssueResponse;
            expect(challenge.audience).toEqual({ origin: null, serverIdentityId: "srv_challenge_a" });

            const signing = tweetnacl.sign.keyPair();
            const contentKey = tweetnacl.box.keyPair();
            const payload = createKeyChallengeV2LoginPayload({ challenge, signing, contentPublicKey: contentKey.publicKey,
                contentPublicKeySig: createContentKeyBinding(signing.secretKey, contentKey.publicKey) });
            const first = await app.inject({ method: "POST", url: "/v1/auth", headers, payload });
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toEqual({ success: true, token: expect.any(String) });
            const replay = await app.inject({ method: "POST", url: "/v1/auth", headers, payload });
            expect(replay.statusCode).toBe(401);
        } finally {
            await app.close();
            harness.resetEnv();
        }
    });

    it("issues no Account directory challenge on a Home without an address", async () => {
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "" });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/auth/account-directory/challenge", payload: {} });
            expect(response.statusCode).toBe(503);
            expect(response.json()).toEqual({ error: "key_challenge_v2_unavailable" });
        } finally {
            await app.close();
            harness.resetEnv();
        }
    });

    it.each([
        { name: "a Home with an address refuses a proof signed for no address",
            issuedAt: "https://server-a.example.test", signedFor: null },
        { name: "a Home without an address refuses a proof signed for an address",
            issuedAt: "", signedFor: "https://server-a.example.test" },
    ])("$name", async ({ issuedAt, signedFor }) => {
        // A dishonest Home passes on this Home's own challenge and changes only the address in it.
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: issuedAt });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            await db.account.create({ data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)), encryptionMode: "plain",
            } });
            const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: {} });
            expect(issued.statusCode, issued.body).toBe(200);
            const challenge = issued.json() as KeyChallengeV2IssueResponse;
            const response = await app.inject({ method: "POST", url: "/v1/auth", payload: createKeyChallengeV2LoginPayload({
                challenge: { ...challenge, audience: { ...challenge.audience, origin: signedFor } }, signing,
            }) });
            expect(response.statusCode, response.body).toBe(401);
            expect(response.json()).toEqual({ error: "Invalid signature" });
            // The same challenge with its own address still signs the person in: only the address was wrong.
            const honest = await app.inject({ method: "POST", url: "/v1/auth",
                payload: createKeyChallengeV2LoginPayload({ challenge, signing }) });
            expect(honest.statusCode, honest.body).toBe(200);
        } finally {
            await app.close();
            harness.resetEnv();
        }
    });

    it("keeps key sign-in working while an inferred Tailscale address appears, changes and goes away", async () => {
        const tailscale = await createInferredTailscaleAddress();
        harness.resetEnv({ ...tailscale.env, HAPPIER_PUBLIC_SERVER_URL: "" });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            await db.account.create({ data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)), encryptionMode: "plain",
            } });
            const first = "https://first.tailnet.ts.net";
            const second = "https://second.tailnet.ts.net";
            // Each sign-in is issued under one inferred address and redeemed under the next.
            for (const [issuedUnder, redeemedUnder] of [[null, first], [first, first], [first, second], [second, null]] as const) {
                await tailscale.infer(issuedUnder);
                const issued = await app.inject({
                    method: "POST", url: "/v1/auth/challenge", payload: {},
                    ...(issuedUnder ? { query: { [KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM]: new URL(issuedUnder).origin } } : {}),
                });
                expect(issued.statusCode, issued.body).toBe(200);
                const challenge = issued.json() as KeyChallengeV2IssueResponse;
                expect(challenge.audience.origin).toBeNull();
                await tailscale.infer(redeemedUnder);
                const response = await app.inject({ method: "POST", url: "/v1/auth",
                    payload: createKeyChallengeV2LoginPayload({ challenge, signing }) });
                expect(response.statusCode, response.body).toBe(200);
            }
        } finally {
            await app.close();
            harness.resetEnv();
            await tailscale.close();
        }
    });

    it("refuses a proof relayed from a Home where the same key has another Account", async () => {
        // The person's client knows no Home identity here, only the Account it expects.
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "" });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            const { id } = await db.account.create({ data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)), encryptionMode: "plain",
            } });
            const issue = async (expectedAccountId: string) => {
                const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: { expectedAccountId } });
                expect(issued.statusCode, issued.body).toBe(200);
                return issued.json() as KeyChallengeV2IssueResponse;
            };
            const redeem = async (payload: object) => (await app.inject({ method: "POST", url: "/v1/auth", payload })).statusCode;
            const elsewhere = "account-on-the-relaying-home";
            const signForElsewhere = async () => createKeyChallengeV2LoginPayload({
                challenge: await issue(id), signing, expectedAccountId: elsewhere, requireExistingAccount: true,
            });
            expect(await redeem(await signForElsewhere())).toBe(401);
            expect(await redeem({ ...await signForElsewhere(), expectedAccountId: id })).toBe(401);
            expect(await redeem(createKeyChallengeV2LoginPayload({
                challenge: await issue(elsewhere), signing, expectedAccountId: elsewhere, requireExistingAccount: true,
            }))).toBe(401);
            expect(await redeem(createKeyChallengeV2LoginPayload({
                challenge: await issue(id), signing, expectedAccountId: id, requireExistingAccount: true,
            }))).toBe(200);
        } finally {
            await app.close();
            harness.resetEnv();
        }
    });

    it("keeps existing tokens and requires a fresh key challenge when Reach saves the first sign-in address", async () => {
        harness.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined });
        const app = createTestApp();
        enableAuthentication(app);
        registerAuthPingRoute(app);
        registerKeyChallengeAuthRoute(app);
        registerHomeSettingsRoutes(app, { authEmailDelivery: createDisabledAuthEmailDelivery() });
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            await db.account.create({ data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)), encryptionMode: "plain", homeRole: "owner",
            } });
            const redeem = (payload: object) => app.inject({ method: "POST", url: "/v1/auth", payload });
            const signedIn = await redeem(await createHomeKeySignIn(app, { signing }));
            expect(signedIn.statusCode).toBe(200);
            const headers = { authorization: `Bearer ${signedIn.json().token}` };
            const ping = () => app.inject({ method: "GET", url: "/v1/auth/ping", headers });
            expect((await ping()).statusCode).toBe(200);
            const open = await createHomeKeySignIn(app, { signing });

            const address = "https://server-a.example.test";
            const saved = await app.inject({
                method: "POST", url: homeDomainActionPathForMethod("home.settings.set", "POST"), headers,
                payload: { expectedRevision: 0, values: { HAPPIER_PUBLIC_SERVER_URL: address } },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            expect((await ping()).statusCode).toBe(200);
            expect((await redeem(open)).statusCode).toBe(401);

            const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: {} });
            expect(issued.statusCode, issued.body).toBe(200);
            const challenge = issued.json() as KeyChallengeV2IssueResponse;
            expect(challenge.audience.origin).toBe(address);
            expect((await redeem(signHomeKeyChallenge(challenge, { signing }))).statusCode).toBe(200);
        } finally {
            await app.close();
            await db.homeSettings.deleteMany({});
            harness.resetEnv();
        }
    });

    it.each([
        { name: "public origin requested through a proxy", host: "127.0.0.1:8080", requested: ["https://home.example.test"], purpose: "account", publicAudience: true },
        { name: "legacy client on public ingress", host: "home.example.test", requested: [], purpose: "account", publicAudience: false },
        { name: "legacy client on loopback", host: "127.0.0.1:8080", requested: [], purpose: "account", publicAudience: false },
        { name: "foreign origin requested", host: "home.example.test", requested: ["https://other.example.test"], purpose: "account", publicAudience: false },
        { name: "LAN origin requested", host: "192.168.1.5:8080", requested: ["http://192.168.1.5:8080"], purpose: "account", publicAudience: false },
        { name: "malformed origin requested", host: "home.example.test", requested: ["https://home.example.test/install"], purpose: "account", publicAudience: false },
        { name: "repeated origin requested", host: "home.example.test", requested: ["https://home.example.test", "https://home.example.test"], purpose: "account", publicAudience: false },
        { name: "Directory challenge", host: "home.example.test", requested: ["https://home.example.test"], purpose: "account_directory", publicAudience: false },
    ] as const)("issues an address-bound challenge for $name", async ({ host, requested, purpose, publicAudience }) => {
        const canonical = "http://127.0.0.1:8080";
        const publicAddress = "https://home.example.test";
        harness.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: canonical, HAPPIER_PUBLIC_SERVER_URL: undefined });
        const app = createTestApp({ trustProxy: true });
        enableAuthentication(app);
        registerKeyChallengeAuthRoute(app);
        registerHomeSettingsRoutes(app, { authEmailDelivery: createDisabledAuthEmailDelivery() });
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            await db.account.create({ data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)), encryptionMode: "plain", homeRole: "owner",
            } });
            const ownerLogin = await app.inject({
                method: "POST", url: "/v1/auth", payload: await createHomeKeySignIn(app, { signing }),
            });
            expect(ownerLogin.statusCode).toBe(200);
            const saveAddress = (expectedRevision: number, address: string | null) => app.inject({
                method: "POST", url: homeDomainActionPathForMethod("home.settings.set", "POST"),
                headers: { authorization: `Bearer ${ownerLogin.json().token}` },
                payload: { expectedRevision, values: { HAPPIER_PUBLIC_SERVER_URL: address } },
            });
            expect((await saveAddress(0, publicAddress)).statusCode).toBe(200);

            const path = purpose === "account_directory" ? "/v1/auth/account-directory" : "/v1/auth";
            const headers = { host, "x-forwarded-host": "home.example.test", forwarded: "host=home.example.test" };
            const issue = async (payload: KeyChallengeV2IssueRequest = {}) => {
                const query = new URLSearchParams();
                for (const origin of requested) query.append(KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM, origin);
                const suffix = query.size ? `?${query}` : "";
                const response = await app.inject({ method: "POST", url: `${path}/challenge${suffix}`, headers, payload });
                expect(response.statusCode).toBe(200);
                return KeyChallengeV2IssueResponseSchema.parse(response.json());
            };
            const redeem = async (challenge: KeyChallengeV2IssueResponse) => app.inject({
                method: "POST", url: path, headers, payload: signHomeKeyChallenge(challenge, { signing, purpose }),
            });

            const challenge = await issue();
            expect(challenge.audience.origin).toBe(publicAudience ? publicAddress : canonical);
            expect((await redeem(challenge)).statusCode).toBe(200);

            if (purpose === "account" && host === "home.example.test" && requested.length === 0) {
                for (const continuation of [
                    createMtlsAccountEnrollmentContinuationV1("pending-directory"),
                    createExternalOAuthFinalizeContinuationV1({ providerId: "example", pending: "pending-directory" }),
                ]) {
                    expect((await issue({ continuation })).audience.origin).toBe(canonical);
                }
            }

            if (publicAudience) {
                const beforeChange = await issue();
                expect((await saveAddress(1, "https://new.example.test")).statusCode).toBe(200);
                expect((await redeem(beforeChange)).statusCode).toBe(401);

                expect((await saveAddress(2, publicAddress)).statusCode).toBe(200);
                const beforeRemoval = await issue();
                expect((await saveAddress(3, null)).statusCode).toBe(200);
                expect((await redeem(beforeRemoval)).statusCode).toBe(401);
                expect((await redeem(await issue())).statusCode).toBe(200);
            }
        } finally {
            await app.close();
            await db.homeSettings.deleteMany({});
            harness.resetEnv();
        }
    });

    it("issues a canonical origin-bound challenge and rejects its same-server replay", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
                encryptionMode: "plain",
            },
        });
        const issued = await app.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(issued.statusCode).toBe(200);
        const challenge = issued.json() as KeyChallengeV2IssueResponse;
        expect(challenge).toMatchObject({
            challengeId: expect.any(String),
            nonce: expect.any(String),
            issuedAt: expect.any(String),
            expiresAt: expect.any(String),
            audience: {
                origin: "https://server-a.example.test",
                serverIdentityId: "srv_challenge_a",
            },
        });
        const payload = createKeyChallengeV2LoginPayload({
            challenge,
            signing,
        });

        const first = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload,
        });
        const replay = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload,
        });

        expect(first.statusCode).toBe(200);
        expect(replay.statusCode).toBe(401);

        await app.close();
        harness.resetEnv();
    });

    it("binds the v2 existing-Account constraint and refuses an unknown signing identity as account-not-found without side effects", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const publicKey = privacyKit.encodeHex(ownedBytes(signing.publicKey));
        const writeCountsBefore = await Promise.all([
            db.account.count(),
            db.accountIdentity.count(),
            db.accountEmail.count(),
            db.accountPasswordCredential.count(),
            db.accountApiToken.count(),
            db.session.count(),
            db.teamMembership.count(),
        ]);
        const issued = await app.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(issued.statusCode).toBe(200);
        const challenge = issued.json() as KeyChallengeV2IssueResponse;
        const unsignedConstraintResponse = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...createKeyChallengeV2LoginPayload({ challenge, signing }),
                requireExistingAccount: true,
            },
        });
        expect(unsignedConstraintResponse.statusCode).toBe(401);
        expect(unsignedConstraintResponse.json()).toEqual({ error: "Invalid signature" });
        const constrainedPayload = createKeyChallengeV2LoginPayload({
            challenge,
            signing,
            requireExistingAccount: true,
        });

        const malformedContentBindingResponse = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                ...constrainedPayload,
                contentPublicKey: privacyKit.encodeBase64(new Uint8Array([1])),
                contentPublicKeySig: privacyKit.encodeBase64(new Uint8Array([2])),
            },
        });
        expect(malformedContentBindingResponse.statusCode).toBe(401);
        expect(malformedContentBindingResponse.json()).toEqual({ error: "account-not-found" });

        const retryIssued = await app.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(retryIssued.statusCode).toBe(200);

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: createKeyChallengeV2LoginPayload({
                challenge: retryIssued.json() as KeyChallengeV2IssueResponse,
                signing,
                requireExistingAccount: true,
            }),
        });

        // Restore on a signup-enabled Home: an unknown key is a typed refusal, never a new Account.
        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ error: "account-not-found" });
        await expect(db.account.findUnique({ where: { publicKey } })).resolves.toBeNull();
        await expect(Promise.all([
            db.account.count(),
            db.accountIdentity.count(),
            db.accountEmail.count(),
            db.accountPasswordCredential.count(),
            db.accountApiToken.count(),
            db.session.count(),
            db.teamMembership.count(),
        ])).resolves.toEqual(writeCountsBefore);

        await app.close();
        harness.resetEnv();
    });

    it("authenticates an exact existing Account in one constrained v2 redemption", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        const publicKey = privacyKit.encodeHex(ownedBytes(signing.publicKey));
        const accountCountBefore = await db.account.count();
        const contentKey = tweetnacl.box.keyPair();
        const contentPublicKeySig = createContentKeyBinding(signing.secretKey, contentKey.publicKey);
        const account = await db.account.create({ data: { publicKey, encryptionMode: "e2ee",
            contentPublicKey: new Uint8Array(contentKey.publicKey), contentPublicKeySig: new Uint8Array(contentPublicKeySig) } });
        const existingIssued = await app.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(existingIssued.statusCode).toBe(200);
        const existingResponse = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: createKeyChallengeV2LoginPayload({
                challenge: existingIssued.json() as KeyChallengeV2IssueResponse,
                signing,
                requireExistingAccount: true,
                contentPublicKey: contentKey.publicKey, contentPublicKeySig,
            }),
        });
        expect(existingResponse.statusCode).toBe(200);
        expect(existingResponse.json()).toEqual({ success: true, token: expect.any(String) });
        const payload = JSON.parse(Buffer.from((existingResponse.json() as { token: string }).token.split('.')[1]!, 'base64url').toString('utf8')) as { exp?: number };
        expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000) + 29 * 24 * 60 * 60);
        expect(payload.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60);
        await expect(db.account.count()).resolves.toBe(accountCountBefore + 1);

        const expiredBearer = (existingResponse.json() as { token: string }).token;
        const signInId = (await auth.verifyTokenForRoute(expiredBearer))?.signIn?.id;
        expect(signInId).toBeTruthy();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(Date.now() + 31 * 24 * 60 * 60_000));
        try {
            expect(await auth.verifyTokenForRoute(expiredBearer)).toBeNull();
            const renewalChallenge = await app.inject({ method: 'POST', url: '/v1/auth/challenge',
                payload: { expectedAccountId: account.id } });
            expect(renewalChallenge.statusCode).toBe(200);
            const renewed = await app.inject({ method: 'POST', url: '/v1/auth',
                headers: { authorization: `Bearer ${expiredBearer}` },
                payload: createKeyChallengeV2LoginPayload({
                    challenge: renewalChallenge.json() as KeyChallengeV2IssueResponse,
                    signing, requireExistingAccount: true,
                    expectedAccountId: account.id,
                    contentPublicKey: contentKey.publicKey, contentPublicKeySig,
                }),
            });
            expect(renewed.statusCode, renewed.body).toBe(200);
            expect((await auth.verifyTokenForRoute((renewed.json() as { token: string }).token))?.signIn?.id).toBe(signInId);

            await db.accountSignIn.delete({ where: { id: signInId! } });
            const removedChallenge = await app.inject({ method: 'POST', url: '/v1/auth/challenge',
                payload: { expectedAccountId: account.id } });
            const removed = await app.inject({ method: 'POST', url: '/v1/auth',
                headers: { authorization: `Bearer ${expiredBearer}` },
                payload: createKeyChallengeV2LoginPayload({
                    challenge: removedChallenge.json() as KeyChallengeV2IssueResponse,
                    signing, requireExistingAccount: true,
                    expectedAccountId: account.id,
                    contentPublicKey: contentKey.publicKey, contentPublicKeySig,
                }),
            });
            expect(removed.statusCode).toBe(401);
        } finally {
            vi.useRealTimers();
        }

        await app.close();
        harness.resetEnv();
    });

    it("preserves Account sign-in claims when a key challenge replaces a current or expired bearer", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        try {
            const signing = tweetnacl.sign.keyPair();
            const contentPublicKey = tweetnacl.box.keyPair().publicKey;
            const contentPublicKeySig = createContentKeyBinding(signing.secretKey, contentPublicKey);
            async function redeem(replacement?: { accountId: string; token: string }): Promise<string> {
                const issued = await app.inject({
                    method: "POST",
                    url: "/v1/auth/challenge",
                    payload: replacement ? { expectedAccountId: replacement.accountId } : {},
                });
                expect(issued.statusCode).toBe(200);
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/auth",
                    ...(replacement ? { headers: { authorization: `Bearer ${replacement.token}` } } : {}),
                    payload: createKeyChallengeV2LoginPayload({
                        challenge: issued.json() as KeyChallengeV2IssueResponse,
                        signing,
                        contentPublicKey,
                        contentPublicKeySig,
                        ...(replacement ? { expectedAccountId: replacement.accountId, requireExistingAccount: true } : {}),
                    }),
                });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ success: true, token: expect.any(String) });
                return (response.json() as { token: string }).token;
            }

            function decodeClaims(token: string): { exp: number; stable: Record<string, unknown> } {
                const { jti: _jti, iat: _iat, nbf: _nbf, exp, ...stable } = JSON.parse(
                    Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"),
                ) as Record<string, unknown> & { exp: number };
                return { exp, stable };
            }

            const token = await redeem();
            const incumbent = await auth.verifyTokenForRoute(token);
            expect(incumbent).toMatchObject({ authTokenKind: "account", signIn: { id: expect.any(String) } });
            if (!incumbent) throw new Error("Expected an issued Account bearer");
            const claims = decodeClaims(token);
            const replacement = { accountId: incumbent.userId, token };

            const currentRenewal = await redeem(replacement);
            expect(currentRenewal !== token).toBe(true);
            expect(decodeClaims(currentRenewal).stable).toEqual(claims.stable);

            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(new Date((claims.exp + 60) * 1000));
            await expect(auth.verifyTokenForRoute(token)).resolves.toBeNull();
            const expiredRenewal = await redeem(replacement);
            expect(decodeClaims(expiredRenewal).stable).toEqual(claims.stable);
            await expect(auth.verifyTokenForRoute(expiredRenewal)).resolves.toMatchObject({
                userId: incumbent.userId,
                signIn: { id: incumbent.signIn?.id },
            });
        } finally {
            vi.useRealTimers();
            await app.close();
            harness.resetEnv();
        }
    });

    it("renews a kept sign-in with the Account key after the Home's signing keys were replaced, and no ended one", async () => {
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            const contentPublicKey = tweetnacl.box.keyPair().publicKey;
            const keys = { signing, contentPublicKey, contentPublicKeySig: createContentKeyBinding(signing.secretKey, contentPublicKey) };
            const earlierKeys = await privacyKit.createPersistentToken({ service: "handy", seed: "signing-keys-before-they-were-replaced" });
            const signInBeforeReplacement = async () => {
                const signedIn = await app.inject({ method: "POST", url: "/v1/auth", payload: await createHomeKeySignIn(app, keys) });
                expect(signedIn.statusCode).toBe(200);
                const token: string = signedIn.json().token;
                const { sub, iss: _iss, iat: _iat, nbf: _nbf, exp: _exp, jti: _jti, ...extras } = JSON.parse(
                    Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown> & { sub: string; sid: string };
                const bearer = await earlierKeys.new({ user: sub, extras });
                await expect(auth.verifyTokenForRoute(bearer)).resolves.toBeNull();
                return { accountId: sub, signInId: extras.sid, token, bearer, extras };
            };
            const renew = async (accountId: string, bearer: string, key = signing) => await app.inject({
                method: "POST", url: "/v1/auth", headers: { authorization: `Bearer ${bearer}` },
                payload: await createHomeKeySignIn(app, { ...keys, signing: key, expectedAccountId: accountId, requireExistingAccount: true }),
            });

            const device = await signInBeforeReplacement();
            const { accountId } = device;
            const signIns = await db.accountSignIn.count({ where: { accountId } });
            expect((await renew(accountId, device.bearer, tweetnacl.sign.keyPair())).statusCode).toBe(401);
            const renewed = await renew(accountId, device.bearer);
            expect(renewed.statusCode).toBe(200);
            await expect(auth.verifyTokenForRoute(renewed.json().token)).resolves.toMatchObject({
                userId: accountId, authTokenKind: "account", signIn: { id: device.signInId },
            });
            expect(await db.accountSignIn.count({ where: { accountId } })).toBe(signIns);

            // Signed out from another device first, then the signing keys were replaced.
            const ended = await signInBeforeReplacement();
            await db.accountSignIn.delete({ where: { id: ended.signInId } });
            expect((await renew(accountId, ended.bearer)).statusCode).toBe(401);
            expect((await renew(accountId, ended.token)).statusCode).toBe(401);

            // A bearer from before sign-ins were listed names none. It gets one, unless the person ended all of those.
            const { sid: _sid, ...withoutSignIn } = device.extras;
            const unnamed = [await earlierKeys.new({ user: accountId, extras: withoutSignIn }), await earlierKeys.new({ user: accountId })];
            // A new Account never had such bearers. This one stands for an Account from before.
            for (const bearer of unnamed) expect((await renew(accountId, bearer)).statusCode).toBe(401);
            await db.account.update({ where: { id: accountId }, data: { legacySignInsRevoked: false } });
            for (const bearer of unnamed) {
                expect((await renew(accountId, bearer, tweetnacl.sign.keyPair())).statusCode).toBe(401);
                const listed = await renew(accountId, bearer);
                expect(listed.statusCode, listed.body).toBe(200);
                const signInId = (await auth.verifyTokenForRoute(listed.json().token))?.signIn?.id;
                await expect(db.accountSignIn.findUnique({ where: { id: signInId } })).resolves.toMatchObject({ accountId, kind: "account" });
            }
            await db.account.update({ where: { id: accountId }, data: { legacySignInsRevoked: true } });
            for (const bearer of unnamed) expect((await renew(accountId, bearer)).statusCode).toBe(401);
            await db.account.update({ where: { id: accountId }, data: { legacySignInsRevoked: false } });

            // "Sign out everywhere" raises the epoch the bearer was issued under.
            await db.account.update({ where: { id: accountId }, data: { tokenEpoch: { increment: 1 } } });
            expect((await renew(accountId, device.bearer)).statusCode).toBe(401);
            for (const bearer of unnamed) expect((await renew(accountId, bearer)).statusCode).toBe(401);
            expect((await renew(accountId, "hap_not-a-sign-in")).statusCode).toBe(401);
        } finally {
            await app.close();
            harness.resetEnv();
        }
    });

    it.each([
        { operationKind: "password_credential_mutation_v1", operationDigest: null },
        { operationKind: null, operationDigest: "digest-only" },
        { operationKind: "password_credential_mutation_v1", operationDigest: "mutation-digest" },
    ])("rejects operation-bearing challenges at login without consuming them: %j", async (operation) => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();
        try {
            const signing = tweetnacl.sign.keyPair();
            await db.account.create({ data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
                encryptionMode: "plain",
            } });
            const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: {} });
            expect(issued.statusCode).toBe(200);
            const challenge = issued.json() as KeyChallengeV2IssueResponse;
            await db.keyChallengeV2.update({ where: { id: challenge.challengeId }, data: operation });
            const response = await app.inject({
                method: "POST", url: "/v1/auth",
                payload: createKeyChallengeV2LoginPayload({ challenge, signing }),
            });
            expect(response.statusCode).toBe(401);
            expect(response.json()).not.toHaveProperty("token");
            expect(await db.keyChallengeV2.findUnique({ where: { id: challenge.challengeId } }))
                .toMatchObject({ consumedAt: null });
        } finally {
            await app.close();
            harness.resetEnv();
        }
    });

    it("rejects a v2 assertion relayed from the issuing public origin to another server", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const issuingApp = createTestApp();
        registerKeyChallengeAuthRoute(issuingApp);
        await issuingApp.ready();

        const signing = tweetnacl.sign.keyPair();
        await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
                encryptionMode: "plain",
            },
        });
        const issued = await issuingApp.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(issued.statusCode).toBe(200);

        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-b.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_b",
        });
        const receivingApp = createTestApp();
        registerKeyChallengeAuthRoute(receivingApp);
        await receivingApp.ready();

        const response = await receivingApp.inject({
            method: "POST",
            url: "/v1/auth",
            payload: createKeyChallengeV2LoginPayload({
                challenge: issued.json() as KeyChallengeV2IssueResponse,
                signing,
            }),
        });

        expect(response.statusCode).toBe(401);

        await issuingApp.close();
        await receivingApp.close();
        harness.resetEnv();
    });

    it("rejects a v2 challenge whose persisted server identity is missing", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
                encryptionMode: "plain",
            },
        });
        const issued = await app.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(issued.statusCode).toBe(200);
        const challenge = issued.json() as KeyChallengeV2IssueResponse;
        await db.keyChallengeV2.update({
            where: { id: challenge.challengeId },
            data: { audienceServerIdentityId: null },
        });

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: createKeyChallengeV2LoginPayload({
                challenge: {
                    ...challenge,
                    audience: { origin: challenge.audience.origin },
                },
                signing,
            }),
        });

        expect(response.statusCode).toBe(401);

        await app.close();
        harness.resetEnv();
    });

    it("rejects a v2 assertion after the issued challenge expires", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
                encryptionMode: "plain",
            },
        });
        const issued = await app.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(issued.statusCode).toBe(200);
        const challenge = issued.json() as KeyChallengeV2IssueResponse;
        const expiresAt = new Date(Date.now() - 1_000);
        await db.keyChallengeV2.update({
            where: { id: challenge.challengeId },
            data: { expiresAt },
        });

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: createKeyChallengeV2LoginPayload({
                challenge: {
                    ...challenge,
                    expiresAt: expiresAt.toISOString(),
                },
                signing,
            }),
        });

        expect(response.statusCode).toBe(401);

        await app.close();
        harness.resetEnv();
    });

    it("allows only one concurrent v2 redemption", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://server-a.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_challenge_a",
        });
        const app = createTestApp();
        registerKeyChallengeAuthRoute(app);
        await app.ready();

        const signing = tweetnacl.sign.keyPair();
        await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(ownedBytes(signing.publicKey)),
                encryptionMode: "plain",
            },
        });
        const issued = await app.inject({
            method: "POST",
            url: "/v1/auth/challenge",
            payload: {},
        });
        expect(issued.statusCode).toBe(200);
        const payload = createKeyChallengeV2LoginPayload({
            challenge: issued.json() as KeyChallengeV2IssueResponse,
            signing,
        });

        const responses = await Promise.all([
            app.inject({ method: "POST", url: "/v1/auth", payload }),
            app.inject({ method: "POST", url: "/v1/auth", payload }),
        ]);

        expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 401]);

        await app.close();
        harness.resetEnv();
    });
});
