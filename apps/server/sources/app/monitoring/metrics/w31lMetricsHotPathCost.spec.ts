import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { register } from "./registry";
import {
    eventFanoutDropsCounter,
    eventFanoutEmitsCounter,
    eventFanoutPayloadBytesHistogram,
    eventFanoutTargetCountHistogram,
    recordEventFanoutDrop,
    recordEventFanoutEmit,
} from "./fanoutMetrics";
import {
    createSessionMessageDurationHistogram,
    databaseTransactionRetriesCounter,
    observeCreateSessionMessageStage,
    recordDatabaseTransactionRetry,
} from "./sessionWriteMetrics";
import {
    observeRpcCall,
    observeRpcTargetLookup,
    recordRpcCallFailure,
    recordRpcMethodNotAvailable,
    recordRpcRegistration,
    recordRpcSelfCallRejection,
    recordRpcUnregistration,
    recordSocketClusterFetchSockets,
    rpcCallDurationHistogram,
    rpcCallsCounter,
    rpcTargetLookupDurationHistogram,
} from "./rpcMetrics";
import {
    recordSocketAuthHandshake,
    recordSocketAuthHandshakeStageDuration,
    recordSocketConnectConvergenceDuration,
    recordSocketConnectConvergencePhase,
    recordSocketDisconnect,
    recordSocketTransportUpgradeOutcome,
    trackWebSocketConnection,
    untrackWebSocketConnection,
    websocketAuthHandshakeDurationHistogram,
    websocketAuthHandshakesCounter,
    websocketConnectionsActiveGauge,
    websocketConnectionsGauge,
    websocketTransportConnectionsActiveGauge,
} from "./socketMetrics";
import {
    recordRuntimeGcEvent,
    resetRuntimeMetricsTrackingState,
    runtimeGcDurationSecondsCounter,
    runtimeGcEventsCounter,
} from "./runtimeMetrics";

async function readMetricTotal(name: string, expectedLabels: Record<string, string>, sampleName?: string): Promise<number> {
    const metrics = await register.getMetricsAsJSON();
    const metric = metrics.find((entry) => entry.name === name);
    if (!metric) return 0;
    const match = metric.values.find((entry) =>
        (sampleName ? ("metricName" in entry && entry.metricName === sampleName) : true)
        && Object.entries(expectedLabels).every(([k, v]) => String(entry.labels?.[k] ?? "") === v),
    );
    return match ? Number(match.value) : 0;
}

