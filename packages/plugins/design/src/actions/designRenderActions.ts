import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { BrowserScreenshotMediaReferenceV1 } from '@happier-dev/plugin-sdk/browser';
import type { MountedRenderRequestV1, MountedRenderResponseV1 } from '@happier-dev/plugin-sdk/ui/client';

import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import type { DesignRasterScale } from '../artifacts/designExport.js';
import { lintDesignGeometry } from '../artifacts/designLint.js';
import { applyDesignParameters, inspectDesignParameterBindings } from '../artifacts/designParameters.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import type { DesignBreakpointProjection, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { designWorkWithEffectiveTokens, resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { DESIGN_ACTION_IDS, designCheckHint } from './designActionIds.js';
import type { OpenedDesignBreakpointBasis } from './designWorkBreakpoints.js';
import { renderInput, type DesignPdfPage, type RenderActionId, type RepoRenderTarget } from './designRenderDeclarations.js';

export { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, isDesignRenderAction } from './designActionIds.js';
export { openRepoWorkOnDaemon, readWorkBreakpoints } from './designActions.js';

type RenderTarget = MountedRenderRequestV1['target'];
type PdfOperation = Readonly<{ kind: 'pdf'; allPages?: true }>;
type RenderOperation = MountedRenderRequestV1['operation'] | PdfOperation;
type RenderResult = Extract<MountedRenderResponseV1, { status: 'rendered' }>;
type RenderObservation = RenderResult['observation'] | Readonly<{ kind: 'pdf'; pdfBase64: string }>;
type FiniteRenderObservation = Exclude<RenderObservation, { imageRef: BrowserScreenshotMediaReferenceV1 }>;
type DesignRenderTarget = RenderTarget | RepoRenderTarget;
export { DesignRepoRenderTargetSchema } from './designRepoContracts.js';

type Viewport = Readonly<{ width: number; height: number }>;
type FiniteDesignFrame = Readonly<{ viewport: Viewport }> & (
    | Readonly<{ operation: { kind: 'screenshot' }; rasterExpression: string }>
    | Readonly<{ operation: Exclude<RenderOperation, { kind: 'screenshot' }>; html: string }>
);
type RenderContent = Readonly<{ work: DesignWorkV1; provenance?: OpenedDesignBreakpointBasis['artifact']['provenance'];
    breakpoints?: DesignBreakpointProjection; repoTokenModes?: readonly DesignTokenModeV1[]; media?: Readonly<{
    assets: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces: readonly DesignPackageFontFaceV1[];
}> }>;

