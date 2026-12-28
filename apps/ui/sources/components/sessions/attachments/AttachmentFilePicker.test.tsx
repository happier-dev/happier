import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import type { AttachmentFilePickerHandle } from './AttachmentFilePicker.types';

const native = vi.hoisted(() => ({
    getDocumentAsync: vi.fn(),
    requestMediaLibraryPermissionsAsync: vi.fn(),
    launchImageLibraryAsync: vi.fn(),
    alert: vi.fn(),
}));

vi.mock('expo-document-picker', () => ({ getDocumentAsync: native.getDocumentAsync }));
vi.mock('expo-image-picker', () => ({
    requestMediaLibraryPermissionsAsync: native.requestMediaLibraryPermissionsAsync,
    launchImageLibraryAsync: native.launchImageLibraryAsync,
    MediaTypeOptions: { Images: 'images' },
}));
vi.mock('expo-modules-core', () => ({
    requireOptionalNativeModule: () => ({ launchImageLibraryAsync: native.launchImageLibraryAsync }),
}));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert: native.alert } }).module;
});

describe('AttachmentFilePicker', () => {
    it('exposes openFiles and openImages methods and keeps open() as a compatibility alias', async () => {
        const { AttachmentFilePicker } = await import('./AttachmentFilePicker');
        const onAttachmentsPicked = vi.fn();
        const ref = React.createRef<AttachmentFilePickerHandle>();

        await renderScreen(
            <AttachmentFilePicker
                ref={ref}
                onAttachmentsPicked={onAttachmentsPicked}
                multiple={false}
            />,
        );

        expect(typeof ref.current?.openFiles).toBe('function');
        expect(typeof ref.current?.openImages).toBe('function');
        expect(typeof ref.current?.open).toBe('function');
    });

    it('reports document picker failure, keeps the draft on dismissal, and adds a file on retry', async () => {
        const { AttachmentFilePicker } = await import('./AttachmentFilePicker');
        const ref = React.createRef<AttachmentFilePickerHandle>();
        const draft = ['keep.txt'];
        native.alert.mockClear();
        native.getDocumentAsync
            .mockRejectedValueOnce(new Error('Document picker unavailable'))
            .mockResolvedValueOnce({ canceled: true, assets: null })
            .mockResolvedValueOnce({ canceled: false, assets: [
                { uri: 'file:///tmp/note.txt', name: 'note.txt', size: 12, mimeType: 'text/plain' },
            ] });
        await renderScreen(<AttachmentFilePicker ref={ref} multiple={false}
            onAttachmentsPicked={items => draft.push(...items.map(item => item.kind === 'native' ? item.name : item.file.name))} />);

        ref.current!.open();
        await vi.waitFor(() => expect(native.alert).toHaveBeenCalledTimes(1));
        expect(draft).toEqual(['keep.txt']);
        ref.current!.openFiles();
        await vi.waitFor(() => expect(native.getDocumentAsync).toHaveBeenCalledTimes(2));
        expect(native.alert).toHaveBeenCalledTimes(1);
        expect(draft).toEqual(['keep.txt']);
        ref.current!.openFiles();
        await vi.waitFor(() => expect(draft).toEqual(['keep.txt', 'note.txt']));
    });

    it('reports denied photo permission and can pick an image after permission is granted', async () => {
        const { AttachmentFilePicker } = await import('./AttachmentFilePicker');
        const { t } = await import('@/text');
        const ref = React.createRef<AttachmentFilePickerHandle>();
        const onAttachmentsPicked = vi.fn();
        native.alert.mockClear();
        native.requestMediaLibraryPermissionsAsync
            .mockResolvedValueOnce({ granted: false })
            .mockResolvedValueOnce({ granted: true });
        native.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [
            { uri: 'file:///tmp/photo.png', fileName: 'photo.png', fileSize: 123, mimeType: 'image/png' },
        ] });
        await renderScreen(<AttachmentFilePicker ref={ref} onAttachmentsPicked={onAttachmentsPicked} multiple={false} />);

        ref.current!.openImages();
        await vi.waitFor(() => expect(native.alert.mock.calls[0]?.[0]).toBe(t('status.permissionRequired')));
        expect(native.launchImageLibraryAsync).not.toHaveBeenCalled();
        expect(onAttachmentsPicked).not.toHaveBeenCalled();
        ref.current!.openImages();
        await vi.waitFor(() => expect(onAttachmentsPicked).toHaveBeenCalledWith([
            { kind: 'native', uri: 'file:///tmp/photo.png', name: 'photo.png', sizeBytes: 123, mimeType: 'image/png' },
        ]));
    });
});
