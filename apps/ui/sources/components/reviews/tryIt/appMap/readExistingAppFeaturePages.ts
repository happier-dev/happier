import { APP_FEATURE_PAGE_FOLDER, readAppFeaturePagesV1, type ReadAppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { decodeBase64 } from '@/encryption/base64';
import { workspaceListDirectory, workspaceReadFile, workspaceStatFile } from '@/sync/ops/workspaceFileSystem';
import type { WorkspaceFileSystemTarget } from '@/sync/ops/workspaceFileSystem/workspaceTarget';

type UnreadableFiles = Readonly<{ unreadable?: number; unreadableFiles?: readonly string[] }>;
export type ExistingAppFeaturePagesRead = UnreadableFiles & (
    | Readonly<{ state: 'ready'; pages: readonly ReadAppFeaturePageV1[] }>
    | Readonly<{ state: 'unavailable'; reason: 'no_checkout' | 'unreadable'; code?: string }>
);

type DirectoryPage = Extract<Awaited<ReturnType<typeof workspaceListDirectory>>, { success: true }>;
type Entry = DirectoryPage['entries'][number] & Readonly<{ kind: DirectoryPage['entries'][number]['type'] }>;

export async function readExistingAppFeaturePages(
    target: WorkspaceFileSystemTarget | null,
    signal?: AbortSignal,
): Promise<ExistingAppFeaturePagesRead> {
    if (!target) return { state: 'unavailable', reason: 'no_checkout' };
    const folder = APP_FEATURE_PAGE_FOLDER;
    try {
        signal?.throwIfAborted();
        const stat = await workspaceStatFile(target, folder, { signal });
        signal?.throwIfAborted();
        if (!stat.success) return { state: 'unavailable', reason: 'unreadable', code: stat.errorCode };
        if (!stat.exists) {
            const checkout = await workspaceStatFile(target, '.', { signal });
            signal?.throwIfAborted();
            if (!checkout.success) return { state: 'unavailable', reason: 'unreadable', code: checkout.errorCode };
            return checkout.kind === 'directory' ? { state: 'ready', pages: [] } : { state: 'unavailable', reason: 'no_checkout' };
        }
        if (stat.kind !== 'directory') return { state: 'unavailable', reason: 'unreadable' };

        const result = await readAppFeaturePagesV1<Entry, NonNullable<DirectoryPage['nextContinuation']>>({
            signal,
            list: async continuation => {
                const listing = await workspaceListDirectory(target, folder, { signal, continuation: continuation ?? null });
                if (!listing.success) return { success: false, code: listing.errorCode };
                const next = listing.nextContinuation ?? undefined;
                if (listing.truncated && !next) return { success: false };
                return { success: true, entries: listing.entries.map(entry => ({ ...entry, kind: entry.type })), next };
            },
            read: async (path, entry) => {
                try {
                    const read = await workspaceReadFile(target, path, { wholeFile: true, signal, knownSizeBytes: entry.size });
                    if (!read.success) return { code: read.errorCode };
                    return read.eof === false ? {} : { bytes: decodeBase64(read.content) };
                } catch {
                    signal?.throwIfAborted();
                    return {};
                }
            },
        });
        if (!result.success) return { state: 'unavailable', reason: 'unreadable', code: result.code };
        const { pages, unreadableFiles, code } = result;
        const unreadable = unreadableFiles.length;
        if (!pages.length && unreadable) {
            return { state: 'unavailable', reason: 'unreadable', unreadable, unreadableFiles, ...(code ? { code } : {}) };
        }
        return { state: 'ready', pages, ...(unreadable ? { unreadable, unreadableFiles } : {}) };
    } catch {
        signal?.throwIfAborted();
        return { state: 'unavailable', reason: 'unreadable' };
    }
}
