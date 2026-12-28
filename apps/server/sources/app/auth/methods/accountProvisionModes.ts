import type { AccountProvisionMode } from "@/app/auth/methods/types";

import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { resolveKeylessAccountsAvailability } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";

/**
 * Account protection modes a Home currently admits for new Accounts, read from
 * the existing encryption/storage policy owner.
 *
 * Plain requires keyless accounts. Encrypted Account creation requires a
 * storage policy that allows encryption.
 */
export function resolveAllowedAccountProvisionModes(
    env: NodeJS.ProcessEnv,
): readonly AccountProvisionMode[] {
    const modes: AccountProvisionMode[] = [];
    if (resolveKeylessAccountsAvailability(env).ok) modes.push("plain");
    if (readEncryptionFeatureEnv(env).storagePolicy !== "plaintext_only") modes.push("e2ee");
    return Object.freeze(modes);
}

/**
 * The Home's recommended default protection for a new Account. With both modes
 * permitted the existing encryption posture recommends nothing in particular and
 * the client presents the explicit choice.
 */
export function resolveRecommendedAccountProvisionMode(
    env: NodeJS.ProcessEnv,
): AccountProvisionMode | null {
    const allowed = resolveAllowedAccountProvisionModes(env);
    return allowed.length === 1 ? allowed[0]! : null;
}
