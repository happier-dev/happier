import { entityDragScopesEqualV1, type EntityDragItemV1, type EntityDragScopeV1, type EntityDropAdmissionV1, type EntityDropEffectV1, type EntityDropPreviewV1 } from '@happier-dev/protocol/plugins/ui';
import type { SessionCompanionPresentationItemRefV1 } from '@happier-dev/protocol/sessions';
import type { SessionBoardSnapshot } from '@/sync/domains/session/board';
import type { SessionBoardController, SessionBoardMutationBlockedReason } from './useSessionBoardController';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { sessionCompanionItemKey } from '../companion/state/sessionCompanionPreference';
import { t } from '@/text';
import { ENTITY_DROP_UNCHANGED_CODES } from '@/components/ui/treeDragDrop/entityDropNoChange';
import { widgetEntitySourceRef } from '@/sync/ops/actions/widgetEntityMovement';
import type { WidgetInstanceRefV1 } from '@happier-dev/protocol/widgets';
import { widgetLayoutEntityDropDestinationKey } from '@/components/ui/treeDragDrop/widgetLayoutEntityDrop';

// Keep the index decided by the admission owner beside the exact effect that it describes.
const destinationKeys = new WeakMap<EntityDropEffectV1, string>();
function atDestination(admission: Extract<EntityDropAdmissionV1, { status: 'allowed' }>, key: readonly unknown[]): EntityDropAdmissionV1 {
    destinationKeys.set(admission.effect, JSON.stringify(key));
    return admission;
}
export function sessionSurfaceEntityDropDestinationKey(admission: Extract<EntityDropAdmissionV1, { status: 'allowed' }>): string | null {
    return admission.effect.actionId === 'widgets.item.move' ? widgetLayoutEntityDropDestinationKey(admission)
        : destinationKeys.get(admission.effect) ?? null;
}

/** Why this Board cannot take a layout change right now: the controller's own reason, or a change of its own still being saved. */
export type SessionBoardMoveBlockedReason = SessionBoardMutationBlockedReason | 'busy';
type Context = Readonly<{ item: EntityDragItemV1; scope: EntityDragScopeV1; address: SessionAddress; board: SessionBoardSnapshot | null; preview: EntityDropPreviewV1; widgetSourceRef?: WidgetInstanceRefV1 | null;
    /** `null` when the Board can take a layout change. A blocked Board still answers a carry, with the reason. */
    blocked?: SessionBoardMoveBlockedReason | null;
    /** The anchor leaves room in its row, so the item lands beside it rather than above or below. */
    beside?: boolean }>;
export function moveBlockedReason(controller: Pick<SessionBoardController, 'mutationsBlockedReason' | 'supports'>): SessionBoardMoveBlockedReason | null {
    return controller.mutationsBlockedReason ?? (controller.supports('item.moveAnchored') ? null : 'busy');
}
const BLOCKED_MESSAGES = {
    offline: () => t('sessionBoard.mutation.offline'),
    no_capability: () => t('entityDragDrop.surface.readOnly'),
    no_producer: () => t('sessionBoard.mutation.unavailable'),
    approval_pending: () => t('sessionBoard.mutation.approvalRequired'),
    busy: () => t('entityDragDrop.surface.widgetLayoutChanged'),
} as const satisfies Record<SessionBoardMoveBlockedReason, () => string>;
export function sessionSurfaceDropRefused(code: string): Extract<EntityDropAdmissionV1, { status: 'refused' }> {
    const message = ENTITY_DROP_UNCHANGED_CODES.has(code) ? t('entityDragDrop.reasons.noChange')
        : code === 'scope-mismatch' ? t('entityDragDrop.surface.scopeMismatch')
        : code === 'widget-placement-unavailable' || code === 'unsupported-kind' ? t('entityDragDrop.surface.widgetMoveUnavailable')
        : code === 'board-read-only' ? t('entityDragDrop.surface.readOnly')
        : t('entityDragDrop.reasons.gone');
    return { status: 'refused', reason: { code, message } };
}
function exactSession(input: Context): boolean {
    return entityDragScopesEqualV1(input.item.scope, input.scope) && 'address' in input.item
        && input.item.address.serverId === input.address.serverId && input.item.address.sessionId === input.address.sessionId;
}
function readableBoardPlacement(input: Context, item: Extract<EntityDragItemV1, { kind: 'session-board-item' }>): boolean {
    return input.board?.reachability === 'reachable' && input.board.itemsById.get(item.itemId)?.state.kind === 'ready'
        && input.board.views.some(view => view.id === item.viewId && view.placements.some(placement => placement.itemId === item.itemId));
}

