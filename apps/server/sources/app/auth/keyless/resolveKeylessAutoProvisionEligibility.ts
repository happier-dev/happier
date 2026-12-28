import { resolveKeylessAccountsAvailability } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";

export type KeylessAutoProvisionEligibility =
    | Readonly<{ ok: true; encryptionMode: "plain" }>
    | Readonly<{ ok: false; error: "e2ee-required" }>;

export function resolveKeylessAutoProvisionEligibility(env: NodeJS.ProcessEnv): KeylessAutoProvisionEligibility {
    if (!resolveKeylessAccountsAvailability(env).ok) return { ok: false, error: "e2ee-required" };
    return { ok: true, encryptionMode: "plain" };
}
