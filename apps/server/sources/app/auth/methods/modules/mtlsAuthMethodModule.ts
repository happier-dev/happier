import type { AuthMethodModule } from "@/app/auth/methods/types";

import { registerMtlsAuthRoutes } from "@/app/auth/providers/mtls/registerMtlsAuthRoutes";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { resolveKeylessAutoProvisionEligibility } from "@/app/auth/keyless/resolveKeylessAutoProvisionEligibility";
import { resolveKeylessAccountsEnabled } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";
import { isMtlsForwardedAuthenticationEnabled, readMtlsMappingAdmission } from "@/app/auth/providers/mtls/mtlsIdentity";

export const mtlsAuthMethodModule: AuthMethodModule = Object.freeze({
    id: "mtls",
    accountIdentityProviderId: "mtls",
    allowsExternalIdentityDisconnect: true,
    resolveAuthMethod: ({ env }) => {
        const mtlsEnv = readAuthMtlsFeatureEnv(env);
        const forwarded = isMtlsForwardedAuthenticationEnabled(env) && readMtlsMappingAdmission(env, mtlsEnv) !== "changed";
        const gateEnabled = forwarded && resolveKeylessAccountsEnabled(env);
        const provisionEligible = resolveKeylessAutoProvisionEligibility(env).ok;
        return {
            id: "mtls",
            actions: [
                { id: "login", enabled: gateEnabled, mode: "keyless" },
                { id: "connect", enabled: forwarded, mode: "either" },
                {
                    id: "provision",
                    enabled: forwarded && mtlsEnv.autoProvision,
                    mode: "keyed",
                },
                { id: "provision", enabled: gateEnabled && mtlsEnv.autoProvision && provisionEligible, mode: "keyless" },
            ],
            ui: { displayName: "Certificate", iconHint: null },
        };
    },
    registerRoutes: (app) => registerMtlsAuthRoutes(app),
});
