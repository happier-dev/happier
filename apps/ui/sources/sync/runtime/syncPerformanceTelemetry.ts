type AppPerformancePhase = 'js-start' | 'splash-hidden' | 'rows-committed' | 'session-content-painted'
    | 'socket-connected' | 'sync-live' | 'app-background' | 'app-active'
    | 'session-follow-coverage-miss' | 'session-follow-full-walk';

export type SyncPerformanceTelemetryFields = Readonly<Record<string, unknown>>;

export type SyncPerformanceTelemetryFieldStat = Readonly<{
    sum: number;
    min: number;
    max: number;
    last: number;
}>;

export type SyncPerformanceTelemetryDurationBuckets = Readonly<Record<string, number>>;

export type SyncPerformanceTelemetryEvent = Readonly<{
    name: string;
    count: number;
    totalMs: number;
    minMs: number;
    maxMs: number;
    p50Ms: number;
    p90Ms: number;
    p99Ms: number;
    slowCount: number;
    durationBuckets: SyncPerformanceTelemetryDurationBuckets;
    fields: Readonly<Record<string, number>>;
    fieldStats: Readonly<Record<string, SyncPerformanceTelemetryFieldStat>>;
}>;

export type SyncPerformanceTelemetrySummary = Readonly<{
    events: SyncPerformanceTelemetryEvent[];
}>;

export type SyncPerformanceScopedRpcSetupPhase = 'retirement-wait' | 'retired' | 'acquire' | 'reachability-start' | 'reachability-ready' | 'connect' | 'connected';

/** Private transport joins are consumed by the recorder, never projected into saved phase records. */
export type SyncPerformanceScopedRpcSetup = Readonly<{
    phase: SyncPerformanceScopedRpcSetupPhase;
    connectionId: number;
    atMs: number;
    origin: string;
    engineId?: string;
}>;

export type SyncPerformanceStoreNotification = Readonly<{
    atMs: number;
    changedKeys: readonly string[];
}>;

function diagnosticsEnabled(): boolean {
    return (globalThis as unknown as { __HAPPIER_PERF_DIAGNOSTICS__?: unknown }).__HAPPIER_PERF_DIAGNOSTICS__ === true;
}

type SyncPerformanceTelemetryOptions = Readonly<{
    enabled?: boolean;
    slowThresholdMs?: number;
    flushIntervalMs?: number;
    now?: () => number;
    emitSummary?: (summary: SyncPerformanceTelemetrySummary) => void;
}>;

type SyncPerformanceTelemetryGlobalLifecycleHooks = Readonly<{
    telemetry?: SyncPerformanceTelemetry;
    beforeCollect?: () => void;
    reset?: () => void;
}>;

type SyncPerformanceTelemetryGlobalConfigureOptions = Readonly<{
    enabled?: boolean;
    flushIntervalMs?: number;
    slowThresholdMs?: number;
}>;

type RegisteredSyncPerformanceTelemetryLifecycleHook = Readonly<{
    telemetry: SyncPerformanceTelemetry;
    hook: () => void;
}>;

type MutableTelemetryFieldStat = {
    sum: number;
    min: number;
    max: number;
    last: number;
};

type MutableTelemetryEvent = {
    name: string;
    count: number;
    totalMs: number;
    minMs: number;
    maxMs: number;
    slowCount: number;
    durationBuckets: Record<string, number>;
    fields: Record<string, number>;
    fieldStats: Record<string, MutableTelemetryFieldStat>;
};

const DEFAULT_SLOW_THRESHOLD_MS = 50;
const DEFAULT_FLUSH_INTERVAL_MS = 30_000;
const DURATION_BUCKETS_MS = [1, 4, 16, 64, 256, 1024, 4096, 16384] as const;
const DURATION_BUCKET_OVERFLOW = 'inf';
const globalBeforeCollectHooks = new Set<RegisteredSyncPerformanceTelemetryLifecycleHook>();
const globalResetHooks = new Set<RegisteredSyncPerformanceTelemetryLifecycleHook>();
const telemetryInstancesCollectingHooks = new Set<SyncPerformanceTelemetry>();