/** A drag carries identity; the existing layout Action owns placement and revision/CAS. */
export function resolveSessionBoardEntityDrop(input: Context & Readonly<{ viewId: string; anchor?: Readonly<{ side: 'before' | 'after'; itemId: string }> }>): EntityDropAdmissionV1 {
    const configuredRef = widgetEntitySourceRef(input.item);
    if (configuredRef && (input.item.kind !== 'session-board-item' || input.item.address.sessionId !== input.address.sessionId && input.widgetSourceRef)) {
        if (!entityDragScopesEqualV1(input.item.scope, input.scope)) return sessionSurfaceDropRefused('scope-mismatch');
        const target = input.board?.views.find(view => view.id === input.viewId && !view.synthetic);
        if (!target || input.board?.reachability !== 'reachable') return sessionSurfaceDropRefused('target-gone');
        if (!input.board.canEdit) return sessionSurfaceDropRefused('board-read-only');
        const index = input.anchor ? target.placements.findIndex(placement => placement.itemId === input.anchor!.itemId) : target.placements.length;
        if (index < 0) return sessionSurfaceDropRefused('anchor-gone');
        return { status: 'allowed', effect: { actionId: 'widgets.item.move', preview: { ...input.preview, glyph: 'move' }, input: { ref: configuredRef,
            to: { surface: { ...input.scope, owner: { kind: 'sessionBoard', sessionId: input.address.sessionId } }, tabId: target.id,
                index: index + (input.anchor?.side === 'after' ? 1 : 0) } } } };
    }
    if (!exactSession(input)) return sessionSurfaceDropRefused('scope-mismatch');
    const { item, board, anchor } = input;
    // Moving a placement is a layout change of the shared Board; it waits on the Board's own writability
    // (reachable, editable, nothing else saving), never on whether the card's plugin content can run here.
    if (input.blocked) return { status: 'refused', reason: { code: `board-${input.blocked}`, message: BLOCKED_MESSAGES[input.blocked]() } };
    if (item.kind !== 'session-board-item' || !readableBoardPlacement(input, item)) return sessionSurfaceDropRefused('board-unavailable');
    if (!board?.canEdit) return sessionSurfaceDropRefused('board-read-only');
    const source = board.views.find(view => view.id === item.viewId);
    const target = board.views.find(view => view.id === input.viewId);
    if (!source || !target || source.synthetic || target.synthetic) return sessionSurfaceDropRefused('target-gone');
    if (source.id !== target.id && target.placements.some(p => p.itemId === item.itemId)) return sessionSurfaceDropRefused('already-placed');
    const ids = target.placements.map(p => p.itemId);
    if (anchor?.itemId === item.itemId) return sessionSurfaceDropRefused('same-position');
    if (anchor && !ids.includes(anchor.itemId)) return sessionSurfaceDropRefused('anchor-gone');
    const without = ids.filter(id => id !== item.itemId);
    const index = anchor ? without.indexOf(anchor.itemId) + (anchor.side === 'after' ? 1 : 0) : without.length;
    if (source.id === target.id && ids.indexOf(item.itemId) === index) return sessionSurfaceDropRefused('same-position');
    // A move within this Board changes only its shared layout. The current Board
    // projection already proves the item and editor rights; configured widgets
    // use this same owner rather than waiting on cross-surface transfer admission.
    return atDestination({ status: 'allowed', effect: { actionId: 'session.board.layout.update', preview: { ...input.preview, glyph: anchor && !input.beside ? anchor.side === 'before' ? 'above' : 'below' : 'move' }, input: {
        sessionId: input.address.sessionId, expectedLayoutRevision: board.layoutRevision,
        operation: { op: 'item.move', itemId: item.itemId, fromTabId: source.id, toTabId: target.id,
            ...(anchor ? { anchor: { side: anchor.side, itemId: anchor.itemId } } : {}) },
    } } }, ['session-board-position', input.scope, input.address.sessionId, target.id, index]);
}

type CompanionDropAnchor = Readonly<{ side: 'before' | 'after'; itemKey: string }>;

function companionDropIndex(items: readonly SessionCompanionPresentationItemRefV1[], anchor: CompanionDropAnchor | undefined): number {
    if (!anchor) return items.length;
    const index = items.findIndex(ref => sessionCompanionItemKey(ref) === anchor.itemKey);
    return index < 0 || anchor.side === 'before' ? index : index + 1;
}

