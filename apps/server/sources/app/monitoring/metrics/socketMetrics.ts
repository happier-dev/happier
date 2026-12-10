import { Counter, Gauge, Histogram } from "prom-client";

import { getOrCreateMetric, register } from "./registry";

export type SocketConnectionType = "user-scoped" | "session-scoped" | "machine-scoped";
export type SocketTransportName = "polling" | "websocket" | "webtransport" | "unknown";
type SocketRole = "all" | "api" | "worker";
export type SocketAuthHandshakeStage =
    | "verify-token"
    | "login-eligibility"
    | "machine-lookup"
    | "machine-ownership"
    | "session-binding";
export type SocketConnectConvergencePhase = "start" | "complete" | "disconnect_before_ready";
export type SocketConnectConvergenceResult = "ready" | "disconnect_before_ready";
export type SocketAuthHandshakeExceptionClassification =
    | "prisma-p1001"
    | "prisma-p1008"
    | "prisma-p2024"
    | "prisma-p2028"
    | "prisma-p2037"
    | "prisma-engine-empty-response"
    | "prisma-unknown"
    | "unknown";

type TrackedSocketConnection = Readonly<{
    socketId: string;
    userId: string;
    clientType: SocketConnectionType;
    sessionId?: string;
    machineId?: string;
    transport: SocketTransportName;
    reconnectKey: string;
}>;

const legacyConnectionCounts: Record<SocketConnectionType, number> = {
    "user-scoped": 0,
    "session-scoped": 0,
    "machine-scoped": 0,
};

const activeConnectionsBySocketId = new Map<string, TrackedSocketConnection>();
const activeUsers = new Map<string, number>();
const activeSessions = new Map<string, number>();
const activeMachines = new Map<string, number>();
const activeTransportCounts = new Map<SocketTransportName, number>();
const recentDisconnectsByReconnectKey = new Map<string, number>();
// Min-heap of [disconnectedAtMs, reconnectKey] so pruning expired entries is O(k log N)
// for k expired entries instead of scanning all N unexpired entries on every connect,
// even when clock skew or test overrides supply out-of-order timestamps.
const recentDisconnectExpiryHeap: Array<readonly [number, string]> = [];
const recentDisconnectHeapIndexByKey = new Map<string, number>();

function setRecentDisconnectHeapEntry(index: number, entry: readonly [number, string]): void {
    recentDisconnectExpiryHeap[index] = entry;
    recentDisconnectHeapIndexByKey.set(entry[1], index);
}

function siftUpRecentDisconnectHeap(startIndex: number): void {
    let index = startIndex;
    const entry = recentDisconnectExpiryHeap[index]!;
    while (index > 0) {
        const parent = (index - 1) >> 1;
        const parentEntry = recentDisconnectExpiryHeap[parent]!;
        if (parentEntry[0] <= entry[0]) break;
        setRecentDisconnectHeapEntry(index, parentEntry);
        index = parent;
    }
    setRecentDisconnectHeapEntry(index, entry);
}

function siftDownRecentDisconnectHeap(startIndex: number): void {
    let index = startIndex;
    const length = recentDisconnectExpiryHeap.length;
    const entry = recentDisconnectExpiryHeap[index]!;
    while (true) {
        const left = (index << 1) + 1;
        const right = left + 1;
        let smallest = index;
        let smallestTs = entry[0];
        if (left < length && recentDisconnectExpiryHeap[left]![0] < smallestTs) {
            smallest = left;
            smallestTs = recentDisconnectExpiryHeap[left]![0];
        }
        if (right < length && recentDisconnectExpiryHeap[right]![0] < smallestTs) {
            smallest = right;
        }
        if (smallest === index) break;
        setRecentDisconnectHeapEntry(index, recentDisconnectExpiryHeap[smallest]!);
        index = smallest;
    }
    setRecentDisconnectHeapEntry(index, entry);
}

