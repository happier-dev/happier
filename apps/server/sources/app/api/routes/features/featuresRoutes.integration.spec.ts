import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectedServiceIdSchema } from "@happier-dev/protocol";

import { createEnvReset } from "../../testkit/env";
import { createRouteTestBuilder } from "../../testkit/routeTestBuilder";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";

const resetEnv = createEnvReset();

async function getFeaturesPayload(query?: Record<string, unknown>) {
    const { featuresRoutes } = await import("./featuresRoutes");
    const route = createRouteTestBuilder({
        method: "GET",
        path: "/v1/features",
        registerRoutes(app) {
            featuresRoutes(app as any);
        },
    });
    const { response } = await route.invoke({ query });
    return response as any;
}

async function getRetentionPolicyPayload() {
    const { featuresRoutes } = await import('./featuresRoutes');
    const route = createRouteTestBuilder({
        method: 'GET',
        path: '/v2/retention-policy',
        registerRoutes(app) {
            featuresRoutes(app as any);
        },
    });
    const { response } = await route.invoke();
    return response as any;
}

describe("featuresRoutes", () => {
    beforeEach(() => {
        vi.resetModules();
        resetEnv();
    });

    afterEach(() => {
        resetEnv();
    });

    describe("server identity", () => {
        it("returns a compatibility-safe server identity capability", async () => {
            resetEnv({
                HAPPIER_SERVER_IDENTITY_ID: "srv_routeIdentity123",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.serverIdentity).toEqual({
                serverIdentityId: "srv_routeIdentity123",
            });
            expect(payload.capabilities.server).not.toHaveProperty("serverIdentityId");
        });

        it("keeps the route usable without initialized identity storage", async () => {
            const payload = await getFeaturesPayload();

            expect(payload.capabilities.serverIdentity).toEqual({
                serverIdentityId: null,
            });
        });
    });

    describe('retention policy', () => {
        it('publishes the enforcement date only to readers that accept the expanded feature schema', async () => {
            resetEnv({
                HAPPIER_SERVER_RETENTION__ENABLED: 'true',
                HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
                HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '60',
                HAPPIER_SERVER_RETENTION__STARTS_AT: '2026-12-31T00:00:00Z',
            });
            expect((await getFeaturesPayload()).capabilities.server.retention).not.toHaveProperty('startsAt');
            expect((await getFeaturesPayload({ retentionNotice: '1' })).capabilities.server.retention)
                .toMatchObject({ startsAt: Date.parse('2026-12-31T00:00:00Z') });
        });

        it.each(['delete_inactive', 'remove_cloud_copy'])('publishes %s to readers that opt in to distinct modes', async (mode) => {
            resetEnv({
                HAPPIER_SERVER_RETENTION__ENABLED: 'true',
                HAPPIER_SERVER_RETENTION__SESSIONS__MODE: mode,
                HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '60',
            });
            const { featuresRoutes } = await import('./featuresRoutes');
            await withAuthenticatedTestApp(featuresRoutes, async app => {
                for (const [query, expectedMode] of [
                    ['', 'delete_inactive'],
                    ['&retentionModes=1', mode],
                ]) {
                    const features = await app.inject({ url: `/v1/features?retentionNotice=1${query}` });
                    expect(features.statusCode).toBe(200);
                    expect(features.json().capabilities.server.retention.sessions)
                        .toMatchObject({ mode: expectedMode, inactivityDays: 60 });

                    const publicPolicy = await app.inject({ url: query ? '/v2/retention-policy?retentionModes=1' : '/v2/retention-policy' });
                    expect(publicPolicy.statusCode).toBe(200);
                    expect(publicPolicy.json().domains).toContainEqual({
                        id: 'sessions', policy: { mode: expectedMode, inactivityDays: 60 },
                    });
                }
            });
        });

        it('reports every active retention domain through an extensible complete payload', async () => {
            resetEnv({
                HAPPIER_SERVER_RETENTION__ENABLED: '1',
                HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE: 'delete_older_than',
                HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS: '7',
            });

            const payload = await getRetentionPolicyPayload();

            expect(payload).toMatchObject({
                version: 2,
                enabled: true,
                complete: true,
            });
            expect(payload.domains).toContainEqual({
                id: 'sessionSidechainMessages',
                policy: { mode: 'delete_older_than', days: 7 },
            });
        });
    });

    describe("pets", () => {
        it("returns pets companion enabled by default and disabled by server env", async () => {
            let payload = await getFeaturesPayload();
            expect(payload.features.pets.companion.enabled).toBe(true);

            resetEnv({
                HAPPIER_FEATURE_PETS_COMPANION__ENABLED: "0",
            });

            payload = await getFeaturesPayload();
            expect(payload.features.pets.companion.enabled).toBe(false);
        });
    });

    describe("friends", () => {
        it("returns friends=false when HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED is off", async () => {
            resetEnv({
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: "0",
                GITHUB_CLIENT_ID: "id",
                GITHUB_CLIENT_SECRET: "secret",
                GITHUB_REDIRECT_URL: "https://example.com/v1/oauth/github/callback",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.social.friends.enabled).toBe(false);
        });

        it("returns friends=true and allowUsername=true when HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME is on", async () => {
            resetEnv({
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: "1",
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: "1",
                GITHUB_CLIENT_ID: undefined,
                GITHUB_CLIENT_SECRET: undefined,
                GITHUB_REDIRECT_URL: undefined,
                GITHUB_REDIRECT_URI: undefined,
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.social.friends.enabled).toBe(true);
            expect(payload.capabilities.social.friends.allowUsername).toBe(true);
            expect(payload.capabilities.social.friends.requiredIdentityProviderId).toBeNull();
        });

        it("returns friends=false when identity provider is required but OAuth provider is not configured", async () => {
            resetEnv({
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: "1",
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: "0",
                GITHUB_CLIENT_ID: undefined,
                GITHUB_CLIENT_SECRET: undefined,
                GITHUB_REDIRECT_URL: undefined,
                GITHUB_REDIRECT_URI: undefined,
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.social.friends.enabled).toBe(false);
            expect(payload.capabilities.social.friends.allowUsername).toBe(false);
            expect(payload.capabilities.social.friends.requiredIdentityProviderId).toBe("github");
        });
    });

    describe("voice", () => {
        it("returns voice=false when ElevenLabs is not configured", async () => {
            resetEnv({
                NODE_ENV: "production",
                HAPPIER_FEATURE_VOICE__ENABLED: "1",
                ELEVENLABS_API_KEY: undefined,
                ELEVENLABS_AGENT_ID_PROD: undefined,
            });

            const payload = await getFeaturesPayload();
            // Voice settings should remain available (local / BYO voice), even when Happier Voice is misconfigured.
            expect(payload.features.voice.enabled).toBe(true);
            expect(payload.features.voice.happierVoice.enabled).toBe(false);
            expect(payload.capabilities.voice.configured).toBe(false);
            expect(payload.capabilities.voice.provider).toBe(null);
        });

        it("returns voice=true when voice is enabled and ElevenLabs is configured, without any RevenueCat key", async () => {
            resetEnv({
                NODE_ENV: "production",
                HAPPIER_FEATURE_VOICE__ENABLED: "1",
                ELEVENLABS_API_KEY: "el_key",
                ELEVENLABS_AGENT_ID_PROD: "agent_1",
                REVENUECAT_SECRET_KEY: undefined,
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.voice.enabled).toBe(true);
            expect(payload.features.voice.happierVoice.enabled).toBe(true);
            expect(payload.capabilities.voice.configured).toBe(true);
            expect(payload.capabilities.voice.provider).toBe("elevenlabs");
        });
    });

    describe("oauth providers", () => {
        it("marks github as configured=false when GitHub env is missing", async () => {
            resetEnv({
                GITHUB_CLIENT_ID: undefined,
                GITHUB_CLIENT_SECRET: undefined,
                GITHUB_REDIRECT_URL: undefined,
                GITHUB_REDIRECT_URI: undefined,
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.oauth.providers.github.enabled).toBe(true);
            expect(payload.capabilities.oauth.providers.github.configured).toBe(false);
        });

        it("marks github as configured=true when GitHub env is configured", async () => {
            resetEnv({
                GITHUB_CLIENT_ID: "client_id",
                GITHUB_CLIENT_SECRET: "client_secret",
                GITHUB_REDIRECT_URL: "https://example.com/v1/oauth/github/callback",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.oauth.providers.github.enabled).toBe(true);
            expect(payload.capabilities.oauth.providers.github.configured).toBe(true);
        });

        it("includes configured OIDC providers from AUTH_PROVIDERS_CONFIG_JSON", async () => {
            resetEnv({
                AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([
                    {
                        id: "Okta",
                        type: "oidc",
                        displayName: "Acme Okta",
                        issuer: "https://issuer.example.test",
                        clientId: "cid",
                        clientSecret: "secret",
                        redirectUrl: "https://api.example.test/v1/oauth/okta/callback",
                    },
                ]),
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.oauth.providers.okta).toEqual(
                expect.objectContaining({
                    enabled: true,
                    configured: true,
                }),
            );
        });
    });

    describe("OIDC environment secrets", () => {
        it("advertises resolved providers, rejects the whole set on a missing secret, and recovers without leaking secrets", async () => {
            const provider = {
                type: "oidc",
                displayName: "Acme OIDC",
                issuer: "https://issuer.example.test",
                clientId: "cid",
                redirectUrl: "https://api.example.test/v1/oauth/acme/callback",
            };
            const env = {
                AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([
                    { ...provider, id: "literal", clientSecret: "literal-private-value" },
                    { ...provider, id: "acme", clientSecretEnv: "ACME_OIDC_SECRET" },
                ]),
                ACME_OIDC_SECRET: "env-private-value",
            };

            resetEnv(env);
            const configured = await getFeaturesPayload();
            expect(configured.capabilities.oauth.providers.acme).toMatchObject({ configured: true, enabled: true });
            expect(configured.capabilities.oauth.providers.literal).toMatchObject({ configured: true, enabled: true });
            expect(configured.capabilities.auth.misconfig).toEqual([]);

            resetEnv({ ...env, ACME_OIDC_SECRET: undefined });
            const invalid = await getFeaturesPayload();
            expect(invalid.capabilities.oauth.providers).not.toHaveProperty("acme");
            expect(invalid.capabilities.oauth.providers).not.toHaveProperty("literal");
            expect(invalid.capabilities.auth.misconfig).toContainEqual(expect.objectContaining({
                code: "auth_providers_config_invalid",
                message: expect.stringContaining("ACME_OIDC_SECRET"),
            }));

            resetEnv(env);
            const recovered = await getFeaturesPayload();
            expect(recovered.capabilities.oauth.providers.acme).toMatchObject({ configured: true, enabled: true });
            expect(recovered.capabilities.auth.misconfig).toEqual([]);

            const serialized = JSON.stringify([configured, invalid, recovered]);
            expect(serialized).not.toContain("literal-private-value");
            expect(serialized).not.toContain("env-private-value");
        });
    });

    describe("auth recovery + ui", () => {
        it("exposes provider reset as enabled when configured", async () => {
            resetEnv({
                AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
                AUTH_SIGNUP_PROVIDERS: "github",
                HAPPIER_FEATURE_AUTH_RECOVERY__PROVIDER_RESET_ENABLED: "1",
                GITHUB_CLIENT_ID: "id",
                GITHUB_CLIENT_SECRET: "secret",
                GITHUB_REDIRECT_URL: "https://example.com/oauth/github/callback",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.auth.recovery.providerReset.enabled).toBe(true);
            expect(payload.capabilities.auth.recovery.providerReset.providers).toContain("github");
        });

        it("exposes provider reset as disabled when HAPPIER_FEATURE_AUTH_RECOVERY__PROVIDER_RESET_ENABLED=0", async () => {
            resetEnv({
                AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
                AUTH_SIGNUP_PROVIDERS: "github",
                HAPPIER_FEATURE_AUTH_RECOVERY__PROVIDER_RESET_ENABLED: "0",
                GITHUB_CLIENT_ID: "id",
                GITHUB_CLIENT_SECRET: "secret",
                GITHUB_REDIRECT_URL: "https://example.com/oauth/github/callback",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.auth.recovery.providerReset.enabled).toBe(false);
            expect(payload.capabilities.auth.recovery.providerReset.providers).toEqual([]);
        });

        it("defaults recovery key reminder UI flag to enabled", async () => {
            const payload = await getFeaturesPayload();
            expect(payload.features.auth.ui.recoveryKeyReminder.enabled).toBe(true);
        });

        it("allows disabling recovery key reminder UI via HAPPIER_FEATURE_AUTH_UI__RECOVERY_KEY_REMINDER_ENABLED=0", async () => {
            resetEnv({
                HAPPIER_FEATURE_AUTH_UI__RECOVERY_KEY_REMINDER_ENABLED: "0",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.auth.ui.recoveryKeyReminder.enabled).toBe(false);
        });
    });

    describe("auth login", () => {
        it("reports key-challenge login enabled by default", async () => {
            const payload = await getFeaturesPayload();
            expect(payload.features.auth.login.keyChallenge.enabled).toBe(true);
            expect(payload.capabilities.auth.login.methods).toEqual(
                expect.arrayContaining([{ id: "key_challenge", enabled: true }]),
            );
        });

        it("reports key-challenge login disabled when HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED=0", async () => {
            resetEnv({
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.auth.login.keyChallenge.enabled).toBe(false);
            expect(payload.capabilities.auth.login.methods).toEqual(
                expect.arrayContaining([{ id: "key_challenge", enabled: false }]),
            );
        });
    });

    describe("auth mtls", () => {
        it("exposes mtls policy details under capabilities.auth.mtls.policy", async () => {
            resetEnv({
                HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
                HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
                HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "CN=Example Root CA\ncn=Example Intermediate CA",
                HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com, example.org",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.auth.mtls).toEqual(
                expect.objectContaining({
                    policy: {
                        trustForwardedHeaders: true,
                        issuerAllowlist: { enabled: true, count: 2 },
                        emailDomainAllowlist: { enabled: true, count: 2 },
                    },
                }),
            );
        });
    });

    describe("encryption", () => {
        it("reports required_e2ee by default", async () => {
            resetEnv({
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
                HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "0",
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.encryption.plaintextStorage.enabled).toBe(false);
            expect(payload.features.encryption.accountOptOut.enabled).toBe(false);
            expect(payload.capabilities.encryption).toMatchObject({
                storagePolicy: "required_e2ee",
                allowAccountOptOut: false,
                defaultAccountMode: "e2ee",
                plainAccountSettingsAtRest: "server_sealed",
                plainAccountCredentialsAtRest: "server_sealed",
            });
        });

        it("reports plaintext storage enabled when policy is optional", async () => {
            resetEnv({
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.encryption.plaintextStorage.enabled).toBe(true);
            expect(payload.features.encryption.accountOptOut.enabled).toBe(true);
            expect(payload.capabilities.encryption).toMatchObject({
                storagePolicy: "optional",
                allowAccountOptOut: true,
                defaultAccountMode: "plain",
                plainAccountSettingsAtRest: "server_sealed",
                plainAccountCredentialsAtRest: "server_sealed",
            });
        });
    });

    describe("auth misconfiguration", () => {
        it("surfaces misconfig when AUTH_PROVIDERS_CONFIG_JSON is invalid", async () => {
            resetEnv({
                AUTH_PROVIDERS_CONFIG_JSON: "{ definitely: not-json }",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.auth.misconfig).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        code: "auth_providers_config_invalid",
                        kind: "auth-providers-config",
                        envVars: expect.arrayContaining(["AUTH_PROVIDERS_CONFIG_JSON"]),
                    }),
                ]),
            );
        });

        it("surfaces misconfig when required login providers reference unregistered provider", async () => {
            resetEnv({
                AUTH_REQUIRED_LOGIN_PROVIDERS: "okta",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.auth.login.requiredProviders).toEqual(["okta"]);
            expect(payload.capabilities.auth.misconfig).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        code: "auth_provider_unregistered_okta",
                        kind: "auth-provider-unregistered",
                        providerId: "okta",
                        envVars: expect.arrayContaining(["AUTH_PROVIDERS_CONFIG_PATH", "AUTH_PROVIDERS_CONFIG_JSON"]),
                    }),
                ]),
            );
        });
    });

    describe("bug reports", () => {
        it("returns bug report capability enabled by default", async () => {
            resetEnv({
                HAPPIER_FEATURE_BUG_REPORTS__ENABLED: undefined,
                HAPPIER_FEATURE_BUG_REPORTS__PROVIDER_URL: undefined,
                HAPPIER_FEATURE_BUG_REPORTS__DEFAULT_INCLUDE_DIAGNOSTICS: undefined,
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.bugReports.enabled).toBe(true);
            expect(payload.capabilities.bugReports.providerUrl).toBe("https://reports.happier.dev");
            expect(payload.capabilities.bugReports.defaultIncludeDiagnostics).toBe(true);
            expect(payload.capabilities.bugReports.contextWindowMs).toBe(30 * 60 * 1000);
        });

        it("allows disabling bug report capability via env", async () => {
            resetEnv({
                HAPPIER_FEATURE_BUG_REPORTS__ENABLED: "0",
                HAPPIER_FEATURE_BUG_REPORTS__PROVIDER_URL: "https://reports.enterprise.local",
                HAPPIER_FEATURE_BUG_REPORTS__DEFAULT_INCLUDE_DIAGNOSTICS: "0",
                HAPPIER_FEATURE_BUG_REPORTS__CONTEXT_WINDOW_MS: "60000",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.bugReports.enabled).toBe(false);
            expect(payload.capabilities.bugReports.providerUrl).toBe("https://reports.enterprise.local");
            expect(payload.capabilities.bugReports.defaultIncludeDiagnostics).toBe(false);
            expect(payload.capabilities.bugReports.contextWindowMs).toBe(60000);
        });

        it("fails closed when provider url env is invalid", async () => {
            resetEnv({
                HAPPIER_FEATURE_BUG_REPORTS__PROVIDER_URL: "invalid-provider-url",
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.bugReports.enabled).toBe(false);
            expect(payload.capabilities.bugReports.providerUrl).toBeNull();
        });
    });

    describe("automations", () => {
        it("returns automations enabled by default", async () => {
            resetEnv({
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: undefined,
            });

            const payload = await getFeaturesPayload();
            expect(payload.features.automations.enabled).toBe(true);
        });
    });

    describe("connected services", () => {
        it("defaults connectedServices.enabled to true", async () => {
            const payload = await getFeaturesPayload();
            expect(payload.features.connectedServices.enabled).toBe(true);
            expect(payload.capabilities.connectedServices.supportedServiceIds).toEqual(ConnectedServiceIdSchema.options);
        });

        it("returns connectedServices.enabled=false when HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED is off", async () => {
            resetEnv({
                HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: "0",
            });
            const payload = await getFeaturesPayload();
            expect(payload.features.connectedServices.enabled).toBe(false);
        });

        it("defaults connectedServices.quotas.enabled to true", async () => {
            const payload = await getFeaturesPayload();
            expect(payload.features.connectedServices.quotas.enabled).toBe(true);
        });

        it("returns connectedServices.quotas.enabled=false when HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED is off", async () => {
            resetEnv({
                HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: "0",
            });
            const payload = await getFeaturesPayload();
            expect(payload.features.connectedServices.quotas.enabled).toBe(false);
        });
    });

    describe("server url capabilities", () => {
        it("exposes canonicalServerUrl + webappUrl when configured via env", async () => {
            resetEnv({
                HAPPIER_PUBLIC_SERVER_URL: "https://stack.example.test/",
                HAPPIER_WEBAPP_URL: "https://ui.example.test/",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.server.canonicalServerUrl).toBe("https://stack.example.test");
            expect(payload.capabilities.server.webappUrl).toBe("https://ui.example.test");
        });

        it("exposes canonicalServerUrl when only HAPPIER_PUBLIC_SERVER_URL is set", async () => {
            resetEnv({
                HAPPIER_PUBLIC_SERVER_URL: "https://stack.example.test/",
                HAPPIER_WEBAPP_URL: undefined,
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.server.canonicalServerUrl).toBe("https://stack.example.test");
            expect(payload.capabilities.server.webappUrl).toBeUndefined();
        });

        it("exposes webappUrl when only HAPPIER_WEBAPP_URL is set", async () => {
            resetEnv({
                HAPPIER_PUBLIC_SERVER_URL: undefined,
                HAPPIER_WEBAPP_URL: "https://ui.example.test/",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.server.canonicalServerUrl).toBeUndefined();
            expect(payload.capabilities.server.webappUrl).toBe("https://ui.example.test");
        });

        it("derives webappUrl from canonicalServerUrl when the server serves UI at root and HAPPIER_WEBAPP_URL is unset", async () => {
            resetEnv({
                HAPPIER_PUBLIC_SERVER_URL: "https://stack.example.test/",
                HAPPIER_WEBAPP_URL: undefined,
                HAPPIER_SERVER_UI_DIR: "/tmp/ui",
                HAPPIER_SERVER_UI_PREFIX: "/",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.server.canonicalServerUrl).toBe("https://stack.example.test");
            expect(payload.capabilities.server.webappUrl).toBe("https://stack.example.test");
        });

        it("derives webappUrl from canonicalServerUrl plus the UI prefix when the server serves UI below root", async () => {
            resetEnv({
                HAPPIER_PUBLIC_SERVER_URL: "https://stack.example.test/base/",
                HAPPIER_WEBAPP_URL: undefined,
                HAPPIER_SERVER_UI_DIR: "/tmp/ui",
                HAPPIER_SERVER_UI_PREFIX: "/ui/",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.server.canonicalServerUrl).toBe("https://stack.example.test/base");
            expect(payload.capabilities.server.webappUrl).toBe("https://stack.example.test/base/ui");
        });

        it("strips userinfo/query/hash from advertised urls", async () => {
            resetEnv({
                HAPPIER_PUBLIC_SERVER_URL: "https://user:pass@stack.example.test/?q=1#frag",
                HAPPIER_WEBAPP_URL: "https://user:pass@ui.example.test/app/?q=1#frag",
            });

            const payload = await getFeaturesPayload();
            expect(payload.capabilities.server.canonicalServerUrl).toBe("https://stack.example.test");
            expect(payload.capabilities.server.webappUrl).toBe("https://ui.example.test/app");
        });

        it("exposes retention capabilities when retention env is configured", async () => {
            resetEnv({
                HAPPIER_SERVER_RETENTION__ENABLED: "true",
                HAPPIER_SERVER_RETENTION__SESSIONS__MODE: "delete_inactive",
                HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: "30",
                HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__MODE: "delete_older_than",
                HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__DAYS: "30",
            });

            const payload = await getFeaturesPayload();

            expect(payload.capabilities.server.retention).toMatchObject({
                policyVersion: 1,
                enabled: true,
                sessions: {
                    mode: "delete_inactive",
                    inactivityDays: 30,
                    requires: ["updatedAt", "lastActiveAt"],
                },
                accountChanges: {
                    mode: "delete_older_than",
                    days: 30,
                },
                voiceSessionLeases: {
                    mode: "keep_forever",
                },
            });
        });

        it("omits retention capabilities when retention is not effectively enabled", async () => {
            resetEnv({
                HAPPIER_SERVER_RETENTION__ENABLED: "false",
                HAPPIER_SERVER_RETENTION__SESSIONS__MODE: "delete_inactive",
                HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: "30",
                HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__MODE: "delete_older_than",
                HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__DAYS: "30",
            });

            const payload = await getFeaturesPayload();

            expect(payload.capabilities.server.retention).toBeUndefined();
        });
    });
});
