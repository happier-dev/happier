// @vitest-environment jsdom
import React from "react";
import { createStore } from "zustand/vanilla";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderScreen } from "@/dev/testkit";
import { scopeStorageSubscriptions } from "@/sync/domains/state/scopedStorage";
import { observeStoragePerformance } from "@/sync/store/storagePerformance";
import { SyncPerformanceTelemetry } from "@/sync/runtime/syncPerformanceTelemetry";
import type { StorageState } from "@/sync/store/types";
import {
    flushWebTranscriptPostReadWrites,
    invalidateScopedWebTranscriptScrollMetrics,
    resolveWebTranscriptScrollMetrics,
} from "@/components/sessions/transcript/webTranscriptScrollMetrics";
import {
    HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID,
    observeDocumentUnistylesFontMetrics,
} from "@/components/ui/text/webUnistylesFontOverrides";
import { isWebMobileHost } from "@/utils/platform/webMobileHeuristics";
import { paintWebStill } from "@/components/atmosphere/glyph/glyphPainter.web";
import type { GlyphFrame } from "@happier-dev/brand/glyph-scene";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe("W86 — Clean Live A20 Web/UI Flame Cost Contracts", () => {
    afterEach(() => {
        flushWebTranscriptPostReadWrites();
        invalidateScopedWebTranscriptScrollMetrics();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("F2 scopedStorage skips Proxy + selector re-evaluation when a component rerenders after an unrelated scoped sub-key changed", async () => {
        const raw = createStore<StorageState>(() => ({
            sessions: {
                s1: { id: "s1", seq: 1 },
                s2: { id: "s2", seq: 1 },
            },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(raw);
        const telemetry = new SyncPerformanceTelemetry({ enabled: false });
        const observed = observeStoragePerformance<StorageState>(scoped as any, telemetry);

        let selectorCalls = 0;
        const selectS1 = (state: StorageState) => {
            selectorCalls += 1;
            return (state.sessions as Record<string, any>).s1;
        };
        const scopeS1 = { sessions: ["s1"] as const };

        function Reader(_props: Readonly<{ tick: number }>) {
            const session = observed(selectS1, scopeS1);
            return React.createElement("View", null, String((session as any)?.seq ?? 0));
        }

        const screen = await renderScreen(<Reader tick={0} />);
        expect(selectorCalls).toBe(1);

        // Unrelated session s2 changes -> state.sessions is a new object, but state.sessions.s1 is identical.
        raw.setState((prev) => ({
            ...prev,
            sessions: {
                ...(prev.sessions as Record<string, any>),
                s2: { id: "s2", seq: 2 },
            },
        } as unknown as StorageState));

        // Parent rerenders Reader with tick=1..5 while s1 is unchanged.
        for (let tick = 1; tick <= 5; tick += 1) {
            await screen.update(<Reader tick={tick} />);
        }
        // BEFORE: scopedStorage.evaluate only checked root key state.sessions !== lastState.sessions
        // and fell through to Proxy + selector re-evaluation on every unrelated mutation!
        // AFTER: scoped sub-key fast path checks state.sessions.s1 === lastState.sessions.s1 -> 0 extra selector calls!
        expect(selectorCalls).toBe(1);

        // Real-change negative control: mutating s1 MUST invoke the selector and update rendered value.
        raw.setState((prev) => ({
            ...prev,
            sessions: {
                ...(prev.sessions as Record<string, any>),
                s1: { id: "s1", seq: 99 },
            },
        } as unknown as StorageState));
        await screen.update(<Reader tick={6} />);
        expect(selectorCalls).toBe(2);
        expect(screen.getTextContent()).toContain("99");
        await screen.unmount();
    });

    it("F5 webTranscriptScrollMetrics coalesces repeated same-frame reads outside explicit scopes to 1 DOM layout pass", () => {
        const rafQueue: Array<() => void> = [];
        vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });

        let layoutReads = 0;
        const el = document.createElement("div");
        document.body.appendChild(el);
        let scrollTop = 100;
        Object.defineProperties(el, {
            scrollTop: { configurable: true, get: () => { layoutReads += 1; return scrollTop; } },
            scrollHeight: { configurable: true, get: () => { layoutReads += 1; return 4000; } },
            clientHeight: { configurable: true, get: () => { layoutReads += 1; return 800; } },
        });

        try {
            // 10 same-frame calls outside withWebTranscriptScrollMetricsScope (e.g. ResizeObserver + telemetry + effects).
            const first = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win: window });
            for (let i = 0; i < 9; i += 1) {
                const next = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win: window });
                expect(next).toBe(first);
            }
            // BEFORE: 10 * 3 = 30 forced layout reads!
            // AFTER: 1 * 3 = 3 layout reads!
            expect(layoutReads).toBe(3);

            // Immediate invalidation observes live geometry without waiting for rAF.
            scrollTop = 250;
            invalidateScopedWebTranscriptScrollMetrics(el);
            const afterInvalidate = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win: window });
            expect(afterInvalidate?.scrollTop).toBe(250);
            expect(layoutReads).toBe(6);

            // Next animation frame boundary clears the frame cache automatically.
            for (const cb of rafQueue.splice(0)) cb();
            scrollTop = 400;
            const nextFrame = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win: window });
            expect(nextFrame?.scrollTop).toBe(400);
            expect(layoutReads).toBe(9);
        } finally {
            el.remove();
        }
    });

    it("F8 webUnistylesFontOverrides appends new rules incrementally without O(N^2) textContent reads or full rebuilds", async () => {
        const existing = document.getElementById(HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID);
        existing?.remove();

        const overrideStyle = document.createElement("style");
        overrideStyle.id = HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID;
        overrideStyle.textContent = "[data-happier-ui-font-scaling=\"disabled\"] { --happier-ui-font-scale: 1; }\n";
        document.head.appendChild(overrideStyle);

        const textContentDesc = Object.getOwnPropertyDescriptor(Node.prototype, "textContent")!;
        let textContentReads = 0;
        let textContentWrites = 0;
        Object.defineProperty(overrideStyle, "textContent", {
            configurable: true,
            get() {
                textContentReads += 1;
                return textContentDesc.get!.call(this);
            },
            set(value: string) {
                textContentWrites += 1;
                textContentDesc.set!.call(this, value);
            },
        });

        const unistylesSheetEl = document.createElement("style");
        document.head.appendChild(unistylesSheetEl);
        const stop = observeDocumentUnistylesFontMetrics(document);
        try {
            // Reset counters after initial setup scan.
            textContentReads = 0;
            textContentWrites = 0;

            const sheet = unistylesSheetEl.sheet!;
            for (let i = 0; i < 60; i += 1) {
                sheet.insertRule(`.unistyles_w86_${i} { font-size: ${12 + (i % 6)}px; line-height: 20px; }`, sheet.cssRules.length);
                // Flush microtask per rule to simulate incremental screen mounts across navigations.
                await Promise.resolve();
            }

            // BEFORE: 60 full textContent reads + 60 full O(N^2) textContent overwrites!
            // AFTER: 0 textContent reads and 0 full textContent overwrites (incremental text node appends)!
            expect(textContentReads).toBe(0);
            expect(textContentWrites).toBe(0);

            const finalCss = textContentDesc.get!.call(overrideStyle) as string;
            expect(finalCss).toContain(".unistyles_w86_0 { font-size: calc(12px * var(--happier-ui-font-scale)) !important;");
            expect(finalCss).toContain(".unistyles_w86_59 {");
        } finally {
            stop();
            unistylesSheetEl.remove();
            overrideStyle.remove();
        }
    });

    it("F9 webMobileHeuristics caches navigator WebIDL reads per navigator object without breaking stubbed tests", () => {
        let uaReads = 0;
        let uadReads = 0;
        const navProto = {};
        Object.defineProperties(navProto, {
            userAgent: {
                get() {
                    uaReads += 1;
                    return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/145.0.0.0";
                },
            },
            userAgentData: {
                get() {
                    uadReads += 1;
                    return { mobile: false, platform: "Linux" };
                },
            },
            maxTouchPoints: {
                get: () => 0,
            },
        });
        const nav = Object.create(navProto);
        vi.stubGlobal("navigator", nav);

        for (let i = 0; i < 100; i += 1) {
            expect(isWebMobileHost()).toBe(false);
        }
        // BEFORE: 200 userAgent reads + 200 userAgentData reads!
        // AFTER: 1 read per prototype-backed navigator instance!
        expect(uaReads).toBe(1);
        expect(uadReads).toBe(1);

        // Replacing navigator (as unit tests do via vi.stubGlobal) must immediately reflect the new navigator.
        vi.stubGlobal("navigator", {
            userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
            maxTouchPoints: 5,
        });
        expect(isWebMobileHost()).toBe(true);
    });

    it("F10 glyphPainter.web avoids offscreen composed-canvas allocation and full blit for uncacheable oversized frames", () => {
        const createdCanvases: Array<{ width: number; height: number; maxWidth: number; maxHeight: number; drawImageCalls: number }> = [];
        const makeCanvas = (): HTMLCanvasElement => {
            const rec = { width: 0, height: 0, maxWidth: 0, maxHeight: 0, drawImageCalls: 0 };
            const canvas = {
                get width() { return rec.width; },
                set width(v: number) { rec.width = v; if (v > rec.maxWidth) rec.maxWidth = v; },
                get height() { return rec.height; },
                set height(v: number) { rec.height = v; if (v > rec.maxHeight) rec.maxHeight = v; },
                ownerDocument: doc,
                getContext(kind: string) {
                    if (kind !== "2d") return null;
                    return {
                        canvas,
                        globalCompositeOperation: "source-over",
                        fillStyle: "#000",
                        createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
                        putImageData() {},
                        drawImage() { rec.drawImageCalls += 1; },
                        clearRect() {},
                        save() {},
                        restore() {},
                        beginPath() {},
                        arc() {},
                        clip() {},
                        createPattern: () => "#fff",
                        fillRect() {},
                    };
                },
            } as unknown as HTMLCanvasElement;
            createdCanvases.push(rec);
            return canvas;
        };
        const doc = { createElement: () => makeCanvas() } as unknown as Document;

        const target = makeCanvas();
        const targetRecord = createdCanvases[0]!;
        // Frame dimensions 4096x4097 * 4 bytes > 64 MiB MAX_STILL_CACHE_BYTES -> uncacheable.
        const oversizedFrame: GlyphFrame = {
            width: 4096,
            height: 4097,
            grid: { cell: [8, 16], cols: 1, rows: 1, origin: [0, 0] },
            sprites: {
                at: new Uint16Array([8, 8]),
                glyph: new Uint8Array([1]),
                rgba: new Uint8Array([255, 255, 255, 255]),
            },
            field: null,
            body: null,
        };
        const atlas = { width: 256, height: 16, pixels: new Uint8Array(256 * 16 * 4).fill(200) };

        paintWebStill(target, oversizedFrame, atlas, "oversized-scene");
        // BEFORE: allocates 3 offscreen canvases (composed + scratch) and calls target.drawImage(composed, 0, 0)!
        // AFTER: renders directly into target without allocating an extra composed canvas or redundant blit!
        // Note: target itself receives 1 sprite blit from rasterSprites, NOT an extra composed blit.
        expect(createdCanvases.filter((c) => c !== targetRecord && c.maxWidth === 4096 && c.maxHeight === 4097)).toHaveLength(0);
        expect(targetRecord.drawImageCalls).toBe(0);
    });
});
