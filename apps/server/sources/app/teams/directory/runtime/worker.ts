import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { acquireGlobalLock } from "@/storage/globalLock";
import { withWebLatencyProducerTrace } from "@/utils/webLatencyTrace";
import {
    runActiveWorkosDirectoryIncremental,
    classifyThrownDirectorySyncFailure,
    runClaimedDirectoryProjectionReconcile,
    type DirectoryProjectionCatchUp,
    type DirectoryProjectionScan,
} from "../directoryReconciler";
import { catchUpDirectorySource, scanDirectorySource } from "../directorySourceScanner";
import {
    claimDirectorySourceFullReconcile,
    claimWorkosDirectorySourceIncremental,
    findNextDirectorySourceDueForSync,
    hasDirectorySourceDueForSync,
    markDirectorySourceReconcileFailed,
    readNextDirectorySourceDueAt,
} from "../directorySourceService";
import { subscribeHomeWorkerWake } from "@/app/workers/homeWorkerWake";
import { readEnterpriseIdentitySyncLockTtlMs } from "./directorySyncPolicy";

const DIRECTORY_WORKER_LOCK_KEY = "server.enterprise-identity.sync";
const DIRECTORY_WORKER_INTERVAL_MS = 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export type EnterpriseIdentitySyncWorkerPassResult =
    | Readonly<{ status: "disabled" | "idle" | "locked" | "stale" }>
    | Readonly<{ status: "completed" | "failed"; sourceId: string }>;

export async function runEnterpriseIdentitySyncWorkerPass(params: Readonly<{
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    scan?: DirectoryProjectionScan;
    catchUp?: DirectoryProjectionCatchUp;
}> = {}): Promise<EnterpriseIdentitySyncWorkerPassResult> {
    if (!await hasDirectorySourceDueForSync()) return { status: "idle" };
    // Each pass reads the Home-effective configuration, so a Home switch applies on the next pass.
    const env = await readHomeEffectiveEnv({ env: params.env });
    if (!isServerFeatureEnabledForRequest("teams", env)) return { status: "disabled" };
    const lockTtlMs = readEnterpriseIdentitySyncLockTtlMs(env);
    let lastResult: EnterpriseIdentitySyncWorkerPassResult = { status: "idle" };
    while (!params.signal?.aborted) {
        const lock = await acquireGlobalLock({
            key: DIRECTORY_WORKER_LOCK_KEY,
            ttlMs: lockTtlMs,
        });
        if (!lock) {
            return lastResult.status === "idle" ? { status: "locked" } : lastResult;
        }
        let leaseLost = false;
        const renewLease = async (): Promise<boolean> => {
            const renewed = await lock.renew({ ttlMs: lockTtlMs });
            if (!renewed) leaseLost = true;
            return renewed;
        };

        try {
            const due = await findNextDirectorySourceDueForSync();
            if (!due) return lastResult;
            if (due.mode === "incremental") {
                const claim = await claimWorkosDirectorySourceIncremental({ sourceId: due.id });
                if (!claim.ok) continue;
                if (!await renewLease()) return { status: "stale" };
                const result = await runActiveWorkosDirectoryIncremental({
                    source: claim.source,
                    env,
                    catchUp: input => (params.catchUp ?? catchUpDirectorySource)({ ...input, env }),
                    signal: params.signal,
                    beforeProjectionWrite: renewLease,
                });
                if (result.status === "stale") {
                    if (leaseLost) return { status: "stale" };
                    continue;
                }
                lastResult = { status: result.status, sourceId: claim.source.id };
                continue;
            }

            const claim = await claimDirectorySourceFullReconcile({ sourceId: due.id });
            if (!claim.ok) continue;
            if (!await renewLease()) return { status: "stale" };
            let result: Awaited<ReturnType<typeof runClaimedDirectoryProjectionReconcile>>;
            try {
                result = await runClaimedDirectoryProjectionReconcile({
                    source: claim.source,
                    env,
                    scan: async (input) => {
                        const scanned = await (params.scan ?? scanDirectorySource)({ ...input, env });
                        if (!await renewLease()) return { ok: false, code: "stale_run" };
                        return scanned;
                    },
                    catchUp: async (input) => {
                        const caughtUp = await (params.catchUp ?? catchUpDirectorySource)({ ...input, env });
                        if (!await renewLease()) return { ok: false, code: "stale_run" };
                        return caughtUp;
                    },
                    signal: params.signal,
                    beforeProjectionWrite: renewLease,
                });
            } catch (cause) {
                const errorCode = classifyThrownDirectorySyncFailure(cause, {
                    sourceId: claim.source.id,
                    mode: "full",
                });
                if (!await renewLease()) return { status: "stale" };
                await markDirectorySourceReconcileFailed({
                    sourceId: claim.source.id,
                    reconcileRunId: claim.source.reconcileRunId,
                    errorCode,
                    consecutiveFailureCount: claim.source.consecutiveFailureCount ?? 0,
                });
                lastResult = { status: "failed", sourceId: claim.source.id };
                continue;
            }
            if (result.status === "stale") {
                if (leaseLost) return { status: "stale" };
                continue;
            }
            lastResult = { status: result.status, sourceId: claim.source.id };
        } finally {
            await lock.release();
        }
    }
    return lastResult;
}

