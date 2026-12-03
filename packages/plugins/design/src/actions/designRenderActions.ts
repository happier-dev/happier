import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import type { BrowserScreenshotMediaReferenceV1 } from '@happier-dev/plugin-sdk/browser';
import { RenderStyleObservationV1Schema, type MountedRenderRequestV1, type MountedRenderResponseV1,
    type RenderStyleObservationResultV1 } from '@happier-dev/plugin-sdk/ui/client';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { designId } from '../artifacts/designMarkup.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { decodeDesignWorkContent } from './designActions.js';

export { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';

type RenderTarget = MountedRenderRequestV1['target'];
type RenderOperation = MountedRenderRequestV1['operation'];
type Viewport = Readonly<{ width: number; height: number }>;
type RenderActionId = typeof DESIGN_ACTION_IDS.screenshot | typeof DESIGN_ACTION_IDS.stylesRead;

const target = {
    ref: z.strictObject({ serverId: designId, artifactId: designId }),
    revision: ArtifactRevisionV1Schema, frameId: designId,
    frameRevision: z.number().int().positive(), viewportId: designId, modeId: designId,
};
const screenshotInput = z.strictObject({ ...target, clientId: z.string().trim().min(1).optional() });
const stylesInput = z.strictObject({ ...target, clientId: screenshotInput.shape.clientId,
    nodeIds: z.array(designId), properties: RenderStyleObservationV1Schema.shape.properties });
const renderInput = {
    [DESIGN_ACTION_IDS.screenshot]: screenshotInput.transform(({ clientId, ...target }) =>
        ({ clientId, target, operation: { kind: 'screenshot' } as const })),
    [DESIGN_ACTION_IDS.stylesRead]: stylesInput.transform(({ clientId, nodeIds, properties, ...target }) =>
        ({ clientId, target, operation: { kind: 'styles', nodeIds, properties } as const })),
};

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

function declaration(title: string, cli: string[], input: typeof screenshotInput | typeof stylesInput) {
    return {
        title, cli: { path: ['design', ...cli] }, execution: { target: 'daemon' },
        scopes: ['global', 'session'], surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
        readOnly: true, dangerLevel: 'safe',
        inputSchema: z.toJSONSchema(input, { target: 'draft-07', io: 'input' }) as PluginActionDeclaration['inputSchema'],
        run() { return failure('design_renderer_unavailable', 'The Design renderer is unavailable on this host.'); },
    } as const satisfies PluginActionDeclaration & { run(): JsonValue };
}

export const designRenderActions = {
    [DESIGN_ACTION_IDS.screenshot]: declaration('Capture a Design frame', ['screenshot'], screenshotInput),
    [DESIGN_ACTION_IDS.stylesRead]: declaration('Read computed Design styles', ['styles', 'read'], stylesInput),
};