/** Ordinary Keep beside chat copies a reference; configured copies delegate movement to the widget Action. */
export function resolveSessionCompanionEntityDrop(input: Context & Readonly<{ items: readonly SessionCompanionPresentationItemRefV1[]; ready: boolean; anchor?: CompanionDropAnchor }>): EntityDropAdmissionV1 {
    const configuredRef = widgetEntitySourceRef(input.item);
    if (configuredRef && (input.item.kind === 'widget-area-instance' || input.item.kind === 'home-section' || input.item.kind === 'work-board-widget' || input.item.kind === 'companion-item' && input.item.address.sessionId !== input.address.sessionId
        || input.item.kind === 'session-board-item' && input.item.address.sessionId !== input.address.sessionId && input.widgetSourceRef)) {
        if (!entityDragScopesEqualV1(input.item.scope, input.scope)) return sessionSurfaceDropRefused('scope-mismatch');
        if (!input.ready) return sessionSurfaceDropRefused('companion-unavailable');
        const index = companionDropIndex(input.items, input.anchor);
        if (index < 0) return sessionSurfaceDropRefused('anchor-gone');
        return { status: 'allowed', effect: { actionId: 'widgets.item.move', preview: { ...input.preview, glyph: 'move' }, input: { ref: configuredRef,
            to: { surface: { ...input.scope, owner: { kind: 'companion', sessionId: input.address.sessionId } }, index } } } };
    }
    if (!exactSession(input)) return sessionSurfaceDropRefused('scope-mismatch');
    if (!input.ready) return sessionSurfaceDropRefused('companion-unavailable');
    const { item, items, anchor } = input;
    if (item.kind === 'session-board-item') {
        if (!readableBoardPlacement(input, item)) return sessionSurfaceDropRefused('source-gone');
        const state = input.board?.itemsById.get(item.itemId)?.state;
        if (state?.kind === 'ready' && state.item.source.kind === 'widget') {
            if (!input.board?.canEdit) return sessionSurfaceDropRefused('board-read-only');
            const index = companionDropIndex(items, anchor);
            if (index < 0) return sessionSurfaceDropRefused('anchor-gone');
            return { status: 'allowed', effect: { actionId: 'widgets.item.move', preview: { ...input.preview, glyph: 'move' }, input: {
                ref: { surface: { ...input.scope, owner: { kind: 'sessionBoard', sessionId: input.address.sessionId } }, instanceId: state.item.source.instance.id },
                to: { surface: { ...input.scope, owner: { kind: 'companion', sessionId: input.address.sessionId } }, index },
            } } };
        }
        if (items.some(ref => ref.kind === 'widget' && ref.widgetId === item.itemId)) return sessionSurfaceDropRefused('already-kept');
        const index = companionDropIndex(items, anchor);
        if (index < 0) return sessionSurfaceDropRefused('anchor-gone');
        return atDestination({ status: 'allowed', effect: { actionId: 'session.presentation.apply', preview: { ...input.preview, glyph: 'copy' },
            input: { intent: { kind: 'companion.item.add', item: { kind: 'widget', widgetId: item.itemId }, index } } } },
            ['companion-position', input.scope, input.address.sessionId, index]);
    }
    if (item.kind !== 'companion-item') return sessionSurfaceDropRefused('unsupported-kind');
    const key = sessionCompanionItemKey(item.item);
    const current = items.findIndex(ref => sessionCompanionItemKey(ref) === key);
    if (current < 0) return sessionSurfaceDropRefused('source-gone');
    const without = items.filter(ref => sessionCompanionItemKey(ref) !== key);
    const toIndex = companionDropIndex(without, anchor);
    if (toIndex < 0) return sessionSurfaceDropRefused('anchor-gone');
    if (toIndex === current) return sessionSurfaceDropRefused('same-position');
    if (item.item.kind === 'instance') {
        const surface = { ...input.scope, owner: { kind: 'companion' as const, sessionId: input.address.sessionId } };
        return { status: 'allowed', effect: { actionId: 'widgets.item.move', preview: { ...input.preview, glyph: 'move' },
            input: { ref: { surface, instanceId: item.item.instance.id }, to: { surface, index: toIndex } } } };
    }
    return atDestination({ status: 'allowed', effect: { actionId: 'session.presentation.apply', preview: { ...input.preview, glyph: 'move' },
        input: { intent: { kind: 'companion.item.move', item: items[current]!, toIndex } } } },
        ['companion-position', input.scope, input.address.sessionId, toIndex]);
}
