import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ArtifactCreateIdV1Schema } from '../artifacts/artifactIdV1.js';

import { SessionListFilterV1Schema, type SessionListFilterV1 } from '../sessions/listFilter/sessionListFilterV1.js';
import { WidgetInstanceRefV1Schema as InstanceRefSchema, WidgetInstanceV1Schema as InstanceSchema, WidgetInputBindingsV1Schema as BindingsSchema, resetWidgetInputBindingsV1, setWidgetInputBindingsV1, type WidgetInputBindingsV1, type WidgetInstanceRefV1 } from '../widgets/widgetInstanceV1.js';
import { InputPathSchema } from '../inputs/inputFields.js';
import { UiSurfaceNetworkRequestV1Schema } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
const WidgetInstanceRefV1Schema = z.lazy(() => InstanceRefSchema);
const WidgetInstanceV1Schema = z.lazy(() => InstanceSchema);
const WidgetInputBindingsV1Schema = z.lazy(() => BindingsSchema);
import { WidgetExpectedPresentationV1Schema, WidgetGridSizeV1Schema, WIDGET_SIZE_POLICY_V1 } from '../widgets/widgetPresentationV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { containsPrivateConnectedAccountSelection, getWidgetSharedInputIssuesV1 } from '../widgets/widgetSharedInputAdmissionV1.js';

/**
 * Boards (INT §5.1): a user's own arrangement of live work — sessions, workflow runs, workflows and
 * machines — kept in a Board Artifact of the Home the board was created in.
 *
 * This module is the one owner of the board document: its schema, its normalization (references
 * deduplicated by qualified identity) and every edit (`applyWorkBoardIntentV1`). Writers replay an
 * intent against the current Artifact winner. Cards and status are projections
 * of their kinds' own owners and are never stored here.
 *
 * Named `WorkBoard` to stay apart from the per-session widget Board (`sessions/board/**`).
 */

export const WORK_BOARD_ITEM_KINDS_V1 = ['session', 'workflow_run', 'workflow', 'machine', 'task'] as const;
export type WorkBoardItemKindV1 = typeof WORK_BOARD_ITEM_KINDS_V1[number];

/** Smart sections: mixed-kind memberships read from existing owners (Inbox, active runs, machines). */
export const WORK_BOARD_SECTIONS_V1 = ['needs_you', 'running', 'my_machines'] as const;
export type WorkBoardSectionV1 = typeof WORK_BOARD_SECTIONS_V1[number];

export const WORK_BOARD_MODES_V1 = ['canvas', 'by_status'] as const;
export type WorkBoardModeV1 = typeof WORK_BOARD_MODES_V1[number];

const IdentifierSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

/** A typed reference to one item on a Home. The same id on two Homes is two items. */
const BoardQualifiedIdV1Schema = lazyZodSchema(() => z.strictObject({
        /** The Home's portable identity (its server identity id, or its profile id when it has none). */
        serverId: IdentifierSchema,
        id: IdentifierSchema,
}));
export const BoardItemRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.enum(['session', 'workflow_run', 'workflow', 'machine']), qualifiedId: BoardQualifiedIdV1Schema }),
    // The plugin owns item identity and all live facts. A page is routing, never identity.
    z.strictObject({ kind: z.literal('task'), qualifiedId: BoardQualifiedIdV1Schema, pluginId: IdentifierSchema }),
]));
const StoredBoardItemRefV1Schema = createStoredReadSchema(BoardItemRefV1Schema);
export type BoardItemRefV1 = Readonly<{
    kind: Exclude<WorkBoardItemKindV1, 'task'>;
    qualifiedId: Readonly<{ serverId: string; id: string }>;
}> | Readonly<{
    kind: 'task';
    qualifiedId: Readonly<{ serverId: string; id: string }>;
    pluginId: string;
}>;

/** The one identity of a board item: dedupe key and `positionsByItemRef` key. */
export function buildWorkBoardItemKeyV1(ref: BoardItemRefV1): string {
    if (ref.kind === 'task') return JSON.stringify(['task', ref.qualifiedId.serverId.trim(), ref.pluginId.trim(), ref.qualifiedId.id.trim()]);
    return JSON.stringify([ref.kind, ref.qualifiedId.serverId.trim(), ref.qualifiedId.id.trim()]);
}

