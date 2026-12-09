import { Counter, Histogram } from "prom-client";

import { getOrCreateMetric, register } from "./registry";

type RpcMethodScope = "user" | "session" | "machine";
type RpcFailureReason =
    | "forbidden"
    | "internal_error"
    | "invalid_method"
    | "method_not_available"
    | "method_not_found"
    | "target_unavailable"
    | "request_error"
    | "self_call";
type RpcLookupResult = "resolved" | "miss";

function classifyRpcMethodScope(method: string): RpcMethodScope {
    if (method.startsWith("sess_")) {
        return "session";
    }
    if (method.includes(":")) {
        return "machine";
    }
    return "user";
}

export const rpcRegistrationsCounter = getOrCreateMetric("rpc_registrations_total", () => new Counter({
    name: "rpc_registrations_total",
    help: "Total RPC method registrations",
    labelNames: ["scope"] as const,
    registers: [register],
}));

export const rpcUnregistrationsCounter = getOrCreateMetric("rpc_unregistrations_total", () => new Counter({
    name: "rpc_unregistrations_total",
    help: "Total RPC method unregistrations",
    labelNames: ["scope"] as const,
    registers: [register],
}));

export const rpcCallsCounter = getOrCreateMetric("rpc_calls_total", () => new Counter({
    name: "rpc_calls_total",
    help: "Total RPC calls by scope",
    labelNames: ["scope"] as const,
    registers: [register],
}));

export const rpcCallDurationHistogram = getOrCreateMetric("rpc_call_duration_seconds", () => new Histogram({
    name: "rpc_call_duration_seconds",
    help: "RPC call duration in seconds",
    labelNames: ["scope", "result"] as const,
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 120],
    registers: [register],
}));

export const rpcCallFailuresCounter = getOrCreateMetric("rpc_call_failures_total", () => new Counter({
    name: "rpc_call_failures_total",
    help: "Total RPC call failures by scope and reason",
    labelNames: ["scope", "reason"] as const,
    registers: [register],
}));

export const rpcTargetLookupFailuresCounter = getOrCreateMetric("rpc_target_lookup_failures_total", () => new Counter({
    name: "rpc_target_lookup_failures_total",
    help: "Total RPC target lookup failures by scope and result",
    labelNames: ["scope", "result"] as const,
    registers: [register],
}));

