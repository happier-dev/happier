import type { Prisma } from "@prisma/client";
import { WORKFLOW_ORIGIN_REPORT_GRANT_KIND } from "@happier-dev/protocol/workflows/workflowOriginReportV1";
import { clearScopedWorkflowOriginReportsInTx } from "./scopedWorkflowOriginReportGrantStorage";

import { readUnexpectedActionErrorDiagnosticV1 } from "@happier-dev/protocol/actions/actionExecutionResult";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { deleteAccountPrivateFileUploads, workflowRunFileUploadPrefix } from "@/storage/privateFiles/accountPrivateFileCustody";
import { warn } from "@/utils/logging/log";

type DeletionUpload = Readonly<{ id: string; accountId: string; path: string; reuseKey: string }>;

export async function deleteWorkflowRunsWithFilesInTx(
    tx: Tx,
    accountId: string,
    where: Prisma.AutomationRunWhereInput,
): Promise<{ count: number; uploads: readonly DeletionUpload[] }> {
    const files = await tx.workflowRunFile.findMany({
        where: { run: where }, select: { id: true, runId: true, storageKey: true },
    });
    const { count } = await tx.automationRun.deleteMany({ where });
    if (count === 0) return { count, uploads: [] };

    const reports = await tx.machineSecretGrant.findMany({
        where: { kind: WORKFLOW_ORIGIN_REPORT_GRANT_KIND, session: { accountId } }, select: { name: true },
    });

    const survivors = new Set<string>();
    const reportRunIds = reports.flatMap(({ name }) => name === null ? [] : [name]);
    const runIds = [...new Set([...files.map(({ runId }) => runId), ...reportRunIds])];
    for (const ids of portableQueryChunks({ values: runIds, bindingsPerValue: 1 })) {
        for (const run of await tx.automationRun.findMany({ where: { id: { in: [...ids] } }, select: { id: true } })) {
            survivors.add(run.id);
        }
    }
    const deletedReports = [...new Set(reportRunIds.filter(id => !survivors.has(id)))];
    for (const ids of portableQueryChunks({ values: deletedReports, bindingsPerValue: 1 })) {
        await clearScopedWorkflowOriginReportsInTx(tx, { session: { accountId }, name: { in: [...ids] } });
    }
    const uploads = files.filter(({ runId }) => !survivors.has(runId)).map(({ id, storageKey }) => ({
        id, accountId, path: storageKey, reuseKey: `${workflowRunFileUploadPrefix}delete`,
    }));
    // This transaction already holds the history owner's Account fence. Keep
    // exact private custody in the same commit that cascades the file rows.
    for (const chunk of portableQueryChunks({ values: uploads, bindingsPerValue: 6 })) {
        await tx.uploadedFile.createMany({ data: [...chunk] });
    }
    return { count, uploads };
}

export async function cleanupDeletedWorkflowRunFiles(uploads: readonly DeletionUpload[]): Promise<void> {
    try {
        await deleteAccountPrivateFileUploads(uploads);
    } catch (error) {
        warn({ module: "workflow-run-file", ...readUnexpectedActionErrorDiagnosticV1(error) },
            "Private storage cleanup failed for a deleted Workflow Run");
    }
}