export function readWorkBoardItemKeyV1(key: string): BoardItemRefV1 | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(key);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed)) return null;
    if (parsed.length === 4 && parsed[0] === 'task') {
        const task = BoardItemRefV1Schema.safeParse({ kind: 'task', qualifiedId: { serverId: parsed[1], id: parsed[3] }, pluginId: parsed[2] });
        return task.success ? task.data : null;
    }
    if (parsed.length !== 3 || parsed[0] === 'task') return null;
    const ref = BoardItemRefV1Schema.safeParse({
        kind: parsed[0],
        qualifiedId: { serverId: parsed[1], id: parsed[2] },
    });
    return ref.success ? ref.data : null;
}

export const WorkBoardPositionV1Schema = lazyZodSchema(() => z.strictObject({
    x: z.number(),
    y: z.number(),
}));
export type WorkBoardPositionV1 = Readonly<{ x: number; y: number }>;

export const WorkBoardWidgetSizeV1Schema = lazyZodSchema(() => WidgetGridSizeV1Schema);
export const WorkBoardWidgetPlacementV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('widget'), ref: WidgetInstanceRefV1Schema,
    instance: WidgetInstanceV1Schema, size: z._default(WorkBoardWidgetSizeV1Schema, WIDGET_SIZE_POLICY_V1.workBoard.defaultSize),
    frameStyle: z.optional(z.enum(['card', 'plain'])),
}).check(z.refine(value => value.ref.surface.owner.kind === 'workBoard' && value.ref.instanceId === value.instance.id, 'Widget placement must name its configured WorkBoard instance')));
export type WorkBoardWidgetPlacementV1 = z.infer<typeof WorkBoardWidgetPlacementV1Schema>;

/** Qualified widget keys coexist with, and never change, existing work reference keys. */
export function buildWorkBoardWidgetKeyV1(ref: WidgetInstanceRefV1): string {
    const parsed = WidgetInstanceRefV1Schema.parse(ref);
    if (parsed.surface.owner.kind !== 'workBoard') throw new WorkBoardWidgetMutationErrorV1('widget_placement_unsupported');
    return JSON.stringify(['widget', parsed.surface.serverId, parsed.surface.accountId, parsed.surface.owner.boardId, parsed.instanceId]);
}
export function readWorkBoardWidgetKeyV1(key: string): WidgetInstanceRefV1 | null {
    let value: unknown;
    try { value = JSON.parse(key); } catch { return null; }
    if (!Array.isArray(value) || value.length !== 5 || value[0] !== 'widget') return null;
    const parsed = WidgetInstanceRefV1Schema.safeParse({ surface: { serverId: value[1], accountId: value[2],
        owner: { kind: 'workBoard', boardId: value[3] } }, instanceId: value[4] });
    return parsed.success ? parsed.data : null;
}
export class WorkBoardWidgetMutationErrorV1 extends Error {
    constructor(readonly code: 'widget_instance_not_found' | 'widget_instance_already_exists' | 'widget_instance_changed' | 'widget_placement_changed' | 'widget_placement_unsupported' | 'widget_private_connection_selection' | 'widget_shared_resource_input_literal') {
        super(code); this.name = 'WorkBoardWidgetMutationErrorV1';
    }
}

export const WorkBoardSourceV1Schema = lazyZodSchema(() => z.strictObject({
    sections: z.optional(z.array(z.enum(WORK_BOARD_SECTIONS_V1))),
    /** An inline Sessions filter (there is no separate saved-filter entity). */
    filter: z.optional(SessionListFilterV1Schema),
    picked: z._default(z.array(BoardItemRefV1Schema), []),
}));
export type WorkBoardSourceV1 = Readonly<{
    sections?: readonly WorkBoardSectionV1[];
    filter?: SessionListFilterV1;
    picked: readonly BoardItemRefV1[];
    /**
     * Sections and picked items this version does not know (a newer app's), never shown and written back
     * as they were so the newer app finds them again.
     */
    unknown?: WorkBoardUnknownSourceV1;
}>;

export type WorkBoardUnknownSourceV1 = Readonly<{ sections?: readonly string[]; picked?: readonly unknown[] }>;

/**
 * A stored board's source, read per value: a section or picked item this version does not know is set
 * aside in `unknown` (and re-tried there on every read), so a newer app's board still shows what this
 * version can draw.
 */
