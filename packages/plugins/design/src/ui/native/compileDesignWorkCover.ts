import type { ArtifactCoverFrame } from '@happier-dev/plugin-ui/advanced';

import { decodeDesignWorkContent } from '../../artifacts/decodeDesignWorkContent.js';
import { compileDesignRenderSvg } from '../../render/compileDesignRenderDocument.js';
import { resolveDesignRenderScene } from '../../render/resolveDesignRenderScene.js';
import { designWorkCover, type DesignWorkCover, type DesignWorkCoverMedia } from './designCatalog.js';

export function compilePhoneDesignCover(
  cover: DesignWorkCover,
  theme: 'light' | 'dark',
  media: DesignWorkCoverMedia | undefined,
): readonly ArtifactCoverFrame[] {
  const { work, frames } = cover;
  if (!work) return [];
  const modeId = work.themeModes.find(mode => mode.kind === theme)?.id;
  return frames.flatMap(({ id }) => {
    const frame = work.frames[id];
    if (!frame) return [];
    const scene = resolveDesignRenderScene(work, { frameId: id, frameRevision: frame.frameRevision, modeId });
    if (!scene.ok) return [];
    return [{ ...scene.viewport, svg: compileDesignRenderSvg({ ...scene, tokens: scene.tokens ?? {}, ...media }) }];
  });
}

export function compileSavedDesignCover(
  artifact: Parameters<typeof decodeDesignWorkContent>[0],
  bytes: Uint8Array | undefined,
  theme: 'light' | 'dark',
): readonly ArtifactCoverFrame[] {
  const { work, media } = decodeDesignWorkContent(artifact, bytes, { includeAssets: true });
  return compilePhoneDesignCover(designWorkCover(work), theme, media);
}
