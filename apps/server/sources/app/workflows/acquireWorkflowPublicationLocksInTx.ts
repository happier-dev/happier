import { type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { acquireAccountChangePublicationLocksInTx } from "@/app/changes/markAccountChanged";
import type { AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { getWorkflowPublicationAudienceInTx, type WorkflowPublicationScope } from "./workflowPublicationAudience";
import { acquireDiscussionMutationAccountsInTx } from '@/app/discussions/access';

async function lockWorkflowRunRowsInTx(tx: Tx, runIds: readonly string[], dialect: ReturnType<typeof resolveDbSqlDialect>): Promise<void> {
    if (runIds.length === 0) return;
    if (dialect === "postgres") {
        await tx.$queryRawUnsafe(
            'SELECT "id" FROM "AutomationRun" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR NO KEY UPDATE',
            runIds,
        );
    } else {
        await tx.$queryRawUnsafe(
            `SELECT \`id\` FROM \`AutomationRun\` WHERE \`id\` IN (${runIds.map(() => "?").join(", ")}) ORDER BY \`id\` FOR UPDATE`,
            ...runIds,
        );
    }
}

/** Failure acknowledgement publishes to its owner and shares the existing Account-before-Run order. */
export async function acquireWorkflowRunOwnerPublicationLocksInTx(tx: Tx, scope: Readonly<{ accountId: string; runId: string }>): Promise<void> {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider === "sqlite") return;
    await acquireAccountChangePublicationLocksInTx(tx, [scope.accountId]);
    await lockWorkflowRunRowsInTx(tx, [scope.runId], resolveDbSqlDialect(provider));
}

/**
 * Acquire the composed union before any owner mode, Run, trigger or Session write fence.
 * Runs the publication audience census once per transaction and locks Accounts, Sessions,
 * then Runs in order. Any concurrent membership or grant growth discovered at publication
 * replays through the Account admission owner (`acquireAccountSessionOwnerMetadataPublicationFencesInTx`),
 * which never extends its sorted lock set (owner, 2026-10-31).
 */
export async function acquireWorkflowPublicationLocksInTx(
    tx: Tx,
    scope: WorkflowPublicationScope,
    options?: Readonly<{ intent?: AccountAdmissionIntent }>,
): Promise<void> {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider === "sqlite") {
        if (scope.discussionId) await acquireDiscussionMutationAccountsInTx(tx, { discussionId: scope.discussionId, actorAccountId: scope.accountId });
        return;
    }
    const captured = await getWorkflowPublicationAudienceInTx(tx, scope);
    if (scope.discussionId) await acquireDiscussionMutationAccountsInTx(tx, {
        discussionId: scope.discussionId, actorAccountId: scope.accountId,
        additionalAccountIds: captured.accountIds, additionalSessionIds: captured.sessionIds,
    });
    await acquireSessionAccountCursorLocksInTx(tx, captured.sessionIds, captured.accountIds, options);
    await lockWorkflowRunRowsInTx(tx, captured.runIds, resolveDbSqlDialect(provider));
}
