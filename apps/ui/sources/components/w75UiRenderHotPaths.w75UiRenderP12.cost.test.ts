import { afterEach, describe, expect, it, vi } from "vitest";

import { decodeThemeCssEscapes } from "@/theme/css/themeCssResourcePolicy";
import { inferProjectTitleFromPath } from "@/utils/path/browseSegments";
import { codeLineScrollTargetKey } from "@/components/ui/code/model/codeLineScrollTargetKey";
import { replaceGroupTabId, type TabGroupState } from "@/components/appShell/workspace/tabGroups/tabGroupTransitions";
import { omitStructuredToolKnownKeys } from "@/components/tools/renderers/core/structuredToolFacts";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("W75-P12 Hot-Path RegExp, Serialization & O(N) Cost Contracts", () => {
    it("decodeThemeCssEscapes compiles 0 RegExp objects across 50 invocations and decodes escapes accurately", () => {
        const OrigRegExp = globalThis.RegExp;
        let ctorCalls = 0;
        const TrackedRegExp = new Proxy(OrigRegExp, {
            construct(target, args, newTarget) {
                ctorCalls += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        vi.stubGlobal("RegExp", TrackedRegExp);
        try {
            for (let i = 0; i < 50; i += 1) {
                expect(decodeThemeCssEscapes("\\69 mport-\\2d test\\31")).toBe("import--test1");
            }
            expect(ctorCalls).toBe(0);
        } finally {
            vi.stubGlobal("RegExp", OrigRegExp);
        }
    });

    it("inferProjectTitleFromPath compiles 0 RegExp objects across 50 Unix and Windows paths", () => {
        const OrigRegExp = globalThis.RegExp;
        let ctorCalls = 0;
        const TrackedRegExp = new Proxy(OrigRegExp, {
            construct(target, args, newTarget) {
                ctorCalls += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        vi.stubGlobal("RegExp", TrackedRegExp);
        try {
            for (let i = 0; i < 25; i += 1) {
                expect(inferProjectTitleFromPath(`/Users/dev/workspace/project-${i}/`)).toBe(`project-${i}`);
                expect(inferProjectTitleFromPath(`C:\\Users\\dev\\repo-${i}\\`)).toBe(`repo-${i}`);
            }
            expect(inferProjectTitleFromPath("C:\\")).toBe("");
            expect(inferProjectTitleFromPath("/")).toBe("");
            expect(inferProjectTitleFromPath("")).toBe("");
            expect(ctorCalls).toBe(0);
        } finally {
            vi.stubGlobal("RegExp", OrigRegExp);
        }
    });

    it("codeLineScrollTargetKey makes 0 JSON.stringify calls across 50 invocations and stays collision-free", () => {
        const spy = vi.spyOn(JSON, "stringify");
        const keys = new Set<string>();
        for (let i = 0; i < 50; i += 1) {
            keys.add(codeLineScrollTargetKey(`line:${i}`, [{ start: i, end: i + 3, current: true }], i)!);
        }
        // Collision-resistance checks with embedded delimiters
        const k1 = codeLineScrollTargetKey("a:b", [{ start: 1, end: 2, current: true }], 3);
        const k2 = codeLineScrollTargetKey("a", [{ start: 1, end: 2, current: true }], 3);
        const k3 = codeLineScrollTargetKey("a:b", undefined, undefined);
        expect(k1).not.toBe(k2);
        expect(k1).not.toBe(k3);
        expect(keys.size).toBe(50);
        expect(spy).not.toHaveBeenCalled();
    });

    it("replaceGroupTabId deduplicates MRU in O(N) without O(N^2) Array.prototype.indexOf scans", () => {
        const tabIds = Array.from({ length: 200 }, (_, i) => `tab-${i}`);
        const group: TabGroupState = {
            id: "g1",
            tabIds,
            activeTabId: "tab-0",
            mru: [...tabIds],
        };
        const indexOfSpy = vi.spyOn(Array.prototype, "indexOf");
        const next = replaceGroupTabId(group, "tab-10", "tab-50");
        const indexOfCalls = indexOfSpy.mock.calls.length;
        indexOfSpy.mockRestore();
        expect(next.mru.length).toBe(199);
        expect(next.mru[10]).toBe("tab-50");
        expect(indexOfCalls).toBe(0);
    });

    it("omitStructuredToolKnownKeys filters keys in O(N+M) without O(N*M) Array.prototype.includes scans", () => {
        const input: Record<string, unknown> = {};
        for (let i = 0; i < 100; i += 1) input[`k${i}`] = i;
        const known = Array.from({ length: 50 }, (_, i) => `k${i}`);
        const includesSpy = vi.spyOn(Array.prototype, "includes");
        const rest = omitStructuredToolKnownKeys(input, known) as Record<string, unknown>;
        const includesCalls = includesSpy.mock.calls.length;
        includesSpy.mockRestore();
        expect(Object.keys(rest).length).toBe(50);
        expect(rest.k0).toBeUndefined();
        expect(rest.k99).toBe(99);
        expect(includesCalls).toBe(0);
    });
});