function defaultNow(): number {
    const perf = (globalThis as unknown as { performance?: { now?: () => number } }).performance;
    if (typeof perf?.now === 'function') {
        return perf.now();
    }
    return Date.now();
}

function readDevFlag(): boolean {
    return typeof __DEV__ !== 'undefined' && __DEV__ === true;
}

function resolveCaptureEnabled(enabled: boolean | undefined): boolean {
    // The CDP QA harness sets this before loading the app. Explicit timing runs
    // must override even export-time tuning without exposing production configure().
    const mode = (globalThis as unknown as { __HAPPIER_PERF_CAPTURE_MODE__?: unknown }).__HAPPIER_PERF_CAPTURE_MODE__;
    if (mode === 'timing') return false;
    if (mode === 'counts') return true;
    return enabled === true;
}

function normalizePositiveNumber(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.trunc(value)
        : fallback;
}

function getDurationBucketKey(durationMs: number): string {
    for (const bucketMs of DURATION_BUCKETS_MS) {
        if (durationMs <= bucketMs) {
            return String(bucketMs);
        }
    }
    return DURATION_BUCKET_OVERFLOW;
}

function readDurationBucketValue(bucketKey: string, fallbackMaxMs: number): number {
    if (bucketKey === DURATION_BUCKET_OVERFLOW) {
        return fallbackMaxMs;
    }
    const value = Number(bucketKey);
    return Number.isFinite(value) ? value : fallbackMaxMs;
}

function sanitizeScenarioName(name: string): string {
    const sanitized = name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80)
        .replace(/-+$/g, '');
    return sanitized.length > 0 ? sanitized : 'unnamed';
}

function sortedDurationBucketKeys(durationBuckets: SyncPerformanceTelemetryDurationBuckets): string[] {
    return Object.keys(durationBuckets).sort((left, right) => {
        if (left === DURATION_BUCKET_OVERFLOW) return 1;
        if (right === DURATION_BUCKET_OVERFLOW) return -1;
        return Number(left) - Number(right);
    });
}

function approximatePercentileFromBuckets(
    durationBuckets: SyncPerformanceTelemetryDurationBuckets,
    percentile: number,
    maxMs: number,
): number {
    const total = Object.values(durationBuckets).reduce((sum, count) => sum + count, 0);
    if (total <= 0) return 0;
    const target = Math.max(1, Math.ceil((total * percentile) / 100));
    let seen = 0;
    for (const bucketKey of sortedDurationBucketKeys(durationBuckets)) {
        seen += durationBuckets[bucketKey] ?? 0;
        if (seen >= target) {
            return readDurationBucketValue(bucketKey, maxMs);
        }
    }
    return maxMs;
}

export class SyncPerformanceTelemetry {
    private enabled: boolean;
    private slowThresholdMs: number;
    private flushIntervalMs: number;
    private lastFlushAtMs: number;
    private readonly now: () => number;
    private emitSummary: ((summary: SyncPerformanceTelemetrySummary) => void) | null;
    private readonly events = new Map<string, MutableTelemetryEvent>();
    private flushTimer: ReturnType<typeof setTimeout> | null = null;
    private appJsStartMs: number | null = null;
    private readonly observedStartupPhases = new Set<AppPerformancePhase>();
    private storageObserved = false;
    private readonly storeNotificationListeners = new Set<(event: SyncPerformanceStoreNotification) => void>();
    private readonly storageObservationDemandListeners = new Set<(active: boolean) => void>();
    private scopedRpcSetupObserved = false;
    private readonly scopedRpcSetupListeners = new Set<(event: SyncPerformanceScopedRpcSetup) => void>();
    private readonly scopedRpcConnections = new WeakMap<object, number>();
    private nextScopedRpcConnectionId = 0;

    constructor(options?: SyncPerformanceTelemetryOptions) {
        this.enabled = resolveCaptureEnabled(options?.enabled);
        this.slowThresholdMs = normalizePositiveNumber(options?.slowThresholdMs, DEFAULT_SLOW_THRESHOLD_MS);
        this.flushIntervalMs = normalizePositiveNumber(options?.flushIntervalMs, DEFAULT_FLUSH_INTERVAL_MS);
        this.now = options?.now ?? defaultNow;
        this.emitSummary = options?.emitSummary ?? null;
        this.lastFlushAtMs = this.now();
    }