function upsertRecentDisconnectHeap(reconnectKey: string, nowMs: number): void {
    const existingIndex = recentDisconnectHeapIndexByKey.get(reconnectKey);
    const nextEntry: readonly [number, string] = [nowMs, reconnectKey];
    if (existingIndex === undefined) {
        const index = recentDisconnectExpiryHeap.length;
        recentDisconnectExpiryHeap.push(nextEntry);
        siftUpRecentDisconnectHeap(index);
        return;
    }
    const prevTs = recentDisconnectExpiryHeap[existingIndex]![0];
    setRecentDisconnectHeapEntry(existingIndex, nextEntry);
    if (nowMs < prevTs) {
        siftUpRecentDisconnectHeap(existingIndex);
    } else if (nowMs > prevTs) {
        siftDownRecentDisconnectHeap(existingIndex);
    }
}

function removeRecentDisconnectHeapKey(reconnectKey: string): void {
    const index = recentDisconnectHeapIndexByKey.get(reconnectKey);
    if (index === undefined) return;
    recentDisconnectHeapIndexByKey.delete(reconnectKey);
    const last = recentDisconnectExpiryHeap.pop();
    if (index < recentDisconnectExpiryHeap.length && last) {
        setRecentDisconnectHeapEntry(index, last);
        siftUpRecentDisconnectHeap(index);
        siftDownRecentDisconnectHeap(recentDisconnectHeapIndexByKey.get(last[1])!);
    }
}

function popRecentDisconnectHeap(): readonly [number, string] | undefined {
    const top = recentDisconnectExpiryHeap[0];
    if (!top) return undefined;
    removeRecentDisconnectHeapKey(top[1]);
    return top;
}

function recordRecentDisconnect(reconnectKey: string, nowMs: number, reconnectWindowMs: number): void {
    pruneExpiredRecentDisconnects(nowMs, reconnectWindowMs);
    recentDisconnectsByReconnectKey.set(reconnectKey, nowMs);
    upsertRecentDisconnectHeap(reconnectKey, nowMs);
}

function pruneExpiredRecentDisconnects(nowMs: number, reconnectWindowMs: number): void {
    while (recentDisconnectExpiryHeap.length > 0) {
        const head = recentDisconnectExpiryHeap[0]!;
        const [timestamp, key] = head;
        if (nowMs - timestamp <= reconnectWindowMs) break;
        popRecentDisconnectHeap();
        recentDisconnectsByReconnectKey.delete(key);
    }
}

export const websocketConnectionsGauge = getOrCreateMetric("websocket_connections_total", () => new Gauge({
    name: "websocket_connections_total",
    help: "Deprecated: number of active WebSocket connections by client type",
    labelNames: ["type"] as const,
    registers: [register],
}));

export const websocketConnectionsActiveGauge = getOrCreateMetric("websocket_connections_active", () => new Gauge({
    name: "websocket_connections_active",
    help: "Number of active WebSocket connections by process role and client type",
    labelNames: ["role", "type"] as const,
    registers: [register],
}));

export const websocketActiveEntitiesGauge = getOrCreateMetric("websocket_active_entities", () => new Gauge({
    name: "websocket_active_entities",
    help: "Number of unique active websocket entities tracked by this process",
    labelNames: ["role", "entity_type"] as const,
    registers: [register],
}));

export const websocketTransportConnectionsActiveGauge = getOrCreateMetric("websocket_transport_connections_active", () => new Gauge({
    name: "websocket_transport_connections_active",
    help: "Number of active websocket connections by process role and current transport",
    labelNames: ["role", "transport"] as const,
    registers: [register],
}));

export const websocketEventsCounter = getOrCreateMetric("websocket_events_total", () => new Counter({
    name: "websocket_events_total",
    help: "Total WebSocket events received by type",
    labelNames: ["event_type"] as const,
    registers: [register],
}));

export const socketMessageAckCounter = getOrCreateMetric("socket_message_ack_total", () => new Counter({
    name: "socket_message_ack_total",
    help: "Total socket message acknowledgements by result",
    labelNames: ["result", "error"] as const,
    registers: [register],
}));

