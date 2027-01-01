import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearSessionTranscriptDerivedCachesForSession } from "@/sync/runtime/sessionTranscriptDerivedCaches";

const skiaHoisted = vi.hoisted(() => ({
    liveFullResHandles: 0,
    peakFullResHandles: 0,
    liveFullResAtEncode: -1,
    disposedDataCount: 0,
    dataObjects: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
    failMakeImage: false,
}));

vi.mock("@/components/stream/renderers/webview/bundle.generated", () => ({
    requireStreamWebViewBundleAsset: () => "stream-webview-retention-asset",
    STREAM_WEBVIEW_BUNDLE_BYTES: 32,
}));
vi.mock("expo-asset", () => ({
    Asset: {
        fromModule: (asset: unknown) => ({
            localUri: typeof asset === "string" ? `file:///app/assets/${asset}` : "file:///inter.ttf",
            downloadAsync: async () => {},
        }),
    },
}));

vi.mock("@shopify/react-native-skia", () => {
    const trackFullRes = () => {
        let disposed = false;
        skiaHoisted.liveFullResHandles += 1;
        if (skiaHoisted.liveFullResHandles > skiaHoisted.peakFullResHandles) {
            skiaHoisted.peakFullResHandles = skiaHoisted.liveFullResHandles;
        }
        return () => {
            if (disposed) return;
            disposed = true;
            skiaHoisted.liveFullResHandles -= 1;
        };
    };

    const makeImage = (width: number, height: number, trackFull: boolean) => {
        const release = trackFull ? trackFullRes() : () => {};
        return {
            width: () => width,
            height: () => height,
            readPixels: (_x: number, _y: number, info: { width: number; height: number }) =>
                new Uint8Array(info.width * info.height * 4),
            encodeToBytes: () => {
                skiaHoisted.liveFullResAtEncode = skiaHoisted.liveFullResHandles;
                return new Uint8Array([137, 80, 78, 71]);
            },
            dispose: vi.fn(release),
        };
    };

    const makeSurface = (width: number, height: number) => {
        const release = trackFullRes();
        return {
            getCanvas: () => ({
                drawImageRect: vi.fn(),
                drawImage: vi.fn(),
                drawPath: vi.fn(),
                drawText: vi.fn(),
                translate: vi.fn(),
            }),
            flush: vi.fn(),
            makeImageSnapshot: () => makeImage(width, height, true),
            dispose: vi.fn(release),
        };
    };

    return {
        AlphaType: { Unpremul: 0 },
        BlendMode: { Src: 1 },
        ColorType: { RGBA_8888: 0 },
        FilterMode: { Nearest: 0, Linear: 1 },
        MipmapMode: { None: 0 },
        ImageFormat: { PNG: 0 },
        Canvas: "SkiaCanvas",
        Image: "SkiaImage",
        Skia: {
            Data: {
                fromURI: async () => {
                    const obj = { dispose: vi.fn(() => { skiaHoisted.disposedDataCount += 1; }) };
                    skiaHoisted.dataObjects.push(obj);
                    return obj;
                },
                fromBytes: () => {
                    const obj = { dispose: vi.fn(() => { skiaHoisted.disposedDataCount += 1; }) };
                    skiaHoisted.dataObjects.push(obj);
                    return obj;
                },
            },
            Image: {
                MakeImageFromEncoded: () => makeImage(4032, 3024, true),
                MakeImage: (_info: { width: number; height: number }) => {
                    if (skiaHoisted.failMakeImage) throw new Error("native-make-image-failed");
                    return makeImage(_info.width, _info.height, false);
                },
            },
            Surface: {
                Make: (w: number, h: number) => makeSurface(w, h),
            },
            Paint: () => ({
                setBlendMode: vi.fn(),
                setColor: vi.fn(),
                setStrokeWidth: vi.fn(),
                setStyle: vi.fn(),
                setStrokeCap: vi.fn(),
                setStrokeJoin: vi.fn(),
                setAntiAlias: vi.fn(),
                dispose: vi.fn(),
            }),
            Path: { MakeFromSVGString: () => ({ dispose: vi.fn() }) },
            SVG: { MakeFromData: () => null },
            Typeface: { MakeFreeTypeFaceFromData: () => ({ dispose: vi.fn() }) },
            Font: () => ({ measureText: () => ({ width: 10, height: 10 }), dispose: vi.fn() }),
            Color: () => 0,
            XYWHRect: (x: number, y: number, w: number, h: number) => ({ x, y, w, h }),
            PaintStyle: { Fill: 0, Stroke: 1 },
            StrokeCap: { Round: 1 },
            StrokeJoin: { Round: 1 },
        },
    };
});

