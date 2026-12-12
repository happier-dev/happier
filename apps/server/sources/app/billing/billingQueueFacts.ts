import { projectBackupVaultLapse } from "@/app/backupVault/lifecycle";
import { homeBillingIssueResyncs, type HomeBillingEvidenceIssueV1 } from '@happier-dev/protocol/home/governance';
import { backupVaultLapseKeyPrefix } from "@/app/backupVault/lapseWindow";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";

import { projectProviderQueueFacts, providerPlanCandidatesKeyPrefix, type QueueProviderHealth } from "./providerPlanCandidates";

type BillingQueueFacts = Readonly<{
    accountId: string;
    provider: Readonly<{
        state: "verified" | "recovery_needed" | "unobserved";
        polar: QueueProviderHealth | null;
        revenueCat: QueueProviderHealth | null;
    }>;
    vault: ReturnType<typeof projectBackupVaultLapse>;
    issueReasons: HomeBillingEvidenceIssueV1[];
}>;

type BillingEvidence = Readonly<{
    accountId: string;
    knownPayer: boolean | number | bigint;
    providerValue: string | null;
    vaultValue: string | null;
}>;

function projectBillingEvidence(row: BillingEvidence): BillingQueueFacts {
    const facts = projectProviderQueueFacts(row.providerValue ?? undefined);
    const provider = {
        state: facts.state === "verified" ? "verified" as const
            : row.knownPayer || facts.hasCandidate ? "recovery_needed" as const : "unobserved" as const,
        polar: facts.polar,
        revenueCat: facts.revenueCat,
    };
    const vault = projectBackupVaultLapse(row.vaultValue);
    const issues = new Set<HomeBillingEvidenceIssueV1>();
    if (provider.state === "recovery_needed") issues.add("provider_recovery");
    if (facts.duplicateSubscriptions) issues.add("duplicate_subscriptions");
    for (const health of [provider.polar, provider.revenueCat]) {
        if (!health) continue;
        if (health.pastDue) issues.add("past_due");
        if (health.cancelling) issues.add("cancelling");
    }
    if (vault.state === "lapsed") issues.add("vault_lapsed");
    return { accountId: row.accountId, provider, vault, issueReasons: [...issues] };
}

async function readBillingEvidenceInTx(tx: Tx, input: Readonly<{
    accountIds?: readonly string[];
    afterAccountId?: string;
    take?: number;
}>): Promise<BillingEvidence[]> {
    const { sql, identifier: id, mysql } = storageSql();
    const accountId = sql.sql`account.${id("id")}`;
    const cacheKey = (prefix: string) => mysql ? sql.sql`CONCAT(${prefix}, ${accountId})` : sql.sql`${prefix} || ${accountId}`;
    const knownPayer = sql.sql`(COALESCE(account.${id("plan")}, '') <> ''
        AND COALESCE(account.${id("planSource")}, '') NOT IN ('', 'manual', 'team'))`;
    const markerIds = (prefix: string) => sql.sql`SELECT SUBSTRING(${id("key")}, LENGTH(${prefix}) + 1)
        FROM ${id("SimpleCache")} WHERE ${id("key")} LIKE ${prefix + "%"}`;
    const source = input.accountIds
        ? sql.sql`${accountId} IN (${sql.join(input.accountIds)})`
        : sql.sql`${accountId} IN (
            SELECT account.${id("id")} FROM ${id("Account")} account
            WHERE account.${id("plan")} IS NOT NULL AND ${knownPayer}
            UNION ALL ${markerIds(providerPlanCandidatesKeyPrefix)}
            UNION ALL ${markerIds(backupVaultLapseKeyPrefix)}
        )`;
    return await tx.$queryRaw<BillingEvidence[]>(sql.sql`
        SELECT ${accountId} AS ${id("accountId")}, ${knownPayer} AS ${id("knownPayer")},
            provider.${id("value")} AS ${id("providerValue")}, vault.${id("value")} AS ${id("vaultValue")}
        FROM ${id("Account")} account
        LEFT JOIN ${id("SimpleCache")} provider ON provider.${id("key")} = ${cacheKey(providerPlanCandidatesKeyPrefix)}
        LEFT JOIN ${id("SimpleCache")} vault ON vault.${id("key")} = ${cacheKey(backupVaultLapseKeyPrefix)}
        WHERE ${source}
            ${input.afterAccountId === undefined ? sql.sql`` : sql.sql`AND ${accountId} > ${input.afterAccountId}`}
        ORDER BY ${accountId} ASC
        ${input.take === undefined ? sql.sql`` : sql.sql`LIMIT ${input.take}`}
    `);
}

/** Read the persisted billing facts for the Accounts on a selected Home Queue page. */
export async function readBillingQueueFactsInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
}>): Promise<BillingQueueFacts[]> {
    const uniqueAccountIds = [...new Set(input.accountIds)];
    if (uniqueAccountIds.length === 0) return [];
    const chunks = portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 50 });
    const rows: BillingEvidence[] = [];
    for (const chunk of chunks) {
        rows.push(...await readBillingEvidenceInTx(tx, { accountIds: chunk }));
    }
    if (chunks.length > 1) {
        rows.sort((left, right) => (left.accountId < right.accountId ? -1 : left.accountId > right.accountId ? 1 : 0));
    }
    return rows.map(projectBillingEvidence);
}

/** Identify the first billing issues from payer and lifecycle evidence, in Queue cursor order. */
export async function readBillingQueueIssueFactsInTx(tx: Tx, input: Readonly<{
    afterAccountId?: string;
    take: number;
    selection?: HomeBillingEvidenceIssueV1 | 'resyncable';
}>): Promise<BillingQueueFacts[]> {
    if (input.take <= 0) return [];
    // Bound each keyset page so requesting one Queue page never materializes the
    // entire payer and cache population in memory.
    const batchSize = Math.min(Math.max(input.take * 4, 64), 500);
    const issues: BillingQueueFacts[] = [];
    let afterAccountId = input.afterAccountId;
    while (issues.length < input.take) {
        const rows = await readBillingEvidenceInTx(tx, { afterAccountId, take: batchSize });
        if (rows.length === 0) break;
        for (const row of rows) {
            const facts = projectBillingEvidence(row);
            const matches = input.selection === undefined ? facts.issueReasons.length > 0
                : input.selection === 'resyncable' ? facts.issueReasons.some(homeBillingIssueResyncs)
                    : facts.issueReasons.some(issue => issue === input.selection);
            if (!matches) continue;
            issues.push(facts);
            if (issues.length === input.take) return issues;
        }
        if (rows.length < batchSize) break;
        afterAccountId = rows[rows.length - 1]!.accountId;
    }
    return issues;
}
