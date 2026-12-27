import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { WidgetGridSizeV1Schema, WidgetSizeFootprintV1Schema, getWidgetSizeFootprintV1 } from '../widgets/widgetPresentationV1.js';
import {
    applyWorkBoardIntentV1, DEFAULT_WORK_BOARDS_V1, WorkBoardV1Schema,
    buildWorkBoardWidgetKeyV1, resolveWorkBoardItemOrderV1, WORK_BOARD_MODES_V1, WORK_BOARD_SECTIONS_V1, WorkBoardPositionV1Schema,
    type WorkBoardIntentV1, type WorkBoardV1, type WorkBoardsV1,
} from './workBoardV1.js';
import { artifactSavedByFromActionContextV1, type ArtifactBodyV1, type ArtifactSavedByV1 } from '../artifacts/artifactBinaryV1.js';
import type { ActionExecutorContext } from '../actions/executor/types.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import type { ArtifactCallerAccessV1 } from '../artifacts/artifactAccessV1.js';
import type { ArtifactCoarseKindV1 } from '../artifacts/artifactKindV1.js';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '../artifacts/artifactListPageV1.js';

export const WORK_BOARD_ARTIFACT_KIND_V1 = 'work-board.v1';
/** Saved structure only: no resolved memberships, widget inputs or runtime counts. */
export const WorkBoardPreviewLayoutV1Schema = createStoredReadSchema(lazyZodSchema(() => z.strictObject({
    mode: z.enum(WORK_BOARD_MODES_V1),
    source: z.strictObject({ sections: z.array(z.enum(WORK_BOARD_SECTIONS_V1)), hasFilter: z.boolean(), pickedCount: z.number().check(z.int(), z.nonnegative()) }),
    widgets: z.array(z.strictObject({ title: z.nullable(z.string()), size: WidgetGridSizeV1Schema,
        footprint: z.pick(WidgetSizeFootprintV1Schema, { columns: true, columnSpan: true, rowSpan: true }),
        position: z.optional(WorkBoardPositionV1Schema) })),
})));
export type WorkBoardPreviewLayoutV1 = z.infer<typeof WorkBoardPreviewLayoutV1Schema>;

