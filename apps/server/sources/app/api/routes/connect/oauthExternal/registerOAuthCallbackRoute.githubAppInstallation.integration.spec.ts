import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

const transport = vi.hoisted(() => ({
    fetch: vi.fn(),
    close: vi.fn(async () => undefined),
}));
const github = vi.hoisted(() => ({
    appRequest: vi.fn(),
    installationRequest: vi.fn(),
}));

vi.mock("@/app/net/outboundIdentityFetch", () => ({
    createOutboundIdentityFetch: vi.fn(() => transport),
}));
vi.mock("octokit", () => ({
    App: vi.fn(function App() { return { octokit: { request: github.appRequest } }; }),
    Octokit: Object.assign(vi.fn(function Octokit() { return { request: github.installationRequest }; }), {
        defaults: vi.fn(() => vi.fn(function Octokit() { return { request: github.installationRequest }; })),
    }),
}));

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    beginGitHubAppInstallationVerification,
    createGitHubAppRegistration,
    createHomeGitHubAppRegistration,
} from "@/app/integrations/github/githubManagedAppLifecycle";
import { registerOAuthCallbackRoute } from "./registerOAuthCallbackRoute";
import { createExternalAuthorizeUrl } from "./createExternalAuthorizeUrl";
import { resolveOAuthRuntimeById } from "@/app/auth/providers/identityProviderCatalog";
import {
    beginGitHubAppManifestSetup,
    consumeGitHubAppManifestLaunch,
    managedGitHubAppUserAuthorizationCallbackUrl,
} from "@/app/integrations/github/githubManagedAppManifest";
import { inferTailscaleServePublicServerUrl } from "@/app/integrations/tailscale/tailscaleServePublicUrlInference";
import { readHomeConfigEnv, setHomeSettings } from "@/app/home/settings/homeSettings";
import { registerManagedGitHubAppRoutes } from "@/app/integrations/github/githubManagedAppRoutes";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { auth } from "@/app/auth/auth";

const ACCEPTED_EMAIL_PASSWORD = { kind: "home_method" as const, methodId: "email_password" };
const HOME_OFFERS_EMAIL_PASSWORD = {
    HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
};

function manifestFromLaunch(body: string): {
    redirect_url: string;
    callback_urls: string[];
    setup_url: string;
    default_permissions: Record<string, string>;
} {
    const encoded = body.match(/name="manifest" value="([^"]+)"/u)?.[1];
    if (!encoded) throw new Error("GitHub App launch did not contain a manifest");
    return JSON.parse(encoded.replace(/&quot;/gu, '"').replace(/&amp;/gu, "&"));
}