const StoredWorkBoardSourceV1Schema = createStoredReadSchema(lazyZodSchema(() => z.pipe(z.strictObject({
    sections: z.optional(z.array(z.string())),
    filter: z.optional(SessionListFilterV1Schema),
    picked: z._default(z.array(z.unknown()), []),
    unknown: z.optional(z.strictObject({
        sections: z.optional(z.array(z.string())),
        picked: z.optional(z.array(z.unknown())),
    })),
}), z.transform((source): WorkBoardSourceV1 => {
    const known = new Set<string>(WORK_BOARD_SECTIONS_V1);
    const sections: WorkBoardSectionV1[] = [];
    const unknownSections: string[] = [];
    if (source.sections !== undefined || source.unknown?.sections !== undefined) {
        for (const section of [...(source.sections ?? []), ...(source.unknown?.sections ?? [])]) {
            if (known.has(section)) sections.push(section as WorkBoardSectionV1);
            else unknownSections.push(section);
        }
    }
    const picked: BoardItemRefV1[] = [];
    const unknownPicked: unknown[] = [];
    for (const candidate of [...source.picked, ...(source.unknown?.picked ?? [])]) {
        const ref = StoredBoardItemRefV1Schema.safeParse(candidate);
        if (ref.success) picked.push(ref.data);
        else unknownPicked.push(candidate);
    }
    const unknown = {
        ...(unknownSections.length > 0 ? { sections: unknownSections } : {}),
        ...(unknownPicked.length > 0 ? { picked: unknownPicked } : {}),
    };
    return {
        ...(source.sections !== undefined || source.unknown?.sections !== undefined ? { sections } : {}),
        ...(source.filter ? { filter: source.filter } : {}),
        picked,
        ...(Object.keys(unknown).length > 0 ? { unknown } : {}),
    };
}))));

export type WorkBoardV1 = Readonly<{
    id: string;
    name: string;
    source: WorkBoardSourceV1;
    mode: WorkBoardModeV1;
    snap: boolean;
    /** Canvas positions, kept while By status is shown; pruned when an item leaves the board. */
    positionsByItemRef: Readonly<Record<string, WorkBoardPositionV1>>;
    /** Shows the board at the top of the Sessions column. */
    pinnedInSessions: boolean;
    widgets?: readonly WorkBoardWidgetPlacementV1[];
    /** Board-wide widget inputs; each widget still admits its own source read. */
    context?: WidgetInputBindingsV1;
    /** Mixed manually placed content order. Smart membership remains owned by its sources. */
    itemOrder?: readonly string[];
}>;

function dedupeBy<T>(values: readonly T[], keyOf: (value: T) => string): T[] {
    const seen = new Set<string>();
    const next: T[] = [];
    for (const value of values) {
        const key = keyOf(value);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(value);
    }
    return next;
}

function normalizePosition(position: WorkBoardPositionV1): WorkBoardPositionV1 {
    return { x: Math.round(position.x), y: Math.round(position.y) };
}

function normalizeSource(source: WorkBoardSourceV1): WorkBoardSourceV1 {
    return {
        ...(source.sections ? { sections: dedupeBy(source.sections, (section) => section) } : {}),
        ...(source.filter ? { filter: source.filter } : {}),
        picked: dedupeBy(
            source.picked.map((ref) => ({
                ...ref,
                qualifiedId: { serverId: ref.qualifiedId.serverId.trim(), id: ref.qualifiedId.id.trim() },
                ...(ref.kind === 'task' ? { pluginId: ref.pluginId.trim() } : {}),
            })),
            buildWorkBoardItemKeyV1,
        ),
        ...(source.unknown ? { unknown: source.unknown } : {}),
    };
}

function normalizePositions(
    positions: Readonly<Record<string, WorkBoardPositionV1>>,
): Record<string, WorkBoardPositionV1> {
    const next: Record<string, WorkBoardPositionV1> = {};
    for (const [key, position] of Object.entries(positions)) {
        const ref = readWorkBoardItemKeyV1(key);
        const widget = readWorkBoardWidgetKeyV1(key);
        if (!ref && !widget) continue;
        next[ref ? buildWorkBoardItemKeyV1(ref) : buildWorkBoardWidgetKeyV1(widget!)] = normalizePosition(position);
    }
    return next;
}

function normalizeWorkBoardV1(board: WorkBoardV1): WorkBoardV1 {
    return {
        id: board.id,
        name: board.name,
        source: normalizeSource(board.source),
        mode: board.mode,
        snap: board.snap,
        positionsByItemRef: normalizePositions(board.positionsByItemRef),
        pinnedInSessions: board.pinnedInSessions,
        ...(board.widgets ? { widgets: board.widgets } : {}),
        ...(board.context ? { context: board.context } : {}),
        ...(board.itemOrder || board.widgets?.length ? { itemOrder: resolveWorkBoardItemOrderV1(board) } : {}),
    };
}

