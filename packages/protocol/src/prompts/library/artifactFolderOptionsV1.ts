import type { ArtifactFolderListResultV1 } from './promptFolderActionSchemasV1.js';

type ArtifactFolderRow = Extract<
  ArtifactFolderListResultV1,
  { status: 'ready' }
>['items'][number];

/** The one options source every folder choice reads: Docs Move to, plugin pickers, agents. */
export const ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 =
  'artifact.folders.available';

export type ArtifactFolderChoiceV1 = Readonly<{
  value: string;
  label: string;
  description?: string;
}>;

const PATH_SEPARATOR = ' › ';

/**
 * The person's folder tree as one ordered choice list: parents before their children, siblings by name, each nested
 * folder naming where it lives so two same-named folders stay apart. A folder whose parent is gone stays at the top
 * (it is still a place documents live); a parent cycle is cut where it repeats.
 */
export function projectArtifactFolderChoicesV1(
  rows: readonly ArtifactFolderRow[],
): ArtifactFolderChoiceV1[] {
  const ids = new Set(rows.map((row) => row.id));
  const children = new Map<string | null, ArtifactFolderRow[]>();
  for (const row of rows) {
    const parent =
      row.parentId !== null && ids.has(row.parentId) && row.parentId !== row.id
        ? row.parentId
        : null;
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const byName = (left: ArtifactFolderRow, right: ArtifactFolderRow) =>
    left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }) ||
    left.id.localeCompare(right.id);
  const choices: ArtifactFolderChoiceV1[] = [];
  const placed = new Set<string>();
  const visit = (parent: string | null, path: readonly string[]) => {
    for (const row of [...(children.get(parent) ?? [])].sort(byName)) {
      if (placed.has(row.id)) continue;
      placed.add(row.id);
      choices.push({
        value: row.id,
        label: row.name,
        ...(path.length ? { description: path.join(PATH_SEPARATOR) } : {}),
      });
      visit(row.id, [...path, row.name]);
    }
  };
  visit(null, []);
  // Folders that only reach each other (a parent cycle) have no top; each starts its own branch.
  for (const row of [...rows].sort(byName)) {
    if (placed.has(row.id)) continue;
    placed.add(row.id);
    choices.push({ value: row.id, label: row.name });
    visit(row.id, [row.name]);
  }
  return choices;
}
