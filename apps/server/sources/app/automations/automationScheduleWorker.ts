import { inTx } from "@/storage/inTx";
import { db } from "@/storage/db";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { warn } from "@/utils/logging/log";
import { withWebLatencyProducerTrace } from "@/utils/webLatencyTrace";
import { armDeadlineTimer } from "@happier-dev/protocol/common/deadlineTimer";

import { rejoinAutomationOccurrenceInsertRace } from "./automationOccurrencePersistence";
import {
    admitDueAutomationScheduleTriggerTx,
    admitDueAutomationScheduleTriggersTx,
} from "./automationRunQueueService";
import { AUTOMATION_RUN_TERMINAL_STATES } from "./automationTypes";
import { subscribeAutomationScheduleWake } from "./automationScheduleWake";

/** Retain the existing database-failure recovery cadence; healthy idle has no timer. */
const AUTOMATION_SCHEDULE_DATABASE_RECOVERY_MS = 10_000;
/** Private query-memory budget; it does not cap due work in one pass. */
const AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE = 128;

async function findNextScheduleTrigger() {
    let scanCursor: AutomationScheduleScanCursor | null = null;
    do {
        const page = await findEligibleDueScheduleTriggerPage({ scanCursor });
        if (page.eligible[0]) return page.eligible[0];
        scanCursor = page.continuationCursor;
    } while (scanCursor !== null);
    return null;
}

export type AutomationScheduleScanCursor = Readonly<{ nextRunAt: Date; id: string }>;

async function findDueScheduleTriggers(
    now: Date | undefined,
    cursor: AutomationScheduleScanCursor | null,
) {
    return await db.automationTrigger.findMany({
        where: {
            kind: "schedule",
            enabled: true,
            deletedAt: null,
            nextRunAt: now ? { lte: now } : { not: null },
            automation: { enabled: true, deletedAt: null },
            ...(cursor === null
                ? {}
                : {
                    OR: [
                        { nextRunAt: { gt: cursor.nextRunAt } },
                        { nextRunAt: cursor.nextRunAt, id: { gt: cursor.id } },
                    ],
                }),
        },
        orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
        take: AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE,
        select: { id: true, revision: true, nextRunAt: true, automation: { select: { accountId: true } } },
    });
}

/**
 * Reads exactly one query page without coupling immutable Run provenance to a
 * mutable trigger through a database foreign key. The page is joined to the
 * incumbent Run owner by the already-indexed scalar `triggerId`; open schedule
 * Runs are then removed in memory. A full page returns an ephemeral cursor so
 * the process-local worker can yield before continuing.
 */
async function findEligibleDueScheduleTriggerPage(params: Readonly<{
    now?: Date;
    scanCursor?: AutomationScheduleScanCursor | null;
    shouldStop?: () => boolean;
}>) {
    if (params.shouldStop?.()) return { eligible: [], continuationCursor: null };
    const candidates = await findDueScheduleTriggers(
        params.now,
        params.scanCursor ?? null,
    );
    if (candidates.length === 0 || params.shouldStop?.()) {
        return { eligible: [], continuationCursor: null };
    }
    const openRuns = await db.automationRun.findMany({
        where: {
            triggerId: { in: candidates.map((candidate) => candidate.id) },
            causeKind: "trigger",
            causeTriggerKind: "schedule",
            state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
            // Scoped firings belong to the canonical latest-pending coalescer.
            automation: { scopeSessionId: null },
        },
        select: { triggerId: true },
        distinct: ["triggerId"],
    });
    const openTriggerIds = new Set(openRuns.flatMap((run) => (
        run.triggerId === null ? [] : [run.triggerId]
    )));
    const last = candidates.at(-1);
    return {
        eligible: candidates.filter((candidate) => !openTriggerIds.has(candidate.id)),
        continuationCursor: candidates.length === AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE
            && last?.nextRunAt
            ? { nextRunAt: last.nextRunAt, id: last.id }
            : null,
    };
}

