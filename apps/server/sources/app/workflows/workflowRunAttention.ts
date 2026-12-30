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
    interrupted: "interrupted",
    manual: "manual",
    direct: "direct",
    invocations: WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1,
} as const;

type FailureRun = Readonly<{
    accountId: string;
    state: string;
    originKind?: string;
    causeKind?: string | null;
}>;

type FailureObservation = FailureRun & Readonly<{
    finishedAt: Date | null;
    attentionSeenFailureAt: Date | null;
    failedStepAt?: Date | null;
}>;

export function workflowRunCanHaveInterruptedFailure(run: FailureRun, viewerAccountId: string): boolean {
    return run.accountId === viewerAccountId && run.state === attention.interrupted
        && (run.originKind === attention.direct || run.causeKind === attention.manual);
}

/** Undefined means no failure notice; null is a terminal failure recorded without a finish time. */
export function workflowRunFailureAt(run: FailureObservation, viewerAccountId: string): Date | null | undefined {
    if (run.accountId === viewerAccountId && run.state === attention.failed) return run.finishedAt;
    if (workflowRunCanHaveInterruptedFailure(run, viewerAccountId)) return run.failedStepAt ?? undefined;
    return undefined;
}

export function workflowRunFailureUnseen(run: FailureObservation, viewerAccountId: string): boolean {
    const failedAt = workflowRunFailureAt(run, viewerAccountId);
    return failedAt !== undefined && (run.attentionSeenFailureAt === null
        || failedAt !== null && failedAt > run.attentionSeenFailureAt);
}

export function workflowInvocationAttentionWhere(): Prisma.WorkflowRunInvocationWhereInput {
    return { lifecycle: { in: [...attention.invocations] },
        OR: [{ waitDateOnly: null }, { waitDateOnly: false }] };
}

export function workflowRunAttentionWhere(viewerAccountId: string, options?: { includeInterruptedFailure?: false }): Prisma.AutomationRunWhereInput {
    return {
        state: { not: attention.cancelled },
        OR: [
            { accountId: viewerAccountId, state: attention.failed, OR: [
                { attentionSeenFailureAt: null },
                { finishedAt: { gt: db.automationRun.fields.attentionSeenFailureAt } },
            ] },
            // Prisma cannot compare a child timestamp with its parent's read time.
            // Match candidates here, then apply the owner observation before paging or opening envelopes.
            ...(options?.includeInterruptedFailure === false ? [] : [{
                accountId: viewerAccountId, state: attention.interrupted, OR: [
                    { originKind: attention.direct }, { causeKind: attention.manual },
                ], workflowInvocations: { some: { lifecycle: attention.failed } },
            }]),
            { workflowInvocations: { some: workflowInvocationAttentionWhere() } },
        ],
    };
}

/** Read the held and current failed invocation facts together, without progress content. */
export async function readWorkflowRunAttentionIndexInTx(tx: Pick<Tx, 'workflowRunInvocation'>,
    runs: readonly (FailureRun & { id: string })[], viewerAccountId: string) {
    return readWorkflowInvocationAttentionFactsInTx(tx, runs.map(run => run.id),
        new Set(runs.filter(run => workflowRunCanHaveInterruptedFailure(run, viewerAccountId)).map(run => run.id)));
}

/** Lifecycle Automation watches invocation holds independently of the starter's Inbox. */
export async function readWorkflowRunInvocationAttentionInTx(tx: Pick<Tx, 'workflowRunInvocation'>, runIds: readonly string[]) {
    return (await readWorkflowInvocationAttentionFactsInTx(tx, runIds)).attentionIds;
}