describe("W54-C UI Web & Mobile Hermes heap & retention contracts", () => {
    beforeEach(() => {
        skiaHoisted.liveFullResHandles = 0;
        skiaHoisted.peakFullResHandles = 0;
        skiaHoisted.liveFullResAtEncode = -1;
        skiaHoisted.disposedDataCount = 0;
        skiaHoisted.dataObjects.length = 0;
        skiaHoisted.failMakeImage = false;
    });

    it("evicts forkedTranscriptSnapshot entries when clearSessionTranscriptDerivedCachesForSession runs for child or ancestor", async () => {
        const { getForkedTranscriptSnapshotCached } = await import("./forkedTranscriptSnapshot");

        const makeMsg = (id: string, seq: number): any => ({
            id,
            kind: "user-text",
            seq,
            createdAt: seq * 1000,
            text: `msg-${id}`,
        });

        const baseState: any = {
            sessions: {
                "parent-1": { id: "parent-1", metadata: {} },
                "child-1": {
                    id: "child-1",
                    metadata: { forkV1: { v: 1, parentSessionId: "parent-1", parentCutoffSeqInclusive: 1 } },
                },
            },
            sessionMessages: {
                "parent-1": {
                    isLoaded: true,
                    messagesVersion: 1,
                    messageIdsOldestFirst: ["p1"],
                    messagesById: { p1: makeMsg("p1", 1) },
                    reducerState: {},
                },
                "child-1": {
                    isLoaded: true,
                    messagesVersion: 1,
                    messageIdsOldestFirst: ["c1"],
                    messagesById: { c1: makeMsg("c1", 2) },
                    reducerState: {},
                },
            },
        };

        const first = getForkedTranscriptSnapshotCached(baseState, "child-1");
        expect(first).not.toBeNull();
        expect(getForkedTranscriptSnapshotCached(baseState, "child-1")).toBe(first);

        // Evicting child-1 must release the cached snapshot (next read recomputes a fresh object).
        clearSessionTranscriptDerivedCachesForSession("child-1");
        const afterChildEvict = getForkedTranscriptSnapshotCached(baseState, "child-1");
        expect(afterChildEvict).not.toBe(first);

        // Evicting ancestor parent-1 must ALSO release child-1's cached snapshot referencing parent-1.
        clearSessionTranscriptDerivedCachesForSession("parent-1");
        const afterAncestorEvict = getForkedTranscriptSnapshotCached(baseState, "child-1");
        expect(afterAncestorEvict).not.toBe(afterChildEvict);
    });

    it("removes sessionPending state in deleteSession when retiring the active carrier", async () => {
        const { storage } = await import("@/sync/domains/state/storageStore");
        const sessionId = "w54c-pending-delete-session";
        storage.setState((state) => ({
            ...state,
            sessions: {
                ...state.sessions,
                [sessionId]: {
                    id: sessionId,
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    metadata: null,
                    metadataVersion: 0,
                    agentState: null,
                    agentStateVersion: 0,
                    thinking: false,
                    thinkingAt: 0,
                    presence: "online",
                } as any,
            },
            sessionPending: {
                ...state.sessionPending,
                [sessionId]: {
                    messages: [{ id: "p1", localId: "p1", text: "queued", createdAt: 1 } as any],
                    discarded: [],
                    isLoaded: true,
                },
            },
        }));

        expect(storage.getState().sessionPending[sessionId]).toBeDefined();
        storage.getState().deleteSession(sessionId);
        expect(storage.getState().sessionPending[sessionId]).toBeUndefined();
    });

    it("loads the Stream WebView runtime lazily from its packaged asset, memoizes it, and sheds it on memory pressure", async () => {
        vi.resetModules();
        const { File } = await import("expo-file-system");
        await new File("file:///app/assets/stream-webview-retention-asset").write("console.log('</script>');");
        const replaceSpy = vi.spyOn(String.prototype, "replace");
        try {
            const mod = await import("@/components/stream/renderers/webview/html");
            const scriptReplaceCallsAtImport = replaceSpy.mock.calls.filter(
                ([pattern]) => pattern instanceof RegExp && pattern.source.includes("script"),
            );
            expect(scriptReplaceCallsAtImport).toHaveLength(0);
            expect(mod.STREAM_WEBVIEW_BASE_URL).toBe("https://localhost");
            expect(mod.readLoadedStreamWebViewSource()).toBeUndefined();

            // First load reads the packaged asset, builds HTML once, and memoizes across repeated loads.
            const source1 = await mod.loadStreamWebViewSource();
            const source2 = await mod.loadStreamWebViewSource();
            expect(source1.baseUrl).toBe("https://localhost");
            expect(source1.html).toContain("<!doctype html>");
            expect(source1.html).toContain("<\\/script>");
            expect(source2).toBe(source1);
            expect(mod.readLoadedStreamWebViewSource()).toBe(source1);
            const scriptReplaceCallsAfterRead = replaceSpy.mock.calls.filter(
                ([pattern]) => pattern instanceof RegExp && pattern.source.includes("script"),
            );
            expect(scriptReplaceCallsAfterRead).toHaveLength(1);

            // Shedding clears the cached HTML source so memory pressure can reclaim it.
            expect(mod.clearLoadedStreamWebViewSource()).toBe(true);
            expect(mod.readLoadedStreamWebViewSource()).toBeUndefined();
            expect(mod.clearLoadedStreamWebViewSource()).toBe(false);
        } finally {
            replaceSpy.mockRestore();
        }
    });

    it("bounds peak simultaneous full-res Skia buffers in flattenAnnotatedImage to <= 2 and disposes surfaces before PNG encode", async () => {
        const { flattenAnnotatedImage } = await import("@/components/ui/media/annotation/flattenImage.native");
        const result = await flattenAnnotatedImage(
            { uri: "file:///camera-12mp.jpg", width: 4032, height: 3024, scale: 1 },
            {
                v: 1,
                image: { width: 4032, height: 3024, scale: 1 },
                marks: [{ id: "b1", kind: "blur", rect: { x: 10, y: 10, width: 100, height: 100 }, size: "m" }],
            },
        );
        expect(result.ok).toBe(true);
        // Before fix: 5 full-res buffers live simultaneously (image + original + output + untouched + outputSnapshot).
        // After fix: <= 2 full-res buffers live at peak, and only outputSnapshot (1) alive during PNG encode.
        expect(skiaHoisted.peakFullResHandles).toBeLessThanOrEqual(2);
        expect(skiaHoisted.liveFullResAtEncode).toBe(1);
        expect(skiaHoisted.liveFullResHandles).toBe(0);
    });

    it("disposes temporary Skia.Data in makeBotFaceSkImage on both success and error paths", async () => {
        const { makeBotFaceSkImage } = await import("@/components/sessions/bots/face/BotFaceRasterView.native");
        const raster = { width: 24, height: 24, data: new Uint8ClampedArray(24 * 24 * 4) };

        const img = makeBotFaceSkImage(raster);
        expect(img).toBeTruthy();
        expect(skiaHoisted.dataObjects).toHaveLength(1);
        expect(skiaHoisted.dataObjects[0]!.dispose).toHaveBeenCalledTimes(1);

        skiaHoisted.failMakeImage = true;
        expect(() => makeBotFaceSkImage(raster)).toThrow("native-make-image-failed");
        expect(skiaHoisted.dataObjects).toHaveLength(2);
        expect(skiaHoisted.dataObjects[1]!.dispose).toHaveBeenCalledTimes(1);
    });
});
