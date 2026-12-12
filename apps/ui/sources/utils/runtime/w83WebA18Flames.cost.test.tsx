import * as React from 'react';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    fieldDotLayer,
    planetGlyphLayer,
    type GlyphFrame,
} from '@happier-dev/brand/glyph-scene';
import { PluginActionPlacementV2Schema, PluginActionScopeV2Schema } from '@happier-dev/protocol/plugins/actions/v2';

const glyphSpy = vi.hoisted(() => ({
    sampleCalls: 0,
    rasterCalls: 0,
    drawImageCalls: 0,
    getContext2dCalls: 0,
}));

vi.mock('@happier-dev/brand/glyph-scene', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/brand/glyph-scene')>();
    return {
        ...actual,
        createGlyphFrameSampler: () => {
            return (
                scene: Parameters<ReturnType<typeof actual.createGlyphFrameSampler>>[0],
            ): GlyphFrame => {
                glyphSpy.sampleCalls += 1;
                const w = Math.max(1, Math.round(scene.view.w * scene.dpr));
                const h = Math.max(1, Math.round(scene.view.h * scene.dpr));
                return {
                    width: w,
                    height: h,
                    grid: { cell: [8, 16], cols: 4, rows: 2, origin: [0, 0] },
                    sprites: {
                        at: new Uint16Array([8, 8, 16, 16]),
                        glyph: new Uint8Array([1, 2]),
                        rgba: new Uint8Array([255, 255, 255, 200, 100, 150, 200, 255]),
                    },
                    field: null,
                    body: null,
                };
            };
        },
    };
});

vi.mock('@/components/atmosphere/glyph/glyphRaster.web', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/atmosphere/glyph/glyphRaster.web')>();
    return {
        ...actual,
        warmGlyphAtlas: async () => ({
            width: 256,
            height: 16,
            pixels: new Uint8Array(256 * 16 * 4).fill(180),
        }),
        rasterGlyphFrame: (...args: Parameters<typeof actual.rasterGlyphFrame>) => {
            glyphSpy.rasterCalls += 1;
            const [canvases, frame] = args;
            canvases.composed.width = frame.width;
            canvases.composed.height = frame.height;
            return true;
        },
    };
});

const { GlyphSurface } = await import('@/components/atmosphere/glyph/GlyphSurface.web');
const { paintWebStill } = await import('@/components/atmosphere/glyph/glyphPainter.web');
const { readSessionRuntimeObservation, sessionRuntimeObservations } = await import(
    '@/sync/domains/session/sessionRuntimeObservation'
);
const {
    formatWithCachedDateTimeFormatter,
    formatCalendarDate,
    getCachedDateTimeFormatter,
} = await import('@/utils/datetime/cachedIntlFormatters');
const { isWebMobileHost, isWebMobileLikeHost } = await import('@/utils/platform/webMobileHeuristics');
const {
    HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID,
    observeDocumentUnistylesFontMetrics,
} = await import('@/components/ui/text/webUnistylesFontOverrides');
const {
    publishStoragePaths,
    storageScopePaths,
    subscribeStoragePaths,
} = await import('@/sync/domains/state/storageSubscriptions');
const { useApprovalArtifact } = await import('@/components/approvals/useApprovalArtifact');
const { resolveServerScopedMachineInventory } = await import(
    '@/sync/domains/machines/resolveServerScopedMachines'
);
const { createPluginContributedActionController } = await import(
    '@/components/plugins/actions/pluginContributedActionController'
);

function createFakeCanvas(doc: Document): HTMLCanvasElement {
    const canvas = {
        width: 0,
        height: 0,
        dataset: {} as Record<string, string>,
        style: { visibility: 'hidden' },
        ownerDocument: doc,
        addEventListener() {},
        removeEventListener() {},
        getContext(kind: string) {
            if (kind === 'webgl2') return null;
            if (kind !== '2d') return null;
            glyphSpy.getContext2dCalls += 1;
            return {
                canvas,
                globalCompositeOperation: 'source-over',
                fillStyle: '#000',
                createImageData(w: number, h: number) {
                    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
                },
                putImageData() {},
                drawImage() {
                    glyphSpy.drawImageCalls += 1;
                },
                clearRect() {},
                save() {},
                restore() {},
                beginPath() {},
                arc() {},
                clip() {},
                createPattern() { return '#fff'; },
                fillRect() {},
            };
        },
    } as unknown as HTMLCanvasElement;
    return canvas;
}

