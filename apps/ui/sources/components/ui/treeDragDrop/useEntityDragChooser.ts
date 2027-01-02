import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EntityDragCarry, EntityDragDropRuntime, EntityDropDestination, EntityDropDestinationQuery } from './entityDragDropTypes';
import { useEntityDragDestinations, useEntityDragSourceState } from './entityDragDropHooks';
import { t } from '@/text';

const COMPOSER_MENTIONABLE_ENTITY_KINDS: ReadonlySet<string> = new Set([
    'session',
    'repository-file',
    'workflow',
    'work-board-widget',
    'widget-area-instance',
    'artifact',
    'destination',
    'plugin',
]);

export function isComposerEntityDropDestination(destination: EntityDropDestination): boolean {
    return destination.admission.status === 'allowed'
        ? destination.admission.effect.actionId === 'composer.transaction.apply'
        : destination.label === t('entityDragDrop.composer.mentionInComposer');
}

/** A composer that can only say "unavailable": nothing a person could change there makes it take this. */
export function isMuteComposerDestination({ admission }: EntityDropDestination): boolean {
    return admission.status === 'refused'
        && (admission.reason.code === 'referenceUnavailable' || admission.reason.code === 'composerUnavailable');
}

const EMPTY_OPTIONS: readonly EntityDropDestination[] = Object.freeze([]);

/** Keep one staged carry through async admission and selection; dismiss never dispatches it. */
export function useEntityDragChooser(runtime: EntityDragDropRuntime, sourceId: string, onApplied?: () => void, query?: EntityDropDestinationQuery) {
    const [open, setOpen] = useState(false);
    const state = useEntityDragSourceState(runtime, sourceId);
    const currentDestinations = useEntityDragDestinations(runtime, sourceId, open && state.phase === 'carrying', query);
    const destinations = useMemo(() => {
        if (!currentDestinations || query || !open || state.phase !== 'carrying') return currentDestinations;
        const composers = currentDestinations.filter(isComposerEntityDropDestination);
        // A person can't open a composer that refuses this from here, so one that takes it leaves the others out.
        if (composers.some(({ admission }) => admission.status === 'allowed')) {
            return composers.every(({ admission }) => admission.status === 'allowed') ? currentDestinations
                : currentDestinations.filter(entry => entry.admission.status === 'allowed' || !composers.includes(entry));
        }
        // A read-only composer or another workspace says what to change. The rest can only say "unavailable", once.
        const mute = composers.filter(isMuteComposerDestination);
        const telling = mute.length === 0 ? currentDestinations : currentDestinations.filter(entry => !mute.includes(entry));
        if (composers.length > mute.length) return telling;
        const item = runtime.getSnapshot().item;
        if (mute.length === 0 && (!item || !COMPOSER_MENTIONABLE_ENTITY_KINDS.has(item.kind))) return currentDestinations;
        return [...telling, { targetId: 'unavailable-composer', label: t('entityDragDrop.composer.mentionInComposer'),
            admission: { status: 'refused' as const, reason: { code: 'composerUnavailable', message: t('entityDragDrop.composer.unavailable') } } }];
    }, [currentDestinations, open, query, runtime, state.phase]);
    const carry = useRef<EntityDragCarry | null>(null);
    const applied = useRef(onApplied); applied.current = onApplied;
    const onOpenChange = useCallback((value: boolean) => {
        if (value) {
            const snapshot = runtime.getSnapshot();
            if (!carry.current || snapshot.sourceId !== sourceId || snapshot.phase !== 'carrying') carry.current = runtime.begin(sourceId, 'keyboard');
            setOpen(carry.current !== null);
        } else {
            setOpen(false);
            carry.current?.cancel('chooser-dismissed'); carry.current = null;
        }
    }, [runtime, sourceId]);
    useEffect(() => {
        if (open && state.phase === 'carrying' && destinations?.length === 0) onOpenChange(false);
    }, [open, state.phase, destinations, onOpenChange]);
    useEffect(() => () => { carry.current?.cancel('chooser-unmounted'); carry.current = null; }, [runtime, sourceId]);
    const select = useCallback(async (destination: EntityDropDestination | undefined) => {
        const active = carry.current;
        if (!destination || !active || destination.admission.status !== 'allowed') return null;
        carry.current = null;
        active.choose(destination.targetId, destination.destination);
        setOpen(false);
        const outcome = await active.release();
        if (outcome?.status === 'applied') applied.current?.();
        return outcome;
    }, []);
    const onMenuKeyDown = useCallback((event: Readonly<{ key?: string; shiftKey?: boolean; nativeEvent?: { key?: string; shiftKey?: boolean }; preventDefault?: () => void; stopPropagation?: () => void }>) => {
        const key = event.key ?? event.nativeEvent?.key;
        if (key !== 'ContextMenu' && !(key === 'F10' && (event.shiftKey ?? event.nativeEvent?.shiftKey))) return false;
        event.preventDefault?.(); event.stopPropagation?.();
        onOpenChange(true);
        return true;
    }, [onOpenChange]);
    return {
        open: open && state.phase === 'carrying',
        pending: state.phase === 'pending',
        destinations: destinations ?? EMPTY_OPTIONS,
        onOpenChange, select, onMenuKeyDown,
    };
}
