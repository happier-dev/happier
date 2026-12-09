import * as React from "react";
import renderer, { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { View } from "react-native";

vi.mock("react-native", async () => {
    const { createReactNativeWebMock } = await import("@/dev/testkit/mocks/reactNative");
    return createReactNativeWebMock();
});
vi.mock("react-native-unistyles", async () =>
    (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock(),
);
vi.mock("@/text", async () =>
    (await import("@/dev/testkit/mocks/text")).createTextModuleMock({
        translate: (key: string) => key,
    }),
);
vi.mock("expo-linear-gradient", () => ({ LinearGradient: "LinearGradient" }));
vi.mock("@react-native-masked-view/masked-view", () => ({ default: "MaskedView" }));

const { AgentInputScrollableChipRow } = await import("./AgentInputScrollableChipRow");

describe("W60-UI-P4 AgentInputScrollableChipRow web getBoundingClientRect cost contract", () => {
    it("skips all getBoundingClientRect calls on non-overflowing web rails and measures each chip at most once when overflowing", async () => {
        let hostRectReads = 0;
        let chipRectReads = 0;

        const makeChips = (count: number, chipWidth: number) =>
            Array.from({ length: count }, (_, idx) => ({
                getBoundingClientRect: () => {
                    chipRectReads += 1;
                    const left = idx * (chipWidth + 10);
                    return { left, right: left + chipWidth, width: chipWidth, top: 0, bottom: 32, height: 32 };
                },
            }));

        const scrollNode: any = {
            clientWidth: 800,
            clientHeight: 36,
            scrollWidth: 420,
            scrollLeft: 0,
            addEventListener: () => {},
            removeEventListener: () => {},
            ownerDocument: { addEventListener: () => {}, removeEventListener: () => {} },
            getBoundingClientRect: () => {
                hostRectReads += 1;
                return { left: 0, right: 800, width: 800, top: 0, bottom: 36, height: 36 };
            },
            firstElementChild: {
                children: makeChips(10, 40),
            },
        };

        const originalRaf = (globalThis as any).requestAnimationFrame;
        const originalCaf = (globalThis as any).cancelAnimationFrame;
        const originalRO = (globalThis as any).ResizeObserver;
        const rafQueue: Array<() => void> = [];
        let roCallback: (() => void) | null = null;
        (globalThis as any).requestAnimationFrame = (cb: () => void) => {
            rafQueue.push(cb);
            return rafQueue.length;
        };
        (globalThis as any).cancelAnimationFrame = () => {};
        (globalThis as any).ResizeObserver = class {
            constructor(cb: () => void) {
                roCallback = cb;
            }
            observe() {}
            disconnect() {}
        };

        try {
            let tree!: renderer.ReactTestRenderer;
            await act(async () => {
                tree = renderer.create(
                    <AgentInputScrollableChipRow indicatorColor="#888">
                        <View />
                    </AgentInputScrollableChipRow>,
                    {
                        createNodeMock: (element) =>
                            (element.props as { accessibilityRole?: unknown } | undefined)?.accessibilityRole === "toolbar" ? scrollNode : {},
                    },
                );
            });

            // 1. Non-overflowing wide desktop rail (scrollWidth=420 <= clientWidth=800): ZERO getBoundingClientRect calls across rAF + 2x ResizeObserver!
            await act(async () => {
                while (rafQueue.length > 0) rafQueue.shift()?.();
                roCallback?.();
                roCallback?.();
            });
            expect(hostRectReads).toBe(0);
            expect(chipRectReads).toBe(0);

            // 2. Overflowing rail (10 chips * 60px = 690px > clientWidth=300): each chip measured ONCE (10, not 20!) + 1 host read
            scrollNode.clientWidth = 300;
            scrollNode.scrollWidth = 714;
            scrollNode.scrollLeft = 0;
            scrollNode.firstElementChild = { children: makeChips(10, 60) };
            await act(async () => {
                roCallback?.();
            });
            expect(hostRectReads).toBe(1);
            expect(chipRectReads).toBe(10);

            await act(async () => {
                tree.unmount();
            });
        } finally {
            (globalThis as any).requestAnimationFrame = originalRaf;
            (globalThis as any).cancelAnimationFrame = originalCaf;
            (globalThis as any).ResizeObserver = originalRO;
        }
    });
});
