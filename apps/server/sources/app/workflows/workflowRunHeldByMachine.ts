import type { AutomationRunState, Prisma } from "@prisma/client";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { hasOtherComputerSignIn } from "@/app/auth/accountSignIns";
import { readActiveMachineAdmissionInTx } from "@/app/machines/machineAccess";
import { workflowRunIdentityWhere } from "./workflowRunService";

/** The Run still works on a step. A pause lets that step finish. */
export const activeWorkflowRunStates = ["claimed", "running", "pause_requested"] as const satisfies readonly AutomationRunState[];

export type VerifiedWorkflowStepRun = Readonly<{
    runId: string; accountId: string; custodianAccountId: string; machineId: string;
}>;

const workflowRunWithoutStopRequest = {
    workflowInvocations: { none: { parentRecordId: null, memberOrdinal: 0n,
        lifecycle: { in: ['cancel_requested', 'cancelled'] } } },
} satisfies Prisma.AutomationRunWhereInput;

export async function hasCurrentWorkflowStepRunInTx(reader: Pick<Tx, 'automationRun' | 'accountSignIn'>,
    { runId, accountId, custodianAccountId, machineId }: VerifiedWorkflowStepRun, excludeStopping = false): Promise<boolean> {
    const run = await reader.automationRun.findFirst({ where: { id: runId, accountId,
        claimedByMachineId: machineId, workflowCustodyState: 'pending',
        state: { in: [...activeWorkflowRunStates] },
        // Stop records intent on the root invocation while the Run still holds cleanup custody.
        ...(excludeStopping ? workflowRunWithoutStopRequest : {}),
    }, select: { createdAt: true } });
    // On another person's computer, the sign-in that admitted the Run still has to stand.
    return run !== null && (accountId === custodianAccountId
        || await hasOtherComputerSignIn(reader, accountId, machineId, run.createdAt));
}

/** The computer has the Run and still renews its lease on it. */
export function workflowRunHeldByMachineWhere(machineId: string) {
    return { state: { in: [...activeWorkflowRunStates] }, claimedByMachineId: machineId,
        leaseExpiresAt: { gt: new Date() } } satisfies Prisma.AutomationRunWhereInput;
}

export async function isWorkflowRunHeldByMachine(params: Readonly<{ accountId: string; runId: string; machineId: string }>,
    client: Pick<Tx, 'automationRun'> = db): Promise<boolean> {
    return await client.automationRun.findFirst({ select: { id: true },
        where: { ...workflowRunIdentityWhere(params), ...workflowRunHeldByMachineWhere(params.machineId) } }) !== null;
}

/** The enrolled executor can ask for its continued native sign-in only while the begun Run is active. */
export async function isWorkflowRunHeldForNativeRefresh(params: Readonly<{ accountId: string; runId: string; machineId: string }>): Promise<boolean> {
    return await db.automationRun.findFirst({ select: { id: true }, where: {
        ...workflowRunIdentityWhere(params), ...workflowRunHeldByMachineWhere(params.machineId),
        workflowCustodyState: 'pending', workflowCheckpointEnvelope: { not: null }, ...workflowRunWithoutStopRequest,
    } }) !== null;
}

/**
 * Whether this installation, another person's, runs that Run for its owner right now: the Run was given to it, the owner
 * still has access to the computer, and the sign-in made for it there still stands.
 */
export async function isWorkflowRunHeldForGuestInTx(tx: Tx, params: Readonly<{
    accountId: string; runId: string; machineId: string; installationId: string;
}>): Promise<boolean> {
    const { machineId, installationId } = params;
    const run = await tx.automationRun.findFirst({ select: { createdAt: true }, where: {
        ...workflowRunIdentityWhere(params), ...workflowRunHeldByMachineWhere(machineId),
        assignments: { some: { machineId, admittedMachineInstallationId: installationId } } } });
    return run !== null
        && (await readActiveMachineAdmissionInTx(tx, { actorAccountId: params.accountId, machineId }))?.installationId === installationId
        && await hasOtherComputerSignIn(tx, params.accountId, machineId, run.createdAt);
}

/** A placed guest Run needs the current grant before pickup. A begun Run keeps its placement. */
export async function readPressedWorkflowPickupRefusalInTx(tx: Tx, params: Readonly<{
    accountId: string; custodianAccountId: string; machineId: string; installationId: string;
    checkpointEnvelope: string | null;
}>): Promise<'target_unavailable' | null> {
    if (params.accountId === params.custodianAccountId || params.checkpointEnvelope !== null) return null;
    const admission = await readActiveMachineAdmissionInTx(tx, {
        actorAccountId: params.accountId, machineId: params.machineId,
    });
    return admission?.installationId === params.installationId && admission.custodianAccountId === params.custodianAccountId
        ? null : 'target_unavailable';
}
