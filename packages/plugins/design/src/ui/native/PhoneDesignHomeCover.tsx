import { useCallback } from 'react';
import { Stack, usePluginTheme, useSurfaceContext } from '@happier-dev/plugin-ui';
import {
  CollectionRowVisibility,
  useOptionalArtifactCoverPresenter,
  type ArtifactCoverFrame,
} from '@happier-dev/plugin-ui/advanced';
import { usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui/data';

import { compileDesignRenderSvg } from '../../render/compileDesignRenderDocument.js';
import { resolveDesignRenderScene } from '../../render/resolveDesignRenderScene.js';
import { readDesignWorkDocument } from '../designArtifactReads.js';
import { designWorkCover, type DesignCatalogRow } from './designCatalog.js';
import { DesignWorkCoverView, type DesignCover, type DesignCovers } from './DesignSpecimenCards.js';

export function compilePhoneDesignCover(
  cover: ReturnType<typeof designWorkCover>,
  theme: 'light' | 'dark',
  media: Awaited<ReturnType<typeof readDesignWorkDocument>>['media'],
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

export function PhoneDesignHomeCover({ row, covers, aspect }: Readonly<{
  row: DesignCatalogRow & { cover?: DesignCover };
  covers: DesignCovers;
  aspect: number;
}>) {
  const { colorScheme } = useSurfaceContext();
  const theme = usePluginTheme();
  const Picture = useOptionalArtifactCoverPresenter()?.Picture;
  const binary = usePluginUiDataClientOrNull()?.artifactBinary;
  const cover = row.cover?.kind === 'work' ? row.cover.cover : undefined;
  const { id, seq, updatedAt } = row;
  const revision = seq === undefined ? `updated:${updatedAt}` : `seq:${seq}`;
  const prepare = useCallback(async (signal: AbortSignal) => {
    const prepared = await covers.preparePhoneWork({ id, seq, updatedAt }, binary);
    if (!prepared || signal.aborted) return null;
    return () => compilePhoneDesignCover(prepared.tiles, colorScheme, prepared.media);
  }, [binary, colorScheme, covers, id, seq, updatedAt]);
  return (
    <Stack style={{ flex: 1 }}>
      <DesignWorkCoverView cover={cover ?? { frameCount: 0, frames: [], modes: [] }}
        aspect={aspect} size="cover" testID={`design.home.cover.${id}`} />
      {Picture ? <CollectionRowVisibility>
        <Picture key={`${revision}:${colorScheme}`} artifactId={id} revision={revision}
          theme={colorScheme} prepare={prepare} backgroundColor={theme.colors.control} />
      </CollectionRowVisibility> : null}
    </Stack>
  );
}
