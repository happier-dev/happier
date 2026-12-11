import { Counter, Histogram } from "prom-client";

import {
    bindFastCounterLabels,
    bindFastHistogramLabels,
    getOrCreateMetric,
    register,
    type FastCounterHandle,
    type FastHistogramHandle,
} from "./registry";

type LoginEligibilityCacheName = "positive_result" | "inflight";
type LoginEligibilityCacheResult = "hit" | "miss";
type LoginEligibilityStage = "account_lookup" | "provider_checks" | "total";
type LoginEligibilityStageResult = "ok" | "error";

export const authLoginEligibilityCacheCounter = getOrCreateMetric("auth_login_eligibility_cache_total", () => new Counter({
    name: "auth_login_eligibility_cache_total",
    help: "Login eligibility cache outcomes by cache layer",
    labelNames: ["cache", "result"] as const,
    registers: [register],
}));

export const authLoginEligibilityStageDurationHistogram = getOrCreateMetric("auth_login_eligibility_stage_duration_seconds", () => new Histogram({
    name: "auth_login_eligibility_stage_duration_seconds",
    help: "Login eligibility duration by internal stage",
    labelNames: ["stage", "result"] as const,
    buckets: [0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 5],
    registers: [register],
}));

const loginEligibilityCacheHandles: Readonly<Record<LoginEligibilityCacheName, Readonly<Record<LoginEligibilityCacheResult, FastCounterHandle>>>> = {
    positive_result: {
        hit: bindFastCounterLabels(authLoginEligibilityCacheCounter, { cache: "positive_result", result: "hit" }),
        miss: bindFastCounterLabels(authLoginEligibilityCacheCounter, { cache: "positive_result", result: "miss" }),
    },
    inflight: {
        hit: bindFastCounterLabels(authLoginEligibilityCacheCounter, { cache: "inflight", result: "hit" }),
        miss: bindFastCounterLabels(authLoginEligibilityCacheCounter, { cache: "inflight", result: "miss" }),
    },
};

const loginEligibilityStageHandles: Readonly<Record<LoginEligibilityStage, Readonly<Record<LoginEligibilityStageResult, FastHistogramHandle>>>> = {
    account_lookup: {
        ok: bindFastHistogramLabels(authLoginEligibilityStageDurationHistogram, { stage: "account_lookup", result: "ok" }),
        error: bindFastHistogramLabels(authLoginEligibilityStageDurationHistogram, { stage: "account_lookup", result: "error" }),
    },
    provider_checks: {
        ok: bindFastHistogramLabels(authLoginEligibilityStageDurationHistogram, { stage: "provider_checks", result: "ok" }),
        error: bindFastHistogramLabels(authLoginEligibilityStageDurationHistogram, { stage: "provider_checks", result: "error" }),
    },
    total: {
        ok: bindFastHistogramLabels(authLoginEligibilityStageDurationHistogram, { stage: "total", result: "ok" }),
        error: bindFastHistogramLabels(authLoginEligibilityStageDurationHistogram, { stage: "total", result: "error" }),
    },
};

export function recordLoginEligibilityCache(params: Readonly<{
    cache: LoginEligibilityCacheName;
    result: LoginEligibilityCacheResult;
}>): void {
    loginEligibilityCacheHandles[params.cache][params.result].inc();
}

const loginEligibilityPositiveCacheHitHandle = loginEligibilityCacheHandles.positive_result.hit;
const loginEligibilityTotalOkHandle = loginEligibilityStageHandles.total.ok;

export function recordLoginEligibilityPositiveCacheHit(): void {
    loginEligibilityPositiveCacheHitHandle.inc();
}

export function observeLoginEligibilityTotalOk(durationMs: number): void {
    loginEligibilityTotalOkHandle.observe(durationMs / 1000);
}

export function observeLoginEligibilityStage(params: Readonly<{
    stage: LoginEligibilityStage;
    result: LoginEligibilityStageResult;
    durationMs: number;
}>): void {
    loginEligibilityStageHandles[params.stage][params.result].observe(params.durationMs / 1000);
}
