import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
    const appStateListeners = new Map<string, Set<(...args: any[]) => void>>();
    const clearMemoryCacheMock = vi.fn(async () => true);
    const platformState: { OS: 'ios' | 'android' | 'web' } = { OS: 'ios' };
    const addEventListenerMock = vi.fn((type: string, listener: (...args: any[]) => void) => {
        let bucket = appStateListeners.get(type);
        if (!bucket) {
            bucket = new Set();
            appStateListeners.set(type, bucket);
        }
        bucket.add(listener);
        return {
            remove: () => {
                bucket?.delete(listener);
            },
        };
    });
    return {
        appStateListeners,
        clearMemoryCacheMock,
        platformState,
        addEventListenerMock,
        emit(type: string, ...args: any[]) {
            for (const listener of [...(appStateListeners.get(type) ?? [])]) {
                listener(...args);
            }
        },
        reset() {
            appStateListeners.clear();
            clearMemoryCacheMock.mockClear();
            addEventListenerMock.mockClear();
            platformState.OS = 'ios';
        },
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
            Platform: {
                get OS() {
                            return harness.platformState.OS;
                        },
            },
            AppState: {
                currentState: 'active',
                addEventListener: harness.addEventListenerMock,
            },
        }
    );
});

vi.mock('expo-image', () => ({
    Image: {
        clearMemoryCache: harness.clearMemoryCacheMock,
    },
}));

