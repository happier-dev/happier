import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hideAsyncMock = vi.fn<() => Promise<void>>(async () => {});
const recordAppPhaseMock = vi.fn();

vi.mock("expo-splash-screen", () => ({
    hideAsync: () => hideAsyncMock(),
}));

vi.mock("@/sync/runtime/syncPerformanceTelemetry", () => ({
    syncPerformanceTelemetry: {
        recordAppPhase: (...args: unknown[]) => recordAppPhaseMock(...args),
    },
}));

describe("scheduleHideAppSplashOnNextFrame (E2b)", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        hideAsyncMock.mockReset().mockResolvedValue(undefined);
        recordAppPhaseMock.mockReset();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("releases splash on the next animation frame instead of a 100ms timeout and cancels cleanly on unmount", async () => {
        const { scheduleHideAppSplashOnNextFrame } = await import("./hideAppSplash");
        expect(typeof scheduleHideAppSplashOnNextFrame).toBe("function");

        const frames = new Map<number, FrameRequestCallback>();
        let nextId = 1;
        const rafMock = vi.fn((cb: FrameRequestCallback) => {
            const id = nextId++;
            frames.set(id, cb);
            return id;
        });
        const cafMock = vi.fn((id: number) => {
            frames.delete(id);
        });
        vi.stubGlobal("requestAnimationFrame", rafMock);
        vi.stubGlobal("cancelAnimationFrame", cafMock);

        const cancelEarly = scheduleHideAppSplashOnNextFrame();
        expect(rafMock).toHaveBeenCalledTimes(1);
        cancelEarly();
        expect(cafMock).toHaveBeenCalledTimes(1);
        expect(frames.size).toBe(0);
        expect(hideAsyncMock).not.toHaveBeenCalled();

        hideAsyncMock.mockRejectedValueOnce(new Error("already hidden"));
        const cancel = scheduleHideAppSplashOnNextFrame();
        expect(rafMock).toHaveBeenCalledTimes(2);
        const [[frameId, callback]] = [...frames.entries()];
        frames.delete(frameId);
        callback(16);
        await Promise.resolve();
        await Promise.resolve();
        expect(hideAsyncMock).toHaveBeenCalledTimes(1);
        cancel();

        const layoutSource = fs.readFileSync(path.resolve(process.cwd(), "sources/app/_layout.tsx"), "utf8");
        expect(layoutSource).toContain("scheduleHideAppSplashOnNextFrame");
        expect(layoutSource).not.toMatch(/setTimeout\(\s*\(\)\s*=>\s*\{\s*hideAppSplash\(\);\s*\}\s*,\s*100\s*\)/);
    });
});
