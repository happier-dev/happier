import { create } from "zustand";
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@/dev/testkit";
import { createSyncPerformanceTelemetry, installSyncPerformanceTelemetryGlobal } from "../runtime/syncPerformanceTelemetry";
import { scopeStorageSubscriptions } from "../domains/state/scopedStorage";
import type { StorageState } from "./types";
import { observeStoragePerformance } from "./storagePerformance";

describe("W87 #2 Flame — storagePerformance demand-driven observation & scopedStorage zero-alloc steady-state reads", () => {
    it("does NOT attach a permanent root store subscription when telemetry is disabled and no diagnostic listeners exist", async () => {
        const telemetry = createSyncPerformanceTelemetry({ enabled: false });
        const raw = create(() => ({ a: 0, b: 0 }));
        const scoped = scopeStorageSubscriptions(raw as unknown as Parameters<typeof scopeStorageSubscriptions>[0]);
        const subscribeSpy = vi.spyOn(scoped, "subscribe");

        const observed = observeStoragePerformance(
            scoped as unknown as Parameters<typeof observeStoragePerformance>[0],
            telemetry,
        );

        // BEFORE: observeStoragePerformance unconditionally calls store.subscribe(...) at setup ->
        // subscribeSpy called 1 time permanently, defeating publishStoragePaths single-subscriber fast path!
        // AFTER: 0 root subscriptions while telemetry is disabled and 0 diagnostic listeners exist.
        expect(subscribeSpy).toHaveBeenCalledTimes(0);

        // When telemetry is enabled dynamically, it attaches; when disabled again, it detaches.
        telemetry.configure({ enabled: true });
        expect(subscribeSpy).toHaveBeenCalledTimes(1);
        raw.setState({ a: 1 });
        expect(telemetry.snapshot().events.find(e => e.name === "sync.store.storage.notify")?.count).toBe(1);

        telemetry.configure({ enabled: false });
        raw.setState({ a: 2 });
        expect(telemetry.snapshot().events).toEqual([]);

        // When a diagnostic listener attaches in timing mode, it subscribes and detaches on unsubscribe.
        const target = globalThis as typeof globalThis & {
            __HAPPIER_PERF_DIAGNOSTICS__?: boolean;
            __HAPPIER_SYNC_PERFORMANCE__?: Pick<typeof telemetry, "subscribeStoreNotifications">;
        };
        const prevDiag = target.__HAPPIER_PERF_DIAGNOSTICS__;
        const prevApi = target.__HAPPIER_SYNC_PERFORMANCE__;
        try {
            target.__HAPPIER_PERF_DIAGNOSTICS__ = true;
            installSyncPerformanceTelemetryGlobal(telemetry);
            const seen: unknown[] = [];
            const unsub = target.__HAPPIER_SYNC_PERFORMANCE__!.subscribeStoreNotifications((ev) => seen.push(ev));
            expect(subscribeSpy).toHaveBeenCalledTimes(2);
            raw.setState({ b: 5 });
            expect(seen).toHaveLength(1);
            unsub();
            raw.setState({ b: 6 });
            expect(seen).toHaveLength(1);
        } finally {
            if (prevDiag === undefined) delete target.__HAPPIER_PERF_DIAGNOSTICS__;
            else target.__HAPPIER_PERF_DIAGNOSTICS__ = prevDiag;
            if (prevApi === undefined) delete target.__HAPPIER_SYNC_PERFORMANCE__;
            else target.__HAPPIER_SYNC_PERFORMANCE__ = prevApi;
        }

        // Calling useObservedStore() with no selector when disabled preserves whole-state fast path.
        const hook = await renderHook(() => (observed as unknown as () => { a: number; b: number })());
        expect(hook.getCurrent().b).toBe(6);
        await act(async () => { raw.setState({ b: 7 }); });
        expect(hook.getCurrent().b).toBe(7);
        await hook.unmount();
    });

    it("skips re-evaluating 0-key selectors when unrelated store keys mutate (lastTrackedMode === 2 fast path)", async () => {
        const raw = create(() => ({ a: 1, b: 2, c: 3 }) as unknown as StorageState);
        const scoped = scopeStorageSubscriptions(raw);
        let calls = 0;
        const constantSelector = (_state: StorageState) => {
            calls += 1;
            return "constant";
        };
        const hook = await renderHook(() => scoped(constantSelector));
        expect(hook.getCurrent()).toBe("constant");
        const callsAfterMount = calls;

        await act(async () => {
            raw.setState({ a: 2 } as unknown as Partial<StorageState>);
            raw.setState({ b: 3 } as unknown as Partial<StorageState>);
        });
        // Trigger a parent rerender so useSyncExternalStore re-calls getSelection() with a new state reference.
        await hook.rerender();

        // BEFORE: evaluate() only short-circuits lastTrackedMode 3 and 4, NOT mode 2 (0 tracked keys),
        // so rerendering after an unrelated store write re-runs constantSelector!
        // AFTER: 0 extra selector calls!
        expect(calls).toBe(callsAfterMount);
        await hook.unmount();
    });
});