export function startEnterpriseIdentitySyncWorker(params: Readonly<{
    env?: NodeJS.ProcessEnv;
    redisEnabled?: boolean;
    scan?: DirectoryProjectionScan;
    catchUp?: DirectoryProjectionCatchUp;
}> = {}): Readonly<{ stop: () => Promise<void>; nudge: () => void }> | null {
    const env = params.env ?? process.env;
    // Only the deployment can keep the worker from starting; a Home switch is honoured per pass.
    if (!isServerFeatureEnabledForRequest("teams", env)) return null;

    const controller = new AbortController();
    let stopped = false;
    let dirty = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let scheduledAtMs = Number.POSITIVE_INFINITY;
    let active: Promise<void> | null = null;

    const clearTimer = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        scheduledAtMs = Number.POSITIVE_INFINITY;
    };

    const schedule = (delayMs: number) => {
        if (stopped) return;
        const boundedDelay = Math.max(0, Math.min(MAX_TIMEOUT_MS, Math.trunc(delayMs)));
        if (active) {
            if (boundedDelay === 0) dirty = true;
            return;
        }
        const targetAtMs = Date.now() + boundedDelay;
        if (timer !== null && scheduledAtMs <= targetAtMs) return;
        clearTimer();
        scheduledAtMs = targetAtMs;
        timer = setTimeout(() => {
            timer = null;
            scheduledAtMs = Number.POSITIVE_INFINITY;
            void trigger();
        }, boundedDelay);
        timer.unref?.();
    };
    const trigger = async (): Promise<void> => {
        if (stopped || active) return;
        clearTimer();
        let passOutcome: EnterpriseIdentitySyncWorkerPassResult | null = null;
        active = withWebLatencyProducerTrace("producer.team-directory", async () => {
            passOutcome = await runEnterpriseIdentitySyncWorkerPass({
                env,
                signal: controller.signal,
                scan: params.scan,
                catchUp: params.catchUp,
            });
        }).then(() => undefined, () => {
            passOutcome = null;
        });
        await active;
        active = null;
        if (stopped) return;
        if (dirty) {
            dirty = false;
            schedule(0);
            return;
        }
        const outcome = passOutcome as EnterpriseIdentitySyncWorkerPassResult | null;
        if (
            outcome === null
            || outcome.status === "locked"
            || outcome.status === "disabled"
            || outcome.status === "stale"
        ) {
            schedule(DIRECTORY_WORKER_INTERVAL_MS);
            return;
        }
        let nextDueAt: Date | null;
        try {
            nextDueAt = await readNextDirectorySourceDueAt();
        } catch {
            if (!stopped) schedule(DIRECTORY_WORKER_INTERVAL_MS);
            return;
        }
        if (stopped) return;
        if (dirty) {
            dirty = false;
            schedule(0);
            return;
        }
        if (nextDueAt === null) return;
        const delayMs = nextDueAt.getTime() - Date.now();
        schedule(outcome.status === "idle" && delayMs <= 0 ? DIRECTORY_WORKER_INTERVAL_MS : Math.max(0, delayMs));
    };

    const unsubscribeWake = subscribeHomeWorkerWake("directory", () => schedule(0), params.redisEnabled ?? false);
    schedule(0);
    return {
        nudge: () => schedule(0),
        stop: async () => {
            if (stopped) return;
            stopped = true;
            controller.abort();
            clearTimer();
            unsubscribeWake();
            await active;
        },
    };
}
