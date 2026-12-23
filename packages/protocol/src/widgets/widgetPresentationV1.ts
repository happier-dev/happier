import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SessionBoardTabIdSchema } from '../sessions/board/ids.js';
import type { WidgetSurfaceRefV1 } from './widgetInstanceV1.js';

export const WidgetWidthV1Schema = lazyZodSchema(() => z.enum(['half', 'compact', 'medium', 'wide', 'full']));
export type WidgetWidthV1 = z.infer<typeof WidgetWidthV1Schema>;
export const WIDGET_SIZE_ORDER_V1 = ['small', 'medium', 'wide', 'full', 'tall', 'large'] as const;
/** Native Session content identities; presentation references and configured copies share this owner. */
export const SESSION_COMPANION_BUILTIN_ITEM_IDS = ['session_summary', 'agent_plan', 'changes', 'local_services', 'environment', 'running', 'usage', 'links'] as const;
export const USAGE_BUILTIN_WIDGET_IDS_V1 = ['usage_daily', 'usage_period_summary', 'usage_cost_facts', 'usage_flow', 'usage_efficiency', 'usage_breakdowns',
    'usage_capacity', 'usage_projections', 'usage_resets', 'usage_plan_fit', 'usage_project_ledger', 'usage_session_value', 'usage_outcomes', 'usage_coach',
    'usage_rhythm', 'usage_parallel', 'usage_human_loop', 'usage_night_shift', 'usage_recap', 'usage_footprint', 'usage_sources', 'usage_source_coverage', 'usage_unpriced',
    'usage_score', 'usage_orbit', 'usage_constellation', 'usage_planet', 'usage_run_length',
    'usage_machines', 'usage_projects', 'usage_atmosphere'] as const;
