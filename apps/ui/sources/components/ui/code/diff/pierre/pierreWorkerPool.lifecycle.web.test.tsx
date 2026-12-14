// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { storage } from "@/sync/domains/state/storageStore";
import { BrowserWorker } from "./pierreWorkerTestHelpers";
import { PierreDiffViewer } from "./PierreDiffViewer.web";
import { usePierreDiffRendererPreload } from "./pierreRendererLoader.web";
import { AttachedLanguages, hasResolvedThemes, isHighlighterLoaded, ResolvedLanguages } from "@pierre/diffs";
import { HAPPIER_PIERRE_THEME_IDS } from "./pierreThemeRegistry.web";
import { getPierreDiffWorkerPool, getPierreDiffWorkerPoolFailed } from "./pierreWorkerPool.web";

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock("react-native-unistyles", async () => (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("@/text", async () => (await import("@/dev/testkit/mocks/text")).createTextModuleMock());

const SAMPLE_DIFF = [
    "--- a/sample.txt",
    "+++ b/sample.txt",
    "@@ -1 +1 @@",
    "-oldValue",
    "+newValue",
].join("\n");

let originalReplaceSync: PropertyDescriptor | undefined;
let originalSettings: ReturnType<typeof storage.getState>["settings"];

beforeEach(() => {
    BrowserWorker.reset();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("Worker", BrowserWorker);
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal("cancelAnimationFrame", (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
    originalReplaceSync = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, "replaceSync");
    Object.defineProperty(CSSStyleSheet.prototype, "replaceSync", { configurable: true, value() {} });
    originalSettings = storage.getState().settings;
    storage.setState({
        settings: {
            ...originalSettings,
            filesDiffPresentationStyle: "unified",
            filesDiffRendererMode: "pierre",
        },
    });
    vi.spyOn(console, "debug").mockImplementation(() => {});
});

afterEach(async () => {
    storage.setState({ settings: originalSettings });
    if (originalReplaceSync) {
        Object.defineProperty(CSSStyleSheet.prototype, "replaceSync", originalReplaceSync);
    } else {
        Reflect.deleteProperty(CSSStyleSheet.prototype, "replaceSync");
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    BrowserWorker.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Pierre worker pool consumer-driven lifecycle teardown", () => {
    it("terminates idle diff workers when active mounted PierreDiffViewer consumers drop to 0 and recreates on demand", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);

        try {
            await React.act(async () => {
                root.render(
                    <>
                        <PierreDiffViewer mode="unified" filePath="a.txt" virtualized={false} unifiedDiff={SAMPLE_DIFF} />
                        <PierreDiffViewer mode="unified" filePath="b.txt" virtualized={false} unifiedDiff={SAMPLE_DIFF} />
                    </>,
                );
            });

            const liveWorkersAfterTwoMounts = BrowserWorker.instances.filter((w) => !w.terminated);
            expect(liveWorkersAfterTwoMounts.length).toBeGreaterThan(0);

            // Unmounting one of two viewers must keep the shared pool alive.
            await React.act(async () => {
                root.render(
                    <PierreDiffViewer mode="unified" filePath="a.txt" virtualized={false} unifiedDiff={SAMPLE_DIFF} />,
                );
            });
            await Promise.resolve();
            expect(liveWorkersAfterTwoMounts.every((w) => !w.terminated)).toBe(true);

            // Unmounting the final viewer must release all idle workers deterministically (no TTL timers).
            await React.act(async () => {
                root.render(null);
            });
            await Promise.resolve();

            expect(
                BrowserWorker.instances.every((w) => w.terminated),
                "all Pierre diff workers must terminate when mounted diff consumers drop to 0",
            ).toBe(true);
            expect(getPierreDiffWorkerPoolFailed("unified")).toBe(false);

            // Remounting a viewer lazily recreates a healthy pool on demand.
            const countBeforeRemount = BrowserWorker.instances.length;
            await React.act(async () => {
                root.render(
                    <PierreDiffViewer mode="unified" filePath="c.txt" virtualized={false} unifiedDiff={SAMPLE_DIFF} />,
                );
            });
            const newLiveWorkers = BrowserWorker.instances.slice(countBeforeRemount).filter((w) => !w.terminated);
            expect(newLiveWorkers.length).toBeGreaterThan(0);
        } finally {
            await React.act(async () => root.unmount());
            await Promise.resolve();
            host.remove();
        }
    });

    it("releases idle preloaded workers when usePierreDiffRendererPreload deactivates without poisoning failure state during in-flight init", async () => {
        BrowserWorker.holdInitialization = true;

        function PreloadHost(props: Readonly<{ enabled: boolean }>) {
            usePierreDiffRendererPreload(props.enabled);
            return null;
        }

        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);

        try {
            await React.act(async () => root.render(<PreloadHost enabled={true} />));
            await vi.waitFor(() => expect(BrowserWorker.instances.filter((w) => !w.terminated).length).toBeGreaterThan(0));

            // Disable preload while worker initialization is still in-flight.
            await React.act(async () => root.render(<PreloadHost enabled={false} />));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(
                BrowserWorker.instances.every((w) => w.terminated),
                "preloaded workers must terminate when preloader deactivates with 0 viewers",
            ).toBe(true);
            expect(
                getPierreDiffWorkerPoolFailed("unified"),
                "tearing down an initializing pool on unmount must not mark the pool permanently failed",
            ).toBe(false);
            expect(console.debug).not.toHaveBeenCalled();
        } finally {
            await React.act(async () => root.unmount());
            await Promise.resolve();
            host.remove();
        }
    });

    it("tears down the previous presentation style pool when switching split -> unified", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);

        try {
            await React.act(async () => {
                root.render(
                    <PierreDiffViewer
                        mode="unified"
                        filePath="a.txt"
                        presentationStyleOverride="split"
                        virtualized={false}
                        unifiedDiff={SAMPLE_DIFF}
                    />,
                );
            });

            const splitWorkers = BrowserWorker.instances.filter((w) => !w.terminated);
            expect(splitWorkers.length).toBe(2);

            await React.act(async () => {
                root.render(
                    <PierreDiffViewer
                        mode="unified"
                        filePath="a.txt"
                        presentationStyleOverride="unified"
                        virtualized={false}
                        unifiedDiff={SAMPLE_DIFF}
                    />,
                );
            });
            await Promise.resolve();

            expect(splitWorkers.every((w) => w.terminated)).toBe(true);
            const unifiedWorkers = BrowserWorker.instances.filter((w) => !w.terminated);
            expect(unifiedWorkers.length).toBe(1);
        } finally {
            await React.act(async () => root.unmount());
            await Promise.resolve();
            host.remove();
        }
    });

    it("releases @pierre/diffs main-thread shared highlighter and resolved caches on idle while keeping workers on shiki-wasm", async () => {
        const postMessageSpy = vi.spyOn(BrowserWorker.prototype, "postMessage");
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);

        try {
            await React.act(async () => {
                root.render(
                    <PierreDiffViewer mode="unified" filePath="sample.txt" virtualized={false} unifiedDiff={SAMPLE_DIFF} />,
                );
            });

            await vi.waitFor(() => {
                expect(getPierreDiffWorkerPool({ style: "unified" })?.isInitialized()).toBe(true);
            });

            const initMessages = postMessageSpy.mock.calls
                .map((call) => call[0] as { type?: string; preferredHighlighter?: string })
                .filter((msg) => msg?.type === "initialize");
            expect(initMessages.length).toBeGreaterThan(0);
            expect(
                initMessages.every((msg) => msg.preferredHighlighter === "shiki-wasm"),
                "off-thread Pierre diff workers must keep shiki-wasm highlighting",
            ).toBe(true);
            expect(isHighlighterLoaded()).toBe(true);

            const resolvedThemes = Object.values(HAPPIER_PIERRE_THEME_IDS)
                .filter(name => hasResolvedThemes([name], "shiki-js"));
            expect(resolvedThemes.length).toBeGreaterThan(0);

            // Unmounting the final viewer must dispose @pierre/diffs main-thread shared highlighter & resolved caches.
            await React.act(async () => {
                root.render(null);
            });
            await vi.waitFor(() => {
                expect(isHighlighterLoaded(), "main-thread shared highlighter must dispose when idle").toBe(false);
            });
            expect(ResolvedLanguages.size, "resolved languages cache must clear on idle").toBe(0);
            expect(AttachedLanguages.size, "attached languages cache must clear on idle").toBe(0);
            expect(resolvedThemes.filter(name => hasResolvedThemes([name], "shiki-js")),
                "the resolved theme cache must clear on idle").toEqual([]);

            // Immediately remounting after idle disposal must cleanly recreate a healthy pool and highlighter.
            await React.act(async () => {
                root.render(
                    <PierreDiffViewer mode="unified" filePath="remount.txt" virtualized={false} unifiedDiff={SAMPLE_DIFF} />,
                );
            });
            await vi.waitFor(() => {
                expect(getPierreDiffWorkerPool({ style: "unified" })?.isInitialized()).toBe(true);
                expect(isHighlighterLoaded()).toBe(true);
            });
            expect(getPierreDiffWorkerPoolFailed("unified")).toBe(false);
        } finally {
            await React.act(async () => root.unmount());
            await Promise.resolve();
            host.remove();
        }
    });
});
