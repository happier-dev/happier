import { desktopHostKind, desktopHostPlatform } from '@/utils/platform/desktopHost';

import { extractWebAttachmentFilesFromDataTransfer } from './webAttachmentDataTransfer';

const PNG_MIME_TYPE = 'image/png';

async function readClipboardPngFiles(clipboard: Clipboard): Promise<readonly File[]> {
    try {
        const items = await clipboard.read();
        return await Promise.all(items.filter((item) => item.types.includes(PNG_MIME_TYPE)).map(async (item) => {
            const blob = await item.getType(PNG_MIME_TYPE);
            return new File([blob], 'image.png', { type: PNG_MIME_TYPE });
        }));
    } catch (error) {
        console.warn('[attachments] Could not read pasted image', error instanceof Error ? error.name : 'UnknownError');
        return [];
    }
}

export function handleWebAttachmentPaste(
    event: Pick<ClipboardEvent, 'clipboardData' | 'isTrusted' | 'preventDefault'>,
    onFiles: (files: readonly File[]) => void,
): boolean {
    const dataTransfer = event.clipboardData;
    const files = extractWebAttachmentFilesFromDataTransfer(dataTransfer);
    if (files.length > 0) {
        event.preventDefault();
        onFiles(files);
        return true;
    }

    if (!dataTransfer || !event.isTrusted || dataTransfer.types.includes('text/plain')) return false;
    if (desktopHostKind() !== 'tauri' || desktopHostPlatform() !== 'linux') return false;
    const clipboard = navigator.clipboard;
    if (typeof clipboard?.read !== 'function') return false;

    // Older WebKitGTK omits image files from paste events. Read during the trusted paste to
    // retain WebKit's permission for this gesture. Browser-copied images can also carry HTML and a URI.
    void readClipboardPngFiles(clipboard).then((images) => {
        if (images.length > 0) onFiles(images);
    });
    return false;
}
