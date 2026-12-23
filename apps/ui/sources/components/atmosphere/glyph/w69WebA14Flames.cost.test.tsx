/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebGlyphPainter } from './glyphPainter.web';
import { resolveWebTranscriptScrollMetrics } from '@/components/sessions/transcript/webTranscriptScrollMetrics';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { prepareProjectionPluginIndex, prepareSinglePluginSlice } from '@/sync/domains/plugins/ui/projectionUnionIndex';
import * as bindings from '@/keyboard/bindings';
import { buildNativeConsumableSignature, isKeybindingRuleAvailable } from '@/keyboard/runtime';

describe('W69-WEB-A14-FLAMES UI cost contracts', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('T1: createWebGlyphPainter probes unavailable WebGL2 once per Document and attaches 0 context listeners when gl is null', () => {
        const fakeDoc = {} as Document;
        let webglContextCalls = 0;
        let listenerAdds = 0;
        let listenerRemoves = 0;

        const makeCanvas = (doc: Document) => ({
            width: 0,
            height: 0,
            ownerDocument: doc,
            addEventListener() { listenerAdds += 1; },
            removeEventListener() { listenerRemoves += 1; },
            getContext(kind: string) {
                if (kind === 'webgl2') {
                    webglContextCalls += 1;
                    return null;
                }
                return null;
            },
        }) as unknown as HTMLCanvasElement;

        for (let i = 0; i < 4; i += 1) {
            const painter = createWebGlyphPainter(makeCanvas(fakeDoc), () => {}, () => {});
            expect(painter.ready).toBe(false);
            painter.dispose(() => true);
        }

        // Cost contract (RED on baseline: webglContextCalls === 4, listenerAdds === 8!).
        expect(webglContextCalls).toBe(1);
        expect(listenerAdds).toBe(0);
        expect(listenerRemoves).toBe(0);

        // Separate Document still gets its own independent capability probe.
        const otherDoc = {} as Document;
        createWebGlyphPainter(makeCanvas(otherDoc), () => {}, () => {});
        expect(webglContextCalls).toBe(2);
    });

    it('uses the still painter when Chromium grants a SwiftShader context despite the performance caveat request', () => {
        const ownerDocument = document.implementation.createHTMLDocument();
        const debugRenderer = { UNMASKED_RENDERER_WEBGL: 0x9246 };
        const releaseContext = vi.fn();
        const allocateProgram = vi.fn(() => null);
        const requestContext = vi.fn(() => ({
            isContextLost: () => false,
            getExtension: (name: string) => {
                if (name === 'WEBGL_debug_renderer_info') return debugRenderer;
                if (name === 'WEBGL_lose_context') return { loseContext: releaseContext };
                return null;
            },
            getParameter: () => 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)',
            createProgram: allocateProgram,
            deleteProgram() {},
        }));

        for (let i = 0; i < 2; i++) {
            const canvas = ownerDocument.createElement('canvas');
            Object.defineProperty(canvas, 'getContext', { value: requestContext });
            const painter = createWebGlyphPainter(canvas, () => {}, () => {});
            expect(painter.ready).toBe(false);
            expect(allocateProgram).not.toHaveBeenCalled();
            painter.dispose(() => true);
        }
        expect(requestContext).toHaveBeenCalledOnce();
        expect(releaseContext).toHaveBeenCalledOnce();
    });

    it('T2: resolveWebTranscriptScrollMetrics skips checkVisibility forced style recalc when cachedElement has non-zero scroll box', () => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
        const root = document.createElement('div');
        const scroller = document.createElement('div');
        root.appendChild(scroller);
        document.body.appendChild(root);

        let checkVisibilityCalls = 0;
        let scrollHeightReads = 0;
        let clientHeightReads = 0;
        let scrollTopReads = 0;
        let heightVal = 4000;
        let clientVal = 600;
        let visible = true;

        (root as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => {
            checkVisibilityCalls += 1;
            return visible;
        };
        (scroller as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => {
            checkVisibilityCalls += 1;
            return visible;
        };
        scroller.style.overflowY = 'auto';
        Object.defineProperties(scroller, {
            scrollTop: { configurable: true, get: () => { scrollTopReads += 1; return 250; } },
            scrollHeight: { configurable: true, get: () => { scrollHeightReads += 1; return heightVal; } },
            clientHeight: { configurable: true, get: () => { clientHeightReads += 1; return clientVal; } },
        });

        try {
            const metrics = resolveWebTranscriptScrollMetrics({
                root,
                scrollElement: null,
                cachedElement: scroller,
                win: window,
                minOverflowPx: 0,
            });
            expect(metrics).toEqual({ element: scroller, scrollTop: 250, scrollHeight: 4000, clientHeight: 600 });
            // Cost contract (RED on baseline: checkVisibilityCalls === 2, scrollHeightReads === 2, clientHeightReads === 2!).
            expect(checkVisibilityCalls).toBe(0);
            expect(scrollHeightReads).toBe(1);
            expect(clientHeightReads).toBe(1);
            expect(scrollTopReads).toBe(1);

            // Hidden retained transcript (0x0 box + checkVisibility === false) still returns cached metrics without DOM walk!
            heightVal = 0;
            clientVal = 0;
            visible = false;
            vi.advanceTimersToNextFrame();
            const hiddenMetrics = resolveWebTranscriptScrollMetrics({
                root,
                scrollElement: null,
                cachedElement: scroller,
                win: window,
                minOverflowPx: 0,
            });
            expect(hiddenMetrics).toEqual({ element: scroller, scrollTop: 250, scrollHeight: 0, clientHeight: 0 });
            expect(checkVisibilityCalls).toBeGreaterThanOrEqual(1);
            vi.advanceTimersToNextFrame();
        } finally {
            root.remove();
        }
    });

    it('T3: prepareSinglePluginSlice reuses already-frozen single-plugin family maps without redundant copies or freezes', () => {
        const pluginId = 'happier.demo';
        const actionsById = Object.freeze({
            [`${pluginId}/a`]: Object.freeze({ id: `${pluginId}/a`, pluginId, title: 'A' }),
            [`${pluginId}/b`]: Object.freeze({ id: `${pluginId}/b`, pluginId, title: 'B' }),
        });
        const installedPackagesById = Object.freeze({
            [pluginId]: Object.freeze({ id: pluginId, version: '1.0.0', enabled: true }),
        });
        const model = Object.freeze({
            ...EMPTY_PLUGIN_UI_PROJECTION,
            actionsById,
            installedPackagesById,
        }) as unknown as PluginUiProjectionModel;

        const baseIndex = prepareProjectionPluginIndex(model);
        const prevSlice = baseIndex.slices[pluginId]!;

        const freezeSpy = vi.spyOn(Object, 'freeze');
        const nextSame = prepareSinglePluginSlice(pluginId, prevSlice.model, prevSlice);
        const sameFreezes = freezeSpy.mock.calls.length;

        const nextFresh = prepareSinglePluginSlice(pluginId, model);
        const freshFreezes = freezeSpy.mock.calls.length - sameFreezes;
        freezeSpy.mockRestore();

        expect(nextSame).toBe(prevSlice);
        expect(nextFresh?.model.actionsById).toBe(actionsById);
        expect(nextFresh?.model.installedPackagesById).toBe(installedPackagesById);
        // Cost contract (RED on baseline: fresh path re-copies and re-freezes both already-frozen family maps!).
        expect(sameFreezes).toBe(0);
        // Only model + entries + slice wrapper (3 freezes), NOT re-freezing actionsById & installedPackagesById!
        expect(freshFreezes).toBeLessThanOrEqual(3);
    });

    it('T4: keyboard runtime parses each rule at most once per availability or native-signature evaluation', () => {
        const parseSpy = vi.spyOn(bindings, 'parseKeybindingRule');
        const rule = { binding: 'Mod+Shift+K', platforms: ['web', 'macos'] as const };

        const available = isKeybindingRuleAvailable(rule, {
            platform: 'macos',
            surface: 'web',
            singleKeyShortcutsEnabled: false,
        });
        const availabilityParses = parseSpy.mock.calls.length;

        parseSpy.mockClear();
        const sig = buildNativeConsumableSignature(rule, 'macos', true);
        const signatureParses = parseSpy.mock.calls.length;
        parseSpy.mockRestore();

        expect(available).toBe(true);
        expect(sig).toBe('k|shift=true|ctrl=false|meta=true|alt=false');
        // Cost contract (RED on baseline: availabilityParses === 2, signatureParses === 2!).
        expect(availabilityParses).toBe(1);
        expect(signatureParses).toBe(1);
    });
});
