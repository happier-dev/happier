import { expect } from "vitest";

import type { HomeSettingsSetInputV1 } from "@happier-dev/protocol/home/governance";
import { db } from "@/storage/db";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prismaClientConstruction";

import { setHomeSettings } from "./homeSettings";

/** A shared distractor cohort exercises the provider-leading index on each database engine. */
export async function seedUnrelatedIdentityRowsForMappingPlan() {
    const accounts = Array.from({ length: 1_100 }, (_, index) => ({ id: `mapping-plan-unrelated-${index}` }));
    for (const chunk of portableQueryChunks({ values: accounts, bindingsPerValue: 3 })) {
        await db.account.createMany({ data: chunk.map(account => ({ ...account, encryptionMode: "plain" })) });
    }
    for (const chunk of portableQueryChunks({ values: accounts, bindingsPerValue: 8 })) {
        await db.accountIdentity.createMany({ data: chunk.map(({ id }) => ({
            accountId: id, provider: "github", providerUserId: id,
        })) });
    }
}

export async function checkMtlsMappingQueryPlan(
    provider: "sqlite" | "postgres" | "mysql",
    input: Readonly<{ actorAccountId: string; write: HomeSettingsSetInputV1 }>,
    expectedPeople: number,
) {
    const client = await createDbMaintenanceClient(provider, undefined, { log: [{ emit: "event", level: "query" }] });
    const statements: Array<{ query: string; params: string }> = [];
    onDbClientQuery(client, statement => statements.push(statement));
    const explain = provider === "sqlite" ? "EXPLAIN QUERY PLAN"
        : provider === "postgres" ? "EXPLAIN (ANALYZE, FORMAT JSON)" : "EXPLAIN FORMAT=JSON";
    const originalTransaction = db.$transaction;
    try {
        // Capture statements at the real driver's transaction boundary while invoking the public writer.
        db.$transaction = client.$transaction.bind(client);
        const inspect = async (afterAnalyze: boolean) => {
            statements.length = 0;
            const preview = await setHomeSettings(input);
            expect(preview).toMatchObject({
                status: "mtls_mapping_review", review: { impact: { counts: { automatic: expectedPeople, needsAttention: 0, blocked: 0 } } },
            });
            const candidates = statements.filter(({ query }) =>
                /^\s*SELECT\b/i.test(query) && query.includes("AccountIdentity")
                && query.includes("profile") && /ORDER BY[^;]*accountId/i.test(query));
            expect(candidates).toHaveLength(1);
            const [statement] = candidates;
            if (!statement) throw new Error("Missing the mapping cohort query");
            const bindings: unknown = JSON.parse(statement.params);
            if (!Array.isArray(bindings)) throw new Error("Missing mapping cohort bind parameters");
            const steps: unknown = await client.$queryRawUnsafe(`${explain} ${statement.query}`, ...bindings);
            const plan = JSON.stringify(steps, (_key, value: unknown) => typeof value === "bigint" ? Number(value) : value);
            expect(plan).toMatch(/AccountIdentity_provider_providerUserId_key/);
            console.info(`mTLS mapping cohort plan ${provider} afterAnalyze=${afterAnalyze} people=${expectedPeople} ${plan}`);
        };
        if (provider === "sqlite") {
            await inspect(false);
            await client.$executeRawUnsafe('ANALYZE "AccountIdentity"');
        } else if (provider === "postgres") {
            await client.$executeRawUnsafe('ANALYZE "AccountIdentity"');
        } else {
            await client.$queryRawUnsafe("ANALYZE TABLE AccountIdentity");
        }
        await inspect(true);
    } finally {
        db.$transaction = originalTransaction;
        await client.$disconnect();
    }
}
