import { readBackupVaultLapsesInTx } from "@/app/backupVault/lifecycle";
import type { Tx } from "@/storage/inTx";

import { readProviderQueueFactsBatchInTx, type QueueProviderHealth } from "./providerPlanCandidates";

export type BillingQueueFacts = Readonly<{
    accountId: string;
    provider: Readonly<{
        state: "verified" | "recovery_needed";
        polar: QueueProviderHealth | null;
        revenueCat: QueueProviderHealth | null;
    }>;
    vault: Readonly<{ state: "none" | "lapsed" | "unknown"; lapsedAt: string | null }>;
}>;

/** Projects one bounded Account page; Home owns authorization, selection and pagination. */
export async function readBillingQueueFactsInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
}>): Promise<BillingQueueFacts[]> {
    const ids = [...new Set(input.accountIds)];
    const [providers, vaults] = await Promise.all([
        readProviderQueueFactsBatchInTx(tx, ids),
        readBackupVaultLapsesInTx(tx, ids),
    ]);
    return ids.map(accountId => ({
        accountId,
        provider: providers.get(accountId) ?? { state: "recovery_needed", polar: null, revenueCat: null },
        vault: vaults.get(accountId) ?? { state: "unknown", lapsedAt: null },
    }));
}
