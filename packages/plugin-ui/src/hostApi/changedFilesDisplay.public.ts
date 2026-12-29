import type { ReactNode } from 'react';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

/** One visible row of a change list drawn as folders: a folder standing for its whole single-child chain, or a file. */
export type HostChangedFilesTreeRow = Readonly<{
  kind: 'folder' | 'file';
  /** A folder's deepest path, or the file's path exactly as it was given. */
  path: string;
  /** What the row says: the file's name, or a folder chain ("components/settings"). */
  name: string;
  depth: number;
  /** Folders only: open rows are followed by their content. */
  expanded: boolean;
}>;

/** How this person's change lists are drawn, as the host's own lists decide and draw it. */
export type HostChangedFilesDisplay = Readonly<{
  layout: 'list' | 'tree';
  /** The host's own list | tree switch; choosing changes every change list of this person. */
  layoutSwitch: ReactNode;
  /** The visible rows, every folder open unless closed here. Keep `files` while they are the same files. */
  planTree(
    files: readonly Readonly<{ fullPath: string }>[],
    closedFolders: ReadonlySet<string>,
  ): readonly HostChangedFilesTreeRow[];
  /** A tree row's indent, disclosure and glyph. */
  renderTreeRowLead(row: HostChangedFilesTreeRow): ReactNode;
}>;

/**
 * The host's change list display (a session's changed files, a Review's files), so a plugin's changed files follow the
 * same choice and the same folders. Absent/older hosts return null: the files stay a flat list. A hook: call it
 * unconditionally from a component.
 */
export function useHostChangedFilesDisplay(): HostChangedFilesDisplay | null {
  return useOptionalPluginUiPresentationHost()?.useChangedFilesDisplay?.() ?? null;
}