export const WidgetSizeV1Schema = lazyZodSchema(() => z.enum(WIDGET_SIZE_ORDER_V1));
export type WidgetSizeV1 = z.infer<typeof WidgetSizeV1Schema>;
export const WidgetGroupWidthV1Schema = lazyZodSchema(() => z.enum(['half', 'full']));
export type WidgetGroupWidthV1 = z.infer<typeof WidgetGroupWidthV1Schema>;
/** Group hosting follows the shared layout corridor, not Board/Companion layouts. */
export function supportsWidgetGroupsV1(kind: WidgetSurfaceRefV1['owner']['kind']): boolean {
  return kind === 'home' || kind === 'project' || kind === 'pluginArea' || kind === 'corePage';
}
export const WidgetGridSizeV1Schema = WidgetSizeV1Schema;
export const WidgetSessionBoardSizeV1Schema = WidgetSizeV1Schema;
export const WidgetSizeDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
  sizes: z.array(WidgetSizeV1Schema).check(z.minLength(1)), defaultSize: WidgetSizeV1Schema,
}).check(z.superRefine((declaration, context) => {
  if (new Set(declaration.sizes).size !== declaration.sizes.length) context.addIssue({ code: 'custom', path: ['sizes'], message: 'Duplicate widget size' });
  if (!declaration.sizes.includes(declaration.defaultSize)) context.addIssue({ code: 'custom', path: ['defaultSize'], message: 'Default widget size must be declared' });
})));
export type WidgetSizeDeclarationV1 = z.infer<typeof WidgetSizeDeclarationV1Schema>;
export const WidgetSizeFootprintV1Schema = lazyZodSchema(() => z.strictObject({
  columns: z.number().check(z.int(), z.positive()), columnSpan: z.number().check(z.int(), z.positive()), rowSpan: z.number().check(z.int(), z.positive()),
  height: z.enum(['compact', 'regular', 'tall']), width: WidgetWidthV1Schema,
}));
export type WidgetSizeFootprintV1 = Readonly<z.infer<typeof WidgetSizeFootprintV1Schema>>;
const gridFootprints = {
  small: { columns: 2, columnSpan: 1, rowSpan: 1, height: 'compact', width: 'half' },
  medium: { columns: 2, columnSpan: 1, rowSpan: 2, height: 'regular', width: 'half' },
  wide: { columns: 2, columnSpan: 2, rowSpan: 1, height: 'compact', width: 'full' },
  full: { columns: 2, columnSpan: 2, rowSpan: 2, height: 'regular', width: 'full' },
  tall: { columns: 2, columnSpan: 1, rowSpan: 4, height: 'tall', width: 'half' },
  large: { columns: 2, columnSpan: 2, rowSpan: 4, height: 'tall', width: 'full' },
} as const satisfies Record<WidgetSizeV1, WidgetSizeFootprintV1>;
/** Group columns use the portable A3 grid, including content-height hosts. */
export function resolveWidgetGroupWidthFitV1(children: readonly Readonly<{ instance: Readonly<{ id: string }>; size?: WidgetSizeV1 }>[]) {
  const widths = (['half', 'full'] as const).map(width => {
    const columns = width === 'half' ? 1 : 2;
    const blocker = children.find(child => gridFootprints[child.size ?? 'medium'].columnSpan > columns);
    return { width, available: !blocker, ...(blocker ? { blockingChildId: blocker.instance.id } : {}) };
  });
  return { widths, availableWidths: widths.filter(choice => choice.available).map(choice => choice.width) };
}
const boardFootprints = {
  small: { columns: 12, columnSpan: 4, rowSpan: 1, height: 'compact', width: 'compact' },
  medium: { columns: 12, columnSpan: 6, rowSpan: 2, height: 'regular', width: 'medium' },
  wide: { columns: 12, columnSpan: 8, rowSpan: 1, height: 'compact', width: 'wide' },
  full: { columns: 12, columnSpan: 12, rowSpan: 2, height: 'regular', width: 'full' },
  tall: { columns: 12, columnSpan: 6, rowSpan: 4, height: 'tall', width: 'medium' },
  large: { columns: 12, columnSpan: 12, rowSpan: 4, height: 'tall', width: 'full' },
} as const satisfies Record<WidgetSizeV1, WidgetSizeFootprintV1>;
/** Native Board width remains its layout field, derived from the portable footprints. */
export const WidgetSessionBoardWidthV1Schema = lazyZodSchema(() => z.enum([
  boardFootprints.small.width, boardFootprints.medium.width, boardFootprints.wide.width, boardFootprints.full.width,
]));
const gridPolicy = { sizes: WIDGET_SIZE_ORDER_V1, defaultSize: 'medium', footprints: gridFootprints } as const;
const linearPolicy = { sizes: [], defaultSize: undefined, footprints: {} } as const;
/** Semantic footprints only. Native layout owners keep pixels, measurement and responsive reflow. */
export const WIDGET_SIZE_POLICY_V1 = {
  home: gridPolicy, workBoard: gridPolicy, pluginArea: gridPolicy, corePage: gridPolicy,
  sessionBoard: { sizes: WIDGET_SIZE_ORDER_V1, defaultSize: 'medium', footprints: boardFootprints },
  project: linearPolicy, companion: linearPolicy,
} as const;
export const WidgetSurfacePresentationV1Schema = lazyZodSchema(() => z.strictObject({
  sizes: z.array(WidgetSizeV1Schema), defaultSize: z.optional(WidgetSizeV1Schema),
}));
export type WidgetSurfacePresentationV1 = z.infer<typeof WidgetSurfacePresentationV1Schema>;
export function getWidgetSupportedSizesV1(kind: WidgetSurfaceRefV1['owner']['kind']): readonly WidgetSizeV1[] {
  return WIDGET_SIZE_POLICY_V1[kind].sizes;
}
export function getWidgetSizeFootprintV1(kind: WidgetSurfaceRefV1['owner']['kind'], size: WidgetSizeV1): WidgetSizeFootprintV1 | undefined {
  const footprints: Partial<Record<WidgetSizeV1, WidgetSizeFootprintV1>> = WIDGET_SIZE_POLICY_V1[kind].footprints;
  return footprints[size];
}
/** One ordered definition∩surface projection used by agents, controls and rendering. */
export function resolveWidgetSizeChoicesV1(kind: WidgetSurfaceRefV1['owner']['kind'], declaration?: WidgetSizeDeclarationV1): WidgetSurfacePresentationV1 {
  const supported = getWidgetSupportedSizesV1(kind);
  const sizes = WIDGET_SIZE_ORDER_V1.filter(size => supported.includes(size) && (!declaration || declaration.sizes.includes(size)));
  const preferred = declaration?.defaultSize ?? WIDGET_SIZE_POLICY_V1[kind].defaultSize;
  const defaultSize = preferred && sizes.includes(preferred) ? preferred : sizes[0];
  return { sizes, ...(defaultSize ? { defaultSize } : {}) };
}
export function normalizeWidgetSizeForSurfaceV1(kind: WidgetSurfaceRefV1['owner']['kind'], size?: WidgetSizeV1, declaration?: WidgetSizeDeclarationV1): WidgetSizeV1 | undefined {
  const choices = resolveWidgetSizeChoicesV1(kind, declaration);
  return size && choices.sizes.includes(size) ? size : choices.defaultSize;
}
/**
 * The size a card presents at when it owns its whole row (nothing sits beside it): the same height
 * spanning every column of the grid, when the widget declares one. The saved size is untouched; this is
 * placement, so a Small left alone reads as its Wide (a Medium as its Full) instead of a stretched Small.
 */