const WorkBoardFieldsV1Schema = lazyZodSchema(() => z.strictObject({
    id: IdentifierSchema,
    name: z.string().check(z.trim(), z.minLength(1)),
    source: z.extend(WorkBoardSourceV1Schema, {
        unknown: z.optional(z.strictObject({
            sections: z.optional(z.array(z.string())),
            picked: z.optional(z.array(z.unknown())),
        })),
    }),
    mode: z._default(z.enum(WORK_BOARD_MODES_V1), 'canvas'),
    snap: z._default(z.boolean(), true),
    positionsByItemRef: z._default(z.record(z.string(), WorkBoardPositionV1Schema), {}),
    pinnedInSessions: z._default(z.boolean(), false),
    widgets: z.optional(z.array(WorkBoardWidgetPlacementV1Schema)),
    context: z.optional(WidgetInputBindingsV1Schema),
    itemOrder: z.optional(z.array(z.string())),
}));

function validateWorkBoardWidgetsV1(board: Pick<WorkBoardV1, 'id' | 'widgets'>, context: z.core.$RefinementCtx): void {
    const keys = new Set<string>();
    for (const placement of board.widgets ?? []) {
        if (placement.ref.surface.owner.kind !== 'workBoard' || placement.ref.surface.owner.boardId !== board.id) {
            context.addIssue({ code: 'custom', path: ['widgets'], message: 'Widget belongs to another Board' });
            continue;
        }
        const key = buildWorkBoardWidgetKeyV1(placement.ref);
        if (keys.has(key)) context.addIssue({ code: 'custom', path: ['widgets'], message: 'Duplicate widget placement' });
        keys.add(key);
    }
}
/** Closed output contract over the canonical normalized Board shape. */
export const WorkBoardV1StrictSchema = lazyZodSchema(() => z.pipe(WorkBoardFieldsV1Schema.check(z.superRefine(validateWorkBoardWidgetsV1)), z.transform((board): WorkBoardV1 => normalizeWorkBoardV1(board))));
/** Stored Board reads drop extra fields while retaining the canonical validation and normalization. */
export const WorkBoardV1Schema = createStoredReadSchema(lazyZodSchema(() => z.pipe(z.extend(WorkBoardFieldsV1Schema, { source: StoredWorkBoardSourceV1Schema }).check(z.superRefine(validateWorkBoardWidgetsV1)), z.transform((board): WorkBoardV1 => normalizeWorkBoardV1(board)))));

export function resolveWorkBoardItemOrderV1(board: WorkBoardV1): string[] {
    const keys = [...board.source.picked.map(buildWorkBoardItemKeyV1), ...(board.widgets ?? []).map(item => buildWorkBoardWidgetKeyV1(item.ref))];
    const known = new Set(keys);
    return dedupeBy([...(board.itemOrder ?? []).filter(key => known.has(key)), ...keys], key => key);
}

/**
 * An in-memory collection of the boards created in this Home.
 *
 * Read per board: one this version cannot read (a newer app's shape, or a damaged one) never breaks
 * the collection. It is kept in `unreadable` exactly as stored — not shown, written back
 * untouched, and re-tried on every read — and is never reinterpreted as "no boards".
 */
export const WorkBoardsV1Schema = lazyZodSchema(() => z.pipe(z.object({
    v: z._default(z.literal(1), 1),
    boards: z._default(z.array(z.unknown()), []),
    unreadable: z.optional(z.array(z.unknown())),
}), z.transform((value): WorkBoardsV1 => {
    const boards: WorkBoardV1[] = [];
    const unreadable: unknown[] = [];
    for (const candidate of [...value.boards, ...(value.unreadable ?? [])]) {
        const board = WorkBoardV1Schema.safeParse(candidate);
        if (board.success) boards.push(board.data);
        else unreadable.push(candidate);
    }
    return {
        v: 1,
        boards: dedupeBy(boards, (board) => board.id),
        ...(unreadable.length > 0 ? { unreadable } : {}),
    };
})));
export type WorkBoardsV1 = Readonly<{
    v: 1;
    boards: readonly WorkBoardV1[];
    /** Boards this version cannot read, as stored; never shown, always written back. */
    unreadable?: readonly unknown[];
}>;

/** Fresh schema input; parsed Board documents remain readonly. */
export function createDefaultWorkBoardsV1(): z.input<typeof WorkBoardsV1Schema> {
    return { v: 1, boards: [] };
}

