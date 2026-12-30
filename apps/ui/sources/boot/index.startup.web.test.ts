/** @vitest-environment node */
import Module from 'node:module';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@expo/metro-runtime', () => ({}));
vi.mock('./bootWebRuntime', () => { throw new Error('required boot chunk unavailable'); });
vi.mock('@/sync/syncEngine', () => ({}));

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

it('shows launch recovery when the loaded entry cannot load its required web runtime', async () => {
    const { window } = new JSDOM('<html class="launch-planet"><body></body></html>', { url: 'http://localhost/' });
    vi.stubEnv('EXPO_OS', 'web');
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    const loader = Module as typeof Module & { _load(id: string, ...args: unknown[]): unknown };
    const load = loader._load;
    vi.spyOn(loader, '_load').mockImplementation(function (this: typeof loader, id, ...args) {
        if (id === 'expo/src/async-require') return {};
        return load.call(this, id, ...args);
    });

    try {
        await import('../../index');
        await vi.dynamicImportSettled();
        expect(window.document.querySelector('#launch-load-failure button')).not.toBeNull();
    } finally {
        window.close();
    }
});
