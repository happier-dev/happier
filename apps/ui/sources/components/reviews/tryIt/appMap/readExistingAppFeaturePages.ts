import { APP_FEATURE_PAGE_FOLDER, parseAppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { workspaceListDirectory, workspaceReadFile, workspaceStatFile } from '@/sync/ops/workspaceFileSystem';
import type { WorkspaceFileSystemTarget } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import { decodeWorkspaceFileText, restoreWorkspaceFileTextBom } from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import type { ExistingAppFeaturePage } from './appMapProposal';

export type ExistingAppFeaturePagesRead =
    | Readonly<{ state: 'ready'; pages: readonly ExistingAppFeaturePage[] }>
    | Readonly<{ state: 'unavailable'; reason: 'no_checkout' | 'unreadable'; code?: string }>;

export async function readExistingAppFeaturePages(
    target: WorkspaceFileSystemTarget | null,
    signal?: AbortSignal,
): Promise<ExistingAppFeaturePagesRead> {
    if (!target) return { state: 'unavailable', reason: 'no_checkout' };
    const folder = APP_FEATURE_PAGE_FOLDER;
    const pages: ExistingAppFeaturePage[] = [];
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
            for (const entry of listing.entries) {
                if (entry.type !== 'file' || !entry.name.endsWith('.md')) continue;
                const read = await workspaceReadFile(target, `${folder}/${entry.name}`, { wholeFile: true, signal, knownSizeBytes: entry.size });
                if (!read.success) return { state: 'unavailable', reason: 'unreadable', code: read.errorCode };
                if (read.eof === false) return { state: 'unavailable', reason: 'unreadable' };
                const decoded = await decodeWorkspaceFileText(read.content);
                if (decoded.kind !== 'text') return { state: 'unavailable', reason: 'unreadable' };
                const text = restoreWorkspaceFileTextBom(decoded.text, decoded);
                const page = parseAppFeaturePageV1(entry.name.slice(0, -3), text);
                if (!page) return { state: 'unavailable', reason: 'unreadable' };
                pages.push({ page, text });
            }
        } while (continuation);
        signal?.throwIfAborted();
        return { state: 'ready', pages };
    } catch {
        signal?.throwIfAborted();
        return { state: 'unavailable', reason: 'unreadable' };
    }
}