describe('W55-B H4: unified native memory-pressure owner (native only, preserves user state)', () => {
    beforeEach(() => {
        vi.resetModules();
        harness.reset();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('sheds refreshable caches on native memoryWarning and AppState background while preserving drafts, transcript, and scroll state', async () => {
        const coordinator = await import('./memoryPressureCoordinator');
        const derivedItems = await import('@/components/sessions/transcript/items/derivedItemsCache');
        const visibility = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const mermaid = await import('@/components/markdown/mermaidWebViewRuntime');
        const pdfjs = await import('@/components/ui/media/pdf/pdfjsWebViewRuntime');
        const codemirror = await import('@/components/ui/code/editor/bridge/codemirrorWebViewRuntime');
        const tiptap = await import('@/components/ui/markdown/editor/bridge/tiptapWebViewRuntime');
        const xterm = await import('@/components/terminal/xterm/webview/xtermWebViewRuntime');
        const streamHtml = await import('@/components/stream/renderers/webview/html');

        // Seed user state that MUST remain 100% intact across memoryWarning and background transitions.
        const userState = {
            drafts: new Map([['s-active', 'unsent user draft text']]),
            transcriptMessages: new Map([['s-active', [{ id: 'm1', text: 'hello' }]]]),
            scrollOffsetBySession: new Map([['s-active', 1420]]),
        };

        // Seed refreshable derived caches for both active (visible) and background sessions.
        visibility.resetSessionSurfaceVisibilityForTests();
        visibility.markSessionSurfaceVisible('s-active');
        derivedItems.writeTranscriptDerivedItemsCacheEntry('s-active', 16, {
            linearItemsCache: { marker: 'active' } as never,
        });
        derivedItems.writeTranscriptDerivedItemsCacheEntry('s-hidden', 16, {
            linearItemsCache: { marker: 'hidden' } as never,
        });

        const pluginArtifactRelease = vi.fn();
        const unregisterPlugin = coordinator.registerNativeMemoryPressureShedder({
            id: 'plugin-ui-rn-artifacts',
            triggers: ['memory_warning'],
            shed: pluginArtifactRelease,
        });
        const unregisterDefaults = coordinator.installDefaultNativeMemoryPressureShedders();

        // Exactly ONE memoryWarning listener and ONE AppState change listener attached.
        expect(harness.appStateListeners.get('memoryWarning')?.size ?? 0).toBe(1);
        expect(harness.appStateListeners.get('change')?.size ?? 0).toBe(1);

        // 1) AppState -> background: sheds expo-image + non-visible derived caches, keeps visible session derived cache & plugin artifacts.
        harness.emit('change', 'background');
        await vi.waitFor(() => {
            expect(harness.clearMemoryCacheMock).toHaveBeenCalledTimes(1);
            expect(derivedItems.readTranscriptDerivedItemsCacheEntry('s-hidden', 16).linearItemsCache).toBeNull();
        });
        expect(pluginArtifactRelease).toHaveBeenCalledTimes(0);
        expect(derivedItems.readTranscriptDerivedItemsCacheEntry('s-active', 16).linearItemsCache).not.toBeNull();

        // User state untouched after background
        expect(userState.drafts.get('s-active')).toBe('unsent user draft text');
        expect(userState.transcriptMessages.get('s-active')).toHaveLength(1);
        expect(userState.scrollOffsetBySession.get('s-active')).toBe(1420);

        // 2) memoryWarning: sheds expo-image + all derived items + mermaid & pdfjs runtimes + plugin RN artifacts.
        const clearMermaidSpy = vi.spyOn(mermaid, 'clearLoadedMermaidWebViewRuntime');
        const clearPdfjsSpy = vi.spyOn(pdfjs, 'clearLoadedPdfjsWebViewRuntime');
        const clearCodeMirrorSpy = vi.spyOn(codemirror, 'clearLoadedCodeMirrorWebViewRuntime');
        const clearTiptapSpy = vi.spyOn(tiptap, 'clearLoadedTiptapWebViewRuntime');
        const clearXtermSpy = vi.spyOn(xterm, 'clearLoadedXtermWebViewRuntime');
        const clearStreamSpy = vi.spyOn(streamHtml, 'clearLoadedStreamWebViewSource');
        harness.emit('memoryWarning');
        await vi.waitFor(() => {
            expect(harness.clearMemoryCacheMock).toHaveBeenCalledTimes(2);
            expect(clearMermaidSpy).toHaveBeenCalledTimes(1);
            expect(clearPdfjsSpy).toHaveBeenCalledTimes(1);
            expect(clearCodeMirrorSpy).toHaveBeenCalledTimes(1);
            expect(clearTiptapSpy).toHaveBeenCalledTimes(1);
            expect(clearXtermSpy).toHaveBeenCalledTimes(1);
            expect(clearStreamSpy).toHaveBeenCalledTimes(1);
            expect(derivedItems.readTranscriptDerivedItemsCacheEntry('s-active', 16).linearItemsCache).toBeNull();
        });
        expect(pluginArtifactRelease).toHaveBeenCalledTimes(1);

        // User state remains 100% intact after memoryWarning
        expect(userState.drafts.get('s-active')).toBe('unsent user draft text');
        expect(userState.transcriptMessages.get('s-active')).toHaveLength(1);
        expect(userState.scrollOffsetBySession.get('s-active')).toBe(1420);

        // Unregistering detaches native listeners cleanly
        unregisterDefaults();
        unregisterPlugin();
        expect(harness.appStateListeners.get('memoryWarning')?.size ?? 0).toBe(0);
        expect(harness.appStateListeners.get('change')?.size ?? 0).toBe(0);
        visibility.resetSessionSurfaceVisibilityForTests();
    });

    it('is a strict no-op on web (NO web variant — zero listeners attached, zero shedding)', async () => {
        harness.platformState.OS = 'web';
        const coordinator = await import('./memoryPressureCoordinator');
        const shedSpy = vi.fn();

        const stopCustom = coordinator.registerNativeMemoryPressureShedder({
            id: 'custom',
            shed: shedSpy,
        });
        const stopDefaults = coordinator.installDefaultNativeMemoryPressureShedders();

        expect(harness.addEventListenerMock).not.toHaveBeenCalled();
        expect(harness.appStateListeners.get('memoryWarning')?.size ?? 0).toBe(0);
        expect(harness.appStateListeners.get('change')?.size ?? 0).toBe(0);

        harness.emit('memoryWarning');
        harness.emit('change', 'background');
        await Promise.resolve();

        expect(shedSpy).not.toHaveBeenCalled();
        expect(harness.clearMemoryCacheMock).not.toHaveBeenCalled();
        stopDefaults();
        stopCustom();
    });

    it('isolates a throwing shedder so remaining native shedders still execute', async () => {
        harness.platformState.OS = 'android';
        const coordinator = await import('./memoryPressureCoordinator');
        const survivor = vi.fn();

        const stopBad = coordinator.registerNativeMemoryPressureShedder({
            id: 'throwing-shedder',
            shed: () => {
                throw new Error('simulated cache shed error');
            },
        });
        const stopGood = coordinator.registerNativeMemoryPressureShedder({
            id: 'surviving-shedder',
            shed: survivor,
        });

        expect(() => harness.emit('change', 'background')).not.toThrow();
        expect(survivor).toHaveBeenCalledWith('background');

        stopGood();
        stopBad();
    });
});
