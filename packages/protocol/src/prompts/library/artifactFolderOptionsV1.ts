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

let cachedFolderCollatorCtor: typeof Intl.Collator | null = null;
let folderNameCompare: ((left: string, right: string) => number) | null = null;
let folderIdCompare: ((left: string, right: string) => number) | null = null;

function resolveFolderComparators(): Readonly<{
  compareName: (left: string, right: string) => number;
  compareId: (left: string, right: string) => number;
}> {
  const Ctor = typeof Intl !== 'undefined' ? Intl.Collator : undefined;
  if (typeof Ctor === 'function') {
    if (cachedFolderCollatorCtor !== Ctor || !folderNameCompare || !folderIdCompare) {
      cachedFolderCollatorCtor = Ctor;
      folderNameCompare = new Ctor(undefined, { sensitivity: 'base' }).compare;
      folderIdCompare = new Ctor().compare;
    }
    return { compareName: folderNameCompare, compareId: folderIdCompare };
  }
  return {
    compareName: (left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }),
    compareId: (left, right) => left.localeCompare(right),
  };
}

type FolderIdentity = Pick<ArtifactFolderRow, 'id' | 'name' | 'parentId'>;

/** Normalize parent links and sibling order once for navigation trees and folder choices. */
export function projectArtifactFolderTreeV1<Row extends FolderIdentity>(rows: readonly Row[]) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const parentOf = (row: Row) => row.parentId !== null && row.parentId !== row.id && byId.has(row.parentId)
    ? row.parentId
    : null;
  const children = new Map<string | null, Row[]>();
  for (const row of rows) {
    const parent = parentOf(row);
    const siblings = children.get(parent);
    if (siblings) siblings.push(row);
    else children.set(parent, [row]);
  }
  const { compareName, compareId } = resolveFolderComparators();
  const byName = (left: Row, right: Row) => compareName(left.name, right.name) || compareId(left.id, right.id);
  for (const rows of children.values()) if (rows.length > 1) rows.sort(byName);
  return { byId, children, byName, parentOf };
}

/**
 * The person's folder tree as one ordered choice list: parents before their children, siblings by name, each nested
 * folder naming where it lives so two same-named folders stay apart. A folder whose parent is gone stays at the top
 * (it is still a place documents live); a parent cycle is cut where it repeats.
 */
export function projectArtifactFolderChoicesV1(
  rows: readonly ArtifactFolderRow[],
): ArtifactFolderChoiceV1[] {
  const { children, byName } = projectArtifactFolderTreeV1(rows);
  const choices: ArtifactFolderChoiceV1[] = [];
  const placed = new Set<string>();
  const visit = (parent: string | null, description: string) => {
    const bucket = children.get(parent);
    if (!bucket) return;
    for (let i = 0; i < bucket.length; i += 1) {
      const row = bucket[i]!;
      if (placed.has(row.id)) continue;
      placed.add(row.id);
      choices.push(
        description
          ? { value: row.id, label: row.name, description }
          : { value: row.id, label: row.name },
      );
      visit(row.id, description ? `${description}${PATH_SEPARATOR}${row.name}` : row.name);
    }
  };
  visit(null, '');
  // Folders that only reach each other (a parent cycle) have no top; each starts its own branch.
  if (placed.size < rows.length) {
    const remaining: ArtifactFolderRow[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      if (!placed.has(row.id)) remaining.push(row);
    }
    remaining.sort(byName);
    for (let i = 0; i < remaining.length; i += 1) {
      const row = remaining[i]!;
      if (placed.has(row.id)) continue;
      placed.add(row.id);
      choices.push({ value: row.id, label: row.name });
      visit(row.id, row.name);
    }
  }
  return choices;
}
