import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-native", async () => {
    const { createReactNativeWebMock } = await import("@/dev/testkit/mocks/reactNative");
    return createReactNativeWebMock({ Platform: { OS: "web" } });
});
vi.mock("expo-router", async () => {
    const { createExpoRouterMock } = await import("@/dev/testkit/mocks/router");
    return createExpoRouterMock({ pathname: () => "/settings/usage", params: () => ({}) }).module;
});
vi.mock("react-native-unistyles", async () => {
    const { createUnistylesMock } = await import("@/dev/testkit/mocks/unistyles");
    return createUnistylesMock();
});

import { getUsageQueryKey, normalizeUsageQuery, type UsageQuery } from "@happier-dev/protocol/inputs/usageQuery";
import { useUsageWidgetBodyModel, type UsageWidgetResource } from "@/components/settings/usage/useUsageWidgetResource";
import { PluginSurfaceFocusEligibilityProvider } from "@/components/ui/presentation/PluginSurfaceFocusEligibility";
import { flushHookEffects, renderHook, standardCleanup } from "@/dev/testkit";

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

const encoder = new TextEncoder();

describe("W76 J5e Usage widget resource selection cost contract", () => {
    it("performs 0 normalizeUsageQuery/getUsageQueryKey recomputations across unchanged-query streaming snapshots while preserving period continuity", async () => {
        const raw7 = normalizeUsageQuery({ period: { relative: "7days" }, granularity: "day", includeAccounting: true });
        const key7 = getUsageQueryKey(raw7);
        const raw30 = normalizeUsageQuery({ period: { relative: "30days" }, granularity: "day", includeAccounting: true });
        const key30 = getUsageQueryKey(raw30);

        let periodReads = 0;
        const tracked7: UsageQuery = { ...raw7 };
        Object.defineProperty(tracked7, "period", {
            enumerable: true,
            get() {
                periodReads += 1;
                return raw7.period;
            },
        });

        const listeners = new Set<() => void>();
        const makeSnap = (eventCount: number, key: string, query: UsageQuery, pending = false) => ({
            freshness: "fresh" as const,
            pending: pending ? ("refreshing" as const) : ("idle" as const),
            subscription: "live" as const,
            value: {
                contentType: "application/json",
                bytes: encoder.encode(JSON.stringify({
                    v: 1,
                    results: [{
                        key,
                        requestedQuery: query,
                        shownQuery: query,
                        pending: false,
                        sources: [{ source: "accounting", status: "available", asOfMs: 1700000000000 + eventCount }],
                        accounting: {
                            v: 1,
                            totals: {
                                eventCount,
                                tokens: { input: 10 * eventCount, output: 5 * eventCount, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 * eventCount },
                                cost: { reportedUsd: eventCount, estimatedUsd: 0, currency: "USD" },
                            },
                        },
                    }],
                })),
            },
        });

        let currentSnap = makeSnap(1, key7, raw7);
        const entry: any = {
            getSnapshot: () => currentSnap,
            isPresentationReady: () => true,
            isAllowanceReadPending: () => false,
            subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
            refresh: async () => ({ value: currentSnap.value }),
        };
        const lifetime: any = { scope: { serverId: "srv-1", accountId: "acc-1" }, isCurrent: () => true };

        let currentResource: UsageWidgetResource = {
            entry,
            lifetime,
            plan: { scope: lifetime.scope, input: null, batchKey: "b1", widgets: new Map([["w-1", { query: tracked7, key: key7 }]]) },
        };

        const wrapper = ({ children }: { children?: React.ReactNode }) => (
            <PluginSurfaceFocusEligibilityProvider active presentationActive currentUiContextActive>
                {children}
            </PluginSurfaceFocusEligibilityProvider>
        );
        const hook = await renderHook(() => useUsageWidgetBodyModel(currentResource, "w-1"), { wrapper });
        await flushHookEffects({ cycles: 1 });
        expect(hook.getCurrent().slice?.accounting?.totals.eventCount).toBe(1);

        // Reset counter after initial mount commits prior.current
        periodReads = 0;
        for (let step = 2; step <= 21; step++) {
            currentSnap = makeSnap(step, key7, raw7);
            await act(async () => {
                for (const listener of listeners) listener();
            });
        }

        expect(hook.getCurrent().slice?.accounting?.totals.eventCount).toBe(21);
        // COST CONTRACT: 0 calls to getPeriodAdjustedUsageQueryKey / getUsageQueryKey across 20 unchanged-query snapshots
        expect(periodReads).toBe(0);

        // Verify real period transition (7days -> 30days) STILL preserves period continuity & updatingPreviousPeriod
        currentSnap = { freshness: "fresh", pending: "refreshing", subscription: "live", value: undefined } as any;
        currentResource = {
            entry,
            lifetime,
            plan: { scope: lifetime.scope, input: null, batchKey: "b2", widgets: new Map([["w-1", { query: raw30, key: key30 }]]) },
        };
        await hook.rerender();
        expect(hook.getCurrent().updatingPreviousPeriod).toBe(true);
        expect(hook.getCurrent().slice?.accounting?.totals.eventCount).toBe(21);
    });
});
