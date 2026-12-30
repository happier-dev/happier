import {
    prepareArtifactVisualSnapshotV1,
    projectArtifactVisualSnapshotWordsV1,
} from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { ARTIFACT_HTML_BUNDLE_MIME_V1, type ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { WidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets';

import type { ArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import type {
    HostedHtmlVisualSnapshotReader,
    HostedHtmlVisualSnapshotResult,
} from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { buildWidgetSnapshotPreview, type WidgetSnapshotCapture } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { randomUUID } from '@/platform/randomUUID';

import { declarativeVisualSnapshotHtml } from './declarativeVisualSnapshotHtml';

export type VisualSnapshotSource = Readonly<{ sessionId: string; itemId: string; revision: string }>;
export type VisualSnapshotCapture =
    | Readonly<{ kind: 'hostedHtml'; read?: HostedHtmlVisualSnapshotReader }>
    | Readonly<{ kind: 'declarative'; read: () => WidgetSnapshotCapture | null }>;
export type VisualSnapshotPreview = Readonly<{
    /** The document it becomes once it is posted. */
    artifactId: string;
    bundle: ArtifactHtmlBundleV1;
    words: ReturnType<typeof projectArtifactVisualSnapshotWordsV1>;
    asOf: string;
    unavailablePlaces: number;
    declarative?: WidgetSnapshotPreviewV1;
}>;
export type VisualSnapshotCaptureFailure = Readonly<{
    ok: false;
    code: Extract<HostedHtmlVisualSnapshotResult, { ok: false }>['code'] | 'capture_not_current' | 'content_unavailable';
}>;
type CreateArtifact = ArtifactActionsClient['createArtifact'];
export type VisualSnapshotPostResult = Awaited<ReturnType<CreateArtifact>>;
export type OpenVisualSnapshotResult = VisualSnapshotCaptureFailure | Readonly<{
    ok: true;
    preview: VisualSnapshotPreview;
    post: () => Promise<VisualSnapshotPostResult>;
}>;

/** Read the mounted source once, then retain the exact bytes and create identity for confirmation and retry. */
export async function openVisualSnapshot(input: Readonly<{
    source: VisualSnapshotSource;
    title: string;
    capture: VisualSnapshotCapture;
    create: CreateArtifact;
    signal?: AbortSignal;
}>): Promise<OpenVisualSnapshotResult> {
    const { source, title, capture, create, signal } = input;
    if (signal?.aborted) return { ok: false, code: 'capture_cancelled' };
    const now = Date.now();
    let result: HostedHtmlVisualSnapshotResult;
    let declarative: WidgetSnapshotPreviewV1 | null = null;
    if (capture.kind === 'hostedHtml') {
        if (!capture.read) return { ok: false, code: 'frame_missing' };
        result = await capture.read(source.revision, signal);
    } else {
        const shown = capture.read();
        if (!shown) return { ok: false, code: 'frame_missing' };
        if (!shown.readAuthorized) return { ok: false, code: 'content_unavailable' };
        declarative = buildWidgetSnapshotPreview(shown, title, now);
        if (!declarative) return { ok: false, code: 'capture_not_current' };
        result = { ok: true, html: declarativeVisualSnapshotHtml(declarative), unavailablePlaces: 0 };
    }
    if (!result.ok) return result;
    if (signal?.aborted) return { ok: false, code: 'capture_cancelled' };

    const bundle = prepareArtifactVisualSnapshotV1(result.html);
    const preview: VisualSnapshotPreview = {
        artifactId: randomUUID(),
        bundle,
        words: projectArtifactVisualSnapshotWordsV1(bundle),
        asOf: declarative?.asOf ?? new Date(now).toISOString(),
        unavailablePlaces: result.unavailablePlaces,
        ...(declarative ? { declarative } : {}),
    };
    const payload = {
        artifactId: preview.artifactId,
        header: { kind: 'html', title, mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
        visualSnapshot: { ...source, at: Date.parse(preview.asOf), unavailablePlaces: preview.unavailablePlaces },
        body: JSON.stringify(bundle),
    };
    let inFlight: Promise<VisualSnapshotPostResult> | undefined;
    let posted: VisualSnapshotPostResult | undefined;
    const post = () => {
        if (posted) return Promise.resolve(posted);
        inFlight ??= create(payload, { confirmed: true, defaultSessionId: source.sessionId, signal })
            .then(outcome => {
                if ('approvalId' in outcome || outcome.ok) posted = outcome;
                return outcome;
            })
            .finally(() => { inFlight = undefined; });
        return inFlight;
    };
    return { ok: true, preview, post };
}