const defaultWorkBoardsV1 = WorkBoardsV1Schema.parse(createDefaultWorkBoardsV1());
export const DEFAULT_WORK_BOARDS_V1: WorkBoardsV1 = Object.freeze({
    ...defaultWorkBoardsV1,
    boards: Object.freeze(defaultWorkBoardsV1.boards),
});

/** A new board: hand-picked and empty, on Canvas with snapping on, not pinned in Sessions. */
export function createWorkBoardV1(input: Readonly<{ id: string; name: string }>): WorkBoardV1 {
    return {
        id: input.id.trim(),
        name: input.name.trim(),
        source: { picked: [] },
        mode: 'canvas',
        snap: true,
        positionsByItemRef: {},
        pinnedInSessions: false,
    };
}

/**
 * What is on a board right now, as its writer last saw it. A position survives when its item is
 * picked, is a live member of a section or filter, or belongs to a Home that is not mounted (an
 * unavailable Home's items are never deleted).
 */
export type WorkBoardMembershipV1 = Readonly<{
    liveItemKeys: readonly string[];
    unavailableServerIds: readonly string[];
}>;

export function pruneWorkBoardPositionsV1(board: WorkBoardV1, membership: WorkBoardMembershipV1): WorkBoardV1 {
    const kept = new Set([...board.source.picked.map(buildWorkBoardItemKeyV1), ...(board.widgets ?? []).map(item => buildWorkBoardWidgetKeyV1(item.ref)), ...membership.liveItemKeys]);
    const unavailable = new Set(membership.unavailableServerIds.map((serverId) => serverId.trim()));
    const positionsByItemRef: Record<string, WorkBoardPositionV1> = {};
    let changed = false;
    for (const [key, position] of Object.entries(board.positionsByItemRef)) {
        const ref = readWorkBoardItemKeyV1(key);
        if (kept.has(key) || (ref && unavailable.has(ref.qualifiedId.serverId))) {
            positionsByItemRef[key] = position;
        } else {
            changed = true;
        }
    }
    return changed ? { ...board, positionsByItemRef } : board;
}

export type WorkBoardSettingsPatchV1 = Partial<Pick<WorkBoardV1, 'name' | 'mode' | 'snap' | 'pinnedInSessions'>> & Readonly<{
    /** Omitted settings stay unchanged; null explicitly clears a section or filter selection. */
    source?: Readonly<{
        sections?: readonly WorkBoardSectionV1[] | null;
        filter?: SessionListFilterV1 | null;
        picked?: readonly BoardItemRefV1[];
    }>;
}>;

/** Every edit a board can receive. Writers replay one intent against the current Artifact winner. */
export type WorkBoardIntentV1 =
    | WorkBoardWidgetIntentV1
    | Readonly<{ kind: 'board_inputs'; boardId: string; bindings: WidgetInputBindingsV1; paths?: readonly string[] }>
    | Readonly<{ kind: 'board_inputs_reset'; boardId: string; paths?: readonly string[] }>
    | Readonly<{ kind: 'create'; board: Readonly<{ id: string; name: string }> }>
    | Readonly<{ kind: 'delete'; boardId: string }>
    | Readonly<{ kind: 'update'; boardId: string; patch: WorkBoardSettingsPatchV1 }>
    | Readonly<{
        kind: 'add_items';
        boardId: string;
        refs: readonly BoardItemRefV1[];
        /** Places the added items (⌘↵ "Add and place"); absent items take the first free slot. */
        positionsByItemRef?: Readonly<Record<string, WorkBoardPositionV1>>;
    }>
    | Readonly<{
        kind: 'remove_item';
        boardId: string;
        ref: BoardItemRefV1;
        /**
         * The board's live membership, from a writer that has it (the UI). The removed pick's place survives
         * while a section or the filter still holds the item; without it (an agent), a board with a section or
         * filter keeps the place and a hand-picked board drops it.
         */
        membership?: WorkBoardMembershipV1;
    }>
    | Readonly<{
        kind: 'set_positions';
        boardId: string;
        positionsByItemRef: Readonly<Record<string, WorkBoardPositionV1>>;
        /** UI writers can prune with live membership; agents omit it and only move positions. */
        membership?: WorkBoardMembershipV1;
    }>;

const WorkBoardMembershipV1Schema = lazyZodSchema(() => z.strictObject({
    liveItemKeys: z.array(z.string()),
    unavailableServerIds: z.array(IdentifierSchema),
}));

