import { AutomationReplyHandoffDispatchRequestV1Schema, AutomationReplyHandoffDispatchResultV1Schema, type AutomationReplyHandoffDispatchRequestV1, type AutomationReplyHandoffDispatchResultV1 } from '@happier-dev/protocol/automations/event';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { warn } from "@/utils/logging/log";
import { withWebLatencyProducerTrace } from "@/utils/webLatencyTrace";
import { armDeadlineTimer } from "@happier-dev/protocol/common/deadlineTimer";
import { subscribeAutomationReplyHandoffWake } from "./automationScheduleWake";

import {
    claimNextAutomationReplyHandoff,
    findNextAutomationReplyHandoffDueAt,
    settleAutomationReplyHandoff,
    type AutomationReplyHandoffClaim,
} from "./automationReplyHandoffService";

/** Retain the existing database-failure recovery cadence; healthy idle has no timer. */
const AUTOMATION_REPLY_HANDOFF_DATABASE_RECOVERY_MS = 10_000;

export type AutomationReplyHandoffDispatcher = (
    request: AutomationReplyHandoffDispatchRequestV1,
) => Promise<AutomationReplyHandoffDispatchResultV1 | Readonly<{ kind: "outcome_uncertain" }>>;

export type AutomationReplyHandoffWorkerPassResult = Readonly<{
    claimed: boolean;
    settled: boolean;
}>;

function warnWorkerFailure(operation: "due-scan" | "pass", error: unknown): void {
    // Keep worker diagnostics bounded and privacy-safe: operation is a fixed
    // cardinality label and no stored envelopes or raw error details are logged.
    warn(
        {
            module: "automation-reply-handoff-worker",
            operation,
            failureCause: projectActionFailureCauseV1(error, operation === "pass"
                ? "automation.reply_handoff.pass" : "automation.reply_handoff.due_scan", { allowUnknownErrorCode: false }),
        },
        operation === "due-scan"
            ? "Automation reply handoff worker due scan failed"
            : "Automation reply handoff worker pass failed",
    );
}

function parseStoredEnvelope(raw: string): unknown | undefined {
    try {
        return JSON.parse(raw);
    } catch {
        return undefined;
    }
}

function buildDispatchRequest(
    claim: Awaited<ReturnType<typeof claimNextAutomationReplyHandoff>>,
    reportInvalid: (failure: Readonly<{
        phase: "resultEnvelopeParse" | "replyContextEnvelopeParse" | "requestSchema";
        schemaIssues?: readonly Readonly<{ code: string; path: readonly PropertyKey[] }>[];
    }>) => void,
) {
    if (!claim) return null;
    const resultEnvelope = parseStoredEnvelope(claim.resultEnvelope);
    if (resultEnvelope === undefined) {
        reportInvalid({ phase: "resultEnvelopeParse" });
        return null;
    }
    const replyContextEnvelope = parseStoredEnvelope(claim.replyContextEnvelope);
    if (replyContextEnvelope === undefined) {
        reportInvalid({ phase: "replyContextEnvelopeParse" });
        return null;
    }

    const request = AutomationReplyHandoffDispatchRequestV1Schema.safeParse({
        v: 1,
        kind: "automation.replyHandoff.dispatch",
        target: {
            accountId: claim.accountId,
            machineId: claim.target.machineId,
            machineInstallationId: claim.target.machineInstallationId,
            materializationId: claim.target.materializationId,
            actionRef: {
                pluginId: claim.target.actionPluginId,
                localId: claim.target.actionLocalId,
            },
        },
        handoff: {
            handoffId: claim.handoffId,
            runId: claim.runId,
            automationId: claim.automationId,
            occurrenceKey: claim.occurrenceKey,
            cause: claim.cause,
            accountCurrentness: claim.accountCurrentness,
            recipeKind: claim.recipeKind,
            resultEnvelope,
            replyContextEnvelope,
        },
    });
    if (!request.success) {
        reportInvalid({ phase: "requestSchema", schemaIssues: request.error.issues.map(issue => ({
            code: issue.code,
            // The strict request's first two segments name schema fields only;
            // deeper opaque content keys, issue messages and values stay private.
            path: issue.path.slice(0, 2),
        })) });
        return null;
    }
    return request.data;
}

