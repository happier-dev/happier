/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock("react-native-unistyles", async () => (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock());

import { RetainedPanelSurface } from "@/components/ui/panels/RetainedPanelSurface";
import {
    RetainedPresentationSlotBinder,
    RetainedPresentationSlotsProvider,
    createRetainedPresentationSlotsStore,
} from "@/components/ui/presentation/retainedPresentationSlots";
import { readCodeViewReadingLine } from "@/components/ui/code/view/readCodeViewReadingLine";
import { CodeLinesReadingAnchor } from "@/components/ui/code/view/CodeLinesReadingAnchor";
import { PierreDiffScrollAnchor } from "@/components/ui/code/diff/pierre/PierreDiffScrollAnchor.web";
import type { CodeLine } from "@/components/ui/code/model/codeLineTypes";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("W66-UI-CORE-P5 web scroll & DOM layout cost contracts", () => {
    it("RetainedPanelSurface registers passive scroll capture and avoids closest() walks on established and nested scrollers", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });

        const scrollOptions: Array<boolean | AddEventListenerOptions | undefined> = [];
        const origAdd = HTMLElement.prototype.addEventListener;
        vi.spyOn(HTMLElement.prototype, "addEventListener").mockImplementation(function (this: HTMLElement, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
            if (type === "scroll") scrollOptions.push(options);
            return origAdd.call(this, type, listener, options);
        });

        await act(async () => root.render(
            <RetainedPanelSurface isActive>
                <div data-testid="outer-scroll" style={{ height: 100, overflow: "auto" }} />
                <RetainedPanelSurface isActive>
                    <div data-testid="nested-scroll" style={{ height: 100, overflow: "auto" }} />
                </RetainedPanelSurface>
            </RetainedPanelSurface>,
        ));

        expect(scrollOptions.length).toBeGreaterThanOrEqual(2);
        for (const opt of scrollOptions) {
            expect(typeof opt === "object" && opt !== null && opt.passive === true && opt.capture === true).toBe(true);
        }

        const outerScroll = container.querySelector<HTMLElement>("[data-testid=\"outer-scroll\"]")!;
        const nestedScroll = container.querySelector<HTMLElement>("[data-testid=\"nested-scroll\"]")!;
        const closestSpy = vi.spyOn(Element.prototype, "closest");

        for (let i = 1; i <= 100; i += 1) {
            outerScroll.scrollTop = i * 10;
            outerScroll.dispatchEvent(new Event("scroll"));
            nestedScroll.scrollTop = i * 12;
            nestedScroll.dispatchEvent(new Event("scroll"));
        }

        // First admission per scroller may inspect closest() once per owner; subsequent 99 frames must stay O(1).
        expect(closestSpy.mock.calls.length).toBeLessThanOrEqual(4);
    });

    it("RetainedPresentationPortalHost uses passive scroll, skips unrelated scroll measureOrigin, and memoizes sibling slots", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });

        const winScrollOptions: Array<boolean | AddEventListenerOptions | undefined> = [];
        const origWinAdd = window.addEventListener.bind(window);
        vi.spyOn(window, "addEventListener").mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
            if (type === "scroll") winScrollOptions.push(options);
            return origWinAdd(type, listener, options);
        }) as typeof window.addEventListener);

        const store = createRetainedPresentationSlotsStore();
        let slotBRenders = 0;
        const SlotBBody = React.memo(function SlotBBody() {
            slotBRenders += 1;
            return <div data-testid="slot-b">B</div>;
        });
        const slotBNode = <SlotBBody />;

        const rectA = { x: 10, y: 10, width: 200, height: 200 };
        const rectB = { x: 250, y: 10, width: 200, height: 200 };
        const refreshA = vi.fn();

        await act(async () => root.render(
            <RetainedPresentationSlotsProvider store={store}>
                <div data-testid="unrelated-scroller" />
                <RetainedPresentationSlotBinder slotId="slot-a" enabled visible windowGeometry={rectA}>
                    <div data-testid="slot-a">A</div>
                </RetainedPresentationSlotBinder>
                <RetainedPresentationSlotBinder slotId="slot-b" enabled visible windowGeometry={rectB}>
                    {slotBNode}
                </RetainedPresentationSlotBinder>
            </RetainedPresentationSlotsProvider>,
        ));

        await act(async () => {
            store.upsertPortalEntry({
                slotId: "slot-a",
                node: <div data-testid="slot-a">A</div>,
                geometry: rectA,
                visible: true,
                refreshGeometry: refreshA,
            });
        });

        expect(winScrollOptions.length).toBeGreaterThanOrEqual(1);
        for (const opt of winScrollOptions) {
            expect(typeof opt === "object" && opt !== null && opt.passive === true && opt.capture === true).toBe(true);
        }

        const overlay = container.querySelector<HTMLElement>("[data-testid=\"browser-presentation-portal-host\"]")!;
        const overlayRectSpy = vi.spyOn(overlay, "getBoundingClientRect");
        const unrelatedScroller = container.querySelector<HTMLElement>("[data-testid=\"unrelated-scroller\"]")!;

        overlayRectSpy.mockClear();
        for (let i = 0; i < 40; i += 1) {
            unrelatedScroller.dispatchEvent(new Event("scroll"));
        }
        // Unrelated scroller inside the app cannot move the root portal overlay.
        expect(overlayRectSpy.mock.calls.length).toBe(0);

        // Updating slot-a geometry must not re-measure overlay origin on every commit or re-render sibling slot-b.
        const rendersBefore = slotBRenders;
        overlayRectSpy.mockClear();
        for (let i = 1; i <= 10; i += 1) {
            await act(async () => {
                store.upsertPortalEntry({
                    slotId: "slot-a",
                    node: <div data-testid="slot-a">A</div>,
                    geometry: { x: 10 + i, y: 10, width: 200, height: 200 },
                    visible: true,
                    refreshGeometry: refreshA,
                });
            });
        }
        expect(overlayRectSpy.mock.calls.length).toBe(0);
        expect(slotBRenders).toBe(rendersBefore);
    });

    it("readCodeViewReadingLine and CodeLinesReadingAnchor binary-search 1000 rows in O(log N) layout reads", async () => {
        const scroller = document.createElement("div");
        scroller.style.overflowY = "auto";
        document.body.appendChild(scroller);
        cleanups.push(async () => { scroller.remove(); });
        Object.defineProperties(scroller, { clientHeight: { value: 200, configurable: true }, scrollHeight: { value: 20000, configurable: true } });
        scroller.scrollTop = 15000;
        scroller.getBoundingClientRect = () => ({ top: 0, bottom: 200, left: 0, right: 600, width: 600, height: 200, x: 0, y: 0, toJSON() {} } as DOMRect);

        const codeRoot = document.createElement("div");
        codeRoot.getBoundingClientRect = () => ({ top: -15000, bottom: 5000, left: 0, right: 600, width: 600, height: 20000, x: 0, y: -15000, toJSON() {} } as DOMRect);
        scroller.appendChild(codeRoot);

        let bcrCalls = 0;
        const ROW_COUNT = 1000;
        const ROW_H = 20;
        const lines: CodeLine[] = [];
        for (let i = 0; i < ROW_COUNT; i += 1) {
            const lineNum = i + 1;
            const row = document.createElement("div");
            row.id = `cv-line-${lineNum}`;
            row.setAttribute("data-code-line-kind", "context");
            row.setAttribute("data-code-line-new", String(lineNum));
            row.getBoundingClientRect = () => {
                bcrCalls += 1;
                const top = i * ROW_H - scroller.scrollTop;
                return { top, bottom: top + ROW_H, left: 0, right: 600, width: 600, height: ROW_H, x: 0, y: top, toJSON() {} } as DOMRect;
            };
            codeRoot.appendChild(row);
            lines.push({
                id: `line-${lineNum}`,
                sourceIndex: i,
                hunkIndex: null,
                kind: "context",
                oldLine: lineNum,
                newLine: lineNum,
                renderPrefixText: "",
                renderCodeText: `const x${lineNum} = ${lineNum};`,
                renderIsHeaderLine: false,
                selectable: true,
            });
        }

        const reading = readCodeViewReadingLine(codeRoot);
        expect(reading?.top.line).toBe(751);
        expect(reading?.top.offset).toBe(0);
        // Binary search over 1000 rows uses ~10-12 getBoundingClientRect calls, not 752.
        expect(bcrCalls).toBeLessThanOrEqual(25);

        // Now verify CodeLinesReadingAnchor capture + O(1) restore
        bcrCalls = 0;
        const hostContainer = document.createElement("div");
        document.body.appendChild(hostContainer);
        const reactRoot = createRoot(hostContainer);
        cleanups.push(async () => { await act(async () => reactRoot.unmount()); hostContainer.remove(); });

        const nextLines: CodeLine[] = [
            {
                id: "line-0",
                sourceIndex: 0,
                hunkIndex: null,
                kind: "add",
                oldLine: null,
                newLine: 1,
                renderPrefixText: "+",
                renderCodeText: "const inserted = 0;",
                renderIsHeaderLine: false,
                selectable: true,
            },
            ...lines.map((l, idx) => ({ ...l, sourceIndex: idx + 1, newLine: idx + 2 })),
        ];

        const qsaSpy = vi.spyOn(codeRoot, "querySelectorAll");
        await act(async () => reactRoot.render(
            <CodeLinesReadingAnchor lines={lines} viewId="cv" getRoot={() => codeRoot}><div /></CodeLinesReadingAnchor>,
        ));
        qsaSpy.mockClear();
        bcrCalls = 0;
        await act(async () => reactRoot.render(
            <CodeLinesReadingAnchor lines={nextLines} viewId="cv" getRoot={() => codeRoot}><div /></CodeLinesReadingAnchor>,
        ));
        expect(bcrCalls).toBeLessThanOrEqual(30);
        // restore() should use getElementById instead of a second querySelectorAll scan over 1000 rows.
        expect(qsaSpy.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it("PierreDiffScrollAnchor binary-searches 800 diff lines in O(log N) layout reads", async () => {
        const scroll = document.createElement("div");
        scroll.style.overflowY = "auto";
        document.body.appendChild(scroll);
        cleanups.push(async () => { scroll.remove(); });
        Object.defineProperties(scroll, { clientHeight: { value: 200, configurable: true }, scrollHeight: { value: 16000, configurable: true } });
        scroll.getBoundingClientRect = () => ({ top: 0, bottom: 200, left: 0, right: 600, width: 600, height: 200, x: 0, y: 0, toJSON() {} } as DOMRect);

        const contents = document.createElement("div");
        scroll.appendChild(contents);
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });

        const ROW_COUNT = 800;
        const oldLines = Array.from({ length: ROW_COUNT }, (_, i) => `line_${i + 1}`);
        const newLines = ["inserted_top", ...oldLines];
        const mkPatch = (ls: string[]) => `diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,${ls.length} +1,${ls.length} @@\n${ls.map(l => ` ${l}`).join("\n")}\n`;

        let bcrCalls = 0;
        function setLines(ls: string[]) {
            contents.replaceChildren(...ls.map((text, index) => {
                const line = document.createElement("div");
                line.dataset.line = String(index + 1);
                line.dataset.lineType = "context";
                line.textContent = text;
                line.getBoundingClientRect = () => {
                    bcrCalls += 1;
                    const top = index * 20 - scroll.scrollTop;
                    return { top, bottom: top + 20, height: 20, width: 500, left: 0, right: 500, x: 0, y: top, toJSON() {} } as DOMRect;
                };
                return line;
            }));
        }
        setLines(oldLines);
        const contentRef = { current: contents };
        function Boundary({ ls }: { ls: string[] }) {
            React.useLayoutEffect(() => { setLines(ls); }, [ls]);
            return null;
        }
        await act(async () => root.render(<PierreDiffScrollAnchor patch={mkPatch(oldLines)} containerRef={contentRef}><Boundary ls={oldLines} /></PierreDiffScrollAnchor>));
        scroll.scrollTop = 12005;
        bcrCalls = 0;
        await act(async () => root.render(<PierreDiffScrollAnchor patch={mkPatch(newLines)} containerRef={contentRef}><Boundary ls={newLines} /></PierreDiffScrollAnchor>));
        expect(scroll.scrollTop).toBe(12025);
        expect(bcrCalls).toBeLessThanOrEqual(30);
    });
});