describe("W31-L Prometheus hot-path pre-bound label handle & scrape cost contracts", () => {
    beforeEach(() => {
        register.resetMetrics();
        resetRuntimeMetricsTrackingState();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it("fanoutMetrics uses pre-bound label handles instead of per-emit label-object/closure allocations and survives resetMetrics", async () => {
        const emitLabelsSpy = vi.spyOn(eventFanoutEmitsCounter, "labels");
        const incSpy = vi.spyOn(eventFanoutEmitsCounter, "inc");
        const targetObserveSpy = vi.spyOn(eventFanoutTargetCountHistogram, "observe");
        const bytesObserveSpy = vi.spyOn(eventFanoutPayloadBytesHistogram, "observe");
        const dropLabelsSpy = vi.spyOn(eventFanoutDropsCounter, "labels");

        for (let i = 0; i < 50; i += 1) {
            recordEventFanoutEmit({
                eventName: "update",
                filterType: "user-scoped-only",
                dispatchMode: "room",
                targetKind: "room",
                targetCount: 2,
                payloadType: "new-message",
                payloadBytes: 512,
            });
        }
        recordEventFanoutDrop({ eventName: "update", reason: "no_connections" });
        recordEventFanoutDrop({ eventName: "update", reason: "no_connections" });

        // Label handle is bound once per unique label tuple; histograms bypass per-call observe() closures completely.
        expect(emitLabelsSpy).toHaveBeenCalledTimes(1);
        expect(dropLabelsSpy).toHaveBeenCalledTimes(1);
        expect(new Set(incSpy.mock.calls.map(([labels]) => labels)).size).toBeLessThanOrEqual(1);
        expect(targetObserveSpy).toHaveBeenCalledTimes(0);
        expect(bytesObserveSpy).toHaveBeenCalledTimes(0);

        expect(await readMetricTotal("event_fanout_emits_total", {
            event_name: "update",
            filter_type: "user-scoped-only",
            dispatch_mode: "room",
        })).toBe(50);
        expect(await readMetricTotal("event_fanout_drops_total", {
            event_name: "update",
            reason: "no_connections",
        })).toBe(2);

        register.resetMetrics();
        recordEventFanoutEmit({
            eventName: "update",
            filterType: "user-scoped-only",
            dispatchMode: "room",
            targetKind: "room",
            targetCount: 1,
            payloadType: "new-message",
            payloadBytes: 256,
        });
        expect(await readMetricTotal("event_fanout_emits_total", {
            event_name: "update",
            filter_type: "user-scoped-only",
            dispatch_mode: "room",
        })).toBe(1);
    });

    it("sessionWriteMetrics uses pre-bound stage/result handles across all 4 create_message stages", async () => {
        const observeSpy = vi.spyOn(createSessionMessageDurationHistogram, "observe");
        const retryLabelsSpy = vi.spyOn(databaseTransactionRetriesCounter, "labels");
        const retryIncSpy = vi.spyOn(databaseTransactionRetriesCounter, "inc");

        for (let i = 0; i < 25; i += 1) {
            observeCreateSessionMessageStage({ stage: "access", durationMs: 10, result: "ok" });
            observeCreateSessionMessageStage({ stage: "persist", durationMs: 12, result: "ok" });
            observeCreateSessionMessageStage({ stage: "change_tracking", durationMs: 8, result: "ok" });
            observeCreateSessionMessageStage({ stage: "total", durationMs: 30, result: "ok" });
        }
        recordDatabaseTransactionRetry("postgres");
        recordDatabaseTransactionRetry("postgres");
        recordDatabaseTransactionRetry("postgres");

        expect(observeSpy).toHaveBeenCalledTimes(0);
        expect(retryLabelsSpy).toHaveBeenCalledTimes(1);
        expect(new Set(retryIncSpy.mock.calls.map(([labels]) => labels)).size).toBeLessThanOrEqual(1);

        expect(await readMetricTotal(
            "session_write_create_message_duration_seconds",
            { stage: "persist", result: "ok" },
            "session_write_create_message_duration_seconds_count",
        )).toBe(25);
        expect(await readMetricTotal("database_transaction_retries_total", { provider: "postgres" })).toBe(3);

        register.resetMetrics();
        observeCreateSessionMessageStage({ stage: "total", durationMs: 5, result: "error" });
        expect(await readMetricTotal(
            "session_write_create_message_duration_seconds",
            { stage: "total", result: "error" },
            "session_write_create_message_duration_seconds_count",
        )).toBe(1);
    });

    it("rpcMetrics uses pre-bound scope/result handles on hot RPC call and target lookup paths", async () => {
        const callsSpy = vi.spyOn(rpcCallsCounter, "inc");
        const durationSpy = vi.spyOn(rpcCallDurationHistogram, "observe");
        const lookupSpy = vi.spyOn(rpcTargetLookupDurationHistogram, "observe");

        for (let i = 0; i < 30; i += 1) {
            observeRpcCall({ method: "sess_123:ping", durationMs: 4, result: "ok" });
            observeRpcTargetLookup({ method: "mach_1:exec", durationMs: 1, result: "resolved" });
        }
        recordRpcRegistration("userMethod");
        recordRpcUnregistration("userMethod");
        recordRpcCallFailure("sess_123:ping", "forbidden");
        recordRpcMethodNotAvailable("mach_1:exec");
        recordRpcSelfCallRejection("userMethod");
        recordSocketClusterFetchSockets({ durationMs: 2, result: "ok" });

        expect(callsSpy).toHaveBeenCalledTimes(0);
        expect(durationSpy).toHaveBeenCalledTimes(0);
        expect(lookupSpy).toHaveBeenCalledTimes(0);

        expect(await readMetricTotal("rpc_calls_total", { scope: "session" })).toBe(30);
        expect(await readMetricTotal(
            "rpc_target_lookup_duration_seconds",
            { scope: "machine", result: "resolved" },
            "rpc_target_lookup_duration_seconds_count",
        )).toBe(30);
    });

    it("socketMetrics uses pre-bound handles on connect/upgrade/handshake/disconnect and respects SERVER_ROLE", async () => {
        const legacySetSpy = vi.spyOn(websocketConnectionsGauge, "set");
        const activeSetSpy = vi.spyOn(websocketConnectionsActiveGauge, "set");
        const transportSetSpy = vi.spyOn(websocketTransportConnectionsActiveGauge, "set");
        const handshakeLabelsSpy = vi.spyOn(websocketAuthHandshakesCounter, "labels");
        const handshakeIncSpy = vi.spyOn(websocketAuthHandshakesCounter, "inc");
        const handshakeObsSpy = vi.spyOn(websocketAuthHandshakeDurationHistogram, "observe");

        vi.stubEnv("SERVER_ROLE", "api");
        trackWebSocketConnection({
            socketId: "w31l-sock-1",
            userId: "u1",
            clientType: "user-scoped",
            transport: "polling",
            nowMs: 10_000,
        });
        recordSocketTransportUpgradeOutcome({
            socketId: "w31l-sock-1",
            fromTransport: "polling",
            toTransport: "websocket",
            result: "success",
        });
        for (let i = 0; i < 10; i += 1) {
            recordSocketAuthHandshake({ clientType: "user-scoped", transport: "websocket", durationMs: 5, result: "ok" });
        }
        recordSocketAuthHandshakeStageDuration({
            clientType: "user-scoped",
            transport: "websocket",
            stage: "verify-token",
            durationMs: 2,
            result: "ok",
        });
        recordSocketConnectConvergencePhase({ clientType: "user-scoped", transport: "websocket", phase: "complete" });
        recordSocketConnectConvergenceDuration({
            clientType: "user-scoped",
            transport: "websocket",
            result: "ready",
            durationMs: 10,
        });
        recordSocketDisconnect({ clientType: "user-scoped", transport: "websocket", reason: "transport close" });
        untrackWebSocketConnection({ socketId: "w31l-sock-1", reason: "transport close", nowMs: 11_000 });

        expect(legacySetSpy).toHaveBeenCalledTimes(0);
        expect(activeSetSpy).toHaveBeenCalledTimes(0);
        expect(transportSetSpy).toHaveBeenCalledTimes(0);
        expect(handshakeLabelsSpy).toHaveBeenCalledTimes(1);
        expect(new Set(handshakeIncSpy.mock.calls.map(([labels]) => labels)).size).toBeLessThanOrEqual(1);
        expect(handshakeObsSpy).toHaveBeenCalledTimes(0);

        expect(await readMetricTotal("websocket_connections_active", { role: "api", type: "user-scoped" })).toBe(0);
        expect(await readMetricTotal("websocket_auth_handshakes_total", {
            role: "api",
            client_type: "user-scoped",
            transport: "websocket",
            result: "ok",
            failure: "none",
        })).toBe(10);
    });

    it("runtimeMetrics calls process.memoryUsage once per scrape across all 4 memory gauges and pre-binds GC counters", async () => {
        const memSpy = vi.spyOn(process, "memoryUsage");
        await register.getMetricsAsJSON();
        expect(memSpy).toHaveBeenCalledTimes(1);

        // Next scrape in a new microtask observes fresh memory usage.
        await Promise.resolve();
        await register.getMetricsAsJSON();
        expect(memSpy).toHaveBeenCalledTimes(2);

        const gcEventsSpy = vi.spyOn(runtimeGcEventsCounter, "inc");
        const gcDurationSpy = vi.spyOn(runtimeGcDurationSecondsCounter, "inc");
        for (let i = 0; i < 20; i += 1) {
            recordRuntimeGcEvent({ kind: "minor", durationMs: 3.5 });
        }
        expect(gcEventsSpy).toHaveBeenCalledTimes(0);
        expect(gcDurationSpy).toHaveBeenCalledTimes(0);
        expect(await readMetricTotal("runtime_gc_events_total", { kind: "minor" })).toBe(20);
    });
});
