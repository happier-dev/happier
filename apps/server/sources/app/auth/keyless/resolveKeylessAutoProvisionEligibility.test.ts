import { describe, expect, it } from "vitest";

import { resolveKeylessAutoProvisionEligibility } from "./resolveKeylessAutoProvisionEligibility";

describe("resolveKeylessAutoProvisionEligibility", () => {
    it.each([
        { keylessEnabled: "0", storagePolicy: "optional", defaultAccountMode: "plain", allowed: false, storagePolicyReads: 0 },
        { keylessEnabled: "1", storagePolicy: "required_e2ee", defaultAccountMode: "e2ee", allowed: false, storagePolicyReads: 1 },
        { keylessEnabled: "1", storagePolicy: "optional", defaultAccountMode: "e2ee", allowed: true, storagePolicyReads: 1 },
    ])("resolves provisioning with keyless=$keylessEnabled and storagePolicy=$storagePolicy", ({
        keylessEnabled, storagePolicy, defaultAccountMode, allowed, storagePolicyReads,
    }) => {
        let reads = 0;
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: keylessEnabled,
            get HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY() {
                reads++;
                return storagePolicy;
            },
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: defaultAccountMode,
        };

        expect(resolveKeylessAutoProvisionEligibility(env)).toEqual(allowed
            ? { ok: true, encryptionMode: "plain" }
            : { ok: false, error: "e2ee-required" });
        expect(reads).toBe(storagePolicyReads);
    });
});

