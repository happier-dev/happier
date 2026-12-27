import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from "@happier-dev/protocol/auth/keyChallenge";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    getOrCreateServerIdentityId,
    initializeServerIdentityCache,
} from "@/app/serverIdentity/serverIdentity";
import {
    signAccountContentKeyBindingV1,
} from "@happier-dev/protocol";
import { registerKeyChallengeAuthRoute } from "./registerKeyChallengeAuthRoute";
import {
    accountDirectorySigningKeyMetadata,
    resolveAccountDirectorySigningKeyPair,
} from "@/app/accountDirectory/accountDirectorySigner";
import { resetHomeConnectionDescriptorRevisionOwnerForTests } from "@/app/features/homeConnectionDescriptorPublication";

const DUAL_ROLE_ENV = {
    HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: "self",
    HAPPIER_API_RATE_LIMITS_ENABLED: "0",
    HAPPIER_CANONICAL_SERVER_URL: "https://cloud.example.test",
    HAPPIER_PUBLIC_SERVER_URL: "https://cloud.example.test",
};

function contentKeyBinding(params: Readonly<{
    signingKeyPair: tweetnacl.SignKeyPair;
    contentKeyPair: tweetnacl.BoxKeyPair;
}>) {

    const signature = signAccountContentKeyBindingV1({
        accountSigningSecretKey: params.signingKeyPair.secretKey,
        contentPublicKey: params.contentKeyPair.publicKey,
    });
    return {
        contentPublicKey: privacyKit.encodeBase64(new Uint8Array(params.contentKeyPair.publicKey)),
        contentPublicKeySig: privacyKit.encodeBase64(new Uint8Array(signature)),
    };
}

async function authenticateWithKey(params: Readonly<{
    app: ReturnType<typeof createAuthenticatedTestApp>;
    signingKeyPair: tweetnacl.SignKeyPair;
    directoryPurpose: boolean;
    content?: ReturnType<typeof contentKeyBinding>;
    /** Password sign-in names the Account its unlock proved. */
    expectedAccountId?: string;
}>): Promise<{ statusCode: number; json: any }> {
    const challengeResponse = await params.app.inject({
        method: "POST",
        url: params.directoryPurpose ? "/v1/auth/account-directory/challenge" : "/v1/auth/challenge",
        payload: params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {},
    });
    expect(challengeResponse.statusCode).toBe(200);
    const challenge = KeyChallengeV2IssueResponseSchema.parse(challengeResponse.json());
    const kind = params.directoryPurpose ? "account_directory" : "account";
    const proofSuite = "ed25519";
    const signingInput = createKeyChallengeProofSigningInputV3({
        proofSuite, purpose: kind, credentialKind: kind, locator: params.signingKeyPair.publicKey,
        challenge: { ...challenge, ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}) },
    });
    const signature = tweetnacl.sign.detached(signingInput, params.signingKeyPair.secretKey);
    const response = await params.app.inject({
        method: "POST",
        url: params.directoryPurpose ? "/v1/auth/account-directory" : "/v1/auth",
        payload: {
            challengeId: challenge.challengeId,
            proofSuite,
            publicKey: privacyKit.encodeBase64(new Uint8Array(params.signingKeyPair.publicKey)),
            signature: privacyKit.encodeBase64(new Uint8Array(signature)),
            ...(params.content ?? {}),
            ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
        },
    });
    return { statusCode: response.statusCode, json: response.json() };
}