    configure(options: SyncPerformanceTelemetryOptions): void {
        const wasDemanded = this.hasStorageObservationDemand();
        this.clearFlushTimer();
        this.enabled = resolveCaptureEnabled(options.enabled);
        this.slowThresholdMs = normalizePositiveNumber(options.slowThresholdMs, this.slowThresholdMs);
        this.flushIntervalMs = normalizePositiveNumber(options.flushIntervalMs, this.flushIntervalMs);
        this.emitSummary = options.emitSummary ?? this.emitSummary;
        this.lastFlushAtMs = this.now();
        if (!this.enabled) {
            this.reset();
        } else if (this.appJsStartMs !== null) {
            this.recordAppPhase('js-start', this.appJsStartMs);
        }
        const isDemanded = this.hasStorageObservationDemand();
        if (wasDemanded !== isDemanded) {
            this.emitStorageObservationDemand(isDemanded);
        }
    }

    captureAppJsStart(): void {
        this.appJsStartMs ??= this.now();
        this.recordAppPhase('js-start', this.appJsStartMs);
    }

    recordAppPhase(phase: AppPerformancePhase, atMs?: number): void {
        if (!this.enabled) return;
        const sampleHeap = phase === 'splash-hidden' || phase === 'rows-committed' || phase === 'session-content-painted';
        if (phase === 'js-start' || phase === 'splash-hidden' || phase === 'rows-committed') {
            if (this.observedStartupPhases.has(phase)) return;
            this.observedStartupPhases.add(phase);
        }
        const fields: Record<string, number> = { atMs: atMs ?? this.now() };
        if (sampleHeap) {
            const { HermesInternal } = globalThis as typeof globalThis & {
                HermesInternal?: { getInstrumentedStats?: () => Record<string, unknown> };
            };
            try {
                const stats = HermesInternal?.getInstrumentedStats?.();
                for (const [field, value] of [
                    ['hermesAllocatedBytes', stats?.js_allocatedBytes],
                    ['hermesHeapSizeBytes', stats?.js_heapSize],
                ] as const) {
                    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) fields[field] = value;
                }
            } catch {
                fields.hermesHeapSampleFailed = 1;
            }
        }
        this.count(`ui.app.phase.${phase}`, fields);
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    registerScopedRpcSetupSource(): void {
        this.scopedRpcSetupObserved = true;
    }

    scopedRpcSetupAvailable(): boolean {
        return this.scopedRpcSetupObserved;
    }

    subscribeScopedRpcSetup(listener: (event: SyncPerformanceScopedRpcSetup) => void): () => void {
        if (!diagnosticsEnabled()) return () => {};
        this.scopedRpcSetupListeners.add(listener);
        return () => { this.scopedRpcSetupListeners.delete(listener); };
    }

    recordScopedRpcSetup(phase: SyncPerformanceScopedRpcSetupPhase, socket: object, serverUrl: string): void {
        if (this.scopedRpcSetupListeners.size === 0 || !diagnosticsEnabled()) return;
        let origin: string;
        try { origin = new URL(serverUrl).origin; } catch { return; }
        let connectionId = this.scopedRpcConnections.get(socket);
        if (connectionId === undefined) {
            connectionId = ++this.nextScopedRpcConnectionId;
            this.scopedRpcConnections.set(socket, connectionId);
        }
        // This diagnostic boundary observes Socket.IO without extending the
        // RPC adapter's port or requiring Engine internals from boundary stubs.
        const manager: unknown = Reflect.get(socket, 'io');
        const engine: unknown = manager && typeof manager === 'object' ? Reflect.get(manager, 'engine') : undefined;
        const engineId: unknown = engine && typeof engine === 'object' ? Reflect.get(engine, 'id') : undefined;
        const event: SyncPerformanceScopedRpcSetup = { phase, connectionId, atMs: this.now(), origin,
            ...(typeof engineId === 'string' && engineId ? { engineId } : {}) };
        for (const listener of this.scopedRpcSetupListeners) listener(event);
    }

