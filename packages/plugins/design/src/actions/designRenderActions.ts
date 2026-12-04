import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { BrowserScreenshotMediaReferenceV1 } from '@happier-dev/plugin-sdk/browser';
import type { MountedRenderRequestV1, MountedRenderResponseV1,
    RenderStyleObservationResultV1 } from '@happier-dev/plugin-sdk/ui/client';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { decodeDesignWorkContent } from './designActions.js';
import { renderInput, type RenderActionId } from './designRenderDeclarations.js';

export { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';

type RenderTarget = MountedRenderRequestV1['target'];
type RenderOperation = MountedRenderRequestV1['operation'];
type Viewport = Readonly<{ width: number; height: number }>;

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
    | Readonly<{ artifactRef: RenderTarget['ref'] & { revision: RenderTarget['revision'] } }>;

/** Daemon-only continuation. No documents, credentials, or runner state are Action operands. */
export type DesignRenderEffects = Readonly<{
    requesterAccountId: string;
    signal: AbortSignal;
    reverse(request: MountedRenderRequestV1, clientId?: string): Promise<MountedRenderResponseV1
        | Readonly<{ v: 1; status: 'transport_failure'; errorCode: string; error?: string; details?: JsonValue }>>;
    open(target: RenderTarget): Promise<OpenedDesignSnapshot | null>;
    render(frames: readonly Readonly<{ html: string; viewport: Viewport; operation: RenderOperation }>[]): Promise<
        | Readonly<{ ok: true; observations: readonly (Readonly<{ kind: 'screenshot'; pngBase64: string }>
            | Readonly<{ kind: 'styles'; observation: RenderStyleObservationResultV1 }>)[]; cleanupFailed?: true }>
        | Readonly<{ ok: false; errorCode: string; cleanupFailed?: true }>>;
    persist(pngBase64: string, ref: RenderTarget['ref']): Promise<SavedScreenshot>;
}>;

function failure(code: string, message: string, cleanupFailed?: true): never {
    throw new PluginError({ code, message, ...(cleanupFailed ? { details: { cleanupFailed } } : {}) });
}

async function compileFrame(snapshot: OpenedDesignSnapshot, requested: RenderTarget) {
    const { artifact, bytes } = snapshot;
    if (artifact.artifactId !== requested.ref.artifactId || !pluginJsonValuesEqual(artifact.revision, requested.revision)) {
        failure('stale_renderer', 'The exact Design Artifact revision is unavailable.');
    }
    const { work, media } = decodeDesignWorkContent(artifact, bytes);
    const scene = resolveDesignRenderScene(work, requested);
    if (!scene.ok) failure(scene.code, 'The requested Design frame, viewport, or mode is unavailable.');
    const { frame, viewport, tokens } = scene;
    const { compileDesignRenderDocument } = await import('../render/compileDesignRenderDocument.js');
    const html = compileDesignRenderDocument({ frame, viewport, tokens: tokens ?? {},
        ...(media ? { assets: media.assets, fontFaces: media.fontFaces } : {}) });
    return { html, viewport };
}

export async function runDesignRenderAction(localId: RenderActionId, input: JsonValue, effects: DesignRenderEffects): Promise<JsonValue> {
    const parsed = renderInput[localId].safeParse(input);
    if (!parsed.success) failure('invalid_input', 'Select an exact Design frame, viewport, and mode.');
    const { clientId, target: requested, operation } = parsed.data;
    effects.signal.throwIfAborted();
    const mounted = await effects.reverse({ v: 1, requesterAccountId: effects.requesterAccountId, target: requested, operation }, clientId);
    effects.signal.throwIfAborted();
    const identity = requested;
    if (mounted.status === 'rendered') {
        const { observation, engine, viewport } = mounted;
        const result = { ...identity, placement: 'mounted', engine, viewport } as const;
        if (observation.kind === 'styles') return { ...result, observation: observation.observation };
        if ('imageRef' in observation) return { ...result, imageRef: observation.imageRef,
            width: observation.imageRef.width, height: observation.imageRef.height };
        const screenshot = await effects.persist(observation.pngBase64, requested.ref);
        return { ...result, ...screenshot, ...viewport };
    }
    if (mounted.status === 'transport_failure') {
        throw new PluginError({ code: mounted.errorCode, message: mounted.error ?? 'The mounted Design renderer did not complete the request.',
            ...(mounted.details === undefined ? {} : { details: mounted.details }) });
    }
    if (mounted.status === 'refused' || clientId) failure(mounted.reason, 'The selected Design renderer is unavailable.');

    const snapshot = await effects.open(requested);
    if (!snapshot) failure('design_content_unavailable', 'The exact Design snapshot is unavailable to this requester.');
    effects.signal.throwIfAborted();
    const frame = await compileFrame(snapshot, requested);
    const rendered = await effects.render([{ ...frame, operation }]);
    if (!rendered.ok) failure(rendered.errorCode, 'Managed Chromium could not render the Design frame.', rendered.cleanupFailed);
    const observation = rendered.observations[0];
    if (!observation || observation.kind !== operation.kind) failure('invalid_render_response', 'Managed Chromium returned an invalid observation.', rendered.cleanupFailed);
    const result = { ...identity, placement: 'daemon', engine: 'chromium', viewport: frame.viewport,
        ...(rendered.cleanupFailed ? { cleanupFailed: rendered.cleanupFailed } : {}) };
    if (observation.kind === 'styles') return { ...result, observation: observation.observation };
    effects.signal.throwIfAborted();
    const screenshot = await effects.persist(observation.pngBase64, requested.ref);
    return { ...result, ...screenshot, width: frame.viewport.width, height: frame.viewport.height };
}
