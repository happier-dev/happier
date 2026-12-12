import type { RenderTargetV1 } from '@happier-dev/plugin-sdk/ui/client';

import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignBreakpointProjection, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { designViewports } from '../ui/editor/designWorkProjection.js';

export const DEFAULT_DESIGN_RENDER_MODE = 'default';

type SceneTarget = Pick<RenderTargetV1, 'frameId' | 'frameRevision'> & Partial<Pick<RenderTargetV1, 'viewportId' | 'modeId'>>;

export function resolveDesignSceneTokens(mode: DesignTokenModeV1 | undefined, repoTokenModes?: readonly DesignTokenModeV1[]) {
    if (!repoTokenModes?.length) return mode?.tokens;
    const base = repoTokenModes.find(value => value.kind === 'light') ?? repoTokenModes[0];
    const linked = repoTokenModes.find(value => value.id === mode?.id) ?? repoTokenModes.find(value => value.kind === mode?.kind);
    return { ...base?.tokens, ...linked?.tokens, ...mode?.tokens };
}

export function projectDesignSceneTokenModes(work: DesignWorkV1, repoTokenModes?: readonly DesignTokenModeV1[]) {
    if (!repoTokenModes?.length) return work.themeModes;
    return (work.themeModes.length ? work.themeModes : repoTokenModes).map(mode => ({
        ...mode, tokens: resolveDesignSceneTokens(mode, repoTokenModes)!,
    }));
}

export function designWorkWithEffectiveTokens(work: DesignWorkV1, repoTokenModes?: readonly DesignTokenModeV1[]): DesignWorkV1 {
    const themeModes = projectDesignSceneTokenModes(work, repoTokenModes);
    return themeModes === work.themeModes ? work : { ...work, themeModes };
}

/** Use the same scene selection for rendering and code. Rendering supplies an exact viewport and mode. */
export function resolveDesignRenderScene(work: DesignWorkV1, target: SceneTarget, projection?: DesignBreakpointProjection,
    repoTokenModes?: readonly DesignTokenModeV1[]) {
    const frame = Object.hasOwn(work.frames, target.frameId) ? work.frames[target.frameId] : undefined;
    if (!frame || frame.frameRevision !== target.frameRevision) return { ok: false, code: 'stale_renderer' } as const;
    const viewports = designViewports(work, projection);
    const viewportId = target.viewportId ?? frame.viewportId ?? viewports[0]?.id;
    const viewport = viewports.find(value => value.id === viewportId);
    if (!viewport || (frame.viewportId !== undefined && frame.viewportId !== viewport.id)) {
        return { ok: false, code: 'design_viewport_unavailable' } as const;
    }
    const modes = projectDesignSceneTokenModes(work, repoTokenModes);
    const modeId = target.modeId ?? frame.modeId ?? modes[0]?.id ?? DEFAULT_DESIGN_RENDER_MODE;
    const mode = modes.find(value => value.id === modeId)
        ?? (work.themeModes.length === 0 && modeId === DEFAULT_DESIGN_RENDER_MODE ? modes[0] : undefined);
    if (!mode && (modes.length > 0 || modeId !== DEFAULT_DESIGN_RENDER_MODE)) {
        return { ok: false, code: 'design_mode_unavailable' } as const;
    }
    return { ok: true, frame, viewportId: viewport.id, modeId, viewport: { width: viewport.width, height: viewport.height }, tokens: mode?.tokens ?? resolveDesignSceneTokens(mode, repoTokenModes) } as const;
}
