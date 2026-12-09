import { DeploymentTeardownDispositionV1Schema } from '@happier-dev/protocol/deployments/deploymentTeardownRequestV1';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';

/** A removeEnvironment teardown, the only Delete that removes the Environment record. */
export function isDeploymentEnvironmentRemoval(receipt: Readonly<{ operation: string; teardownProof: unknown }>): boolean {
    return receipt.operation === 'teardown' && DeploymentTeardownDispositionV1Schema.safeParse(receipt.teardownProof).success;
}

type LineageDescendantRow = Readonly<{
    id: string;
    environmentId: string;
    promotedFromDeploymentId: string | null;
    rollbackOfDeploymentId: string | null;
    deletedAt: Date | string | number | null;
}>;

/**
 * Receipts of one Environment that a deployment in another live Environment descends from
 * through the immutable Promote and Rollback edges, in any Project Source. Archive retirement
 * (retention and Environment Delete) is the only consumer; its admitted executor reads this.
 * Traverses the full lineage closure in one portable WITH RECURSIVE query per root chunk.
 */
export async function readLiveReferencedDeploymentIdsInTx(tx: Tx, environmentId: string,
    deploymentIds: readonly string[],
): Promise<ReadonlySet<string>> {
    const selected = new Set(deploymentIds);
    if (selected.size === 0) return new Set();

    const { sql, raw, join } = getActivePrismaRuntime();
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const q = dialect === 'mysql' ? '`' : '"';
    const col = (name: string) => raw(`${q}${name}${q}`);
    const depTbl = col('Deployment');
    const envTbl = col('DeploymentEnvironment');

    const parents = new Map<string, string[]>();
    const live = new Set<string>();

    // Two IN bindings per root id; fixedBindings=200 caps chunks at <=399 roots (<=798 binds).
    for (const ids of portableQueryChunks({ values: [...selected], bindingsPerValue: 2, fixedBindings: 200 })) {
        const rows = await tx.$queryRaw<LineageDescendantRow[]>(sql`
            WITH RECURSIVE lineage(${col('id')}, ${col('environmentId')}, ${col('promotedFromDeploymentId')}, ${col('rollbackOfDeploymentId')}) AS (
                SELECT d.${col('id')}, d.${col('environmentId')}, d.${col('promotedFromDeploymentId')}, d.${col('rollbackOfDeploymentId')}
                FROM ${depTbl} d
                WHERE d.${col('promotedFromDeploymentId')} IN (${join([...ids])})
                   OR d.${col('rollbackOfDeploymentId')} IN (${join([...ids])})
                UNION
                SELECT c.${col('id')}, c.${col('environmentId')}, c.${col('promotedFromDeploymentId')}, c.${col('rollbackOfDeploymentId')}
                FROM ${depTbl} c
                JOIN lineage l
                  ON c.${col('promotedFromDeploymentId')} = l.${col('id')}
                  OR c.${col('rollbackOfDeploymentId')} = l.${col('id')}
            )
            SELECT l.${col('id')}, l.${col('environmentId')}, l.${col('promotedFromDeploymentId')}, l.${col('rollbackOfDeploymentId')},
                   e.${col('deletedAt')}
            FROM lineage l
            JOIN ${envTbl} e ON e.${col('id')} = l.${col('environmentId')}
        `);
        for (const row of rows) {
            parents.set(
                row.id,
                [row.promotedFromDeploymentId, row.rollbackOfDeploymentId].filter((id): id is string => id !== null),
            );
            if (row.environmentId !== environmentId && !row.deletedAt) live.add(row.id);
        }
    }

    const referenced = new Set<string>();
    const visited = new Set<string>();
    const pending = [...live].flatMap(id => parents.get(id) ?? []);
    while (pending.length) {
        const id = pending.pop()!;
        if (visited.has(id)) continue;
        visited.add(id);
        if (selected.has(id)) referenced.add(id);
        pending.push(...parents.get(id) ?? []);
    }
    return referenced;
}
