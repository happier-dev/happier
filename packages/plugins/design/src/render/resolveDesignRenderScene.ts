import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { RenderTargetV1 } from '@happier-dev/plugin-sdk/ui/client';

import { designLayerEditUsesMode, editDesignWorkLayers, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignBreakpointProjection, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { designFrameViewports, designViewports } from '../ui/editor/designWorkProjection.js';

export const DEFAULT_DESIGN_RENDER_MODE = 'default';

export type DesignRenderSceneView = Readonly<{ modeId: string; viewport: Readonly<{ width: number; height: number }>; tokens?: DesignTokenModeV1['tokens'] }>;

export function sameDesignRenderSceneView(first: DesignRenderSceneView, second: DesignRenderSceneView) {
    return first.modeId === second.modeId && pluginJsonValuesEqual(first.viewport, second.viewport)
        && pluginJsonValuesEqual(first.tokens ?? {}, second.tokens ?? {});
}

export function resolveDesignFrameModeId(savedModeId?: string, overrideModeId?: string | null, fallbackModeId?: string | null) {
    return overrideModeId ?? savedModeId ?? fallbackModeId ?? undefined;
}

type SceneTarget = Pick<RenderTargetV1, 'frameId' | 'frameRevision'> & Partial<Pick<RenderTargetV1, 'viewportId' | 'modeId'>>;

export function resolveDesignSceneTokens(mode: DesignTokenModeV1 | undefined, repoTokenModes?: readonly DesignTokenModeV1[]) {
    if (!repoTokenModes?.length) return mode?.tokens;
    const base = repoTokenModes.find(value => value.kind === 'light') ?? repoTokenModes[0];
    const linked = repoTokenModes.find(value => value.id === mode?.id) ?? repoTokenModes.find(value => value.kind === mode?.kind);
    return { ...base?.tokens, ...linked?.tokens, ...mode?.tokens };
}

export function projectDesignSceneTokenModes(work: Pick<DesignWorkV1, 'themeModes'>, repoTokenModes?: readonly DesignTokenModeV1[]) {
    if (!repoTokenModes?.length) return work.themeModes;
    return (work.themeModes.length ? work.themeModes : repoTokenModes).map(mode => ({
        ...mode, tokens: resolveDesignSceneTokens(mode, repoTokenModes)!,
    }));
}

export function designWorkWithEffectiveTokens(work: DesignWorkV1, repoTokenModes?: readonly DesignTokenModeV1[]): DesignWorkV1 {
    const themeModes = projectDesignSceneTokenModes(work, repoTokenModes);
    return themeModes === work.themeModes ? work : { ...work, themeModes };
}

/**
 * Change a Design whose modes inherit a linked system. The change sees every token the person sees; the result keeps
 * only the values that differ, so later changes to the linked system still arrive.
 */
export function editDesignWithLinkedTokens<T extends Readonly<{ work: DesignWorkV1 }>>(work: DesignWorkV1,
    repoTokenModes: readonly DesignTokenModeV1[] | undefined, edit: (work: DesignWorkV1) => T): T {
    if (!repoTokenModes?.length) return edit(work);
    const edited = edit(designWorkWithEffectiveTokens(work, repoTokenModes));
    return { ...edited, work: { ...edited.work, themeModes: edited.work.themeModes.map(mode => {
        const inherited = resolveDesignSceneTokens({ ...mode, tokens: {} }, repoTokenModes);
        return { ...mode, tokens: Object.fromEntries(Object.entries(mode.tokens).filter(([name, value]) => inherited?.[name] !== value)) };
    }) } };
}

/** Layer edits through the same rule; only a token edit needs the linked tokens. */
export function editLinkedDesignLayers(work: DesignWorkV1, repoTokenModes: readonly DesignTokenModeV1[] | undefined,
    ...[frameId, operations, revision, options]: Parameters<typeof editDesignWorkLayers> extends [unknown, ...infer Rest] ? Rest : never) {
    return editDesignWithLinkedTokens(work, operations.some(designLayerEditUsesMode) ? repoTokenModes : undefined,
        effective => editDesignWorkLayers(effective, frameId, operations, revision, options));
}

/** Use the same scene selection for rendering and code. Rendering supplies an exact viewport and mode. */
export function resolveDesignRenderScene(work: DesignWorkV1, target: SceneTarget, projection?: DesignBreakpointProjection,
    repoTokenModes?: readonly DesignTokenModeV1[]) {
    const frame = Object.hasOwn(work.frames, target.frameId) ? work.frames[target.frameId] : undefined;
    if (!frame || frame.frameRevision !== target.frameRevision) return { ok: false, code: 'stale_renderer' } as const;
    const viewports = designViewports(work, projection);
    const viewportId = target.viewportId ?? frame.viewportId ?? designFrameViewports(work, target.frameId, viewports)[0]?.id;
    const viewport = viewports.find(value => value.id === viewportId);
    if (!viewport || (frame.viewportId !== undefined && frame.viewportId !== viewport.id)) {
        return { ok: false, code: 'design_viewport_unavailable' } as const;
    }
    const modes = projectDesignSceneTokenModes(work, repoTokenModes);
    const modeId = resolveDesignFrameModeId(frame.modeId, target.modeId, modes[0]?.id) ?? DEFAULT_DESIGN_RENDER_MODE;
    const mode = modes.find(value => value.id === modeId)
        ?? (work.themeModes.length === 0 && modeId === DEFAULT_DESIGN_RENDER_MODE ? modes[0] : undefined);
    if (!mode && (modes.length > 0 || modeId !== DEFAULT_DESIGN_RENDER_MODE)) {
        return { ok: false, code: 'design_mode_unavailable' } as const;
    }
    return { ok: true, frame, viewportId: viewport.id, modeId, viewport: { width: viewport.width, height: viewport.height }, tokens: mode?.tokens ?? resolveDesignSceneTokens(mode, repoTokenModes) } as const;
}
