import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createTerminalPairingClaim } from "@/testkit/terminalPairingHome.testkit";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import {
    sealTerminalProvisioningV3Payload,
    sealTerminalProvisioningV3TokenOnlyPayload,
    signAccountContentKeyBindingV1,
} from "@happier-dev/protocol";

import { db, getActivePrismaRuntime } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { qualifyTeamAuthenticationInTx } from "@/app/auth/entry/qualifyTeamAuthentication";
import { inTx } from "@/storage/inTx";
import { authRoutes } from "./authRoutes";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { openTerminalProvisioningV3Response, sealTerminalProvisioningV3Response } from "@happier-dev/protocol/crypto/terminalProvisioningV2";
import {
    readVerifiedMachineInstallationPairingCandidateV1,
    signMachineInstallationBindingV1,
    signMachineInstallationBindingV3,
    tagMachineInstallationPairingCandidateV1,
} from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";

const { trackApp, closeTrackedApps } = createAppCloseTracker();


function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    return trackApp(typed);
}

function createTerminalKeypair() {
    const kp = tweetnacl.box.keyPair();
    return {
        publicKeyRaw: new Uint8Array(kp.publicKey),
        secretKeyRaw: new Uint8Array(kp.secretKey),
        publicKeyBase64: privacyKit.encodeBase64(new Uint8Array(kp.publicKey)),
    };
}

function encodeBase64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url");
}

function sha256Base64Url(bytes: Uint8Array): string {
    const digest = createHash("sha256").update(Buffer.from(bytes)).digest();
    return digest.toString("base64url");
}

function createTerminalProvisioningResponse(params: Readonly<{
    kind: "tokenOnly" | "dataKey";
    recipientPublicKey: Uint8Array;
}>): string {
    const pairingSecret = new Uint8Array(randomBytes(32));
    const createdAtMs = Date.now() - 1_000;
    const expiresAtMs = Date.now() + 60_000;
    const payload = params.kind === "tokenOnly"
        ? sealTerminalProvisioningV3TokenOnlyPayload({
            terminalEphemeralPublicKey: params.recipientPublicKey,
            pairingSecret,
            createdAtMs,
            expiresAtMs,
            randomBytes: (length) => new Uint8Array(randomBytes(length)),
        })
        : sealTerminalProvisioningV3Payload({
            contentPrivateKey: new Uint8Array(randomBytes(32)),
            contentRoot: new Uint8Array(32).fill(91),
            terminalEphemeralPublicKey: params.recipientPublicKey,
            pairingSecret,
            createdAtMs,
            expiresAtMs,
            randomBytes: (length) => new Uint8Array(randomBytes(length)),
        });
    return privacyKit.encodeBase64(new Uint8Array(payload));
}

async function createE2eeAccountWithCurrentContentKey(): Promise<Readonly<{ id: string }>> {
    const signing = tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();
    return await db.account.create({
        data: {
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            encryptionMode: "e2ee",
            contentPublicKey: new Uint8Array(content.publicKey),
            contentPublicKeySig: new Uint8Array(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey: content.publicKey,
            })),
        },
        select: { id: true },
    });
}

async function createPlainApproverToken(): Promise<string> {
    const account = await db.account.create({
        data: { publicKey: randomBytes(32).toString("hex"), encryptionMode: "plain" },
        select: { id: true },
    });
    return await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge", kind: "account", authority: "present_user" });
}