describe("OAuth callback GitHub App installation verification", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-github-app-install-oauth-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    beforeEach(() => {
        transport.fetch.mockReset();
        transport.close.mockClear();
        github.appRequest.mockImplementation(async (route: string) => ({
            data: route.startsWith("POST ")
                ? { token: "installation-token" }
                : {
                    id: 301,
                    app_id: 44,
                    account: { id: 401, login: "Acme", type: "Organization" },
                    repository_selection: "selected",
                    permissions: { members: "read" },
                    events: [],
                    suspended_at: null,
                },
        }));
        github.installationRequest.mockResolvedValue({
            data: { state: "active", role: "admin", user: { id: 501 } },
        });
    });

    afterEach(async () => {
        harness.resetEnv();
        await db.repeatKey.deleteMany();
        await db.homeSettings.deleteMany();
        // Verifying an installation also materializes its managed identity provider, and that
        // reference is `onDelete: Restrict` so the installation stays immutable while consumed.
        // Tear down in dependency order rather than weakening the constraint.
        await db.identityProviderInstance.deleteMany();
        await db.gitHubAppInstallation.deleteMany();
        await db.gitHubAppRegistration.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.accountPasswordCredential.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => await harness.close());

    it("uses the ephemeral user profile to authenticate and persist the exact installation", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        });
        const account = await db.account.create({
            data: { publicKey: "github-app-admin", homeRole: "owner", status: "active" },
            select: { id: true },
        });
        const created = await createHomeGitHubAppRegistration({
            actorAccountId: account.id,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.client",
                secrets: { v: 1, clientSecret: "client-secret", privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected registration");
        const started = await beginGitHubAppInstallationVerification({
            actorAccountId: account.id,
            owner: { kind: "home" },
            registrationId: created.registration.id,
            expectedRegistrationRevision: created.registration.revision,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            env: process.env,
        });
        if (started.status !== "ready") throw new Error(`unexpected start: ${started.status}`);

        transport.fetch
            .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "ephemeral-user-token" }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ id: 501, login: "github-admin-1" }), { status: 200 }));
        const authorize = new URL(started.authorizeUrl);
        const state = authorize.searchParams.get("state");
        expect(state).toBeTruthy();
        // GitHub accepts only a redirect_uri registered on the App. The manifest
        // registers exactly this callback, so verification must present it.
        const registeredCallback = managedGitHubAppUserAuthorizationCallbackUrl("https://home.example.test");
        expect(authorize.searchParams.get("redirect_uri")).toBe(registeredCallback);

        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const response = await app.inject({
            method: "GET",
            url: `${new URL(registeredCallback).pathname}?state=${encodeURIComponent(state!)}&code=one-time-code`,
        });
        await app.close();

        expect(response.statusCode).toBe(302);
        const exchange = transport.fetch.mock.calls[0];
        expect(JSON.parse(String(exchange?.[1]?.body)).redirect_uri).toBe(registeredCallback);
        const redirect = new URL(response.headers.location as string);
        expect(redirect.searchParams.get("verified")).toBe("1");
        expect(redirect.searchParams.get("error")).toBeNull();
        expect(await db.gitHubAppInstallation.findFirst({
            where: { registrationId: created.registration.id },
            select: { githubInstallationId: true, githubOrganizationId: true, state: true },
        })).toEqual({ githubInstallationId: 301n, githubOrganizationId: 401n, state: "verified" });
        expect(transport.close).toHaveBeenCalled();
    });

    it.each(["before the callback", "while GitHub answers"])("says the Team wants another sign-in when its requirement changes %s", async (moment) => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        });
        const account = await db.account.create({
            data: { publicKey: "github-app-team-admin", homeRole: "member", status: "active" },
            select: { id: true },
        });
        const team = await db.team.create({ data: { name: "App owner" }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "owner" } });
        const actor = {
            actorAccountId: account.id,
            owner: { kind: "team" as const, teamId: team.id },
            authenticationAuthority: "present_user" as const,
            authenticationEvidence: [ACCEPTED_EMAIL_PASSWORD],
        };
        const created = await createGitHubAppRegistration({
            ...actor,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.client",
                secrets: { v: 1, clientSecret: "client-secret", privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error(`unexpected registration: ${created.status}`);
        const started = await beginGitHubAppInstallationVerification({
            ...actor,
            registrationId: created.registration.id,
            expectedRegistrationRevision: created.registration.revision,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            env: process.env,
        });
        if (started.status !== "ready") throw new Error(`unexpected start: ${started.status}`);
        const requireAnotherSignIn = async () => {
            await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
                v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            } } });
        };
        transport.fetch
            .mockImplementationOnce(async () => {
                if (moment === "while GitHub answers") await requireAnotherSignIn();
                return new Response(JSON.stringify({ access_token: "ephemeral-user-token" }), { status: 200 });
            })
            .mockResolvedValueOnce(new Response(JSON.stringify({ id: 501, login: "github-admin-1" }), { status: 200 }));
        if (moment === "before the callback") await requireAnotherSignIn();

        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const callback = new URL(managedGitHubAppUserAuthorizationCallbackUrl("https://home.example.test"));
        callback.searchParams.set("state", new URL(started.authorizeUrl).searchParams.get("state")!);
        callback.searchParams.set("code", "one-time-code");
        const response = await app.inject({ method: "GET", url: callback.pathname + callback.search });
        await app.close();

        expect(response.statusCode).toBe(302);
        const redirect = new URL(response.headers.location as string);
        expect(redirect.searchParams.get("error")).toBe("team_authentication_required");
        expect(redirect.searchParams.get("registrationId")).toBe(created.registration.id);
        expect(redirect.searchParams.get("verified")).toBeNull();
        expect(await db.gitHubAppInstallation.count()).toBe(0);
    });

    it("refuses an invalid GitHub App verification callback locally on an API-only Home", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: undefined,
        });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        try {
            const callback = new URL(managedGitHubAppUserAuthorizationCallbackUrl("https://home.example.test"));
            callback.searchParams.set("state", "invalid-state");
            callback.searchParams.set("code", "unexchanged-code");
            const response = await app.inject({ method: "GET", url: callback.pathname + callback.search });
            expect(response.statusCode).toBe(400);
            expect(response.headers.location).toBeUndefined();
            expect(response.json()).toEqual({ error: "invalid_state" });
            expect(transport.fetch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it.each(["/", "/home"])("uses a discovered and saved Tailscale address at mount %s for the GitHub App callback", async mount => {
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: undefined });
        const account = await db.account.create({
            data: { publicKey: "manifest-tailscale-address", homeRole: "owner", status: "active" },
        });
        const discovered = await inferTailscaleServePublicServerUrl({ PORT: "3005" }, {
            runTailscaleServeStatus: async () => `https://home.tailnet.ts.net\n|-- ${mount} proxy http://localhost:3005`,
        });
        const address = mount === "/" ? "https://home.tailnet.ts.net" : "https://home.tailnet.ts.net/home";
        expect(discovered).toBe(address);
        const saved = await setHomeSettings({
            actorAccountId: account.id,
            write: { expectedRevision: 0, values: { HAPPIER_PUBLIC_SERVER_URL: discovered! } },
        });
        expect(saved.status).toBe("applied");

        const callbackFrom = async (env: NodeJS.ProcessEnv) => {
            const started = await beginGitHubAppManifestSetup({
                actorAccountId: account.id, owner: { kind: "home" }, appName: "Happier App",
                githubOwner: { kind: "account" }, env,
            });
            if (started.status !== "ready") throw new Error(started.status);
            const handle = new URL(started.authorizeUrl).searchParams.get("handle") ?? "";
            const launch = await consumeGitHubAppManifestLaunch(handle);
            if (!launch) throw new Error("Missing GitHub App launch");
            return JSON.parse(launch.manifest).redirect_url;
        };
        expect(await callbackFrom(await readHomeConfigEnv({}))).toBe(`${address}/v1/oauth/github/callback`);
        const explicit = "https://explicit.example.test/custom";
        expect(await callbackFrom(await readHomeConfigEnv({ HAPPIER_PUBLIC_SERVER_URL: explicit })))
            .toBe(`${explicit}/v1/oauth/github/callback`);
    });

    it("keeps a GitHub App manifest callback with an unreadable stored attempt on the Home", async () => {
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_WEBAPP_URL: undefined });
        const account = await db.account.create({
            data: { publicKey: "manifest-unreadable-attempt", homeRole: "owner", status: "active" },
        });
        const started = await beginGitHubAppManifestSetup({
            actorAccountId: account.id,
            owner: { kind: "home" },
            appName: "Happier App",
            githubOwner: { kind: "account" },
            env: process.env,
        });
        if (started.status !== "ready") throw new Error(`unexpected start: ${started.status}`);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        app.decorate("authenticate", async () => undefined);
        registerManagedGitHubAppRoutes(app.withTypeProvider<ZodTypeProvider>() as never);
        try {
            const launch = new URL(started.authorizeUrl);
            const submitted = await app.inject({ method: "GET", url: launch.pathname + launch.search });
            const manifest = manifestFromLaunch(submitted.body);
            const callback = new URL(manifest.redirect_url);
            const state = new URL(manifest.setup_url).searchParams.get("state");
            const checked = state ? await auth.verifyOauthStateToken(state) : null;
            if (!state || !checked?.sid) throw new Error("Expected a valid manifest launch state");
            await db.repeatKey.update({ where: { key: `oauth_state_${checked.sid}` }, data: { value: "{" } });
            callback.searchParams.set("state", state);
            callback.searchParams.set("code", "unexchanged-code");
            const response = await app.inject({ method: "GET", url: callback.pathname + callback.search });
            expect(response.statusCode).toBe(400);
            expect(response.headers.location).toBeUndefined();
            expect(response.json()).toMatchObject({ purpose: "github_app_manifest_setup", error: "invalid_state" });
            expect(transport.fetch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("keeps every manifest URL under the public Home prefix and consumes the code once", async () => {
        const homePrefix = "/proxy/home";
        const publicHome = `https://home.example.test${homePrefix}`;
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: publicHome,
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        });
        const account = await db.account.create({
            data: { publicKey: "github-manifest-admin", homeRole: "owner", status: "active" },
            select: { id: true },
        });
        const started = await beginGitHubAppManifestSetup({
            actorAccountId: account.id,
            owner: { kind: "home" },
            appName: 'Happier "><script>alert(1)</script>',
            githubOwner: { kind: "organization", login: "acme" },
            env: process.env,
        });
        if (started.status !== "ready") throw new Error(`unexpected start: ${started.status}`);
        expect(new URL(started.authorizeUrl).origin).toBe("https://home.example.test");
        transport.fetch.mockResolvedValueOnce(new Response(JSON.stringify({
            id: 77,
            slug: "happier-home",
            client_id: "Iv1.manifest",
            client_secret: "manifest-client-secret",
            webhook_secret: "manifest-webhook-secret",
            pem: "manifest-private-key",
            owner: { id: 88, login: "acme" },
        }), { status: 201 }));
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate("authenticate", async () => undefined);
        registerManagedGitHubAppRoutes(app.withTypeProvider<ZodTypeProvider>() as never);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const launchTarget = new URL(started.authorizeUrl);
        expect(launchTarget.pathname).toBe(`${homePrefix}/v1/identity/github-apps/manifest-setup/submit`);
        // The reverse proxy strips its mount path before forwarding to the Home.
        const launchPath = `${launchTarget.pathname.slice(homePrefix.length)}${launchTarget.search}`;
        const launch = await app.inject({ method: "GET", url: launchPath });
        const launchReplay = await app.inject({ method: "GET", url: launchPath });
        expect(launch.statusCode).toBe(200);
        expect(launch.headers["content-security-policy"]).toContain("form-action https://github.com");
        expect(launch.body).toContain('action="https://github.com/organizations/acme/settings/apps/new?state=');
        expect(launch.body).toContain('name="manifest"');
        expect(launch.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(launch.body).not.toContain("<script>alert(1)</script>");
        expect(launchReplay.statusCode).toBe(410);
        const manifest = manifestFromLaunch(launch.body);
        expect(manifest.redirect_url).toBe(`${publicHome}/v1/oauth/github/callback`);
        expect(manifest.callback_urls).toEqual([`${publicHome}/v1/oauth/github-app/callback`]);
        const setupTarget = new URL(manifest.setup_url);
        expect(`${setupTarget.origin}${setupTarget.pathname}`).toBe(`${publicHome}/v1/identity/github-apps/manifest-setup/complete`);
        const action = launch.body.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/gu, "&");
        const state = action ? new URL(action).searchParams.get("state") : null;
        expect(state).toBeTruthy();
        const first = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?state=${encodeURIComponent(state!)}&code=manifest-code`,
        });
        const replay = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?state=${encodeURIComponent(state!)}&code=manifest-code`,
        });
        github.appRequest.mockImplementation(async (route: string) => ({
            data: route.startsWith("POST ")
                ? { token: "installation-token" }
                : {
                    id: 301,
                    app_id: 77,
                    account: { id: 401, login: "Acme", type: "Organization" },
                    repository_selection: "selected",
                    permissions: { members: "read" },
                    events: [],
                    suspended_at: null,
                },
        }));
        const setup = await app.inject({
            method: "GET",
            url: `/v1/identity/github-apps/manifest-setup/complete?state=${encodeURIComponent(state!)}&installation_id=301&setup_action=install`,
        });
        const setupReplay = await app.inject({
            method: "GET",
            url: `/v1/identity/github-apps/manifest-setup/complete?state=${encodeURIComponent(state!)}&installation_id=301&setup_action=install`,
        });
        await app.close();

        expect(new URL(first.headers.location as string).searchParams.get("created")).toBe("1");
        expect(new URL(replay.headers.location as string).searchParams.get("error")).toBe("invalid_state");
        expect(setup.statusCode).toBe(302);
        expect(new URL(setup.headers.location as string).origin).toBe("https://github.com");
        expect(setupReplay.statusCode).toBe(409);
        expect(setupReplay.json()).toEqual({ error: "invalid_state" });
        expect(transport.fetch).toHaveBeenCalledTimes(1);
        const registration = await db.gitHubAppRegistration.findUniqueOrThrow({
            where: { githubHost_githubAppId: { githubHost: "https://github.com", githubAppId: 77n } },
            select: { encryptedSecrets: true, githubClientId: true, githubAppSlug: true },
        });
        expect(registration).toMatchObject({ githubClientId: "Iv1.manifest", githubAppSlug: "happier-home" });
        const ciphertext = Buffer.from(registration.encryptedSecrets).toString("utf8");
        expect(ciphertext).not.toContain("manifest-client-secret");
        expect(ciphertext).not.toContain("manifest-private-key");
        expect(ciphertext).not.toContain("manifest-webhook-secret");
    });

    it("verifies a late Team Channels App installation using its registered App and GitHub evidence", async () => {
        const homeOrigin = "https://qa-home.example.test:9444";
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
            HAPPIER_WEBAPP_URL: "https://cloud.happier.dev",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_GITHUB_CHANNELS_APP__ENABLED: "1",
        });
        const account = await db.account.create({
            data: { publicKey: "late-install-team-admin", homeRole: "member", status: "active" },
            select: { id: true },
        });
        const team = await db.team.create({ data: { name: "Channels App owner" }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "owner" } });
        const started = await beginGitHubAppManifestSetup({
            actorAccountId: account.id,
            owner: { kind: "team", teamId: team.id },
            appName: "Late Channels App",
            githubOwner: { kind: "organization", login: "acme" },
            env: process.env,
        });
        if (started.status !== "ready") throw new Error(`unexpected start: ${started.status}`);
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate("authenticate", async () => undefined);
        registerManagedGitHubAppRoutes(app.withTypeProvider<ZodTypeProvider>() as never);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const asPath = (url: URL) => `${url.pathname}${url.search}`;
        try {
            const launch = await app.inject(asPath(new URL(started.authorizeUrl)));
            const manifest = manifestFromLaunch(launch.body);
            const setup = new URL(manifest.setup_url);
            const callback = new URL(manifest.redirect_url);
            const state = new URL(launch.body.match(/action="([^"]+)"/u)![1]).searchParams.get("state")!;
            const verifiedLaunch = await auth.verifyOauthStateToken(state);
            const attempt = await db.repeatKey.findUniqueOrThrow({ where: { key: `oauth_state_${verifiedLaunch!.sid}` } });
            transport.fetch.mockResolvedValueOnce(new Response(JSON.stringify({
                id: 44, slug: "channels-team", client_id: "Iv1.channels", client_secret: "test-secret",
                webhook_secret: null, pem: "test-key", owner: { id: 401, login: "acme" },
            }), { status: 201 }));
            callback.searchParams.set("state", state);
            callback.searchParams.set("code", "manifest-code");
            const converted = await app.inject(asPath(callback));
            expect(new URL(converted.headers.location as string).searchParams.get("created")).toBe("1");
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(attempt.expiresAt.getTime() + 60_000);
            expect(await auth.verifyOauthStateToken(state)).toBeNull();
            setup.searchParams.set("installation_id", "301");
            setup.searchParams.set("setup_action", "install");
            const withoutRegistration = await app.inject("/v1/identity/github-apps/manifest-setup/complete?installation_id=301");
            expect(withoutRegistration.json()).toEqual({ error: "invalid_state" });
            const browserFailure = await app.inject({
                url: "/v1/identity/github-apps/manifest-setup/complete?installation_id=301",
                headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
            });
            expect(browserFailure.statusCode).toBe(302);
            const browserReturn = new URL(browserFailure.headers.location as string);
            expect(`${browserReturn.origin}${browserReturn.pathname}`).toBe("https://cloud.happier.dev/oauth/github-app");
            expect(Object.fromEntries(browserReturn.searchParams)).toEqual({
                flow: "connect",
                purpose: "github_app_installation_verification",
                error: "invalid_state",
            });
            github.appRequest.mockRejectedValueOnce(new Error("GitHub could not confirm installation"));
            const withoutGitHubEvidence = await app.inject(asPath(setup));
            expect(withoutGitHubEvidence.json()).toEqual({ error: "github_installation_evidence_invalid" });
            const late = await app.inject(asPath(setup));
            expect(late.statusCode).toBe(302);
            expect(manifest.default_permissions).toMatchObject({ issues: "write", pull_requests: "write" });
            expect(manifest.redirect_url).toBe(`${homeOrigin}/v1/oauth/github/callback`);
            expect(manifest.callback_urls).toEqual([`${homeOrigin}/v1/oauth/github-app/callback`]);
            expect(setup.origin).toBe(homeOrigin);
            expect(new URL(late.headers.location as string).searchParams.get("redirect_uri")).toBe(manifest.callback_urls[0]);
            await expect(db.gitHubAppInstallation.count()).resolves.toBe(0);
        } finally {
            vi.useRealTimers();
            await app.close();
        }
    });
    // The GitHub return is a browser redirect with no Happier credential. A
    // restricted Team's App must still be finishable by the administrator who
    // started it, and must stop the moment that Team stops accepting their
    // credential — so the finalizer re-decides from the facts the server
    // stamped on the initiating request, never from a stored "yes".
    it("carries the initiating request's credential facts through the manifest round trip and re-decides at the end", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: undefined,
            ...HOME_OFFERS_EMAIL_PASSWORD,
        });
        const account = await db.account.create({
            data: { publicKey: "github-manifest-team-admin", homeRole: "member", status: "active" },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "email",
                providerUserId: "team-admin@example.test",
                profile: {},
            },
        });
        await db.accountPasswordCredential.create({
            data: {
                accountId: account.id,
                credential: {
                    v: 1,
                    kind: "password_verifier",
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("team admin factor")) },
                },
            },
        });
        const team = await db.team.create({
            data: {
                name: "Restricted App owner",
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [ACCEPTED_EMAIL_PASSWORD] },
            },
            select: { id: true },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "owner" } });
        const owner = { kind: "team" as const, teamId: team.id };

        const started = await beginGitHubAppManifestSetup({
            actorAccountId: account.id,
            owner,
            authenticationAuthority: "present_user",
            authenticationEvidence: [ACCEPTED_EMAIL_PASSWORD],
            appName: "Happier Team",
            githubOwner: { kind: "organization", login: "acme" },
            env: process.env,
        });
        if (started.status !== "ready") throw new Error(`unexpected start: ${started.status}`);
        transport.fetch.mockResolvedValueOnce(new Response(JSON.stringify({
            id: 78,
            slug: "happier-team",
            client_id: "Iv1.team-manifest",
            client_secret: "team-manifest-client-secret",
            // GitHub always returns this field and sends null when the manifest
            // configures no webhook, which is what Happier's manifest does.
            webhook_secret: null,
            pem: "team-manifest-private-key",
            owner: { id: 89, login: "acme" },
        }), { status: 201 }));
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate("authenticate", async () => undefined);
        registerManagedGitHubAppRoutes(app.withTypeProvider<ZodTypeProvider>() as never);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const launchTarget = new URL(started.authorizeUrl);
        const launch = await app.inject({
            method: "GET",
            url: `${launchTarget.pathname}${launchTarget.search}`,
        });
        const action = launch.body.match(/action="([^"]+)"/u)?.[1]?.replace(/&amp;/gu, "&");
        const state = action ? new URL(action).searchParams.get("state") : null;
        expect(state).toBeTruthy();

        const created = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?state=${encodeURIComponent(state!)}&code=team-manifest-code`,
        });
        expect(created.headers.location).toBeUndefined();
        expect(created.headers["cache-control"]).toBe("no-store");
        expect(created.statusCode).toBe(200);
        expect(created.json()).toMatchObject({ purpose: "github_app_manifest_setup", created: "1" });

        const replay = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?state=${encodeURIComponent(state!)}&code=team-manifest-code`,
        });
        expect(replay.headers.location).toBeUndefined();
        expect(replay.statusCode).toBe(400);
        expect(replay.json()).toMatchObject({ purpose: "github_app_manifest_setup", error: "invalid_state" });
        expect(transport.fetch).toHaveBeenCalledTimes(1);

        // The Team now accepts a credential this administrator does not hold.
        // The installation continuation must refuse rather than replay the
        // authorization the attempt was started with.
        await db.team.update({
            where: { id: team.id },
            data: {
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            },
        });
        github.appRequest.mockImplementation(async (route: string) => ({
            data: route.startsWith("POST ")
                ? { token: "installation-token" }
                : {
                    id: 302,
                    app_id: 78,
                    account: { id: 402, login: "Acme", type: "Organization" },
                    repository_selection: "selected",
                    permissions: { members: "read" },
                    events: [],
                    suspended_at: null,
                },
        }));
        const refused = await app.inject({
            method: "GET",
            url: `/v1/identity/github-apps/manifest-setup/complete?state=${encodeURIComponent(state!)}&installation_id=302&setup_action=install`,
        });
        await app.close();

        expect(refused.statusCode).toBe(403);
        // The persisted facts no longer satisfy the Team's accepted method, and
        // that is recoverable: the finalizer says so instead of collapsing the
        // outcome into a generic refusal the person cannot act on.
        expect(refused.json()).toEqual({ error: "team_authentication_required" });
        await expect(db.gitHubAppRegistration.count({ where: { ownerTeamId: team.id } })).resolves.toBe(1);
        await expect(db.gitHubAppInstallation.count()).resolves.toBe(0);
    });
    it("keeps no managed-GitHub user token in the sign-in continuation it persists", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        });
        const account = await db.account.create({
            data: { publicKey: "github-app-owner", homeRole: "owner", status: "active" },
            select: { id: true },
        });
        const created = await createHomeGitHubAppRegistration({
            actorAccountId: account.id,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.client",
                secrets: { v: 1, clientSecret: "client-secret", privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected registration");
        const started = await beginGitHubAppInstallationVerification({
            actorAccountId: account.id,
            owner: { kind: "home" },
            registrationId: created.registration.id,
            expectedRegistrationRevision: created.registration.revision,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            env: process.env,
        });
        if (started.status !== "ready") throw new Error(`unexpected start: ${started.status}`);
        transport.fetch
            .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "ephemeral-user-token" }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ id: 501, login: "github-admin-1" }), { status: 200 }));
        const verifyApp = Fastify({ logger: false });
        verifyApp.setValidatorCompiler(validatorCompiler);
        verifyApp.setSerializerCompiler(serializerCompiler);
        registerOAuthCallbackRoute(verifyApp.withTypeProvider<ZodTypeProvider>());
        const verified = await verifyApp.inject({
            method: "GET",
            url: `/v1/oauth/github-app/callback?state=${encodeURIComponent(
                new URL(started.authorizeUrl).searchParams.get("state")!,
            )}&code=one-time-code`,
        });
        await verifyApp.close();
        expect(verified.statusCode).toBe(302);

        // Verification materializes the Home's managed-GitHub sign-in provider.
        const instance = await db.identityProviderInstance.findFirstOrThrow({
            where: { kind: "github_app_identity" },
            select: { id: true },
        });
        await db.identityProviderInstance.update({
            where: { id: instance.id },
            data: { enabled: true, firstEnabledAt: new Date() },
        });
        const resolved = await resolveOAuthRuntimeById(process.env, instance.id);
        if (!resolved) throw new Error("expected a managed GitHub sign-in runtime");
        const authorizeUrl = await createExternalAuthorizeUrl({
            flow: "auth",
            providerId: instance.id,
            provider: resolved.provider,
            reference: resolved.reference,
            env: process.env,
            publicKeyHex: "b".repeat(64),
            proofHash: null,
        });
        expect(authorizeUrl).toBeTruthy();

        transport.fetch
            .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "sign-in-user-token" }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ id: 777, login: "member-1" }), { status: 200 }));
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const response = await app.inject({
            method: "GET",
            // A managed GitHub sign-in provider registers its callback under the shared
            // `github-app` route; the consumed attempt still carries the exact instance id.
            url: `/v1/oauth/github-app/callback?state=${encodeURIComponent(
                new URL(authorizeUrl!).searchParams.get("state")!,
            )}&code=sign-in-code`,
        });
        await app.close();

        expect(response.statusCode).toBe(302);
        const redirect = new URL(response.headers.location as string);
        expect(redirect.searchParams.get("error")).toBeNull();
        // The App finds the sign-in it started by the provider it started it with.
        expect(`${redirect.origin}${redirect.pathname}`).toBe(`https://app.example.test/oauth/${instance.id}`);
        const pendingKey = redirect.searchParams.get("pending");
        expect(pendingKey).toBeTruthy();
        const pending = JSON.parse(
            (await db.repeatKey.findUniqueOrThrow({ where: { key: pendingKey! } })).value,
        ) as Record<string, unknown>;
        // The managed GitHub user token proved the identity during this callback and
        // nothing after it reads one, so the continuation retains neither token.
        expect(pending.profileEnc).toEqual(expect.any(String));
        expect(pending).not.toHaveProperty("accessTokenEnc");
        expect(pending).not.toHaveProperty("refreshTokenEnc");
        expect(JSON.stringify(pending)).not.toContain("sign-in-user-token");
    });
});
