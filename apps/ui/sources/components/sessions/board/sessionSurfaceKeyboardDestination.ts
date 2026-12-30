import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { EntityDropDestination } from '@/components/ui/treeDragDrop';
import { resolveSessionBoardKeyboardAnchor, type SessionBoardAnchoredMove } from './sessionBoardMoveStrategy';

export function resolveSessionSurfaceKeyboardRoute(input: Readonly<{
    intent: 'previous' | 'next' | 'in' | 'out';
    selected: EntityDropDestination | null;
    destinations: readonly EntityDropDestination[];
    sourceTargetId: string;
    viewTargetId?: string;
    resolveLocal?: (intent: 'previous' | 'next' | 'in' | 'out', selected: EntityDropDestination | null, destinations: readonly EntityDropDestination[]) => EntityDropDestination | null;
}>): EntityDropDestination | null {
    const { destinations, selected, intent } = input;
    const group = (destination: EntityDropDestination) => destination.group ?? destination.targetId;
    const localAnchor = input.resolveLocal?.('next', null, destinations) ?? input.resolveLocal?.('previous', null, destinations)
        ?? destinations.find(destination => destination.targetId === input.sourceTargetId);
    const origin = localAnchor ?? destinations[0];
    const activeGroup = selected ? group(selected) : origin ? group(origin) : null;
    if (intent === 'in' || intent === 'out') {
        // The Board's strip and per-card anchors share a keyboard group even though
        // the chooser presents them under separate headings.
        const viewTargetId = input.viewTargetId;
        const localTarget = localAnchor ?? destinations.find(destination => destination.targetId === viewTargetId);
        const localGroup = localTarget ? group(localTarget) : null;
        const stagingGroup = (destination: EntityDropDestination) =>
            localGroup !== null && destination.targetId === viewTargetId ? localGroup : group(destination);
        const currentGroup = viewTargetId === undefined ? activeGroup : selected ? stagingGroup(selected) : localGroup;
        if (viewTargetId !== undefined && (!selected || currentGroup === localGroup)) {
            const local = input.resolveLocal?.(intent, selected, destinations);
            if (local) return local;
        }
        const groups = [...new Set(destinations.map(stagingGroup))];
        const nextGroup = groups[groups.indexOf(currentGroup ?? '') + (intent === 'in' ? 1 : -1)];
        const candidates = destinations.filter(destination => stagingGroup(destination) === nextGroup);
        return candidates.find(destination => destination.admission.status === 'allowed') ?? candidates[0] ?? null;
    }
    if (input.resolveLocal && (!selected || origin && activeGroup === group(origin))) return input.resolveLocal(intent, selected, destinations);
    const candidates = destinations.filter(destination => group(destination) === activeGroup);
    const index = selected ? candidates.findIndex(candidate => candidate.targetId === selected.targetId && sameStrictJsonValue(candidate.destination, selected.destination, { omitUndefinedObjectMembers: true })) : -1;
    return candidates[index + (intent === 'previous' ? -1 : 1)] ?? null;
}

export function resolveSessionSurfaceKeyboardDestination(input: Readonly<{
    itemKey: string;
    orderedKeys: readonly string[];
    selected: EntityDropDestination | null;
    destinations: readonly EntityDropDestination[];
    direction: 'previous' | 'next';
    readAnchor(destination: EntityDropDestination): SessionBoardAnchoredMove | null;
}>): EntityDropDestination | null {
    const originalIndex = input.orderedKeys.indexOf(input.itemKey);
    if (originalIndex < 0) return null;
    const without = input.orderedKeys.filter(key => key !== input.itemKey);
    const selectedAnchor = input.selected ? input.readAnchor(input.selected) : null;
    const anchorIndex = selectedAnchor ? without.indexOf(selectedAnchor.itemId) : -1;
    const currentIndex = anchorIndex < 0 ? originalIndex : anchorIndex + (selectedAnchor?.side === 'after' ? 1 : 0);
    const desiredIndex = Math.max(0, Math.min(input.orderedKeys.length - 1, currentIndex + (input.direction === 'previous' ? -1 : 1)));
    const anchor = resolveSessionBoardKeyboardAnchor({ draggedId: input.itemKey, orderedIds: input.orderedKeys, targetPosition: desiredIndex + 1 });
    if (!anchor) return null;
    return input.destinations.find(destination => {
        const candidate = input.readAnchor(destination);
        return candidate?.itemId === anchor.itemId && candidate.side === anchor.side;
    }) ?? null;
}
