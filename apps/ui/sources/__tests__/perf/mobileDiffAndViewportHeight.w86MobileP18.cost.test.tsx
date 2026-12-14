import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react-test-renderer";
import { renderScreen, standardCleanup } from "@/dev/testkit";

const dimListeners = vi.hoisted(() => new Set<(event: { window: { width: number; height: number; scale: number; fontScale: number } }) => void>());
const currentWindow = vi.hoisted(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 }));
const dimProbes = vi.hoisted(() => ({
  addListenerCalls: 0,
  useWindowDimensionsCalls: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
            Dimensions: {
                get: (dim: "window" | "screen") => (dim === "window" ? { ...currentWindow } : { ...currentWindow }),
                addEventListener: (_type: string, handler: (event: { window: typeof currentWindow }) => void) => {
                dimProbes.addListenerCalls += 1;
                dimListeners.add(handler);
                return {
                  remove: () => {
                    dimListeners.delete(handler);
                  },
                };
              },
            },
            useWindowDimensions: () => {
              dimProbes.useWindowDimensionsCalls += 1;
              const [win, setWin] = React.useState(() => ({ ...currentWindow }));
              React.useEffect(() => {
                const listener = (event: { window: typeof currentWindow }) => setWin({ ...event.window });
                dimListeners.add(listener);
                return () => {
                  dimListeners.delete(listener);
                };
              }, []);
              return win;
            },
        }
    );
});

function emitWindowChange(next: Partial<typeof currentWindow>) {
  Object.assign(currentWindow, next);
  const snapshot = { ...currentWindow };
  for (const listener of [...dimListeners]) {
    listener({ window: snapshot });
  }
}

describe("w86-mobile-p18 diff virtualization row scan & narrow window-height/width hooks", () => {
  beforeEach(() => {
    dimListeners.clear();
    Object.assign(currentWindow, { width: 390, height: 844, scale: 3, fontScale: 1 });
    dimProbes.addListenerCalls = 0;
    dimProbes.useWindowDimensionsCalls = 0;
  });

  afterEach(async () => {
    await standardCleanup();
  });

  it("resolveInlineDiffRowVirtualization matches resolveInlineDiffVirtualization without joining rows into a giant string", async () => {
    const mod = await import("@/components/ui/code/diff/resolveInlineDiffVirtualization");
    expect(typeof (mod as any).resolveInlineDiffRowVirtualization).toBe("function");

    const rows = Array.from({ length: 500 }, (_, i) => ({ text: `line-${i}: ${"x".repeat(40)}` }));
    const cases = [
      { rows: [], lineThreshold: 100, byteThreshold: 1000 },
      { rows: rows.slice(0, 10), lineThreshold: 100, byteThreshold: 100_000 },
      { rows: rows.slice(0, 150), lineThreshold: 100, byteThreshold: 100_000 },
      { rows: rows.slice(0, 25), lineThreshold: 500, byteThreshold: 500 },
      { rows: [{ text: "a\nb\nc\nd\ne" }], lineThreshold: 4, byteThreshold: 1000 },
    ];

    for (const c of cases) {
      const expected = mod.resolveInlineDiffVirtualization({
        unifiedDiff: c.rows.map((r) => r.text).join("\n"),
        oldText: null,
        newText: null,
        lineThreshold: c.lineThreshold,
        byteThreshold: c.byteThreshold,
      });
      const actual = (mod as any).resolveInlineDiffRowVirtualization(c);
      expect(actual).toBe(expected);
    }
  });

  it("useWindowHeight(false) attaches 0 listeners, useWindowHeight(true) ignores width jitter, and useWindowWidthAndFontScale ignores keyboard height jitter", async () => {
    const mod = await import("@/utils/platform/useWindowHeight");

    let disabledRenders = 0;
    let heightOnlyRenders = 0;
    let widthFsRenders = 0;
    let latestHeight = 0;
    let latestWidthFs = { width: 0, fontScale: 0 };

    function Probe() {
      const Disabled = () => {
        disabledRenders += 1;
        mod.useWindowHeight(false);
        return null;
      };
      const HeightOnly = () => {
        heightOnlyRenders += 1;
        latestHeight = mod.useWindowHeight(true);
        return null;
      };
      const WidthFs = () => {
        widthFsRenders += 1;
        latestWidthFs = mod.useWindowWidthAndFontScale();
        return null;
      };
      return (
        <>
          <Disabled />
          <HeightOnly />
          <WidthFs />
        </>
      );
    }

    const screen = await renderScreen(<Probe />);
    expect(dimProbes.useWindowDimensionsCalls).toBe(0);
    // Only HeightOnly + WidthFs subscribe (Disabled attaches 0 listeners)
    expect(dimProbes.addListenerCalls).toBe(2);
    expect(disabledRenders).toBe(1);
    expect(heightOnlyRenders).toBe(1);
    expect(widthFsRenders).toBe(1);

    // 15 soft-keyboard height jitter ticks (844 <-> 510): WidthFs & Disabled must get 0 extra renders
    await act(async () => {
      for (let i = 0; i < 15; i += 1) {
        emitWindowChange({ height: i % 2 === 0 ? 510 : 844 });
      }
    });
    expect(disabledRenders).toBe(1);
    expect(widthFsRenders).toBe(1);
    expect(latestHeight).toBe(510);

    // 15 width jitter ticks: HeightOnly & Disabled must get 0 extra renders
    const heightRendersBeforeWidth = heightOnlyRenders;
    await act(async () => {
      for (let i = 0; i < 15; i += 1) {
        emitWindowChange({ width: i % 2 === 0 ? 430 : 390 });
      }
    });
    expect(disabledRenders).toBe(1);
    expect(heightOnlyRenders).toBe(heightRendersBeforeWidth);
    expect(latestWidthFs.width).toBe(430);

    await screen.unmount();
  });

  it("useProseViewport does not subscribe to window Dimensions when diff is below virtualization threshold", async () => {
    const { useProseViewport } = await import("@/components/ui/code/diff/prose/useProseViewport");
    let renders = 0;
    const smallRows = [{ text: "hello" }, { text: "world" }];
    function SmallProse() {
      renders += 1;
      useProseViewport(smallRows);
      return null;
    }

    const screen = await renderScreen(<SmallProse />);
    expect(renders).toBe(1);
    expect(dimProbes.useWindowDimensionsCalls).toBe(0);
    expect(dimProbes.addListenerCalls).toBe(0);

    await act(async () => {
      for (let i = 0; i < 15; i += 1) {
        emitWindowChange({ height: i % 2 === 0 ? 510 : 844, width: i % 2 === 0 ? 410 : 390 });
      }
    });
    expect(renders).toBe(1);
    await screen.unmount();
  });
});
