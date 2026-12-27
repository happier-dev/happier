import { isDeepStrictEqual } from 'node:util';
import type { BrowserScreenshotMediaReferenceV1 } from '@happier-dev/protocol';
import { BrowserScreenshotMediaReferenceV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { SessionImageMediaReferenceV1Schema } from '@happier-dev/protocol/sessions/media/imageReferenceV1';
import { configuration } from '@/configuration';
import {
    BrowserMediaUnavailableError,
    browserMediaToStructuredImageInput,
    SessionMediaUnavailableError,
    sessionMediaToStructuredImageInput,
    verifySessionStructuredImageInput,
} from '@/session/attachments/resolveTrustedSessionAttachmentLocalImagePaths';

type McpImageContent = { type: 'image'; data: string; mimeType: string };

function readBrowserResultMedia(value: unknown): readonly BrowserScreenshotMediaReferenceV1[] {
    const references = new Map<string, BrowserScreenshotMediaReferenceV1>();
    const visit = (entry: unknown): void => {
        if (!entry || typeof entry !== 'object') return;
        if (Array.isArray(entry)) { entry.forEach(visit); return; }
        const record = entry as Record<string, unknown>;
        if (record.mediaKind === 'image' && typeof record.mediaId === 'string') {
            const parsed = BrowserScreenshotMediaReferenceV1Schema.safeParse(record);
            if (!parsed.success) throw new BrowserMediaUnavailableError();
            const existing = references.get(parsed.data.mediaId);
            if (existing && !isDeepStrictEqual(existing, parsed.data)) throw new BrowserMediaUnavailableError();
            references.set(parsed.data.mediaId, parsed.data);
            return;
        }
        Object.values(record).forEach(visit);
    };
    visit(value);
    return [...references.values()];
}

/**
 * The pictures an Action answer carries, for every way a Session gets its tools. Action dispatch owns
 * consent and redaction, so only its Browser and Computer captures are projected; an arbitrary plugin
 * or other result is not a file claim, and the receipt of a clear names pictures that were discarded.
 */
export async function projectActionResultImages(params: Readonly<{
    actionId: unknown;
    result: unknown;
    sessionId: string | null | undefined;
    /** The Session a Browser Action was addressed to, when it is not the bound one. */
    browserSessionId?: string | null;
    workingDirectory: string | null | undefined;
}>): Promise<McpImageContent[]> {
    const actionId = typeof params.actionId === 'string' ? params.actionId.trim() : '';
    const verify = async (sessionId: string | null | undefined, image: Readonly<Record<string, unknown>>,
        unavailable: () => Error): Promise<McpImageContent> => {
        if (!sessionId) throw new SessionMediaUnavailableError();
        const verified = await verifySessionStructuredImageInput({
            cwd: params.workingDirectory ?? process.cwd(),
            sessionId,
            image,
            maxBytes: configuration.filesUploadMaxFileBytes,
        });
        if (verified.status !== 'verified') throw unavailable();
        return { type: 'image', data: verified.bytes.toString('base64'), mimeType: verified.mimeType };
    };
    if (actionId.startsWith('browser.context.') && actionId !== 'browser.context.clear') {
        return await Promise.all(readBrowserResultMedia(params.result).map(media =>
            verify(params.browserSessionId ?? params.sessionId, browserMediaToStructuredImageInput(media), () => new BrowserMediaUnavailableError())));
    }
    if (actionId === 'computer.capture') {
        const capture = params.result && typeof params.result === 'object' && !Array.isArray(params.result)
            ? params.result as Record<string, unknown> : null;
        if (capture?.status !== 'captured') return [];
        const media = SessionImageMediaReferenceV1Schema.safeParse(capture.media);
        if (!media.success) throw new SessionMediaUnavailableError();
        return [await verify(params.sessionId, sessionMediaToStructuredImageInput(media.data), () => new SessionMediaUnavailableError())];
    }
    return [];
}
