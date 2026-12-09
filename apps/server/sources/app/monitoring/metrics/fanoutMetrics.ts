import { Counter, Histogram } from "prom-client";

import { getOrCreateMetric, register } from "./registry";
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

const fanoutEmitCounterHandles = new Map<string, ReturnType<typeof eventFanoutEmitsCounter.labels>>();
const fanoutTargetCountHandles = new Map<string, ReturnType<typeof eventFanoutTargetCountHistogram.labels>>();
const fanoutPayloadBytesHandles = new Map<string, ReturnType<typeof eventFanoutPayloadBytesHistogram.labels>>();
const fanoutDropCounterHandles = new Map<string, ReturnType<typeof eventFanoutDropsCounter.labels>>();

function getFanoutEmitCounterHandle(eventName: SocketRoomEventName, filterType: string, dispatchMode: "room" | "local") {
    const key = `${eventName}\0${filterType}\0${dispatchMode}`;
    let handle = fanoutEmitCounterHandles.get(key);
    if (handle === undefined) {
        handle = eventFanoutEmitsCounter.labels(eventName, filterType, dispatchMode);
        if (fanoutEmitCounterHandles.size < MAX_CACHED_FANOUT_HANDLES) {
            fanoutEmitCounterHandles.set(key, handle);
        }
    }
    return handle;
}

function getFanoutTargetCountHandle(
    eventName: SocketRoomEventName,
    filterType: string,
    dispatchMode: "room" | "local",
    targetKind: "room" | "connection",
) {
    const key = `${eventName}\0${filterType}\0${dispatchMode}\0${targetKind}`;
    let handle = fanoutTargetCountHandles.get(key);
    if (handle === undefined) {
        handle = eventFanoutTargetCountHistogram.labels(eventName, filterType, dispatchMode, targetKind);
        if (fanoutTargetCountHandles.size < MAX_CACHED_FANOUT_HANDLES) {
            fanoutTargetCountHandles.set(key, handle);
        }
    }
    return handle;
}

function getFanoutPayloadBytesHandle(
    eventName: SocketRoomEventName,
    filterType: string,
    dispatchMode: "room" | "local",
    payloadType: string,
) {
    const key = `${eventName}\0${filterType}\0${dispatchMode}\0${payloadType}`;
    let handle = fanoutPayloadBytesHandles.get(key);
    if (handle === undefined) {
        handle = eventFanoutPayloadBytesHistogram.labels(eventName, filterType, dispatchMode, payloadType);
        if (fanoutPayloadBytesHandles.size < MAX_CACHED_FANOUT_HANDLES) {
            fanoutPayloadBytesHandles.set(key, handle);
        }
    }
    return handle;
}

function getFanoutDropCounterHandle(
    eventName: SocketRoomEventName,
    reason: "io_unavailable" | "no_connections" | "no_matching_connections",
) {
    const key = `${eventName}\0${reason}`;
    let handle = fanoutDropCounterHandles.get(key);
    if (handle === undefined) {
        handle = eventFanoutDropsCounter.labels(eventName, reason);
        if (fanoutDropCounterHandles.size < MAX_CACHED_FANOUT_HANDLES) {
            fanoutDropCounterHandles.set(key, handle);
        }
    }
    return handle;
}

export function recordEventFanoutEmit(params: Readonly<{
    eventName: SocketRoomEventName;
    filterType: string;
    dispatchMode: "room" | "local";
    targetKind: "room" | "connection";
    targetCount: number;
    payloadType?: string;
    payloadBytes?: number;
}>): void {
    getFanoutEmitCounterHandle(params.eventName, params.filterType, params.dispatchMode).inc();
    getFanoutTargetCountHandle(params.eventName, params.filterType, params.dispatchMode, params.targetKind).observe(
        params.targetCount > 0 ? params.targetCount : 0,
    );
    if (params.payloadType && typeof params.payloadBytes === "number") {
        getFanoutPayloadBytesHandle(params.eventName, params.filterType, params.dispatchMode, params.payloadType).observe(
            params.payloadBytes > 0 ? params.payloadBytes : 0,
        );
    }
}

export function recordEventFanoutDrop(params: Readonly<{
    eventName: SocketRoomEventName;
    reason: "io_unavailable" | "no_connections" | "no_matching_connections";
}>): void {
    getFanoutDropCounterHandle(params.eventName, params.reason).inc();
}
