import { describe, expect, it, vi } from "vitest";
import { createTestResourceInvocationContext } from "@happier-dev/plugin-sdk/testing";
import { analyticsViewDocumentResource } from "./viewWidget.js";

describe("W86-UI-SURFACES-P4 analytics chart cost contract", () => {
    it("COST #8: renderChart avoids per-point JSON.stringify while preserving exact byte budget accounting", async () => {
        const chartRows = Array.from({ length: 400 }, (_, i) => ({
            key: i % 10 === 0 ? `2026-12-"quoted"\\ü-${i}` : `2026-12-01T${String(i % 24).padStart(2, "0")}:00:00Z`,
            value: i % 3 === 0 ? i * 1.25 : i,
            partial: i === 399,
        }));
        const context = createTestResourceInvocationContext({
            context: { kind: "surface", mountInstanceKey: "w86-chart", launchInput: { artifactId: "view-chart-1" } },
            readAction: async () => ({
                ok: true as const,
                result: {
                    title: "Orders",
                    measure: "events",
                    source: { kind: "product-analytics", query: { operation: "trend", input: { since: 0, until: 1000 } } },
                    chart: { style: "line" as const, rows: chartRows, hasMore: false },
                },
            }),
        });

        const stringifySpy = vi.spyOn(JSON, "stringify");
        try {
            const output = String(await analyticsViewDocumentResource.runtime.read(context));
            const parsed = JSON.parse(output);
            expect(parsed.root.children.find((child: { data?: unknown }) => child.data !== undefined).data.value.rows.length).toBe(400);
            const pointStringifyCalls = stringifySpy.mock.calls.filter(([arg]) =>
                arg !== null && typeof arg === "object" && !Array.isArray(arg)
                && "key" in arg && "value" in arg && "partial" in arg
            ).length;
            expect(pointStringifyCalls).toBe(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