describe("key-challenge account_directory same-service bootstrap (integration)", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-key-challenge-same-service-",
            initAuth: true,
            env: DUAL_ROLE_ENV,
        });
        await initializeServerIdentityCache(process.env);
    }, 120_000);

    beforeEach(async () => {
        harness.resetEnv(DUAL_ROLE_ENV);
        resetHomeConnectionDescriptorRevisionOwnerForTests();
        app = createAuthenticatedTestApp({ authentication: "real" });
        registerKeyChallengeAuthRoute(app);
        await app.ready();
    });

    afterEach(async () => {
        await app?.close();
        await db.keyChallengeV2.deleteMany();
        await db.accountDirectoryLink.deleteMany();
        await db.accountHomeDirectoryEntry.deleteMany();
        await db.homeSettings.deleteMany();
        // A Home sign-in leaves its Inbox notice.
        await db.artifact.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("bootstraps the same-service Home for a fresh directory key account and returns only the restricted credential", async () => {
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const signing = accountDirectorySigningKeyMetadata(process.env);
        const signingKeyPair = tweetnacl.sign.keyPair();
        const content = contentKeyBinding({
            signingKeyPair,
            contentKeyPair: tweetnacl.box.keyPair(),
        });

        const { statusCode, json } = await authenticateWithKey({
            app,
            signingKeyPair,
            directoryPurpose: true,
            content,
        });

        expect(statusCode).toBe(200);
        expect(Object.keys(json).sort()).toEqual(["success", "token"]);
        const verified = await auth.verifyToken(json.token);
        expect(verified?.authTokenKind).toBe("account_directory");
        expect(verified?.authority).toBe("present_user");

        const account = await db.account.findUniqueOrThrow({ where: { id: verified!.userId }, select: { id: true } });
        const entries = await db.accountHomeDirectoryEntry.findMany({ where: { accountId: account.id } });
        expect(entries).toHaveLength(1);
        expect(entries[0]!.homeServerIdentityId).toBe(serverIdentityId);

        const links = await db.accountDirectoryLink.findMany({ where: { accountId: account.id } });
        expect(links).toHaveLength(1);
        expect(links[0]!.issuerServerIdentityId).toBe(serverIdentityId);
        expect(links[0]!.issuerSubjectId).toBe(account.id);
        expect(links[0]!.issuerSigningKeyId).toBe(signing.keyId);
        expect(Buffer.from(links[0]!.issuerSigningPublicKey)).toEqual(
            Buffer.from(resolveAccountDirectorySigningKeyPair(process.env).publicKey),
        );

        const persisted = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { preferredHomeServerIdentityId: true },
        });
        expect(persisted.preferredHomeServerIdentityId).toBe(serverIdentityId);
    });

    it.each([
        ["address", "HAPPIER_PUBLIC_SERVER_URL"],
        ["sign-in service", "HAPPIER_AUTH_SIGN_IN_SERVICE_MODE"],
    ] as const)("adds the same-service Home when only the Home's settings hold its %s", async (_label, key) => {
        harness.resetEnv({ ...DUAL_ROLE_ENV, [key]: undefined });
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: { [key]: DUAL_ROLE_ENV[key] } } });
        const signingKeyPair = tweetnacl.sign.keyPair();
        const { statusCode, json } = await authenticateWithKey({
            app, signingKeyPair, directoryPurpose: true,
            content: contentKeyBinding({ signingKeyPair, contentKeyPair: tweetnacl.box.keyPair() }),
        });
        expect(statusCode).toBe(200);
        const accountId = (await auth.verifyToken(json.token))!.userId;
        expect(await db.accountHomeDirectoryEntry.findMany({ where: { accountId }, select: { homeServerIdentityId: true } }))
            .toEqual([{ homeServerIdentityId: await getOrCreateServerIdentityId(process.env) }]);
    });

    it("never bootstraps trust for an ordinary Home key account on the same dual-role server", async () => {
        const signingKeyPair = tweetnacl.sign.keyPair();
        const content = contentKeyBinding({
            signingKeyPair,
            contentKeyPair: tweetnacl.box.keyPair(),
        });

        const { statusCode, json } = await authenticateWithKey({
            app,
            signingKeyPair,
            directoryPurpose: false,
            content,
        });

        expect(statusCode).toBe(200);
        expect(json.success).toBe(true);
        const verified = await auth.verifyToken(json.token);
        expect(verified?.authTokenKind).toBe("account");
        const account = await db.account.findUniqueOrThrow({ where: { id: verified!.userId }, select: { id: true } });
        expect(await db.accountHomeDirectoryEntry.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.accountDirectoryLink.count({ where: { accountId: account.id } })).toBe(0);
        const persisted = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { preferredHomeServerIdentityId: true },
        });
        expect(persisted.preferredHomeServerIdentityId).toBeNull();
    });

    it("links an existing unlinked Account on deliberate self Directory authentication", async () => {
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const signingKeyPair = tweetnacl.sign.keyPair();
        const content = contentKeyBinding({
            signingKeyPair,
            contentKeyPair: tweetnacl.box.keyPair(),
        });
        const publicKeyHex = privacyKit.encodeHex(new Uint8Array(signingKeyPair.publicKey));
        const existing = await db.account.create({
            data: { publicKey: publicKeyHex, encryptionMode: "plain" },
            select: { id: true },
        });

        const { statusCode, json } = await authenticateWithKey({
            app,
            signingKeyPair,
            directoryPurpose: true,
        });

        expect(statusCode).toBe(200);
        expect(json.success).toBe(true);
        const verified = await auth.verifyToken(json.token);
        expect(verified?.userId).toBe(existing.id);
        expect(verified?.authTokenKind).toBe("account_directory");
        expect(await db.accountHomeDirectoryEntry.count({ where: { accountId: existing.id } })).toBe(1);
        expect(await db.accountDirectoryLink.count({ where: { accountId: existing.id } })).toBe(1);
        const persisted = await db.account.findUniqueOrThrow({
            where: { id: existing.id },
            select: { preferredHomeServerIdentityId: true },
        });
        expect(persisted.preferredHomeServerIdentityId).toBe(serverIdentityId);
    });

    it("links an unlinked Home Account when a password sign-in names the expected Account", async () => {
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const signingKeyPair = tweetnacl.sign.keyPair();
        const content = contentKeyBinding({ signingKeyPair, contentKeyPair: tweetnacl.box.keyPair() });
        harness.resetEnv({
            ...DUAL_ROLE_ENV,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
        });
        const home = await authenticateWithKey({ app, signingKeyPair, directoryPurpose: false, content });
        expect(home.statusCode).toBe(200);
        const accountId = (await auth.verifyToken(home.json.token))!.userId;
        const otherAccount = await db.account.create({ data: { publicKey: "another-person" }, select: { id: true } });
        expect(await db.accountHomeDirectoryEntry.count()).toBe(0);

        const refused = await authenticateWithKey({
            app, signingKeyPair, directoryPurpose: true, content, expectedAccountId: otherAccount.id,
        });
        expect(refused.statusCode).toBe(401);
        expect(await db.accountHomeDirectoryEntry.count()).toBe(0);

        const directory = await authenticateWithKey({
            app, signingKeyPair, directoryPurpose: true, content, expectedAccountId: accountId,
        });
        expect(directory.statusCode).toBe(200);
        expect(await auth.verifyToken(directory.json.token)).toMatchObject({
            userId: accountId, authTokenKind: "account_directory",
        });
        expect(await db.accountHomeDirectoryEntry.findMany({ select: { accountId: true, homeServerIdentityId: true } }))
            .toEqual([{ accountId, homeServerIdentityId: serverIdentityId }]);
        expect(await db.accountDirectoryLink.count({ where: { accountId } })).toBe(1);
    });

    it("returns a typed conflict without replacing an existing different self link", async () => {
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const signingKeyPair = tweetnacl.sign.keyPair();
        const signing = accountDirectorySigningKeyMetadata(process.env);
        const account = await db.account.create({
            data: {
                publicKey: privacyKit.encodeHex(new Uint8Array(signingKeyPair.publicKey)),
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        await db.accountDirectoryLink.create({
            data: {
                accountId: account.id,
                issuerServerIdentityId: serverIdentityId,
                issuerSubjectId: "another-subject",
                issuerSigningKeyId: signing.keyId,
                issuerSigningPublicKey: Buffer.from(resolveAccountDirectorySigningKeyPair(process.env).publicKey),
            },
        });
        const result = await authenticateWithKey({ app, signingKeyPair, directoryPurpose: true });
        expect(result.statusCode).toBe(409);
        expect(result.json).toEqual({ error: "invalid_request" });
        expect(await db.accountHomeDirectoryEntry.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.accountDirectoryLink.findFirst({ where: { accountId: account.id } })).toMatchObject({
            issuerSubjectId: "another-subject",
        });
    });

    it("repeats directory key authentication idempotently with exactly one entry and one pinned link", async () => {
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const signingKeyPair = tweetnacl.sign.keyPair();
        const content = contentKeyBinding({
            signingKeyPair,
            contentKeyPair: tweetnacl.box.keyPair(),
        });

        const first = await authenticateWithKey({ app, signingKeyPair, directoryPurpose: true, content });
        expect(first.statusCode).toBe(200);
        const second = await authenticateWithKey({ app, signingKeyPair, directoryPurpose: true, content });
        expect(second.statusCode).toBe(200);

        const verified = await auth.verifyToken(second.json.token);
        const account = await db.account.findUniqueOrThrow({ where: { id: verified!.userId }, select: { id: true } });
        expect(await db.accountHomeDirectoryEntry.count({ where: { accountId: account.id } })).toBe(1);
        const links = await db.accountDirectoryLink.findMany({ where: { accountId: account.id } });
        expect(links).toHaveLength(1);
        expect(links[0]!.issuerServerIdentityId).toBe(serverIdentityId);
    });
});
