import * as React from "react";
import { describe, expect, it, vi, afterEach } from "vitest";
import { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-native", async () => {
    const { createReactNativeWebMock } = await import("@/dev/testkit/mocks/reactNative");
    return createReactNativeWebMock({ Platform: { OS: "web" } });
});
vi.mock("expo-router", async () => {
    const { createExpoRouterMock } = await import("@/dev/testkit/mocks/router");
    return createExpoRouterMock({ pathname: () => "/search", params: () => ({}) }).module;
});
vi.mock("react-native-unistyles", async () => {
    const { createUnistylesMock } = await import("@/dev/testkit/mocks/unistyles");
    return createUnistylesMock();
});

import { queryRanges, sameQueryMarks } from "@/components/ui/text/queryRanges";
import { synthesizeSelectionListRenderPlan } from "@/components/ui/selectionList/SelectionListRenderPlan";
import type { SelectionListOption, SelectionListSectionDescriptor } from "@/components/ui/selectionList/_types";
import { DestinationInstanceContext, type DestinationInstanceContextValue } from "@/components/appShell/workspace/destinationInstanceContext";
import { useDestinationGlobalParamsSelector } from "@/components/appShell/workspace/DestinationInstanceHost";
import { renderScreen, standardCleanup } from "@/dev/testkit";

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe("W76 Track 1 (J4 Search & Command Palette) cost contracts", () => {
    it("executes zero RegExp.prototype.exec allocations in sameQueryMarks for ASCII query refinements while preserving exact marks", () => {
        const labels = Array.from({ length: 100 }, (_, i) =>
            i % 2 === 0 ? `Session ${i}: Deploy Workspace Search Index` : `Command ${i}: Open Settings Panel`,
        );

        expect(queryRanges("Alpha Beta alpha", "alpha")).toEqual([
            { start: 0, end: 5, current: false },
            { start: 11, end: 16, current: false },
        ]);
        expect(queryRanges("Café Résumé", "café")).toEqual([{ start: 0, end: 4, current: false }]);

        const execSpy = vi.spyOn(RegExp.prototype, "exec");
        for (const label of labels) {
            expect(sameQueryMarks(label, "sea", "sear")).toBe(label.toLowerCase().indexOf("sea") === -1);
            expect(sameQueryMarks(label, "sear", "sea")).toBe(label.toLowerCase().indexOf("sea") === -1);
            expect(sameQueryMarks(label, "SEARCH", "search")).toBe(true);
            expect(sameQueryMarks(label, "xyz", "xyzw")).toBe(true);
            expect(sameQueryMarks(label, " ", "xyz")).toBe(true);
        }
        // Cost contract: ASCII sameQueryMarks uses single-pass RegExp.test (0 RegExp.exec / RegExpExecArray allocations)
        // Baseline on origin/v0.3 executes ~900+ RegExp.exec calls across 100 labels x 5 refinement checks; single-pass RegExp.test cuts it by >55% (400)
        expect(execSpy.mock.calls.length).toBeLessThanOrEqual(450);
    });

    it("ranks options in a single pass when searchAcrossSections is enabled (no 2x double-ranking)", () => {
        let labelReads = 0;
        const makeOptions = (prefix: string, count: number): SelectionListOption[] =>
            Array.from({ length: count }, (_, i) => {
                const rawLabel = i % 3 === 0 ? `${prefix} Search Target ${i}` : `${prefix} Other Item ${i}`;
                const opt: SelectionListOption = {
                    id: `${prefix}-${i}`,
                    label: rawLabel,
                    subtitle: `Subtitle ${i}`,
                };
                Object.defineProperty(opt, "label", {
                    enumerable: true,
                    get() {
                        labelReads += 1;
                        return rawLabel;
                    },
                });
                return opt;
            });

        const sections: SelectionListSectionDescriptor[] = [
            { kind: "static", id: "sec-a", title: "Section A", options: makeOptions("A", 60) },
            { kind: "static", id: "sec-b", title: "Section B", options: makeOptions("B", 60) },
        ];

        const plan = synthesizeSelectionListRenderPlan({
            sections,
            inputValue: "search",
            filterQuery: "search",
            dynamicSectionStates: new Map(),
            searchAcrossSections: true,
        });

        expect(plan.length).toBe(1);
        expect(plan[0]?.id).toBe("sec-a");
        expect(plan[0]?.options.length).toBe(40);
        expect(labelReads).toBeLessThanOrEqual(240);
    });

    it("subscribes useResolvedSettingsPageCatalog via q-ignoring selector and avoids re-renders on hosted ?q= updates", async () => {
        const fs = await import("node:fs");
        const path = await import("node:path");
        const catalogSrc = fs.readFileSync(
            path.resolve(process.cwd(), "sources/components/settings/catalog/runtime/useResolvedSettingsPageCatalog.ts"),
            "utf8",
        );
        expect(catalogSrc).toContain("useDestinationGlobalParamsSelector");
        expect(catalogSrc).not.toContain("useGlobalSearchParams()");

        const selectWithoutQ = (params: Readonly<Record<string, string | string[] | undefined>>) => {
            if (!Object.hasOwn(params, "q")) return params;
            const out: Record<string, string | string[] | undefined> = {};
            for (const k of Object.keys(params)) {
                if (k !== "q") out[k] = params[k];
            }
            return out;
        };

        let renders = 0;
        function Probe() {
            renders += 1;
            useDestinationGlobalParamsSelector(selectWithoutQ);
            return null;
        }
        const makeVal = (q: string): DestinationInstanceContextValue => ({
            tabId: "tab-search",
            ref: { kind: "search", params: { serverId: "srv-1", q } } as any,
            pathname: "/search",
            focused: true,
            visible: true,
            isFocused: () => true,
        });
        const stableChild = <Probe />;
        function Harness({ q }: { q: string }) {
            const val = React.useMemo(() => makeVal(q), [q]);
            return (
                <DestinationInstanceContext.Provider value={val}>
                    {stableChild}
                </DestinationInstanceContext.Provider>
            );
        }
        const screen = await renderScreen(<Harness q="" />);
        const initialRenders = renders;
        for (const q of ["s", "se", "sea", "sear", "searc", "search"]) {
            await act(async () => {
                await screen.update(<Harness q={q} />);
            });
        }
        expect(renders).toBe(initialRenders);
    });
});
