import { describe, expect, it, vi } from "vitest";
import { ProviderConnectionIdSchema, ProviderContributionKeySchema } from "@happier-dev/protocol/providers/ids";
import { Session } from "node:inspector";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createEmptyUsageCost, createEmptyUsageTokens } from "../usageMetrics";
import type { ScopedUsageContribution } from "./resolveScopedUsageContributions";
import { buildUsageResultProjection, projectUsageResultDimensions, resolveUsageContributionProviderAttribution } from "./buildUsageResultProjection";
import type { UsageAnalyticsQueryRequest } from "@happier-dev/protocol/usage/usageAnalyticsContracts";
import { evaluateUsageCoach } from "@happier-dev/protocol/usage/coach/evaluateUsageCoach";
import { bundledUsageModelPriceCatalog } from "@happier-dev/protocol/usage/usageModelPriceCatalog";

function row(id: string, total: number): ScopedUsageContribution {
    return {
        id, sessionId: "session", observedAt: new Date(100), createdAt: new Date(100),
        agentId: "agent", modelId: "model", backendMode: null, projectKey: null, workspaceId: null,
        machineId: "machine", source: "runtime", scope: "turn_delta", isCumulative: false, turnId: id,
        contextUsedTokens: null, contextWindowTokens: null, contributingEventIds: [id],
        tokens: { ...createEmptyUsageTokens(), input: total, cacheRead: total / 2, total },
        cost: createEmptyUsageCost(),
        metadata: { usageAccounting: { path: "runtime", status: "available", historyComplete: true, asOfMs: 100 } },
    };
}