export const socketAdapterModeInfo = getOrCreateMetric("socket_adapter_mode_info", () => new Gauge({
    name: "socket_adapter_mode_info",
    help: "Socket adapter mode currently configured for this process role",
    labelNames: ["adapter", "redis_enabled", "role"] as const,
    registers: [register],
}));

export const websocketAuthHandshakesCounter = getOrCreateMetric("websocket_auth_handshakes_total", () => new Counter({
    name: "websocket_auth_handshakes_total",
    help: "Total socket authentication handshake outcomes",
    labelNames: ["role", "client_type", "transport", "result", "failure"] as const,
    registers: [register],
}));

export const websocketAuthHandshakeDurationHistogram = getOrCreateMetric("websocket_auth_handshake_duration_seconds", () => new Histogram({
    name: "websocket_auth_handshake_duration_seconds",
    help: "Socket authentication handshake duration in seconds",
    labelNames: ["role", "client_type", "result", "failure"] as const,
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 5],
    registers: [register],
}));

export const websocketAuthHandshakeStageDurationHistogram = getOrCreateMetric("websocket_auth_handshake_stage_duration_seconds", () => new Histogram({
    name: "websocket_auth_handshake_stage_duration_seconds",
    help: "Socket authentication handshake stage duration in seconds",
    labelNames: ["role", "client_type", "transport", "stage", "result"] as const,
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 5],
    registers: [register],
}));

export const websocketAuthHandshakeExceptionsCounter = getOrCreateMetric("websocket_auth_handshake_exceptions_total", () => new Counter({
    name: "websocket_auth_handshake_exceptions_total",
    help: "Unexpected exceptions during socket authentication handshake by stage and classification",
    labelNames: ["role", "client_type", "transport", "stage", "classification"] as const,
    registers: [register],
}));

export const websocketConnectConvergenceCounter = getOrCreateMetric("websocket_connect_convergence_total", () => new Counter({
    name: "websocket_connect_convergence_total",
    help: "Total socket connect convergence lifecycle events observed by this process",
    labelNames: ["role", "client_type", "transport", "phase"] as const,
    registers: [register],
}));

export const websocketConnectConvergenceDurationHistogram = getOrCreateMetric("websocket_connect_convergence_duration_seconds", () => new Histogram({
    name: "websocket_connect_convergence_duration_seconds",
    help: "Socket connect convergence duration in seconds from connection callback entry to ready or pre-ready disconnect",
    labelNames: ["role", "client_type", "transport", "result"] as const,
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 5, 10, 30],
    registers: [register],
}));

export const websocketDisconnectsCounter = getOrCreateMetric("websocket_disconnects_total", () => new Counter({
    name: "websocket_disconnects_total",
    help: "Total socket disconnects by reason",
    labelNames: ["role", "client_type", "transport", "reason"] as const,
    registers: [register],
}));

export const websocketTransportUpgradeOutcomesCounter = getOrCreateMetric("websocket_transport_upgrade_outcomes_total", () => new Counter({
    name: "websocket_transport_upgrade_outcomes_total",
    help: "Total transport upgrade outcomes observed by this process",
    labelNames: ["role", "from_transport", "to_transport", "result"] as const,
    registers: [register],
}));

export const websocketReconnectionsCounter = getOrCreateMetric("websocket_reconnections_total", () => new Counter({
    name: "websocket_reconnections_total",
    help: "Total reconnects observed by this process within the configured reconnect window",
    labelNames: ["role", "client_type"] as const,
    registers: [register],
}));

function resolveSocketMetricsRole(env: NodeJS.ProcessEnv = process.env): SocketRole {
    const role = env.SERVER_ROLE?.trim();
    return role === "api" || role === "worker" ? role : "all";
}

