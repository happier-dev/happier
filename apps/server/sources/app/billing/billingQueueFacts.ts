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

/**
 * Derive an exclusive B-tree upper bound for a versioned SimpleCache prefix ending in `.v<0-8>:`.
 *
 * Incrementing the version digit (`v1:` -> `v2:`) relies on a primary-weight collation step
 * (`'1' < '2'`) rather than punctuation (`:` -> `;`), so the range covers every valid suffix
 * across PostgreSQL (`C`, `en_US.UTF-8`, `und-x-icu`), SQLite (`BINARY`), and MySQL
 * (`utf8mb4_unicode_ci`, `utf8mb4_0900_ai_ci`) while `LIKE` filters non-prefix keys in `[v1:, v2:)`.
 */
function versionedSimpleCachePrefixUpperBound(prefix: string): string {
    const match = /^(.*\.v)([0-8]):$/.exec(prefix);
    if (!match) {
        throw new Error(`Expected versioned SimpleCache prefix ending in .v<0-8>:, received ${prefix}`);
    }
    return `${match[1]}${Number(match[2]) + 1}:`;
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
    if (input.accountIds) {
        if (input.accountIds.length === 0) return [];
        return await tx.$queryRaw<BillingEvidence[]>(sql.sql`
            SELECT ${accountId} AS ${id("accountId")}, ${knownPayer} AS ${id("knownPayer")},
                provider.${id("value")} AS ${id("providerValue")}, vault.${id("value")} AS ${id("vaultValue")}
            FROM ${id("Account")} account
            LEFT JOIN ${id("SimpleCache")} provider ON provider.${id("key")} = ${cacheKey(providerPlanCandidatesKeyPrefix)}
            LEFT JOIN ${id("SimpleCache")} vault ON vault.${id("key")} = ${cacheKey(backupVaultLapseKeyPrefix)}
            WHERE ${accountId} IN (${sql.join(input.accountIds)})
                ${input.afterAccountId === undefined ? sql.sql`` : sql.sql`AND ${accountId} > ${input.afterAccountId}`}
            ORDER BY ${accountId} ASC
            ${input.take === undefined ? sql.sql`` : sql.sql`LIMIT ${input.take}`}
        `);
    }

    const afterAccountId = input.afterAccountId;
    const take = input.take;
    const knownPayerArm = sql.sql`
        SELECT ${accountId} AS ${id("accountId")}
        FROM ${id("Account")} account
        WHERE account.${id("plan")} IS NOT NULL AND ${knownPayer}
            ${afterAccountId === undefined ? sql.sql`` : sql.sql`AND ${accountId} > ${afterAccountId}`}
        ${take === undefined ? sql.sql`` : sql.sql`ORDER BY ${accountId} ASC LIMIT ${take}`}
    `;
    const markerArm = (prefix: string) => {
        const upper = versionedSimpleCachePrefixUpperBound(prefix);
        const lowerPredicate = afterAccountId === undefined
            ? sql.sql`marker.${id("key")} >= ${prefix}`
            : sql.sql`marker.${id("key")} > ${`${prefix}${afterAccountId}`}`;
        return sql.sql`
            SELECT ${accountId} AS ${id("accountId")}
            FROM ${id("SimpleCache")} marker
            INNER JOIN ${id("Account")} account
                ON ${accountId} = SUBSTRING(marker.${id("key")}, LENGTH(${prefix}) + 1)
            WHERE ${lowerPredicate}
              AND marker.${id("key")} < ${upper}
              AND marker.${id("key")} LIKE ${prefix + "%"}
              ${afterAccountId === undefined ? sql.sql`` : sql.sql`AND ${accountId} > ${afterAccountId}`}
            ${take === undefined ? sql.sql`` : sql.sql`ORDER BY marker.${id("key")} ASC LIMIT ${take}`}
        `;
    };
    return await tx.$queryRaw<BillingEvidence[]>(sql.sql`
        WITH candidates AS (
            SELECT ${id("accountId")} FROM (${knownPayerArm}) known_payers
            UNION
            SELECT ${id("accountId")} FROM (${markerArm(providerPlanCandidatesKeyPrefix)}) provider_markers
            UNION
            SELECT ${id("accountId")} FROM (${markerArm(backupVaultLapseKeyPrefix)}) vault_markers
        ),
        selected AS (
            SELECT ${id("accountId")}
            FROM candidates
            ORDER BY ${id("accountId")} ASC
            ${take === undefined ? sql.sql`` : sql.sql`LIMIT ${take}`}
        )
        SELECT ${accountId} AS ${id("accountId")}, ${knownPayer} AS ${id("knownPayer")},
            provider.${id("value")} AS ${id("providerValue")}, vault.${id("value")} AS ${id("vaultValue")}
        FROM selected
        INNER JOIN ${id("Account")} account ON ${accountId} = selected.${id("accountId")}
        LEFT JOIN ${id("SimpleCache")} provider ON provider.${id("key")} = ${cacheKey(providerPlanCandidatesKeyPrefix)}
        LEFT JOIN ${id("SimpleCache")} vault ON vault.${id("key")} = ${cacheKey(backupVaultLapseKeyPrefix)}
        ORDER BY ${accountId} ASC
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
