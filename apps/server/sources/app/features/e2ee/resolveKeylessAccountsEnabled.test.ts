import { describe, expect, it } from "vitest";

import { resolveAllowedAccountProvisionModes } from "@/app/auth/methods/accountProvisionModes";
import { findEffectiveAuthMethodDecision } from "@/app/auth/methods/effectiveAuthMethods";
import { FEATURE_CONFIG } from "@/app/features/catalog/featureServerConfig";
import { composeHomeConfigEnv } from "@/app/home/settings/homeConfigOverlay";

import { resolveKeylessAccountsAvailability, resolveKeylessAccountsEnabled } from "./resolveKeylessAccountsEnabled";

describe("resolveKeylessAccountsEnabled", () => {
    it.each([
        { keyless: undefined, modes: ["plain"] },
        { keyless: "", modes: ["plain"] },
        { keyless: "0", modes: [] },
    ])("resolves new Account modes on plaintext-only Homes with a keyless setting of $keyless", ({ keyless, modes }) => {
        expect(resolveAllowedAccountProvisionModes({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "plaintext_only",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: keyless,
        })).toEqual(modes);
    });

    it.each([
        { deployment: "0", saved: undefined, policy: true },
        { deployment: "", saved: false, policy: undefined },
        { deployment: "", saved: undefined, policy: false },
    ])("keeps an explicit keyless opt-out on a plaintext-only Home ($deployment, $saved, $policy)", ({ deployment, saved, policy }) => {
        const key = FEATURE_CONFIG.e2eeKeylessAccountsEnabled.key;
        const env = composeHomeConfigEnv({
            base: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "plaintext_only",
                [key]: deployment,
            },
            settingsValues: saved === undefined ? {} : { [key]: saved },
            policyValues: policy === undefined ? {} : { [key]: policy },
            openedSecrets: {},
        }, { snapshot: true });
        expect(resolveAllowedAccountProvisionModes(env)).toEqual([]);
    });

    it("offers no Account mode when a plaintext-only deployment has an encrypted-only Home policy", () => {
        const decision = findEffectiveAuthMethodDecision({
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "plaintext_only",
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: "1",
            },
            emailDeliveryReady: true,
            homeAuthenticationPolicy: { status: "narrowed", policy: { v: 1, permittedAccountModes: ["e2ee"] } },
        }, "email_password");
        expect(decision?.allowedProvisionModes).toEqual([]);
    });

    it.each(["e2ee.keylessAccounts", "encryption.plaintextStorage"])(
        "honors a build denial of %s on a plaintext-only Home with no keyless setting",
        (deniedFeature) => {
            expect(resolveAllowedAccountProvisionModes({
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "plaintext_only",
                HAPPIER_BUILD_FEATURES_DENY: deniedFeature,
            })).toEqual([]);
        },
    );

    it("fails closed when keyless accounts env var is unset", () => {
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        };

        expect(resolveKeylessAccountsAvailability(env)).toEqual({ ok: false, reason: "keyless-disabled" });
        expect(resolveKeylessAccountsEnabled(env)).toBe(false);
    });

    it("fails closed when storage policy requires E2EE", () => {
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
        };

        expect(resolveKeylessAccountsAvailability(env)).toEqual({ ok: false, reason: "e2ee-required" });
        expect(resolveKeylessAccountsEnabled(env)).toBe(false);
    });

    it("allows keyless accounts when explicitly enabled and plaintext storage is allowed", () => {
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        };

        expect(resolveKeylessAccountsAvailability(env)).toEqual({ ok: true });
        expect(resolveKeylessAccountsEnabled(env)).toBe(true);
    });

    it.each([
        { policy: { HAPPIER_BUILD_FEATURES_DENY: "e2ee.keylessAccounts" }, reason: "keyless-disabled" },
        { policy: { HAPPIER_BUILD_FEATURES_DENY: "encryption.plaintextStorage" }, reason: "e2ee-required" },
        { policy: { HAPPIER_BUILD_FEATURES_ALLOW: "e2ee.keylessAccounts" }, reason: "e2ee-required" },
    ])("refuses keyless accounts when build policy removes a required feature: $policy", ({ policy, reason }) => {
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            ...policy,
        };
        expect(resolveKeylessAccountsAvailability(env)).toEqual({ ok: false, reason });
        expect(resolveKeylessAccountsEnabled(env)).toBe(false);
    });

    it("allows keyless accounts when build policy permits both required features", () => {
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_BUILD_FEATURES_ALLOW: "e2ee.keylessAccounts,encryption.plaintextStorage",
        };
        expect(resolveKeylessAccountsAvailability(env)).toEqual({ ok: true });
    });
});

