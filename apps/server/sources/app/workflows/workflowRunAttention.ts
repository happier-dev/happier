import type { Prisma } from "@prisma/client";
import { WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1 } from "@happier-dev/protocol/workflows/workflowProgressV1";
import { WORKFLOW_RUN_WORKER_REPORT_STATES_V1 } from "@happier-dev/protocol/sessions/relations/workerUpdateV1";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import type { Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** Actual origin work, excluding attention and withdrawal-only reconciliation. */
export async function readWorkflowRunOriginWakeCandidatesInTx(tx: Tx, input:
    | Readonly<{ originSessionId: string; runId?: string }>
    | Readonly<{ accountIds: readonly string[]; originSessionIds?: readonly string[] }>) {
    const read = (origin: Prisma.AutomationRunWhereInput) => tx.automationRun.findMany({ where: {
        ...origin,
        workflowCustodyState: { not: null }, workflowAcceptedSnapshotEnvelope: { not: null },
        OR: [
            { workflowInvocations: { some: { lifecycle: 'admitting' } } },
            { state: { in: [...WORKFLOW_RUN_WORKER_REPORT_STATES_V1] }, originDeliveryAckRevision: { not: null },
                revision: { gt: tx.automationRun.fields.originDeliveryAckRevision } },
        ],
    }, select: { id: true, accountId: true, originSessionId: true, revision: true,
        automationId: true, state: true, scheduledAt: true, startedAt: true, finishedAt: true,
        updatedAt: true, claimedByMachineId: true, attempt: true } });
    if ('originSessionId' in input) return read({ originSessionId: input.originSessionId,
        ...(input.runId ? { id: input.runId } : {}) });
    const rows: Awaited<ReturnType<typeof read>> = [];
    const accounts = [...new Set(input.accountIds)];
    // Reserve the Workflow predicates and SQLite pagination, then share the remaining binds between both sets.
    const fixedBindings = WORKFLOW_RUN_WORKER_REPORT_STATES_V1.length + 3;
    const origins = input.originSessionIds === undefined ? [undefined] : portableQueryChunks({
        values: [...new Set(input.originSessionIds)], bindingsPerValue: 2, fixedBindings,
    });
    for (const sessionIds of origins) {
        for (const accountIds of portableQueryChunks({ values: accounts, bindingsPerValue: 1,
            fixedBindings: fixedBindings + (sessionIds?.length ?? 0) })) {
            rows.push(...await read({ accountId: { in: [...accountIds] },
                originSessionId: sessionIds ? { in: [...sessionIds] } : { not: null } }));
        }
    }
    return rows;
}

/** Public human-attention facts; physical Stop custody has its own recovery index. */
const attention = {
    cancelled: "cancelled",
    failed: "failed",
    invocations: WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1,
} as const;

export function workflowRunFailureUnseen(input: Readonly<{
    accountId: string; state: string; finishedAt: Date | null; attentionSeenFailureAt: Date | null;
}>, viewerAccountId: string): boolean {
    return input.accountId === viewerAccountId && input.state === attention.failed
        && (input.attentionSeenFailureAt === null
            || input.finishedAt !== null && input.finishedAt > input.attentionSeenFailureAt);
}

export function workflowRunAttentionWhere(viewerAccountId: string): Prisma.AutomationRunWhereInput {
    return {
        state: { not: attention.cancelled },
        // A failed Run can have no Session or actionable invocation to surface it.
        // Accepted Automation Runs use this owner too, never ordinary attention.
        OR: [
            { accountId: viewerAccountId, state: attention.failed, OR: [
                { attentionSeenFailureAt: null },
                { finishedAt: { gt: db.automationRun.fields.attentionSeenFailureAt } },
            ] },
            { workflowInvocations: { some: { lifecycle: { in: [...attention.invocations] } } } },
        ],
    };
}

/** Exact page/control facts, using the same invocation index as attention membership. No content or history. */
export async function readWorkflowRunInvocationAttentionInTx(tx: Pick<Tx, 'workflowRunInvocation'>, runIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (runIds.length === 0) return new Set();
    const attentive = new Set<string>();
    for (const ids of portableQueryChunks({
        values: [...new Set(runIds)], bindingsPerValue: 1, fixedBindings: attention.invocations.length + 2,
    })) {
        const rows = await tx.workflowRunInvocation.groupBy({ by: ['runId'],
            where: invocationAttentionWhere(ids) });
        for (const row of rows) attentive.add(row.runId);
    }
    return attentive;
}

function invocationAttentionWhere(runIds: readonly string[]): Prisma.WorkflowRunInvocationWhereInput {
    return { runId: { in: [...runIds] }, lifecycle: { in: [...attention.invocations] } };
}

/** Replaces the membership-only index read when a page also needs the first held invocation. */
export async function readWorkflowRunInvocationHoldIndexInTx(tx: Pick<Tx, 'workflowRunInvocation'>, runIds: readonly string[]) {
    if (runIds.length === 0) return [];
    const readChunk = (ids: readonly string[]) => tx.workflowRunInvocation.groupBy({ by: ['runId', 'lifecycle'],
        where: invocationAttentionWhere(ids), _min: { sequence: true } });
    const rows: Awaited<ReturnType<typeof readChunk>> = [];
    for (const ids of portableQueryChunks({
        values: [...new Set(runIds)], bindingsPerValue: 1, fixedBindings: attention.invocations.length + 2,
    })) {
        rows.push(...await readChunk(ids));
    }
    return rows;
}

/** Identifiers are owner-authored, never caller input; values stay bound parameters. */
export function workflowRunSqlIdentifier(name: string): Prisma.Sql {
    const quote = getDbProviderFromEnv(process.env, "postgres") === "mysql" ? "`" : '"';
    return prismaRuntime.raw(`${quote}${name}${quote}`);
}

export type WorkflowRunSqlEnumType =
    | "AutomationRunState"
    | "WorkflowInvocationLifecycle"
    | "WorkflowRunCustodyState";

/** Bind an enum parameter with its PostgreSQL type so btree index predicates stay sargable. */
export function workflowRunSqlEnumValue(enumType: WorkflowRunSqlEnumType, value: string): Prisma.Sql {
    return getDbProviderFromEnv(process.env, "postgres") === "postgres"
        ? prismaRuntime.sql`CAST(${value} AS ${workflowRunSqlIdentifier(enumType)})`
        : prismaRuntime.sql`${value}`;
}

export function workflowRunSqlEnumList(enumType: WorkflowRunSqlEnumType, values: readonly string[]): Prisma.Sql {
    return prismaRuntime.join(values.map(value => workflowRunSqlEnumValue(enumType, value)));
}

/** SQL projection of the same facts for the single batched summary query. */
export function workflowRunFailureUnseenSql(viewerAccountId: string): Prisma.Sql {
    const id = workflowRunSqlIdentifier;
    return prismaRuntime.sql`(r.${id("accountId")} = ${viewerAccountId} AND r.${id("state")} = ${workflowRunSqlEnumValue("AutomationRunState", attention.failed)}
        AND (r.${id("attentionSeenFailureAt")} IS NULL OR r.${id("finishedAt")} > r.${id("attentionSeenFailureAt")}))`;
}

export function workflowRunInvocationAttentionSql(): Prisma.Sql {
    const id = workflowRunSqlIdentifier;
    return prismaRuntime.sql`(r.${id("state")} <> ${workflowRunSqlEnumValue("AutomationRunState", attention.cancelled)}
        AND NOT (r.${id("state")} = ${workflowRunSqlEnumValue("AutomationRunState", "succeeded")} AND r.${id("workflowCustodyState")} = ${workflowRunSqlEnumValue("WorkflowRunCustodyState", "settled")})
        AND EXISTS (SELECT 1 FROM ${id("WorkflowRunInvocation")} i WHERE i.${id("runId")} = r.${id("id")} AND i.${id("lifecycle")} IN (${workflowRunSqlEnumList("WorkflowInvocationLifecycle", attention.invocations)})))`;
}

export function workflowRunAttentionSql(viewerAccountId: string): Prisma.Sql {
    return prismaRuntime.sql`(${workflowRunFailureUnseenSql(viewerAccountId)} OR ${workflowRunInvocationAttentionSql()})`;
}