const widgetTarget = { boardId: IdentifierSchema, ref: WidgetInstanceRefV1Schema };
export const WorkBoardWidgetIntentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_add'), instance: WidgetInstanceV1Schema,
        size: z.optional(WorkBoardWidgetSizeV1Schema), frameStyle: z.optional(z.enum(['card', 'plain'])),
        toIndex: z.optional(z.number().check(z.int(), z.nonnegative())), nativeIndex: z.optional(z.number().check(z.int(), z.nonnegative())),
        position: z.optional(WorkBoardPositionV1Schema) }),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_remove'), expectedInstance: z.optional(WidgetInstanceV1Schema),
        expectedPresentation: z.optional(WidgetExpectedPresentationV1Schema) }),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_move'), toIndex: z.optional(z.number().check(z.int(), z.nonnegative())),
        nativeIndex: z.optional(z.number().check(z.int(), z.nonnegative())) }).check(z.refine(value => (value.toIndex === undefined) !== (value.nativeIndex === undefined))),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_size'), size: WorkBoardWidgetSizeV1Schema }),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_frame'), frameStyle: z.nullable(z.enum(['card', 'plain'])) }),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_rename'), displayName: z.nullable(IdentifierSchema) }),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_inputs'), bindings: WidgetInputBindingsV1Schema, paths: z.optional(z.array(InputPathSchema)) }),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_inputs_reset'), paths: z.optional(z.array(InputPathSchema)) }),
    z.strictObject({ ...widgetTarget, kind: z.literal('widget_network'), network: UiSurfaceNetworkRequestV1Schema }),
]));
export type WorkBoardWidgetIntentV1 = z.infer<typeof WorkBoardWidgetIntentV1Schema>;

/** Wire validation shares the UI owner's intent vocabulary, rather than a second edit model. */
export const WorkBoardIntentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    ...WorkBoardWidgetIntentV1Schema._zod.def.options,
    z.strictObject({ kind: z.literal('board_inputs'), boardId: IdentifierSchema, bindings: WidgetInputBindingsV1Schema, paths: z.optional(z.array(InputPathSchema)) }),
    z.strictObject({ kind: z.literal('board_inputs_reset'), boardId: IdentifierSchema, paths: z.optional(z.array(InputPathSchema)) }),
    z.strictObject({ kind: z.literal('create'), board: z.strictObject({
        id: ArtifactCreateIdV1Schema, name: z.string().check(z.trim(), z.minLength(1)),
    }) }),
    z.strictObject({ kind: z.literal('delete'), boardId: IdentifierSchema }),
    z.strictObject({ kind: z.literal('update'), boardId: IdentifierSchema, patch: z.strictObject({
        name: z.optional(z.string().check(z.trim(), z.minLength(1))), mode: z.optional(z.enum(WORK_BOARD_MODES_V1)),
        snap: z.optional(z.boolean()), pinnedInSessions: z.optional(z.boolean()),
        // Do not apply the persisted source's picked default to a partial edit.
        source: z.optional(z.strictObject({
            sections: z.nullable(WorkBoardSourceV1Schema.shape.sections),
            filter: z.nullable(WorkBoardSourceV1Schema.shape.filter),
            picked: z.optional(z.array(BoardItemRefV1Schema)),
        })),
    }) }),
    z.strictObject({ kind: z.literal('add_items'), boardId: IdentifierSchema, refs: z.array(BoardItemRefV1Schema),
        positionsByItemRef: z.optional(z.record(z.string(), WorkBoardPositionV1Schema)),
    }),
    z.strictObject({ kind: z.literal('remove_item'), boardId: IdentifierSchema, ref: BoardItemRefV1Schema,
        membership: z.optional(WorkBoardMembershipV1Schema),
    }),
    z.strictObject({ kind: z.literal('set_positions'), boardId: IdentifierSchema,
        positionsByItemRef: z.record(z.string(), WorkBoardPositionV1Schema),
        membership: z.optional(WorkBoardMembershipV1Schema),
    }),
]));

export type WorkBoardIntentResultV1 =
    | Readonly<{ status: 'applied'; boards: WorkBoardsV1 }>
    | Readonly<{ status: 'not_found' }>;

function replaceBoard(
    boards: WorkBoardsV1,
    boardId: string,
    edit: (board: WorkBoardV1) => WorkBoardV1,
): WorkBoardIntentResultV1 {
    const index = boards.boards.findIndex((board) => board.id === boardId);
    if (index < 0) return { status: 'not_found' };
    const next = [...boards.boards];
    next[index] = WorkBoardV1Schema.parse(edit(boards.boards[index]!));
    return { status: 'applied', boards: { ...boards, boards: next } };
}

