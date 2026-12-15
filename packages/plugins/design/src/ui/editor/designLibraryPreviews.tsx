import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import type { readDesignSystemDocument } from '../designArtifactReads.js';
import { DesignFramePreview, designImageResolver } from '../designPanelCard.js';

export function designLibraryPreviews(
  { system, media }: Awaited<ReturnType<typeof readDesignSystemDocument>>,
  height: number | '100%' = 48,
  mode?: 'light' | 'dark',
) {
  const blocks = system.blocks ?? [];
  const modeId = (system.tokenModes.find(candidate => candidate.kind === mode) ?? system.tokenModes[0])?.id ?? null;
  const resolveAsset = designImageResolver(() => media?.assets);
  const work: DesignWorkV1 = {
    v: 1,
    kind: DESIGN_WORK_ARTIFACT_KIND_V1,
    roots: blocks.map(({ id }) => id),
    nodes: Object.fromEntries(blocks.map(({ id, title }) => [id, { kind: 'frame', title, children: [] }])),
    frames: Object.fromEntries(blocks.map(({ id, revision, layerTree }) => [id, {
      frameId: id, frameRevision: revision, layerTree, stylesheet: '', styles: {},
    }])),
    viewports: [],
    themeModes: system.tokenModes,
    assets: system.assets,
  };
  return blocks.map(({ id, title, revision, category, parameters }) => ({
    id, title, revision, parameterCount: parameters?.length ?? 0, ...(category === undefined ? {} : { category }),
    preview: <DesignFramePreview work={work} frameId={id} modeId={modeId} height={height}
      fit="content" resolveAsset={resolveAsset} fonts={media?.fontFaces} />,
  }));
}
