import { describe, expect, it } from "vitest";

import { resolveAuthFeature } from "./authFeature";

function getMethod(feature: any, id: string): any | null {
    const methods = feature?.capabilities?.auth?.methods;
    if (!Array.isArray(methods)) return null;
    const normalized = id.toLowerCase();
    return methods.find((m) => String(m?.id ?? "").toLowerCase() === normalized) ?? null;
}

describe("resolveAuthFeature (auth.methods)", () => {
    it("exposes key_challenge + mtls as auth methods when enabled", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "https://server.example.test/api",
            HAPPIER_SERVER_IDENTITY_ID: "srv_featureIdentity123",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "192.0.2.10",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        } as NodeJS.ProcessEnv);

        const keyChallenge = getMethod(feature, "key_challenge");
        expect(keyChallenge).toMatchObject({ id: "key_challenge" });
        expect(keyChallenge.actions).toEqual(
            expect.arrayContaining([
                { id: "login", enabled: true, mode: "keyed" },
                { id: "provision", enabled: true, mode: "keyed" },
            ]),
        );
        expect(feature?.capabilities?.auth?.keyChallenge?.v2).toBe(true);

        const mtls = getMethod(feature, "mtls");
        expect(mtls).toMatchObject({ id: "mtls" });
        expect(mtls.actions).toEqual(
            expect.arrayContaining([{ id: "login", enabled: true, mode: "keyless" }]),
        );
    });

    it("advertises key-challenge v2 on a Home without a configured address", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_SERVER_IDENTITY_ID: "srv_featureIdentity123",
        } as NodeJS.ProcessEnv);

        expect(feature?.features?.auth?.login?.keyChallenge?.enabled).toBe(true);
        expect(feature?.capabilities?.auth?.keyChallenge?.v2).toBe(true);
    });

    it("advertises key-challenge v2 only when a server identity is available", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "https://server.example.test/api",
        } as NodeJS.ProcessEnv);

        expect(feature?.features?.auth?.login?.keyChallenge?.enabled).toBe(true);
        expect(feature?.capabilities?.auth?.keyChallenge?.v2).toBe(false);
    });

    it("disables key_challenge provisioning when key-challenge login is disabled", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            HAPPIER_SERVER_IDENTITY_ID: "srv_disabled_key_challenge",
        } as NodeJS.ProcessEnv);

        const keyChallenge = getMethod(feature, "key_challenge");
        expect(keyChallenge).toMatchObject({ id: "key_challenge" });
        expect(keyChallenge.actions).toEqual(
            expect.arrayContaining([{ id: "provision", enabled: false, mode: "keyed" }]),
        );
        const signupMethods = feature?.capabilities?.auth?.signup?.methods ?? [];
        const anonymous = signupMethods.find((m: any) => String(m?.id ?? "").toLowerCase() === "anonymous") ?? null;
        expect(anonymous?.enabled).toBe(false);
        expect(feature?.features?.auth?.login?.keyChallenge?.enabled).toBe(false);
        expect(feature?.capabilities?.auth?.keyChallenge?.v2).toBe(true);
    });

    it("disables mTLS provisioning when keyless auto-provision eligibility is not satisfied", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "192.0.2.10",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
        } as NodeJS.ProcessEnv);

        const mtls = getMethod(feature, "mtls");
        expect(mtls).toMatchObject({ id: "mtls" });
        expect(mtls.actions).toEqual(
            expect.arrayContaining([{ id: "provision", enabled: false, mode: "keyless" }]),
        );
    });

    it("publishes keyed certificate provisioning without advertising keyless login or asking to disable E2EE", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "192.0.2.10",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "0",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
        } as NodeJS.ProcessEnv);

        expect(getMethod(feature, "mtls").actions).toEqual(expect.arrayContaining([
            { id: "provision", enabled: true, mode: "keyed" },
            { id: "login", enabled: false, mode: "keyless" },
        ]));
        expect(feature?.capabilities?.auth?.misconfig ?? []).not.toEqual(
            expect.arrayContaining([expect.objectContaining({ code: "auth_mtls_keyless_unavailable" })]),
        );
    });

    it("keeps encrypted certificate restore available without recommending plaintext", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "0",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "192.0.2.10",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
        } as NodeJS.ProcessEnv);

        expect(getMethod(feature, "mtls").actions).toEqual(expect.arrayContaining([
            { id: "connect", enabled: true, mode: "either" },
            { id: "provision", enabled: false, mode: "keyed" },
            { id: "login", enabled: false, mode: "keyless" },
        ]));
        const misconfig = feature?.capabilities?.auth?.misconfig ?? [];
        expect(misconfig).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: "auth_mtls_keyless_unavailable" })]));
    });

    it("tells the operator when the encryption settings leave no kind of account to create", () => {
        const misconfigFor = (keylessAccounts?: string) => resolveAuthFeature({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "plaintext_only",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: keylessAccounts,
        } as NodeJS.ProcessEnv)?.capabilities?.auth?.misconfig ?? [];

        expect(misconfigFor("0")).toEqual([expect.objectContaining({
            code: "auth_no_account_mode",
            envVars: ["HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED"],
        })]);
        expect(misconfigFor()).toEqual([]);
        expect(misconfigFor("1")).toEqual([]);
    });

    it("enables keyless OAuth provisioning on optional servers regardless of DEFAULT_ACCOUNT_MODE", () => {
        const feature = resolveAuthFeature({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: "1",
            GITHUB_CLIENT_ID: "id",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://example.test/v1/oauth/github/callback",
        } as NodeJS.ProcessEnv);

        const github = getMethod(feature, "github");
        expect(github).toMatchObject({ id: "github" });
        expect(github.actions).toEqual(
            expect.arrayContaining([{ id: "provision", enabled: true, mode: "keyless" }]),
        );
        expect(github.actions).toEqual(
            expect.arrayContaining([{ id: "login", enabled: true, mode: "keyless" }]),
        );
    });

    it("projects built-in and valid deployment providers despite unrelated deployment errors", () => {
        const feature = resolveAuthFeature({
            AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([
                {
                    id: "github",
                    type: "oidc",
                    displayName: "Collision",
                    issuer: "https://collision.example.test",
                    clientId: "cid",
                    clientAuthenticationMethod: "client_secret_post",
                    clientSecret: "secret",
                    redirectUrl: "https://server.example.test/v1/oauth/collision/callback",
                    allow: { usersAllowlist: ["reserved-user"] },
                },
                {
                    id: "broken",
                    type: "oidc",
                    displayName: "Broken",
                    issuer: "not-a-url",
                    clientId: "cid",
                    clientAuthenticationMethod: "client_secret_post",
                    clientSecret: "secret",
                    redirectUrl: "https://server.example.test/v1/oauth/broken/callback",
                },
                {
                    id: "valid",
                    type: "oidc",
                    displayName: "Valid",
                    issuer: "https://issuer.example.test",
                    clientId: "cid",
                    clientAuthenticationMethod: "client_secret_post",
                    clientSecret: "secret",
                    redirectUrl: "https://server.example.test/v1/oauth/valid/callback",
                },
            ]),
        } as NodeJS.ProcessEnv);

        expect(getMethod(feature, "github")).not.toBeNull();
        expect(getMethod(feature, "key_challenge")).not.toBeNull();
        expect(getMethod(feature, "mtls")).not.toBeNull();
        expect(getMethod(feature, "valid")).not.toBeNull();
        expect(getMethod(feature, "broken")).toBeNull();
        expect(feature.capabilities?.auth?.providers?.github?.offboarding?.enabled).toBe(false);
        expect(feature.capabilities?.auth?.misconfig).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ code: "auth_providers_config_invalid" }),
            ]),
        );
    });
});
