import { expireWorkflowInvocationWait, readWorkflowInvocationWaitSchedule } from '@/app/workflows/workflowRunService';
import { inTx } from "@/storage/inTx";
import { db } from "@/storage/db";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { queuedScopedWorkflowRunsPublicationWhere } from '@/app/workflows/workflowPublicationAudience';
import { decodeScheduleTriggerPolicyEnvelopeV1 } from "@/app/workflows/workflowPreflightAndDedupe";
import type { ForwardManagedPluginWebhookOperation } from "@/app/api/socket/managedPluginWebhookDispatcher";
import { readNextSep3415GrantDeadlines } from "@/app/plugins/webhooks/sep3415SubscriptionMetadata";
import { publishLapsedSep3415WebhookGrantsV1, renewSep3415WebhookSubscriptionOverHttpV1, sweepSep3415WebhookSubscriptionRenewalsV1 } from "@/app/plugins/webhooks/sep3415WebhookIngress";
import { warn } from "@/utils/logging/log";
import { withWebLatencyProducerTrace } from "@/utils/webLatencyTrace";
import { armDeadlineTimer } from "@happier-dev/protocol/common/deadlineTimer";

import { rejoinAutomationOccurrenceInsertRace } from "./automationOccurrencePersistence";
import { admitDueAutomationScheduleTriggersTx, holdsScheduleCursorForOpenOccurrence } from "./automationRunQueueService";
import { AUTOMATION_RUN_RELEASED_STATES } from "./automationTypes";
import { subscribeAutomationScheduleWake } from "./automationScheduleWake";
import { resolveAutomationPresetPoolSelections } from './automationPresetPoolSelection';
import type { MachineDaemonPresenceSocketServer, ReadMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';

/** Retain the existing database-failure recovery cadence; healthy idle has no timer. */
const AUTOMATION_SCHEDULE_DATABASE_RECOVERY_MS = 10_000;
/** Private query-memory budget; it does not cap due work in one pass. */
const AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE = 128;

/** Escalating probe sizes for next-deadline lookup so idle wakes read 1 row instead of 128. */
const NEXT_SCHEDULE_TRIGGER_PROBE_SIZES = [1, 8, 32, AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE] as const;

type ScheduleDeadlineFilter = { lte: Date } | { gt: Date };

async function findNextScheduleTrigger(after: Date) {
    let scanCursor: AutomationScheduleScanCursor | null = null;
    let probeIndex = 0;
    do {
        const take = NEXT_SCHEDULE_TRIGGER_PROBE_SIZES[Math.min(probeIndex, NEXT_SCHEDULE_TRIGGER_PROBE_SIZES.length - 1)]!;
        const page = await findEligibleScheduleTriggerPage({ nextRunAt: { gt: after }, scanCursor, take });
        if (page.eligible[0]) return page.eligible[0];
        scanCursor = page.continuationCursor;
        probeIndex += 1;
    } while (scanCursor !== null);
    return null;
}

export type AutomationScheduleScanCursor = Readonly<{ nextRunAt: Date; id: string }>;

async function findScheduleTriggerCandidates(
    nextRunAt: ScheduleDeadlineFilter,
    cursor: AutomationScheduleScanCursor | null,
    take: number,
) {
    return await db.automationTrigger.findMany({
        where: {
            kind: "schedule",
            enabled: true,
            deletedAt: null,
            nextRunAt,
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
        take,
        select: { id: true, revision: true, nextRunAt: true, schedulePolicyEnvelope: true, automation: { select: { id: true, accountId: true } } },
    });
}

/**
 * Reads exactly one query page without coupling immutable Run provenance to a
 * mutable trigger through a database foreign key. The page is joined to the
 * incumbent Run owner by the already-indexed scalar `triggerId`; open schedule
 * Runs are then removed in memory. A full page returns an ephemeral cursor so
 * the process-local worker can yield before continuing.
 */
async function findEligibleScheduleTriggerPage(params: Readonly<{
    nextRunAt: ScheduleDeadlineFilter;
    scanCursor?: AutomationScheduleScanCursor | null;
    take?: number;
    shouldStop?: () => boolean;
}>) {
    if (params.shouldStop?.()) return { eligible: [], continuationCursor: null };
    const take = params.take ?? AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE;
    const candidates = await findScheduleTriggerCandidates(
        params.nextRunAt,
        params.scanCursor ?? null,
        take,
    );
    if (candidates.length === 0 || params.shouldStop?.()) {
        return { eligible: [], continuationCursor: null };
    }
    const openTriggerIds = new Set<string>();
    const candidateIds = candidates.map((candidate) => candidate.id);
    for (const idChunk of portableQueryChunks({
        values: candidateIds,
        bindingsPerValue: 1,
        fixedBindings: 4 + AUTOMATION_RUN_RELEASED_STATES.length,
    })) {
        const openRuns = await db.automationRun.findMany({
            where: {
                triggerId: { in: [...idChunk] },
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                state: { notIn: [...AUTOMATION_RUN_RELEASED_STATES] },
                // Scoped firings belong to the canonical latest-pending coalescer.
                automation: { scopeSessionId: null },
            },
            select: { triggerId: true },
            distinct: ["triggerId"],
        });
        for (const run of openRuns) {
            if (run.triggerId !== null) openTriggerIds.add(run.triggerId);
        }
    }
    const last = candidates.at(-1);
    return {
        eligible: candidates.filter((candidate) => {
            if (!openTriggerIds.has(candidate.id)) return true;
            const policy = decodeScheduleTriggerPolicyEnvelopeV1(candidate.schedulePolicyEnvelope);
            // Authored check policies must reach canonical admission so
            // overlapping due ticks record terminal skipped history and advance nextRunAt.
            return !holdsScheduleCursorForOpenOccurrence(null, policy.overlapPolicy);
        }),
        continuationCursor: candidates.length === take
            && last?.nextRunAt
            ? { nextRunAt: last.nextRunAt, id: last.id }
            : null,
    };
}

export async function runAutomationScheduleWorkerPass(params: Readonly<{
    now: Date;
    io?: MachineDaemonPresenceSocketServer;
    readMachinePresence?: ReadMachineDaemonPresence;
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
    const page = await findEligibleScheduleTriggerPage({
        nextRunAt: { lte: params.now },
        scanCursor: params.scanCursor,
        shouldStop: params.shouldStop,
    });
    type DueScheduleCandidate = Readonly<{
        id: string;
        automationId: string;
        revision: number;
        nextRunAt: Date;
    }>;
    const candidatesByAccount = new Map<string, DueScheduleCandidate[]>();
    for (const candidate of page.eligible) {
        if (!candidate.nextRunAt) continue;
        const accountId = candidate.automation.accountId;
        const entry: DueScheduleCandidate = {
            id: candidate.id,
            automationId: candidate.automation.id,
            revision: candidate.revision,
            nextRunAt: candidate.nextRunAt,
        };
        const group = candidatesByAccount.get(accountId);
        if (group) group.push(entry);
        else candidatesByAccount.set(accountId, [entry]);
    }
    const admitCandidatesInTx = async (
        accountId: string,
        candidates: readonly DueScheduleCandidate[],
    ): Promise<boolean> => {
        const presence = params.io ? { io: params.io }
            : params.readMachinePresence ? { readMachinePresence: params.readMachinePresence } : undefined;
        const presetPoolSelections = presence ? await resolveAutomationPresetPoolSelections({
            accountId, ...presence, scheduled: true, requests: candidates.map(candidate => ({
                automationId: candidate.automationId,
                requestKey: `${candidate.id}:${candidate.nextRunAt.getTime()}`,
            })),
        }) : undefined;
        const admitted = await rejoinAutomationOccurrenceInsertRace(async () => await inTx(async (tx) => {
            await acquireWorkflowPublicationLocksInTx(tx, {
                accountId,
                triggerIds: candidates.map((candidate) => candidate.id),
                runWhere: queuedScopedWorkflowRunsPublicationWhere(accountId, candidates.map(candidate => candidate.id)),
            }, { intent: "exclusive" });
            const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "exclusive");
            if (accountFence.status !== "ready") return [];
            return await admitDueAutomationScheduleTriggersTx({
                tx,
                accountId,
                accountFence,
                candidates: candidates.map((candidate) => ({
                    triggerId: candidate.id,
                    expectedRevision: candidate.revision,
                    expectedNextRunAt: candidate.nextRunAt,
                })),
                now: params.now,
                ...(presetPoolSelections ? { presetPoolSelections } : {}),
                shouldStop: params.shouldStop,
            });
        }, { transactionClass: "automation-schedule-admit" }));
        // A rejoined open occurrence intentionally leaves the cursor parked.
        // It is durable progress only after its canonical terminal transition.
        return admitted.some((result) => result.kind === "admitted");
    };
    for (const [accountId, candidates] of candidatesByAccount) {
        if (params.shouldStop?.()) break;
        try {
            if (await admitCandidatesInTx(accountId, candidates)) progressed = true;
        } catch {
            if (candidates.length === 1) {
                failed = true;
                warn(
                    { module: "automation-schedule-worker", triggerId: candidates[0]!.id },
                    "Automation schedule occurrence admission failed",
                );
                continue;
            }
            warn(
                { module: "automation-schedule-worker", accountId, candidateCount: candidates.length },
                "Automation schedule batch admission failed; retrying candidates individually",
            );
            // Isolate per-candidate persistence or collision failures so one
            // failing trigger never blocks or rolls back valid siblings.
            for (const candidate of candidates) {
                if (params.shouldStop?.()) break;
                try {
                    if (await admitCandidatesInTx(accountId, [candidate])) progressed = true;
                } catch {
                    failed = true;
                    warn(
                        { module: "automation-schedule-worker", triggerId: candidate.id },
                        "Automation schedule occurrence admission failed",
                    );
                }
            }
        }
    }
    // An occurrence refused during this pass can retain its due row. Arm the
    // next future deadline after finishing the due scan, including any continuation.
    const next = page.continuationCursor === null ? await findNextScheduleTrigger(params.now) : null;
    let nextDueAt = next?.nextRunAt ?? null;
    if (!params.shouldStop?.()) {
        try {
            const waits = await readWorkflowInvocationWaitSchedule(AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE);
            for (const wait of waits) {
                if (params.shouldStop?.()) break;
                if (wait.waitEndsAt > params.now) {
                    if (nextDueAt === null || wait.waitEndsAt < nextDueAt) nextDueAt = wait.waitEndsAt;
                    break;
                }
                try {
                    if (await expireWorkflowInvocationWait(wait, params.now)) {
                        progressed = true;
                        nextDueAt = params.now;
                        break;
                    }
                    // Ordinary recovery retries a changed or refused candidate, after its healthy peers.
                    failed = true;
                } catch {
                    failed = true;
                    warn({ module: "automation-schedule-worker", invocationId: wait.id }, "Workflow wait expiry failed");
                }
            }
        } catch {
            failed = true;
            warn({ module: "automation-schedule-worker" }, "Workflow wait schedule could not be read");
        }
    }
    return {
        progressed,
        failed,
        nextDueAt,
        continuationCursor: page.continuationCursor,
    };
}

export function startAutomationScheduleWorker(transport?: Readonly<{
    readMachinePresence: ReadMachineDaemonPresence;
    /** Reaches a connected computer for the webhook grants only it can renew. */
    forwardManagedPluginWebhook?: ForwardManagedPluginWebhookOperation;
}>): Readonly<{ stop: () => Promise<void> }> {
    let stopped = false;
    let cancelTimer: (() => void) | null = null;
    let active: Promise<void> | null = null;
    let wakePending = false;
    let scanCursor: AutomationScheduleScanCursor | null = null;
    let scanFailed = false;
    let webhookRenewalAt: Date | null = new Date();
    let webhookLapsesAt: Date | null = null;
    let webhookRenewal: Promise<void> = Promise.resolve();

    const renewWebhooks = async (): Promise<void> => {
        const now = new Date();
        let afterEndpointId: string | undefined;
        do {
            ({ nextEndpointId: afterEndpointId } = await sweepSep3415WebhookSubscriptionRenewalsV1({
                batchSize: AUTOMATION_SCHEDULE_SCAN_PAGE_SIZE,
                afterEndpointId,
                now,
                shortGrants: true,
                renewSubscription: renewSep3415WebhookSubscriptionOverHttpV1,
                forward: transport?.forwardManagedPluginWebhook,
            }));
        } while (afterEndpointId !== undefined && !stopped);
    };

    /** Each armed renewal runs once, beside the schedules: a slow provider never holds them back. */
    const readNextWebhookDeadline = async (): Promise<number> => {
        try {
            const now = new Date();
            if (webhookRenewalAt !== null && webhookRenewalAt <= now) {
                webhookRenewal = webhookRenewal.then(renewWebhooks).catch(() => {
                    warn({ module: "automation-schedule-worker" }, "MCP webhook renewal failed");
                });
            }
            if (webhookLapsesAt !== null && webhookLapsesAt <= now) {
                await publishLapsedSep3415WebhookGrantsV1(webhookLapsesAt, now).catch(() => {
                    warn({ module: "automation-schedule-worker" }, "Could not announce ended MCP webhook subscriptions");
                });
            }
            ({ renewAt: webhookRenewalAt, lapsesAt: webhookLapsesAt } = await readNextSep3415GrantDeadlines(now));
        } catch {
            webhookRenewalAt = webhookLapsesAt = null;
            warn({ module: "automation-schedule-worker" }, "Could not read the next MCP webhook renewal");
        }
        return Math.min(webhookRenewalAt?.getTime() ?? Infinity, webhookLapsesAt?.getTime() ?? Infinity);
    };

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
        const webhookDeadline = await readNextWebhookDeadline();
        if (stopped) return;
        const deadline = Math.min(webhookDeadline, lastPass.nextDueAt?.getTime() ?? Infinity,
            failed ? Date.now() + AUTOMATION_SCHEDULE_DATABASE_RECOVERY_MS : Infinity);
        if (deadline === Infinity) return;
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
                    ...transport,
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
            await webhookRenewal;
        },
    };
}
