import { isWorkerLeaseExpired, resolveWorkerLeaseExpiresAt } from "@/app/workers/workerLeaseContract";
import { inTx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";

import { invalidateManagedMachineInTx } from "./managedRows";

const TERMINAL_AUTOMATION_RUN_STATES = new Set<string>([
    "succeeded",
    "failed",
    "cancelled",
    "skipped",
]);

export const DEFAULT_STALE_CREATION_LEASE_MS = 10 * 60_000;
export const DEFAULT_TERMINAL_RUN_GRACE_MS = 5 * 60_000;

export interface OrphanManagedSandboxReapResult {
    readonly reapedTerminalRunIds: readonly string[];
    readonly reapedStaleCreationIds: readonly string[];
}

/**
 * Process-crash-independent orphan sandbox reaper. Any stateless runtime-controller
 * worker can run a pass against durable `ManagedMachine` + `AutomationRun` rows without
 * depending on the process that originally created the sandbox surviving:
 * - Bound preset sandboxes whose `birthRuns` are all terminal (and no unarchived
 *   `birthSessions` remain) past `terminalRunGraceMs` are transitioned to `desired: "delete"`.
 * - Unsubmitted/submitted preset creations stuck past `staleCreationLeaseMs` are
 *   transitioned to `creationState: "canceled"` + `desired: "delete"`.
 *
 * Uses Lane 2's canonical `workerLeaseContract` (`<=` expired / `>` active) so there
 * is no second lease boundary definition.
 */
export async function reapOrphanManagedSandboxesPass(params: Readonly<{
    homeId: string;
    now?: Date;
    staleCreationLeaseMs?: number;
    terminalRunGraceMs?: number;
    batchSize?: number;
}>): Promise<OrphanManagedSandboxReapResult> {
    const now = params.now ?? new Date();
    const staleCreationLeaseMs = params.staleCreationLeaseMs ?? DEFAULT_STALE_CREATION_LEASE_MS;
    const terminalRunGraceMs = params.terminalRunGraceMs ?? DEFAULT_TERMINAL_RUN_GRACE_MS;
    const batchSize = params.batchSize ?? 100;

    return await inTx(async (tx) => {
        const candidates = await tx.managedMachine.findMany({
            where: {
                homeId: params.homeId,
                presetId: { not: null },
                creationState: "active",
                archivedAt: null,
                desired: { not: "delete" },
            },
            include: {
                birthRuns: {
                    select: { id: true, state: true, finishedAt: true, updatedAt: true },
                },
                birthSessions: {
                    where: { archivedAt: null },
                    select: { id: true },
                    take: 1,
                },
            },
            orderBy: { updatedAt: "asc" },
            take: batchSize,
        });

        const reapedTerminalRunIds: string[] = [];
        const reapedStaleCreationIds: string[] = [];

        for (const row of candidates) {
            if (row.birthSessions.length > 0) {
                continue;
            }

            if (row.allocation === "unsubmitted" || row.allocation === "submitted") {
                const creationLeaseExpiresAt = resolveWorkerLeaseExpiresAt({
                    now: row.updatedAt,
                    leaseDurationMs: staleCreationLeaseMs,
                    defaultDurationMs: DEFAULT_STALE_CREATION_LEASE_MS,
                });
                if (!isWorkerLeaseExpired(creationLeaseExpiresAt, now)) {
                    continue;
                }
                const updated = await tx.managedMachine.updateMany({
                    where: {
                        id: row.id,
                        creationState: "active",
                        archivedAt: null,
                        desired: { not: "delete" },
                        intentRevision: row.intentRevision,
                    },
                    data: {
                        creationState: "canceled",
                        desired: "delete",
                        intentRevision: { increment: 1 },
                    },
                });
                if (updated.count === 1) {
                    reapedStaleCreationIds.push(row.id);
                    await invalidateManagedMachineInTx(tx, row);
                }
                continue;
            }

            if (row.allocation !== "bound" || row.birthRuns.length === 0) {
                continue;
            }
            const allRunsTerminal = row.birthRuns.every((run) => TERMINAL_AUTOMATION_RUN_STATES.has(run.state));
            if (!allRunsTerminal) {
                continue;
            }
            const latestTerminalAtMs = row.birthRuns.reduce((maxMs, run) => {
                const ts = (run.finishedAt ?? run.updatedAt).getTime();
                return ts > maxMs ? ts : maxMs;
            }, row.updatedAt.getTime());
            const graceExpiresAt = resolveWorkerLeaseExpiresAt({
                now: new Date(latestTerminalAtMs),
                leaseDurationMs: terminalRunGraceMs,
                defaultDurationMs: DEFAULT_TERMINAL_RUN_GRACE_MS,
            });
            if (!isWorkerLeaseExpired(graceExpiresAt, now)) {
                continue;
            }
            const updated = await tx.managedMachine.updateMany({
                where: {
                    id: row.id,
                    creationState: "active",
                    archivedAt: null,
                    desired: { not: "delete" },
                    intentRevision: row.intentRevision,
                },
                data: {
                    desired: "delete",
                    intentRevision: { increment: 1 },
                },
            });
            if (updated.count === 1) {
                reapedTerminalRunIds.push(row.id);
                await invalidateManagedMachineInTx(tx, row);
            }
        }

        if (reapedTerminalRunIds.length > 0 || reapedStaleCreationIds.length > 0) {
            log(
                {
                    module: "orphan-sandbox-reaper",
                    homeId: params.homeId,
                    reapedTerminalRunCount: reapedTerminalRunIds.length,
                    reapedStaleCreationCount: reapedStaleCreationIds.length,
                },
                "orphan_managed_sandboxes_reaped",
            );
        }

        return { reapedTerminalRunIds, reapedStaleCreationIds };
    });
}
