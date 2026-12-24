import type { Prisma } from "@prisma/client";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { workflowRunIdentityWhere } from "./workflowRunService";

/** The computer has the Run and still renews its lease on it. */
export function workflowRunHeldByMachineWhere(machineId: string) {
    return { state: { in: ["claimed", "running", "pause_requested"] }, claimedByMachineId: machineId,
        leaseExpiresAt: { gt: new Date() } } satisfies Prisma.AutomationRunWhereInput;
}

export async function isWorkflowRunHeldByMachine(params: Readonly<{ accountId: string; runId: string; machineId: string }>,
    client: Pick<Tx, 'automationRun'> = db): Promise<boolean> {
    return await client.automationRun.findFirst({ select: { id: true },
        where: { ...workflowRunIdentityWhere(params), ...workflowRunHeldByMachineWhere(params.machineId) } }) !== null;
}