describe('W83-WEB-A18-FLAMES cost contracts', () => {
    beforeEach(() => {
        glyphSpy.sampleCalls = 0;
        glyphSpy.rasterCalls = 0;
        glyphSpy.drawImageCalls = 0;
        glyphSpy.getContext2dCalls = 0;
        sessionRuntimeObservations.clear();
    });

    afterEach(() => {
        standardCleanup();
        sessionRuntimeObservations.clear();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('T1: GlyphSurface.web & glyphPainter.web canonicalize resting defaults/digit-step, skip Object.keys().sort() on planet+field layers, and avoid double getContext(2d)', async () => {
        const fakeDoc = {
            createElement(tag: string) {
                if (tag !== 'canvas') throw new Error(`Unexpected tag: ${tag}`);
                return createFakeCanvas(fakeDoc);
            },
        } as unknown as Document;
        const createNodeMock = (element: { type?: unknown }) => (
            element.type === 'canvas' ? createFakeCanvas(fakeDoc) : null
        );
        const geometry = { cx: 320, cy: 210, R: 120, rotate: 0, halo: { top: 0, right: 0, bottom: 0, left: 0 } } as const;

        let ready1 = 0;
        const screen1 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={null}
                    scene={[
                        fieldDotLayer({ mode: 'still', seed: 0, strength: 1, phaseS: 0, quiet: [], planet: geometry }),
                        planetGlyphLayer({ geometry, intensity: 'full', digits: true, digitTimeS: 0.4, soft: false }),
                    ]}
                    onReady={() => { ready1 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready1).toBe(1));
        expect(glyphSpy.sampleCalls).toBe(1);
        expect(glyphSpy.rasterCalls).toBe(1);
        await screen1.unmount();

        // Equivalent resting scene (implicit defaults + same 2s digit step 1.8s -> step 0) MUST hit still cache with 0 rasters and 0 Object.keys().sort()!
        const keysSpy = vi.spyOn(Object, 'keys');
        let ready2 = 0;
        const screen2 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={null}
                    scene={[
                        fieldDotLayer({ mode: 'still', planet: { cx: 320, cy: 210, R: 120 } }),
                        planetGlyphLayer({ geometry, digits: true, digitTimeS: 1.8 }),
                    ]}
                    onReady={() => { ready2 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready2).toBe(1));
        const keysCalls = keysSpy.mock.calls.length;
        keysSpy.mockRestore();
        expect(glyphSpy.sampleCalls).toBe(1);
        expect(glyphSpy.rasterCalls).toBe(1);
        expect(keysCalls).toBe(0);
        await screen2.unmount();

        // Control: crossing into next 2s digit step (digitTimeS = 2.1 -> step 1) MUST miss and re-rasterize!
        let ready3 = 0;
        const screen3 = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active>
                <GlyphSurface
                    width={64}
                    height={48}
                    pixelRatio={1}
                    theme="dark"
                    motion={null}
                    scene={[
                        fieldDotLayer({ mode: 'still', planet: { cx: 320, cy: 210, R: 120 } }),
                        planetGlyphLayer({ geometry, digits: true, digitTimeS: 2.1 }),
                    ]}
                    onReady={() => { ready3 += 1; }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
            { createNodeMock },
        );
        await vi.waitFor(() => expect(ready3).toBe(1));
        expect(glyphSpy.sampleCalls).toBe(2);
        expect(glyphSpy.rasterCalls).toBe(2);
        await screen3.unmount();

        // paintWebStill cache hit must fetch getContext('2d') only ONCE, not twice.
        const atlas = { width: 256, height: 16, pixels: new Uint8Array(256 * 16 * 4).fill(180) };
        const frame: GlyphFrame = {
            width: 32,
            height: 32,
            grid: { cell: [8, 16], cols: 4, rows: 2, origin: [0, 0] },
            sprites: { at: new Uint16Array([8, 8]), glyph: new Uint8Array([1]), rgba: new Uint8Array([255, 255, 255, 255]) },
            field: null,
            body: null,
        };
        const targetA = createFakeCanvas(fakeDoc);
        const targetB = createFakeCanvas(fakeDoc);
        paintWebStill(targetA, frame, atlas, 'w83-single-ctx-key');
        glyphSpy.getContext2dCalls = 0;
        paintWebStill(targetB, frame, atlas, 'w83-single-ctx-key');
        expect(glyphSpy.getContext2dCalls).toBe(1);
    });

    it('T2: readSessionRuntimeObservation avoids JSON.stringify and preserves object identity on repeated reads and unrelated heartbeats', () => {
        const sessions = Array.from({ length: 120 }, (_, i) => ({
            id: `sess-${i}`,
            serverId: `srv-${i % 3}`,
            active: true,
            thinking: false,
            activeAt: 1_000,
            thinkingAt: 900,
            presence: 'online' as const,
        }));
        for (let i = 0; i < sessions.length; i += 1) {
            sessionRuntimeObservations.observe(
                { serverId: sessions[i]!.serverId, sessionId: sessions[i]!.id },
                { active: true, thinking: i % 2 === 0, activeAt: 2_000, presence: 'online' },
            );
        }

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const firstPass = sessions.map((s) => readSessionRuntimeObservation(s));
        const secondPass = sessions.map((s) => readSessionRuntimeObservation(s));

        // Unrelated session heartbeat must not force reallocation of unaffected sessions.
        sessionRuntimeObservations.observe(
            { serverId: 'srv-unrelated', sessionId: 'sess-unrelated' },
            { active: true, thinking: true, activeAt: 9_999, presence: 'online' },
        );
        const thirdPass = sessions.map((s) => readSessionRuntimeObservation(s));

        const stringifyCalls = stringifySpy.mock.calls.length;
        stringifySpy.mockRestore();

        expect(stringifyCalls).toBe(0);
        for (let i = 0; i < sessions.length; i += 1) {
            expect(secondPass[i]).toBe(firstPass[i]);
            expect(thirdPass[i]).toBe(firstPass[i]);
        }

        // Control: updating session 5 immediately reflects new state.
        sessionRuntimeObservations.observe(
            { serverId: sessions[5]!.serverId, sessionId: sessions[5]!.id },
            { active: false, thinking: false, activeAt: 3_000, presence: 3_000 },
        );
        const updated5 = readSessionRuntimeObservation(sessions[5]!);
        expect(updated5).not.toBe(firstPass[5]);
        expect(updated5.active).toBe(false);
        expect(updated5.activeAt).toBe(3_000);
    });

    it('T3: cachedIntlFormatters avoids sort & Object.isFrozen on repeated unfrozen 4-key usage options and preserves Hermes guards', () => {
        const ts = Date.UTC(2026, 9, 18, 14, 30);
        const now = new Date(2026, 9, 12, 12).getTime();
        // Warm frozen calendar presets + unfrozen usage preset once
        formatCalendarDate(new Date(2026, 9, 18, 12).getTime(), 'en-US', now);
        formatCalendarDate(new Date(2027, 0, 3, 12).getTime(), 'en-US', now);
        formatWithCachedDateTimeFormatter(ts, 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const isFrozenSpy = vi.spyOn(Object, 'isFrozen');
        for (let i = 0; i < 200; i += 1) {
            formatWithCachedDateTimeFormatter(ts + i * 86_400_000, 'en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                timeZone: 'UTC',
            });
        }
        const frozenCallsBefore = isFrozenSpy.mock.calls.length;
        for (let i = 0; i < 100; i += 1) {
            formatCalendarDate(new Date(2026, 9, 18, 12).getTime(), 'en-US', now);
            formatCalendarDate(new Date(2027, 0, 3, 12).getTime(), 'en-US', now);
        }
        const sortCalls = sortSpy.mock.calls.length;
        const frozenCalls = isFrozenSpy.mock.calls.length;
        sortSpy.mockRestore();
        isFrozenSpy.mockRestore();

        expect(sortCalls).toBe(0);
        expect(frozenCalls).toBe(0);
        expect(frozenCallsBefore).toBe(0);

        // Control: different key order resolves to identical formatter instance; constructor swap invalidates cache.
        const f1 = getCachedDateTimeFormatter('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
        const f2 = getCachedDateTimeFormatter('en-US', { timeZone: 'UTC', year: 'numeric', day: 'numeric', month: 'short' });
        expect(f1).toBe(f2);

        const OrigDTF = Intl.DateTimeFormat;
        try {
            const MockDTF = vi.fn(function MockCtor() { return { format: () => 'mocked' }; }) as unknown as typeof Intl.DateTimeFormat;
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: MockDTF });
            expect(formatWithCachedDateTimeFormatter(ts, 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })).toBe('mocked');
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: undefined });
            expect(typeof formatWithCachedDateTimeFormatter(ts, 'en-US', { month: 'short' })).toBe('string');
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, writable: true, value: OrigDTF });
        }
    });

    it('T4: webMobileHeuristics caches navigator.userAgent regex classification and reclassifies when UA changes', () => {
        vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36', maxTouchPoints: 0 });
        vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });

        const regexSpy = vi.spyOn(RegExp.prototype, 'test');
        for (let i = 0; i < 500; i += 1) {
            expect(isWebMobileHost()).toBe(false);
            expect(isWebMobileLikeHost({ width: 360, height: 800 })).toBe(false);
        }
        const desktopRegexCalls = regexSpy.mock.calls.length;
        expect(desktopRegexCalls).toBeLessThanOrEqual(3);

        // Control: switching to a mobile UA immediately reclassifies!
        vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 });
        expect(isWebMobileHost()).toBe(true);
        expect(isWebMobileLikeHost({ width: 360, height: 800 })).toBe(true);
        regexSpy.mockRestore();
    });

    it('T5: webUnistylesFontOverrides avoids per-rule getOwnPropertyDescriptor/JSON.stringify churn and skips non-font cssText reads', async () => {
        const dom = new JSDOM('<!doctype html><html><head><style></style></head><body></body></html>');
        const doc = dom.window.document;
        const stop = observeDocumentUnistylesFontMetrics(doc);
        try {
            const sheet = doc.styleSheets[0]!;
            // Seed one rule so CSSStyleDeclaration.prototype.cssText is patched once.
            sheet.insertRule('.unistyles_seed {}', 0);
            const seedRule = sheet.cssRules[0] as CSSStyleRule;
            seedRule.style.cssText = 'font-size: 14px;';

            const descSpy = vi.spyOn(Object, 'getOwnPropertyDescriptor');
            const stringifySpy = vi.spyOn(JSON, 'stringify');
            for (let i = 0; i < 200; i += 1) {
                sheet.insertRule(`.unistyles_row_${i} {}`, sheet.cssRules.length);
                const r = sheet.cssRules[sheet.cssRules.length - 1] as CSSStyleRule;
                r.style.cssText = 'color: red; padding: 4px;';
            }
            // Control: a genuine font-metric update still publishes accurately.
            sheet.insertRule('.unistyles_font_hit {}', sheet.cssRules.length);
            const hitRule = sheet.cssRules[sheet.cssRules.length - 1] as CSSStyleRule;
            hitRule.style.cssText = 'font-size: 18px; line-height: 24px;';
            await Promise.resolve();

            const descCalls = descSpy.mock.calls.length;
            // CSSOM may stringify its own values. Count serialization of the observer's rule keys.
            const serializedRuleKeys = stringifySpy.mock.calls.filter(([value]) =>
                Array.isArray(value) && value.some(part => typeof part === 'string' && part.startsWith('.unistyles_')),
            ).length;
            descSpy.mockRestore();
            stringifySpy.mockRestore();

            expect(descCalls).toBeLessThanOrEqual(10);
            expect(serializedRuleKeys).toBe(0);
            const overrideText = doc.getElementById(HAPPIER_UI_FONT_OVERRIDE_STYLE_ELEMENT_ID)?.textContent ?? '';
            expect(overrideText).toContain('.unistyles_font_hit');
            expect(overrideText).toContain('font-size: calc(18px * var(--happier-ui-font-scale))');
        } finally {
            stop();
            dom.window.close();
        }
    });

    it('T6: storageSubscriptions reuses frozen root scope paths and handles multi-path subscribe/publish/unsubscribe cleanly', () => {
        expect(storageScopePaths(undefined)).toBe(storageScopePaths(undefined));
        expect(Object.isFrozen(storageScopePaths(undefined))).toBe(true);

        const hits: number[] = [];
        const unsubs: Array<() => void> = [];
        for (let i = 0; i < 100; i += 1) {
            unsubs.push(
                subscribeStoragePaths(
                    [
                        ['state', 'sessions', `s-${i}`],
                        ['state', 'machines', `m-${i % 10}`],
                    ],
                    () => { hits.push(i); },
                ),
            );
        }
        try {
            publishStoragePaths(
                ['state'],
                { sessions: { 's-7': { rev: 2 } }, machines: {} },
                { sessions: { 's-7': { rev: 1 } }, machines: {} },
                { kind: 'state', state: {} as any, previous: {} as any },
            );
            expect(hits).toEqual([7]);
        } finally {
            for (const u of unsubs) u();
        }
        hits.length = 0;
        publishStoragePaths(
            ['state'],
            { sessions: { 's-7': { rev: 3 } }, machines: {} },
            { sessions: { 's-7': { rev: 2 } }, machines: {} },
            { kind: 'state', state: {} as any, previous: {} as any },
        );
        expect(hits).toEqual([]);
    });

    it('T7: useApprovalArtifact preserves refresh identity across idle re-renders with new callbacks', async () => {
        const hook = await renderHook<ReturnType<typeof useApprovalArtifact>, { tick: number }>(
            ({ tick }) => useApprovalArtifact({
                artifactId: null,
                serverId: null,
                onArtifactRead: () => { void tick; },
            }),
            { initialProps: { tick: 0 } },
        );
        try {
            const firstRefresh = hook.getCurrent().refresh;
            await hook.rerender({ tick: 1 });
            await hook.rerender({ tick: 2 });
            expect(hook.getCurrent().refresh).toBe(firstRefresh);
        } finally {
            await hook.unmount();
        }
    });

    it('T8: resolveServerScopedMachineInventory caches source resolution across unchanged snapshots', () => {
        let scopeCalls = 0;
        const resolveScopeId = (id: string | null | undefined): string => {
            scopeCalls += 1;
            return id === 'srv-alias' ? 'srv-canon' : (id ?? '');
        };
        const machineListByServerId = { 'srv-canon': [{ id: 'm-1' }] };
        const machineListStatusByServerId = { 'srv-canon': 'loading' as const };
        const activeMachines = [{ id: 'm-1' }];

        for (let i = 0; i < 200; i += 1) {
            const result = resolveServerScopedMachineInventory(
                {
                    serverId: 'srv-canon',
                    activeServerId: 'srv-alias',
                    activeMachines,
                    machineListByServerId,
                    machineListStatusByServerId,
                },
                resolveScopeId,
            );
            expect(result.machines).toBe(activeMachines);
            expect(result.status).toBe('loading');
        }
        // Baseline calls areServerProfileIdentifiersEquivalent -> resolveScopeId on every single call (400+ calls)!
        expect(scopeCalls).toBeLessThanOrEqual(10);

        // Control: status transition to idle immediately resolves scoped list!
        const nextStatus = { 'srv-canon': 'idle' as const };
        const idleResult = resolveServerScopedMachineInventory(
            {
                serverId: 'srv-canon',
                activeServerId: 'srv-alias',
                activeMachines,
                machineListByServerId,
                machineListStatusByServerId: nextStatus,
            },
            resolveScopeId,
        );
        expect(idleResult.machines).toBe(machineListByServerId['srv-canon']);
        expect(idleResult.status).toBe('idle');
    });

    it('T9: pluginContributedActionController avoids repeated Zod safeParse on placementBindings and scopes during list()', () => {
        const pluginProjectionById: Record<string, any> = {};
        for (let p = 0; p < 10; p += 1) {
            const pluginId = `acme.plugin${p}`;
            pluginProjectionById[pluginId] = {
                pluginId,
                title: `Plugin ${p}`,
                enabled: true,
                actions: Array.from({ length: 5 }, (_, a) => ({
                    id: `act-${a}`,
                    occurrenceId: `occ-${p}-${a}`,
                    title: `Action ${p}-${a}`,
                    description: null,
                    icon: null,
                    priority: a,
                    surfaces: ['ui'],
                    scopes: ['session'],
                    placementBindings: a === 0 ? ['primary', 'invalid.binding'] : ['rowAction', 'contextMenu'],
                    slash: null,
                    inputHints: null,
                    dangerLevel: 'safe',
                    confirmation: null,
                    available: true,
                })),
            };
        }
        const snapshot: any = {
            pluginProjectionById,
            host: { machineId: null, serverId: 'srv-1' },
        };
        const controller = createPluginContributedActionController({
            resolveCurrent: () => snapshot,
        });

        // Warm once
        const initial = controller.list({ placement: 'primary', scope: 'session' });
        expect(initial).toHaveLength(10);

        const placementSpy = vi.spyOn(PluginActionPlacementV2Schema, 'safeParse');
        const scopeSpy = vi.spyOn(PluginActionScopeV2Schema, 'safeParse');
        for (let i = 0; i < 50; i += 1) {
            const listed = controller.list({ placement: 'primary', scope: 'session' });
            expect(listed).toHaveLength(10);
        }
        const placementCalls = placementSpy.mock.calls.length;
        const scopeCalls = scopeSpy.mock.calls.length;
        placementSpy.mockRestore();
        scopeSpy.mockRestore();

        expect(placementCalls).toBe(0);
        expect(scopeCalls).toBe(0);
    });
});
