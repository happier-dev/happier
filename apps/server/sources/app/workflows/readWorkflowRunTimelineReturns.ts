import { workflowRunWorkerUpdateLocalIdPartsV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';

type WorkflowTimelineReturnRow = {
    run_id: string;
    starter_id: string;
    started_at: Date | string | number;
    recipient_id: string;
    observed_at: Date | string | number;
    finished_at: Date | string | number;
    seq: number;
};

/**
 * The card committed in the recipient Session is the return. Custody can settle after delivery and move the
 * Run's revision, so the card stands at the acknowledged revision or, until the ack, at the current one.
 */
export async function readWorkflowRunTimelineReturns(tx: Tx, accountId: string, originSessionIds: readonly string[]) {
    const returns = new Map<string, WorkflowTimelineReturnRow>();
    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
    const { sql, raw, join } = prismaRuntime;
    // Only the static schema identifiers below enter raw SQL.
    const identifier = (name: string) => raw(mysql ? '`' + name + '`' : '"' + name + '"');
    const run = (name: string) => sql`r.${identifier(name)}`;
    const message = (name: string) => sql`m.${identifier(name)}`;
    const localIdAt = (revision: 'revision' | 'originDeliveryAckRevision') => {
        const parts = workflowRunWorkerUpdateLocalIdPartsV1(run('id'), run(revision));
        return mysql ? sql`CONCAT(${join(parts)})`
            : sql`(${join([sql`CAST(${parts[0]} AS TEXT)`, parts[1], sql`CAST(${parts[2]} AS TEXT)`, parts[3]], ' || ')})`;
    };
    for (const chunk of portableQueryChunks({ values: originSessionIds, bindingsPerValue: 1, fixedBindings: 5 })) {
        const rows = await tx.$queryRaw<WorkflowTimelineReturnRow[]>(sql`
            SELECT ${run('id')} AS run_id, ${run('originSessionId')} AS starter_id,
                ${run('createdAt')} AS started_at, ${message('sessionId')} AS recipient_id,
                ${message('createdAt')} AS observed_at, ${run('finishedAt')} AS finished_at, ${message('seq')} AS seq
            FROM ${identifier('AutomationRun')} r
            JOIN ${identifier('SessionMessage')} m
                ON ${message('sessionId')} = COALESCE(${run('resultRecipientSessionId')}, ${run('originSessionId')})
                AND ${message('localId')} IN (${localIdAt('originDeliveryAckRevision')}, ${localIdAt('revision')})
            WHERE ${run('originSessionId')} IN (${join([...chunk])})
                AND ${run('accountId')} = ${accountId}
                AND ${run('workflowCustodyState')} IS NOT NULL AND ${run('workflowAcceptedSnapshotEnvelope')} IS NOT NULL
                AND ${run('state')} = 'succeeded' AND ${run('resultEnvelope')} IS NOT NULL
                AND ${run('originDeliveryAckRevision')} IS NOT NULL AND ${run('finishedAt')} IS NOT NULL
                AND ${message('messageRole')} = 'event'
                AND ${message('sidechainId')} IS NULL AND ${message('targetExecutionRunId')} IS NULL
            ORDER BY ${message('seq')}
        `);
        for (const row of rows) {
            // An earlier card asked for attention while the Run was still going.
            if (new Date(row.observed_at).getTime() < new Date(row.finished_at).getTime()) continue;
            if (!returns.has(row.run_id)) returns.set(row.run_id, row);
        }
    }
    return [...returns.values()];
}