function isRetryableUnavailable(
    code: Extract<AutomationReplyHandoffDispatchResultV1, { kind: "unavailable" }>["code"],
): boolean {
    return code === "targetUnavailable"
        || code === "actionExecutionFailed"
        || code === "cancelled";
}

/**
 * Executes one durable handoff lease. Socket RPC is the only mocked boundary:
 * the Run claim and settlement remain real database transitions below it.
 */
async function dispatchAndSettleAutomationReplyHandoff(params: Readonly<{
    claim: AutomationReplyHandoffClaim;
    now: () => Date;
    dispatch: AutomationReplyHandoffDispatcher;
}>): Promise<AutomationReplyHandoffWorkerPassResult> {
    const { claim } = params;
    const request = buildDispatchRequest(claim, failure => warn({
        module: "automation-reply-handoff-worker", operation: "build-request",
        runId: claim.runId, handoffId: claim.handoffId, code: "invalidRequest",
        ...failure,
    }, "Automation reply handoff request construction failed"));
    const warnDispatchFailure = (
        code: Extract<AutomationReplyHandoffDispatchResultV1, { kind: "unavailable" }>["code"] | "outcome_uncertain",
        failureCause?: ActionFailureCauseV1,
    ): void => warn({ module: "automation-reply-handoff-worker", operation: "dispatch",
        runId: claim.runId, handoffId: claim.handoffId, code,
        ...(failureCause === undefined ? {} : { failureCause }),
    }, "Automation reply handoff dispatch failed");
    if (!request) {
        const settlement = await settleAutomationReplyHandoff({
            claim,
            now: params.now(),
            outcome: { kind: "blocked", code: "invalidRequest" },
        });
        return { claimed: true, settled: settlement.applied };
    }

    let rawResult: Awaited<ReturnType<AutomationReplyHandoffDispatcher>>;
    let dispatchFailureCause: ActionFailureCauseV1 | undefined;
    try {
        rawResult = await params.dispatch(request);
    } catch (error) {
        dispatchFailureCause = projectActionFailureCauseV1(error, "automation.reply_handoff.dispatch", { allowUnknownErrorCode: false });
        rawResult = { kind: "unavailable", code: "targetUnavailable" };
    }
    if (rawResult?.kind === "outcome_uncertain") {
        warnDispatchFailure(rawResult.kind);
        const settlement = await settleAutomationReplyHandoff({ claim, now: params.now(), outcome: rawResult });
        return { claimed: true, settled: settlement.applied };
    }
    const result = AutomationReplyHandoffDispatchResultV1Schema.safeParse(rawResult);
    if (!result.success) {
        warnDispatchFailure("contractInvalid");
        // The daemon may have committed custody before returning a malformed
        // or truncated response. Rejoin the same handoff id instead of
        // terminalizing an outcome whose effect truth is ambiguous.
        const settlement = await settleAutomationReplyHandoff({
            claim,
            now: params.now(),
            outcome: { kind: "retry" },
        });
        return { claimed: true, settled: settlement.applied };
    }

    if (result.data.kind === "unavailable") warnDispatchFailure(result.data.code, dispatchFailureCause);
    const settlement = result.data.kind === "unavailable"
        ? await settleAutomationReplyHandoff({
            claim,
            now: params.now(),
            outcome: result.data.code === "targetUnavailable"
                ? { kind: "parkOffline" }
                : result.data.code === "contractInvalid"
                    ? { kind: "retry" }
                    : result.data.retryable === false
                        ? { kind: "blocked", code: result.data.code }
                        : isRetryableUnavailable(result.data.code)
                            // Rejoin the same custody; the settlement owner retains
                            // its existing lease boundary without a guessed cadence.
                            ? { kind: "retry" }
                            : { kind: "blocked", code: result.data.code },
        })
        : await settleAutomationReplyHandoff({
            claim,
            now: params.now(),
            outcome: result.data.settlement,
            accountCurrentness: result.data.accountCurrentness,
        });
    return { claimed: true, settled: settlement.applied };
}

