import type { Prisma } from '@prisma/client';
import { WORKFLOW_ORIGIN_REPORT_GRANT_KIND } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import type { Tx } from '@/storage/inTx';

export async function clearScopedWorkflowOriginReportsInTx(tx: Tx, where: Prisma.MachineSecretGrantWhereInput): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: { ...where, kind: WORKFLOW_ORIGIN_REPORT_GRANT_KIND } });
}
