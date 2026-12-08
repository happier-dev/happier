/**
 * Home's "Your folders": the person's private Artifact folder tree and where each listed design is filed, as one
 * `artifact.folders.list({ artifactIds })` answer projects them. Filing is the host's (the Artifact organisation
 * owner); this module only reads its answer. Pure: no React, no host calls.
 */
import { isRecord } from '@happier-dev/plugin-sdk';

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
  placements: readonly DesignFolderPlacement[];
}>;

/** One `artifact.folders.list` answer; an unavailable or malformed one is a failure with the page's own words. */
export function readDesignFolderList(
  result: unknown,
  failure: string,
): DesignFolderRead {
  if (
    !isRecord(result) ||
    result.status !== 'ready' ||
    !Array.isArray(result.items)
  )
    throw new Error(failure);
  const folders = result.items.flatMap((item: unknown): DesignFolder[] =>
    isRecord(item) &&
    typeof item.id === 'string' &&
    typeof item.name === 'string'
      ? [
          {
            id: item.id,
            name: item.name,
            parentId: typeof item.parentId === 'string' ? item.parentId : null,
          },
        ]
      : [],
  );
  const placements = (
    Array.isArray(result.placements) ? result.placements : []
  ).flatMap((placement: unknown): DesignFolderPlacement[] =>
    isRecord(placement) && typeof placement.artifactId === 'string'
      ? [
          [
            placement.artifactId,
            typeof placement.folderId === 'string' ? placement.folderId : null,
          ],
        ]
      : [],
  );
  return { folders, placements };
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
  const byId = new Map<string, DesignFolder>();
  for (const folder of folders) byId.set(folder.id, folder);
  const parentOf = (folder: DesignFolder) =>
    folder.parentId !== null &&
    folder.parentId !== folder.id &&
    byId.has(folder.parentId)
      ? folder.parentId
      : null;
  const children = new Map<string | null, DesignFolder[]>();
  for (const folder of folders) {
    const parent = parentOf(folder);
    let list = children.get(parent);
    if (!list) {
      list = [];
      children.set(parent, list);
    }
    list.push(folder);
  }
  for (const list of children.values())
    list.sort((left, right) => left.name.localeCompare(right.name));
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