export function applyWorkBoardIntentV1(boards: WorkBoardsV1, intent: WorkBoardIntentV1, options: Readonly<{ shared?: boolean }> = {}): WorkBoardIntentResultV1 {
    if ('ref' in intent && intent.kind.startsWith('widget_')) {
        return applyWorkBoardWidgetIntentV1(boards, intent as WorkBoardWidgetIntentV1, options);
    }
    switch (intent.kind) {
        case 'board_inputs':
        case 'board_inputs_reset':
            return replaceBoard(boards, intent.boardId, board => {
                const context = intent.kind === 'board_inputs'
                    ? setWidgetInputBindingsV1(board.context ?? {}, intent.bindings, intent.paths)
                    : resetWidgetInputBindingsV1(board.context ?? {}, intent.paths);
                if (options.shared && containsPrivateConnectedAccountSelection(context)) {
                    throw new WorkBoardWidgetMutationErrorV1('widget_private_connection_selection');
                }
                const { context: _old, ...rest } = board;
                return { ...rest, ...(Object.keys(context).length ? { context } : {}) };
            });
        case 'create':
            return {
                status: 'applied',
                boards: WorkBoardsV1Schema.parse({ ...boards, boards: [...boards.boards, createWorkBoardV1(intent.board)] }),
            };
        case 'delete': {
            if (!boards.boards.some((board) => board.id === intent.boardId)) return { status: 'not_found' };
            return { status: 'applied', boards: { ...boards, boards: boards.boards.filter((board) => board.id !== intent.boardId) } };
        }
        case 'update':
            return replaceBoard(boards, intent.boardId, (board) => {
                const { source, ...rest } = intent.patch;
                return {
                    ...board,
                    ...rest,
                    ...(source ? {
                        source: {
                            ...board.source,
                            ...(source.sections !== undefined ? { sections: source.sections ?? undefined } : {}),
                            ...(source.filter !== undefined ? { filter: source.filter ?? undefined } : {}),
                            picked: source.picked ?? board.source.picked,
                        },
                    } : {}),
                };
            });
        case 'add_items':
            return replaceBoard(boards, intent.boardId, (board) => ({
                ...board,
                source: { ...board.source, picked: [...board.source.picked, ...intent.refs] },
                positionsByItemRef: { ...board.positionsByItemRef, ...intent.positionsByItemRef },
            }));
        case 'remove_item': {
            const removedKey = buildWorkBoardItemKeyV1(intent.ref);
            return replaceBoard(boards, intent.boardId, (board) => {
                const unpicked: WorkBoardV1 = {
                    ...board,
                    source: {
                        ...board.source,
                        picked: board.source.picked.filter((ref) => buildWorkBoardItemKeyV1(ref) !== removedKey),
                    },
                };
                if (intent.membership) return pruneWorkBoardPositionsV1(unpicked, intent.membership);
                const sourced = (board.source.sections?.length ?? 0) > 0 || board.source.filter !== undefined;
                if (sourced) return unpicked;
                const positionsByItemRef = { ...board.positionsByItemRef };
                delete positionsByItemRef[removedKey];
                return { ...unpicked, positionsByItemRef };
            });
        }
        case 'set_positions':
            return replaceBoard(boards, intent.boardId, (board) => {
                const moved = { ...board, positionsByItemRef: { ...board.positionsByItemRef, ...intent.positionsByItemRef } };
                return intent.membership ? pruneWorkBoardPositionsV1(moved, intent.membership) : moved;
            });
    }
    throw new Error('Unsupported Board intent');
}

