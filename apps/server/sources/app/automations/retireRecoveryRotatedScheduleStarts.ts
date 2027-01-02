import type { Prisma } from "@prisma/client";

import { listOtherComputerScheduleSignInsInTx } from "@/app/auth/accountSignIns";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { prismaRuntime } from "@/storage/prisma";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";

import { failAutomationRunWithoutContentInTx } from "./automationRunSucceeded";
import { appendAutomationTriggerDispositionsInTx, RECOVERY_ROTATED_SCHEDULE_REASON } from "./automationTriggerDispositionStore";

/** Capture which saved starts used the sign-ins that recovery rotation is about to revoke. */
export async function retireRecoveryRotatedScheduleStartsInTx(tx: Tx, accountId: string, now: Date): Promise<void> {
    const signIns = await listOtherComputerScheduleSignInsInTx(tx, accountId);
    const signedInAt = new Map<string, Date>();
    for (const { machineId, createdAt } of signIns) {
        const first = signedInAt.get(machineId);
        if (!first || createdAt < first) signedInAt.set(machineId, createdAt);
    }

    const affectedByTrigger = new Map<string, { automationId: string; machineIds: Set<string> }>();
    for (const ids of portableQueryChunks({ values: [...signedInAt.keys()], bindingsPerValue: 2, fixedBindings: 6 })) {
        const machines = { in: [...ids] };
        const assignment = { machineId: machines, enabled: true };
        const triggers = await tx.automationTrigger.findMany({
            where: { kind: "schedule", enabled: true, deletedAt: null, automation: {
                accountId, enabled: true, deletedAt: null, armedWorkflowGrant: { equals: prismaRuntime.DbNull },
                assignments: { some: assignment },
            } },
            select: { id: true, automationId: true, automation: {
                select: { updatedAt: true, assignments: { where: assignment, select: { machineId: true } } },
            } },
        });
        for (const { id, automationId, automation } of triggers) {
            for (const { machineId } of automation.assignments) {
                const signedIn = signedInAt.get(machineId);
                if (!signedIn || signedIn > automation.updatedAt) continue;
                const affected = affectedByTrigger.get(id) ?? { automationId, machineIds: new Set<string>() };
                affected.machineIds.add(machineId);
                affectedByTrigger.set(id, affected);
            }
        }
    }

    const pending = {
        accountId, state: { in: ["queued", "claimed"] }, causeTriggerKind: "schedule",
        workflowCustodyState: "pending", startedAt: null, producedSessionId: null,
        workflowAcceptedSnapshotEnvelope: null, workflowCheckpointEnvelope: null, workflowCheckpointEnvelopeBytes: null,
    } satisfies Prisma.AutomationRunWhereInput;
    const runs = [];
    for (const ids of portableQueryChunks({ values: [...affectedByTrigger.keys()], bindingsPerValue: 1, fixedBindings: 5 })) {
        runs.push(...await tx.automationRun.findMany({
            where: { ...pending, triggerId: { in: [...ids] } },
            select: { id: true, triggerId: true, state: true, revision: true, claimedByMachineId: true,
                assignments: { select: { machineId: true } } },
        }));
    }
    const ended = runs.filter(run => {
        const affected = run.triggerId === null ? undefined : affectedByTrigger.get(run.triggerId);
        if (!affected) return false;
        if (run.claimedByMachineId !== null) return affected.machineIds.has(run.claimedByMachineId);
        return run.assignments.length > 0 && run.assignments.every(({ machineId }) => affected.machineIds.has(machineId));
    });
    if (ended.length > 0) await acquireWorkflowPublicationLocksInTx(tx, { accountId, runIds: ended.map(({ id }) => id) });

    await appendAutomationTriggerDispositionsInTx(tx, { accountId, observedAt: now,
        entries: [...affectedByTrigger].flatMap(([triggerId, { automationId, machineIds }]) => [...machineIds].map(sourceMachineId => ({
            automationId, triggerId, sourceMachineId, disposition: "source_unavailable" as const, reasonCode: RECOVERY_ROTATED_SCHEDULE_REASON,
        }))),
    });
    for (const run of ended) {
        await failAutomationRunWithoutContentInTx({
            tx, accountId, runId: run.id, previousState: run.state, where: { ...pending, revision: run.revision },
            errorCode: RECOVERY_ROTATED_SCHEDULE_REASON, settleWorkflowCustody: true, now,
        });
    }
}
