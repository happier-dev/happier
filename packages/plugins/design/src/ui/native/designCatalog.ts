/**
 * The Design catalog as the native Home and Project tab read it: rows come from the host's Artifact listing headers
 * (`listDesignArtifacts`), never from a second listing of their own. Pure: no React, no host calls.
 */
import { isRecord } from '@happier-dev/plugin-sdk';
import { ArtifactDocumentV1Schema, hasResourceAccessLevelV1 } from '@happier-dev/plugin-sdk/resources';
import { parseThemeColorValue } from '@happier-dev/plugin-sdk/ui';
import type { ArtifactOwnerGroupFacts } from '@happier-dev/plugin-ui';
import { formatDesignMonthDay } from '../designIntlCache.js';

import { isPersonalDesignLibraryHeader, type DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from '../../artifacts/designPackageV1.js';
import type { DesignLayerTreeV1, DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import type { DesignFontFace } from '../../render/renderDesignFrame.js';
import { designFrameViewports, frameIdsUnder } from '../editor/designWorkProjection.js';
import { readableInk, specimenPalette, specimenTokens } from '../systems/designSystemsModel.js';
import { say, sayCount } from '../designText.js';

export type DesignCatalogKind = 'work' | 'system';
export type DesignCatalogRow = Readonly<{
  kind: DesignCatalogKind;
  id: string;
  title: string;
  projectKey?: string;
  /** It is in no Project. Without this and `projectKey` nobody here can tell. */
  withoutProject?: true;
  ownership: ArtifactOwnerGroupFacts;
  team: boolean;
  writable?: true;
  personalLibrary?: true;
  publicAudience?: 'none' | 'retained' | 'unknown';
  hasBinaryBody?: true;
  bodyVersion?: number;
  seq?: number;
  updatedAt: number;
}>;
export type DesignCatalogPage = Readonly<{
  rows: readonly DesignCatalogRow[];
  cursor?: string;
}>;
export type DesignCatalogScope = 'all' | 'team' | 'project' | 'system';
export type DesignCatalogSort = 'recent' | 'name';

export const designCatalogScopes = (): readonly Readonly<{
  id: DesignCatalogScope;
  label: string;
}>[] => [
  { id: 'all', label: say('plugins.design.ui.all', 'All') },
  { id: 'system', label: say('plugins.design.ui.designSystems', 'Design systems') },
  { id: 'team', label: say('plugins.design.ui.sharedWithTeam', 'Shared with Team') },
  { id: 'project', label: say('plugins.design.ui.linkedToAProject', 'Linked to a Project') },
];
export const designCatalogSorts = (): readonly Readonly<{
  id: DesignCatalogSort;
  label: string;
}>[] => [
  { id: 'recent', label: say('plugins.design.ui.recentlyEdited', 'Recently edited') },
  { id: 'name', label: say('plugins.design.ui.name2', 'Name') },
];
export const untitledDesign = () => say('plugins.design.ui.untitledDesign', 'Untitled design');
/** A linked Work names its Project as the host's Project list does; it never prints the Project's key. */
export const linkedProject = () => say('plugins.design.ui.linkedToAProject', 'Linked to a Project');

/** One listing page, as rows; an item without a title or id is not a row. */
export function readDesignCatalogPage(
  kind: DesignCatalogKind,
  result: unknown,
  failure: string,
): DesignCatalogPage {
  if (!isRecord(result) || !Array.isArray(result.items))
    throw new Error(failure);
  const rows: DesignCatalogRow[] = [];
  for (const item of result.items) {
    if (!isRecord(item) || typeof item.artifactId !== 'string' || !isRecord(item.header) || typeof item.header.title !== 'string') continue;
    const access = ArtifactDocumentV1Schema.shape.access.safeParse(item.access);
    const owner = ArtifactDocumentV1Schema.shape.owner.safeParse(item.owner).data;
    const teamId = owner?.kind === 'team' ? owner.teamId : null;
    const seq = ArtifactDocumentV1Schema.shape.seq.safeParse(item.seq);
    const binary = ArtifactDocumentV1Schema.shape.hasBinaryBody.safeParse(item.hasBinaryBody);
    const version = ArtifactDocumentV1Schema.shape.revision.shape.bodyVersion.safeParse(item.bodyVersion);
    const team = ArtifactDocumentV1Schema.shape.sharedWithTeamScope.safeParse(item.sharedWithTeamScope);
    const teamShared = team.success && team.data !== undefined;
    // Absent for somebody who can only view it, and when the list couldn't open its details.
    const filing = isRecord(item.filing) ? item.filing : undefined;
    const projectKey = typeof filing?.projectKey === 'string' ? filing.projectKey : undefined;
    const publicAudience = kind === 'system' ? ArtifactDocumentV1Schema.shape.publicAudience.parse(item.publicAudience) : undefined;
    rows.push({
      kind,
      id: item.artifactId,
      title: item.header.title,
      ...(projectKey === undefined ? {} : { projectKey }),
      ...(filing && projectKey === undefined ? { withoutProject: true as const } : {}),
      ownership: {
        teamId,
        teamName: ArtifactDocumentV1Schema.shape.ownerDisplayName.safeParse(item.ownerDisplayName).data,
        yours: access.data === 'owner',
      },
      team: teamShared,
      ...(publicAudience === undefined ? {} : { publicAudience }),
      ...(access.success && hasResourceAccessLevelV1(access.data, 'edit') ? { writable: true as const } : {}),
      ...(kind === 'system' && access.data === 'owner' && teamId === null && !teamShared && filing && projectKey === undefined && isPersonalDesignLibraryHeader(item.header)
        ? { personalLibrary: true as const }
        : {}),
      ...(seq.success ? { seq: seq.data } : {}),
      ...(version.success ? { bodyVersion: version.data } : {}),
      ...(binary.success && binary.data ? { hasBinaryBody: true as const } : {}),
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
    });
  }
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
  row: Pick<DesignCatalogRow, 'title'>,
  query: string,
  context: string | undefined,
) {
  const search = query.trim().toLowerCase();
  return (
    !search ||
    row.title.toLowerCase().includes(search) ||
    (context?.toLowerCase().includes(search) ?? false)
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
  const startMs = start.getTime();
  if (epochMs >= startMs) return 'today';
  if (epochMs >= startMs - day) return 'yesterday';
  return formatDesignMonthDay(epochMs);
}

/** A CSS colour (hex, rgb, or the specimen's `color-mix(in srgb, A p%, B)`) as an rgba a native view paints; else null. */
export function designNativeColour(value: string | undefined): string | null {
  if (value === undefined) return null;
  const paint = (rgb: readonly number[], alpha: number) => {
    const [red, green, blue] = rgb.map((channel) => Math.round(channel * 255));
    return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
  };
  const parsed = parseThemeColorValue(value);
  if (parsed) return paint(parsed.rgb, parsed.alpha);
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/u.exec(value.trim());
  const from = mix ? parseThemeColorValue(mix[1]!) : null;
  const to = mix ? parseThemeColorValue(mix[3]!) : null;
  if (!mix || !from || !to) return null;
  const share = Number(mix[2]) / 100;
  return paint(from.rgb.map((channel, index) => channel * share + to.rgb[index]! * (1 - share)),
    from.alpha * share + to.alpha * (1 - share));
}

/**
 * Every colour token the system stores, in the reader's mode (its light mode, else its first, when it has no such
 * mode), once each, in the order it declares them: the swatch strip. A value in another colour syntax is left out,
 * never guessed at.
 */
export function designTokenSwatches(
  modes: readonly DesignTokenModeV1[],
  kind: 'light' | 'dark',
): readonly string[] {
  const swatches = new Set<string>();
  for (const value of Object.values(specimenTokens(modes, kind))) {
    const parsed = parseThemeColorValue(value);
    if (!parsed) continue;
    const [red, green, blue] = parsed.rgb;
    swatches.add(`rgba(${Math.round(red! * 255)}, ${Math.round(green! * 255)}, ${Math.round(blue! * 255)}, ${parsed.alpha})`);
  }
  return [...swatches];
}

/**
 * The system's Product face (`specimenPalette`, the one role owner the Soul preview paints with) in colours a native
 * view can paint. A role it cannot paint takes the reader's mode default, as the palette does for a missing role.
 */
export function designNativeSpecimen(
  modes: readonly DesignTokenModeV1[],
  kind: 'light' | 'dark',
) {
  const palette = specimenPalette(modes, kind);
  const bg = designNativeColour(palette.bg) ?? (kind === 'dark' ? 'rgba(20, 20, 20, 1)' : 'rgba(255, 255, 255, 1)');
  const ink = designNativeColour(palette.ink) ?? (kind === 'dark' ? 'rgba(242, 242, 242, 1)' : 'rgba(28, 28, 28, 1)');
  const acc = designNativeColour(palette.acc) ?? ink;
  const face = /^\s*["']?([^,"']+)/u.exec(palette.face)?.[1]?.trim();
  return {
    bg, ink, acc,
    ink3: designNativeColour(palette.ink3) ?? ink,
    line: designNativeColour(palette.line) ?? ink,
    /** Whether the system's surface is light: Happier's own text reads on it only in the matching appearance. */
    light: readableInk(bg) === '#111111',
    face: face && face !== 'inherit' ? face : null,
  };
}

/** A cover's drawn line: what the layer is (a heading, text, an action, a picture) and how much of the frame it spans. */
export type DesignCoverBlock = Readonly<{
  kind: 'heading' | 'text' | 'action' | 'media';
  span: number;
}>;
export type DesignCoverFrame = Readonly<{ id: string; aspect: number; blocks: readonly DesignCoverBlock[] }>;
/** The pictures and faces a Work's frames reference, when its package was read with them. */
export type DesignWorkCoverMedia = Readonly<{
  assets: ReadonlyMap<string, DesignPackageAssetV1>;
  fontFaces: readonly DesignPackageFontFaceV1[];
}>;
export type DesignWorkCover = Readonly<{
  picture?: Readonly<{ jpeg: string; aspects: readonly number[] }>;
  frameCount: number;
  frames: readonly DesignCoverFrame[];
  modes: readonly DesignTokenModeV1[];
  /** The Work itself: a host that renders markup draws these frames live from it instead of their lines. */
  work?: DesignWorkV1;
  media?: Readonly<{
    resolveAsset: (assetId: string) => string | null;
    fonts: readonly DesignFontFace[];
    release: () => void;
  }>;
}>;

/** A cover shows the first frames side by side, as the library lab does; the count names the rest. */
const COVER_FRAMES = 3;
/** The lines a cover frame has room for at its drawn height; the frame's later layers are below its fold. */
const COVER_BLOCKS = 7;
const HEADING = new Set(['h1', 'h2', 'h3', 'h4']);
const ACTION = new Set(['button', 'a']);
const MEDIA = new Set(['img', 'svg', 'video', 'picture', 'canvas', 'figure']);
const TEXT = new Set(['p', 'li', 'span', 'label', 'small', 'blockquote', 'dt', 'dd', 'h5', 'h6', 'td', 'th', 'code', 'pre']);

function coverBlocks(tree: DesignLayerTreeV1): DesignCoverBlock[] {
  const blocks: DesignCoverBlock[] = [];
  const textOf = (id: string): string => {
    const node = tree.nodes[id];
    if (!node) return '';
    return node.kind === 'text' ? node.text : node.children.map(textOf).join(' ');
  };
  const span = (text: string, floor: number) => Math.min(0.9, floor + text.trim().length / 60);
  const visit = (id: string) => {
    if (blocks.length >= COVER_BLOCKS) return;
    const node = tree.nodes[id];
    if (!node) return;
    if (node.kind === 'text') {
      if (node.text.trim()) blocks.push({ kind: 'text', span: span(node.text, 0.3) });
      return;
    }
    const tag = node.tag.toLowerCase();
    if (HEADING.has(tag)) blocks.push({ kind: 'heading', span: span(textOf(id), 0.35) });
    else if (ACTION.has(tag)) blocks.push({ kind: 'action', span: 0.3 });
    else if (MEDIA.has(tag) || node.assetId !== undefined) blocks.push({ kind: 'media', span: 1 });
    else if (TEXT.has(tag)) {
      const text = textOf(id);
      if (text.trim()) blocks.push({ kind: 'text', span: span(text, 0.3) });
    } else node.children.forEach(visit);
  };
  tree.roots.forEach(visit);
  return blocks;
}

/** A component cover uses the same layer projection as a Work cover. */
export function designComponentCover(
  id: string, tree: DesignLayerTreeV1, modes: readonly DesignTokenModeV1[], aspect: number,
): DesignWorkCover {
  return { frameCount: 1, modes, frames: [{ id, aspect, blocks: coverBlocks(tree) }] };
}

/**
 * A Work's cover from its stored frames, in page order: each frame at its viewport's proportions with its layers' lines,
 * and the Work so a host that renders markup draws the same frames live.
 */
export function designWorkCover(work: DesignWorkV1): DesignWorkCover {
  const ids = work.roots.flatMap((root) => frameIdsUnder(work, root));
  return {
    work,
    frameCount: ids.length,
    modes: work.themeModes,
    frames: ids.slice(0, COVER_FRAMES).flatMap((id) => {
      const frame = work.frames[id];
      if (!frame) return [];
      const [viewport] = designFrameViewports(work, id);
      const aspect = viewport ? viewport.width / viewport.height : 16 / 10;
      return [{ id, aspect, blocks: coverBlocks(frame.layerTree) }];
    }),
  };
}

/** A card's count: "1 frame", "6 tokens". */
export function designCount(count: number, unit: 'frame' | 'item' | 'token') {
  switch (unit) {
    case 'frame': return sayCount(count, ['plugins.design.ui.1Frame', '1 frame'], ['plugins.design.ui.frames', '{count} frames']);
    case 'item': return sayCount(count, ['plugins.design.ui.1Item', '1 item'], ['plugins.design.ui.items', '{count} items']);
    case 'token': return sayCount(count, ['plugins.design.ui.1Token', '1 token'], ['plugins.design.ui.tokens3', '{count} tokens']);
  }
}

export function designTokenCount(modes: readonly DesignTokenModeV1[]) {
  return new Set(modes.flatMap((mode) => Object.keys(mode.tokens))).size;
}