    registerStorageNotificationSource(): void {
        this.storageObserved = true;
    }

    storeNotificationsAvailable(): boolean {
        return this.storageObserved;
    }

    subscribeStorageObservationDemand(listener: (active: boolean) => void): () => void {
        this.storageObservationDemandListeners.add(listener);
        listener(this.hasStorageObservationDemand());
        return () => {
            this.storageObservationDemandListeners.delete(listener);
        };
    }

    private hasStorageObservationDemand(): boolean {
        return this.enabled || this.storeNotificationListeners.size > 0;
    }

    private emitStorageObservationDemand(active: boolean): void {
        for (const listener of this.storageObservationDemandListeners) {
            listener(active);
        }
    }

    subscribeStoreNotifications(listener: (event: SyncPerformanceStoreNotification) => void): () => void {
        if (!diagnosticsEnabled()) return () => {};
        const wasDemanded = this.hasStorageObservationDemand();
        this.storeNotificationListeners.add(listener);
        const isDemanded = this.hasStorageObservationDemand();
        if (wasDemanded !== isDemanded) {
            this.emitStorageObservationDemand(isDemanded);
        }
        return () => {
            const before = this.hasStorageObservationDemand();
            this.storeNotificationListeners.delete(listener);
            const after = this.hasStorageObservationDemand();
            if (before !== after) {
                this.emitStorageObservationDemand(after);
            }
        };
    }

    recordStoreNotification<T>(state: T, previous: T): void {
        if (this.storeNotificationListeners.size === 0 || !diagnosticsEnabled()) return;
        if (typeof state !== 'object' || state === null || typeof previous !== 'object' || previous === null) return;
        const nextFields = state as Readonly<Record<string, unknown>>;
        const previousFields = previous as Readonly<Record<string, unknown>>;
        const changedKeys = Array.from(new Set([...Object.keys(previousFields), ...Object.keys(nextFields)]))
            .filter(key => !Object.is(previousFields[key], nextFields[key]));
        const event = { atMs: this.now(), changedKeys };
        for (const listener of this.storeNotificationListeners) listener(event);
    }

    measure<T>(name: string, fields: SyncPerformanceTelemetryFields | undefined, fn: () => T): T {
        if (!this.enabled) {
            return fn();
        }
        const startedAt = this.now();
        try {
            return fn();
        } finally {
            this.recordDuration(name, this.now() - startedAt, fields);
        }
    }

    async measureAsync<T>(name: string, fields: SyncPerformanceTelemetryFields | undefined, fn: () => Promise<T>): Promise<T> {
        if (!this.enabled) {
            return fn();
        }
        const startedAt = this.now();
        try {
            return await fn();
        } finally {
            this.recordDuration(name, this.now() - startedAt, fields);
        }
    }

    count(name: string, fields?: SyncPerformanceTelemetryFields): void {
        if (!this.enabled) return;
        this.recordDuration(name, 0, fields);
    }

    countLazy(name: string, fields: () => SyncPerformanceTelemetryFields | undefined): void {
        if (!this.enabled) return;
        this.recordDuration(name, 0, fields());
    }

