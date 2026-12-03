/**
 * The Design catalog as the native Home and Project tab read it: rows come from the host's Artifact listing headers
 * (`listDesignArtifacts`), never from a second listing of their own. Pure: no React, no host calls.
 */
import { isRecord } from '@happier-dev/plugin-sdk';
import { parseThemeColorValue } from '@happier-dev/plugin-sdk/ui';

import type { DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';

export type DesignCatalogKind = 'work' | 'system';
export type DesignCatalogRow = Readonly<{
  kind: DesignCatalogKind;
  id: string;
  title: string;
  projectKey?: string;
  team: boolean;
  updatedAt: number;
}>;
export type DesignCatalogPage = Readonly<{
  rows: readonly DesignCatalogRow[];
  cursor?: string;
}>;
export type DesignCatalogScope = 'all' | 'team' | 'project' | 'system';
export type DesignCatalogSort = 'recent' | 'name';

export const DESIGN_CATALOG_SCOPES: readonly Readonly<{
  id: DesignCatalogScope;
  label: string;
}>[] = [
  { id: 'all', label: 'All' },
  { id: 'team', label: 'Shared with Team' },
  { id: 'project', label: 'Linked to a Project' },
  { id: 'system', label: 'Design systems' },
];
export const DESIGN_CATALOG_SORTS: readonly Readonly<{
  id: DesignCatalogSort;
  label: string;
}>[] = [
  { id: 'recent', label: 'Recently edited' },
  { id: 'name', label: 'Name' },
];
export const UNTITLED_DESIGN = 'Untitled design';
/** A linked Work names its Project as the host's Project list does; it never prints the Project's key. */
export const LINKED_PROJECT = 'Linked to a Project';

/** One listing page, as rows; an item without a title or id is not a row. */
export function readDesignCatalogPage(
  kind: DesignCatalogKind,
  result: unknown,
  failure: string,
): DesignCatalogPage {
  if (!isRecord(result) || !Array.isArray(result.items))
    throw new Error(failure);
  const rows = result.items.flatMap((item: unknown): DesignCatalogRow[] =>
    isRecord(item) &&
    typeof item.artifactId === 'string' &&
    isRecord(item.header) &&
    typeof item.header.title === 'string'
      ? [
          {
            kind,
            id: item.artifactId,
            title: item.header.title,
            ...(typeof item.header.projectKey === 'string'
              ? { projectKey: item.header.projectKey }
              : {}),
            team: isRecord(item.sharedWithTeamScope),
            updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
          },
        ]
      : [],
  );
  return {
    rows,
    ...(typeof result.nextCursor === 'string'
      ? { cursor: result.nextCursor }
      : {}),
  };
}

export function inDesignCatalogScope(
  row: DesignCatalogRow,
  scope: DesignCatalogScope,
) {
  return (
    scope === 'all' ||
    (scope === 'system' && row.kind === 'system') ||
    (scope === 'team' && row.team) ||
    (scope === 'project' && row.projectKey !== undefined)
  );
}

export function matchesDesignCatalogSearch(
  row: DesignCatalogRow,
  query: string,
  projectLabel: string | undefined,
) {
  const search = query.trim().toLowerCase();
  return (
    !search ||
    row.title.toLowerCase().includes(search) ||
    (projectLabel?.toLowerCase().includes(search) ?? false)
  );
}

export function compareDesignCatalogRows(sort: DesignCatalogSort) {
  return (left: DesignCatalogRow, right: DesignCatalogRow) =>
    sort === 'name'
      ? left.title.localeCompare(right.title)
      : right.updatedAt - left.updatedAt;
}

export function designDateLabel(epochMs: number | undefined, now = Date.now()) {
  if (!epochMs) return '';
  const day = 86_400_000;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (epochMs >= start.getTime()) return 'today';
  if (epochMs >= start.getTime() - day) return 'yesterday';
  return new Date(epochMs).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

/**
 * The system's own colours for native swatch chips, in the reader's mode: the first declared background, ink,
 * accent and border tokens whose value a native view can paint. A token in another colour syntax is left out, never
 * guessed at.
 */
export function designSystemSwatches(
  modes: readonly DesignTokenModeV1[],
  kind: 'light' | 'dark',
): readonly string[] {
  const mode =
    modes.find((item) => item.kind === kind) ??
    modes.find((item) => item.kind === 'light') ??
    modes[0];
  const tokens = mode?.tokens ?? {};
  const roles = [
    ['background', 'bg'],
    ['foreground', 'ink'],
    ['primary', 'accent'],
    ['border', 'line'],
  ];
  const swatches: string[] = [];
  for (const aliases of roles) {
    const value = aliases
      .map((alias) => tokens[`--sc-${alias}`] ?? tokens[`--${alias}`])
      .find((entry) => entry !== undefined);
    const parsed = value === undefined ? null : parseThemeColorValue(value);
    if (!parsed) continue;
    const [red, green, blue] = parsed.rgb.map((channel) =>
      Math.round(channel * 255),
    );
    swatches.push(`rgba(${red}, ${green}, ${blue}, ${parsed.alpha})`);
  }
  return swatches;
}

export function designTokenCount(modes: readonly DesignTokenModeV1[]) {
  return new Set(modes.flatMap((mode) => Object.keys(mode.tokens))).size;
}
