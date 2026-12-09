import { afterEach, describe, expect, it, vi } from 'vitest';
import { canOpenFileInDefaultApp, saveFileUri } from './saveFileBytes';
import { encodeDesktopDownloadWriteFrame, type DesktopFileInvoke } from './openInDefaultApp';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
afterEach(() => vi.unstubAllGlobals());

describe('desktop preview handoff', () => {
    it('hands the loaded Blob bytes to the scoped desktop opener and retains its native copy', async () => {
        const path = '/tmp/happier-downloads/preview/spec.pdf';
        const bytes = new Uint8Array([0, 255, 42]);
        const invoke = vi.fn<DesktopFileInvoke>(async (command) => (
            command === 'desktop_download_cache_create' ? path : undefined
        ));
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
        const fetch = vi.fn(async () => new Response(bytes));
        vi.stubGlobal('fetch', fetch);
        await expect(saveFileUri({ uri: 'blob:already-loaded', fileName: 'spec.pdf', mimeType: 'application/pdf', action: 'open' })).resolves.toBe('saved');
        expect(fetch).toHaveBeenCalledWith('blob:already-loaded');
        expect(invoke.mock.calls).toEqual([
            ['desktop_download_cache_create', { name: 'spec.pdf' }],
            ['desktop_download_cache_write', encodeDesktopDownloadWriteFrame(new TextEncoder().encode(path), bytes)],
            ['desktop_download_cache_close', { path }],
            ['plugin:opener|open_path', { path }],
        ]);
    });
});

describe('browser open admission', () => {
    it('opens only kinds the browser renders without running the file as Happier-origin script', () => {
        expect(canOpenFileInDefaultApp('application/pdf')).toBe(true);
        expect(canOpenFileInDefaultApp('application/pdf; charset=binary')).toBe(true);
        for (const mimeType of ['text/html', 'image/svg+xml', 'image/png', 'application/octet-stream', undefined]) {
            expect(canOpenFileInDefaultApp(mimeType)).toBe(false);
        }
    });

    it('keeps the desktop host opening every file in its default app', () => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: vi.fn() });
        expect(canOpenFileInDefaultApp('text/html')).toBe(true);
        expect(canOpenFileInDefaultApp()).toBe(true);
    });
});