describe("authRoutes (terminal auth request) (integration)", () => {
    let harness: LightSqliteHarness;
    const serverIdentityId = "srv_authTerminalIdentity";

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-terminal-",
            initAuth: true,
            initEncrypt: true,
            env: {
                TERMINAL_AUTH_REQUEST_TTL_SECONDS: "900",
                HAPPIER_SERVER_IDENTITY_ID: serverIdentityId,
            },
        });
    }, 0);
    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        vi.unstubAllGlobals();
        await db.terminalAuthRequest.deleteMany();
        await db.team.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.managedMachine.deleteMany();
        await db.machine.deleteMany();
        await db.$transaction([db.artifact.deleteMany(), db.account.deleteMany()]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it("returns the persisted request deadline for a configured TTL without renewing repeated requests", async () => {
        harness.resetEnv({ TERMINAL_AUTH_REQUEST_TTL_SECONDS: "240" });
        const { publicKeyBase64 } = createTerminalKeypair();
        const app = createTestApp();
        authRoutes(app);
        await app.ready();

        const { claimSecretHash } = createTerminalPairingClaim();
        const created = await app.inject({
            method: "POST", url: "/v1/auth/request", payload: { publicKey: publicKeyBase64, claimSecretHash },
        });
        expect(created.statusCode).toBe(200);
        const row = await db.terminalAuthRequest.findUniqueOrThrow({
            where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
        });
        expect(created.json()).toEqual({ state: "requested", expiresAt: row.createdAt.getTime() + 240_000 });

        const originalCreatedAt = new Date(row.createdAt.getTime() - 30_000);
        await db.terminalAuthRequest.update({ where: { id: row.id }, data: { createdAt: originalCreatedAt } });
        const repeated = await app.inject({
            method: "POST", url: "/v1/auth/request", payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(repeated.statusCode).toBe(200);
        expect(repeated.json()).toEqual({ state: "requested", expiresAt: originalCreatedAt.getTime() + 240_000 });
        const expired = await db.terminalAuthRequest.create({ data: {
            publicKey: "unrelated-expired-request", claimSecretHash: createTerminalPairingClaim().claimSecretHash, createdAt: new Date(Date.now() - 241_000),
        } });
        const beforePoll = await db.terminalAuthRequest.findUniqueOrThrow({ where: { id: row.id } });
        const polled = await app.inject({
            method: "POST", url: "/v1/auth/request", payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(polled.json()).toEqual(repeated.json());
        const unchanged = await db.terminalAuthRequest.findUniqueOrThrow({ where: { id: row.id } });
        expect(unchanged.updatedAt).toEqual(beforePoll.updatedAt);
        expect(await db.terminalAuthRequest.findUnique({ where: { id: expired.id } })).not.toBeNull();
    });

    it("returns 410 expired from /v1/auth/request when the request exceeded TTL and deletes it", async () => {
        const { publicKeyBase64 } = createTerminalKeypair();
        const { claimSecretHash } = createTerminalPairingClaim();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(createRes.statusCode).toBe(200);
        expect(createRes.json()).toEqual({ state: "requested", expiresAt: expect.any(Number) });

        const row = await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
        });
        expect(row).toBeTruthy();

        await db.terminalAuthRequest.update({
            where: { id: row!.id },
            data: { createdAt: new Date(Date.now() - 901_000) },
        });

        const expiredRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(expiredRes.statusCode).toBe(410);
        expect(expiredRes.json()).toEqual({ error: "expired" });

        const remaining = await db.terminalAuthRequest.findUnique({ where: { id: row!.id } });
        expect(remaining).toBeNull();

        await app.close();
    });

    it("opportunistically deletes at most 32 expired terminal-auth rows without deleting live rows", async () => {
        const expiredAt = new Date(Date.now() - 901_000);
        await db.terminalAuthRequest.createMany({
            data: Array.from({ length: 33 }, (_, index) => ({
                publicKey: `expired-terminal-auth-${index}`,
                claimSecretHash: createTerminalPairingClaim().claimSecretHash,
                createdAt: expiredAt,
            })),
        });
        const live = await db.terminalAuthRequest.create({
            data: { publicKey: "live-terminal-auth", claimSecretHash: createTerminalPairingClaim().claimSecretHash, createdAt: new Date() },
        });
        const requester = createTerminalKeypair();
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: requester.publicKeyBase64, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash },
        });

        expect(response.statusCode).toBe(200);
        expect(await db.terminalAuthRequest.count({ where: { createdAt: { lt: new Date(Date.now() - 900_000) } } })).toBe(1);
        expect(await db.terminalAuthRequest.findUnique({ where: { id: live.id } })).toBeTruthy();
    });

    it("returns not_found from /v1/auth/request/status when the request exceeded TTL and deletes it", async () => {
        const { publicKeyBase64 } = createTerminalKeypair();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash },
        });
        expect(createRes.statusCode).toBe(200);

        const row = await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
        });
        expect(row).toBeTruthy();

        await db.terminalAuthRequest.update({
            where: { id: row!.id },
            data: { createdAt: new Date(Date.now() - 901_000) },
        });

        const statusRes = await app.inject({
            method: "GET",
            url: `/v1/auth/request/status?publicKey=${encodeURIComponent(publicKeyBase64)}`,
        });
        expect(statusRes.statusCode).toBe(200);
        expect(statusRes.json()).toEqual({ status: "not_found", supportsV2: false });

        const remaining = await db.terminalAuthRequest.findUnique({ where: { id: row!.id } });
        expect(remaining).toBeNull();

        await app.close();
    });

    it("clamps TERMINAL_AUTH_REQUEST_TTL_SECONDS to a minimum safe value", async () => {
        harness.resetEnv({ TERMINAL_AUTH_REQUEST_TTL_SECONDS: "1" });

        const { publicKeyBase64 } = createTerminalKeypair();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash },
        });
        expect(createRes.statusCode).toBe(200);

        const row = await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
        });
        expect(row).toBeTruthy();

        // If TTL were truly 1s, this would be expired. With clamping (>= 60s), it should remain valid.
        await db.terminalAuthRequest.update({
            where: { id: row!.id },
            data: { createdAt: new Date(Date.now() - 2_000) },
        });

        const statusRes = await app.inject({
            method: "GET",
            url: `/v1/auth/request/status?publicKey=${encodeURIComponent(publicKeyBase64)}`,
        });
        expect(statusRes.statusCode).toBe(200);
        expect(statusRes.json()).toEqual({ status: "pending", supportsV2: true });

        await app.close();
    });

    it("clamps TERMINAL_AUTH_REQUEST_TTL_SECONDS to a maximum safe value", async () => {
        harness.resetEnv({ TERMINAL_AUTH_REQUEST_TTL_SECONDS: "999999" });

        const { publicKeyBase64 } = createTerminalKeypair();
        const { claimSecretHash } = createTerminalPairingClaim();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(createRes.statusCode).toBe(200);

        const row = await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
        });
        expect(row).toBeTruthy();

        // If TTL were truly huge, this would not be expired. With clamping (<= 3600s), it should expire.
        await db.terminalAuthRequest.update({
            where: { id: row!.id },
            data: { createdAt: new Date(Date.now() - 3_601_000) },
        });

        const expiredRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(expiredRes.statusCode).toBe(410);
        expect(expiredRes.json()).toEqual({ error: "expired" });

        await app.close();
    });

    it("allows one claim with the correct secret and rejects a second claim as consumed", async () => {

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const token = await createPlainApproverToken();

        const { publicKeyRaw, publicKeyBase64 } = createTerminalKeypair();
        const claimSecret = new Uint8Array(randomBytes(32));
        const claimSecretB64Url = encodeBase64Url(claimSecret);
        const claimSecretHash = sha256Base64Url(claimSecret);

        // The released 0.2.28 CLI also sends supportsTokenOnly.
        const requestBody = { publicKey: publicKeyBase64, supportsV2: true, supportsTokenOnly: true, claimSecretHash };
        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: requestBody,
        });
        expect(createRes.statusCode).toBe(200);
        expect(createRes.json()).toEqual({ state: "requested", expiresAt: expect.any(Number) });

        const approveRes = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw }),
                responseKind: "tokenOnly",
            },
        });
        expect(approveRes.statusCode).toBe(200);
        expect(approveRes.json()).toEqual({ success: true });

        const statusRes = await app.inject({
            method: "GET",
            url: `/v1/auth/request/status?publicKey=${encodeURIComponent(publicKeyBase64)}`,
        });
        expect(statusRes.statusCode).toBe(200);
        expect(statusRes.json()).toEqual({ status: "authorized", supportsV2: true });

        const poll = await app.inject({ method: "POST", url: "/v1/auth/request", payload: requestBody });
        expect(poll.statusCode).toBe(200);
        expect(poll.json()).toEqual({ state: "authorized" });

        const claimRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: publicKeyBase64, claimSecret: claimSecretB64Url },
        });
        expect(claimRes.statusCode).toBe(200);
        const claimJson = claimRes.json() as any;
        expect(claimJson).toEqual({
            state: "authorized",
            token: expect.any(String),
            response: expect.any(String),
            serverIdentityId,
        });
        expect(claimJson.token.length).toBeGreaterThan(10);
        expect(claimJson.token).not.toBe(token);

        const repeatedClaimRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: publicKeyBase64, claimSecret: claimSecretB64Url },
        });
        expect(repeatedClaimRes.statusCode).toBe(410);
        expect(repeatedClaimRes.json()).toEqual({ error: "consumed" });

        const row = await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
        });
        expect(row?.claimedAt).toBeTruthy();

        await app.close();
    });

    it.each([
        { responseKind: "dataKey", expectMarker: true, managed: false },
        { responseKind: "dataKey", expectMarker: true, managed: true },
        { responseKind: "tokenOnly", expectMarker: false, managed: true },
        { responseKind: "tokenOnly", expectMarker: false, managed: false },
    ] as const)("preserves the consumed content-pairing proof for a content-key claim ($responseKind, managed $managed)", async ({ responseKind, expectMarker, managed }) => {
        const app = createTestApp();
        authRoutes(app);
        await app.ready();
        const approver = responseKind === "tokenOnly"
            ? await createPlainApproverToken()
            : await auth.createToken((await createE2eeAccountWithCurrentContentKey()).id, undefined, {
                signIn: "new", signInMethod: "key_challenge", kind: "account", authority: "present_user",
            });
        const terminal = createTerminalKeypair();
        const secret = new Uint8Array(randomBytes(32));
        const machineId = randomUUID();
        const installationId = randomUUID();
        const candidate = managed ? tagMachineInstallationPairingCandidateV1({
            candidate: { v: 1, machineId, installationId,
                installationMlDsa65Pk: encodeBase64Url(installationKeyPairFixture().publicKey),
                installationXWingPk: encodeBase64Url((await createXWingDraft11Recipient(new Uint8Array(randomBytes(32)))).publicKey) },
            pairingSecret: secret, terminalPublicKey: terminal.publicKeyRaw,
        }) : undefined;
        const request = { publicKey: terminal.publicKeyBase64, supportsV2: true,
            claimSecretHash: sha256Base64Url(secret),
            ...(candidate ? { installationBindingCandidate: candidate } : {}) };
        expect((await app.inject({ method: "POST", url: "/v1/auth/request", payload: request })).statusCode).toBe(200);
        const approved = await app.inject({
            method: "POST", url: "/v1/auth/response", headers: { authorization: `Bearer ${approver}` },
            payload: { publicKey: terminal.publicKeyBase64, responseKind,
                response: createTerminalProvisioningResponse({ kind: responseKind, recipientPublicKey: terminal.publicKeyRaw }) },
        });
        expect(approved.statusCode, approved.body).toBe(200);
        if (managed) {
            // Construct a retained managed approval at the database boundary;
            // the real claim route still validates its Full controller and tuple.
            const identity = await auth.verifyToken(approver);
            if (!identity?.signIn?.id) throw new Error('Expected the approving sign-in');
            const account = await db.account.findUniqueOrThrow({ where: { id: identity.userId } });
            const controller = await db.machine.create({ data: { id: randomUUID(), accountId: account.id,
                signInId: identity.signIn.id, installationId: randomUUID(), accessClass: 'full', metadata: '{}' } });
            const pending = await db.terminalAuthRequest.update({
                where: { publicKey: privacyKit.encodeHex(terminal.publicKeyRaw) }, data: { approvalTokenEpoch: account.tokenEpoch },
            });
            await db.accountSignIn.update({ where: { id: pending.id }, data: { method: 'managed_pairing' } });
            const requestId = randomUUID();
            await db.managedMachine.create({ data: { homeId: serverIdentityId, custodianAccountId: account.id,
                controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
                admittedActionRequestId: requestId, admittedInput: { managedPairingBinding: {
                    requestId, terminalAuthRequestId: pending.id, publicKeyHex: pending.publicKey,
                    machineId, installationId, approvingControllerMachineId: controller.id,
                    approvingControllerInstallationId: controller.installationId!, approvingSignInId: identity.signIn.id,
                } }, launch: {}, retention: {}, wakeOnAcceptedMessage: false, allocation: 'bound' } });
        }
        const acquired = await app.inject({
            method: "POST", url: "/v1/auth/request/claim",
            payload: { publicKey: terminal.publicKeyBase64, claimSecret: encodeBase64Url(secret) },
        });
        expect(acquired.statusCode, acquired.body).toBe(200);
        const { token }: { token: string } = acquired.json();
        const consumed = await db.terminalAuthRequest.delete({
            where: { publicKey: privacyKit.encodeHex(terminal.publicKeyRaw) },
        });
        const verified = await auth.verifyTokenForRoute(token);
        expect(verified?.signIn?.id).toBe(consumed.id);
        expect(verified?.authTokenKind).toBe("terminal");
        if (expectMarker) {
            expect(verified?.extras).toMatchObject({ terminalPairingClaimConsumedV1: true });
        } else {
            expect(verified?.extras).not.toHaveProperty("terminalPairingClaimConsumedV1");
        }
    });

    it("keeps an authorized request claimable when token minting fails before claim publication", async () => {

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const token = await createPlainApproverToken();

        const { publicKeyRaw, publicKeyBase64 } = createTerminalKeypair();
        const claimSecret = new Uint8Array(randomBytes(32));
        const claimSecretB64Url = encodeBase64Url(claimSecret);
        const claimSecretHash = sha256Base64Url(claimSecret);

        expect((await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw }),
                responseKind: "tokenOnly",
            },
        })).statusCode).toBe(200);

        const createTokenSpy = vi.spyOn(auth, "createTokenInTx")
            .mockRejectedValueOnce(new Error("injected terminal claim mint failure"));
        try {
            const failedClaim = await app.inject({
                method: "POST",
                url: "/v1/auth/request/claim",
                payload: { publicKey: publicKeyBase64, claimSecret: claimSecretB64Url },
            });
            expect(failedClaim.statusCode).toBe(500);

            const afterFailure = await db.terminalAuthRequest.findUnique({
                where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
                select: { claimedAt: true },
            });
            expect(afterFailure?.claimedAt).toBeNull();

            const retry = await app.inject({
                method: "POST",
                url: "/v1/auth/request/claim",
                payload: { publicKey: publicKeyBase64, claimSecret: claimSecretB64Url },
            });
            expect(retry.statusCode).toBe(200);
            expect(retry.json()).toEqual({
                state: "authorized",
                token: expect.any(String),
                response: expect.any(String),
                serverIdentityId,
            });
        } finally {
            createTokenSpy.mockRestore();
        }

        await app.close();
    });

    it("allows Account sign-in approval and refuses Directory and automation credentials", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-terminal-approval-${Date.now()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const [terminalAutomationToken, directoryToken, accountApproverToken] = await Promise.all([
            auth.createToken(account.id, { session: "terminal-automation" }, { signIn: { none: "readiness" },
                kind: "terminal",
                authority: "account_automation",
            }),
            auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge", kind: "account_directory", authority: "present_user" }),
            auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge", kind: "account", authority: "present_user" }),
        ]);
        const { publicKeyRaw, publicKeyBase64 } = createTerminalKeypair();
        const { claimSecret, claimSecretHash } = createTerminalPairingClaim();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const request = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(request.statusCode).toBe(200);
        expect(request.json()).toEqual({ state: "requested", expiresAt: expect.any(Number) });

        const response = createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw });
        for (const token of [directoryToken, terminalAutomationToken]) {
            const refused = await app.inject({
                method: "POST",
                url: "/v1/auth/response",
                headers: { authorization: `Bearer ${token}` },
                payload: { publicKey: publicKeyBase64, response, responseKind: "tokenOnly" },
            });
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ error: "present_user_required" });
        }

        const stillRequested = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(stillRequested.statusCode).toBe(200);
        expect(stillRequested.json()).toEqual({ state: "requested", expiresAt: request.json().expiresAt });

        const terminalResponse = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${accountApproverToken}` },
            payload: { publicKey: publicKeyBase64, response, responseKind: "tokenOnly" },
        });
        expect(terminalResponse.statusCode).toBe(200);
        expect(terminalResponse.json()).toEqual({ success: true });

        const authorized = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: publicKeyBase64, claimSecret },
        });
        expect(authorized.statusCode).toBe(200);
        expect(authorized.json()).toMatchObject({
            state: "authorized",
            token: expect.any(String),
            response,
        });

        await app.close();
    });

    it("ends a declined request so that its link can no longer be approved, and leaves an approved one alone", async () => {
        const app = createTestApp();
        authRoutes(app);
        await app.ready();
        const authorization = `Bearer ${await createPlainApproverToken()}`;
        const claimSecret = new Uint8Array(randomBytes(32));
        const request = async (terminal: ReturnType<typeof createTerminalKeypair>) => (await app.inject({
            method: "POST", url: "/v1/auth/request",
            payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash: sha256Base64Url(claimSecret) },
        })).statusCode;
        const approve = (terminal: ReturnType<typeof createTerminalKeypair>) => app.inject({
            method: "POST", url: "/v1/auth/response", headers: { authorization },
            payload: { publicKey: terminal.publicKeyBase64, responseKind: "tokenOnly",
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: terminal.publicKeyRaw }) },
        });
        const decline = (publicKey: string) => app.inject({ method: "POST", url: "/v1/auth/request/decline", payload: { publicKey } });
        const readStatus = async (terminal: ReturnType<typeof createTerminalKeypair>) => (await app.inject({
            method: "GET", url: `/v1/auth/request/status?publicKey=${encodeURIComponent(terminal.publicKeyBase64)}`,
        })).json();

        const declined = createTerminalKeypair();
        const other = createTerminalKeypair();
        expect(await request(declined)).toBe(200);
        expect(await request(other)).toBe(200);
        expect((await decline(declined.publicKeyBase64)).statusCode).toBe(200);
        // An older terminal reads this as an ended request; the current one can say that somebody declined.
        expect(await readStatus(declined)).toEqual({ status: "not_found", supportsV2: false, declined: true });
        expect((await app.inject({ method: "POST", url: "/v1/auth/request/claim",
            payload: { publicKey: declined.publicKeyBase64, claimSecret: encodeBase64Url(claimSecret) } })).statusCode).toBe(410);
        expect((await approve(declined)).statusCode).toBe(404);
        expect(await db.accountSignIn.count({ where: { method: "terminal_pairing" } })).toBe(0);
        // The terminal asking again doesn't bring the link back, and neither does a repeated answer.
        expect(await request(declined)).toBe(410);
        expect((await decline(declined.publicKeyBase64)).statusCode).toBe(200);
        expect((await approve(declined)).statusCode).toBe(404);
        expect((await decline("not a key")).statusCode).toBe(401);

        expect((await readStatus(other)).status).toBe("pending");
        expect((await approve(other)).statusCode).toBe(200);
        const late = await decline(other.publicKeyBase64);
        expect(late.statusCode).toBe(409);
        expect(late.json()).toEqual({ error: "already_completed" });
        expect((await readStatus(other)).status).toBe("authorized");
    });

    it("admits a Full Machine once inside approval and refuses an installation without Full custody", async () => {
        const account = await db.account.create({ data: { publicKey: randomBytes(32).toString("hex"), encryptionMode: "plain" } });
        const token = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge",
            kind: "account", authority: "present_user" });
        const signIn = await db.accountSignIn.findFirstOrThrow({ where: { accountId: account.id } });
        const machine = await db.machine.create({ data: { id: randomBytes(16).toString("hex"), accountId: account.id,
            signInId: signIn.id, accessClass: "full", metadata: "{}" } });
        const { publicKeyBase64, publicKeyRaw } = createTerminalKeypair();
        const app = createTestApp();
        authRoutes(app);
        await app.ready();
        const opened = await app.inject({ method: "POST", url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash } });
        expect(opened.statusCode).toBe(200);
        const approve = () => app.inject({ method: "POST", url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: { publicKey: publicKeyBase64, responseKind: "tokenOnly",
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw }) } });

        const writer = Reflect.get(Reflect.get(db, "_requestHandler"), "client");
        const admissionReads: boolean[] = [];
        const stop = observeSqliteRequests({ before: query => {
            if (query.client !== writer) return;
            const joinedCustodyRead = query.rawSql?.includes('FROM "AccountSignIn"')
                && query.rawSql.includes('JOIN "Machine"');
            const standaloneCustodyRead = query.model === "Machine" && query.action === "findFirst";
            if (joinedCustodyRead || standaloneCustodyRead) {
                admissionReads.push(query.transactionId !== undefined);
            }
        } });
        try {
            await db.machine.update({ where: { id: machine.id }, data: { accessClass: "restricted" } });
            const refused = await approve();
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: "present_user_required" });
            expect(admissionReads).toEqual([true]);

            await db.machine.update({ where: { id: machine.id }, data: { accessClass: "full" } });
            const approved = await approve();
            expect(approved.statusCode, approved.body).toBe(200);
            expect(admissionReads).toEqual([true, true]);
        } finally {
            stop();
        }
    });

    it.each([
        ["the deployment", "key_challenge"],
        ["the Home's settings", "mtls"],
    ])("copies approved credential evidence of a method enabled by %s to the exact terminal request and revalidates it at claim", async (_owner, methodId) => {
        const account = await createE2eeAccountWithCurrentContentKey();
        if (methodId === "mtls") {
            harness.resetEnv({ HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1", HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test" });
            await db.homeSettings.create({ data: { id: "home", revision: 1, values: {
                HAPPIER_FEATURE_AUTH_MTLS__ENABLED: true, HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true,
            } } });
            await db.accountIdentity.create({ data: { accountId: account.id, provider: "mtls", providerUserId: "phone@example.test" } });
        }
        const approvingToken = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: methodId,
            kind: "account",
            authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId }],
        });
        const terminal = createTerminalKeypair();
        const claimSecret = new Uint8Array(randomBytes(32));
        const claimSecretB64Url = encodeBase64Url(claimSecret);
        const claimSecretHash = sha256Base64Url(claimSecret);
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        const response = createTerminalProvisioningResponse({ kind: "dataKey", recipientPublicKey: terminal.publicKeyRaw });
        const approval = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${approvingToken}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response,
                responseKind: "dataKey",
                authorizeUnattendedTeamAccess: true,
            },
        });
        expect(approval.statusCode, approval.body).toBe(200);

        expect(approval.json()).toEqual({ success: true });

        const authorized = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: terminal.publicKeyBase64, claimSecret: claimSecretB64Url },
        });
        expect(authorized.statusCode, authorized.body).toBe(200);
        const successor = await auth.verifyToken((authorized.json() as { token: string }).token);
        expect(successor?.authenticationEvidence).toEqual([
            { kind: "home_method", methodId },
        ]);
        await app.close();
    });

    it("connects a terminal from a paired device without granting factor evidence", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-terminal-no-evidence-${Date.now()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const approvingToken = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge",
            kind: "account",
            authority: "present_user",
        });
        const terminal = createTerminalKeypair();
        const claimSecret = new Uint8Array(randomBytes(32));
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();
        await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: {
                publicKey: terminal.publicKeyBase64,
                supportsV2: true,
                claimSecretHash: sha256Base64Url(claimSecret),
            },
        });
        const response = createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: terminal.publicKeyRaw });
        const approve = () => app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${approvingToken}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response,
                responseKind: "tokenOnly",
                authorizeUnattendedTeamAccess: true,
            },
        });
        const approval = await approve();
        expect(approval.statusCode, approval.body).toBe(200);
        const authorized = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: terminal.publicKeyBase64, claimSecret: encodeBase64Url(claimSecret) },
        });
        expect(authorized.statusCode, authorized.body).toBe(200);
        const { token: successorToken }: { token: string } = authorized.json();
        const successor = await auth.verifyToken(successorToken);
        expect(successor).toMatchObject({ userId: account.id, authTokenKind: "terminal" });
        expect(successor?.authenticationEvidence ?? []).toEqual([]);
        const accepted = [{ kind: "home_method", methodId: "key_challenge" }];
        const restrictedTeam = await db.team.create({
            data: {
                name: "Terminal sign-in restricted",
                authenticationPolicy: { v: 1, mode: "restricted", accepted },
            },
        });
        const unrestrictedTeam = await db.team.create({ data: { name: "Terminal sign-in unrestricted" } });
        const qualify = (team: typeof restrictedTeam) => inTx((tx) => qualifyTeamAuthenticationInTx(tx, {
            env: { HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" },
            team,
            accountId: account.id,
            verifiedCredentialEvidence: successor?.authenticationEvidence,
            operationContext: { kind: "account_automation" },
        }));
        await expect(qualify(restrictedTeam)).resolves.toEqual({ status: "authentication_required", accepted });
        await expect(qualify(unrestrictedTeam)).resolves.toEqual({ status: "satisfied", matched: null });
        expect(approval.json()).toEqual({
            success: true,
            unattendedTeamAccess: "authentication_evidence_unavailable",
        });
        const repeated = await approve();
        expect(repeated.statusCode, repeated.body).toBe(200);
        expect(repeated.json()).toEqual(approval.json());
        await app.close();
    });

    it("keeps an explicitly unattended approval pending when its evidence or approval epoch is no longer current", async () => {
        const account = await createE2eeAccountWithCurrentContentKey();
        const approvingToken = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge",
            kind: "account",
            authority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        });
        const terminal = createTerminalKeypair();
        const claimSecret = new Uint8Array(randomBytes(32));
        const claimSecretB64Url = encodeBase64Url(claimSecret);
        const claimSecretHash = sha256Base64Url(claimSecret);
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        const approval = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${approvingToken}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "dataKey", recipientPublicKey: terminal.publicKeyRaw }),
                responseKind: "dataKey",
                authorizeUnattendedTeamAccess: true,
            },
        });
        expect(approval.statusCode, approval.body).toBe(200);
        expect(await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(terminal.publicKeyRaw) },
            select: { authenticationEvidence: true, approvalTokenEpoch: true },
        })).toEqual({
            authenticationEvidence: {
                v: 1,
                evidence: [{ kind: "home_method", methodId: "key_challenge" }],
            },
            approvalTokenEpoch: 0,
        });

        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0" });
        const staleEvidenceClaim = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: terminal.publicKeyBase64, claimSecret: claimSecretB64Url },
        });
        expect(staleEvidenceClaim.statusCode, staleEvidenceClaim.body).toBe(409);
        expect(staleEvidenceClaim.json()).toEqual({ error: "credential_authentication_evidence_unavailable" });
        expect((await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(terminal.publicKeyRaw) },
            select: { claimedAt: true },
        }))?.claimedAt).toBeNull();

        harness.resetEnv();
        await auth.signOutEverywhere(account.id);
        const staleEpochClaim = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: terminal.publicKeyBase64, claimSecret: claimSecretB64Url },
        });
        expect(staleEpochClaim.statusCode, staleEpochClaim.body).toBe(409);
        expect(staleEpochClaim.json()).toEqual({ error: "credential_authentication_evidence_unavailable" });
        expect((await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(terminal.publicKeyRaw) },
            select: { claimedAt: true },
        }))?.claimedAt).toBeNull();
        await app.close();
    });

    it.each(["DbNull", "JsonNull"] as const)("refuses classical issuance with retained rotation history and %s proof", async (nullKind) => {
        const account = await createE2eeAccountWithCurrentContentKey();
        await db.account.update({ where: { id: account.id }, data: {
            pqRecoveryHistoryCapsule: new Uint8Array([1]),
            pqRecoveryRotationProofV1: getActivePrismaRuntime()[nullKind],
            accountScopedWriteV2At: new Date(),
        } });
        const token = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge",
            kind: "account", authority: "present_user" });
        const terminal = createTerminalKeypair();
        const app = createTestApp();
        authRoutes(app as any);
        const request = await app.inject({
            method: "POST", url: "/v1/auth/request",
            payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash },
        });
        expect(request.statusCode, request.body).toBe(200);
        const response = await app.inject({
            method: "POST", url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: { publicKey: terminal.publicKeyBase64, responseKind: "dataKey",
                response: createTerminalProvisioningResponse({ kind: "dataKey", recipientPublicKey: terminal.publicKeyRaw }),
            },
        });
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "recipient_key_unavailable", reason: "encryption_inconsistent" });
        expect(await db.terminalAuthRequest.findUniqueOrThrow({
            where: { publicKey: privacyKit.encodeHex(terminal.publicKeyRaw) },
            select: { response: true, approvalTokenEpoch: true },
        })).toEqual({ response: null, approvalTokenEpoch: null });
    });

    it("refuses a token-only terminal approval response for an encrypted Account", async () => {
        const account = await createE2eeAccountWithCurrentContentKey();
        const token = await auth.createToken(account.id, undefined, {
            signIn: "new", signInMethod: "key_challenge", kind: "account", authority: "present_user",
        });
        const terminal = createTerminalKeypair();
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();
        try {
            const request = await app.inject({
                method: "POST", url: "/v1/auth/request",
                payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash },
            });
            expect(request.statusCode, request.body).toBe(200);
            const response = await app.inject({
                method: "POST", url: "/v1/auth/response",
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    publicKey: terminal.publicKeyBase64,
                    responseKind: "tokenOnly",
                    response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: terminal.publicKeyRaw }),
                },
            });
            expect(response.statusCode, response.body).toBe(409);
            expect(response.json()).toEqual({ error: "provisioning_kind_mismatch" });
            expect(await db.terminalAuthRequest.findUniqueOrThrow({
                where: { publicKey: privacyKit.encodeHex(terminal.publicKeyRaw) },
                select: { response: true, responseAccountId: true },
            })).toEqual({ response: null, responseAccountId: null });
            expect(await db.accountSignIn.count({
                where: { accountId: account.id, kind: "terminal" },
            })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("applies the canonical account-mode policy to terminal-v3 approval responses", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge", kind: "account", authority: "present_user" });
        const terminal = createTerminalKeypair();
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const request = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash },
        });
        expect(request.statusCode).toBe(200);

        const mismatched = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "dataKey", recipientPublicKey: terminal.publicKeyRaw }),
                responseKind: "dataKey",
            },
        });
        expect(mismatched.statusCode).toBe(409);
        expect(mismatched.json()).toEqual({ error: "provisioning_kind_mismatch" });

        const malformed = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response: privacyKit.encodeBase64(new TextEncoder().encode("raw legacy secret")),
                responseKind: "tokenOnly",
            },
        });
        expect(malformed.statusCode).toBe(400);
        expect(malformed.json()).toEqual({ error: "invalid_provisioning_response" });

        const response = createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: terminal.publicKeyRaw });
        const nonCanonicalResponse = `${response}=`;
        const nonCanonical = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response: nonCanonicalResponse,
                responseKind: "tokenOnly",
            },
        });
        expect(nonCanonical.statusCode).toBe(400);
        expect(nonCanonical.json()).toEqual({ error: "invalid_provisioning_response" });

        const accepted = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response,
                responseKind: "tokenOnly",
            },
        });
        expect(accepted.statusCode).toBe(200);
        expect(accepted.json()).toEqual({ success: true });

        const repeated = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: { publicKey: terminal.publicKeyBase64, response, responseKind: "tokenOnly" },
        });
        expect(repeated.statusCode).toBe(200);

        const conflicting = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: terminal.publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: terminal.publicKeyRaw }),
                responseKind: "tokenOnly",
            },
        });
        expect(conflicting.statusCode).toBe(409);
        expect(conflicting.json()).toEqual({ error: "already_completed" });
    });

    it("returns one authorized bearer for concurrent claims and rejects the other as consumed", async () => {

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const token = await createPlainApproverToken();

        const { publicKeyRaw, publicKeyBase64 } = createTerminalKeypair();
        const claimSecret = new Uint8Array(randomBytes(32));
        const claimSecretB64Url = encodeBase64Url(claimSecret);
        const claimSecretHash = sha256Base64Url(claimSecret);

        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(createRes.statusCode).toBe(200);

        const approveRes = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw }),
                responseKind: "tokenOnly",
            },
        });
        expect(approveRes.statusCode).toBe(200);

        const claim = () => app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: publicKeyBase64, claimSecret: claimSecretB64Url },
        });
        const responses = await Promise.all([claim(), claim()]);
        expect(responses.map(response => response.statusCode).sort()).toEqual([200, 410]);
        expect(responses.find(response => response.statusCode === 410)?.json()).toEqual({ error: "consumed" });


        await app.close();
    });

    it("rejects setting claimSecretHash on an existing request that was created without one", async () => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const { publicKeyBase64 } = createTerminalKeypair();
        const first = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true },
        });
        expect(first.statusCode).toBe(200);
        expect(first.json()).toEqual({ state: "requested", expiresAt: expect.any(Number) });

        const claimSecret = new Uint8Array(randomBytes(32));
        const claimSecretHash = sha256Base64Url(claimSecret);
        const takeoverAttempt = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(takeoverAttempt.statusCode).toBe(409);
        expect(takeoverAttempt.json()).toEqual({ error: "claim_mismatch" });

        const row = await db.terminalAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(privacyKit.decodeBase64(publicKeyBase64)) },
        });
        expect(row?.claimSecretHash ?? null).toBeNull();

        await app.close();
    });

    it("rejects oversized publicKey inputs without 500s", async () => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const tooLarge = "A".repeat(10_000);
        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: tooLarge, supportsV2: true },
        });
        expect(createRes.statusCode).toBe(401);
        expect(createRes.json()).toEqual({ error: "Invalid public key" });

        const statusRes = await app.inject({
            method: "GET",
            url: `/v1/auth/request/status?publicKey=${encodeURIComponent(tooLarge)}`,
        });
        expect(statusRes.statusCode).toBe(200);
        expect(statusRes.json()).toEqual({ status: "not_found", supportsV2: false });

        const claimRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: tooLarge, claimSecret: tooLarge },
        });
        expect(claimRes.statusCode).toBe(400);

        await app.close();
    });

    it("returns 401 from /v1/auth when base64 decoding fails (no 500)", async () => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: {
                proofSuite: "ed25519",
                challengeId: "not-issued",
                publicKey: "not-base64!!",
                signature: "not-base64!!",
            },
        });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: "Invalid public key" });

        await app.close();
    });

    it("returns 401 from /v1/auth/response when base64 decoding fails (no 500)", async () => {

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const token = await createPlainApproverToken();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: { publicKey: "not-base64!!", response: "hello" },
        });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: "Invalid public key" });

        await app.close();
    });

    it("returns 401 from /v1/auth/request/claim when the claim secret is wrong", async () => {

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const token = await createPlainApproverToken();

        const { publicKeyRaw, publicKeyBase64 } = createTerminalKeypair();
        const claimSecret = new Uint8Array(randomBytes(32));
        const claimSecretHash = sha256Base64Url(claimSecret);

        const createRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash },
        });
        expect(createRes.statusCode).toBe(200);

        await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw }),
                responseKind: "tokenOnly",
            },
        });

        const wrongSecret = encodeBase64Url(new Uint8Array(randomBytes(32)));
        const claimRes = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: publicKeyBase64, claimSecret: wrongSecret },
        });
        expect(claimRes.statusCode).toBe(401);
        expect(claimRes.json()).toEqual({ error: "unauthorized" });

        await app.close();
    });

    it("returns 401 from /v1/auth/request when publicKey is not valid base64 (no 500)", async () => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: "not-base64!!", supportsV2: true },
        });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: "Invalid public key" });

        await app.close();
    });

    it("returns not_found from /v1/auth/request/status when publicKey is not valid base64 (no 500)", async () => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "GET",
            url: "/v1/auth/request/status?publicKey=not-base64!!",
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ status: "not_found", supportsV2: false });

        await app.close();
    });

    it("returns 410 expired from /v1/auth/request/claim when publicKey is not valid base64 (no 500)", async () => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/request/claim",
            payload: { publicKey: "not-base64!!", claimSecret: encodeBase64Url(new Uint8Array(randomBytes(32))) },
        });
        expect(res.statusCode).toBe(410);
        expect(res.json()).toEqual({ error: "expired" });

        await app.close();
    });

    it("requires an updated terminal to approve a claimless request and leaves its poll pending", async () => {
        const app = createTestApp();
        authRoutes(app);
        await app.ready();

        const token = await createPlainApproverToken();
        const { publicKeyRaw, publicKeyBase64 } = createTerminalKeypair();
        const poll = () => app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true },
        });
        const created = await poll();
        expect(created.statusCode).toBe(200);
        expect(created.json()).toEqual({ state: "requested", expiresAt: expect.any(Number) });

        const approval = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: publicKeyBase64,
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw }),
                responseKind: "tokenOnly",
            },
        });
        expect(approval.statusCode).toBe(426);
        expect(approval.json()).toEqual({ error: "terminal_provisioning_update_required" });

        const polled = await poll();
        expect(polled.statusCode).toBe(200);
        expect(polled.json()).toEqual(created.json());
    });

    it("returns only the state when polling a previously approved claimless request", async () => {
        const app = createTestApp();
        authRoutes(app);
        await app.ready();

        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const { publicKeyRaw, publicKeyBase64 } = createTerminalKeypair();
        await inTx(async tx => {
            const row = await tx.terminalAuthRequest.create({ data: {
                publicKey: privacyKit.encodeHex(publicKeyRaw),
                response: createTerminalProvisioningResponse({ kind: "tokenOnly", recipientPublicKey: publicKeyRaw }),
                responseAccountId: account.id,
                supportsV2: true,
            } });
            await createAccountSignInInTx(tx, { id: row.id, accountId: account.id, kind: "terminal" });
        });

        const polled = await app.inject({
            method: "POST",
            url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true },
        });
        expect(polled.statusCode).toBe(200);
        expect(Object.keys(polled.json())).toEqual(["state"]);
        expect(polled.json().state).toBe("authorized");
    });

    it.each([true, false])("refuses Full pairing for a Home-provided computer with allocation named: %s", async named => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();
        const account = await createE2eeAccountWithCurrentContentKey();
        const token = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge", kind: "account", authority: "present_user" });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(42)).publicKey;
        await db.machine.create({ data: { id: machineId, accountId: account.id, installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKey), metadata: "opaque", accessClass: "restricted" } });
        const computer = await db.managedMachine.create({ data: { homeId: serverIdentityId, custodianAccountId: account.id,
            admittedActionRequestId: randomUUID(), admittedInput: {}, enrolledMachineId: machineId, presetId: randomUUID(),
            launch: { contentEncryptionMode: "plain", content: { t: "plain", v: { funding: { kind: "home" } } }, recipients: [] },
            retention: {}, wakeOnAcceptedMessage: false } });
        const terminal = createTerminalKeypair();
        const pairingSecret = new Uint8Array(randomBytes(32));
        const { publicKey: xwing } = await createXWingDraft11Recipient(new Uint8Array(32).fill(43));
        const candidate = tagMachineInstallationPairingCandidateV1({
            candidate: { v: 1, installationId, machineId: randomUUID(), installationMlDsa65Pk: encodeBase64Url(installationKey),
                installationXWingPk: encodeBase64Url(xwing) }, pairingSecret, terminalPublicKey: terminal.publicKeyRaw,
        });
        const requested = await app.inject({ method: "POST", url: "/v1/auth/request", payload: { publicKey: terminal.publicKeyBase64,
            supportsV2: true, claimSecretHash: sha256Base64Url(randomBytes(32)), installationBindingCandidate: candidate } });
        expect(requested.statusCode, requested.body).toBe(200);
        const response = sealTerminalProvisioningV3Response({ pairingSecret, terminalEphemeralPublicKey: terminal.publicKeyRaw,
            createdAtMs: 1_000, expiresAtMs: 61_000, randomBytes }, { type: "dataKey", key: randomBytes(32), contentRoot: randomBytes(32) });
        const answered = await app.inject({ method: "POST", url: "/v1/auth/response", headers: { authorization: `Bearer ${token}` },
            payload: { publicKey: terminal.publicKeyBase64, responseKind: "dataKey", response: privacyKit.encodeBase64(response),
                ...(named ? { admittedManagedMachine: { homeId: serverIdentityId, managedId: computer.id } } : {}) } });
        expect(answered.statusCode, answered.body).toBe(named ? 403 : 409);
        expect(answered.json()).toEqual({ error: named ? "present_user_required" : "enrollment_unavailable" });
        await app.close();
    });

    it.each([
        { pinSupport: false, version: 1 },
        { pinSupport: true, version: 1 },
        { pinSupport: true, version: 3 },
    ])("carries the installation binding to the claiming terminal (pin support $pinSupport, version $version)", async ({ pinSupport, version }) => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();
        const recoverySecret = new Uint8Array(32).fill(41);
        const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
        const accountMlDsa65Pk = encodeBase64Url(accountMlDsa65PublicKey);
        const account = await createE2eeAccountWithCurrentContentKey();
        await db.account.update({ where: { id: account.id }, data: { pqSigningPublicKey: Buffer.from(accountMlDsa65Pk, "base64url") } });
        const token = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge",
            kind: "account", authority: "present_user" });

        const terminal = createTerminalKeypair();
        const pairingSecret = new Uint8Array(randomBytes(32));
        const claimSecret = new Uint8Array(randomBytes(32));
        const { publicKey: xwing } = await createXWingDraft11Recipient(new Uint8Array(32).fill(43));
        const candidate = tagMachineInstallationPairingCandidateV1({
            candidate: {
                v: 1, installationId: "installation-paired", machineId: "machine-paired",
                ...(pinSupport ? { supportsAccountSigningKeyPin: true as const } : {}),
                installationMlDsa65Pk: encodeBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(42)).publicKey),
                installationXWingPk: encodeBase64Url(xwing),
            },
            pairingSecret, terminalPublicKey: terminal.publicKeyRaw,
        });
        const created = await app.inject({
            method: "POST", url: "/v1/auth/request",
            payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash: sha256Base64Url(claimSecret),
                installationBindingCandidate: candidate },
        });
        expect(created.statusCode, created.body).toBe(200);
        const status = await app.inject({ method: "GET", url: `/v1/auth/request/status?publicKey=${encodeURIComponent(terminal.publicKeyBase64)}` });
        expect(status.json()).toEqual({ status: "pending", supportsV2: true, installationBindingCandidate: candidate });

        const payload = readVerifiedMachineInstallationPairingCandidateV1({
            candidate: status.json().installationBindingCandidate, pairingSecret, terminalPublicKey: terminal.publicKeyRaw,
            homeId: serverIdentityId, accountId: account.id,
        });
        expect(payload).not.toBeNull();
        const sign = (machineId: string) => signMachineInstallationBindingV1({
            payload: { ...payload!, machineId }, recoverySecret, accountMlDsa65Pk, randomBytes: length => new Uint8Array(randomBytes(length)),
        });
        const context = { pairingSecret, terminalEphemeralPublicKey: terminal.publicKeyRaw, createdAtMs: 1_000, expiresAtMs: 61_000 };
        const seal = (pin: boolean) => {
            const payload = sealTerminalProvisioningV3Response({ ...context, randomBytes }, {
                type: "dataKey", key: randomBytes(32), contentRoot: randomBytes(32), ...(pin ? { accountMlDsa65PublicKey } : {}),
            });
            return privacyKit.encodeBase64(new Uint8Array(payload));
        };
        const response = seal(pinSupport);
        const respond = (installationBinding: unknown, encryptedResponse = response) => app.inject({
            method: "POST", url: "/v1/auth/response", headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: terminal.publicKeyBase64, responseKind: "dataKey", installationBinding,
                response: encryptedResponse,
            },
        });
        // A binding for a Machine id the terminal never offered is refused before approval.
        const foreign = await respond(await sign("machine-elsewhere"));
        expect(foreign.statusCode, foreign.body).toBe(409);
        expect(foreign.json()).toEqual({ error: "installation_binding_invalid" });

        const approverKey = installationKeyPairFixture(new Uint8Array(32).fill(44));
        const approver = await signMachineInstallationBindingV1({
            payload: { ...payload!, machineId: "approver-machine", installationId: "approver-installation",
                installationMlDsa65Pk: encodeBase64Url(approverKey.publicKey) },
            recoverySecret, accountMlDsa65Pk, randomBytes: length => new Uint8Array(randomBytes(length)),
        });
        if (!approver) throw new Error("Expected the approving computer's signed binding");
        const binding = version === 1 ? await sign("machine-paired") : signMachineInstallationBindingV3({
            payload: payload!,
            approver,
            approverInstallationSecretKey: approverKey.secretKey, signMessage: signMachineInstallationMessage,
        });
        if (!pinSupport) {
            const incompatible = await respond(binding, seal(true));
            expect(incompatible.statusCode, incompatible.body).toBe(400);
            expect(incompatible.json()).toEqual({ error: "invalid_provisioning_response" });
        }
        const approved = await respond(binding);
        expect(approved.statusCode, approved.body).toBe(200);
        const approvalReceipt = { success: true, installationBinding: "stored", machineId: "machine-paired" };
        expect(approved.json()).toEqual(approvalReceipt);
        const repeated = await respond(binding);
        expect(repeated.statusCode, repeated.body).toBe(200);
        expect(repeated.json()).toEqual(approvalReceipt);
        const claimed = await app.inject({
            method: "POST", url: "/v1/auth/request/claim",
            payload: { publicKey: terminal.publicKeyBase64, claimSecret: encodeBase64Url(claimSecret) },
        });
        expect(claimed.statusCode, claimed.body).toBe(200);
        expect(claimed.json()).toMatchObject({ state: "authorized", installationBinding: binding });
        const opened = openTerminalProvisioningV3Response({
            ...context, payload: privacyKit.decodeBase64(claimed.json().response),
            recipientSecretKey: terminal.secretKeyRaw, nowMs: 2_000,
        });
        expect(opened?.type).toBe("dataKey");
        expect(opened?.accountMlDsa65PublicKey).toEqual(pinSupport ? accountMlDsa65PublicKey : undefined);
    });

    it("pairs Full without storing a binding before the Account has post-quantum keys", async () => {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();
        const recoverySecret = new Uint8Array(32).fill(51);
        const accountMlDsa65Pk = encodeBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
        const account = await createE2eeAccountWithCurrentContentKey();
        const token = await auth.createToken(account.id, undefined, { signIn: "new", signInMethod: "key_challenge", kind: "account", authority: "present_user" });
        const terminal = createTerminalKeypair();
        const pairingSecret = new Uint8Array(randomBytes(32));
        const claimSecret = new Uint8Array(randomBytes(32));
        const { publicKey: xwing } = await createXWingDraft11Recipient(new Uint8Array(32).fill(53));
        const candidate = tagMachineInstallationPairingCandidateV1({
            candidate: {
                v: 1, installationId: "installation-unenrolled", machineId: "machine-unenrolled",
                installationMlDsa65Pk: encodeBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(52)).publicKey),
                installationXWingPk: encodeBase64Url(xwing),
            },
            pairingSecret, terminalPublicKey: terminal.publicKeyRaw,
        });
        const created = await app.inject({
            method: "POST", url: "/v1/auth/request",
            payload: { publicKey: terminal.publicKeyBase64, supportsV2: true, claimSecretHash: sha256Base64Url(claimSecret),
                installationBindingCandidate: candidate },
        });
        expect(created.statusCode, created.body).toBe(200);
        const payload = readVerifiedMachineInstallationPairingCandidateV1({
            candidate, pairingSecret, terminalPublicKey: terminal.publicKeyRaw, homeId: serverIdentityId, accountId: account.id,
        });
        const binding = await signMachineInstallationBindingV1({
            payload: payload!, recoverySecret, accountMlDsa65Pk, randomBytes: length => new Uint8Array(randomBytes(length)),
        });
        const approved = await app.inject({
            method: "POST", url: "/v1/auth/response", headers: { authorization: `Bearer ${token}` },
            payload: {
                publicKey: terminal.publicKeyBase64, responseKind: "dataKey", installationBinding: binding,
                response: createTerminalProvisioningResponse({ kind: "dataKey", recipientPublicKey: terminal.publicKeyRaw }),
            },
        });
        expect(approved.statusCode, approved.body).toBe(200);
        expect(approved.json()).toEqual({ success: true });
        const claimed = await app.inject({
            method: "POST", url: "/v1/auth/request/claim",
            payload: { publicKey: terminal.publicKeyBase64, claimSecret: encodeBase64Url(claimSecret) },
        });
        expect(claimed.statusCode, claimed.body).toBe(200);
        expect(claimed.json()).not.toHaveProperty("installationBinding");
    });
});