export function buildWorkBoardPreviewLayoutV1(board: WorkBoardV1): WorkBoardPreviewLayoutV1 {
    const widgets = new Map((board.widgets ?? []).map(placement => [buildWorkBoardWidgetKeyV1(placement.ref), placement]));
    return { mode: board.mode, source: { sections: [...board.source.sections ?? []], hasFilter: board.source.filter !== undefined,
        pickedCount: board.source.picked.length }, widgets: resolveWorkBoardItemOrderV1(board).flatMap(key => {
            const placement = widgets.get(key);
            if (!placement) return [];
            const title = placement.instance.displayName ?? (placement.instance.definition.kind === 'inline' ? placement.instance.definition.definition.name : null);
            const position = board.positionsByItemRef[key];
            const { columns, columnSpan, rowSpan } = getWidgetSizeFootprintV1('workBoard', placement.size)!;
            return [{ title, size: placement.size, footprint: { columns, columnSpan, rowSpan }, ...(position ? { position } : {}) }];
        }) };
}
export type WorkBoardArtifactRevisionV1 = Readonly<{ headerVersion: number; bodyVersion: number }>;
export type WorkBoardArtifactV1 = Readonly<{
    artifactId: string; header: Readonly<Record<string, unknown>>; body: ArtifactBodyV1 | null;
    revision: WorkBoardArtifactRevisionV1;
    ownerAccountId?: string;
    access?: ArtifactCallerAccessV1;
    /** Actual grant census from the admitted Artifact transport, including owner reads. */
    shared?: boolean;
    /** From the same census: someone besides the owner can change it. Missing counts as true. */
    othersCanWrite?: boolean;
}>;
export type WorkBoardArtifactSummaryV1 = Readonly<{
    id: string; name: string; pinnedInSessions: boolean;
    /** Header projection, used solely to mount the existing Inbox boundary. */
    source: Readonly<{ sections: readonly ('needs_you')[] }>;
    /**
     * What the saved layout holds, from the header's `previewLayout` (no body read): widgets placed, items picked by
     * hand, and whether a filter or a section adds more. `null` when the header carries no readable layout.
     */
    counts: Readonly<{ widgets: number; picked: number; filtered: boolean }> | null;
}>;
export type WorkBoardArtifactTransportV1 = Readonly<{
    read(artifactId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<WorkBoardArtifactV1 | null>;
    /** Ordered selected bodies for listing. The edit path needs the exact read's grant facts. */
    readMany?(artifactIds: readonly string[], options?: Readonly<{ signal?: AbortSignal }>): Promise<readonly PromiseSettledResult<WorkBoardArtifactV1 | null>[]>;
    /** A coarse-kind read returns that kind's complete membership; the Artifact list owner falls back to the full inventory while any row is unclassified. */
    list(options: Readonly<{ limit: number; cursor?: string; coarseKind?: ArtifactCoarseKindV1; signal?: AbortSignal }>): Promise<Readonly<{
        items: readonly Readonly<{ artifactId: string; header: Readonly<Record<string, unknown>>; headerVersion: number;
            bodyVersion?: number; ownerAccountId?: string; access?: ArtifactCallerAccessV1 }>[];
        nextCursor?: string;
    }>>;
    create(input: Readonly<{ artifactId: string; header: Readonly<Record<string, unknown>>; body: string; savedBy?: ArtifactSavedByV1 | null; signal?: AbortSignal }>): Promise<WorkBoardArtifactV1 | Readonly<{ artifactId: string }> | string | void>;
    update(input: Readonly<{ artifactId: string; expectedRevision: WorkBoardArtifactRevisionV1;
        header: Readonly<Record<string, unknown>>; body: string; savedBy?: ArtifactSavedByV1 | null; signal?: AbortSignal }>): Promise<
        Readonly<{ ok: true; revision: WorkBoardArtifactRevisionV1 }> | Readonly<{ ok: false; errorCode: string; error: string }>>;
    delete(artifactId: string, options?: Readonly<{ signal?: AbortSignal; expectedRevision?: WorkBoardArtifactRevisionV1 }>): Promise<
        Readonly<{ ok: true; revision?: never }> | Readonly<{ ok: false; errorCode: string; error: string }>>;
}>;

export class WorkBoardMutationErrorV1 extends Error {
    constructor(readonly code: 'board_not_found' | 'invalid_board_record' | 'board_scope_retired' | 'artifact_access_denied' | 'account_target_mismatch') {
        super(code); this.name = 'WorkBoardMutationErrorV1';
    }
}

/** Header metadata is a projection written atomically with the authoritative Board body. */
export function buildWorkBoardArtifactHeaderV1(board: WorkBoardV1): Readonly<Record<string, unknown>> {
    return { kind: WORK_BOARD_ARTIFACT_KIND_V1, v: 1, title: board.name,
        pinnedInSessions: board.pinnedInSessions, readsNeedsYou: board.source.sections?.includes('needs_you') === true,
        previewLayout: buildWorkBoardPreviewLayoutV1(board) };
}

export function readWorkBoardArtifactSummaryV1(artifactId: string, header: Readonly<Record<string, unknown>>): WorkBoardArtifactSummaryV1 | null {
    if (header.kind !== WORK_BOARD_ARTIFACT_KIND_V1 || header.v !== 1 || typeof header.title !== 'string'
        || typeof header.pinnedInSessions !== 'boolean' || typeof header.readsNeedsYou !== 'boolean') return null;
    const layout = WorkBoardPreviewLayoutV1Schema.safeParse(header.previewLayout);
    return { id: artifactId, name: header.title, pinnedInSessions: header.pinnedInSessions,
        source: { sections: header.readsNeedsYou ? ['needs_you'] : [] },
        counts: layout.success
            ? { widgets: layout.data.widgets.length, picked: layout.data.source.pickedCount, filtered: layout.data.source.hasFilter || layout.data.source.sections.length > 0 }
            : null };
}

function readBody(artifact: Pick<WorkBoardArtifactV1, 'artifactId' | 'header' | 'body'>): unknown {
    if (artifact.header.kind !== WORK_BOARD_ARTIFACT_KIND_V1 || artifact.header.v !== 1 || typeof artifact.body !== 'string') {
        throw new WorkBoardMutationErrorV1('invalid_board_record');
    }
    try { return JSON.parse(artifact.body); } catch {
        // Syntax-invalid Board content is unreadable data; retain its original bytes for isolation.
        return artifact.body;
    }
}

export function readWorkBoardArtifactV1(artifact: Pick<WorkBoardArtifactV1, 'artifactId' | 'header' | 'body'>): WorkBoardV1 | null {
    const parsed = WorkBoardV1Schema.safeParse(readBody(artifact));
    return parsed.success && parsed.data.id === artifact.artifactId ? parsed.data : null;
}

/** Materialize an Artifact, relocating its placed widgets and keyed layout together for a copy. */
export function materializeWorkBoardArtifactV1(board: WorkBoardV1, destination?: Readonly<{
    artifactId: string; serverId: string; accountId: string;
}>) {
    if (destination) {
        const { artifactId, serverId, accountId } = destination;
        const keys = new Map<string, string>();
        const widgets = board.widgets?.map(placement => {
            const ref = { instanceId: placement.ref.instanceId,
                surface: { serverId, accountId, owner: { kind: 'workBoard' as const, boardId: artifactId } } };
            keys.set(buildWorkBoardWidgetKeyV1(placement.ref), buildWorkBoardWidgetKeyV1(ref));
            return { ...placement, ref };
        });
        board = {
            ...board, id: artifactId, ...(widgets ? { widgets } : {}),
            positionsByItemRef: Object.fromEntries(Object.entries(board.positionsByItemRef)
                .map(([key, position]) => [keys.get(key) ?? key, position])),
            ...(board.itemOrder ? { itemOrder: board.itemOrder.map(key => keys.get(key) ?? key) } : {}),
        };
    }
    return { artifactId: board.id, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board) };
}

