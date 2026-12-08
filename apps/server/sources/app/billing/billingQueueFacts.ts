import { readBackupVaultLapsesInTx } from "@/app/backupVault/lifecycle";
import type { Tx } from "@/storage/inTx";

import { readProviderQueueFactsBatchInTx, type QueueProviderHealth } from "./providerPlanCandidates";

export type BillingQueueFacts = Readonly<{
    accountId: string;
    provider: Readonly<{
        state: "verified" | "recovery_needed" | "unobserved";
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
    if (ids.length === 0) return [];
    const [providers, vaults, accounts] = await Promise.all([
        readProviderQueueFactsBatchInTx(tx, ids),
        readBackupVaultLapsesInTx(tx, ids),
        tx.account.findMany({ where: { id: { in: ids } }, select: { id: true, plan: true, planSource: true } }),
    ]);
    const byAccount = new Map(accounts.map(account => [account.id, account]));
    return ids.map(accountId => ({
        accountId,
        provider: (() => {
            const facts = providers.get(accountId);
            if (facts?.state === "verified") return { state: "verified" as const, polar: facts.polar, revenueCat: facts.revenueCat };
            const account = byAccount.get(accountId);
            const knownPayer = !!account?.plan && !!account.planSource && account.planSource !== "manual" && account.planSource !== "team";
            return { state: knownPayer || facts?.hasCandidate ? "recovery_needed" as const : "unobserved" as const,
                polar: null, revenueCat: null };
        })(),
        vault: vaults.get(accountId) ?? { state: "unknown", lapsedAt: null },
    }));
}
