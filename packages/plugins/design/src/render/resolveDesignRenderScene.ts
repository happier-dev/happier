import type { RenderTargetV1 } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';

import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import { designViewports } from '../ui/editor/designWorkProjection.js';

export const DEFAULT_DESIGN_RENDER_MODE = 'default';

type SceneTarget = Pick<RenderTargetV1, 'frameId' | 'frameRevision'> & Partial<Pick<RenderTargetV1, 'viewportId' | 'modeId'>>;

/** Use the same scene selection for rendering and code. Rendering supplies an exact viewport and mode. */
export function resolveDesignRenderScene(work: DesignWorkV1, target: SceneTarget, projection?: DesignBreakpointProjection) {
    const frame = Object.hasOwn(work.frames, target.frameId) ? work.frames[target.frameId] : undefined;
    if (!frame || frame.frameRevision !== target.frameRevision) return { ok: false, code: 'stale_renderer' } as const;
    const viewports = designViewports(work, projection);
    const viewportId = target.viewportId ?? frame.viewportId ?? viewports[0]?.id;
    const viewport = viewports.find(value => value.id === viewportId);
    if (!viewport || (frame.viewportId !== undefined && frame.viewportId !== viewport.id)) {
        return { ok: false, code: 'design_viewport_unavailable' } as const;
    }
    const modeId = target.modeId ?? frame.modeId ?? work.themeModes[0]?.id ?? DEFAULT_DESIGN_RENDER_MODE;
    const mode = work.themeModes.find(value => value.id === modeId);
    if (!mode && (work.themeModes.length > 0 || modeId !== DEFAULT_DESIGN_RENDER_MODE)) {
        return { ok: false, code: 'design_mode_unavailable' } as const;
    }
    return { ok: true, frame, viewport: { width: viewport.width, height: viewport.height }, tokens: mode?.tokens } as const;
}
