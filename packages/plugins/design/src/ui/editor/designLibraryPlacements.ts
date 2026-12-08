/**
 * Library updates are one fact per placement: each placed block root's provenance stamp (`designBlocks.ts`) against the
 * latest revision of that block in its System. The Studio's updates pill, its popover and Update all read this one
 * projection; nothing keys an update by a block's name.
 */
import { readDesignBlockProvenance } from '../../artifacts/designBlocks.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';

/** A System's blocks as `system/blocks/list` returns them. */
export type DesignLibrarySnapshot = Readonly<{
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
  const placements = Array.from(
    placedRoots(work),
    (placed): DesignLibraryPlacement => {
      const library = libraries.get(placed.systemId);
      const block = library?.blocks.find(
        (entry) => entry.id === placed.blockId,
      );
      return {
        ...placed,
        latest: block?.revision,
        behind: block !== undefined && block.revision > placed.revision,
        title: block?.title,
      };
    },
  );
  return {
    placements,
    behind: placements.filter((placement) => placement.behind),
  };
}
