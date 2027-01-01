import { useCallback } from 'react';
import { Stack, usePluginTheme, useSurfaceContext } from '@happier-dev/plugin-ui';
import {
  CollectionRowVisibility,
  useOptionalArtifactCoverPresenter,
} from '@happier-dev/plugin-ui/advanced';

import { compilePhoneDesignCover } from './compileDesignWorkCover.js';
import type { DesignCatalogRow } from './designCatalog.js';
import { DesignWorkCoverView, type DesignCover, type DesignCovers } from './DesignSpecimenCards.js';

export function PhoneDesignHomeCover({ row, covers, aspect }: Readonly<{
  row: DesignCatalogRow & { cover?: DesignCover };
  covers: DesignCovers;
  aspect: number;
}>) {
  const { colorScheme } = useSurfaceContext();
  const theme = usePluginTheme();
  const Picture = useOptionalArtifactCoverPresenter()?.Picture;
  const cover = row.cover?.kind === 'work' ? row.cover.cover : undefined;
  const { id, seq, updatedAt } = row;
  const revision = seq === undefined ? `updated:${updatedAt}` : `seq:${seq}`;
  const prepare = useCallback(async (signal: AbortSignal) => {
    const prepared = await covers.preparePhoneWork({ id, seq, updatedAt });
    if (!prepared || signal.aborted) return null;
    return () => compilePhoneDesignCover(prepared.tiles, colorScheme, prepared.media);
  }, [colorScheme, covers, id, seq, updatedAt]);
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