    recordDuration(name: string, durationMs: number, fields?: SyncPerformanceTelemetryFields): void {
        if (!this.enabled) return;
        const trimmedName = name.length > 0
            && name.charCodeAt(0) > 32
            && name.charCodeAt(name.length - 1) > 32
            ? name
            : name.trim();
        if (!trimmedName) return;
        const safeDuration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
        const existing = this.events.get(trimmedName);
        const event = existing ?? {
            name: trimmedName,
            count: 0,
            totalMs: 0,
            minMs: safeDuration,
            maxMs: safeDuration,
            slowCount: 0,
            durationBuckets: {},
            fields: {},
            fieldStats: {},
        };

        event.count += 1;
        event.totalMs += safeDuration;
        if (safeDuration < event.minMs) event.minMs = safeDuration;
        if (safeDuration > event.maxMs) event.maxMs = safeDuration;
        if (safeDuration >= this.slowThresholdMs) {
            event.slowCount += 1;
        }
        const durationBucketKey = getDurationBucketKey(safeDuration);
        event.durationBuckets[durationBucketKey] = (event.durationBuckets[durationBucketKey] ?? 0) + 1;
        if (fields) {
            for (const field in fields) {
                if (!Object.hasOwn(fields, field)) continue;
                const value = fields[field];
                if (typeof value !== 'number' || !Number.isFinite(value)) continue;
                event.fields[field] = (event.fields[field] ?? 0) + value;
                const existingStat = event.fieldStats[field];
                if (existingStat) {
                    existingStat.sum += value;
                    if (value < existingStat.min) existingStat.min = value;
                    if (value > existingStat.max) existingStat.max = value;
                    existingStat.last = value;
                } else {
                    event.fieldStats[field] = {
                        sum: value,
                        min: value,
                        max: value,
                        last: value,
                    };
                }
            }
        }
        if (!existing) {
            this.events.set(trimmedName, event);
        }
        if (!telemetryInstancesCollectingHooks.has(this)) {
            this.flushIfDue();
            this.scheduleFlushIfNeeded();
        }
    }

    snapshot(): SyncPerformanceTelemetrySummary {
        runGlobalBeforeCollectHooks(this);
        return this.createSnapshot();
    }

    private createSnapshot(): SyncPerformanceTelemetrySummary {
        return {
            events: Array.from(this.events.values()).map((event) => ({
                name: event.name,
                count: event.count,
                totalMs: event.totalMs,
                minMs: event.minMs,
                maxMs: event.maxMs,
                p50Ms: approximatePercentileFromBuckets(event.durationBuckets, 50, event.maxMs),
                p90Ms: approximatePercentileFromBuckets(event.durationBuckets, 90, event.maxMs),
                p99Ms: approximatePercentileFromBuckets(event.durationBuckets, 99, event.maxMs),
                slowCount: event.slowCount,
                durationBuckets: { ...event.durationBuckets },
                fields: { ...event.fields },
                fieldStats: Object.fromEntries(
                    Object.entries(event.fieldStats).map(([field, stats]) => [field, { ...stats }]),
                ),
            })),
        };
    }

    flushSummary(): SyncPerformanceTelemetrySummary | null {
        this.clearFlushTimer();
        runGlobalBeforeCollectHooks(this);
        if (this.events.size === 0) return null;
        const summary = this.createSnapshot();
        this.reset();
        this.lastFlushAtMs = this.now();
        return summary;
    }

    reset(): void {
        this.clearFlushTimer();
        this.events.clear();
        runGlobalResetHooks(this);
    }

    private clearFlushTimer(): void {
        if (!this.flushTimer) return;
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
    }

    private scheduleFlushIfNeeded(): void {
        if (!this.emitSummary || this.flushTimer || this.events.size === 0) return;
        const elapsedMs = Math.max(0, this.now() - this.lastFlushAtMs);
        const delayMs = Math.max(0, this.flushIntervalMs - elapsedMs);
        this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            const summary = this.flushSummary();
            if (summary) {
                this.emitSummary?.(summary);
            }
        }, delayMs);
    }

    private flushIfDue(): void {
        if (!this.emitSummary) return;
        if (this.now() - this.lastFlushAtMs < this.flushIntervalMs) return;
        const summary = this.flushSummary();
        if (summary) {
            this.emitSummary(summary);
        }
    }
}

export function createSyncPerformanceTelemetry(options?: SyncPerformanceTelemetryOptions): SyncPerformanceTelemetry {
    return new SyncPerformanceTelemetry(options);
}

export const syncPerformanceTelemetry = createSyncPerformanceTelemetry();

function runGlobalBeforeCollectHooks(telemetry: SyncPerformanceTelemetry): void {
    if (telemetryInstancesCollectingHooks.has(telemetry)) return;
    telemetryInstancesCollectingHooks.add(telemetry);
    try {
        for (const entry of Array.from(globalBeforeCollectHooks)) {
            if (entry.telemetry === telemetry) {
                entry.hook();
            }
        }
    } finally {
        telemetryInstancesCollectingHooks.delete(telemetry);
    }
}