type OpenedDesignSnapshot = Readonly<{
    artifact: Readonly<{
        artifactId: string;
        header: Readonly<Record<string, unknown>>;
        provenance?: OpenedDesignBreakpointBasis['artifact']['provenance'];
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
    /** The App's preview reads the PNG directly. Explicit Artifact exports still persist. */
    inlineScreenshot?: true;
    reverse(request: MountedRenderRequestV1, clientId?: string): Promise<MountedRenderResponseV1
        | Readonly<{ v: 1; status: 'transport_failure'; errorCode: string; error?: string; details?: JsonValue }>>;
    open(target: RenderTarget): Promise<OpenedDesignSnapshot | null>;
    readBreakpoints?(opened: Readonly<{ artifact: OpenedDesignBreakpointBasis['artifact']; work: DesignWorkV1 }>): Promise<DesignBreakpointProjection>;
    openRepo(ref: RepoRenderTarget['ref'], basis: RepoRenderTarget['repoSaveBasis']): Promise<RenderContent>;
    render(frames: readonly FiniteDesignFrame[]): Promise<
        | Readonly<{ ok: true; observations: readonly FiniteRenderObservation[]; cleanupFailed?: true }>
        | Readonly<{ ok: false; errorCode: string; message?: string; cleanupFailed?: true }>>;
    persist(pngBase64: string, ref: DesignRenderTarget['ref'], destination: CaptureDestination): Promise<SavedScreenshot>;
}>;

function failure(code: string, message: string, cleanupFailed?: true): never {
    throw new PluginError({ code, message, ...(cleanupFailed ? { details: { cleanupFailed } } : {}) });
}

function exactArtifactContent(snapshot: OpenedDesignSnapshot, requested: RenderTarget): RenderContent {
    const { artifact, bytes } = snapshot;
    // The drawing is the body. Its title may have moved on since, as each later save does.
    if (artifact.artifactId !== requested.ref.artifactId || artifact.revision.bodyVersion !== requested.revision.bodyVersion) {
        failure('stale_renderer', 'The exact Design Artifact revision is unavailable.');
    }
    return { ...decodeDesignWorkContent(artifact, bytes), provenance: artifact.provenance };
}

function resolveRenderFrame({ work, media, breakpoints, repoTokenModes }: RenderContent, requested: DesignRenderTarget) {
    const scene = resolveDesignRenderScene(work, requested, breakpoints, repoTokenModes);
    if (!scene.ok) failure(scene.code, 'The requested Design frame, viewport, or mode is unavailable.');
    const { frame, viewport, tokens } = scene;
    return { frame, viewport, tokens: tokens ?? {},
        ...(media ? { assets: media.assets, fontFaces: media.fontFaces } : {}) };
}

async function compileFrame(content: RenderContent, requested: DesignRenderTarget,
    operation: RenderOperation, pages?: readonly DesignPdfPage[]): Promise<FiniteDesignFrame> {
    const renderScene = resolveRenderFrame(content, requested);
    const { viewport } = renderScene;
    if (operation.kind === 'screenshot') {
        const { compileDesignRasterExpression } = await import('../render/mountedDesignRender.js');
        return { operation: { kind: 'screenshot' }, viewport, rasterExpression: compileDesignRasterExpression(renderScene) };
    }
    const { compileDesignRenderDocument, compileDesignPrintDocument } = await import('../render/compileDesignRenderDocument.js');
    if (operation.kind === 'pdf' && pages?.length) {
        const scenes = pages.map(page => resolveRenderFrame(content, { ...requested, ...page }));
        return { operation: { kind: 'pdf', allPages: true }, viewport, html: compileDesignPrintDocument([renderScene, ...scenes]) };
    }
    return { operation, viewport, html: compileDesignRenderDocument(renderScene) };
}

async function renderResult(requested: DesignRenderTarget, placement: 'mounted' | 'daemon', engine: RenderResult['engine'],
    viewport: Viewport, observation: RenderObservation, effects: Pick<DesignRenderEffects, 'signal'> & Partial<Pick<DesignRenderEffects, 'persist'>>, destination: CaptureDestination | 'inline',
    scale: DesignRasterScale | undefined, cleanupFailed?: true): Promise<JsonValue> {
    const identity = 'repoSaveBasis' in requested ? {
        ref: requested.ref, frameId: requested.frameId, frameRevision: requested.frameRevision,
        viewportId: requested.viewportId, modeId: requested.modeId,
    } : requested;
    const result = { ...identity, placement, engine, viewport, ...(cleanupFailed ? { cleanupFailed } : {}) };
    if (observation.kind === 'styles') return { ...result, observation: observation.observation };
    if (observation.kind === 'lint/geometry') {
        return { ...result, ...lintDesignGeometry(requested.frameId, { ...viewport, id: requested.viewportId }, observation, scale) };
    }
    const designCheck = designCheckHint(requested);
    if (observation.kind === 'pdf') return { ...result, designCheck, mime: 'application/pdf', pdfBase64: observation.pdfBase64 };
    if ('imageRef' in observation) {
        if (destination !== undefined) failure('design_screenshot_output_unavailable', 'The renderer did not return an image to save.');
        return { ...result, designCheck, imageRef: observation.imageRef, width: observation.imageRef.width, height: observation.imageRef.height };
    }
    effects.signal.throwIfAborted();
    if (destination === 'inline') return { ...result, designCheck, pngBase64: observation.pngBase64, ...viewport };
    if (!effects.persist) failure('design_screenshot_output_unavailable', 'The renderer did not return an image to save.');
    return { ...result, designCheck, ...await effects.persist(observation.pngBase64, requested.ref, destination), ...viewport };
}

/** Use the same Screenshot operands and result when an exact renderer is already open in this App. */
export async function captureMountedDesignScreenshot(input: JsonValue, effects: Pick<DesignRenderEffects, 'requesterAccountId' | 'signal'>
    & { reverse(request: MountedRenderRequestV1): Promise<MountedRenderResponseV1> }) {
    const parsed = renderInput[DESIGN_ACTION_IDS.screenshot].safeParse(input);
    if (!parsed.success || parsed.data.source !== 'artifact' || parsed.data.destination !== undefined
        || parsed.data.operation.kind !== 'screenshot') return undefined;
    const { target, operation } = parsed.data;
    const mounted = await effects.reverse({ v: 1, requesterAccountId: effects.requesterAccountId, target, operation });
    effects.signal.throwIfAborted();
    if (mounted.status === 'refused') failure(mounted.reason, 'The selected Design renderer refused the request.');
    if (mounted.status !== 'rendered') return undefined;
    if (mounted.observation.kind !== operation.kind) failure('invalid_render_response', 'The mounted Design renderer returned an invalid observation.');
    return renderResult(target, 'mounted', mounted.engine, mounted.viewport, mounted.observation, effects, 'inline', undefined);
}

export async function runDesignRenderAction(localId: RenderActionId, input: JsonValue, effects: DesignRenderEffects): Promise<JsonValue> {
    const parsed = renderInput[localId].safeParse(input);
    if (!parsed.success) failure('invalid_input', 'Select an exact Design frame, viewport, and mode.');
    const { target: requested, operation } = parsed.data;
    const storageDestination = 'destination' in parsed.data ? parsed.data.destination : undefined;
    const destination = operation.kind === 'screenshot' && effects.inlineScreenshot && storageDestination === undefined
        ? 'inline' : storageDestination;
    const scale = 'scale' in parsed.data ? parsed.data.scale : undefined;
    const filledValues = 'filledValues' in parsed.data ? parsed.data.filledValues : undefined;
    const answeredOnly = 'filledAnswersOnly' in parsed.data && parsed.data.filledAnswersOnly === true;
    const reportUnavailable = 'reportUnavailable' in parsed.data && parsed.data.reportUnavailable === true;
    const artifact = parsed.data.source === 'artifact' ? parsed.data : undefined;
    const tryMounted = artifact && operation.kind !== 'pdf' && filledValues === undefined
        ? async (cleanupFailed?: true): Promise<JsonValue | undefined> => {
            const { clientId, target } = artifact;
            const mounted = await effects.reverse({ v: 1, requesterAccountId: effects.requesterAccountId, target, operation }, clientId);
            effects.signal.throwIfAborted();
            if (mounted.status === 'rendered') {
                if (mounted.observation.kind !== operation.kind) failure('invalid_render_response', 'The mounted Design renderer returned an invalid observation.', cleanupFailed);
                return renderResult(target, 'mounted', mounted.engine, mounted.viewport, mounted.observation, effects, destination, scale, cleanupFailed);
            }
            if (mounted.status === 'transport_failure') {
                const details = cleanupFailed
                    ? { cleanupFailed, ...(mounted.details === undefined ? {} : { mounted: mounted.details }) }
                    : mounted.details;
                throw new PluginError({ code: mounted.errorCode, message: mounted.error ?? 'The mounted Design renderer did not complete the request.',
                    ...(details === undefined ? {} : { details }) });
            }
            if (mounted.status === 'refused') failure(mounted.reason, 'The selected Design renderer refused the request.', cleanupFailed);
            if (clientId) {
                if (reportUnavailable && mounted.reason !== 'stale_renderer') return { unavailable: mounted.reason };
                failure(mounted.reason, 'The selected Design renderer is unavailable.');
            }
            return undefined;
        } : undefined;
    const preferManaged = operation.kind === 'screenshot' && !artifact?.clientId
        && 'preferManaged' in parsed.data && parsed.data.preferManaged === true;
    effects.signal.throwIfAborted();
    if (artifact?.clientId && operation.kind === 'pdf') {
        failure('design_pdf_requires_chromium', 'Choose a connected Machine with managed Chromium to export PDF.');
    }
    if (tryMounted && !preferManaged) {
        const result = await tryMounted();
        if (result !== undefined) return result;
    }

    let content: RenderContent;
    if (parsed.data.source === 'artifact') {
        const snapshot = await effects.open(parsed.data.target);
        if (!snapshot) failure('design_content_unavailable', 'The exact Design snapshot is unavailable to this requester.');
        content = exactArtifactContent(snapshot, parsed.data.target);
    } else {
        const { target } = parsed.data;
        content = await effects.openRepo(target.ref, target.repoSaveBasis);
    }
    const pages = 'pages' in parsed.data ? parsed.data.pages : undefined;
    const { work, provenance } = content;
    if (parsed.data.source === 'artifact' && operation.kind === 'screenshot' && operation.draftScene) {
        const { frameId, frameRevision } = requested;
        const base = resolveDesignRenderScene(work, { frameId, frameRevision });
        if (!base.ok) failure(base.code, 'The requested Design frame, viewport, or mode is unavailable.');
        content = { ...content, work: operation.draftScene };
    }
    const { viewports } = content.work;
    if (effects.readBreakpoints && (!viewports.some(viewport => viewport.id === requested.viewportId)
        || pages?.some(page => !viewports.some(viewport => viewport.id === page.viewportId)))) {
        content = { ...content, breakpoints: await effects.readBreakpoints({ artifact: { provenance }, work }) };
    }
    effects.signal.throwIfAborted();
    let sceneTarget = requested;
    if (filledValues !== undefined) {
        // A mounted renderer has the saved scene. Fill renders an unsaved variant of that exact source revision.
        resolveRenderFrame(content, requested);
        const effective = designWorkWithEffectiveTokens(content.work, content.repoTokenModes);
        const [filled] = applyDesignParameters(effective, content.media, { rows: [{ values: filledValues }],
            frameIds: [requested.frameId] }, undefined, undefined, { answeredOnly });
        const selected = filled!.frames[0]!;
        sceneTarget = { ...requested, frameId: selected.frameId, frameRevision: selected.frameRevision,
            modeId: selected.modeId ?? requested.modeId };
        content = { ...content, work: filled!.work, ...(filled!.media ? { media: filled!.media } : {}) };
    }
    const frame = await compileFrame(content, sceneTarget, operation, pages);
    const rendered = await effects.render([frame]);
    if (!rendered.ok) {
        const rendererUnavailable = rendered.errorCode === 'design_renderer_unavailable' || rendered.errorCode === 'adapter_unavailable';
        const unavailable = rendererUnavailable
            || rendered.errorCode === 'sandbox_unavailable' || rendered.errorCode === 'browser_runtime_provisioning_failed';
        if (unavailable && preferManaged && tryMounted) {
            effects.signal.throwIfAborted();
            const result = await tryMounted(rendered.cleanupFailed);
            if (result !== undefined) return result;
        }
        if (unavailable && reportUnavailable) {
            return { unavailable: rendered.errorCode, ...(rendered.cleanupFailed ? { cleanupFailed: true } : {}) };
        }
        if (operation.kind === 'pdf' && rendererUnavailable) {
            failure('design_pdf_requires_chromium', 'Choose a connected Machine with managed Chromium to export PDF.', rendered.cleanupFailed);
        }
        failure(rendered.errorCode, rendered.message ?? 'Managed Chromium could not render the Design frame.', rendered.cleanupFailed);
    }
    const observation = rendered.observations[0];
    if (!observation || observation.kind !== operation.kind) failure('invalid_render_response', 'Managed Chromium returned an invalid observation.', rendered.cleanupFailed);
    const report = observation.kind === 'lint/geometry' ? {
        ...observation, parameterBindings: inspectDesignParameterBindings(content.work, content.work.frames[sceneTarget.frameId]!),
    } : observation;
    return renderResult(requested, 'daemon', 'chromium', frame.viewport, report, effects, destination, scale, rendered.cleanupFailed);
}
