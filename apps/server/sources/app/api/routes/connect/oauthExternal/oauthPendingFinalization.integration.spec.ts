import { signExternalOAuthFinalize } from "../testkit/externalOAuthFinalizeProof";
import Fastify from "fastify";
import type { Fastify as ServerApp } from "../../../types";
import tweetnacl from "tweetnacl";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The GitHub endpoints and avatar host are faked through the global fetch stub below.
vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import * as privacyKit from "privacy-kit";
import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { resolveLightPublicFilesDir } from "@/flavors/light/files";
import * as publicFiles from "@/storage/blob/files";
import { logger } from "@/utils/logging/log";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { encryptString } from "@/modules/encrypt";
import { resolveOAuthRuntimeById } from "@/app/auth/providers/identityProviderCatalog";
import { deleteAccountFixtures } from "@/testkit/deleteAccountFixtures";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerExternalConnectFinalizeRoute } from "./registerExternalConnectFinalizeRoute";
import { registerExternalAuthFinalizeRoute } from "./registerExternalAuthFinalizeRoute";
import { registerExternalAuthFinalizeKeylessRoute } from "./registerExternalAuthFinalizeKeylessRoute";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from "@happier-dev/protocol/auth/keyChallenge";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import { auth } from "@/app/auth/auth";
import type { AuthTokenAuthenticationEvidenceV1 } from "@happier-dev/protocol";
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";
import { digestTeamInvitationToken, mintTeamInvitationToken } from "@/app/teams/invitations/token";
import { finalizeConfirmedTeamSeatRequestInTx } from "@/app/teams/memberships/membershipService";

