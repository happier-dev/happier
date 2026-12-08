import * as React from 'react';

import { useKeyboardGesture } from '@/keyboard/KeyboardShortcutProvider';
import {
    moveSessionMruEntryToFront,
    resolveSessionMruNavigation,
    resolveVisibleSessionNavigation,
    resolveVisibleSessionEdgeNavigation,
    type SessionNavigationDirection,
    type VisibleSessionNavigationEntry,
} from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { SessionListSelectionStore } from './selection/sessionListSelectionTypes';

export type SessionListJumpInput = Readonly<{
    enabled: boolean;
    activeSessionKey: string | null;
    visibleEntries: readonly VisibleSessionNavigationEntry[];
    mruOrder: readonly string[];
    visibleCursorRef: React.RefObject<string | null>;
    mruCursorRef: React.RefObject<string | null>;
    selectionStore: SessionListSelectionStore;
    navigate: (target: VisibleSessionNavigationEntry) => void;
    isIndexViewable: (index: number) => boolean;
    scrollToIndex: (index: number) => void;
}>;

type PendingJump = Readonly<{
    target: VisibleSessionNavigationEntry;
    modifier: 'Alt' | 'Control';
    initialVisibleCursor: string | null;
    initialMruCursor: string | null;
}>;

/** One held-key lifetime; ordering remains the session-navigation domain's decision. */
export function useSessionListJump(input: SessionListJumpInput): Readonly<{
    visible: (direction: SessionNavigationDirection) => void;
    mru: (direction: SessionNavigationDirection) => void;
    edge: (edge: 'first' | 'last') => void;
}> {
    const latest = React.useRef(input);
    latest.current = input;
    const held = React.useRef({ alt: false, control: false });
    const pending = React.useRef<PendingJump | null>(null);
    const openingFrom = React.useRef<Readonly<{ sessionKey: string | null }> | null>(null);

    const finish = React.useCallback((commit: boolean) => {
        const jump = pending.current;
        const current = latest.current;
        pending.current = null;
        held.current = { alt: false, control: false };
        if (!commit) {
            openingFrom.current = null;
            current.selectionStore.setJumpCursor(null);
        }
        if (!jump) return;
        current.visibleCursorRef.current = commit ? null : jump.initialVisibleCursor;
        current.mruCursorRef.current = commit ? null : jump.initialMruCursor;
        if (commit) {
            openingFrom.current = jump.target.sessionKey === current.activeSessionKey ? null : { sessionKey: current.activeSessionKey };
            if (openingFrom.current === null) current.selectionStore.setJumpCursor(null);
            current.navigate(jump.target);
        }
    }, []);
    const cancel = React.useCallback(() => finish(false), [finish]);
    const settle = React.useCallback(() => finish(true), [finish]);
    useKeyboardGesture({
        keyDown: event => {
            if (!latest.current.enabled) return false;
            held.current = { alt: event.altKey, control: event.ctrlKey };
            if (event.key !== 'Escape' || !pending.current) return false;
            cancel();
            return true;
        },
        keyUp: event => {
            if (event.key === 'Alt') held.current.alt = false;
            if (event.key === 'Control') held.current.control = false;
            if (event.key !== pending.current?.modifier) return false;
            settle();
            return true;
        },
        blur: settle,
        cancel,
    });
    React.useEffect(() => {
        if (!input.enabled) cancel();
    }, [cancel, input.enabled]);
    React.useEffect(() => {
        if (openingFrom.current === null || input.activeSessionKey === openingFrom.current.sessionKey) return;
        openingFrom.current = null;
        input.selectionStore.setJumpCursor(null);
    }, [input.activeSessionKey, input.selectionStore]);
    const stage = React.useCallback((target: VisibleSessionNavigationEntry | null, modifier: PendingJump['modifier']) => {
        const current = latest.current;
        if (!current.enabled || !target) return;
        const modifierHeld = modifier === 'Alt' ? held.current.alt : held.current.control;
        if (modifierHeld) {
            openingFrom.current = null;
            pending.current = {
                target,
                modifier,
                initialVisibleCursor: pending.current ? pending.current.initialVisibleCursor : current.visibleCursorRef.current,
                initialMruCursor: pending.current ? pending.current.initialMruCursor : current.mruCursorRef.current,
            };
        }
        if (modifier === 'Alt') current.visibleCursorRef.current = target.occurrenceKey ?? target.sessionKey;
        else current.mruCursorRef.current = target.sessionKey;
        // Palette and native command invocations without a held web key keep
        // their ordinary immediate navigation contract.
        if (!modifierHeld) {
            current.navigate(target);
            return;
        }
        current.selectionStore.setJumpCursor(target.occurrenceKey ?? target.sessionKey);
        if (!current.isIndexViewable(target.index)) current.scrollToIndex(target.index);
    }, []);
    const visible = React.useCallback((direction: SessionNavigationDirection) => {
        const current = latest.current;
        stage(resolveVisibleSessionNavigation({
            visibleEntries: current.visibleEntries,
            activeSessionKey: current.activeSessionKey,
            cursorOccurrenceKey: current.visibleCursorRef.current,
            direction,
        }), 'Alt');
    }, [stage]);
    const mru = React.useCallback((direction: SessionNavigationDirection) => {
        const current = latest.current;
        const order = moveSessionMruEntryToFront({ order: current.mruOrder,
            activeSessionKey: current.activeSessionKey, knownSessionEntries: current.visibleEntries });
        stage(resolveSessionMruNavigation({ order, knownSessionEntries: current.visibleEntries,
            activeSessionKey: current.activeSessionKey, cursorSessionKey: current.mruCursorRef.current, direction }), 'Control');
    }, [stage]);
    const edge = React.useCallback((edge: 'first' | 'last') => {
        stage(resolveVisibleSessionEdgeNavigation({ visibleEntries: latest.current.visibleEntries, edge }), 'Alt');
    }, [stage]);
    return React.useMemo(() => ({ visible, mru, edge }), [edge, mru, visible]);
}