export function resolveWidgetRowOwnerSizeV1(kind: WidgetSurfaceRefV1['owner']['kind'], size: WidgetSizeV1, declaration?: WidgetSizeDeclarationV1): WidgetSizeV1 {
  const own = getWidgetSizeFootprintV1(kind, size);
  if (!own || own.columnSpan >= own.columns) return size;
  const sibling = resolveWidgetSizeChoicesV1(kind, declaration).sizes.find(candidate => {
    const footprint = getWidgetSizeFootprintV1(kind, candidate);
    return footprint !== undefined && footprint.columnSpan === footprint.columns && footprint.rowSpan === own.rowSpan;
  });
  return sibling ?? size;
}
/**
 * The size whose footprint a half-column compact card takes in a row of small cards (Home's three across, a phone's
 * stack): its column at the regular height (a Small's is its Medium's), so the row stands at one height and a state
 * has room. It sizes the card, never the body: the card keeps presenting its own size inside that footprint.
 */
export function resolveWidgetRowOfThreeSizeV1(kind: WidgetSurfaceRefV1['owner']['kind'], size: WidgetSizeV1, declaration?: WidgetSizeDeclarationV1): WidgetSizeV1 {
  const own = getWidgetSizeFootprintV1(kind, size);
  if (!own || own.height !== 'compact' || own.columnSpan >= own.columns) return size;
  const sibling = resolveWidgetSizeChoicesV1(kind, declaration).sizes.find(candidate => {
    const footprint = getWidgetSizeFootprintV1(kind, candidate);
    return footprint !== undefined && footprint.columnSpan === own.columnSpan && footprint.height === 'regular';
  });
  return sibling ?? size;
}
export function stepWidgetSizeV1(sizes: readonly WidgetSizeV1[], current: WidgetSizeV1 | undefined, step: -1 | 1): WidgetSizeV1 | undefined {
  const ordered = WIDGET_SIZE_ORDER_V1.filter(size => sizes.includes(size));
  if (!ordered.length) return undefined;
  const index = current ? ordered.indexOf(current) : -1;
  return ordered[Math.max(0, Math.min(ordered.length - 1, index < 0 ? 0 : index + step))];
}
/** Board item height stays authoritative, including the existing Auto fallback. */
export function resolveSessionBoardWidgetSizeV1(width: 'compact' | 'medium' | 'wide' | 'full', height: Readonly<{ mode: 'auto'; fallback: 'compact' | 'regular' | 'tall' }> | Readonly<{ mode: 'fixed'; size: 'compact' | 'regular' | 'tall' }>): WidgetSizeV1 | undefined {
  const heightSize = height.mode === 'auto' ? height.fallback : height.size;
  return WIDGET_SIZE_ORDER_V1.find(size => boardFootprints[size].width === width && boardFootprints[size].height === heightSize);
}
/** Existing Board height edits remain visible even when their rectangle has no named variant. */
export function getSessionBoardWidgetFootprintV1(width: 'compact' | 'medium' | 'wide' | 'full', height: Parameters<typeof resolveSessionBoardWidgetSizeV1>[1]): WidgetSizeFootprintV1 {
  const heightSize = height.mode === 'auto' ? height.fallback : height.size;
  const widthFootprint = Object.values(boardFootprints).find(footprint => footprint.width === width)!;
  const heightFootprint = Object.values(boardFootprints).find(footprint => footprint.height === heightSize)!;
  return { ...widthFootprint, height: heightSize, rowSpan: heightFootprint.rowSpan };
}
export const WidgetFrameStyleV1Schema = lazyZodSchema(() => z.enum(['card', 'plain']));
export const WidgetProjectAreaV1Schema = lazyZodSchema(() => z.enum(['main', 'aside']));
export type WidgetProjectAreaV1 = z.infer<typeof WidgetProjectAreaV1Schema>;
/** Ephemeral native-owner facts used to refuse removal after a captured placement changes. */
export const WidgetExpectedPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  area: z.optional(WidgetProjectAreaV1Schema),
  groupId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
  size: z.optional(WidgetSizeV1Schema), frameStyle: z.nullable(WidgetFrameStyleV1Schema),
  nativeIndex: z.number().check(z.int(), z.nonnegative(), z.int()), tabId: z.optional(SessionBoardTabIdSchema), hidden: z.optional(z.boolean()),
  /** WorkBoard's existing saved XY, captured only for conditional transfer removal. */
  canvasPosition: z.optional(z.nullable(z.tuple([z.number(), z.number()]))),
}));
export type WidgetExpectedPresentationV1 = z.infer<typeof WidgetExpectedPresentationV1Schema>;
