/** @vitest-environment jsdom */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const windowDimsSpy = vi.hoisted(() => vi.fn(() => ({ width: 1024, height: 800, scale: 1, fontScale: 1 })));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
            useWindowDimensions: windowDimsSpy,
        }
    );
});
vi.mock("react-native-unistyles", async () => (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("@/text", async () => (await import("@/dev/testkit/mocks/text")).createTextModuleMock({ translate: (k: string) => k }));

import { useKeyboardHeight } from "@/hooks/ui/useKeyboardHeight";
import { AgentInputChipPickerPopover } from "@/components/sessions/agentInput/components/AgentInputChipPickerPopover";
import { AgentInputContentPopover } from "@/components/sessions/agentInput/components/AgentInputContentPopover";
import { ExternalFileDropOutcomePill } from "@/components/ui/treeDragDrop/ui/ExternalFileDropOutcomePill";
import { SplitCanvasInputModalityProvider } from "@/components/appShell/splitCanvas/hooks/useSplitCanvasInputModality";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    windowDimsSpy.mockClear();
});

describe("W66-UI-CORE-P5 idle listener & closed popover cost contracts", () => {
    it("useKeyboardHeight shares ONE listener set across 12 concurrent callers and uses passive visualViewport scroll", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });

        const vvListeners = new Map<string, Array<{ fn: EventListener; opt: unknown }>>();
        const vv = {
            width: 390,
            height: 844,
            offsetTop: 0,
            addEventListener: vi.fn((type: string, fn: EventListener, opt?: unknown) => {
                const list = vvListeners.get(type) ?? [];
                list.push({ fn, opt });
                vvListeners.set(type, list);
            }),
            removeEventListener: vi.fn((type: string, fn: EventListener) => {
                const list = vvListeners.get(type);
                if (!list) return;
                const idx = list.findIndex(e => e.fn === fn);
                if (idx >= 0) list.splice(idx, 1);
            }),
        };
        Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
        const docAddSpy = vi.spyOn(document, "addEventListener");
        const winAddSpy = vi.spyOn(window, "addEventListener");

        function Consumer() {
            const h = useKeyboardHeight();
            return <span>{h}</span>;
        }
        await act(async () => root.render(
            <div>{Array.from({ length: 12 }, (_, i) => <Consumer key={i} />)}</div>,
        ));

        expect(vvListeners.get("scroll")?.length).toBe(1);
        expect(vvListeners.get("resize")?.length).toBe(1);
        const scrollOpt = vvListeners.get("scroll")?.[0]?.opt as AddEventListenerOptions | undefined;
        expect(typeof scrollOpt === "object" && scrollOpt !== null && scrollOpt.passive === true).toBe(true);

        const focusinCalls = docAddSpy.mock.calls.filter(([type]) => type === "focusin").length;
        const winResizeCalls = winAddSpy.mock.calls.filter(([type]) => type === "resize").length;
        expect(focusinCalls).toBe(1);
        expect(winResizeCalls).toBe(1);

        // Unmounting all consumers removes the shared listeners cleanly.
        await act(async () => root.render(<div />));
        expect(vvListeners.get("scroll")?.length ?? 0).toBe(0);
        expect(vvListeners.get("resize")?.length ?? 0).toBe(0);
    });

    it("closed composer popovers and idle ExternalFileDropOutcomePill do not subscribe to useWindowDimensions", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });

        windowDimsSpy.mockClear();
        const anchorRef = { current: null };
        await act(async () => root.render(
            <>
                <AgentInputChipPickerPopover
                    open={false}
                    anchorRef={anchorRef}
                    title="Model"
                    options={[]}
                    onSelect={() => {}}
                    onRequestClose={() => {}}
                />
                <AgentInputContentPopover
                    open={false}
                    anchorRef={anchorRef}
                    content={<div />}
                    onRequestClose={() => {}}
                />
                <ExternalFileDropOutcomePill
                    outcome={{ tone: "allowed", title: "Attached" }}
                    testID="ext-pill"
                />
            </>,
        ));

        expect(windowDimsSpy).toHaveBeenCalledTimes(0);
    });

    it("SplitCanvasInputModalityProvider registers touchstart passively", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });

        const touchOpts: unknown[] = [];
        const origAdd = window.addEventListener.bind(window);
        vi.spyOn(window, "addEventListener").mockImplementation(((type: string, fn: EventListenerOrEventListenerObject, opt?: unknown) => {
            if (type === "touchstart") touchOpts.push(opt);
            return origAdd(type, fn, opt as AddEventListenerOptions);
        }) as typeof window.addEventListener);

        await act(async () => root.render(
            <SplitCanvasInputModalityProvider enabled><div /></SplitCanvasInputModalityProvider>,
        ));

        expect(touchOpts.length).toBe(1);
        const opt = touchOpts[0] as AddEventListenerOptions | undefined;
        expect(typeof opt === "object" && opt !== null && opt.passive === true).toBe(true);
    });
});