describe("OAuth pending finalization mutation boundary", () => {
    let harness: LightSqliteHarness | undefined;
    const apps: ServerApp[] = [];
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-oauth-finalization-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
        });
    }, 120_000);
    afterEach(async () => {
        await Promise.all(apps.splice(0).map((app) => app.close()));
        vi.unstubAllGlobals();
        if (!harness) return;
        harness.resetEnv();
        await db.homeGovernancePolicy.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.teamMembership.deleteMany();
        await db.teamExternalGroupBinding.deleteMany();
        await db.teamIdentityConnection.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await db.team.deleteMany();
        await db.repeatKey.deleteMany();
        await db.session.deleteMany();
        await db.uploadedFile.deleteMany();
        await deleteAccountFixtures();
        await rm(join(resolveLightPublicFilesDir(process.env), "public", "users"), { recursive: true, force: true });
    });
    afterAll(async () => { await harness?.close(); });

    async function fixture(
        mode: "connect" | "keyed" | "keyless" = "connect",
        options: Readonly<{
            providerId?: "github" | "oidc-test";
            profile?: Readonly<Record<string, unknown>>;
            initiatingEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
            providerReset?: boolean;
            /** Mirrors a provider whose access token is identity-proof-only (`accessTokenCustody`). */
            omitAccessToken?: boolean;
            username?: string;
            freshKeyless?: boolean;
            omitUsername?: boolean;
            manualUsername?: boolean;
            freshKeyed?: boolean;
            tokenEpoch?: number;
        }> = {},
    ) {
        const providerId = options.providerId ?? "github";
        const profile = options.profile ?? { id: 987, login: "octocat" };
        harness!.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            GITHUB_CLIENT_ID: "client",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://home.example.test/v1/oauth/github/callback",
            AUTH_SIGNUP_PROVIDERS: providerId,
            ...(options.providerReset ? {
                HAPPIER_FEATURE_AUTH_RECOVERY__PROVIDER_RESET_ENABLED: "1",
            } : {}),
            ...(providerId === "oidc-test" ? {
                AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([{
                    id: providerId,
                    type: "oidc",
                    displayName: "OIDC Test",
                    issuer: "https://issuer.example.test",
                    clientId: "cid",
                    clientAuthenticationMethod: "client_secret_post",
                    clientSecret: "secret",
                    redirectUrl: `https://home.example.test/v1/oauth/${providerId}/callback`,
                }]),
            } : {}),
            ...(mode === "keyless" ? {
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: "1",
                HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: providerId,
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            } : {}),
        });
        const runtime = (await resolveOAuthRuntimeById(process.env, providerId))!;
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(19));
        const publicKeyHex = privacyKit.encodeHex(new Uint8Array(keyPair.publicKey));
        const proof = "test-proof";
        const hasCurrentKeyChallengeEvidence = options.initiatingEvidence?.some(
            (evidence) => evidence.kind === "home_method" && evidence.methodId === "key_challenge",
        ) === true;
        const account = await db.account.create({ data: {
            publicKey: mode === "keyed"
                ? (options.providerReset ? "replaced-public-key" : publicKeyHex)
                : hasCurrentKeyChallengeEvidence
                    ? publicKeyHex
                    : null,
            encryptionMode: hasCurrentKeyChallengeEvidence ? "e2ee" : "plain",
        } });
        if (options.providerReset) {
            await db.accountIdentity.create({ data: {
                accountId: account.id,
                provider: providerId,
                providerUserId: providerId === "github" ? "987" : "subject-987",
                providerLogin: "octocat",
            } });
        }
        if (mode === "keyless" && !options.freshKeyless) {
            await db.accountIdentity.create({
                data: {
                    accountId: account.id,
                    provider: providerId,
                    providerUserId: providerId === "github" ? "987" : "subject-987",
                    providerLogin: "octocat",
                },
            });
        }
        const pending = "oauth_pending_connectMutation1";
        const prefix = mode === "connect"
            ? ["user", account.id, "connect", providerId, "pending", pending]
            : ["auth", "external", providerId, "pending_v2", pending];
        await db.repeatKey.create({ data: { key: pending, expiresAt: new Date(Date.now() + 60_000), value: JSON.stringify({
            flow: mode === "connect" ? "connect" : "auth", provider: providerId,
            ...(mode === "connect" ? { userId: account.id } : {
                v: 2,
                proofHash: createHash("sha256").update(proof, "utf8").digest("hex"),
            }),
            securityBinding: { provider: runtime.reference, purpose: null, connection: null, admission: null },
            ...(mode === 'connect' && options.manualUsername ? {} : { suggestedUsername: 'octocat' }),
            ...(options.omitAccessToken ? {} : {
                accessTokenEnc: privacyKit.encodeBase64(
                    encryptString(mode === "connect" ? prefix : [...prefix, "token"], "token"),
                ),
            }),
            profileEnc: privacyKit.encodeBase64(encryptString([...prefix, "profile"], JSON.stringify({
                ...profile, avatar_url: "https://avatar.example.test/image", name: "Octocat" }))),
        }) } });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        // Supply the authenticated transport principal; all catalog and identity logic stays real.
        app.decorate("authenticate", async (request: {
            userId: string;
            authAuthority?: "present_user";
            authTokenKind?: "account";
            authTokenEpoch?: number;
            authTokenAuthenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
        }) => {
            request.userId = account.id;
            request.authAuthority = "present_user";
            request.authTokenKind = "account";
            request.authTokenEpoch = options.tokenEpoch ?? 0;
            request.authTokenAuthenticationEvidence = options.initiatingEvidence;
        });
        if (mode === "connect") registerExternalConnectFinalizeRoute(app);
        else if (mode === "keyed") registerExternalAuthFinalizeRoute(app);
        else registerExternalAuthFinalizeKeylessRoute(app);
        apps.push(app);
        await app.ready();
        if (options.freshKeyed) await db.account.delete({ where: { id: account.id } });
        const submit = async (resetConfirmation?: "preview" | number) => app.inject({ method: "POST",
            url: mode === "connect"
                ? `/v1/connect/external/${providerId}/finalize`
                : mode === "keyed"
                    ? `/v1/auth/external/${providerId}/finalize`
                    : `/v1/auth/external/${providerId}/finalize-keyless`,
            payload: {
                pending,
                ...(options.omitUsername ? {} : { username: options.username ?? "octocat" }),
                ...(mode === "connect" ? {} : { proof }),
                ...(options.providerReset ? { reset: true } : {}),
                ...(resetConfirmation === undefined ? {} : { resetConfirmation }),
                ...(mode === "keyed" ? await signExternalOAuthFinalize({ providerId, pending, signingKeyPair: keyPair,
                    ...(options.omitUsername ? {} : { username: options.username ?? "octocat" }),
                    ...(options.providerReset ? { reset: true as const } : {}), resetConfirmation }) : {}),
            },
        });
        return { account, pending, submit };
    }

    it.each([
        { mode: 'connect', freshKeyed: false },
        { mode: 'keyed', freshKeyed: false },
        { mode: 'keyed', freshKeyed: true },
        { mode: 'keyless', freshKeyed: false },
    ] as const)(
        'protects a deliberately selected username during $mode finalization (fresh keyed $freshKeyed)', async ({ mode, freshKeyed }) => {
            const { submit } = await fixture(mode, { freshKeyless: true, manualUsername: true, freshKeyed });
            vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
            const response = await submit();
            expect(response.statusCode, response.body).toBe(200);
            const identity = await db.accountIdentity.findFirstOrThrow({ where: { provider: 'github', providerUserId: '987' } });
            expect(await db.account.findUniqueOrThrow({ where: { id: identity.accountId },
                select: { username: true, usernameAutoFillEnabled: true } }))
                .toEqual({ username: 'octocat', usernameAutoFillEnabled: false });
        },
    );

    it.each(['connect', 'keyed', 'keyless'] as const)(
        'keeps a provider-only username suggestion automatic during %s finalization', async mode => {
            const { submit } = await fixture(mode, { freshKeyless: true, omitUsername: mode !== 'connect' });
            vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
            const response = await submit();
            expect(response.statusCode, response.body).toBe(200);
            const identity = await db.accountIdentity.findFirstOrThrow({ where: { provider: 'github', providerUserId: '987' } });
            expect(await db.account.findUniqueOrThrow({ where: { id: identity.accountId },
                select: { username: true, usernameAutoFillEnabled: true } }))
                .toEqual({ username: 'octocat', usernameAutoFillEnabled: true });
        },
    );

    it.each([
        { username: 'octocat', expectedAutoFill: true },
        { username: 'chosen-name', expectedAutoFill: false },
    ])('preserves reset transfer intent unless a different username was chosen: $username', async ({ username, expectedAutoFill }) => {
        const { account, submit } = await fixture('keyed', { providerReset: true, username });
        await db.account.update({ where: { id: account.id }, data: { username: 'octocat' } });
        vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
        const response = await submit();
        expect(response.statusCode, response.body).toBe(200);
        const identity = await db.accountIdentity.findFirstOrThrow({ where: { provider: 'github', providerUserId: '987' } });
        expect(identity.accountId).not.toBe(account.id);
        expect(await db.account.findUniqueOrThrow({ where: { id: identity.accountId },
            select: { username: true, usernameAutoFillEnabled: true } }))
            .toEqual({ username, usernameAutoFillEnabled: expectedAutoFill });
    });

    it.each(['connect', 'keyed', 'keyless'] as const)(
        'refuses a reserved username during %s finalization before consuming the continuation', async mode => {
            const { account, pending, submit } = await fixture(mode, { username: 'admin', freshKeyless: true });
            const response = await submit();
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: 'invalid-username' });
            expect(await db.repeatKey.findUnique({ where: { key: pending } })).not.toBeNull();
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).username).toBeNull();
        },
    );

    it.each(["connect", "keyed"] as const)(
        "finalizes a %s continuation that retains no access token",
        async (mode) => {
            // An identity-proof-only provider persists none, and the finalizer must still
            // link the identity rather than refuse the continuation as unreadable.
            const { pending, submit } = await fixture(mode, { omitAccessToken: true });
            vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
            const response = await submit();
            expect(response.statusCode, response.body).toBe(200);
            expect(await db.accountIdentity.count()).toBe(1);
            expect(await db.repeatKey.findUnique({ where: { key: pending } })).toBeNull();
        },
    );

    it("consumes a stale provider pending without linking an identity", async () => {
        const { account, pending, submit } = await fixture("connect", { providerId: "oidc-test" });
        const config = JSON.parse(process.env.AUTH_PROVIDERS_CONFIG_JSON!) as Record<string, unknown>[];
        process.env.AUTH_PROVIDERS_CONFIG_JSON = JSON.stringify(config.map((provider) => ({
            ...provider,
            clientSecret: "rotated",
        })));

        const response = await submit();

        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "auth_provider_configuration_changed" });
        await expect(db.accountIdentity.count()).resolves.toBe(0);
        await expect(db.account.count()).resolves.toBe(1);
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.not.toBeNull();
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.toBeNull();
    });

    async function listAvatarFiles(): Promise<string[]> {
        const files = await readdir(resolveLightPublicFilesDir(process.env), { recursive: true, withFileTypes: true });
        return files.filter((entry) => entry.isFile() && entry.name.startsWith("avatar"))
            .map((entry) => join(entry.parentPath, entry.name));
    }

    function createAvatarPng() {
        return sharp({ create: { width: 2, height: 2, channels: 3, background: "#336699" } }).png().toBuffer();
    }

    it.each(["connect", "keyed", "keyless"] as const)("keeps only the committed avatar after duplicate %s finalization", async (mode) => {
        const { pending, submit } = await fixture(mode, { freshKeyless: mode === "keyless" });
        const png = await createAvatarPng();
        let arrivals = 0;
        let release!: () => void;
        const bothArrived = new Promise<void>((resolve) => { release = resolve; });
        // Remote avatar HTTP is the only substituted boundary. It holds both
        // requests after initial pending validation and before the mutation transaction.
        vi.stubGlobal("fetch", async () => {
            arrivals += 1;
            if (arrivals === 2) release();
            await bothArrived;
            return new Response(png, { headers: { "content-type": "image/png" } });
        });
        const responses = await Promise.all([submit(), submit()]);
        expect(responses.map((response) => response.statusCode).sort(), responses.map((response) => response.statusCode === 200 ? "success" : response.body).join("\n")).toEqual([200, 400]);
        expect(responses.find((response) => response.statusCode === 400)?.json()).toEqual({ error: "invalid-pending" });
        const identity = await db.accountIdentity.findFirstOrThrow();
        expect(await db.accountIdentity.count()).toBe(1);
        expect(await db.repeatKey.findUnique({ where: { key: pending } })).toBeNull();
        const avatar = await db.uploadedFile.findFirstOrThrow({ where: { accountId: identity.accountId } });
        expect(await db.uploadedFile.count()).toBe(1);
        expect(await listAvatarFiles()).toEqual([join(resolveLightPublicFilesDir(process.env), avatar.path)]);
    });

    it("discards the prepared avatar when credential replacement rolls back the identity link", async () => {
        const { account, pending, submit } = await fixture("connect", { tokenEpoch: 1 });
        const png = await createAvatarPng();
        vi.stubGlobal("fetch", async () => new Response(png, { headers: { "content-type": "image/png" } }));

        const response = await submit();

        expect(response.statusCode, response.body).toBe(401);
        expect(response.json()).toEqual({ error: "Invalid token" });
        expect(await db.accountIdentity.count()).toBe(0);
        expect(await db.uploadedFile.count()).toBe(0);
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { avatar: true } })).toEqual({ avatar: null });
        expect(await db.repeatKey.findUnique({ where: { key: pending } })).not.toBeNull();
        expect(await listAvatarFiles()).toEqual([]);
    });

    it("preserves the original credential refusal when file cleanup is unavailable", async () => {
        const { submit } = await fixture("connect", { tokenEpoch: 1 });
        const png = await createAvatarPng();
        vi.stubGlobal("fetch", async () => new Response(png, { headers: { "content-type": "image/png" } }));
        const removeBlob = vi.spyOn(publicFiles, "deletePublicFile").mockRejectedValue(new Error("storage unavailable"));
        const warn = vi.spyOn(logger, "warn");
        try {
            const response = await submit();

            expect(response.statusCode, response.body).toBe(401);
            expect(response.json()).toEqual({ error: "Invalid token" });
            expect(await db.uploadedFile.count()).toBe(0);
            expect(await listAvatarFiles()).toHaveLength(1);
            expect(warn.mock.calls.some(([entry]) => (entry as { module?: string })?.module === "account-avatar")).toBe(true);
        } finally {
            removeBlob.mockRestore();
            warn.mockRestore();
        }
    });

    it("publishes provider replacement to each remaining Home administrator exactly once", async () => {
        const { account: replaced, submit } = await fixture("keyed", { providerReset: true });
        await db.account.update({ where: { id: replaced.id }, data: { homeRole: "owner" } });
        const administrator = await db.account.create({ data: {
            homeRole: "admin",
            encryptionMode: "plain",
        } });
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

        const response = await submit();

        expect(response.statusCode, response.body).toBe(200);
        const replacement = await db.account.findFirstOrThrow({
            where: { id: { notIn: [replaced.id, administrator.id] } },
        });
        expect(await db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: administrator.id,
            kind: "account",
            entityId: HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
        } } })).toMatchObject({
            cursor: administrator.seq + 1,
            hint: { homeGovernance: { v: 1, facet: "roster", sessionVisibilityChangedAtCursor: null } },
        });
        // The replacement also receives its canonical username publication;
        // its Home change need not be the first item in that Account's feed.
        expect(await db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: replacement.id,
            kind: "account",
            entityId: HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
        } } })).toMatchObject({
            cursor: expect.any(Number),
            hint: { homeGovernance: { v: 1, facet: "roster", sessionVisibilityChangedAtCursor: null } },
        });
    });

    it("keeps the verified provider return usable while reset confirmation is open", async () => {
        const { account, pending, submit } = await fixture("keyed", { providerReset: true });
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

        const preview = await submit("preview");
        expect(preview.statusCode, preview.body).toBe(409);
        expect(preview.json()).toEqual({ error: "provider_reset_confirmation_required", teamArtifactCustodyLossCount: 0 });
        expect(await db.repeatKey.findUnique({ where: { key: pending } })).not.toBeNull();
        expect(await db.accountIdentity.findFirst({ where: { accountId: account.id } })).not.toBeNull();

        const confirmed = await submit(0);
        expect(confirmed.statusCode, confirmed.body).toBe(200);
        expect(await db.repeatKey.findUnique({ where: { key: pending } })).toBeNull();
    });

    it("refuses a provider reset of a suspended Account after complete proof", async () => {
        const { account: replaced, pending, submit } = await fixture("keyed", { providerReset: true });
        await db.account.update({
            where: { id: replaced.id },
            data: { homeRole: "owner", status: "suspended" },
        });
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

        const response = await submit();

        // A Home hold survives provider recovery: no replacement Account, no
        // transferred Home role, and no present-user credential.
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: "account-disabled" });
        await expect(db.account.count()).resolves.toBe(1);
        await expect(db.account.findUniqueOrThrow({
            where: { id: replaced.id },
            select: { status: true, homeRole: true },
        })).resolves.toEqual({ status: "suspended", homeRole: "owner" });
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.not.toBeNull();
    });

    it("keeps the one-shot pending proof when the replaced Account disappears before the reset transaction", async () => {
        const { account: replaced, pending, submit } = await fixture("keyed", { providerReset: true });
        let removed = false;
        // Avatar retrieval is the genuine external boundary between the route's
        // optimistic identity read and its serializable replacement transaction.
        vi.stubGlobal("fetch", async () => {
            if (!removed) {
                removed = true;
                await db.accountIdentity.deleteMany({ where: { accountId: replaced.id } });
                await db.account.delete({ where: { id: replaced.id } });
            }
            return new Response(null, { status: 404 });
        });

        const response = await submit();

        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "provider-already-linked", provider: "github" });
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.not.toBeNull();
        await expect(db.account.count()).resolves.toBe(0);
    });

    it("rolls back a provider reset when retirement refuses to remove the last active Home owner", async () => {
        const { account: replaced, pending, submit } = await fixture("keyed", { providerReset: true });
        const owner = await db.account.update({
            where: { id: replaced.id },
            data: { homeRole: "owner", username: "octocat" },
        });
        const team = await db.team.create({ data: { name: "Owner's Team" } });
        const membership = await db.teamMembership.create({
            data: { accountId: owner.id, teamId: team.id, role: "owner" },
        });
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

        // Construct the otherwise unreachable refusal with the real storage
        // engine: the replacement exists, but it cannot be the surviving owner.
        await db.$executeRaw`CREATE TRIGGER demote_oauth_replacement_owner
            AFTER INSERT ON Account WHEN NEW.homeRole = 'owner'
            BEGIN UPDATE Account SET homeRole = 'member' WHERE id = NEW.id; END`;
        let response: Awaited<ReturnType<typeof submit>>;
        try {
            response = await submit();
        } finally {
            await db.$executeRaw`DROP TRIGGER demote_oauth_replacement_owner`;
        }

        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "home_owner_transfer_required" });
        await expect(db.account.findMany()).resolves.toEqual([owner]);
        await expect(db.teamMembership.findUnique({ where: { id: membership.id } })).resolves.toEqual(membership);
        await expect(db.accountIdentity.findFirst({ where: { provider: "github", providerUserId: "987" } }))
            .resolves.toMatchObject({ accountId: owner.id });
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.not.toBeNull();

        const retry = await submit();
        expect(retry.statusCode, retry.body).toBe(200);
    });

    it("rolls back provider replacement when the replacement credential cannot be minted", async () => {
        const { account: replaced, pending, submit } = await fixture("keyed", { providerReset: true });
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
        // Make only the replacement row non-mintable at the real persistence
        // boundary. The route must not publish any earlier replacement effect
        // when its final credential cannot be produced.
        await db.$executeRawUnsafe(`CREATE TRIGGER disable_oauth_replacement_account
            AFTER INSERT ON Account
            BEGIN UPDATE Account SET status = 'disabled' WHERE id = NEW.id; END`);
        let response: Awaited<ReturnType<typeof submit>>;
        try {
            response = await submit();
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER disable_oauth_replacement_account");
        }

        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: "account-disabled" });
        await expect(db.account.findUnique({ where: { id: replaced.id } })).resolves.toEqual(replaced);
        await expect(db.accountIdentity.findFirst({
            where: { accountId: replaced.id, provider: "github", providerUserId: "987" },
        })).resolves.not.toBeNull();
        await expect(db.account.count()).resolves.toBe(1);
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.not.toBeNull();
    });

    it("allows only one concurrent use of a keyless pending proof", async () => {
        const { pending, submit } = await fixture("keyless");
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
        const responses = await Promise.all([submit(), submit()]);
        expect(
            responses.map((response) => response.statusCode).sort(),
            JSON.stringify(responses.map((response) => response.json())),
        ).toEqual([200, 400]);
        expect(await db.accountIdentity.count()).toBe(1);
        expect(await db.repeatKey.findUnique({ where: { key: pending } })).toBeNull();
    });

    it("rejects keyed OAuth finalization when persisted Home policy disables the provider", async () => {
        const { account, pending, submit } = await fixture("keyed");
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] },
        } });

        const response = await submit();

        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: "signup-provider-disabled" });
        await expect(db.accountIdentity.count({ where: { accountId: account.id } })).resolves.toBe(0);
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.not.toBeNull();
    });

    it("refreshes an existing keyless identity through the bound provider before minting the token", async () => {
        const { account, submit } = await fixture("keyless", {
            providerId: "oidc-test",
            profile: { sub: "subject-987", preferred_username: "renamed-octocat" },
        });

        const response = await submit();

        expect(response.statusCode, response.body).toBe(200);
        await expect(db.accountIdentity.findFirstOrThrow({
            where: { accountId: account.id, provider: "oidc-test" },
            select: { providerLogin: true },
        })).resolves.toEqual({ providerLogin: "renamed-octocat" });
    });

    it("rolls back keyed Account changes and pending consumption when identity storage fails", async () => {
        const { account, pending, submit } = await fixture("keyed");
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
        await db.$executeRawUnsafe(`CREATE TRIGGER fail_oauth_identity_insert
            BEFORE INSERT ON AccountIdentity WHEN NEW.provider = 'github'
            BEGIN SELECT RAISE(ABORT, 'identity storage unavailable'); END`);
        let response: Awaited<ReturnType<typeof submit>>;
        try {
            response = await submit();
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER fail_oauth_identity_insert");
        }

        expect(response.statusCode).toBe(500);
        expect(await db.account.findUnique({ where: { id: account.id } })).toEqual(account);
        expect(await db.accountIdentity.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.repeatKey.findUnique({ where: { key: pending } })).not.toBeNull();
    });

    /**
     * A Team admission carried on the Home's OWN provider. `providerOrigin: "home"`
     * means the method is one of this Home's authentication methods, so the Home
     * method decision still applies to it; only a Team-owned connection replaces it.
     */
    async function homeOwnedTeamAdmissionFixture(mode: "connect" | "keyed" | "keyless" = "connect") {
        const { account, pending, submit } = await fixture(mode, { freshKeyed: mode === "keyed", freshKeyless: mode === "keyless" });
        const team = await db.team.create({ data: { name: "Home-provider Team", admissionMode: "invite_only" } });
        if (mode === "connect") {
            await db.teamMembership.create({ data: {
                teamId: team.id, accountId: account.id, role: "member", status: "active",
            } });
        }
        const token = mintTeamInvitationToken();
        const invitation = await db.teamInvitation.create({ data: {
            teamId: team.id,
            tokenHash: Uint8Array.from(digestTeamInvitationToken(token)),
            role: "member",
            historyAccess: "from_membership",
            expiresAt: new Date(Date.now() + 60_000),
        } });
        const runtime = (await resolveOAuthRuntimeById(process.env, "github"))!;
        const existing = await db.repeatKey.findUniqueOrThrow({ where: { key: pending } });
        const value = JSON.parse(existing.value);
        await db.repeatKey.update({ where: { key: pending }, data: { value: JSON.stringify({
            ...value,
            securityBinding: {
                provider: runtime.reference,
                purpose: "team_admission",
                connection: null,
                admission: {
                    kind: "team_invitation",
                    teamId: team.id,
                    providerId: "github",
                    providerOrigin: "home",
                    connectionId: null,
                    connectionRevision: null,
                    admissionMode: "invite_only",
                    invitationId: invitation.id,
                    tokenHash: Buffer.from(digestTeamInvitationToken(token)).toString("hex"),
                },
            },
        }) } });
        return { account, pending, submit, team, invitation };
    }

    it.each(["keyed", "keyless"] as const)("completes %s signup while a paid Team seat is pending", async mode => {
        const { pending, submit, team, invitation } = await homeOwnedTeamAdmissionFixture(mode);
        vi.stubEnv("HAPPIER_FEATURE_PLANS__ENABLED", "true");
        vi.stubEnv("HAPPIER_PLANS__CONFIG", "cloud");
        vi.stubEnv("POLAR_ACCESS_TOKEN", "test-token");
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
        await db.team.update({ where: { id: team.id }, data: { paidSeats: 1 } });
        const accountCountBefore = await db.account.count();
        try {
            const response = await submit();

            expect(response.statusCode, response.body).toBe(200);
            const credential = await auth.verifyToken(response.json().token);
            const accountId = credential?.userId;
            expect(accountId).toBeDefined();
            if (!accountId) throw new Error("Missing signup credential");
            expect(await db.account.count()).toBe(accountCountBefore + 1);
            await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.toBeNull();
            await expect(db.teamInvitation.findUnique({ where: { id: invitation.id } })).resolves.toMatchObject({
                acceptedAt: expect.any(Date), acceptedByAccountId: accountId,
            });
            const requests = await db.teamSeatRequest.findMany({ where: { teamId: team.id, accountId } });
            expect(requests).toMatchObject([{ invitationId: invitation.id, status: "pending_approval" }]);
            const membership = () => db.teamMembership.findUnique({ where: { teamId_accountId: { teamId: team.id, accountId } } });
            expect(await membership()).toBeNull();

            await db.teamSeatRequest.update({ where: { id: requests[0].id }, data: { status: "pending_confirmation" } });
            await inTx(tx => finalizeConfirmedTeamSeatRequestInTx(tx, {
                requestId: requests[0].id, teamId: team.id, accountId, requestedRole: "member",
                confirmedPlan: { paidSeats: 1, planEndsAt: null },
            }));
            expect(await membership()).toMatchObject({ role: "member", status: "active" });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("admits a Team admission on a Home-owned provider while that Home method stays enabled", async () => {
        const { account, pending, submit } = await homeOwnedTeamAdmissionFixture();
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

        const response = await submit();

        expect(response.statusCode, response.body).toBe(200);
        await expect(db.accountIdentity.count({ where: { accountId: account.id, provider: "github" } })).resolves.toBe(1);
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.toBeNull();
    });

    it("refuses a Team admission on a Home-owned provider once the Home disables that method", async () => {
        const { account, pending, submit } = await homeOwnedTeamAdmissionFixture();
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] },
        } });
        vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));

        const response = await submit();

        // A Team invitation does not widen the Home's own authentication methods:
        // the ordinary gate still owns a Home-origin provider.
        expect(response.statusCode, response.body).toBe(400);
        expect(response.json()).toEqual({ error: "invalid-pending" });
        await expect(db.accountIdentity.count({ where: { accountId: account.id, provider: "github" } })).resolves.toBe(0);
        await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.not.toBeNull();
    });

    it("links a Team-owned provider to the existing Account, and the Team can require it across renewals of the credential", async () => {
        const initiatingEvidence = [{ kind: "home_method", methodId: "key_challenge" }] as const;
        const { account, pending } = await fixture("connect", { initiatingEvidence });
        harness!.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" });
        const team = await db.team.create({ data: { name: "Linked Team", admissionMode: "invite_only" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member", status: "active" } });
        const provider = await db.identityProviderInstance.create({ data: {
            kind: "oidc", ownerTeamId: team.id, displayName: "Team SSO", enabled: true, firstEnabledAt: new Date(),
            config: { v: 1, kind: "oidc", issuer: "https://id.example.test", clientId: "client", clientAuthenticationMethod: "client_secret_post", scopes: "openid", httpTimeoutSeconds: 30,
                claims: { login: "preferred_username", email: "email", groups: "groups" },
                allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null } },
        } });
        await db.identityProviderInstance.update({ where: { id: provider.id }, data: {
            encryptedSecrets: encryptString(["storage", "identity_provider_instance", provider.id, "oidc", "secrets", "v1"], JSON.stringify({ v: 1, kind: "oidc", clientSecret: "secret" })),
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: provider.id, enabled: true, firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: "oidc" },
            settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
        } });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            teamProviderPolicy: {
                v: 1,
                allowedTeamProviderKinds: ["oidc"],
                teamJitAllowed: false,
                approvedGitHubEnterpriseOrigins: [],
            },
        } });
        await db.team.update({ where: { id: team.id }, data: {
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "team_connection", connectionId: connection.id }] },
        } });
        const runtime = await resolveOAuthRuntimeById(process.env, provider.id, { kind: "team", teamId: team.id });
        expect(runtime).not.toBeNull();
        const prefix = ["user", account.id, "connect", provider.id, "pending", pending];
        await db.repeatKey.update({ where: { key: pending }, data: { value: JSON.stringify({
            flow: "connect", provider: provider.id, userId: account.id,
            securityBinding: { provider: runtime!.reference, purpose: "team_admission", connection: { id: connection.id, revision: connection.revision }, admission: null },
            accessTokenEnc: privacyKit.encodeBase64(encryptString(prefix, "token")),
            profileEnc: privacyKit.encodeBase64(encryptString([...prefix, "profile"], JSON.stringify({ sub: "team-subject", preferred_username: "octocat" }))),
        }) } });
        const response = await apps[0].inject({ method: "POST", url: `/v1/connect/external/${provider.id}/finalize`, payload: { pending, username: "octocat" } });
        expect(response.statusCode, response.body).toBe(200);
        const credential = await auth.verifyToken(response.json().token);
        expect(credential?.userId).toBe(account.id);
        expect(credential?.authenticationEvidence).toEqual([
            ...initiatingEvidence,
            expect.objectContaining({ kind: "provider", providerId: provider.id, teamConnectionId: connection.id }),
        ]);
        expect(await db.account.count()).toBe(1);
        expect(await db.accountIdentity.findFirst({ where: { accountId: account.id, provider: provider.id } })).toMatchObject({ providerUserId: "team-subject" });

        // The person's device renews this credential with its key. What the company sign-in proved has to stay with it.
        const signing = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(19));
        const contentPublicKey = tweetnacl.box.keyPair().publicKey;
        const contentPublicKeySig = signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey });
        await db.account.update({ where: { id: account.id }, data: { contentPublicKey: Buffer.from(contentPublicKey), contentPublicKeySig: Buffer.from(contentPublicKeySig) } });
        await db.teamMembership.updateMany({ where: { teamId: team.id }, data: { role: "owner" } });
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: getActivePrismaRuntime().DbNull } });
        const author = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: author.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }) } });
        await db.sessionGrant.create({ data: { principalKind: "team", sessionId: session.id, teamId: team.id, accessLevel: "view", effectiveAt: new Date(0) } });
        const home = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(home);
        enableAuthentication(home);
        (await import("@/app/api/routes/auth/authRoutes")).authRoutes(home);
        (await import("@/app/teams/registerTeamRoutes")).registerTeamRoutes(home);
        (await import("@/app/api/routes/session/sessionRoutes")).sessionRoutes(home);
        apps.push(home);
        const signInWithKey = async (replaces?: string) => {
            const issued = await home.inject({ method: "POST", url: "/v1/auth/challenge", payload: { expectedAccountId: account.id } });
            const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
            const { origin, serverIdentityId } = challenge.audience;
            const signed = await home.inject({ method: "POST", url: "/v1/auth",
                ...(replaces ? { headers: { authorization: `Bearer ${replaces}` } } : {}),
                payload: {
                    proofSuite: "ed25519", challengeId: challenge.challengeId, expectedAccountId: account.id,
                    publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)),
                    signature: privacyKit.encodeBase64(new Uint8Array(tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
                        proofSuite: "ed25519", purpose: "account", credentialKind: "account", locator: signing.publicKey,
                        challenge: { ...challenge, audience: { origin, serverIdentityId: serverIdentityId! }, expectedAccountId: account.id },
                    }), signing.secretKey))),
                    contentPublicKey: privacyKit.encodeBase64(new Uint8Array(contentPublicKey)),
                    contentPublicKeySig: privacyKit.encodeBase64(new Uint8Array(contentPublicKeySig)),
                } });
            expect(signed.statusCode, signed.body).toBe(200);
            return signed.json().token as string;
        };
        const openSession = async (token: string) => (await home.inject({ method: "GET", url: `/v2/sessions/${session.id}?accessProjectionVersion=1`,
            headers: { authorization: `Bearer ${token}`,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } })).statusCode;
        const requireCompanySignIn = async (token: string) => await home.inject({ method: "POST",
            url: homeDomainActionPathForMethod("teams.policy.set", "POST"), headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, teamId: team.id, previousAuthenticationPolicy: null,
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "team_connection", connectionId: connection.id }] } } });

        const renewed = await signInWithKey(await signInWithKey(response.json().token));
        const elsewhere = await signInWithKey();
        // Another device signed in with the key alone; it did not go through the company.
        expect((await requireCompanySignIn(elsewhere)).statusCode).not.toBe(200);
        expect([await openSession(renewed), await openSession(elsewhere)]).toEqual([200, 200]);
        const saved = await requireCompanySignIn(renewed);
        expect(saved.statusCode, saved.body).toBe(200);
        expect([await openSession(renewed), await openSession(await signInWithKey(renewed))]).toEqual([200, 200]);
        expect(await openSession(elsewhere)).not.toBe(200);
        // A renewal cannot bring the proof back once the company sign-in is gone.
        await db.accountIdentity.deleteMany({ where: { accountId: account.id, provider: provider.id } });
        expect((await auth.verifyToken(await signInWithKey(renewed)))?.authenticationEvidence)
            .toEqual([{ kind: "home_method", methodId: "key_challenge" }]);
    });

    it("refreshes a member's mapped Groups when their company sign-in has to continue with their key", async () => {
        const { account, pending } = await fixture("keyed");
        harness!.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" });
        const team = await db.team.create({ data: { name: "Linked Team", admissionMode: "invite_only" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member", status: "active" } });
        const provider = await db.identityProviderInstance.create({ data: {
            kind: "oidc", ownerTeamId: team.id, displayName: "Team SSO", enabled: true, firstEnabledAt: new Date(),
            config: { v: 1, kind: "oidc", issuer: "https://id.example.test", clientId: "client", clientAuthenticationMethod: "client_secret_post", scopes: "openid", httpTimeoutSeconds: 30,
                claims: { login: "preferred_username", email: "email", groups: "groups" },
                allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null } },
        } });
        await db.identityProviderInstance.update({ where: { id: provider.id }, data: {
            encryptedSecrets: encryptString(["storage", "identity_provider_instance", provider.id, "oidc", "secrets", "v1"], JSON.stringify({ v: 1, kind: "oidc", clientSecret: "secret" })),
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: provider.id, enabled: true, firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: "oidc" },
            settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
        } });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            teamProviderPolicy: { v: 1, allowedTeamProviderKinds: ["oidc"], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [] },
        } });
        const joined = await db.teamGroup.create({ data: { teamId: team.id, name: "Developers" } });
        await db.teamExternalGroupBinding.create({ data: {
            teamId: team.id, teamGroupId: joined.id, teamIdentityConnectionId: connection.id, externalGroupId: "engineering", bindingMode: "native_target",
        } });
        await db.accountIdentity.create({ data: { accountId: account.id, provider: provider.id, providerUserId: "team-subject" } });
        const runtime = await resolveOAuthRuntimeById(process.env, provider.id, { kind: "team", teamId: team.id });
        const prefix = ["auth", "external", provider.id, "pending_v2", pending];
        const signInWithGroups = async (groups?: readonly string[]) => {
            await db.repeatKey.update({ where: { key: pending }, data: { value: JSON.stringify({
                flow: "auth", v: 2, provider: provider.id, proofHash: createHash("sha256").update("test-proof", "utf8").digest("hex"),
                securityBinding: { provider: runtime!.reference, purpose: "team_admission", connection: { id: connection.id, revision: connection.revision }, admission: null },
                profileEnc: privacyKit.encodeBase64(encryptString([...prefix, "profile"], JSON.stringify({ sub: "team-subject", preferred_username: "octocat", groups }))),
            }) } });
            const response = await apps[0].inject({ method: "POST", url: `/v1/auth/external/${provider.id}/finalize`, payload: {
                pending, proof: "test-proof",
                ...await signExternalOAuthFinalize({ providerId: provider.id, pending, signingKeyPair: tweetnacl.sign.keyPair() }),
            } });
            expect(response.statusCode, response.body).toBe(409);
            expect(response.json()).toEqual({ error: "provider-already-linked", provider: provider.id });
            return await db.teamGroupMembership.count({ where: { teamGroupId: joined.id, teamMembership: { accountId: account.id } } });
        };

        await expect(signInWithGroups(["engineering"])).resolves.toBe(1);
        await expect(signInWithGroups([])).resolves.toBe(0);
        // Some providers send no claim at all once a person's last group is gone.
        await expect(signInWithGroups(["engineering"])).resolves.toBe(1);
        await expect(signInWithGroups()).resolves.toBe(0);

        const membership = { teamId_accountId: { teamId: team.id, accountId: account.id } };
        await db.teamMembership.update({ where: membership, data: { status: "suspended" } });
        await expect(signInWithGroups(["engineering"])).resolves.toBe(0);
        expect(await db.teamMembership.findUnique({ where: membership })).toMatchObject({ status: "suspended" });
        await db.teamMembership.delete({ where: membership });
        await expect(signInWithGroups(["engineering"])).resolves.toBe(0);
        expect(await db.teamMembership.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.account.count()).toBe(1);
    });
});