/** A Store Board carries its layout and portable filters, without the publisher's saved work or scope. */
export function freezeWorkBoardForStoreV1(board: WorkBoardV1) {
    if (board.widgets?.some(widget => widget.instance.definition.kind === 'artifact')) return null;
    const { filter, sections } = board.source;
    const portableFilter = filter && {
        show: filter.show, startedBy: filter.startedBy, scope: filter.scope, attention: filter.attention,
        bot: filter.bot, coordinator: filter.coordinator, statuses: filter.statuses, agents: filter.agents,
        branches: filter.branches, updated: filter.updated, includeInactive: filter.includeInactive, source: filter.source,
        homeServerIds: [], audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
    };
    const widgetKeys = new Set((board.widgets ?? []).map(widget => buildWorkBoardWidgetKeyV1(widget.ref)));
    const portable: WorkBoardV1 = {
        id: board.id, name: board.name, mode: board.mode, snap: board.snap, pinnedInSessions: board.pinnedInSessions,
        source: { ...(sections ? { sections } : {}), ...(portableFilter ? { filter: portableFilter } : {}), picked: [] },
        ...(board.widgets ? { widgets: board.widgets } : {}),
        ...(board.itemOrder ? { itemOrder: board.itemOrder.filter(key => widgetKeys.has(key)) } : {}),
        positionsByItemRef: Object.fromEntries(Object.entries(board.positionsByItemRef).filter(([key]) => widgetKeys.has(key))),
    };
    return {
        ...materializeWorkBoardArtifactV1(portable, { artifactId: board.id, serverId: 'store', accountId: 'store' }),
        losesLocalContent: !pluginJsonValuesEqual(board, WorkBoardV1Schema.parse(portable)),
    };
}

export type WorkBoardArtifactPortV1 = Readonly<{
    read(signal?: AbortSignal): Promise<WorkBoardsV1>;
    list(signal?: AbortSignal): Promise<readonly WorkBoardArtifactSummaryV1[]>;
    readBoard(boardId: string, signal?: AbortSignal): Promise<WorkBoardV1 | null>;
    readBoardAccess(boardId: string, signal?: AbortSignal): Promise<Readonly<{ board: WorkBoardV1; revision: WorkBoardArtifactRevisionV1; canEdit: boolean; isShared: boolean; othersCanWrite: boolean; ownerAccountId?: string }> | null>;
    apply(intent: WorkBoardIntentV1, signal?: AbortSignal, context?: ActionExecutorContext): Promise<WorkBoardsV1>;
}>;

function boardAccess(artifact: WorkBoardArtifactV1) {
    const canEdit = artifact.access === 'owner' || artifact.access === 'edit' || artifact.access === 'admin';
    return { canEdit, isShared: artifact.shared === true || artifact.access === 'view' || artifact.access === 'edit' || artifact.access === 'admin',
        othersCanWrite: artifact.access !== 'owner' || artifact.othersCanWrite !== false };
}

