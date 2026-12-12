import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { BrowserScreenshotMediaReferenceV1 } from '@happier-dev/plugin-sdk/browser';
import type { MountedRenderRequestV1, MountedRenderResponseV1 } from '@happier-dev/plugin-sdk/ui/client';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { lintDesignGeometry } from '../artifacts/designLint.js';
import { inspectDesignParameterBindings } from '../artifacts/designParameters.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import type { DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { renderInput, type RenderActionId, type RepoRenderTarget } from './designRenderDeclarations.js';

export { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
export { openRepoWorkOnDaemon } from './designActions.js';

type RenderTarget = MountedRenderRequestV1['target'];
type PdfOperation = Readonly<{ kind: 'pdf' }>;
type RenderOperation = MountedRenderRequestV1['operation'] | PdfOperation;
type RenderResult = Extract<MountedRenderResponseV1, { status: 'rendered' }>;
type RenderObservation = RenderResult['observation'] | Readonly<{ kind: 'pdf'; pdfBase64: string }>;
type FiniteRenderObservation = Exclude<RenderObservation, { imageRef: BrowserScreenshotMediaReferenceV1 }>;
type DesignRenderTarget = RenderTarget | RepoRenderTarget;
type Viewport = Readonly<{ width: number; height: number }>;
type FiniteDesignFrame = Readonly<{ viewport: Viewport }> & (
    | Readonly<{ operation: { kind: 'screenshot' }; rasterExpression: string }>
    | Readonly<{ operation: Exclude<RenderOperation, { kind: 'screenshot' }>; html: string }>
);
type RenderContent = Readonly<{ work: DesignWorkV1; repoTokenModes?: readonly DesignTokenModeV1[]; media?: Readonly<{
    assets: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces: readonly DesignPackageFontFaceV1[];
}> }>;

type OpenedDesignSnapshot = Readonly<{
    artifact: Readonly<{
        artifactId: string;
        header: Readonly<Record<string, unknown>>;
        revision: RenderTarget['revision'];
        body: string | null | Readonly<{ mime: string }>;
    }>;
    bytes?: Uint8Array;
}>;
type SavedScreenshot = Readonly<{ imageRef: BrowserScreenshotMediaReferenceV1 }>
    | Readonly<{ artifactRef: RenderTarget['ref'] & { revision: RenderTarget['revision'] };
        digest: string; byteSize: number; mime: 'image/png' }>;
type CaptureDestination = 'artifact' | undefined;

/** Daemon-only continuation. No documents, credentials, or runner state are Action operands. */
export type DesignRenderEffects = Readonly<{
    requesterAccountId: string;
    signal: AbortSignal;
    reverse(request: MountedRenderRequestV1, clientId?: string): Promise<MountedRenderResponseV1
        | Readonly<{ v: 1; status: 'transport_failure'; errorCode: string; error?: string; details?: JsonValue }>>;
    open(target: RenderTarget): Promise<OpenedDesignSnapshot | null>;
    openRepo(ref: RepoRenderTarget['ref'], basis: RepoRenderTarget['repoSaveBasis']): Promise<RenderContent>;
    render(frames: readonly FiniteDesignFrame[]): Promise<
        | Readonly<{ ok: true; observations: readonly FiniteRenderObservation[]; cleanupFailed?: true }>
        | Readonly<{ ok: false; errorCode: string; cleanupFailed?: true }>>;
    persist(pngBase64: string, ref: DesignRenderTarget['ref'], destination: CaptureDestination): Promise<SavedScreenshot>;
}>;

export function isDesignRenderAction(localId: string): localId is RenderActionId {
    return Object.hasOwn(renderInput, localId);
}

function failure(code: string, message: string, cleanupFailed?: true): never {
    throw new PluginError({ code, message, ...(cleanupFailed ? { details: { cleanupFailed } } : {}) });
}

function exactArtifactContent(snapshot: OpenedDesignSnapshot, requested: RenderTarget): RenderContent {
    const { artifact, bytes } = snapshot;
    if (artifact.artifactId !== requested.ref.artifactId || !pluginJsonValuesEqual(artifact.revision, requested.revision)) {
        failure('stale_renderer', 'The exact Design Artifact revision is unavailable.');
    }
    return decodeDesignWorkContent(artifact, bytes);
}

async function compileFrame({ work, media, repoTokenModes }: RenderContent, requested: DesignRenderTarget,
    operation: RenderOperation): Promise<FiniteDesignFrame> {
    const scene = resolveDesignRenderScene(work, requested, undefined, repoTokenModes);
    if (!scene.ok) failure(scene.code, 'The requested Design frame, viewport, or mode is unavailable.');
    const { frame, viewport, tokens } = scene;
    const renderScene = { frame, viewport, tokens: tokens ?? {},
        ...(media ? { assets: media.assets, fontFaces: media.fontFaces } : {}) };
    if (operation.kind === 'screenshot') {
        const { compileDesignRasterExpression } = await import('../render/mountedDesignRender.js');
        return { operation, viewport, rasterExpression: compileDesignRasterExpression(renderScene) };
    }
    const { compileDesignRenderDocument } = await import('../render/compileDesignRenderDocument.js');
    return { operation, viewport, html: compileDesignRenderDocument(renderScene) };
}

async function renderResult(requested: DesignRenderTarget, placement: 'mounted' | 'daemon', engine: RenderResult['engine'],
    viewport: Viewport, observation: RenderObservation, effects: DesignRenderEffects, destination: CaptureDestination,
    cleanupFailed?: true): Promise<JsonValue> {
    const identity = 'repoSaveBasis' in requested ? {
        ref: requested.ref, frameId: requested.frameId, frameRevision: requested.frameRevision,
        viewportId: requested.viewportId, modeId: requested.modeId,
    } : requested;
    const result = { ...identity, placement, engine, viewport, ...(cleanupFailed ? { cleanupFailed } : {}) };
    if (observation.kind === 'styles') return { ...result, observation: observation.observation };
    if (observation.kind === 'lint/geometry') {
        return { ...result, ...lintDesignGeometry(requested.frameId, { ...viewport, id: requested.viewportId }, observation) };
    }
    if (observation.kind === 'pdf') return { ...result, mime: 'application/pdf', pdfBase64: observation.pdfBase64 };
    if ('imageRef' in observation) {
        if (destination === 'artifact') failure('design_screenshot_output_unavailable', 'The renderer did not return an image to save.');
        return { ...result, imageRef: observation.imageRef, width: observation.imageRef.width, height: observation.imageRef.height };
    }
    effects.signal.throwIfAborted();
    return { ...result, ...await effects.persist(observation.pngBase64, requested.ref, destination), ...viewport };
}

export async function runDesignRenderAction(localId: RenderActionId, input: JsonValue, effects: DesignRenderEffects): Promise<JsonValue> {
    const parsed = renderInput[localId].safeParse(input);
    if (!parsed.success) failure('invalid_input', 'Select an exact Design frame, viewport, and mode.');
    const { target: requested, operation } = parsed.data;
    const destination = 'destination' in parsed.data ? parsed.data.destination : undefined;
    effects.signal.throwIfAborted();
    let content: RenderContent;
    if (parsed.data.source === 'artifact') {
        const { clientId, target } = parsed.data;
        if (operation.kind === 'pdf') {
            if (clientId) failure('design_pdf_requires_chromium', 'Choose a connected Machine with managed Chromium to export PDF.');
        } else {
            const mounted = await effects.reverse({ v: 1, requesterAccountId: effects.requesterAccountId, target, operation }, clientId);
            effects.signal.throwIfAborted();
            if (mounted.status === 'rendered') {
                if (mounted.observation.kind !== operation.kind) failure('invalid_render_response', 'The mounted Design renderer returned an invalid observation.');
                return renderResult(target, 'mounted', mounted.engine, mounted.viewport, mounted.observation, effects, destination);
            }
            if (mounted.status === 'transport_failure') {
                throw new PluginError({ code: mounted.errorCode, message: mounted.error ?? 'The mounted Design renderer did not complete the request.',
                    ...(mounted.details === undefined ? {} : { details: mounted.details }) });
            }
            if (mounted.status === 'refused' || clientId) failure(mounted.reason, 'The selected Design renderer is unavailable.');
        }

        const snapshot = await effects.open(target);
        if (!snapshot) failure('design_content_unavailable', 'The exact Design snapshot is unavailable to this requester.');
        content = exactArtifactContent(snapshot, target);
    } else {
        const { target } = parsed.data;
        content = await effects.openRepo(target.ref, target.repoSaveBasis);
    }
    effects.signal.throwIfAborted();
    const frame = await compileFrame(content, requested, operation);
    const rendered = await effects.render([frame]);
    if (!rendered.ok) {
        if (operation.kind === 'pdf' && (rendered.errorCode === 'design_renderer_unavailable' || rendered.errorCode === 'adapter_unavailable')) {
            failure('design_pdf_requires_chromium', 'Choose a connected Machine with managed Chromium to export PDF.', rendered.cleanupFailed);
        }
        failure(rendered.errorCode, 'Managed Chromium could not render the Design frame.', rendered.cleanupFailed);
    }
    const observation = rendered.observations[0];
    if (!observation || observation.kind !== operation.kind) failure('invalid_render_response', 'Managed Chromium returned an invalid observation.', rendered.cleanupFailed);
    const report = observation.kind === 'lint/geometry' ? {
        ...observation, parameterBindings: inspectDesignParameterBindings(content.work, content.work.frames[requested.frameId]!),
    } : observation;
    return renderResult(requested, 'daemon', 'chromium', frame.viewport, report, effects, destination, rendered.cleanupFailed);
}
