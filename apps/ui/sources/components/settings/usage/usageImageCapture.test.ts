import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureUsageViewPng, deliverUsageImageFileResult } from './usageImageFile';

const boundary = vi.hoisted(() => ({ OS: 'web', dataUri: 'data:image/png;base64,iVBORw==', capture: vi.fn(), download: vi.fn() }));
vi.mock('react-native', async () => ({ ...(await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock()), Platform: boundary }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const fs = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock());
vi.mock('expo-file-system', () => fs.module);
vi.mock('react-native-view-shot', () => ({ captureRef: async () => {
    await boundary.capture();
    return boundary.OS === 'web' ? boundary.dataUri : 'file:///tmp/capture.png';
}, releaseCapture: (uri: string) => { fs.files.delete(uri); } }));
afterEach(() => { boundary.OS = 'web'; boundary.dataUri = 'data:image/png;base64,iVBORw=='; boundary.capture.mockReset(); fs.files.clear(); vi.unstubAllGlobals(); });

describe('usage PNG production and local delivery boundaries', () => {
    it('returns browser PNG bytes without creating a native temporary file', async () => {
        expect(await captureUsageViewPng({})).toBe('iVBORw==');
        expect(fs.files.size).toBe(0);
    });
    it('reports a browser share cancellation without falling back to a download', async () => {
        const share = vi.fn(async () => { throw new DOMException('Dismissed', 'AbortError'); });
        vi.stubGlobal('navigator', { canShare: () => true, share });
        vi.stubGlobal('File', class { constructor(_parts: unknown[], _name: string, _options: unknown) {} });
        vi.stubGlobal('document', { createElement: () => ({ click: boundary.download, style: {} }) });
        expect(await deliverUsageImageFileResult({ mediaType: 'image/png', fileName: 'recap.png', base64: 'iVBORw==' }, 'share'))
            .toEqual({ kind: 'cancelled' });
        expect(boundary.download).not.toHaveBeenCalled();
    });
    it('rejects a non-PNG data URI rather than labeling its bytes PNG', async () => {
        boundary.dataUri = 'data:image/jpeg;base64,iVBORw==';
        await expect(captureUsageViewPng({})).rejects.toThrow();
    });
    it('discards capture bytes if authority retires during capture', async () => {
        let current = true;
        boundary.capture.mockImplementation(() => { current = false; });
        await expect(captureUsageViewPng({}, { isCurrent: () => current })).rejects.toThrow();
    });
    it('discards capture bytes on cancellation after the capture await', async () => {
        const controller = new AbortController();
        boundary.capture.mockImplementation(() => controller.abort());
        await expect(captureUsageViewPng({}, { signal: controller.signal })).rejects.toThrow();
    });
    it('reads native temporary PNG bytes and releases capture custody', async () => {
        boundary.OS = 'ios';
        fs.files.set('file:///tmp/capture.png', [137, 80, 78, 71]);
        expect(await captureUsageViewPng({})).toBe('iVBORw==');
        expect(fs.files.has('file:///tmp/capture.png')).toBe(false);
    });
    it('releases native capture custody when cancelled after native capture completes', async () => {
        boundary.OS = 'android';
        fs.files.set('file:///tmp/capture.png', [137, 80, 78, 71]);
        const controller = new AbortController();
        boundary.capture.mockImplementation(() => controller.abort());
        await expect(captureUsageViewPng({}, { signal: controller.signal })).rejects.toThrow();
        expect(fs.files.has('file:///tmp/capture.png')).toBe(false);
    });
    it('does not download a file after authority retirement', async () => {
        const anchor = { click: boundary.download, remove() {}, style: {} };
        vi.stubGlobal('document', { createElement: () => anchor });
        expect(await deliverUsageImageFileResult({ mediaType: 'image/png', fileName: 'safe.png', base64: 'iVBORw==' }, 'save', { isCurrent: () => false }))
            .toEqual({ kind: 'cancelled' });
        expect(boundary.download.mock.calls).toEqual([]);
    });
});