/** The only persisted Board edit path: one Artifact, pure semantic replay on its current CAS winner. */
export function createWorkBoardArtifactPortV1(transport: WorkBoardArtifactTransportV1, options: Readonly<{
    shouldContinue?: () => boolean;
    /** `access` is the read's own grant fact, delivered with the body it describes. */
    onBoard?: (boardId: string, board: WorkBoardV1 | null, revision?: WorkBoardArtifactRevisionV1,
        access?: Readonly<{ canEdit: boolean; isShared: boolean; othersCanWrite: boolean }>) => void;
    /**
     * The newest Artifact this Account's ports read or wrote, shared by its readers and its save queue. An edit
     * starts from it, so the save leaves as soon as it is issued instead of after a pre-read a closing page cancels;
     * the update's expected revision still decides, and a mismatch re-reads.
     */
    held?: Map<string, WorkBoardArtifactV1>;
}> = {}): WorkBoardArtifactPortV1 {
    const hold = (artifact: WorkBoardArtifactV1) => {
        const current = options.held?.get(artifact.artifactId);
        if (current && (current.revision.headerVersion > artifact.revision.headerVersion
            || current.revision.bodyVersion > artifact.revision.bodyVersion)) return;
        options.held?.set(artifact.artifactId, artifact);
    };
    const check = (signal?: AbortSignal) => {
        signal?.throwIfAborted();
        if (options.shouldContinue && !options.shouldContinue()) throw new WorkBoardMutationErrorV1('board_scope_retired');
    };
    const unavailableBody = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'content_unavailable';
    const fetch = async (id: string, signal?: AbortSignal) => {
        check(signal);
        try {
            const artifact = await transport.read(id, { signal });
            check(signal);
            if (artifact) hold(artifact); else options.held?.delete(id);
            return artifact;
        } catch (error) {
            check(signal);
            // Undefined is unreadable content; null remains an actually missing Artifact.
            // Transport, auth and Account mode/material failures stay request-wide.
            if (unavailableBody(error)) return undefined;
            throw error;
        }
    };
    const list = async (signal?: AbortSignal) => {
        const summaries: WorkBoardArtifactSummaryV1[] = [];
        let cursor: string | undefined;
        do {
            check(signal);
            // Artifact's canonical page maximum; this is paging, never a Board quota.
            const page = await transport.list({ limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, coarseKind: 'work_board', ...(cursor ? { cursor } : {}), signal });
            check(signal);
            for (const item of page.items) {
                const summary = readWorkBoardArtifactSummaryV1(item.artifactId, item.header);
                if (summary) summaries.push(summary);
            }
            cursor = page.nextCursor;
        } while (cursor);
        return summaries;
    };
    const readListingArtifacts = async function* (signal?: AbortSignal) {
        const summaries = await list(signal);
        if (!transport.readMany) {
            for (const { id } of summaries) yield { id, artifact: await fetch(id, signal) };
            return;
        }
        // Open at most one inventory page's worth of selected bodies at a time.
        for (let offset = 0; offset < summaries.length; offset += ARTIFACT_LIST_PAGE_MAX_ITEMS_V1) {
            const ids = summaries.slice(offset, offset + ARTIFACT_LIST_PAGE_MAX_ITEMS_V1).map(summary => summary.id);
            check(signal);
            const bodies = await transport.readMany(ids, { signal });
            check(signal);
            for (const [index, result] of bodies.entries()) {
                const id = ids[index]!;
                if (result.status === 'fulfilled') yield { id, artifact: result.value };
                else if (unavailableBody(result.reason)) yield { id, artifact: undefined };
                else throw result.reason;
            }
        }
    };
    const readBoard = async (id: string, signal?: AbortSignal) => {
        const artifact = await fetch(id, signal);
        if (!artifact) { options.onBoard?.(id, null); return null; }
        const board = readWorkBoardArtifactV1(artifact);
        options.onBoard?.(id, board, artifact.revision, boardAccess(artifact));
        return board;
    };
    return {
        list, readBoard,
        async readBoardAccess(id, signal) {
            const artifact = await fetch(id, signal);
            if (!artifact) return null;
            const board = readWorkBoardArtifactV1(artifact);
            if (!board) throw new WorkBoardMutationErrorV1('invalid_board_record');
            return { board, revision: artifact.revision, ...boardAccess(artifact), ...(artifact.ownerAccountId ? { ownerAccountId: artifact.ownerAccountId } : {}) };
        },
        async read(signal) {
            const boards: WorkBoardV1[] = [];
            const unreadable: unknown[] = [];
            for await (const { id, artifact } of readListingArtifacts(signal)) {
                if (artifact === undefined) {
                    unreadable.push({ id });
                    options.onBoard?.(id, null);
                    continue;
                }
                if (!artifact) continue;
                const board = readWorkBoardArtifactV1(artifact);
                if (board) { boards.push(board); options.onBoard?.(board.id, board, artifact.revision, boardAccess(artifact)); }
                else {
                    unreadable.push(readBody(artifact));
                    options.onBoard?.(artifact.artifactId, null, artifact.revision);
                }
            }
            return { v: 1, boards, ...(unreadable.length ? { unreadable } : {}) };
        },
        async apply(intent, signal, context) {
            const savedBy = artifactSavedByFromActionContextV1(context);
            const id = intent.kind === 'create' ? intent.board.id.trim() : intent.boardId;
            let held = options.held?.get(id);
            for (;;) {
                const fromHeld = held !== undefined;
                const artifact = held ?? await fetch(id, signal);
                held = undefined;
                if (artifact === undefined) throw new WorkBoardMutationErrorV1('invalid_board_record');
                const board = artifact ? readWorkBoardArtifactV1(artifact) : null;
                if (artifact && !board) throw new WorkBoardMutationErrorV1('invalid_board_record');
                if (artifact?.ownerAccountId && 'ref' in intent && 'surface' in intent.ref
                    && intent.ref.surface.accountId !== artifact.ownerAccountId) throw new WorkBoardMutationErrorV1('account_target_mismatch');
                const access = artifact ? boardAccess(artifact) : null;
                if (access && !access.canEdit) {
                    // A grant can change without changing the saved Board revision.
                    if (fromHeld) continue;
                    throw new WorkBoardMutationErrorV1('artifact_access_denied');
                }
                const basis = board ? { v: 1 as const, boards: [board] } : DEFAULT_WORK_BOARDS_V1;
                const shared = access?.isShared ?? false;
                if (fromHeld && !shared) {
                    // A held basis can predate a share. An edit a shared Board would refuse is decided on a fresh read.
                    try { applyWorkBoardIntentV1(basis, intent, { shared: true }); } catch { continue; }
                }
                const applied = applyWorkBoardIntentV1(basis, intent, { shared });
                if (applied.status !== 'applied') throw new WorkBoardMutationErrorV1('board_not_found');
                const next = applied.boards.boards[0] ?? null;
                check(signal);
                if (!artifact) {
                    if (!next) throw new WorkBoardMutationErrorV1('board_not_found');
                    const created = await transport.create({ ...materializeWorkBoardArtifactV1(next), savedBy, signal });
                    check(signal);
                    // Document-returning transports already carry the acknowledged CAS winner, including
                    // idempotent creates. Id-only transports still obtain that winner through their read.
                    const acknowledged = created && typeof created === 'object' && 'header' in created ? readWorkBoardArtifactV1(created) : await readBoard(id, signal);
                    if (created && typeof created === 'object' && 'header' in created) options.onBoard?.(id, acknowledged, created.revision, boardAccess(created));
                    if (!acknowledged) throw new WorkBoardMutationErrorV1('invalid_board_record');
                    return { v: 1, boards: [acknowledged] };
                }
                const result = next
                    ? await transport.update({ artifactId: id, expectedRevision: artifact.revision,
                        header: { ...artifact.header, ...buildWorkBoardArtifactHeaderV1(next) }, body: JSON.stringify(next), savedBy, signal })
                    : await transport.delete(id, { expectedRevision: artifact.revision, signal });
                check(signal);
                if (result.ok) {
                    if (next && result.revision) hold({ ...artifact, header: { ...artifact.header, ...buildWorkBoardArtifactHeaderV1(next) },
                        body: JSON.stringify(next), revision: result.revision });
                    else options.held?.delete(id);
                    options.onBoard?.(id, next, result.revision, boardAccess(artifact));
                    return applied.boards;
                }
                if (result.errorCode !== 'version_mismatch') {
                    if (result.errorCode === 'not_found') throw new WorkBoardMutationErrorV1('board_not_found');
                    throw Object.assign(new Error(result.error), { code: result.errorCode });
                }
                // Re-read only this Board; unrelated Board documents never participate in its CAS.
            }
        },
    };
}
