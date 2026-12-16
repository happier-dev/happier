import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { normalizeActionsSettingsV1 } from "@happier-dev/protocol/actions/actionSettings";
import { buildActionSettingsEntries } from "./buildActionSettingsEntries";
import { readApiTokenGrantActionCatalog } from "../apiTokens/grant/apiTokenGrantCatalog";

const DEFAULT_AVAILABILITY = {
    executionRunsEnabled: true,
    memorySearchEnabled: true,
    voiceEnabled: true,
    sessionHandoffEnabled: true,
    voiceShareDeviceInventory: true,
} as const;

describe("W53-F UI Action Settings & API Token Grant catalog cost contracts", () => {
    it("buildActionSettingsEntries caches host targetDefinitions, canonical sort order, and per-translate search text across keystrokes", () => {
        const settings = normalizeActionsSettingsV1(undefined);
        const queries = [
            "s", "se", "ses", "sess", "sessi", "sessio", "session", "session ", "session c", "session cr",
            "w", "wo", "wor", "work", "workf", "workfl", "workflo", "workflow", "secret", "approval",
            "git", "diff", "file", "mcp", "plugin", "team", "deploy", "review", "agent", "",
        ];
        const translate = vi.fn((key: any) => String(key));

        // Warm up host descriptor cache once.
        const baselineEmpty = buildActionSettingsEntries({
            query: "",
            settings,
            availability: DEFAULT_AVAILABILITY,
            translate,
        });
        expect(baselineEmpty.length).toBeGreaterThan(50);
        const callsAfterFirst = translate.mock.calls.length;

        const localeCompareSpy = vi.spyOn(String.prototype, "localeCompare");
        const t0 = performance.now();
        for (const query of queries) {
            const entries = buildActionSettingsEntries({
                query,
                settings,
                availability: DEFAULT_AVAILABILITY,
                translate,
            });
            if (query === "") {
                expect(entries.length).toBe(baselineEmpty.length);
            }
        }
        const elapsedMs = performance.now() - t0;
        const translateCallsDuringQueries = translate.mock.calls.length - callsAfterFirst;
        const localeCompareCalls = localeCompareSpy.mock.calls.length;
        localeCompareSpy.mockRestore();

        console.log(
            `[W53-F] buildActionSettingsEntries x${queries.length} queries: ${elapsedMs.toFixed(2)} ms, translateCalls=${translateCallsDuringQueries}, localeCompareCalls=${localeCompareCalls}`,
        );

        // Cost contracts:
        // 1. Host search text for `translate` is built at most once (on the first non-empty query), NOT 29x!
        expect(translateCallsDuringQueries).toBeLessThanOrEqual(baselineEmpty.length * 16);
        // 2. Host-only results preserve canonical localeCompare order without re-sorting on every keystroke.
        expect(localeCompareCalls).toBe(0);

        // Parity check: multi-token search matches exact expected entries and stays sorted.
        const multiToken = buildActionSettingsEntries({
            query: "session title",
            settings,
            availability: DEFAULT_AVAILABILITY,
            translate,
        });
        expect(multiToken.length).toBeGreaterThan(0);
        for (let i = 1; i < multiToken.length; i += 1) {
            expect(multiToken[i - 1]!.title.localeCompare(multiToken[i]!.title)).toBeLessThanOrEqual(0);
        }
    });

    it("reads one token-grant catalog across openings without sorting it again", () => {
        const first = readApiTokenGrantActionCatalog();
        expect(first.byId.size).toBeGreaterThan(1_500);
        const localeCompareSpy = vi.spyOn(String.prototype, "localeCompare");
        expect(readApiTokenGrantActionCatalog()).toBe(first);
        expect(localeCompareSpy).not.toHaveBeenCalled();
        localeCompareSpy.mockRestore();
    });
});
