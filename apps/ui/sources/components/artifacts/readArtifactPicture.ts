import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { deriveArtifactExcerptV1 } from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';

import { readArtifactPreview } from './artifactBrowserModel';
import { encodeImageToFit } from '@/components/ui/media/encodeImageToFit';
import type { ResourceFilePreviewBytes } from '@/components/ui/media/useFilePreviewSource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/** Enough for a card on a dense screen; the full picture is never held for one. */
const PICTURE_MAX_BYTES = 48 * 1024;

export const STILL_PAGE_WIDTH = 800;
export const STILL_PAGE_MIME = 'text/html';
/** The Home gives this reader none of the entry, they hold no key to it, or it is gone. */
export const PICTURE_WITHHELD = 'not_found';
/** Read, and there is nothing to draw: the icon stays and it isn't read again. */
const NOTHING_TO_DRAW = { text: '', mimeType: 'text/plain' } as const;

/** The page as it stands before any script runs, or nothing when it is empty until then. Its links and its network stay out. */
export async function buildStillPage(bundle: ArtifactHtmlBundleV1): Promise<string> {
    const { buildHostedHtmlDocument } = await import('@/components/plugins/hostedWeb/buildHostedHtmlDocument');
    const html = await buildHostedHtmlDocument(bundle, undefined, { network: 'none' });
    // This parser neither runs nor loads anything.
    const { body } = new DOMParser().parseFromString(html, 'text/html');
    for (const unseen of body.querySelectorAll('script, style, noscript, template')) unseen.remove();
    return body.textContent?.trim() || body.querySelector('img, svg, picture') ? html : '';
}

/** The Home has it for this person, but they hold no key. Any other failure may pass by itself. */
function holdsNoKey(error: unknown): boolean {
    const details = parseActionExecuteFailure(error)?.details;
    const reason = details && typeof details === 'object' ? Reflect.get(details, 'reason') : null;
    return reason === 'key_not_held' || reason === 'plain_account';
}

let turn: Promise<unknown> = Promise.resolve();

/** One read after another over the whole App. A row that left the screen while it waited reads nothing. */
function inTurn<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    const next = turn.then(() => {
        signal.throwIfAborted();
        return read();
    });
    turn = next.catch(() => undefined);
    return next;
}

/** What a small picture of exactly this version shows, opened on this device through the entry's own read. */
export function readArtifactPicture(entry: Readonly<{ artifactId: string; bodyVersion: number }>, lifetime: ServerAccountScopeLifetime,
    canDrawPages: boolean, signal: AbortSignal,
    onChecks?: (checks: ArtifactRevisionProvenanceV1['checks']) => void,
    /** Null: the whole picture, for a place that shows it large. */
    maxBytes: number | null = PICTURE_MAX_BYTES): Promise<ResourceFilePreviewBytes> {
    return inTurn(signal, async () => {
        const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
        const read = await readArtifactViewThroughAction(entry.artifactId, lifetime.scope, signal, { bodyVersion: entry.bodyVersion }).catch((error: unknown) => {
            if (holdsNoKey(error)) return null;
            throw error;
        });
        signal.throwIfAborted();
        if (!read) throw Object.assign(new Error('artifact_picture_unavailable'), { code: PICTURE_WITHHELD });
        const { artifact, binaryBytes, htmlPreview } = read;
        onChecks?.(artifact.provenance?.checks);
        if (htmlPreview) {
            const html = canDrawPages ? await buildStillPage(htmlPreview.bundle) : '';
            return html ? { text: html, mimeType: STILL_PAGE_MIME } : NOTHING_TO_DRAW;
        }
        const mimeType = artifact.body !== null && typeof artifact.body === 'object' ? artifact.body.mime : null;
        if (binaryBytes && mimeType?.startsWith('image/')) {
            // A drawing (SVG) has no pixels to make fewer of; it is shown as it is.
            return maxBytes === null ? { bytes: binaryBytes, mimeType } : encodeImageToFit(binaryBytes, mimeType, maxBytes).catch(() => ({ bytes: binaryBytes, mimeType }));
        }
        if (binaryBytes && mimeType === 'application/pdf' && canDrawPages) {
            const { readPdfFirstPage } = await import('@/components/ui/media/pdf/readPdfFirstPage');
            const page = await readPdfFirstPage(binaryBytes, STILL_PAGE_WIDTH, signal);
            return page ? encodeImageToFit(page, 'image/png', PICTURE_MAX_BYTES).catch(() => ({ bytes: page, mimeType: 'image/png' })) : NOTHING_TO_DRAW;
        }
        // A retained body has the current header. An empty edition has no excerpt of its own.
        if (artifact.body === undefined || artifact.body === null || artifact.body === '') return NOTHING_TO_DRAW;
        const preview = readArtifactPreview(artifact);
        if (preview.kind === 'table') return { text: deriveArtifactExcerptV1(artifact.body ?? null) ?? '', mimeType: 'text/csv' };
        return preview.kind === 'markdown' || preview.kind === 'code'
            ? { text: preview.text, mimeType: preview.kind === 'code' ? 'text/plain' : 'text/markdown' } : NOTHING_TO_DRAW;
    });
}
