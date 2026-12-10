import { Counter, Histogram } from "prom-client";

import {
    bindFastCounterLabels,
    bindFastHistogramLabels,
    getOrCreateMetric,
    register,
    type FastCounterHandle,
    type FastHistogramHandle,
} from "./registry";
import type { SocketRoomEventName } from "@/app/events/socketRoomEmitter";

export const eventFanoutEmitsCounter = getOrCreateMetric("event_fanout_emits_total", () => new Counter({
    name: "event_fanout_emits_total",
    help: "Total event fanout dispatches by event, filter, and dispatch mode",
    labelNames: ["event_name", "filter_type", "dispatch_mode"] as const,
    registers: [register],
}));

export const eventFanoutTargetCountHistogram = getOrCreateMetric("event_fanout_target_count", () => new Histogram({
    name: "event_fanout_target_count",
    help: "Observed event fanout target counts by event, filter, dispatch mode, and target kind",
    labelNames: ["event_name", "filter_type", "dispatch_mode", "target_kind"] as const,
    buckets: [0, 1, 2, 5, 10, 25, 50, 100],
    registers: [register],
}));

export const eventFanoutPayloadBytesHistogram = getOrCreateMetric("event_fanout_payload_bytes", () => new Histogram({
    name: "event_fanout_payload_bytes",
    help: "Serialized event fanout payload size in bytes by event, filter, dispatch mode, and payload type",
    labelNames: ["event_name", "filter_type", "dispatch_mode", "payload_type"] as const,
    buckets: [100, 500, 1000, 5000, 10000, 50000, 100000, 500000, 1000000, 5000000],
    registers: [register],
}));

export const eventFanoutDropsCounter = getOrCreateMetric("event_fanout_drops_total", () => new Counter({
    name: "event_fanout_drops_total",
    help: "Total event fanout drops by event and reason",
    labelNames: ["event_name", "reason"] as const,
    registers: [register],
}));

const MAX_CACHED_FANOUT_HANDLES = 512;

type DispatchMode = "room" | "local";
type TargetKind = "room" | "connection";
type DropReason = "io_unavailable" | "no_connections" | "no_matching_connections";

type CachedEmitTupleHandles = {
    readonly emitCounter: FastCounterHandle;
    targetRoom?: FastHistogramHandle;
    targetConnection?: FastHistogramHandle;
    readonly payloadBytesByType: Map<string, FastHistogramHandle>;
};

let emitTupleCount = 0;
let payloadBytesHandleCount = 0;
let dropHandleCount = 0;
const emitTuplesByEvent = new Map<string, Map<string, { room?: CachedEmitTupleHandles; local?: CachedEmitTupleHandles }>>();
const dropHandlesByEvent = new Map<string, Partial<Record<DropReason, FastCounterHandle>>>();

function getFanoutEmitTupleHandles(
    eventName: SocketRoomEventName,
    filterType: string,
    dispatchMode: DispatchMode,
): CachedEmitTupleHandles {
    let byFilter = emitTuplesByEvent.get(eventName);
    let byMode = byFilter?.get(filterType);
    let tuple = dispatchMode === "room" ? byMode?.room : byMode?.local;
    if (tuple !== undefined) return tuple;

    tuple = {
        emitCounter: bindFastCounterLabels(eventFanoutEmitsCounter, {
            event_name: eventName,
            filter_type: filterType,
            dispatch_mode: dispatchMode,
        }),
        payloadBytesByType: new Map(),
    };
    if (emitTupleCount < MAX_CACHED_FANOUT_HANDLES) {
        if (byFilter === undefined) {
            byFilter = new Map();
            emitTuplesByEvent.set(eventName, byFilter);
        }
        if (byMode === undefined) {
            byMode = {};
            byFilter.set(filterType, byMode);
        }
        if (dispatchMode === "room") byMode.room = tuple;
        else byMode.local = tuple;
        emitTupleCount += 1;
    }
    return tuple;
}

function getFanoutTargetCountHandle(
    tuple: CachedEmitTupleHandles,
    eventName: SocketRoomEventName,
    filterType: string,
    dispatchMode: DispatchMode,
    targetKind: TargetKind,
): FastHistogramHandle {
    if (targetKind === "room") {
        let handle = tuple.targetRoom;
        if (handle === undefined) {
            handle = bindFastHistogramLabels(eventFanoutTargetCountHistogram, {
                event_name: eventName,
                filter_type: filterType,
                dispatch_mode: dispatchMode,
                target_kind: "room",
            });
            tuple.targetRoom = handle;
        }
        return handle;
    }
    let handle = tuple.targetConnection;
    if (handle === undefined) {
        handle = bindFastHistogramLabels(eventFanoutTargetCountHistogram, {
            event_name: eventName,
            filter_type: filterType,
            dispatch_mode: dispatchMode,
            target_kind: "connection",
        });
        tuple.targetConnection = handle;
    }
    return handle;
}

function getFanoutPayloadBytesHandle(
    tuple: CachedEmitTupleHandles,
    eventName: SocketRoomEventName,
    filterType: string,
    dispatchMode: DispatchMode,
    payloadType: string,
): FastHistogramHandle {
    let handle = tuple.payloadBytesByType.get(payloadType);
    if (handle === undefined) {
        handle = bindFastHistogramLabels(eventFanoutPayloadBytesHistogram, {
            event_name: eventName,
            filter_type: filterType,
            dispatch_mode: dispatchMode,
            payload_type: payloadType,
        });
        if (payloadBytesHandleCount < MAX_CACHED_FANOUT_HANDLES) {
            tuple.payloadBytesByType.set(payloadType, handle);
            payloadBytesHandleCount += 1;
        }
    }
    return handle;
}

function getFanoutDropCounterHandle(
    eventName: SocketRoomEventName,
    reason: DropReason,
): FastCounterHandle {
    let byReason = dropHandlesByEvent.get(eventName);
    let handle = byReason?.[reason];
    if (handle === undefined) {
        handle = bindFastCounterLabels(eventFanoutDropsCounter, {
            event_name: eventName,
            reason,
        });
        if (dropHandleCount < MAX_CACHED_FANOUT_HANDLES) {
            if (byReason === undefined) {
                byReason = {};
                dropHandlesByEvent.set(eventName, byReason);
            }
            byReason[reason] = handle;
            dropHandleCount += 1;
        }
    }
    return handle;
}

export function recordEventFanoutEmit(params: Readonly<{
    eventName: SocketRoomEventName;
    filterType: string;
    dispatchMode: DispatchMode;
    targetKind: TargetKind;
    targetCount: number;
    payloadType?: string;
    payloadBytes?: number;
}>): void {
    const tuple = getFanoutEmitTupleHandles(params.eventName, params.filterType, params.dispatchMode);
    tuple.emitCounter.inc();
    getFanoutTargetCountHandle(tuple, params.eventName, params.filterType, params.dispatchMode, params.targetKind).observe(
        params.targetCount > 0 ? params.targetCount : 0,
    );
    if (params.payloadType && typeof params.payloadBytes === "number") {
        getFanoutPayloadBytesHandle(tuple, params.eventName, params.filterType, params.dispatchMode, params.payloadType).observe(
            params.payloadBytes > 0 ? params.payloadBytes : 0,
        );
    }
}

export function recordEventFanoutDrop(params: Readonly<{
    eventName: SocketRoomEventName;
    reason: DropReason;
}>): void {
    getFanoutDropCounterHandle(params.eventName, params.reason).inc();
}
