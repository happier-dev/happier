import { Platform } from 'react-native';
import type { UsageExportDocument } from '@happier-dev/protocol/usage/usageExport';
import { createWebDownloadFileSink } from '@/hooks/workspaces/transfers/webDownloadFileSink';
import { downloadWebFile } from '@/sync/runtime/files/downloadWebFile';
import type { UsageRecapDeliveryOutcome } from '@happier-dev/protocol/usage/usageRecap';
import { log } from '@/log';
import { createNativeCacheFileSink, shareNativeCacheFile } from '@/sync/runtime/files/nativeCacheFileSink';

/**
 * The one place usage exports become a file.
 *
 * The native cache write and the web download are the same mechanics for every
 * usage surface. Recap downloads stream admitted document bytes. Calendar and
 * Team exports also accept already serialized text.
 */

type UsageExportDelivery = Pick<UsageExportDocument, 'fileName' | 'mediaType' | 'bytes'>;

export async function deliverUsageExportDocument(input: UsageExportDelivery,
    isCurrent?: () => boolean): Promise<UsageRecapDeliveryOutcome> {
    if (isCurrent?.() === false) return { kind: 'cancelled' };
    try {
        const sink = Platform.OS === 'web'
            ? { kind: 'web' as const, file: await createWebDownloadFileSink({}) }
            : { kind: 'native' as const, file: await createNativeCacheFileSink({
                directoryName: 'happier-downloads', fileName: input.fileName,
            }).then(result => {
                if (!result.ok) throw new Error(result.error);
                return result;
            }) };
        let retain = false;
        try {
            for (const chunk of input.bytes()) {
                if (isCurrent?.() === false) return { kind: 'cancelled' };
                await sink.file.writeBytes(chunk);
            }
            if (isCurrent?.() === false) return { kind: 'cancelled' };
            await sink.file.close();
            if (isCurrent?.() === false) return { kind: 'cancelled' };
            if (sink.kind === 'web') {
                const file = await sink.file.getFile();
                if (isCurrent?.() === false) return { kind: 'cancelled' };
                downloadWebFile(new Blob([file], { type: input.mediaType }), input.fileName, sink.file.cleanup);
                retain = true;
                return { kind: 'delivered' };
            }
            const result = await shareNativeCacheFile({ fileUri: sink.file.fileUri, name: input.fileName,
                mimeType: input.mediaType, isCurrent });
            if (result.status === 'canceled') return { kind: 'cancelled' };
            if (result.status === 'unavailable') return { kind: 'unavailable', reason: 'delivery_target_unavailable' };
            retain = result.retainCacheFile;
            return result.completion === 'confirmed' ? { kind: 'delivered' }
                : { kind: 'failed', reason: 'outcome_unobservable', handoff: 'presented' };
        } finally {
            if (!retain) await sink.file.cleanup().catch(() => { /* Keep the settled delivery outcome. */ });
        }
    } catch (error) {
        log.log(`Failed to export usage file: ${error instanceof Error ? error.message : String(error)}`);
        return isCurrent?.() === false ? { kind: 'cancelled' } : { kind: 'failed', reason: 'delivery_failed' };
    }
}

type UsageTextDocument = Readonly<{
    content: string;
    fileName: string;
    mimeType: string;
    isCurrent?: () => boolean;
}>;

export async function deliverUsageTextDocument(input: UsageTextDocument): Promise<UsageRecapDeliveryOutcome> {
    if (input.isCurrent?.() === false) return { kind: 'cancelled' };
    if (Platform.OS === 'web') {
        downloadWebFile(new Blob([input.content], { type: input.mimeType }), input.fileName, async () => {});
        return { kind: 'delivered' };
    }
    return deliverUsageExportDocument({ fileName: input.fileName, mediaType: input.mimeType,
        *bytes() { yield new TextEncoder().encode(input.content); } }, input.isCurrent);
}

/** Existing calendar and Team export buttons acknowledge the platform handoff. */
export async function exportUsageTextDocument(input: UsageTextDocument): Promise<boolean> {
    const result = await deliverUsageTextDocument(input);
    return result.kind === 'delivered' || result.kind === 'failed' && result.handoff === 'presented';
}
