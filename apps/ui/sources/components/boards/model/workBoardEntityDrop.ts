import { BoardItemRefV1Schema, WorkBoardPositionV1Schema, buildWorkBoardItemKeyV1, buildWorkBoardWidgetKeyV1, resolveWorkBoardItemOrderV1, type BoardItemRefV1, type WorkBoardV1, type WorkBoardsV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { WorkBoardActionInputSchemasV1 } from '@happier-dev/protocol/boards/actionsV1';
import { WorkBoardMutationErrorV1, type WorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { WidgetInstanceRefV1, WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { resolveWorkBoardWidgetPlacementV1 } from '@happier-dev/protocol/widgets';
import { entityDragScopesEqualV1, type EntityDragItemV1, type EntityDragScopeV1, type EntityDropAdmissionV1 } from '@happier-dev/protocol/plugins/ui';
import { t } from '@/text';
import { resolveBoardPruneMembership, type BoardMembership } from './boardMembership';
import { BOARD_CANVAS_METRICS, resolveBoardCardDrop, type BoardCanvasPoint, type BoardCanvasRect } from './boardCanvasGeometry';
import type { WorkBoardSaveQueue } from './workBoardSaveQueue';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { widgetEntitySourceRef } from '@/sync/ops/actions/widgetEntityMovement';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';

export type WorkBoardEntityContext = Readonly<{
    scope: EntityDragScopeV1;
    board: WorkBoardV1;
    membership: BoardMembership;
    isHomeMounted: (serverId: string) => boolean;
    /** Visit-local rectangles; only their XY coordinates may enter persisted layout. */
    measuredPositions?: ReadonlyMap<string, BoardCanvasRect>;
}>;

const refused = (code: string, message: string): EntityDropAdmissionV1 => ({ status: 'refused', reason: { code, message } });

export class WorkBoardUiAdmissionError extends Error {
    constructor(readonly code: string) { super(code); this.name = 'WorkBoardUiAdmissionError'; }
}

type CachedBoardStaticIndex = Readonly<{
    picked: WorkBoardV1['source']['picked'];
    pickedLength: number;
    pickedKeys: ReadonlySet<string>;
    widgets: WorkBoardV1['widgets'];
    widgetsLength: number;
    widgetKeys: readonly string[];
    byMembership: WeakMap<BoardMembership, CachedBoardMembershipIndex>;
}>;

type CachedBoardMembershipIndex = Readonly<{
    members: BoardMembership['members'];
    membersLength: number;
    memberKeys: ReadonlySet<string>;
    canvasKeys: readonly string[];
    canvasKeySet: ReadonlySet<string>;
}>;

const boardStaticIndexCache = new WeakMap<WorkBoardV1, CachedBoardStaticIndex>();

function getBoardStaticIndex(board: WorkBoardV1): CachedBoardStaticIndex {
    const picked = board.source.picked;
    const widgets = board.widgets;
    const widgetsLength = widgets?.length ?? 0;
    const cached = boardStaticIndexCache.get(board);
    if (
        cached
        && cached.picked === picked
        && cached.pickedLength === picked.length
        && cached.widgets === widgets
        && cached.widgetsLength === widgetsLength
    ) {
        return cached;
    }
    const pickedKeys = new Set<string>();
    for (let i = 0; i < picked.length; i += 1) {
        pickedKeys.add(buildWorkBoardItemKeyV1(picked[i]!));
    }
    const widgetKeys: string[] = new Array(widgetsLength);
    if (widgets) {
        for (let i = 0; i < widgets.length; i += 1) {
            widgetKeys[i] = buildWorkBoardWidgetKeyV1(widgets[i]!.ref);
        }
    }
    const next: CachedBoardStaticIndex = {
        picked,
        pickedLength: picked.length,
        pickedKeys,
        widgets,
        widgetsLength,
        widgetKeys: Object.freeze(widgetKeys),
        byMembership: new WeakMap(),
    };
    boardStaticIndexCache.set(board, next);
    return next;
}

function getBoardMembershipIndex(context: WorkBoardEntityContext): Readonly<{
    staticIndex: CachedBoardStaticIndex;
    membershipIndex: CachedBoardMembershipIndex;
}> {
    const staticIndex = getBoardStaticIndex(context.board);
    const members = context.membership.members;
    const cached = staticIndex.byMembership.get(context.membership);
    if (cached && cached.members === members && cached.membersLength === members.length) {
        return { staticIndex, membershipIndex: cached };
    }
    const memberKeys = new Set<string>();
    const widgetKeys = staticIndex.widgetKeys;
    const canvasKeys: string[] = new Array(members.length + widgetKeys.length);
    const canvasKeySet = new Set<string>();
    for (let i = 0; i < members.length; i += 1) {
        const key = members[i]!.key;
        memberKeys.add(key);
        canvasKeys[i] = key;
        canvasKeySet.add(key);
    }
    for (let i = 0; i < widgetKeys.length; i += 1) {
        const key = widgetKeys[i]!;
        canvasKeys[members.length + i] = key;
        canvasKeySet.add(key);
    }
    const membershipIndex: CachedBoardMembershipIndex = {
        members,
        membersLength: members.length,
        memberKeys,
        canvasKeys: Object.freeze(canvasKeys),
        canvasKeySet,
    };
    staticIndex.byMembership.set(context.membership, membershipIndex);
    return { staticIndex, membershipIndex };
}

/** Strict fast-path for `{ x: finite number, y: finite number }` matching `WorkBoardPositionV1Schema` (z.strictObject). */
function readWorkBoardPosition(value: unknown): BoardCanvasPoint | null {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (
            typeof record.x === 'number' && Number.isFinite(record.x)
            && typeof record.y === 'number' && Number.isFinite(record.y)
            && Object.prototype.hasOwnProperty.call(record, 'x')
            && Object.prototype.hasOwnProperty.call(record, 'y')
        ) {
            let keyCount = 0;
            for (const key in record) {
                if (Object.prototype.hasOwnProperty.call(record, key)) {
                    keyCount += 1;
                    if (keyCount > 2) break;
                }
            }
            if (keyCount === 2) return { x: record.x, y: record.y };
        }
    }
    const parsed = WorkBoardPositionV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** Menu and external carries admit only the Board reference owner's actual kinds. */
export function resolveWorkBoardAdd(ref: unknown, context: WorkBoardEntityContext): EntityDropAdmissionV1 {
    const parsed = BoardItemRefV1Schema.safeParse(ref);
    if (!parsed.success) return refused('board-kind-unsupported', t('entityDragDrop.reasons.generic'));
    const key = buildWorkBoardItemKeyV1(parsed.data);
    const { staticIndex, membershipIndex } = getBoardMembershipIndex(context);
    if (staticIndex.pickedKeys.has(key) || membershipIndex.memberKeys.has(key)) {
        return refused('board-already-here', t('boards.add.onBoard'));
    }
    return { status: 'allowed', effect: { actionId: 'boards.apply',
        input: { intent: { kind: 'add_items', boardId: context.board.id, refs: [parsed.data] } },
        preview: { glyph: 'board', verb: t('boards.header.add'), target: context.board.name } } };
}

/** Current domain admission, shared by pointer, staged keyboard and chooser. */
export function resolveWorkBoardEntityDrop(input: Readonly<{
    item: EntityDragItemV1;
    context: WorkBoardEntityContext;
    destination: unknown;
    canvasAvailable: boolean;
    snap?: boolean;
}>): EntityDropAdmissionV1 {
    const { item, context } = input;
    if (!entityDragScopesEqualV1(item.scope, context.scope)) return refused('board-scope-mismatch', t('entityDragDrop.surface.scopeMismatch'));
    const configuredRef = widgetEntitySourceRef(item);
    if (configuredRef && (item.kind !== 'work-board-widget' || item.boardId !== context.board.id)) {
        return { status: 'allowed', effect: { actionId: 'widgets.item.move', input: { ref: configuredRef,
            to: { surface: workBoardWidgetSurface(context.scope, context.board.id), index: resolveWorkBoardItemOrderV1(context.board).length } },
            preview: { glyph: 'move', verb: t('entityDragDrop.organize.title'), target: context.board.name } } };
    }
    if (item.kind === 'session') {
        return resolveWorkBoardAdd({ kind: 'session', qualifiedId: { serverId: item.address.serverId, id: item.address.sessionId } }, context);
    }
    if (item.kind === 'workflow') {
        return resolveWorkBoardAdd({ kind: 'workflow', qualifiedId: { serverId: item.scope.serverId, id: item.workflowId } }, context);
    }
    if (item.kind === 'destination') {
        const destinationRef = readBoardItemRefFromDestination(item.href, context.scope);
        if (destinationRef === 'scope-mismatch') return refused('board-scope-mismatch', t('entityDragDrop.surface.scopeMismatch'));
        if (destinationRef) return resolveWorkBoardAdd(destinationRef, context);
        return refused('board-kind-unsupported', t('entityDragDrop.reasons.generic'));
    }
    if (item.kind !== 'work-board-item' && item.kind !== 'work-board-widget') return refused('board-kind-unsupported', t('entityDragDrop.reasons.generic'));
    // Live-work references copy membership; configured copies above delegate to the widget owner.
    if (item.kind === 'work-board-item' && item.boardId !== context.board.id) return resolveWorkBoardAdd(item.item, context);
    if (!input.canvasAvailable || context.board.mode !== 'canvas') return refused('board-canvas-unavailable', t('entityDragDrop.reasons.generic'));
    const key = workBoardCanvasKey(item, context.board);
    if (!key) return refused('board-item-gone', t('entityDragDrop.reasons.gone'));
    const { membershipIndex } = getBoardMembershipIndex(context);
    if (!membershipIndex.canvasKeySet.has(key)) return refused('board-item-gone', t('entityDragDrop.reasons.gone'));
    const keys = membershipIndex.canvasKeys;
    const point = readWorkBoardPosition(input.destination);
    if (!point) return refused('board-position-unavailable', t('entityDragDrop.keyboard.choose'));
    const measuredMember = context.measuredPositions?.get(key);
    const positionsByItemRef = context.board.positionsByItemRef;
    const measuredPositions = context.measuredPositions;
    const occupied: Array<BoardCanvasRect & Readonly<{ key: string }>> = [];
    const unplacedEntries: Array<readonly [string, BoardCanvasRect]> = [];
    if (measuredPositions) {
        for (let i = 0; i < keys.length; i += 1) {
            const memberKey = keys[i]!;
            const measured = measuredPositions.get(memberKey);
            if (!measured) continue;
            const saved = positionsByItemRef[memberKey];
            if (saved) {
                occupied.push({ key: memberKey, x: saved.x, y: saved.y, width: measured.width, height: measured.height });
            } else {
                occupied.push({ key: memberKey, x: measured.x, y: measured.y, width: measured.width, height: measured.height });
                unplacedEntries.push([memberKey, measured]);
            }
        }
    }
    const destination = resolveBoardCardDrop({ origin: point, translation: { x: 0, y: 0 }, snap: input.snap === true,
        footprint: measuredMember ? { key, width: measuredMember.width, height: measuredMember.height } : undefined, occupied });
    const current = positionsByItemRef[key] ?? measuredMember;
    if (current?.x === destination.x && current.y === destination.y) return refused('board-no-change', t('entityDragDrop.reasons.noChange'));
    const positions: Record<string, BoardCanvasPoint> = {};
    // Freeze only current unplaced cards, work and widget alike. Saved positions and unrelated concurrent edits stay with the owner.
    for (let i = 0; i < unplacedEntries.length; i += 1) {
        const [memberKey, measured] = unplacedEntries[i]!;
        positions[memberKey] = { x: measured.x, y: measured.y };
    }
    positions[key] = destination;
    return { status: 'allowed', effect: { actionId: 'boards.apply',
        input: { intent: { kind: 'set_positions', boardId: context.board.id, positionsByItemRef: positions } },
        preview: { glyph: 'move', verb: t('entityDragDrop.organize.title'), target: context.board.name,
            consequence: t('boards.card.moved', { x: Math.round(destination.x / BOARD_CANVAS_METRICS.gridStepPx), y: Math.round(destination.y / BOARD_CANVAS_METRICS.gridStepPx) }) } } };
}

/** Every card the Canvas lays out: live work members, then the Board's configured widgets. */
export function readWorkBoardCanvasKeys(context: WorkBoardEntityContext): readonly string[] {
    return getBoardMembershipIndex(context).membershipIndex.canvasKeys;
}

/** The Canvas key a same-Board carry moves: a work card's ref key, or a widget placement's qualified key. */
export function workBoardCanvasKey(item: EntityDragItemV1, board: WorkBoardV1): string | null {
    if (item.kind === 'work-board-item') return buildWorkBoardItemKeyV1(item.item);
    if (item.kind === 'work-board-widget' && item.boardId === board.id) {
        const placement = resolveWorkBoardWidgetPlacementV1(board, workBoardWidgetSurface(item.scope, item.boardId), item.instanceId);
        return placement ? buildWorkBoardWidgetKeyV1(placement.ref) : null;
    }
    return null;
}

/** The qualified surface a WorkBoard's widgets belong to: the Board in its Account scope. */
export function workBoardWidgetSurface(scope: EntityDragScopeV1, boardId: string): WidgetSurfaceRefV1 {
    return { serverId: scope.serverId, accountId: scope.accountId, owner: { kind: 'workBoard', boardId } };
}

/** A WorkBoard widget placement's qualified instance ref. */
export function workBoardWidgetRef(scope: EntityDragScopeV1, boardId: string, instanceId: string): WidgetInstanceRefV1 {
    return { surface: workBoardWidgetSurface(scope, boardId), instanceId };
}

/** Bound present-user Action port: policy stays in the executor; replay/CAS/retry stay in the Account queue. */
export function createWorkBoardUiActionPort(
    getContext: (boardId?: string) => WorkBoardEntityContext | null,
    queue: WorkBoardSaveQueue,
    readBoardAccess: WorkBoardArtifactPortV1['readBoardAccess'],
    getBoards?: () => WorkBoardsV1 | null,
): NonNullable<ActionExecutorDeps['workBoardArtifacts']> {
    return {
        readBoardAccess,
        read: async () => {
            if (getBoards) { const boards = getBoards(); if (!boards) throw new WorkBoardMutationErrorV1('board_scope_retired'); return boards; }
            const context = getContext(); if (!context) throw new WorkBoardMutationErrorV1('board_scope_retired'); return { v: 1, boards: [context.board] };
        },
        apply: async (intent, signal) => {
            signal?.throwIfAborted();
            if (getBoards && !getBoards()) throw new WorkBoardMutationErrorV1('board_scope_retired');
            const parsed = WorkBoardActionInputSchemasV1['boards.apply'].parse({ intent });
            const context = getContext(parsed.intent.kind === 'create' ? parsed.intent.board.id : parsed.intent.boardId);
            if (!getBoards) {
                if (!context) throw new WorkBoardMutationErrorV1('board_scope_retired');
                if (parsed.intent.kind === 'create' || parsed.intent.boardId !== context.board.id) throw new WorkBoardMutationErrorV1('board_not_found');
            }
            if (parsed.intent.kind === 'set_positions' && !context) throw new WorkBoardUiAdmissionError('board_context_unavailable');
            if (context && parsed.intent.kind === 'set_positions') {
                const keys = new Set([...context.membership.members.map(member => member.key),
                    ...(context.board.widgets ?? []).map(item => buildWorkBoardWidgetKeyV1(item.ref))]);
                if (Object.keys(parsed.intent.positionsByItemRef).some(key => !keys.has(key))) throw new WorkBoardUiAdmissionError('board-item-gone');
            }
            const currentIntent = context && (parsed.intent.kind === 'set_positions' || parsed.intent.kind === 'remove_item')
                ? { ...parsed.intent, membership: resolveBoardPruneMembership(context.board, context.membership, context.isHomeMounted) } : parsed.intent;
            const outcome = await queue.dispatch(currentIntent);
            if (outcome.status === 'applied') return outcome.boards;
            if (outcome.status === 'refused') throw new WorkBoardUiAdmissionError(outcome.code);
            // Queue recovery owns the uncertain write; carry its disposition across the Action boundary.
            throw Object.assign(new Error(outcome.code), { code: 'outcome_unknown' });
        },
    };
}

export function workBoardDragItem(scope: EntityDragScopeV1, boardId: string, item: BoardItemRefV1): EntityDragItemV1 {
    return { kind: 'work-board-item', scope, boardId, item };
}

function readBoardItemRefFromDestination(
    href: string,
    scope: EntityDragScopeV1,
): BoardItemRefV1 | 'scope-mismatch' | null {
    const route = matchWorkspaceDestinationRoute(href);
    if (!route) return null;
    let serverId: string | null = null;
    try {
        serverId = new URL(href, 'https://happier.invalid').searchParams.get('serverId');
    } catch {
        return null;
    }
    const matchesKind = (
        (route.routeKey === 'session/[id]' && Boolean(route.params.id))
        || (route.routeKey === 'workflows/[id]' && Boolean(route.params.id))
        || (route.routeKey === 'workflows/runs/[runId]' && Boolean(route.params.runId))
        || ((route.routeKey === 'machines/[id]' || route.routeKey === 'settings/machines/[id]') && Boolean(route.params.id))
    );
    if (!matchesKind) return null;
    if (serverId !== null && !areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) {
        return 'scope-mismatch';
    }
    if (route.routeKey === 'session/[id]' && route.params.id) {
        return { kind: 'session', qualifiedId: { serverId: scope.serverId, id: route.params.id } };
    }
    if (route.routeKey === 'workflows/[id]' && route.params.id) {
        return { kind: 'workflow', qualifiedId: { serverId: scope.serverId, id: route.params.id } };
    }
    if (route.routeKey === 'workflows/runs/[runId]' && route.params.runId) {
        return { kind: 'workflow_run', qualifiedId: { serverId: scope.serverId, id: route.params.runId } };
    }
    if ((route.routeKey === 'machines/[id]' || route.routeKey === 'settings/machines/[id]') && route.params.id) {
        return { kind: 'machine', qualifiedId: { serverId: scope.serverId, id: route.params.id } };
    }
    return null;
}

/** Underlying canonical entity for a same-Home Board work card when dropped onto Split Canvas, Composer, or Side Chat. */
export function workBoardEnclosingEntityItem(scope: EntityDragScopeV1, ref: BoardItemRefV1): EntityDragItemV1 | null {
    if (!areServerProfileIdentifiersEquivalent(ref.qualifiedId.serverId, scope.serverId)) return null;
    if (ref.kind === 'session') {
        return { kind: 'session', scope, address: { serverId: scope.serverId, sessionId: ref.qualifiedId.id } };
    }
    if (ref.kind === 'workflow') {
        return { kind: 'workflow', scope, workflowId: ref.qualifiedId.id };
    }
    if (ref.kind === 'workflow_run') {
        return { kind: 'destination', scope, href: createWorkflowRunRoute(ref.qualifiedId.id, scope.serverId) };
    }
    if (ref.kind === 'machine') {
        return { kind: 'destination', scope, href: machinePageHref({ door: 'rail', target: { machineId: ref.qualifiedId.id, serverId: scope.serverId } }) };
    }
    return null;
}

export function workBoardWidgetDragItem(scope: EntityDragScopeV1, boardId: string, instanceId: string): EntityDragItemV1 {
    return { kind: 'work-board-widget', scope, boardId, instanceId };
}
