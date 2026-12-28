import { normalizeAuthMethodId } from "@happier-dev/protocol/auth/providers";

import type { FeaturesPayloadDelta, FeaturesResponse } from "./types";
import { hasDedicatedCertificateGateways } from "@/app/api/utils/apiProxyTrust";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import { resolvePairingAuthPolicyFromEnv } from "@/app/api/routes/auth/pairingAuthPolicy";
import { resolveDeploymentAuthProviderFeatures } from "@/app/auth/providers/deploymentProviderFeatures";
import { readAuthFeatureEnv, readAuthMtlsFeatureEnv } from "./catalog/readFeatureEnv";
import { readAuthOauthKeylessFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import {
    resolveEffectiveAuthMethodDecisions,
    toPublishedAuthMethods,
} from "@/app/auth/methods/effectiveAuthMethods";
import { resolveAllowedAccountProvisionModes } from "@/app/auth/methods/accountProvisionModes";
import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import { resolveKeylessAccountsEnabled } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";
import { resolveKeylessAutoProvisionEligibility } from "@/app/auth/keyless/resolveKeylessAutoProvisionEligibility";
import { resolveKeylessAccountsAvailability } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";
import { readCachedServerIdentityIdForHotPath } from "@/app/serverIdentity/serverIdentity";
import { EMAIL_PASSWORD_AUTH_METHOD_ID } from "@/app/auth/methods/modules/emailPasswordAuthMethodModule";

/** Select an eligible executable action from the actions actually offered for this entry. */
export function selectAuthAutomaticStart<T extends Readonly<{
    methodId: string;
    action: string;
    mode: string;
}>>(env: NodeJS.ProcessEnv, offered: readonly T[]): T | null {
    const { uiAutoRedirectEnabled, uiAutoRedirectProviderId } = readAuthFeatureEnv(env);
    if (!uiAutoRedirectEnabled || offered.some((action) =>
        action.methodId === "key_challenge" && action.action === "provision")) return null;

    const eligible = offered.filter(({ methodId, action }) => methodId
        && methodId !== "key_challenge" && methodId !== EMAIL_PASSWORD_AUTH_METHOD_ID
        && (action === "login" || action === "provision"));
    const isKeyedProvision = ({ action, mode }: T) => action === "provision" && (mode === "keyed" || mode === "either");
    const isKeylessLogin = ({ action, mode }: T) => action === "login" && (mode === "keyless" || mode === "either");
    const signup = new Set(eligible.filter(isKeyedProvision).map(({ methodId }) => methodId));
    const candidates = signup.size ? signup : new Set(eligible.map(({ methodId }) => methodId));
    const preferred = normalizeAuthMethodId(uiAutoRedirectProviderId)
        || (candidates.size === 1 ? candidates.values().next().value : null);
    const matching = eligible.filter(({ methodId }) => methodId === preferred);
    return matching.find(isKeyedProvision) ?? matching.find(isKeylessLogin) ?? matching[0] ?? null;
}

function uniqueStrings(values: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of values) {
        const id = v.toLowerCase();
        if (!id) continue;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

export function deriveLegacySignupMethodsFromAuthMethods(
    authMethods: NonNullable<FeaturesResponse['capabilities']['auth']['methods']>,
    retainedMethodIds?: readonly string[],
): Array<{ id: string; enabled: boolean }> {
    const isEnabled = (legacyId: string): boolean => {
        const methodId = legacyId.trim().toLowerCase() === 'anonymous'
            ? 'key_challenge'
            : legacyId.trim().toLowerCase();
        const method = authMethods.find((candidate) => candidate.id.trim().toLowerCase() === methodId);
        return method?.actions.some(
            (action) => action.id === 'provision' && action.enabled && (action.mode === 'keyed' || action.mode === 'either'),
        ) === true;
    };
    if (retainedMethodIds) {
        return retainedMethodIds.map((id) => ({ id, enabled: isEnabled(id) }));
    }
    return [
        { id: 'anonymous', enabled: isEnabled('anonymous') },
        ...authMethods
            .filter((method) => {
                const id = method.id.trim().toLowerCase();
                return id !== 'key_challenge' && id !== 'mtls' && method.actions.some(
                    (action) => action.id === 'provision' && action.enabled && (action.mode === 'keyed' || action.mode === 'either'),
                );
            })
            .map((method) => ({ id: method.id.trim().toLowerCase(), enabled: true })),
    ];
}

export function resolveAuthFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const featureEnv = readAuthFeatureEnv(env);
    const mtlsEnv = readAuthMtlsFeatureEnv(env);
    const policy = resolveAuthPolicyFromEnv(env);
    const authProviderRegistryResult = resolveDeploymentAuthProviderFeatures(env);
    const authProviderRegistry = authProviderRegistryResult.providers;

    // One effective decision feeds publication, request admission, startup safety
    // and Home administration. This function only translates it to the
    // `/v1/features` wire; it decides no availability itself.
    const effectiveMethodDecisions = resolveEffectiveAuthMethodDecisions({ env });
    const keyChallengeMethod =
        effectiveMethodDecisions.find((m) => String(m?.id ?? "").trim().toLowerCase() === "key_challenge") ?? null;
    const keyChallengeLoginEnabled =
        keyChallengeMethod?.actions?.some((a: any) => a?.id === "login" && a?.enabled === true) === true;
    // The ordinary proof protocol also serves renewal when new key sign-ins are disabled.
    const keyChallengeV2Available = readCachedServerIdentityIdForHotPath(env) !== null;

    const mtlsAdmission = resolveMtlsHomeAdmissionForDecisions(effectiveMethodDecisions);
    const mtlsGateEnabled = mtlsAdmission.keylessLogin;

    const signupProviders = uniqueStrings(policy.signupProviders);
    const requiredLoginProviders = uniqueStrings(policy.requiredLoginProviders);

    const misconfig: FeaturesResponse["capabilities"]["auth"]["misconfig"] = [];
    for (const error of policy.configurationErrors ?? []) {
        misconfig.push({
            code: "auth_sign_in_service_config_invalid",
            message: error,
            kind: "auth-sign-in-service-config",
            envVars: [
                "HAPPIER_AUTH_SIGN_IN_SERVICE_MODE",
                "HAPPIER_AUTH_SIGN_IN_SERVICE_URL",
                "HAPPIER_AUTH_SIGN_IN_SERVICE_SERVER_IDENTITY_ID",
                "HAPPIER_ACCOUNT_SERVICE_DISPLAY_NAME",
            ],
        });
    }
    for (const err of authProviderRegistryResult.errors) {
        misconfig.push({
            code: "auth_providers_config_invalid",
            message: err,
            kind: "auth-providers-config",
            envVars: ["AUTH_PROVIDERS_CONFIG_PATH", "AUTH_PROVIDERS_CONFIG_JSON"],
        });
    }
    for (const providerId of new Set([...signupProviders, ...requiredLoginProviders])) {
        const resolver = authProviderRegistry.find((p) => p.id === providerId);
        if (!resolver) {
            misconfig.push({
                code: `auth_provider_unregistered_${providerId}`,
                message: `Provider "${providerId}" is referenced by server auth policy but is not registered. Configure it via AUTH_PROVIDERS_CONFIG_PATH/AUTH_PROVIDERS_CONFIG_JSON (OIDC) or enable the built-in provider.`,
                kind: "auth-provider-unregistered",
                providerId,
                envVars: ["AUTH_PROVIDERS_CONFIG_PATH", "AUTH_PROVIDERS_CONFIG_JSON"],
            });
            continue;
        }
        if (resolver.requiresOAuth && !resolver.isConfigured(env)) {
            misconfig.push({
                code: `${resolver.id}_oauth_not_configured`,
                message: `${resolver.id} OAuth is required by server auth policy but is not configured.`,
                kind: "oauth-not-configured",
                providerId: resolver.id,
            });
        }
    }

    if (resolveAllowedAccountProvisionModes(env).length === 0) {
        misconfig.push({
            code: "auth_no_account_mode",
            message: "Nobody can create an account by email or with a provider: only unencrypted accounts are allowed, but they are turned off. Set HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED=1 or allow encrypted accounts with HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY=optional.",
            kind: "auth-account-mode",
            envVars: ["HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED"],
        });
    }

    if (mtlsEnv.enabled && !mtlsGateEnabled && !mtlsAdmission.provision.e2ee && !mtlsAdmission.restoreExisting) {
        if (mtlsEnv.mode === "direct") {
            misconfig.push({
                code: "auth_mtls_not_configured",
                message:
                    "mTLS is enabled but direct mode is not supported yet. Use forwarded mode with trusted identity headers.",
                kind: "auth-mtls-config",
                envVars: ["HAPPIER_FEATURE_AUTH_MTLS__ENABLED", "HAPPIER_FEATURE_AUTH_MTLS__MODE"],
            });
        } else if (!mtlsEnv.trustForwardedHeaders) {
            misconfig.push({
                code: "auth_mtls_not_configured",
                message:
                    "mTLS requires a trusted gateway input. Check the forwarded format, identity source and trust settings.",
                kind: "auth-mtls-config",
                envVars: [
                    "HAPPIER_FEATURE_AUTH_MTLS__ENABLED",
                    "HAPPIER_FEATURE_AUTH_MTLS__MODE",
                    "HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS",
                    "HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT",
                    "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE",
                ],
            });
        } else if (!hasDedicatedCertificateGateways(env)) {
            misconfig.push({
                code: "auth_mtls_not_configured",
                kind: "auth-mtls-config",
                message: "Certificate sign-in requires dedicated gateway peer addresses in HAPPIER_SERVER_TRUST_PROXY. Restart after changing that setting.",
                envVars: ["HAPPIER_SERVER_TRUST_PROXY"],
            });
        } else {
            const availability = resolveKeylessAccountsAvailability(env);
            if (!availability.ok) {
                    misconfig.push({
                        code: "auth_mtls_keyless_unavailable",
                        message:
                            availability.reason === "e2ee-required"
                            ? "mTLS is enabled, but keyless accounts are unavailable because the server storage policy requires E2EE. Set HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY=optional|plaintext_only and enable HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED=1."
                            : "mTLS is enabled, but keyless accounts are disabled. Enable HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED=1 and ensure plaintext storage is allowed.",
                        kind: "auth-mtls-keyless",
                        envVars: [
                            "HAPPIER_FEATURE_AUTH_MTLS__ENABLED",
                            "HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED",
                            "HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY",
                        ],
                    });
                }
            }
        }

    const providers: FeaturesResponse["capabilities"]["auth"]["providers"] = {};
    for (const provider of authProviderRegistry) {
        providers[provider.id] = provider.resolveFeatures({ env, policy });
    }

    // The complete contextual (Team/invitation) method list is Lane 03's
    // `POST /v1/auth/entry` projection, not this static payload.
    const authMethods: FeaturesResponse["capabilities"]["auth"]["methods"] =
        toPublishedAuthMethods(effectiveMethodDecisions);

    const signupMethods = deriveLegacySignupMethodsFromAuthMethods(authMethods);

    const loginMethods: Array<{ id: string; enabled: boolean }> = [
        { id: "key_challenge", enabled: keyChallengeLoginEnabled },
        { id: "mtls", enabled: mtlsGateEnabled },
    ];

    const autoRedirectEnabled = featureEnv.uiAutoRedirectEnabled;
    const recoveryKeyReminderEnabled = featureEnv.uiRecoveryKeyReminderEnabled;
    const enabledExternalSignupProviders = signupMethods
        .filter((m) => m.enabled && m.id !== "anonymous")
        .map((m) => String(m.id).trim().toLowerCase())
        .filter(Boolean);

    const providerResetFlag = featureEnv.recoveryProviderResetEnabled;
    const providerResetProviders = providerResetFlag
        ? enabledExternalSignupProviders.filter((id) => {
              const resolver = authProviderRegistry.find((p) => p.id === id);
              if (!resolver) return false;
              if (!resolver.requiresOAuth) return true;
              return resolver.isConfigured(env);
          })
        : [];
    const providerResetEnabled = providerResetFlag && providerResetProviders.length > 0;

    const autoRedirectProviderId = selectAuthAutomaticStart(env, authMethods.flatMap((method) => {
        const methodId = normalizeAuthMethodId(method.id);
        return method.actions
            .filter(({ enabled, id, mode }) => enabled && (methodId !== "mtls" || (id === "login" && mode === "keyless")))
            .map(({ id, mode }) => ({ methodId, action: id, mode }));
    }))?.methodId ?? null;

    return {
        features: {
            auth: {
                mtls: {
                    enabled: mtlsGateEnabled,
                },
                recovery: {
                    providerReset: {
                        enabled: providerResetEnabled,
                    },
                },
                login: {
                    keyChallenge: {
                        enabled: keyChallengeLoginEnabled,
                    },
                },
                pairing: {
                    desktopQrMobileScan: {
                        enabled: featureEnv.pairingDesktopQrMobileScanEnabled,
                    },
                    boundQrV2: {
                        enabled: featureEnv.pairingDesktopQrMobileScanEnabled,
                    },
                },
                ui: {
                    recoveryKeyReminder: {
                        enabled: recoveryKeyReminderEnabled,
                    },
                },
            },
        },
        capabilities: {
            auth: {
                methods: authMethods,
                keyChallenge: {
                    v2: keyChallengeV2Available,
                },
                pairing: { ttlMs: resolvePairingAuthPolicyFromEnv(env).ttlMs },
                signup: { methods: signupMethods },
                login: { methods: loginMethods, requiredProviders: requiredLoginProviders },
                recovery: {
                    providerReset: {
                        providers: providerResetEnabled ? providerResetProviders : [],
                    },
                },
                mtls: {
                    mode: mtlsEnv.mode,
                    autoProvision: mtlsEnv.autoProvision,
                    identitySource: mtlsEnv.identitySource,
                    policy: {
                        trustForwardedHeaders: mtlsEnv.trustForwardedHeaders,
                        issuerAllowlist: {
                            enabled: mtlsEnv.allowedIssuers.length > 0,
                            count: mtlsEnv.allowedIssuers.length,
                        },
                        emailDomainAllowlist: {
                            enabled: mtlsEnv.allowedEmailDomains.length > 0,
                            count: mtlsEnv.allowedEmailDomains.length,
                        },
                    },
                },
                ui: {
                    autoRedirect: {
                        enabled: autoRedirectEnabled,
                        providerId: autoRedirectProviderId,
                    },
                },
                providers,
                misconfig,
            },
        },
    };
}
