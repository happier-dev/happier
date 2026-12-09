import type { NativeCacheFileSink } from './nativeCacheFileSink';

export type DesktopFileInvoke = (command: string, args?: Record<string, unknown> | Uint8Array) => Promise<unknown>;

const sharedTextEncoder = new TextEncoder();

/** Encodes `[u32 LE path_utf8_len][path UTF-8 bytes][raw payload bytes]` for raw Tauri binary IPC. */
export function encodeDesktopDownloadWriteFrame(pathBytes: Uint8Array, payload: Uint8Array): Uint8Array {
    const frame = new Uint8Array(4 + pathBytes.byteLength + payload.byteLength);
    new DataView(frame.buffer).setUint32(0, pathBytes.byteLength, true);
    frame.set(pathBytes, 4);
    frame.set(payload, 4 + pathBytes.byteLength);
    return frame;
}

export async function createDesktopDownloadFileSink(input: Readonly<{
    fileName: string;
    invoke: DesktopFileInvoke;
}>): Promise<NativeCacheFileSink> {
    const path = await input.invoke('desktop_download_cache_create', { name: input.fileName });
    if (typeof path !== 'string' || !path) throw new Error('Desktop download path unavailable');
    const pathBytes = sharedTextEncoder.encode(path);
    let closed = false;
    let removed = false;
    const close = async () => {
        if (closed || removed) return;
        await input.invoke('desktop_download_cache_close', { path });
        closed = true;
    };
    return {
        fileUri: path,
        writeBytes: async bytes => {
            if (closed || removed) throw new Error('Desktop download file is closed');
            await input.invoke('desktop_download_cache_write', encodeDesktopDownloadWriteFrame(pathBytes, bytes));
        },
        close,
        cleanup: async () => {
            if (removed) return;
            const errors: unknown[] = [];
            try { await close(); } catch (error) { errors.push(error); }
            try {
                await input.invoke('desktop_download_cache_remove', { path });
                removed = true;
            } catch (error) { errors.push(error); }
            if (errors.length === 1) throw errors[0];
            if (errors.length > 1) throw new AggregateError(errors, 'Desktop download cleanup failed');
        },
    };
}

export async function openInDefaultApp(input: Readonly<{ path: string; invoke: DesktopFileInvoke }>): Promise<void> {
    // The installed opener plugin checks the scoped capability. This is its
    // openPath command through the host's canonical IPC transport.
    await input.invoke('plugin:opener|open_path', { path: input.path });
}