async function readWorkflowInvocationAttentionFactsInTx(tx: Pick<Tx, 'workflowRunInvocation'>, runIds: readonly string[],
    failedRunIds?: ReadonlySet<string>) {
    const attentionIds = new Set<string>();
    const failedStepTimes = new Map<string, Date>();
    const holdIndex: Array<{ runId: string; lifecycle: string; sequence: bigint }> = [];
    for (const ids of portableQueryChunks({
        values: [...new Set(runIds)], bindingsPerValue: failedRunIds?.size ? 2 : 1, fixedBindings: attention.invocations.length + 3,
    })) {
        const failedIds = failedRunIds?.size ? ids.filter(id => failedRunIds.has(id)) : [];
        const rows = await tx.workflowRunInvocation.groupBy({ by: ['runId', 'lifecycle'],
            where: { OR: [
                { runId: { in: [...ids] }, ...workflowInvocationAttentionWhere() },
                ...(failedIds.length === 0 ? [] : [{ runId: { in: failedIds }, lifecycle: attention.failed }]),
            ] },
            _min: { sequence: true }, _max: { updatedAt: true } });
        for (const row of rows) {
            if (row.lifecycle === attention.failed) {
                if (row._max.updatedAt !== null) failedStepTimes.set(row.runId, row._max.updatedAt);
            } else {
                attentionIds.add(row.runId);
                if (row._min.sequence !== null) holdIndex.push({ runId: row.runId, lifecycle: row.lifecycle, sequence: row._min.sequence });
            }
        }
    }
    return { attentionIds, failedStepTimes, holdIndex };
}

/** Identifiers are owner-authored, never caller input; values stay bound parameters. */
export function workflowRunSqlIdentifier(name: string): Prisma.Sql {
    const quote = getDbProviderFromEnv(process.env, "postgres") === "mysql" ? "`" : '"';
    return prismaRuntime.raw(`${quote}${name}${quote}`);
}

export type WorkflowRunSqlEnumType =
    | "AutomationRunState"
    | "AutomationRunCauseKind"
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
    const readAt = prismaRuntime.sql`r.${id("attentionSeenFailureAt")}`;
    return prismaRuntime.sql`(r.${id("accountId")} = ${viewerAccountId} AND (
        (r.${id("state")} = ${workflowRunSqlEnumValue("AutomationRunState", attention.failed)}
            AND (${readAt} IS NULL OR r.${id("finishedAt")} > ${readAt}))
        OR (r.${id("state")} = ${workflowRunSqlEnumValue("AutomationRunState", attention.interrupted)}
            AND (r.${id("originKind")} = ${attention.direct}
                OR r.${id("causeKind")} = ${workflowRunSqlEnumValue("AutomationRunCauseKind", attention.manual)})
            AND EXISTS (SELECT 1 FROM ${id("WorkflowRunInvocation")} i
                WHERE i.${id("runId")} = r.${id("id")}
                    AND i.${id("lifecycle")} = ${workflowRunSqlEnumValue("WorkflowInvocationLifecycle", attention.failed)}
                    AND (${readAt} IS NULL OR i.${id("updatedAt")} > ${readAt})))))`;
}

export function workflowRunInvocationAttentionSql(): Prisma.Sql {
    const id = workflowRunSqlIdentifier;
    return prismaRuntime.sql`(r.${id("state")} <> ${workflowRunSqlEnumValue("AutomationRunState", attention.cancelled)}
        AND NOT (r.${id("state")} = ${workflowRunSqlEnumValue("AutomationRunState", "succeeded")} AND r.${id("workflowCustodyState")} = ${workflowRunSqlEnumValue("WorkflowRunCustodyState", "settled")})
        AND EXISTS (SELECT 1 FROM ${id("WorkflowRunInvocation")} i WHERE i.${id("runId")} = r.${id("id")} AND i.${id("lifecycle")} IN (${workflowRunSqlEnumList("WorkflowInvocationLifecycle", attention.invocations)})
            AND i.${id("waitDateOnly")} IS NOT TRUE))`;
}

export function workflowRunAttentionSql(viewerAccountId: string): Prisma.Sql {
    return prismaRuntime.sql`(${workflowRunFailureUnseenSql(viewerAccountId)} OR ${workflowRunInvocationAttentionSql()})`;
}
