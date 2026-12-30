import { evaluateFeatureBuildPolicy } from "@happier-dev/protocol/features/buildPolicy";
import { readServerConfigRaw } from "@happier-dev/protocol/serverConfig/serverConfigCodec";

import { FEATURE_CONFIG } from "@/app/features/catalog/featureServerConfig";
import { readE2eeFeatureEnv, readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { resolveServerFeatureBuildPolicy } from "@/app/features/catalog/serverFeatureBuildPolicy";

export type KeylessAccountsAvailability =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reason: "keyless-disabled" | "e2ee-required" }>;

export function resolveKeylessAccountsAvailability(env: NodeJS.ProcessEnv): KeylessAccountsAvailability {
    const buildPolicy = resolveServerFeatureBuildPolicy(env);
    const encryptionEnv = readEncryptionFeatureEnv(env);
    // A plaintext-only Home has no other kind of Account to offer, so an unset flag means on there.
    const enabled = readE2eeFeatureEnv(env).keylessAccountsEnabled
        || (encryptionEnv.storagePolicy === "plaintext_only"
            && readServerConfigRaw(env, FEATURE_CONFIG.e2eeKeylessAccountsEnabled) === null);
    if (!enabled || evaluateFeatureBuildPolicy(buildPolicy, "e2ee.keylessAccounts") === "deny") {
        return { ok: false, reason: "keyless-disabled" };
    }
    if (encryptionEnv.storagePolicy === "required_e2ee" || evaluateFeatureBuildPolicy(buildPolicy, "encryption.plaintextStorage") === "deny") {
        return { ok: false, reason: "e2ee-required" };
    }
    return { ok: true };
}

export function resolveKeylessAccountsEnabled(env: NodeJS.ProcessEnv): boolean {
    return resolveKeylessAccountsAvailability(env).ok;
}
