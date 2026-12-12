import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { AUTOMATION_RUN_TERMINAL_STATES } from "./automationTypes";

type ActiveAutomationRun = Readonly<{
    runId: string;
    automationId: string | null;
    occurrenceKey: string | null;
    subjectKey: string | null;
}>;

/** Read the incumbents consumed by the existing Workflow overlap policy. */
export async function readActiveAutomationRunsByTriggerId(
    tx: Tx,
    triggerIds: readonly string[],
    triggerKind?: "schedule",
): Promise<ReadonlyMap<string, readonly ActiveAutomationRun[]>> {
    const runsByTriggerId = new Map<string, ActiveAutomationRun[]>();
    for (const ids of portableQueryChunks({
        values: triggerIds,
        bindingsPerValue: 1,
        fixedBindings: AUTOMATION_RUN_TERMINAL_STATES.length + (triggerKind === undefined ? 0 : 1),
    })) {
        const rows = await tx.automationRun.findMany({
            where: {
                triggerId: { in: [...ids] },
                ...(triggerKind === undefined ? {} : { causeTriggerKind: triggerKind }),
                state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
            },
            select: { id: true, triggerId: true, automationId: true, occurrenceKey: true, subjectKey: true },
        });
        for (const row of rows) {
            if (!row.triggerId) continue;
            const runs = runsByTriggerId.get(row.triggerId) ?? [];
            runs.push({ runId: row.id, automationId: row.automationId, occurrenceKey: row.occurrenceKey, subjectKey: row.subjectKey });
            runsByTriggerId.set(row.triggerId, runs);
        }
    }
    return runsByTriggerId;
}
