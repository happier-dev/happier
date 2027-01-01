import { Asset } from 'expo-asset';

type ExpoFileSystemFile = Readonly<{
    exists: boolean;
    bytes: () => Promise<Uint8Array>;
}>;

type ExpoFileSystemModule = Readonly<{
    File: new (uri: string) => ExpoFileSystemFile;
}>;

class BundledAssetReadError extends Error {
    constructor(
        readonly code: 'bundled_asset_http_error' | 'bundled_asset_uri_missing' | 'bundled_asset_read_failed',
        readonly status?: number,
        cause?: unknown,
        readonly goneFromAppServer = false,
    ) {
        super(code, { cause });
    }
}

export function isAppServerBundledAssetGone(error: unknown): boolean {
    return error instanceof BundledAssetReadError && error.goneFromAppServer;
}

async function readLocalFileBytes(uri: string): Promise<Uint8Array | null> {
    try {
        const FileSystem = await import('expo-file-system') as ExpoFileSystemModule;
        const file = new FileSystem.File(uri);
        if (!file.exists) return null;
        return new Uint8Array(await file.bytes());
    } catch {
        // The existing fetch fallback can still acquire this packaged asset.
        return null;
    }
}

let sharedUtf8Decoder: TextDecoder | null = null;
function decodeUtf8Bytes(bytes: Uint8Array): string {
    return (sharedUtf8Decoder ??= new TextDecoder()).decode(bytes);
}

/** Reads exact packaged bytes; acquisition failures retain their code and cause. */
export async function readBundledAssetBytes(
    assetModule: Parameters<typeof Asset.fromModule>[0],
): Promise<Uint8Array> {
    try {
        const asset = Asset.fromModule(assetModule);
        await asset.downloadAsync();
        const uri = asset.localUri ?? asset.uri;
        if (!uri) throw new BundledAssetReadError('bundled_asset_uri_missing');
        if (uri.startsWith('file:')) {
            const localBytes = await readLocalFileBytes(uri);
            if (localBytes) return localBytes;
        }
        const response = await fetch(uri);
        if (!response.ok) {
            // Use the URL of the server that answered, including after any redirect.
            const goneFromAppServer = (response.status === 404 || response.status === 410)
                && !!response.url && new URL(response.url).origin === globalThis.location?.origin;
            throw new BundledAssetReadError('bundled_asset_http_error', response.status, undefined, goneFromAppServer);
        }
        return new Uint8Array(await response.arrayBuffer());
    } catch (cause) {
        if (cause instanceof BundledAssetReadError) throw cause;
        throw new BundledAssetReadError('bundled_asset_read_failed', undefined, cause);
    }
}

/** Reads a packaged JSON asset directly via native Response.json() on HTTP/web without intermediate ArrayBuffer/TextDecoder copies. */
export async function readBundledAssetJson<T = unknown>(
    assetModule: Parameters<typeof Asset.fromModule>[0],
): Promise<T> {
    try {
        const asset = Asset.fromModule(assetModule);
        await asset.downloadAsync();
        const uri = asset.localUri ?? asset.uri;
        if (!uri) throw new BundledAssetReadError('bundled_asset_uri_missing');
        if (uri.startsWith('file:')) {
            const localBytes = await readLocalFileBytes(uri);
            if (localBytes) return JSON.parse(decodeUtf8Bytes(localBytes)) as T;
        }
        const response = await fetch(uri);
        if (!response.ok) throw new BundledAssetReadError('bundled_asset_http_error', response.status);
        return await response.json() as T;
    } catch (cause) {
        if (cause instanceof BundledAssetReadError) throw cause;
        throw new BundledAssetReadError('bundled_asset_read_failed', undefined, cause);
    }
}
