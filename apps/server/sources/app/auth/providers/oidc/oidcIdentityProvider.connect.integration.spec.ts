import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { Context } from "@/context";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import { createOidcIdentityProvider } from "./oidcIdentityProvider";
import type { OidcAuthProviderInstanceConfig } from "./oidcProviderConfig";
import { createOidcIdentityProfile, normalizeOidcIdentityClaims } from "./normalizeOidcIdentityClaims";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

describe("oidcIdentityProvider.connect (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-oidc-connect-",
            initEncrypt: true,
            initAuth: false,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it.each([
        { url: "https://home.example.test", retainsToken: true },
        { url: "https://api.happier.dev", retainsToken: false },
    ])("recovers an offboarded identity at $url with fresh claims (retains refresh token: $retainsToken)", async ({
        url, retainsToken,
    }) => {
        const account = await db.account.create({
            data: { publicKey: `pk-${Date.now()}-oidc-reconnect` },
            select: { id: true },
        });

        const provider = createOidcIdentityProvider({
            id: "oidc-test",
            type: "oidc",
            displayName: "OIDC Test",
            issuer: "https://issuer.example.test",
            clientId: "cid",
            clientAuthenticationMethod: "client_secret_post",
            clientSecret: "secret",
            redirectUrl: "https://server.example.test/v1/oauth/oidc-test/callback",
            scopes: "openid profile",
            claims: { login: "preferred_username", email: "email", groups: "groups" },
            allow: { usersAllowlist: ["alice", "alice2"], emailDomains: [], groupsAny: [], groupsAll: [] },
            fetchUserInfo: false,
            storeRefreshToken: true,
            ui: { buttonColor: null, iconHint: null },
            httpTimeoutSeconds: 5,
        }, "test-runtime");

        await provider.connect({
            ctx: Context.create(account.id),
            profile: { sub: "sub-1", preferred_username: "alice" },
            accessToken: "access-token",
            refreshToken: "old-refresh-token",
        });

        const reconnect = {
            ctx: Context.create(account.id),
            profile: { sub: "sub-1", preferred_username: "alice2" },
            accessToken: "access-token",
        };
        const preparedBeforeDenial = await provider.prepareConnect(reconnect);
        const identityKey = { accountId_provider: { accountId: account.id, provider: "oidc-test" } };
        await db.accountIdentity.update({
            where: identityKey,
            data: { eligibilityStatus: "ineligible", eligibilityReason: "refresh-token-invalid" },
        });

        await expect(provider.connect(reconnect)).rejects.toThrow("not-eligible");
        await expect(inTx((tx) => preparedBeforeDenial.connectInTx(tx))).rejects.toThrow("not-eligible");
        await expect(db.accountIdentity.findUniqueOrThrow({
            where: identityKey,
            select: { eligibilityStatus: true, providerLogin: true },
        })).resolves.toEqual({ eligibilityStatus: "ineligible", providerLogin: "alice" });

        harness.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: url });
        await provider.connect(retainsToken ? { ...reconnect, refreshToken: "replacement-refresh-token" } : reconnect);

        const identity = await db.accountIdentity.findFirst({
            where: { accountId: account.id, provider: "oidc-test" },
            select: { providerUserId: true, providerLogin: true, eligibilityStatus: true, token: true },
        });
        expect(identity?.providerUserId).toBe("sub-1");
        expect(identity?.providerLogin).toBe("alice2");
        expect(identity?.eligibilityStatus).toBe("eligible");
        expect(Boolean(identity?.token)).toBe(retainsToken);
        const change = await db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId: account.id, kind: "account", entityId: "linked-identities" } },
        });
        expect(change?.hint).toEqual({ linkedProviders: true });
    });

    it("uses the configured subject claim as released group evidence", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${Date.now()}-oidc-protected-group-claim` },
            select: { id: true },
        });
        const provider = createOidcIdentityProvider({
            id: "oidc-test",
            type: "oidc",
            displayName: "OIDC Test",
            issuer: "https://issuer.example.test",
            clientId: "cid",
            clientAuthenticationMethod: "client_secret_post",
            clientSecret: "secret",
            redirectUrl: "https://server.example.test/v1/oauth/oidc-test/callback",
            scopes: "openid profile",
            claims: { login: "preferred_username", email: "email", groups: "sub" },
            allow: { usersAllowlist: [], emailDomains: [], groupsAny: ["case-sensitive-subject"], groupsAll: [] },
            fetchUserInfo: false,
            storeRefreshToken: false,
            ui: { buttonColor: null, iconHint: null },
            httpTimeoutSeconds: 5,
        }, "test-runtime");

        await expect(provider.connect({
            ctx: Context.create(account.id),
            profile: { sub: "Case-Sensitive-Subject" },
            accessToken: "access-token",
        })).resolves.toBeUndefined();

        await expect(db.accountIdentity.findFirstOrThrow({
            where: { accountId: account.id, provider: "oidc-test" },
            select: { providerUserId: true },
        })).resolves.toEqual({ providerUserId: "Case-Sensitive-Subject" });
    });

    it("does not satisfy an email-domain restriction with unverified email evidence", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${Date.now()}-oidc-unverified-email` },
            select: { id: true },
        });
        const provider = createOidcIdentityProvider({
            id: "oidc-test",
            type: "oidc",
            displayName: "OIDC Test",
            issuer: "https://issuer.example.test",
            clientId: "cid",
            clientAuthenticationMethod: "client_secret_post",
            clientSecret: "secret",
            redirectUrl: "https://server.example.test/v1/oauth/oidc-test/callback",
            scopes: "openid profile email",
            claims: { login: "preferred_username", email: "email", groups: "groups" },
            allow: { usersAllowlist: [], emailDomains: ["example.test"], groupsAny: [], groupsAll: [] },
            fetchUserInfo: false,
            storeRefreshToken: false,
            ui: { buttonColor: null, iconHint: null },
            httpTimeoutSeconds: 5,
        }, "test-runtime");

        await expect(provider.connect({
            ctx: Context.create(account.id),
            profile: { sub: "subject", email: "user@example.test", email_verified: false },
            accessToken: "access-token",
        })).rejects.toThrow("not-eligible");
        await expect(db.accountIdentity.count({ where: { accountId: account.id } })).resolves.toBe(0);
    });

    it("preserves an allowlisted login when configured login and email claims overlap standard fields", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${Date.now()}-oidc-overlapping-claims` },
            select: { id: true },
        });
        const claims = { login: "email", email: "mail", groups: "groups" };
        const provider = createOidcIdentityProvider({
            id: "oidc-test",
            type: "oidc",
            displayName: "OIDC Test",
            issuer: "https://issuer.example.test",
            clientId: "cid",
            clientAuthenticationMethod: "client_secret_post",
            clientSecret: "secret",
            redirectUrl: "https://server.example.test/v1/oauth/oidc-test/callback",
            scopes: "openid profile email",
            claims,
            allow: { usersAllowlist: ["login@example.test"], emailDomains: [], groupsAny: [], groupsAll: [] },
            fetchUserInfo: false,
            storeRefreshToken: false,
            ui: { buttonColor: null, iconHint: null },
            httpTimeoutSeconds: 5,
        }, "test-runtime");
        const normalized = normalizeOidcIdentityClaims({
            idTokenClaims: {
                sub: "subject",
                email: "Login@Example.Test",
                mail: "Mailbox@Example.Test",
                email_verified: true,
            },
            claims,
        });
        expect(normalized.ok).toBe(true);
        if (!normalized.ok) return;

        await provider.connect({
            ctx: Context.create(account.id),
            profile: createOidcIdentityProfile(normalized.value, claims),
            accessToken: "access-token",
        });

        await expect(db.accountIdentity.findFirstOrThrow({
            where: { accountId: account.id, provider: "oidc-test" },
            select: { providerLogin: true },
        })).resolves.toEqual({ providerLogin: "login@example.test" });
    });

    it("preserves mapped Team groups when group evidence is incomplete and clears them when the claim is absent", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${Date.now()}-oidc-groups` } });
        const otherAccount = await db.account.create({ data: { publicKey: `pk-${Date.now()}-other-oidc-groups` } });
        const team = await db.team.create({ data: { name: "OIDC Group Team" } });
        const membership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: "member" },
        });
        const otherMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: otherAccount.id, role: "member" },
        });
        const instance = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "oidc",
                displayName: "OIDC Test",
                enabled: true,
                config: {
                    v: 1, kind: "oidc", issuer: "https://issuer.example.test", clientId: "cid",
                    scopes: "openid profile", httpTimeoutSeconds: 5,
                    claims: { login: "preferred_username", email: "email", groups: "groups" },
                    allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                    fetchUserInfo: false, storeRefreshToken: false,
                    ui: { buttonColor: null, iconHint: null },
                },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: instance.id,
                externalReference: { v: 1, kind: "oidc" },
                settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
                enabled: true,
            },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Engineering") },
        });
        const binding = await db.teamExternalGroupBinding.create({
            data: {
                teamId: team.id,
                teamGroupId: group.id,
                teamIdentityConnectionId: connection.id,
                externalGroupId: "Engineering-Claim",
                bindingMode: "native_target",
            },
        });
        const provider = createOidcIdentityProvider({
            id: instance.id,
            type: "oidc",
            displayName: "OIDC Test",
            issuer: "https://issuer.example.test",
            clientId: "cid",
            clientAuthenticationMethod: "client_secret_post",
            clientSecret: "secret",
            redirectUrl: "https://server.example.test/v1/oauth/oidc-test/callback",
            scopes: "openid profile",
            claims: { login: "preferred_username", email: "email", groups: "groups" },
            allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
            fetchUserInfo: false,
            storeRefreshToken: false,
            ui: { buttonColor: null, iconHint: null },
            httpTimeoutSeconds: 5,
        }, "test-runtime", undefined, {
            teamId: team.id,
            connectionId: connection.id,
            allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
        });

        await provider.connect({
            ctx: Context.create(account.id),
            profile: { sub: "sub-groups", groups: ["Engineering-Claim"] },
            accessToken: "access-token",
        });
        await provider.connect({
            ctx: Context.create(otherAccount.id),
            profile: { sub: "other-sub-groups", groups: ["Engineering-Claim"] },
            accessToken: "access-token",
        });
        const listContributions = () => db.teamGroupMembershipExternalContribution.findMany({
            where: { externalGroupBindingId: binding.id },
            orderBy: { teamMembershipId: "asc" },
        });
        const before = await listContributions();
        expect(before.map(({ teamMembershipId }) => teamMembershipId)).toEqual([membership.id, otherMembership.id].sort());

        await provider.connect({
            ctx: Context.create(account.id),
            profile: { sub: "sub-groups", groups: [], _claim_names: { groups: "source" } },
            accessToken: "access-token",
        });
        await expect(listContributions()).resolves.toEqual(before);

        await provider.connect({
            ctx: Context.create(account.id),
            profile: { sub: "sub-groups" },
            accessToken: "access-token",
        });
        await expect(listContributions()).resolves.toEqual(before.filter(({ teamMembershipId }) => teamMembershipId === otherMembership.id));
    });

    it("judges a sign-in kept in the private service by the present rules at the next request", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${Date.now()}-oidc-service-rules` },
            select: { id: true },
        });
        const anyone: OidcAuthProviderInstanceConfig["allow"] = { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] };
        const onlyAlice = { ...anyone, usersAllowlist: ["alice"] };
        const onlyBob = { ...anyone, usersAllowlist: ["bob"] };
        const providerWith = (allow: typeof anyone, connectionAllow: typeof anyone) => createOidcIdentityProvider({
            id: "oidc-test",
            type: "oidc",
            displayName: "OIDC Test",
            issuer: "https://issuer.example.test",
            clientId: "cid",
            clientAuthenticationMethod: "client_secret_post",
            redirectUrl: "https://server.example.test/v1/oauth/oidc-test/callback",
            scopes: "openid profile",
            claims: { login: "preferred_username", email: "email", groups: "groups" },
            allow,
            fetchUserInfo: false,
            storeRefreshToken: false,
            ui: { buttonColor: null, iconHint: null },
            httpTimeoutSeconds: 5,
        }, "test-runtime", undefined, { teamId: "team-1", connectionId: "connection-1", allow: connectionAllow });
        const nextRequest = (allow: typeof anyone, connectionAllow: typeof anyone) =>
            providerWith(allow, connectionAllow).enforceLoginEligibility?.({
                accountId: account.id, env: process.env, policy: resolveAuthPolicyFromEnv(process.env),
            });

        await providerWith(onlyAlice, onlyAlice).connect({
            ctx: Context.create(account.id),
            profile: {
                identity: { issuer: "https://issuer.example.test", subject: "sub-1", login: "alice" },
                membership: "allowed",
            },
            accessToken: "",
        });

        await expect(nextRequest(onlyAlice, onlyAlice)).resolves.toEqual({ ok: true });
        const refused = { ok: false, statusCode: 403, error: "not-eligible" };
        await expect(nextRequest(onlyAlice, onlyBob)).resolves.toEqual(refused);
        await expect(nextRequest(onlyBob, onlyAlice)).resolves.toEqual(refused);
    });
});