export const rpcTargetLookupDurationHistogram = getOrCreateMetric("rpc_target_lookup_duration_seconds", () => new Histogram({
    name: "rpc_target_lookup_duration_seconds",
    help: "RPC target lookup duration in seconds",
    labelNames: ["scope", "result"] as const,
    buckets: [0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
    registers: [register],
}));

export const rpcMethodNotAvailableCounter = getOrCreateMetric("rpc_method_not_available_total", () => new Counter({
    name: "rpc_method_not_available_total",
    help: "Total RPC calls rejected because the target method is unavailable",
    labelNames: ["scope"] as const,
    registers: [register],
}));

export const rpcSelfCallRejectionsCounter = getOrCreateMetric("rpc_self_call_rejections_total", () => new Counter({
    name: "rpc_self_call_rejections_total",
    help: "Total RPC calls rejected because the caller targeted itself",
    labelNames: ["scope"] as const,
    registers: [register],
}));

export const socketClusterFetchSocketsCounter = getOrCreateMetric("socket_cluster_fetch_sockets_total", () => new Counter({
    name: "socket_cluster_fetch_sockets_total",
    help: "Total cluster fetchSockets discovery attempts",
    registers: [register],
}));

export const socketClusterFetchSocketsDurationHistogram = getOrCreateMetric("socket_cluster_fetch_sockets_duration_seconds", () => new Histogram({
    name: "socket_cluster_fetch_sockets_duration_seconds",
    help: "Cluster fetchSockets discovery duration in seconds",
    labelNames: ["result"] as const,
    buckets: [0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
    registers: [register],
}));

export const socketClusterFetchSocketsFailuresCounter = getOrCreateMetric("socket_cluster_fetch_sockets_failures_total", () => new Counter({
    name: "socket_cluster_fetch_sockets_failures_total",
    help: "Total cluster fetchSockets discovery failures",
    labelNames: ["reason"] as const,
    registers: [register],
}));

const RPC_SCOPES: readonly RpcMethodScope[] = ["user", "session", "machine"];

function createScopeCounterMap(counter: typeof rpcCallsCounter): Readonly<Record<RpcMethodScope, ReturnType<typeof rpcCallsCounter.labels>>> {
    return {
        user: counter.labels("user"),
        session: counter.labels("session"),
        machine: counter.labels("machine"),
    };
}

const rpcRegistrationHandles = createScopeCounterMap(rpcRegistrationsCounter);
const rpcUnregistrationHandles = createScopeCounterMap(rpcUnregistrationsCounter);
const rpcCallsHandles = createScopeCounterMap(rpcCallsCounter);
const rpcMethodNotAvailableHandles = createScopeCounterMap(rpcMethodNotAvailableCounter);
const rpcSelfCallRejectionHandles = createScopeCounterMap(rpcSelfCallRejectionsCounter);

const rpcCallDurationHandles: Readonly<Record<RpcMethodScope, Readonly<Record<"ok" | "error", ReturnType<typeof rpcCallDurationHistogram.labels>>>>> = {
    user: { ok: rpcCallDurationHistogram.labels("user", "ok"), error: rpcCallDurationHistogram.labels("user", "error") },
    session: { ok: rpcCallDurationHistogram.labels("session", "ok"), error: rpcCallDurationHistogram.labels("session", "error") },
    machine: { ok: rpcCallDurationHistogram.labels("machine", "ok"), error: rpcCallDurationHistogram.labels("machine", "error") },
};

const rpcTargetLookupDurationHandles: Readonly<Record<RpcMethodScope, Readonly<Record<RpcLookupResult, ReturnType<typeof rpcTargetLookupDurationHistogram.labels>>>>> = {
    user: { resolved: rpcTargetLookupDurationHistogram.labels("user", "resolved"), miss: rpcTargetLookupDurationHistogram.labels("user", "miss") },
    session: { resolved: rpcTargetLookupDurationHistogram.labels("session", "resolved"), miss: rpcTargetLookupDurationHistogram.labels("session", "miss") },
    machine: { resolved: rpcTargetLookupDurationHistogram.labels("machine", "resolved"), miss: rpcTargetLookupDurationHistogram.labels("machine", "miss") },
};

const rpcTargetLookupFailureHandles: Readonly<Record<RpcMethodScope, Readonly<Record<RpcLookupResult, ReturnType<typeof rpcTargetLookupFailuresCounter.labels>>>>> = {
    user: { resolved: rpcTargetLookupFailuresCounter.labels("user", "resolved"), miss: rpcTargetLookupFailuresCounter.labels("user", "miss") },
    session: { resolved: rpcTargetLookupFailuresCounter.labels("session", "resolved"), miss: rpcTargetLookupFailuresCounter.labels("session", "miss") },
    machine: { resolved: rpcTargetLookupFailuresCounter.labels("machine", "resolved"), miss: rpcTargetLookupFailuresCounter.labels("machine", "miss") },
};

const rpcCallFailureHandles = new Map<string, ReturnType<typeof rpcCallFailuresCounter.labels>>();
const MAX_CACHED_RPC_FAILURE_HANDLES = RPC_SCOPES.length * 16;

const socketClusterFetchDurationHandles: Readonly<Record<"ok" | "error", ReturnType<typeof socketClusterFetchSocketsDurationHistogram.labels>>> = {
    ok: socketClusterFetchSocketsDurationHistogram.labels("ok"),
    error: socketClusterFetchSocketsDurationHistogram.labels("error"),
};

const socketClusterFetchFailureHandles: Readonly<Record<"timeout" | "transport" | "unknown", ReturnType<typeof socketClusterFetchSocketsFailuresCounter.labels>>> = {
    timeout: socketClusterFetchSocketsFailuresCounter.labels("timeout"),
    transport: socketClusterFetchSocketsFailuresCounter.labels("transport"),
    unknown: socketClusterFetchSocketsFailuresCounter.labels("unknown"),
};

export function recordRpcRegistration(method: string): void {
    rpcRegistrationHandles[classifyRpcMethodScope(method)].inc();
}

export function recordRpcUnregistration(method: string): void {
    rpcUnregistrationHandles[classifyRpcMethodScope(method)].inc();
}

export function observeRpcCall(params: Readonly<{
    method: string;
    durationMs: number;
    result: "ok" | "error";
}>): void {
    const scope = classifyRpcMethodScope(params.method);
    rpcCallsHandles[scope].inc();
    rpcCallDurationHandles[scope][params.result].observe(params.durationMs / 1000);
}

export function recordRpcCallFailure(method: string, reason: RpcFailureReason): void {
    const scope = classifyRpcMethodScope(method);
    const key = `${scope}\0${reason}`;
    let handle = rpcCallFailureHandles.get(key);
    if (handle === undefined) {
        handle = rpcCallFailuresCounter.labels(scope, reason);
        if (rpcCallFailureHandles.size < MAX_CACHED_RPC_FAILURE_HANDLES) {
            rpcCallFailureHandles.set(key, handle);
        }
    }
    handle.inc();
}

export function observeRpcTargetLookup(params: Readonly<{
    method: string;
    durationMs: number;
    result: RpcLookupResult;
}>): void {
    const scope = classifyRpcMethodScope(params.method);
    rpcTargetLookupDurationHandles[scope][params.result].observe(params.durationMs / 1000);
    if (params.result !== "resolved") {
        rpcTargetLookupFailureHandles[scope][params.result].inc();
    }
}

export function recordRpcMethodNotAvailable(method: string): void {
    rpcMethodNotAvailableHandles[classifyRpcMethodScope(method)].inc();
}

export function recordRpcSelfCallRejection(method: string): void {
    rpcSelfCallRejectionHandles[classifyRpcMethodScope(method)].inc();
}

export function recordSocketClusterFetchSockets(params: Readonly<{
    durationMs: number;
    result: "ok" | "error";
    reason?: "timeout" | "transport" | "unknown";
}>): void {
    socketClusterFetchSocketsCounter.inc();
    socketClusterFetchDurationHandles[params.result].observe(params.durationMs / 1000);
    if (params.result === "error") {
        socketClusterFetchFailureHandles[params.reason ?? "unknown"].inc();
    }
}