function runGlobalResetHooks(telemetry: SyncPerformanceTelemetry): void {
    for (const entry of Array.from(globalResetHooks)) {
        if (entry.telemetry === telemetry) {
            entry.hook();
        }
    }
}

export function registerSyncPerformanceTelemetryGlobalLifecycleHooks(
    hooks: SyncPerformanceTelemetryGlobalLifecycleHooks,
): () => void {
    const telemetry = hooks.telemetry ?? syncPerformanceTelemetry;
    const beforeCollectEntry = hooks.beforeCollect
        ? { telemetry, hook: hooks.beforeCollect }
        : null;
    const resetEntry = hooks.reset
        ? { telemetry, hook: hooks.reset }
        : null;
    if (beforeCollectEntry) {
        globalBeforeCollectHooks.add(beforeCollectEntry);
    }
    if (resetEntry) {
        globalResetHooks.add(resetEntry);
    }
    return () => {
        if (beforeCollectEntry) {
            globalBeforeCollectHooks.delete(beforeCollectEntry);
        }
        if (resetEntry) {
            globalResetHooks.delete(resetEntry);
        }
    };
}

export function installSyncPerformanceTelemetryGlobal(
    telemetry: SyncPerformanceTelemetry = syncPerformanceTelemetry,
): void {
    const target = globalThis as unknown as {
        __HAPPIER_SYNC_PERFORMANCE__?: {
            isEnabled: () => boolean;
            configure?: (options: SyncPerformanceTelemetryGlobalConfigureOptions) => void;
            snapshot: () => SyncPerformanceTelemetrySummary;
            flush: () => SyncPerformanceTelemetrySummary | null;
            reset: () => void;
            markScenario: (name: string, fields?: SyncPerformanceTelemetryFields) => void;
            storeNotificationsAvailable: () => boolean;
            subscribeStoreNotifications: (listener: (event: SyncPerformanceStoreNotification) => void) => () => void;
            scopedRpcSetupAvailable: () => boolean;
            subscribeScopedRpcSetup: (listener: (event: SyncPerformanceScopedRpcSetup) => void) => () => void;
        };
        dispatchEvent?: (event: Event) => boolean;
    };
    target.__HAPPIER_SYNC_PERFORMANCE__ = {
        isEnabled: () => telemetry.isEnabled(),
        storeNotificationsAvailable: () => telemetry.storeNotificationsAvailable(),
        subscribeStoreNotifications: (listener) => telemetry.subscribeStoreNotifications(listener),
        scopedRpcSetupAvailable: () => telemetry.scopedRpcSetupAvailable(),
        subscribeScopedRpcSetup: (listener) => telemetry.subscribeScopedRpcSetup(listener),
        snapshot: () => {
            return telemetry.snapshot();
        },
        flush: () => {
            return telemetry.flushSummary();
        },
        reset: () => {
            telemetry.reset();
        },
        markScenario: (name, fields) => {
            telemetry.count(`sync.performance.scenario.${sanitizeScenarioName(name)}`, fields);
        },
    };
    if (readDevFlag()) {
        target.__HAPPIER_SYNC_PERFORMANCE__.configure = (options) => {
            telemetry.configure(options);
        };
    }
    // Pre-document profiling probes attach here even when this module loads
    // later. No polling, state export, or development-only module access.
    if (diagnosticsEnabled() && typeof target.dispatchEvent === 'function' && typeof Event !== 'undefined') {
        target.dispatchEvent(new Event('happier:sync-performance-ready'));
    }
}

export function emitSyncPerformanceSummaryToConsole(summary: SyncPerformanceTelemetrySummary): void {
    if (summary.events.length === 0) return;
    const target = globalThis as unknown as {
        nativeLoggingHook?: (message: string, level: number) => void;
    };
    if (typeof target.nativeLoggingHook === 'function') {
        for (const event of summary.events) {
            target.nativeLoggingHook(`[sync-perf] ${JSON.stringify({ events: [event] })}`, 1);
        }
        return;
    }
    console.info('[sync-perf]', JSON.stringify(summary));
}
