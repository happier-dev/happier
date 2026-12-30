import { Platform } from 'react-native';
import type { UsageExportDocument } from '@happier-dev/protocol/usage/usageExport';
import { createWebDownloadFileSink } from '@/hooks/workspaces/transfers/webDownloadFileSink';
import { downloadWebFile } from '@/sync/runtime/files/downloadWebFile';
import type { UsageRecapDeliveryOutcome } from '@happier-dev/protocol/usage/usageRecap';
import { log } from '@/log';
import { shareNativeDownload } from '@/sync/runtime/files/nativeCacheFileSink';

/**
 * The one place usage exports become a file.
 *
 * The native cache write and the web download are the same mechanics for every
 * usage surface. Recap downloads stream admitted document bytes. Calendar and
 * Team exports also accept already serialized text.
 */

type UsageExportDelivery = Pick<UsageExportDocument, 'fileName' | 'mediaType' | 'bytes'>;
type UsageFileDeliveryOptions = Readonly<{
    isCurrent?: () => boolean;
    action?: 'save' | 'share';
}>;

export async function deliverUsageExportDocument(input: UsageExportDelivery,
    { isCurrent, action }: UsageFileDeliveryOptions = {}): Promise<UsageRecapDeliveryOutcome> {
    if (isCurrent?.() === false) return { kind: 'cancelled' };
    try {
        const fill = async (sink: Readonly<{ writeBytes: (bytes: Uint8Array) => Promise<void> }>) => {
            for (const chunk of input.bytes()) {
                if (isCurrent?.() === false) return false;
                await sink.writeBytes(chunk);
            }
            if (isCurrent?.() === false) return false;
        };
        if (Platform.OS !== 'web') {
            const result = await shareNativeDownload({ name: input.fileName, mimeType: input.mediaType, isCurrent, action }, fill);
            if (result.status === 'cache_unavailable') throw new Error(result.error);
            if (result.status === 'canceled') return { kind: 'cancelled' };
            if (result.status === 'unavailable') return { kind: 'unavailable', reason: 'delivery_target_unavailable' };
            return result.completion === 'confirmed' ? { kind: 'delivered' }
                : { kind: 'failed', reason: 'outcome_unobservable', handoff: 'presented' };
        }
        const sink = await createWebDownloadFileSink({});
        let retain = false;
        try {
            if (await fill(sink) === false) return { kind: 'cancelled' };
            await sink.close();
            if (isCurrent?.() === false) return { kind: 'cancelled' };
            const file = await sink.getFile();
            if (isCurrent?.() === false) return { kind: 'cancelled' };
            downloadWebFile(new Blob([file], { type: input.mediaType }), input.fileName, sink.cleanup);
            retain = true;
            return { kind: 'delivered' };
        } finally {
            if (!retain) await sink.cleanup().catch(() => { /* Keep the settled delivery outcome. */ });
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
}> & UsageFileDeliveryOptions;

export async function deliverUsageTextDocument(input: UsageTextDocument): Promise<UsageRecapDeliveryOutcome> {
    if (input.isCurrent?.() === false) return { kind: 'cancelled' };
    if (Platform.OS === 'web') {
        downloadWebFile(new Blob([input.content], { type: input.mimeType }), input.fileName);
        return { kind: 'delivered' };
    }
    return deliverUsageExportDocument({ fileName: input.fileName, mediaType: input.mimeType,
        *bytes() { yield new TextEncoder().encode(input.content); } }, input);
}

/** Existing calendar and Team export buttons acknowledge the platform handoff. */
export async function exportUsageTextDocument(input: UsageTextDocument): Promise<boolean> {
    const result = await deliverUsageTextDocument(input);
    return result.kind === 'delivered' || result.kind === 'failed' && result.handoff === 'presented';
}