function resolveSocketReconnectWindowMs(env: NodeJS.ProcessEnv = process.env): number {
    const raw = (env.HAPPIER_SOCKET_RECONNECT_WINDOW_MS ?? env.HAPPY_SOCKET_RECONNECT_WINDOW_MS ?? "").trim();
    if (!raw) {
        return 30_000;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 30_000;
}

function normalizeTransportName(transport: string | undefined): SocketTransportName {
    if (transport === "polling" || transport === "websocket" || transport === "webtransport") {
        return transport;
    }
    return "unknown";
}

const SOCKET_CONNECTION_TYPES: readonly SocketConnectionType[] = [
    "user-scoped",
    "session-scoped",
    "machine-scoped",
];

const SOCKET_TRANSPORT_NAMES: readonly SocketTransportName[] = [
    "polling",
    "websocket",
    "webtransport",
    "unknown",
];

const MAX_CACHED_SOCKET_METRIC_HANDLES = 512;

const legacyConnectionGaugeHandles: Readonly<Record<SocketConnectionType, ReturnType<typeof websocketConnectionsGauge.labels>>> = {
    "user-scoped": websocketConnectionsGauge.labels("user-scoped"),
    "session-scoped": websocketConnectionsGauge.labels("session-scoped"),
    "machine-scoped": websocketConnectionsGauge.labels("machine-scoped"),
};

type RoleGaugeBundle = Readonly<{
    activeByType: Readonly<Record<SocketConnectionType, ReturnType<typeof websocketConnectionsActiveGauge.labels>>>;
    activeUser: ReturnType<typeof websocketActiveEntitiesGauge.labels>;
    activeSession: ReturnType<typeof websocketActiveEntitiesGauge.labels>;
    activeMachine: ReturnType<typeof websocketActiveEntitiesGauge.labels>;
    activeByTransport: Readonly<Record<SocketTransportName, ReturnType<typeof websocketTransportConnectionsActiveGauge.labels>>>;
    reconnectionsByType: Readonly<Record<SocketConnectionType, ReturnType<typeof websocketReconnectionsCounter.labels>>>;
}>;

function createRoleGaugeBundle(role: SocketRole): RoleGaugeBundle {
    return {
        activeByType: {
            "user-scoped": websocketConnectionsActiveGauge.labels(role, "user-scoped"),
            "session-scoped": websocketConnectionsActiveGauge.labels(role, "session-scoped"),
            "machine-scoped": websocketConnectionsActiveGauge.labels(role, "machine-scoped"),
        },
        activeUser: websocketActiveEntitiesGauge.labels(role, "user"),
        activeSession: websocketActiveEntitiesGauge.labels(role, "session"),
        activeMachine: websocketActiveEntitiesGauge.labels(role, "machine"),
        activeByTransport: {
            polling: websocketTransportConnectionsActiveGauge.labels(role, "polling"),
            websocket: websocketTransportConnectionsActiveGauge.labels(role, "websocket"),
            webtransport: websocketTransportConnectionsActiveGauge.labels(role, "webtransport"),
            unknown: websocketTransportConnectionsActiveGauge.labels(role, "unknown"),
        },
        reconnectionsByType: {
            "user-scoped": websocketReconnectionsCounter.labels(role, "user-scoped"),
            "session-scoped": websocketReconnectionsCounter.labels(role, "session-scoped"),
            "machine-scoped": websocketReconnectionsCounter.labels(role, "machine-scoped"),
        },
    };
}

const roleGaugeBundles: Readonly<Record<SocketRole, RoleGaugeBundle>> = {
    all: createRoleGaugeBundle("all"),
    api: createRoleGaugeBundle("api"),
    worker: createRoleGaugeBundle("worker"),
};

const transportUpgradeHandles = new Map<string, ReturnType<typeof websocketTransportUpgradeOutcomesCounter.labels>>();
const authHandshakeCounterHandles = new Map<string, ReturnType<typeof websocketAuthHandshakesCounter.labels>>();
const authHandshakeDurationHandles = new Map<string, ReturnType<typeof websocketAuthHandshakeDurationHistogram.labels>>();
const authHandshakeStageDurationHandles = new Map<string, ReturnType<typeof websocketAuthHandshakeStageDurationHistogram.labels>>();
const authHandshakeExceptionHandles = new Map<string, ReturnType<typeof websocketAuthHandshakeExceptionsCounter.labels>>();
const connectConvergenceCounterHandles = new Map<string, ReturnType<typeof websocketConnectConvergenceCounter.labels>>();
const connectConvergenceDurationHandles = new Map<string, ReturnType<typeof websocketConnectConvergenceDurationHistogram.labels>>();
const disconnectCounterHandles = new Map<string, ReturnType<typeof websocketDisconnectsCounter.labels>>();

function getCachedHandle<T>(cache: Map<string, T>, key: string, create: () => T): T {
    let handle = cache.get(key);
    if (handle === undefined) {
        handle = create();
        if (cache.size < MAX_CACHED_SOCKET_METRIC_HANDLES) {
            cache.set(key, handle);
        }
    }
    return handle;
}

function buildReconnectKey(params: Readonly<{
    userId: string;
    clientType: SocketConnectionType;
    sessionId?: string;
    machineId?: string;
}>): string {
    return `${params.userId}:${params.clientType}:${params.sessionId ?? ""}:${params.machineId ?? ""}`;
}

function bumpRefCount(store: Map<string, number>, key: string | undefined): void {
    if (!key) return;
    store.set(key, (store.get(key) ?? 0) + 1);
}

function decrementRefCount(store: Map<string, number>, key: string | undefined): void {
    if (!key) return;
    const next = Math.max(0, (store.get(key) ?? 0) - 1);
    if (next === 0) {
        store.delete(key);
        return;
    }
    store.set(key, next);
}

function adjustTransportCount(transport: SocketTransportName, delta: 1 | -1): void {
    const next = Math.max(0, (activeTransportCounts.get(transport) ?? 0) + delta);
    if (next === 0) {
        activeTransportCounts.delete(transport);
        return;
    }
    activeTransportCounts.set(transport, next);
}

function refreshConnectionGauges(): void {
    const bundle = roleGaugeBundles[resolveSocketMetricsRole()];
    for (let i = 0; i < SOCKET_CONNECTION_TYPES.length; i += 1) {
        const type = SOCKET_CONNECTION_TYPES[i]!;
        const count = legacyConnectionCounts[type];
        legacyConnectionGaugeHandles[type].set(count);
        bundle.activeByType[type].set(count);
    }

    bundle.activeUser.set(activeUsers.size);
    bundle.activeSession.set(activeSessions.size);
    bundle.activeMachine.set(activeMachines.size);

    for (let i = 0; i < SOCKET_TRANSPORT_NAMES.length; i += 1) {
        const transport = SOCKET_TRANSPORT_NAMES[i]!;
        bundle.activeByTransport[transport].set(activeTransportCounts.get(transport) ?? 0);
    }
}

export function incrementWebSocketConnection(type: SocketConnectionType): void {
    legacyConnectionCounts[type] += 1;
    refreshConnectionGauges();
}

export function decrementWebSocketConnection(type: SocketConnectionType): void {
    legacyConnectionCounts[type] = Math.max(0, legacyConnectionCounts[type] - 1);
    refreshConnectionGauges();
}

export function trackWebSocketConnection(params: Readonly<{
    socketId: string;
    userId: string;
    clientType: SocketConnectionType;
    sessionId?: string;
    machineId?: string;
    transport?: string;
    reconnectWindowMs?: number;
    nowMs?: number;
}>): void {
    const reconnectKey = buildReconnectKey(params);
    const nowMs = params.nowMs ?? Date.now();
    const reconnectWindowMs = params.reconnectWindowMs ?? resolveSocketReconnectWindowMs();
    const transport = normalizeTransportName(params.transport);

    pruneExpiredRecentDisconnects(nowMs, reconnectWindowMs);

    const disconnectedAtMs = recentDisconnectsByReconnectKey.get(reconnectKey);
    if (typeof disconnectedAtMs === "number" && nowMs - disconnectedAtMs <= reconnectWindowMs) {
        roleGaugeBundles[resolveSocketMetricsRole()].reconnectionsByType[params.clientType].inc();
        recentDisconnectsByReconnectKey.delete(reconnectKey);
        removeRecentDisconnectHeapKey(reconnectKey);
    }

    activeConnectionsBySocketId.set(params.socketId, {
        socketId: params.socketId,
        userId: params.userId,
        clientType: params.clientType,
        sessionId: params.sessionId,
        machineId: params.machineId,
        transport,
        reconnectKey,
    });

    legacyConnectionCounts[params.clientType] += 1;
    adjustTransportCount(transport, 1);
    bumpRefCount(activeUsers, params.userId);
    bumpRefCount(activeSessions, params.sessionId);
    bumpRefCount(activeMachines, params.machineId);
    refreshConnectionGauges();
}

export function recordSocketTransportUpgradeOutcome(params: Readonly<{
    socketId: string;
    fromTransport: string;
    toTransport?: string;
    result: "success" | "abandoned";
}>): void {
    const role = resolveSocketMetricsRole();
    const fromTransport = normalizeTransportName(params.fromTransport);
    const toTransport = normalizeTransportName(params.toTransport);
    getCachedHandle(
        transportUpgradeHandles,
        `${role}\0${fromTransport}\0${toTransport}\0${params.result}`,
        () => websocketTransportUpgradeOutcomesCounter.labels(role, fromTransport, toTransport, params.result),
    ).inc();

    if (params.result !== "success") {
        return;
    }

    const tracked = activeConnectionsBySocketId.get(params.socketId);
    if (!tracked) {
        return;
    }

    if (tracked.transport !== fromTransport) {
        return;
    }

    adjustTransportCount(fromTransport, -1);
    adjustTransportCount(toTransport, 1);
    activeConnectionsBySocketId.set(params.socketId, {
        ...tracked,
        transport: toTransport,
    });
    refreshConnectionGauges();
}

export function recordSocketAuthHandshake(params: Readonly<{
    clientType: SocketConnectionType;
    transport?: string;
    durationMs: number;
    result: "ok" | "error";
    failure?: string;
}>): void {
    const role = resolveSocketMetricsRole();
    const failure = params.failure ?? "none";
    const transport = normalizeTransportName(params.transport);
    getCachedHandle(
        authHandshakeCounterHandles,
        `${role}\0${params.clientType}\0${transport}\0${params.result}\0${failure}`,
        () => websocketAuthHandshakesCounter.labels(role, params.clientType, transport, params.result, failure),
    ).inc();
    getCachedHandle(
        authHandshakeDurationHandles,
        `${role}\0${params.clientType}\0${params.result}\0${failure}`,
        () => websocketAuthHandshakeDurationHistogram.labels(role, params.clientType, params.result, failure),
    ).observe(params.durationMs > 0 ? params.durationMs / 1000 : 0);
}

export function recordSocketAuthHandshakeException(params: Readonly<{
    clientType: SocketConnectionType;
    transport?: string;
    stage: SocketAuthHandshakeStage;
    classification: SocketAuthHandshakeExceptionClassification;
}>): void {
    const role = resolveSocketMetricsRole();
    const transport = normalizeTransportName(params.transport);
    getCachedHandle(
        authHandshakeExceptionHandles,
        `${role}\0${params.clientType}\0${transport}\0${params.stage}\0${params.classification}`,
        () => websocketAuthHandshakeExceptionsCounter.labels(
            role,
            params.clientType,
            transport,
            params.stage,
            params.classification,
        ),
    ).inc();
}

export function recordSocketConnectConvergencePhase(params: Readonly<{
    clientType: SocketConnectionType;
    transport?: string;
    phase: SocketConnectConvergencePhase;
}>): void {
    const role = resolveSocketMetricsRole();
    const transport = normalizeTransportName(params.transport);
    getCachedHandle(
        connectConvergenceCounterHandles,
        `${role}\0${params.clientType}\0${transport}\0${params.phase}`,
        () => websocketConnectConvergenceCounter.labels(role, params.clientType, transport, params.phase),
    ).inc();
}

export function recordSocketConnectConvergenceDuration(params: Readonly<{
    clientType: SocketConnectionType;
    transport?: string;
    result: SocketConnectConvergenceResult;
    durationMs: number;
}>): void {
    const role = resolveSocketMetricsRole();
    const transport = normalizeTransportName(params.transport);
    getCachedHandle(
        connectConvergenceDurationHandles,
        `${role}\0${params.clientType}\0${transport}\0${params.result}`,
        () => websocketConnectConvergenceDurationHistogram.labels(role, params.clientType, transport, params.result),
    ).observe(params.durationMs > 0 ? params.durationMs / 1000 : 0);
}

export function recordSocketAuthHandshakeStageDuration(params: Readonly<{
    clientType: SocketConnectionType;
    transport?: string;
    stage: SocketAuthHandshakeStage;
    durationMs: number;
    result: "ok" | "error";
}>): void {
    const role = resolveSocketMetricsRole();
    const transport = normalizeTransportName(params.transport);
    getCachedHandle(
        authHandshakeStageDurationHandles,
        `${role}\0${params.clientType}\0${transport}\0${params.stage}\0${params.result}`,
        () => websocketAuthHandshakeStageDurationHistogram.labels(
            role,
            params.clientType,
            transport,
            params.stage,
            params.result,
        ),
    ).observe(params.durationMs > 0 ? params.durationMs / 1000 : 0);
}

export function recordSocketDisconnect(params: Readonly<{
    clientType: SocketConnectionType;
    transport?: string;
    reason: string;
}>): void {
    const role = resolveSocketMetricsRole();
    const transport = normalizeTransportName(params.transport);
    const reason = params.reason || "unknown";
    getCachedHandle(
        disconnectCounterHandles,
        `${role}\0${params.clientType}\0${transport}\0${reason}`,
        () => websocketDisconnectsCounter.labels(role, params.clientType, transport, reason),
    ).inc();
}

export function untrackWebSocketConnection(params: Readonly<{
    socketId: string;
    reason?: string;
    reconnectWindowMs?: number;
    nowMs?: number;
}>): void {
    const tracked = activeConnectionsBySocketId.get(params.socketId);
    if (!tracked) {
        return;
    }

    activeConnectionsBySocketId.delete(params.socketId);
    legacyConnectionCounts[tracked.clientType] = Math.max(0, legacyConnectionCounts[tracked.clientType] - 1);
    adjustTransportCount(tracked.transport, -1);
    decrementRefCount(activeUsers, tracked.userId);
    decrementRefCount(activeSessions, tracked.sessionId);
    decrementRefCount(activeMachines, tracked.machineId);
    recordRecentDisconnect(
        tracked.reconnectKey,
        params.nowMs ?? Date.now(),
        params.reconnectWindowMs ?? resolveSocketReconnectWindowMs(),
    );

    if (tracked.transport === "polling") {
        recordSocketTransportUpgradeOutcome({
            socketId: params.socketId,
            fromTransport: "polling",
            toTransport: "polling",
            result: "abandoned",
        });
    }

    if (params.reason) {
        recordSocketDisconnect({
            clientType: tracked.clientType,
            transport: tracked.transport,
            reason: params.reason,
        });
    }

    refreshConnectionGauges();
}

export function setSocketAdapterModeInfo(params: Readonly<{
    adapter: string;
    redisEnabled: boolean;
    role: SocketRole;
}>): void {
    socketAdapterModeInfo.set(
        {
            adapter: params.adapter,
            redis_enabled: params.redisEnabled ? "true" : "false",
            role: params.role,
        },
        1,
    );
}
