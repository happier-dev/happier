import { afterEach, describe, expect, it, vi } from 'vitest';

import { handleWebAttachmentPaste } from './handleWebAttachmentPaste';

const linuxWebKit = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15';

function pasteEvent(types: readonly string[], isTrusted = true) {
    return {
        isTrusted,
        // Synthetic DOM events cannot carry a trusted OS clipboard. WebKit supplies
        // these formats but no File objects for the affected native image paste.
        clipboardData: { types, items: [], files: [] } as unknown as DataTransfer,
        preventDefault: vi.fn(),
    };
}

describe('handleWebAttachmentPaste', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('recovers the bytes of a browser-copied image whose file is missing from WebKitGTK paste', async () => {
        const bytes = new Uint8Array([1, 2, 3]);
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('navigator', {
            userAgent: linuxWebKit,
            clipboard: {
                read: async () => [{
                    types: ['image/png'],
                    getType: async () => new Blob([bytes], { type: 'image/png' }),
                }],
            },
        });
        const event = pasteEvent(['text/uri-list', 'text/html']);
        const files: File[] = [];

        expect(handleWebAttachmentPaste(event, (pastedFiles) => files.push(...pastedFiles))).toBe(false);

        await vi.waitFor(() => expect(files).toHaveLength(1));
        expect(files[0]).toMatchObject({ name: 'image.png', type: 'image/png' });
        expect(new Uint8Array(await files[0].arrayBuffer())).toEqual(bytes);
    });

    it.each([
        { paste: 'plain text', userAgent: linuxWebKit, types: ['text/plain'], isTrusted: true },
        { paste: 'a synthetic event', userAgent: linuxWebKit, types: [], isTrusted: false },
        { paste: 'an Electron event', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Electron/40.0.0', types: [], isTrusted: true },
    ])('leaves $paste to the editor without an asynchronous clipboard read', ({ userAgent, types, isTrusted }) => {
        const read = vi.fn();
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('navigator', { userAgent, clipboard: { read } });
        const event = pasteEvent(types, isTrusted);
        const onFiles = vi.fn();

        expect(handleWebAttachmentPaste(event, onFiles)).toBe(false);
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(onFiles).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
    });
});
