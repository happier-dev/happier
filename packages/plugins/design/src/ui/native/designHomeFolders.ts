/**
 * Home's "Your folders": the person's private Artifact folder tree and where each listed design is filed, as one
 * `artifact.folders.list({ artifactIds })` answer projects them. Filing is the host's (the Artifact organisation
 * owner); this module only reads its answer. Pure: no React, no host calls.
 */
import type { PluginUiActionResultFor } from '@happier-dev/plugin-sdk/ui';
import { projectArtifactFolderTreeV1 } from '@happier-dev/plugin-sdk/resources';

export type DesignFolder = Readonly<{
  id: string;
  name: string;
  parentId: string | null;
}>;
/** Where each asked-for design is filed; `null` is unfiled (also a design the host no longer lets this person read). */
export type DesignFolderPlacement = readonly [
  artifactId: string,
  folderId: string | null,
];
export type DesignFolderRead = Readonly<{
  folders: readonly DesignFolder[];
  revision: number | 'absent';
  placements: readonly DesignFolderPlacement[];
}>;

/** One authoritative folder-list result already admitted by the Action host. */
export function readDesignFolderList(result: PluginUiActionResultFor<'artifact.folders.list'>): DesignFolderRead {
  if (result.status === 'unavailable') throw new Error(result.reason);
  return { folders: result.items, revision: result.revision, placements: (result.placements ?? []).map(({ artifactId, folderId }) => [artifactId, folderId]) };
}

/**
 * The tree as Home draws it: each folder's children by name, and how many listed designs sit in each folder or any
 * folder inside it. A folder whose parent is gone stands at the top; a design filed in a folder that is gone counts
 * nowhere and stays under All designs.
 */
export type DesignFolderTree = Readonly<{
  byId: ReadonlyMap<string, DesignFolder>;
  childrenOf: (parentId: string | null) => readonly DesignFolder[];
  count: (folderId: string) => number;
  /** The folder and its ancestors, outermost first. */
  path: (folderId: string) => readonly DesignFolder[];
}>;

const EMPTY_FOLDERS: readonly DesignFolder[] = [];

export function designFolderTree(
  folders: readonly DesignFolder[],
  designIds: readonly string[],
  placements: ReadonlyMap<string, string | null>,
): DesignFolderTree {
  const { byId, children, parentOf } = projectArtifactFolderTreeV1(folders);
  // Walks up from a folder; a cycle in a damaged tree stops at the first repeat.
  const ancestry = (folderId: string) => {
    const chain: DesignFolder[] = [];
    const seen = new Set<string>();
    for (let folder = byId.get(folderId); folder && !seen.has(folder.id);) {
      seen.add(folder.id);
      chain.push(folder);
      const parent = parentOf(folder);
      folder = parent === null ? undefined : byId.get(parent);
    }
    return chain;
  };
  // Aggregate direct counts per folder in O(designs), then roll up ancestors once per populated folder.
  const direct = new Map<string, number>();
  for (const id of designIds) {
    const folderId = placements.get(id);
    if (folderId && byId.has(folderId))
      direct.set(folderId, (direct.get(folderId) ?? 0) + 1);
  }
  const counts = new Map<string, number>();
  for (const [folderId, total] of direct) {
    const seen = new Set<string>();
    for (let folder = byId.get(folderId); folder && !seen.has(folder.id);) {
      seen.add(folder.id);
      counts.set(folder.id, (counts.get(folder.id) ?? 0) + total);
      const parent = parentOf(folder);
      folder = parent === null ? undefined : byId.get(parent);
    }
  }
  return {
    byId,
    childrenOf: (parentId) => children.get(parentId) ?? EMPTY_FOLDERS,
    count: (folderId) => counts.get(folderId) ?? 0,
    path: (folderId) => ancestry(folderId).reverse(),
  };
}
