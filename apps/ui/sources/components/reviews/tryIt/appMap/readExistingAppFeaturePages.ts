import { APP_FEATURE_PAGE_FOLDER, parseAppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { workspaceListDirectory, workspaceReadFile, workspaceStatFile } from '@/sync/ops/workspaceFileSystem';
import type { WorkspaceFileSystemTarget } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import { decodeWorkspaceFileText, restoreWorkspaceFileTextBom } from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import type { ExistingAppFeaturePage } from './appMapProposal';

export type ExistingAppFeaturePagesRead =
    | Readonly<{ state: 'ready'; pages: readonly ExistingAppFeaturePage[]; unreadable?: number }>
    | Readonly<{ state: 'unavailable'; reason: 'no_checkout' | 'unreadable'; code?: string }>;

export async function readExistingAppFeaturePages(
    target: WorkspaceFileSystemTarget | null,
    signal?: AbortSignal,
): Promise<ExistingAppFeaturePagesRead> {
    if (!target) return { state: 'unavailable', reason: 'no_checkout' };
    const folder = APP_FEATURE_PAGE_FOLDER;
    const pages: ExistingAppFeaturePage[] = [];
    let unreadable = 0;
    let code: string | undefined;
    try {
        signal?.throwIfAborted();
        const stat = await workspaceStatFile(target, folder, { signal });
        if (!stat.success) return { state: 'unavailable', reason: 'unreadable', code: stat.errorCode };
        if (!stat.exists) {
            const checkout = await workspaceStatFile(target, '.', { signal });
            signal?.throwIfAborted();
            if (!checkout.success) return { state: 'unavailable', reason: 'unreadable', code: checkout.errorCode };
            return checkout.kind === 'directory' ? { state: 'ready', pages } : { state: 'unavailable', reason: 'no_checkout' };
        }
        if (stat.kind !== 'directory') return { state: 'unavailable', reason: 'unreadable' };

        let continuation: Extract<Awaited<ReturnType<typeof workspaceListDirectory>>, { success: true }>['nextContinuation'];
        do {
            signal?.throwIfAborted();
            const listing = await workspaceListDirectory(target, folder, { signal, continuation: continuation ?? null });
            if (!listing.success) return { state: 'unavailable', reason: 'unreadable', code: listing.errorCode };
            continuation = listing.nextContinuation;
            if (listing.truncated && !continuation) return { state: 'unavailable', reason: 'unreadable' };
            const files = listing.entries.filter(entry => entry.type === 'file' && entry.name.endsWith('.md'));
            const results = await Promise.allSettled(files.map(async entry => {
                const read = await workspaceReadFile(target, `${folder}/${entry.name}`, { wholeFile: true, signal, knownSizeBytes: entry.size });
                if (!read.success) return { code: read.errorCode };
                if (read.eof === false) return {};
                const decoded = await decodeWorkspaceFileText(read.content);
                if (decoded.kind !== 'text') return {};
                const text = restoreWorkspaceFileTextBom(decoded.text, decoded);
                const page = parseAppFeaturePageV1(entry.name.slice(0, -3), text);
                return page ? { entry: { page, text } } : {};
            }));
            signal?.throwIfAborted();
            for (const result of results) {
                if (result.status === 'fulfilled' && result.value.entry) {
                    pages.push(result.value.entry);
                } else {
                    unreadable++;
                    if (result.status === 'fulfilled') code ??= result.value.code;
                }
            }
        } while (continuation);
        if (!pages.length && unreadable) return { state: 'unavailable', reason: 'unreadable', ...(code ? { code } : {}) };
        return { state: 'ready', pages, ...(unreadable ? { unreadable } : {}) };
    } catch {
        signal?.throwIfAborted();
        return { state: 'unavailable', reason: 'unreadable' };
    }
}