describe("canonical usage result projection", () => {
    it('reads each admitted contribution once for ranked, scope, and coverage dimensions', () => {
        const query = {
            granularity: 'day', timeZoneOffsetMinutes: 0, includeSeries: false, topLimit: 20,
            breakdowns: ['model', 'project', 'agent', 'machine', 'source'],
        } satisfies UsageAnalyticsQueryRequest;
        const rows = Array.from({ length: 512 }, (_, index) => ({
            ...row(String(index), 1),
            projectKey: index % 4 === 0 ? null : 'project',
            machineId: index % 2 === 0 ? 'machine' : 'other-machine',
            modelId: index % 2 === 0 ? null : 'model',
        }));
        let visits = 0;
        const tracked = new Proxy(rows, {
            get(target, key, receiver) {
                if (typeof key === 'string' && /^\d+$/.test(key)) visits += 1;
                return Reflect.get(target, key, receiver);
            },
        });
        expect(tracked).toHaveLength(512);
        const steps = projectUsageResultDimensions(tracked, query, new Set(query.breakdowns),
            new Set(['project', 'machine']), () => visits === 128);
        let result = steps.next();
        expect(result.done).toBe(false);
        expect(visits).toBe(128);
        while (!result.done) result = steps.next();
        expect(result.value.missingDimensions).toEqual(['model', 'project']);
        expect(Object.fromEntries(result.value.dimensionCounts)).toEqual({ model: 2, project: 2, agent: 1, machine: 2, source: 1 });
        expect(result.value.scopeKeys).toEqual([
            { dimension: 'project', keys: ['unknown', 'project'],
                projectMachines: [{ key: 'project', machineIds: ['other-machine', 'machine'] }] },
            { dimension: 'machine', keys: ['machine', 'other-machine'] },
        ]);
        expect(visits).toBe(tracked.length);
    });
    it("does not validate absent fallback Provider dimensions for historical contributions", () => {
        const provider = vi.spyOn(ProviderContributionKeySchema, "safeParse");
        const connection = vi.spyOn(ProviderConnectionIdSchema, "safeParse");
        try {
            const historical = row("historical", 10);
            let unknown = 0;
            for (let index = 0; index < 74_212; index++) {
                if (resolveUsageContributionProviderAttribution(historical).providerAttribution === "unknown") unknown++;
            }
            expect(unknown).toBe(74_212);
            expect(provider.mock.calls.length, "absent Provider ids do not construct per-event schema errors").toBe(0);
            expect(connection.mock.calls.length, "absent connection ids do not construct per-event schema errors").toBe(0);
            const witnessed = { ...historical, metadata: { usageAccounting: { path: "runtime", status: "available", historyComplete: true },
                providerId: "happier.provider.openrouter/openrouter", providerConnectionId: "connection" } };
            expect(resolveUsageContributionProviderAttribution(witnessed)).toMatchObject({
                providerId: "happier.provider.openrouter/openrouter", providerConnectionId: "connection" });
            expect(provider.mock.calls.length).toBe(1);
            expect(connection.mock.calls.length).toBe(1);
            const captured = { ...witnessed, metadata: { ...witnessed.metadata,
                usageAttribution: { v: 1, turnId: "historical", source: { kind: "native", connectedAccount: null } } } };
            expect(resolveUsageContributionProviderAttribution(captured)).toMatchObject({ providerId: null,
                providerConnectionId: null, providerAttribution: "known", providerSource: "native" });
            expect(provider.mock.calls.length).toBe(1);
            expect(connection.mock.calls.length).toBe(1);
        } finally { provider.mockRestore(); connection.mockRestore(); }
    });
    it("exposes the same witnessed attribution tuple for native and unknown hourly contributions", () => {
        const service = { pluginId: "acme.accounts", localId: "native" };
        const known = { ...row("known", 10), metadata: {
            usageAccounting: { path: "runtime", status: "available", historyComplete: true },
            usageAttribution: { v: 1, turnId: "known", source: { kind: "native",
                connectedAccount: { service, accountId: "account-a" } } },
        } };
        const unknown = { ...row("unknown", 10), metadata: {
            usageAccounting: { path: "runtime", status: "available", historyComplete: true },
            usageAttribution: { v: 1, turnId: "another-turn", source: { kind: "native",
                connectedAccount: { service, accountId: "account-b" } } },
        } };
        expect(resolveUsageContributionProviderAttribution(known)).toEqual({
            providerId: null, providerConnectionId: null, providerAttribution: "known",
            providerSource: "native", connectedAccount: { service, accountId: "account-a" },
        });
        expect(resolveUsageContributionProviderAttribution(unknown)).toEqual({
            providerId: null, providerConnectionId: null, providerAttribution: "unknown",
            providerSource: "unknown", connectedAccount: null,
        });
        const projected = buildUsageResultProjection({ contributions: [known, unknown], evidenceRows: [],
            coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0,
                includeSeries: false, topLimit: 20 } });
        expect(projected.contributions.map(({ providerId, providerConnectionId, providerAttribution,
            providerSource, connectedAccount }) => ({ providerId, providerConnectionId, providerAttribution,
            providerSource, connectedAccount }))).toEqual([
            resolveUsageContributionProviderAttribution(known), resolveUsageContributionProviderAttribution(unknown),
        ]);
    });
    it("releases historical evidence after materializing coverage while keeping its selector usable", async () => {
        const request = { granularity: "day" as const, timeZoneOffsetMinutes: 0, includeSeries: false, topLimit: 20 };
        const prepare = () => {
            const evidence = row("historical-evidence", 10);
            const weak = new WeakRef(evidence);
            const projection = buildUsageResultProjection({ contributions: [], evidenceRows: [evidence],
                coverageReasons: [], request });
            return { weak, projection };
        };
        const { weak, projection } = prepare();
        // A WeakRef keeps its target alive until the current job finishes.
        await nextTurn();
        const inspector = new Session();
        inspector.connect();
        try {
            await new Promise<void>((resolve, reject) => inspector.post("HeapProfiler.collectGarbage",
                error => error ? reject(error) : resolve()));
        } finally { inspector.disconnect(); }
        expect(weak.deref(), "coverage retains aggregated facts, not the historical evidence population").toBeUndefined();
        expect(projection.projectCoverage(request, [], false)).toEqual(projection.coverage);
    });
    it("retains witnessed machine origins and capture kinds without publishing private source metadata", () => {
        const measured = row("measured", 10);
        const otherMachine = { ...measured, id: "measured-other-machine", machineId: "other-machine" };
        const logs = { ...row("logs", 20), machineId: "second-machine", metadata: {
            path: "/private/project", root: "/private/logs", host: "private-host",
            usageAccounting: { path: "native", status: "available", historyComplete: true },
        } };
        // A legacy report can be a live runtime transport fallback; its stored path does not witness log capture.
        const legacy = { ...row("legacy-fallback", 10), source: "legacy_usage_report", machineId: "legacy-machine",
            metadata: { usageAccounting: { path: "legacy", status: "unknown" } } };
        const unknown = { ...row("unknown", 0), machineId: null, metadata: null };
        const unsupported = { ...unknown, id: "unsupported", source: "unsupported-source",
            metadata: { usageAccounting: { path: "unknown", status: "unsupported" } } };
        const result = buildUsageResultProjection({ contributions: [measured, otherMachine, logs, legacy], evidenceRows: [measured, otherMachine, logs, legacy, unknown, unsupported],
            coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        expect(result.coverage.sources).toEqual([
            expect.objectContaining({ source: "runtime", machineId: "machine", captureKind: "measured", eventCount: 1 }),
            expect.objectContaining({ source: "runtime", machineId: "other-machine", captureKind: "measured", eventCount: 1 }),
            expect.objectContaining({ source: "runtime", machineId: "second-machine", captureKind: "from_logs", eventCount: 1 }),
            { source: "legacy_usage_report", machineId: "legacy-machine", path: "legacy", status: "partial", eventCount: 1 },
            { source: "runtime", path: "unknown", status: "unknown", eventCount: 1 },
            { source: "unsupported-source", path: "unknown", status: "unsupported", captureKind: "not_added", eventCount: 1 },
        ]);
        expect(JSON.stringify(result.coverage)).not.toContain("/private/");
        expect(JSON.stringify(result.coverage)).not.toContain("private-host");
    });
    it("projects only request-bound attribution, retaining distinct switched accounts and no cumulative owner", () => {
        const service = { pluginId: "acme.accounts", localId: "native" };
        const attributed = (id: string, accountId: string) => ({ ...row(id, 10), metadata: {
            usageAccounting: { path: "runtime", status: "unknown" },
            usageAttribution: { v: 1, turnId: id, source: { kind: "native", connectedAccount: { service, accountId } } },
        } });
        const first = attributed("first", "account-a");
        const second = attributed("second", "account-b");
        const remainder = { ...attributed("remainder", "account-b"), scope: "session_cumulative", isCumulative: true };
        const mismatched = { ...attributed("mismatch", "account-b"), turnId: "other-turn" };
        const result = buildUsageResultProjection({ contributions: [first, second, remainder, mismatched], evidenceRows: [],
            coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        expect(result.contributions).toEqual([
            expect.objectContaining({ connectedAccount: { service, accountId: "account-a" }, providerSource: "native", providerAttribution: "known", providerConnectionId: null }),
            expect.objectContaining({ connectedAccount: { service, accountId: "account-b" }, providerSource: "native", providerAttribution: "known" }),
            expect.objectContaining({ connectedAccount: null, providerSource: "unknown", providerAttribution: "unknown" }),
            expect.objectContaining({ connectedAccount: null, providerSource: "unknown", providerAttribution: "unknown" }),
        ]);
    });
    it("keeps delayed same-model response Provider attribution unknown after a current binding switch", () => {
        // The runtime publisher reads metadata after asynchronous transcript admission;
        // this retained dimension is the then-current binding, not the old response's source.
        const delayed = { ...row("old-provider-response", 10), metadata: {
            providerId: "happier.provider.openrouter/openrouter", providerConnectionId: "switched-provider",
            usageAccounting: { path: "runtime", status: "unknown" },
        } };
        const currentNative = { ...row("old-provider-response-after-native-switch", 10), metadata: {
            providerConnectionId: null, usageAccounting: { path: "runtime", status: "unknown" },
        } };
        const result = buildUsageResultProjection({ contributions: [delayed, currentNative], evidenceRows: [delayed, currentNative],
            coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        expect(result.contributions).toEqual([
            expect.objectContaining({ providerConnectionId: "switched-provider", providerAttribution: "unknown" }),
            expect.objectContaining({ providerConnectionId: null, providerAttribution: "unknown" }),
        ]);
    });

    it("preserves ranked coverage before the canonical money projection", () => {
        const api = { ...row("api", 10), cost: { ...createEmptyUsageCost(), reportedUsd: 0.2, costSource: "provider_reported_api_equivalent" as const } };
        const unpriced = row("unpriced", 20);
        const result = buildUsageResultProjection({ contributions: [api, unpriced], evidenceRows: [api, unpriced], coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 1 }, ranked: [{ dimension: "model", totalEntries: 2, returnedEntries: 1, complete: false }] });
        expect(result.coverage.reasons).toEqual(expect.arrayContaining(["ranked_truncation"]));
    });

    it("uses producer status even for zero rows and keeps absent evidence unknown", () => {
        const pending = { ...row("pending", 0), metadata: { usageAccounting: { path: "native", status: "pending", historyComplete: false } } };
        const result = buildUsageResultProjection({ contributions: [pending], evidenceRows: [pending], coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        expect(result.coverage.sources[0].status).toBe("pending");
        expect(result.coverage.status).toBe("partial");
        expect(result.coverage.range.complete).toBe(false);
        const unknown = buildUsageResultProjection({ contributions: [], evidenceRows: [], coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        expect(unknown.coverage.status).toBe("unknown");
    });

    it("projects every selected row's categories only with witnessed overlap semantics", () => {
        const inclusive = { ...row("inclusive", 120), tokens: { input: 100, output: 20, reasoning: 5, cacheRead: 30, cacheWrite: 0, total: 120 }, metadata: { usageAccounting: { inputIncludesCache: true, outputIncludesReasoning: true } } };
        const result = buildUsageResultProjection({ contributions: [inclusive], evidenceRows: [inclusive], coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        expect(result.tokenCategories).toEqual({ input: 70, output: 15, reasoning: 5, cacheRead: 30, cacheWrite: 0, total: 120 });
        expect(result.contributions[0].tokens.input).toBe(100);
        expect(result.contributions[0].tokenCategories?.input).toBe(70);
        const unknown = row("unknown", 10);
        const partial = buildUsageResultProjection({ contributions: [inclusive, unknown], evidenceRows: [inclusive, unknown], coverageReasons: [], request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        expect(partial.tokenCategories).toEqual(result.tokenCategories);
        expect(partial.coverage.reasons).toContain("unknown_token_categories");
    });

    it("proves request growth from measured input when the native provider omits reasoning tokens", () => {
        const request = { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } as const;
        const first = { ...row("first", 34), observedAt: new Date(100), modelId: "claude-sonnet-4-5",
            tokens: { input: 19, output: 7, reasoning: null, cacheRead: 5, cacheWrite: 3, total: 34 },
            metadata: { usageAccounting: { inputIncludesCache: false, outputIncludesReasoning: false } } };
        const next = { ...first, id: "second", turnId: "second", contributingEventIds: ["second"], observedAt: new Date(200),
            tokens: { ...first.tokens, input: 119, cacheRead: 45, total: 174 } };
        const sdkSessionTotal = { ...next, id: "sdk-session-total", contributingEventIds: ["sdk-session-total"],
            observedAt: new Date(250), source: "claude-sdk-result", scope: "session_final" as const, turnId: null,
            tokens: { input: 138, output: 14, reasoning: null, cacheRead: 50, cacheWrite: 6, total: 208 } };
        const read = (rows: readonly ScopedUsageContribution[]) => {
            const result = buildUsageResultProjection({ contributions: rows, evidenceRows: rows, coverageReasons: [], request });
            const evaluation = evaluateUsageCoach({ queryKey: "context", period: { startMs: 0, endMs: 300 },
                asOfMs: 300, currentness: "current", accounting: { v: 1, contributions: result.contributions,
                    totals: { tokens: createEmptyUsageTokens(), cost: createEmptyUsageCost(), eventCount: rows.length },
                    coverage: result.coverage } }, bundledUsageModelPriceCatalog);
            return { result, context: evaluation.evaluations.find(candidate => candidate.detectorId === "context_bloat") };
        };
        const { result, context } = read([first, next, sdkSessionTotal]);
        expect(context).toMatchObject({ status: "finding", finding: {
            summaryCode: "context_growth_cost_observed", classification: "informational", measurements: [
                { metric: "composed_tokens", value: 167, unit: "tokens" },
                { metric: "cached_history_cost", value: expect.closeTo(0.000015, 12), unit: "currency", costKind: "api_equivalent" },
            ], evidence: [
                { kind: "accounting", id: "first", observedAtMs: 100 },
                { kind: "accounting", id: "second", observedAtMs: 200 },
            ], evidenceSeries: [{ metric: "composed_tokens", unit: "tokens", points: [
                { evidenceId: "first", observedAtMs: 100, value: 27 },
                { evidenceId: "second", observedAtMs: 200, value: 167 },
            ] }],
        } });
        expect(result.contributions[1].tokenCategories?.reasoning).toBeNull();
        expect(result.contributions[2].tokenCategories).toMatchObject({ input: 138, cacheRead: 50, reasoning: null });
        expect(result.tokenCategories).toBeUndefined();
        expect(result.coverage.reasons).toContain("unknown_token_categories");
        expect(read([first, { ...next, metadata: { usageAccounting: {} } }, sdkSessionTotal]).context).toMatchObject({
            status: "insufficient_evidence", missingEvidence: ["context_composition_capacity"],
        });
    });

    it("counts a Claude output once whether its thinking part is reported, unknown or was imported under the old declaration", () => {
        const claude = (id: string, reasoning: number | null, outputIncludesReasoning: boolean) => ({ ...row(id, 0), modelId: "claude-sonnet-4-5",
            tokens: { input: 20, output: 50, reasoning, cacheRead: 5, cacheWrite: 5, total: 80 },
            metadata: { usageAccounting: { inputIncludesCache: false, outputIncludesReasoning } } });
        const project = (...rows: ScopedUsageContribution[]) => buildUsageResultProjection({ contributions: rows, evidenceRows: rows, coverageReasons: [],
            request: { granularity: "day", timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 } });
        const current = project(claude("unknown", null, true), claude("reported", 30, true));
        expect(current.tokenCategories).toEqual({ input: 40, output: 50 + 20, reasoning: 30, cacheRead: 10, cacheWrite: 10, total: 160 });
        expect(current.coverage.reasons).not.toContain("unknown_token_categories");
        const hour = claude("hour", null, true);
        const written = project(claude("unknown", null, true), { ...hour, metadata: { usageAccounting: { ...hour.metadata.usageAccounting, longCacheWriteTokens: 4 } } });
        expect(written.tokenCategories).toMatchObject({ cacheWrite: 10, longCacheWrite: 4, total: 160 });
        const mixed = project(claude("imported-before", null, false), claude("unknown", null, true));
        expect(mixed.tokenCategories).toEqual({ input: 20, output: 50, reasoning: null, cacheRead: 5, cacheWrite: 5, total: 80 });
        expect(mixed.coverage.reasons).toContain("unknown_token_categories");
        expect(mixed.contributions.map(({ tokens }) => tokens.total)).toEqual([80, 80]);
    });

    it("projects selected contribution rows once while folding witnessed token categories", () => {
        const selected = Array.from({ length: 512 }, (_, index) => {
            const contribution = row(String(index), 20);
            return {
                ...contribution,
                tokens: { ...contribution.tokens, output: 0, reasoning: 0, cacheWrite: 0 },
                ...(index % 2 === 0 ? { metadata: { usageAccounting: { inputIncludesCache: true } } } : {}),
            };
        });
        const projectRows = vi.spyOn(selected, Symbol.iterator);
        const request = { granularity: "day" as const, timeZoneOffsetMinutes: 0, includeSeries: true, topLimit: 20 };
        const result = buildUsageResultProjection({ contributions: selected, evidenceRows: [], missingDimensions: [], coverageReasons: [], request });
        expect(projectRows.mock.calls.length, "single projection pass over the selected contribution rows").toBe(1);
        expect(result.contributions.map(contribution => contribution.id)).toEqual(Array.from({ length: selected.length }, (_, index) => String(index)));
        expect(result.tokenCategories).toMatchObject({ input: 2_560, cacheRead: 2_560, total: 5_120 });
        expect(result.coverage.reasons).toContain("unknown_token_categories");
    });
});