function applyWorkBoardWidgetIntentV1(boards: WorkBoardsV1, intent: WorkBoardWidgetIntentV1, options: Readonly<{ shared?: boolean }>): WorkBoardIntentResultV1 {
    if (intent.ref.surface.owner.kind !== 'workBoard' || intent.ref.surface.owner.boardId !== intent.boardId) {
        throw new WorkBoardWidgetMutationErrorV1('widget_placement_unsupported');
    }
    const key = buildWorkBoardWidgetKeyV1(intent.ref);
    return replaceBoard(boards, intent.boardId, board => {
        const widgets = [...(board.widgets ?? [])];
        const index = widgets.findIndex(item => buildWorkBoardWidgetKeyV1(item.ref) === key);
        const current = widgets[index];
        let itemOrder = resolveWorkBoardItemOrderV1(board);
        const insert = (nativeIndex?: number, ordinal?: number) => {
            const remaining = itemOrder.filter(item => item !== key);
            const widgetKeys = new Set(widgets.filter(item => buildWorkBoardWidgetKeyV1(item.ref) !== key).map(item => buildWorkBoardWidgetKeyV1(item.ref)));
            const anchor = ordinal === undefined ? undefined : remaining.filter(item => widgetKeys.has(item))[ordinal];
            const at = nativeIndex ?? (anchor ? remaining.indexOf(anchor) : remaining.length);
            remaining.splice(at, 0, key); itemOrder = remaining;
        };
        if (intent.kind === 'widget_add') {
            // The Board fixes the Home: devices may name it differently, and one instance still stands here once.
            if (widgets.some(item => item.ref.surface.accountId === intent.ref.surface.accountId && item.instance.id === intent.ref.instanceId)) {
                throw new WorkBoardWidgetMutationErrorV1('widget_instance_already_exists');
            }
            if (intent.instance.id !== intent.ref.instanceId) throw new WorkBoardWidgetMutationErrorV1('widget_placement_unsupported');
            const issue = options.shared ? getWidgetSharedInputIssuesV1(intent.instance)[0] : undefined;
            if (issue) throw new WorkBoardWidgetMutationErrorV1(issue.reasonCode);
            widgets.push({ kind: 'widget', ref: intent.ref, instance: intent.instance, size: intent.size ?? WIDGET_SIZE_POLICY_V1.workBoard.defaultSize,
                ...(intent.frameStyle ? { frameStyle: intent.frameStyle } : {}) });
            insert(intent.nativeIndex, intent.toIndex);
            return { ...board, widgets, itemOrder, positionsByItemRef: { ...board.positionsByItemRef,
                ...(intent.position ? { [key]: intent.position } : {}) } };
        }
        if (!current) throw new WorkBoardWidgetMutationErrorV1('widget_instance_not_found');
        switch (intent.kind) {
            case 'widget_remove': {
                if (intent.expectedInstance && !sameStrictJsonValue(current.instance, intent.expectedInstance)) throw new WorkBoardWidgetMutationErrorV1('widget_instance_changed');
                if (intent.expectedPresentation && !sameStrictJsonValue(intent.expectedPresentation, {
                    nativeIndex: itemOrder.indexOf(key), size: current.size, frameStyle: current.frameStyle ?? null,
                    ...(intent.expectedPresentation.canvasPosition !== undefined ? { canvasPosition: board.positionsByItemRef[key]
                        ? [board.positionsByItemRef[key]!.x, board.positionsByItemRef[key]!.y] : null } : {}),
                })) throw new WorkBoardWidgetMutationErrorV1('widget_placement_changed');
                widgets.splice(index, 1); itemOrder = itemOrder.filter(item => item !== key);
                const positionsByItemRef = { ...board.positionsByItemRef }; delete positionsByItemRef[key];
                return { ...board, widgets, itemOrder, positionsByItemRef };
            }
            case 'widget_move': insert(intent.nativeIndex, intent.toIndex); break;
            case 'widget_size': widgets[index] = { ...current, size: intent.size }; break;
            case 'widget_frame': {
                const { frameStyle: _old, ...rest } = current;
                widgets[index] = { ...rest, ...(intent.frameStyle ? { frameStyle: intent.frameStyle } : {}) }; break;
            }
            case 'widget_rename': {
                const { displayName: _old, ...rest } = current.instance;
                widgets[index] = { ...current, instance: { ...rest, ...(intent.displayName ? { displayName: intent.displayName } : {}) } }; break;
            }
            case 'widget_network': widgets[index] = { ...current, instance: { ...current.instance, networkOverride: intent.network } }; break;
            case 'widget_inputs':
            case 'widget_inputs_reset': {
                const instance = { ...current.instance, bindings: intent.kind === 'widget_inputs_reset'
                    ? resetWidgetInputBindingsV1(current.instance.bindings, intent.paths) : setWidgetInputBindingsV1(current.instance.bindings, intent.bindings, intent.paths) };
                const issue = options.shared ? getWidgetSharedInputIssuesV1(instance)[0] : undefined;
                if (issue) throw new WorkBoardWidgetMutationErrorV1(issue.reasonCode);
                widgets[index] = { ...current, instance }; break;
            }
        }
        return { ...board, widgets, itemOrder };
    });
}