export async function runAutomationReplyHandoffWorkerPass(params: Readonly<{
    now: () => Date;
    dispatch: AutomationReplyHandoffDispatcher;
    dueThrough?: Date;
}>): Promise<AutomationReplyHandoffWorkerPassResult> {
    const claimNow = params.now();
    const claim = await claimNextAutomationReplyHandoff({ now: claimNow,
        dueThrough: params.dueThrough });
    if (!claim) {
        return { claimed: false, settled: false };
    }
    return await dispatchAndSettleAutomationReplyHandoff({ claim, now: params.now, dispatch: params.dispatch });
}

/**
 * The timer is only an indexed durable-row wake. It owns no handoff state and
 * uses the database lease to coordinate concurrent API replicas and restart.
 */
export function startAutomationReplyHandoffWorker(params: Readonly<{
    dispatch: AutomationReplyHandoffDispatcher;
}>): Readonly<{ stop: () => Promise<void> }> {
    let stopped = false;
    let cancelTimer: (() => void) | null = null;
    let active: Promise<void> | null = null;
    let wakePending = false;

    const schedule = async (knownNextDueAt?: Date | null, failed = false): Promise<void> => {
        if (stopped) return;
        let nextDueAt: Date | null = knownNextDueAt ?? null;
        try {
            if (!failed && knownNextDueAt === undefined) {
                nextDueAt = await findNextAutomationReplyHandoffDueAt();
            }
        } catch (error) {
            warnWorkerFailure("due-scan", error);
            failed = true;
        }
        if (stopped) return;
        const deadline = failed ? Date.now() + AUTOMATION_REPLY_HANDOFF_DATABASE_RECOVERY_MS : nextDueAt?.getTime();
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
        active = withWebLatencyProducerTrace('producer.automation-reply-handoff', async () => {
            let knownNextDueAt: Date | null | undefined;
            let failed = false;
            try {
                if (!stopped) {
                    // A traversal visits the work due when demand arrived.
                    // Claims use the actual clock and move retry deadlines
                    // beyond this traversal, even if a slow RPC returns after
                    // its lease expired. No retained attempted-ID registry.
                    const dueThrough = new Date();
                    const nextDueAt = await findNextAutomationReplyHandoffDueAt();
                    if (nextDueAt === null || nextDueAt.getTime() > dueThrough.getTime()) {
                        knownNextDueAt = nextDueAt;
                        return;
                    }
                    const inFlight = new Set<Promise<void>>();
                    let firstError: unknown;
                    let hasError = false;
                    try {
                        while (!stopped && !hasError) {
                            const claim = await claimNextAutomationReplyHandoff({
                                now: new Date(),
                                dueThrough,
                            });
                            if (!claim) break;
                            // Finish a durable claim even if stop or another task's failure arrived during the claim.
                            const task = dispatchAndSettleAutomationReplyHandoff({
                                claim,
                                now: () => new Date(),
                                dispatch: params.dispatch,
                            }).then(
                                () => undefined,
                                (error: unknown) => {
                                    if (!hasError) {
                                        hasError = true;
                                        firstError = error;
                                    }
                                },
                            ).finally(() => {
                                inFlight.delete(task);
                            });
                            inFlight.add(task);
                        }
                    } finally {
                        // Each task captures its failure above, so draining preserves a thrown claim error.
                        await Promise.all(inFlight);
                    }
                    if (hasError) throw firstError;
                }
            } catch (error) {
                failed = true;
                warnWorkerFailure("pass", error);
                // The durable claim remains recoverable when dispatch or DB work fails.
            } finally {
                await schedule(knownNextDueAt, failed);
            }
        });
        try {
            await active;
        } finally {
            active = null;
            if (wakePending && !stopped) { wakePending = false; void trigger(); }
        }
    };

    const unsubscribeWake = subscribeAutomationReplyHandoffWake(() => { void trigger(); });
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
