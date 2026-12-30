/**
 * Library updates are one fact per placement: each placed block root's provenance stamp (`designBlocks.ts`) against the
 * latest revision of that block in its System. The Studio's updates pill, its popover and Update all read this one
 * projection; nothing keys an update by a block's name.
 */
import { designBlockParameterKey, readDesignBlockProvenance } from '../../artifacts/designBlocks.js';
import { hasDesignBlockUpdate } from '../../artifacts/designSystemV1.js';
import { designLayerLocation, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { projectDesignPlacementParameters } from '../../artifacts/designParameters.js';

/** A System's blocks as `system/blocks/list` returns them. */
export type DesignLibrarySnapshot = Readonly<{
  bodyVersion?: number;
  blocks: readonly Readonly<{
    id: string;
    title: string;
    revision: number;
    category?: string;
  }>[];
}>;

export type DesignLibraryPlacement = Readonly<{
  frameId: string;
  nodeId: string;
  systemId: string;
  blockId: string;
  /** The block revision this copy was placed from. */
  revision: number;
  /** The library's current revision of the block; absent while the library or block cannot be read. */
  latest: number | undefined;
  systemBodyVersion?: number;
  behind: boolean;
  title: string | undefined;
}>;

function* placedRoots(work: DesignWorkV1) {
  for (const [frameId, frame] of Object.entries(work.frames)) {
    for (const [nodeId, node] of Object.entries(frame.layerTree.nodes)) {
      const provenance = readDesignBlockProvenance(node);
      if (provenance) yield { frameId, nodeId, ...provenance };
    }
  }
}

/** The Systems a Work places blocks from, each once: what opening the Work reads to learn about updates. */
export function designLibrarySystemIds(work: DesignWorkV1): string[] {
  return [
    ...new Set(
      Array.from(placedRoots(work), (placement) => placement.systemId),
    ),
  ];
}

export function projectDesignLibraryPlacements(
  work: DesignWorkV1,
  libraries: ReadonlyMap<string, DesignLibrarySnapshot>,
): Readonly<{
  placements: readonly DesignLibraryPlacement[];
  behind: readonly DesignLibraryPlacement[];
}> {
  type LibraryBlock = DesignLibrarySnapshot['blocks'][number];
  const blocksBySystem = new Map<string, ReadonlyMap<string, LibraryBlock>>();
  const blockMapFor = (systemId: string): ReadonlyMap<string, LibraryBlock> | undefined => {
    let byId = blocksBySystem.get(systemId);
    if (byId) return byId;
    const library = libraries.get(systemId);
    if (!library) return undefined;
    const map = new Map<string, LibraryBlock>();
    for (let i = 0; i < library.blocks.length; i++) {
      const entry = library.blocks[i]!;
      if (!map.has(entry.id)) map.set(entry.id, entry);
    }
    blocksBySystem.set(systemId, map);
    return map;
  };
  const placements: DesignLibraryPlacement[] = [];
  const behind: DesignLibraryPlacement[] = [];
  for (const placed of placedRoots(work)) {
    const block = blockMapFor(placed.systemId)?.get(placed.blockId);
    const systemBodyVersion = libraries.get(placed.systemId)?.bodyVersion;
    const isBehind = block !== undefined && hasDesignBlockUpdate(placed.revision, block.revision);
    const placement: DesignLibraryPlacement = {
      ...placed,
      latest: block?.revision,
      ...(systemBodyVersion === undefined ? {} : { systemBodyVersion }),
      behind: isBehind,
      title: block?.title,
    };
    placements.push(placement);
    if (isBehind) behind.push(placement);
  }
  return { placements, behind };
}

/** Resolve a selected descendant through its nearest placed root; parameter validity stays with the parameter owner. */
export function designLibrarySelection(work: DesignWorkV1, placements: readonly DesignLibraryPlacement[], frameId: string, nodeId: string) {
  const tree = work.frames[frameId]?.layerTree;
  if (!tree) return undefined;
  let parameterKey: string | undefined;
  for (let id: string | null = nodeId; id; id = designLayerLocation(tree, id)?.parentId ?? null) {
    const node = tree.nodes[id];
    if (node) parameterKey ??= designBlockParameterKey(node);
    const placement = placements.find(candidate => candidate.frameId === frameId && candidate.nodeId === id);
    if (placement) {
      const valid = parameterKey && projectDesignPlacementParameters(work, frameId, id).some(field => field.parameter.key === parameterKey);
      return { placement, parameterKey: valid ? parameterKey : undefined };
    }
  }
  return undefined;
}
