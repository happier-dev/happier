import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WidgetLayoutItemV1, WidgetPlacementV1 } from "@happier-dev/protocol/widgets";
import { isSameWidgetDefinitionV1, widgetCandidateDefinitionV1 } from "@happier-dev/protocol/widgets";
import type { WidgetCandidate } from "@/components/widgets/widgetCatalog";
import {
    formatServiceCheckShare,
    formatServiceCheckUnit,
} from "./serviceCheckPresentation";
import { resolveWidgetAreaColumns } from "@/components/widgets/area/WidgetArea";
import {
    buildWidgetCandidateLookup,
    findWidgetCandidateForDefinition,
} from "@/components/widgets/surface/useWidgetInstanceDescriptor";

describe("W53-G Pillar 3: Deployments Intl.NumberFormat & Widgets O(N) cost contracts", () => {
    const OriginalNumberFormat = globalThis.Intl.NumberFormat;

    afterEach(() => {
        globalThis.Intl.NumberFormat = OriginalNumberFormat;
        vi.restoreAllMocks();
    });

    it("caches Intl.NumberFormat across 2,000 share/unit calls and honors Hermes constructor-identity invalidation", () => {
        let ctorCalls = 0;
        const CountingNumberFormat = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
            ctorCalls += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        globalThis.Intl.NumberFormat = CountingNumberFormat;

        const expectedShare = new OriginalNumberFormat("en", { style: "percent", maximumFractionDigits: 1 }).format(0.024);
        const expectedMin = new OriginalNumberFormat("en", { style: "unit", unit: "minute", unitDisplay: "short", maximumFractionDigits: 1 }).format(5);
        const expectedSec = new OriginalNumberFormat("en", { style: "unit", unit: "second", unitDisplay: "short", maximumFractionDigits: 1 }).format(1.2);
        ctorCalls = 0;

        const start = performance.now();
        let lastShare = "";
        let lastMin = "";
        let lastSec = "";
        for (let i = 0; i < 1_000; i++) {
            lastShare = formatServiceCheckShare(0.024);
        }
        for (let i = 0; i < 500; i++) {
            lastMin = formatServiceCheckUnit(5, "minute");
            lastSec = formatServiceCheckUnit(1.2, "second");
        }
        const durationMs = performance.now() - start;

        console.log("[W53G-P3-INTL-MEASURE]", JSON.stringify({
            calls: 2_000,
            ctorCalls,
            durationMs: Number(durationMs.toFixed(2)),
        }));

        expect(lastShare).toBe(expectedShare);
        expect(lastMin).toBe(expectedMin);
        expect(lastSec).toBe(expectedSec);

        // Strict cost contract: 3 distinct (locale, options) keys -> <= 3 constructor calls (BEFORE: 2,000!)
        expect(ctorCalls).toBeLessThanOrEqual(3);

        // Hermes safety 1: swapping Intl.NumberFormat constructor invalidates cache immediately
        let swappedCtorCalls = 0;
        const SwappedNumberFormat = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
            swappedCtorCalls += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        globalThis.Intl.NumberFormat = SwappedNumberFormat;
        expect(formatServiceCheckShare(0.024)).toBe(expectedShare);
        expect(swappedCtorCalls).toBe(1);

        // Hermes safety 2: missing Intl.NumberFormat degrades cleanly without throwing
        globalThis.Intl.NumberFormat = undefined as unknown as typeof Intl.NumberFormat;
        expect(formatServiceCheckShare(0.024)).toBe("2.4%");
        expect(formatServiceCheckUnit(5, "minute")).toBe("5 min");
    });

    it("groups WidgetArea columns in O(N) with shared stable siblings & placements references", () => {
        const N = 400;
        const items: WidgetLayoutItemV1[] = [];
        const byId = new Map<string, { placement: WidgetPlacementV1 }>();
        for (let i = 0; i < N; i += 1) {
            const area = i % 2 === 0 ? "main" : "aside";
            const instance = {
                v: 1 as const,
                id: `w-${i}`,
                definition: { kind: "builtin" as const, id: `builtin-${i % 10}` },
                bindings: {},
            };
            const placement: WidgetPlacementV1 = { instance, area };
            items.push({ kind: "widget", instance, area });
            byId.set(instance.id, { placement });
        }
        const columnOf = (item: WidgetLayoutItemV1) => item.area ?? "main";

        // Measure O(N^2) baseline shape vs O(N) resolveWidgetAreaColumns
        const t0 = performance.now();
        const baseline = items.map((item) => {
            const area = columnOf(item);
            const siblings = area ? items.filter((entry) => columnOf(entry) === area) : items;
            return {
                area,
                index: siblings.indexOf(item),
                siblings,
                placements: siblings.flatMap((entry) => entry.kind === "widget" ? [byId.get(entry.instance.id)!.placement] : []),
            };
        });
        const baselineMs = performance.now() - t0;

        const t1 = performance.now();
        const optimized = resolveWidgetAreaColumns(items, byId, columnOf);
        const optimizedMs = performance.now() - t1;

        console.log("[W53G-P3-WIDGET-COLUMNS-MEASURE]", JSON.stringify({
            items: N,
            baselineMs: Number(baselineMs.toFixed(3)),
            optimizedMs: Number(optimizedMs.toFixed(3)),
            speedup: Number((baselineMs / Math.max(optimizedMs, 0.001)).toFixed(2)),
        }));

        // Exact structural parity
        expect(optimized).toHaveLength(baseline.length);
        for (let i = 0; i < N; i += 1) {
            expect(optimized[i]!.area).toBe(baseline[i]!.area);
            expect(optimized[i]!.index).toBe(baseline[i]!.index);
            expect(optimized[i]!.siblings).toEqual(baseline[i]!.siblings);
            expect(optimized[i]!.placements).toEqual(baseline[i]!.placements);
        }

        // Strict identity contract: items in the same column share the exact same siblings & placements arrays
        expect(optimized[0]!.siblings).toBe(optimized[2]!.siblings);
        expect(optimized[0]!.placements).toBe(optimized[2]!.placements);
        expect(optimized[1]!.siblings).toBe(optimized[3]!.siblings);
        expect(optimized[1]!.placements).toBe(optimized[3]!.placements);
        // Baseline allocated distinct arrays per item
        expect(baseline[0]!.siblings).not.toBe(baseline[2]!.siblings);
    });

    it("indexes widget candidates for O(1) lookup by definition identity instead of O(N*M) linear scans", () => {
        const M = 250;
        const candidates: WidgetCandidate[] = Array.from({ length: M }, (_, i) => ({
            kind: "installed",
            definition: { kind: "installed", surface: { pluginId: `plugin-${i % 20}`, localId: `widget-${i}` } },
            title: `Widget ${i}`,
        } as unknown as WidgetCandidate));
        const instances = Array.from({ length: M }, (_, i) => ({
            id: `inst-${i}`,
            definition: { kind: "installed" as const, surface: { pluginId: `plugin-${(M - 1 - i) % 20}`, localId: `widget-${M - 1 - i}` } },
        }));

        let linearComparisons = 0;
        const t0 = performance.now();
        const baseline = instances.map((instance) => candidates.find((candidate) => {
            linearComparisons += 1;
            return isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), instance.definition);
        }));
        const baselineMs = performance.now() - t0;

        const t1 = performance.now();
        const lookup = buildWidgetCandidateLookup(candidates);
        const optimized = instances.map((instance) => findWidgetCandidateForDefinition(lookup, instance.definition));
        const optimizedMs = performance.now() - t1;

        console.log("[W53G-P3-WIDGET-LOOKUP-MEASURE]", JSON.stringify({
            instances: M,
            candidates: M,
            linearComparisons,
            baselineMs: Number(baselineMs.toFixed(3)),
            optimizedMs: Number(optimizedMs.toFixed(3)),
            speedup: Number((baselineMs / Math.max(optimizedMs, 0.001)).toFixed(2)),
        }));

        expect(optimized).toEqual(baseline);
        expect(linearComparisons).toBeGreaterThan(20_000);
        expect(lookup.byKey.size).toBe(M);
        expect(lookup.inline).toHaveLength(0);
    });
});