export async function runAutomationScheduleWorkerPass(params: Readonly<{
    now: Date;
    scanCursor?: AutomationScheduleScanCursor | null;
    shouldStop?: () => boolean;
}>): Promise<Readonly<{
    progressed: boolean;
    failed: boolean;
    nextDueAt: Date | null;
    continuationCursor: AutomationScheduleScanCursor | null;
}>> {
    let progressed = false;
    let failed = false;
    const page = await findEligibleDueScheduleTriggerPage(params);
    const candidatesByAccount = new Map<string, Array<{
        id: string;
        revision: number;
        nextRunAt: Date;
        accountId: string;
    }>>();
    for (const candidate of page.eligible) {
        if (!candidate.nextRunAt) continue;
        const accountId = candidate.automation.accountId;
        const entry = {
            id: candidate.id,
            revision: candidate.revision,
            nextRunAt: candidate.nextRunAt,
            accountId,
        };
        const group = candidatesByAccount.get(accountId);
        if (group) group.push(entry);
        else candidatesByAccount.set(accountId, [entry]);
    }
    const admitSingleCandidate = async (candidate: Readonly<{
        id: string;
        revision: number;
        nextRunAt: Date;
        accountId: string;
    }>): Promise<void> => {
        try {
            const admitted = await rejoinAutomationOccurrenceInsertRace(async () => await inTx(async (tx) => {
                await acquireWorkflowPublicationLocksInTx(tx, { accountId: candidate.accountId, triggerIds: [candidate.id] });
                const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
                    tx,
                    candidate.accountId, "content",
                );
                if (accountFence.status !== "ready") return null;
                return await admitDueAutomationScheduleTriggerTx({
                    tx,
                    triggerId: candidate.id,
                    expectedRevision: candidate.revision,
                    expectedNextRunAt: candidate.nextRunAt,
                    now: params.now,
                });
            }, { transactionClass: "automation-schedule-admit" }));
            // A rejoined open occurrence intentionally leaves the cursor parked.
            // It is durable progress only after its canonical terminal transition.
            progressed ||= admitted?.kind === "admitted";
        } catch {
            failed = true;
            warn(
                { module: "automation-schedule-worker", triggerId: candidate.id },
                "Automation schedule occurrence admission failed",
            );
        }
    };
    for (const [accountId, candidates] of candidatesByAccount) {
        if (params.shouldStop?.()) break;
        if (candidates.length === 1) {
            await admitSingleCandidate(candidates[0]!);
            continue;
        }
        try {
            const admitted = await rejoinAutomationOccurrenceInsertRace(async () => await inTx(async (tx) => {
                await acquireWorkflowPublicationLocksInTx(tx, {
                    accountId,
                    triggerIds: candidates.map((candidate) => candidate.id),
                });
                const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
                    tx,
                    accountId, "content",
                );
                if (accountFence.status !== "ready") return [];
                return await admitDueAutomationScheduleTriggersTx({
                    tx,
                    accountId,
                    candidates: candidates.map((candidate) => ({
                        triggerId: candidate.id,
                        expectedRevision: candidate.revision,
                        expectedNextRunAt: candidate.nextRunAt,
                    })),
                    now: params.now,
                    shouldStop: params.shouldStop,
                });
            }, { transactionClass: "automation-schedule-admit" }));
            // A rejoined open occurrence intentionally leaves the cursor parked.
            // It is durable progress only after its canonical terminal transition.
            progressed ||= admitted.some((result) => result.kind === "admitted");
        } catch {
            // Isolate per-candidate persistence or collision failures so one
            // failing trigger never blocks or rolls back valid siblings.
            for (const candidate of candidates) {
                if (params.shouldStop?.()) break;
                await admitSingleCandidate(candidate);
            }
        }
    }
    // Continuation already owns the next page's cursor; its immediate wake
    // ignores deadlines. Find the next deadline once, after the scan finishes.
    const next = page.continuationCursor === null ? await findNextScheduleTrigger() : null;
    return {
        progressed,
        failed,
        nextDueAt: next?.nextRunAt ?? null,
        continuationCursor: page.continuationCursor,
    };
}

export function startAutomationScheduleWorker(): Readonly<{ stop: () => Promise<void> }> {
    let stopped = false;
    let cancelTimer: (() => void) | null = null;
    let active: Promise<void> | null = null;
    let wakePending = false;
    let scanCursor: AutomationScheduleScanCursor | null = null;
    let scanFailed = false;

    const schedule = async (lastPass: Awaited<ReturnType<typeof runAutomationScheduleWorkerPass>>): Promise<void> => {
        if (stopped) return;
        scanFailed ||= lastPass.failed;
        if (lastPass.continuationCursor !== null) {
            scanCursor = lastPass.continuationCursor;
            cancelTimer = armDeadlineTimer(Date.now(), () => {
                cancelTimer = null;
                void trigger();
            }, { unref: true });
            return;
        }
        scanCursor = null;
        const failed = scanFailed;
        scanFailed = false;
        const nextDueAt = lastPass.nextDueAt;
        if (stopped) return;
        if (!failed && nextDueAt !== null && nextDueAt.getTime() <= Date.now() && !lastPass.progressed) return;
        const deadline = failed ? Date.now() + AUTOMATION_SCHEDULE_DATABASE_RECOVERY_MS : nextDueAt?.getTime();
        if (deadline === undefined) return;
        cancelTimer = armDeadlineTimer(deadline, () => {
            cancelTimer = null;
            void trigger();
        }, { unref: true });
    };

    const trigger = async (): Promise<void> => {
        if (stopped) return;
        if (active) { wakePending = true; return; }
        cancelTimer?.();
        cancelTimer = null;
        active = withWebLatencyProducerTrace('producer.automation-schedule', async () => {
            let pass = { progressed: false, failed: false, nextDueAt: null as Date | null,
                continuationCursor: null as AutomationScheduleScanCursor | null };
            try {
                pass = await runAutomationScheduleWorkerPass({
                    now: new Date(),
                    scanCursor,
                    shouldStop: () => stopped,
                });
            } catch {
                pass.failed = true;
                warn({ module: "automation-schedule-worker" }, "Automation schedule worker pass failed");
            } finally {
                await schedule(pass);
            }
        });
        try {
            await active;
        } finally {
            active = null;
            if (wakePending && !stopped) { wakePending = false; scanCursor = null; scanFailed = false; void trigger(); }
        }
    };

    const unsubscribeWake = subscribeAutomationScheduleWake(() => {
        if (stopped) return;
        cancelTimer?.();
        cancelTimer = null;
        scanCursor = null;
        scanFailed = false;
        void trigger();
    });

    void trigger();
    return {
        stop: async () => {
            if (stopped) return;
            stopped = true;
            unsubscribeWake();
            cancelTimer?.();
            cancelTimer = null;
            await active;
        },
    };
}
