import * as React from 'react';

import {
    normalizeSessionAddress,
    sessionAddressKey,
    type SessionAddress,
} from '@/sync/domains/session/sessionAddress';

import type {
    SessionBoardCommandOutcome,
    SessionBoardHostedHtmlDraft,
    SessionBoardNoteDraft,
    SessionBoardRetainedMutation,
    SessionBoardSaving,
} from './useSessionBoardController';

export type SessionBoardPresentationPosition = Readonly<{
    anchorItemId: string | null;
    offsetWithinItem: number;
    absoluteOffset: number;
}>;

type StateCell<T> = readonly [T, React.Dispatch<React.SetStateAction<T>>];
type GuardedTransition = (transition: () => void | Promise<void>) => Promise<boolean>;
type EditorDraftFlush = () => void | Promise<void>;

export function sessionBoardNoteDraftBufferKey(itemId: string, expectedRevision: string | null): string {
    return `note:${JSON.stringify([itemId, expectedRevision])}`;
}

export function sessionBoardHostedHtmlDraftBufferKey(itemId: string): string {
    return `hosted-html:${JSON.stringify([itemId])}`;
}

export type SessionBoardContinuity = Readonly<{
    address: SessionAddress;
    focusedItemId: StateCell<string | null>;
    controller: Readonly<{
        requestedViewId: string | null;
        viewRemovalFocusRequest: StateCell<Readonly<{ removedViewId: string; requestId: number }> | null>;
        noteDraft: StateCell<SessionBoardNoteDraft | null>;
        headingFocusRequest: StateCell<Readonly<{ itemId: string; requestId: number }> | null>;
        hostedHtmlDraft: StateCell<SessionBoardHostedHtmlDraft | null>;
        lastOutcome: StateCell<SessionBoardCommandOutcome | null>;
        retainedMutation: StateCell<SessionBoardRetainedMutation | null>;
        announcement: StateCell<string | null>;
        saving: StateCell<SessionBoardSaving | null>;
        /**
         * Add asked for where the Board cannot add (the read-only sidebar, which then opens the Board in
         * Details): the next placement that draws the Board's Add opens its gallery once and clears it.
         */
        addRequest: StateCell<boolean>;
    }>;
    viewSelection: Readonly<{
        read: () => string | null;
        request: (viewId: string | null) => void;
        requestWithUndo: (viewId: string, discardUndo: () => void) => () => boolean;
    }>;
    editorDrafts: Readonly<{
        read: <T>(key: string) => T | null;
        write: <T>(key: string, value: T) => void;
        clear: (key: string) => void;
    }>;
    draftGuard: Readonly<{
        register: (guard: GuardedTransition) => () => void;
        run: GuardedTransition;
    }>;
    /**
     * Transfers the one live editor between retained Board placements. The old
     * placement remains mounted until its editor-held value has reached
     * `editorDrafts`; only then may the next placement mount an editor.
     */
    editorHandoff: Readonly<{
        activeOwnerId: string | null;
        activate: (ownerId: string) => Promise<void>;
        deactivate: (ownerId: string) => void;
        registerFlush: (ownerId: string, flush: EditorDraftFlush) => () => void;
    }>;
    presentationPositions: Readonly<{
        read: (key: string) => SessionBoardPresentationPosition | null;
        write: (key: string, position: SessionBoardPresentationPosition) => void;
        clear: (key: string) => void;
    }>;
}>;

const SessionBoardContinuityContext = React.createContext<SessionBoardContinuity | null>(null);

/**
 * Viewer-local continuity for one exact Home-qualified Session.
 *
 * The ordinary Session route layout owns this provider, so responsive host and
 * nested-route changes replace only a projection of the Board. Nothing here is
 * persisted, module-global, or shared across windows, Accounts, Homes or
 * Sessions.
 */
export function SessionBoardContinuityProvider(props: React.PropsWithChildren<Readonly<{
    sessionId: string;
    serverId?: string | null;
}>>): React.ReactElement {
    const address = React.useMemo(
        () => normalizeSessionAddress(props.serverId ?? null, props.sessionId),
        [props.serverId, props.sessionId],
    );
    if (!address) return <>{props.children}</>;
    return <QualifiedSessionBoardContinuityProvider key={sessionAddressKey(address)} address={address}>{props.children}</QualifiedSessionBoardContinuityProvider>;
}

function QualifiedSessionBoardContinuityProvider(props: React.PropsWithChildren<Readonly<{
    address: SessionAddress;
}>>): React.ReactElement {
    const focusedItemId = React.useState<string | null>(null);
    const [requestedViewId, setRequestedViewId] = React.useState<string | null>(null);
    // Keep the exact choice in the existing synchronous selection cell. Another choice
    // of the same view is still a new choice, even when React has nothing to render.
    const selectionRef = React.useRef<{ viewId: string | null; discardUndo?: () => void }>({ viewId: null });
    const setSelection = React.useCallback((next: typeof selectionRef.current) => {
        const previous = selectionRef.current;
        selectionRef.current = next;
        setRequestedViewId(next.viewId);
        previous.discardUndo?.();
    }, []);
    const request = React.useCallback((viewId: string | null) => setSelection({ viewId }), [setSelection]);
    const requestWithUndo = React.useCallback((viewId: string, discardUndo: () => void) => {
        const previousViewId = selectionRef.current.viewId;
        const selection = { viewId, discardUndo };
        setSelection(selection);
        return () => {
            if (!mountedRef.current || selectionRef.current !== selection) return false;
            request(previousViewId);
            return true;
        };
    }, [request, setSelection]);
    const viewRemovalFocusRequest = React.useState<Readonly<{ removedViewId: string; requestId: number }> | null>(null);
    const noteDraft = React.useState<SessionBoardNoteDraft | null>(null);
    const headingFocusRequest = React.useState<Readonly<{ itemId: string; requestId: number }> | null>(null);
    const hostedHtmlDraft = React.useState<SessionBoardHostedHtmlDraft | null>(null);
    const lastOutcome = React.useState<SessionBoardCommandOutcome | null>(null);
    const retainedMutation = React.useState<SessionBoardRetainedMutation | null>(null);
    const announcement = React.useState<string | null>(null);
    const saving = React.useState<SessionBoardSaving | null>(null);
    const addRequest = React.useState(false);
    const [editorDraftsRef] = React.useState(() => ({ current: new Map<string, unknown>() }));
    const mountedRef = React.useRef(true);
    React.useLayoutEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const [presentationPositions] = React.useState<SessionBoardContinuity['presentationPositions']>(() => {
        const positions = new Map<string, SessionBoardPresentationPosition>();
        return {
            read: (key) => positions.get(key) ?? null,
            write: (key, position) => { positions.set(key, position); },
            clear: (key) => { positions.delete(key); },
        };
    });
    const activeGuardRef = React.useRef<GuardedTransition | null>(null);
    const [activeEditorOwnerId, setActiveEditorOwnerId] = React.useState<string | null>(null);
    const activeEditorOwnerRef = React.useRef<string | null>(null);
    const desiredEditorOwnerRef = React.useRef<string | null>(null);
    const [editorFlushesRef] = React.useState(() => ({ current: new Map<string, EditorDraftFlush>() }));
    const editorHandoffRef = React.useRef<Promise<void>>(Promise.resolve());

    const applyEditorHandoff = React.useCallback(() => {
        const handoff = async () => {
            const currentOwnerId = activeEditorOwnerRef.current;
            const desiredOwnerId = desiredEditorOwnerRef.current;
            if (currentOwnerId === desiredOwnerId) return;

            if (currentOwnerId) {
                await editorFlushesRef.current.get(currentOwnerId)?.();
            }

            // Another placement may have become active while the prior editor
            // was flushing (notably the native WebView round-trip). Commit the
            // latest requested owner, never the stale request.
            const nextOwnerId = desiredEditorOwnerRef.current;
            activeEditorOwnerRef.current = nextOwnerId;
            setActiveEditorOwnerId(nextOwnerId);
        };
        editorHandoffRef.current = editorHandoffRef.current.then(handoff, handoff);
        return editorHandoffRef.current;
    }, []);
    const activateEditor = React.useCallback((ownerId: string) => {
        desiredEditorOwnerRef.current = ownerId;
        return applyEditorHandoff();
    }, [applyEditorHandoff]);
    const deactivateEditor = React.useCallback((ownerId: string) => {
        // A stale retained placement must not clear a newer placement's request
        // when React runs sibling effects in a different order.
        if (desiredEditorOwnerRef.current !== ownerId
            && activeEditorOwnerRef.current !== ownerId) return;
        if (desiredEditorOwnerRef.current === ownerId) {
            desiredEditorOwnerRef.current = null;
        }
        applyEditorHandoff();
    }, [applyEditorHandoff]);
    const registerEditorFlush = React.useCallback((ownerId: string, flush: EditorDraftFlush) => {
        editorFlushesRef.current.set(ownerId, flush);
        return () => {
            if (editorFlushesRef.current.get(ownerId) === flush) {
                editorFlushesRef.current.delete(ownerId);
            }
        };
    }, []);

    const value = React.useMemo<SessionBoardContinuity>(() => {
        return {
            address: props.address,
            focusedItemId,
            controller: {
                requestedViewId,
                viewRemovalFocusRequest,
                noteDraft,
                headingFocusRequest,
                hostedHtmlDraft,
                lastOutcome,
                retainedMutation,
                announcement,
                saving,
                addRequest,
            },
            viewSelection: {
                read: () => selectionRef.current.viewId,
                request,
                requestWithUndo,
            },
            editorDrafts: {
                // Pending editor results may outlive the Session shell, but may
                // not retire a draft or publish notices into its replacement.
                read: <T,>(key: string) => mountedRef.current
                    ? (editorDraftsRef.current.get(key) as T | undefined) ?? null : null,
                write: <T,>(key: string, draft: T) => { editorDraftsRef.current.set(key, draft); },
                clear: (key: string) => { editorDraftsRef.current.delete(key); },
            },
            draftGuard: {
                register: (guard) => {
                    activeGuardRef.current = guard;
                    return () => {
                        if (activeGuardRef.current === guard) activeGuardRef.current = null;
                    };
                },
                run: async (transition) => {
                    const guard = activeGuardRef.current;
                    if (guard) return await guard(transition);
                    await transition();
                    return true;
                },
            },
            editorHandoff: {
                activeOwnerId: activeEditorOwnerId,
                activate: activateEditor,
                deactivate: deactivateEditor,
                registerFlush: registerEditorFlush,
            },
            presentationPositions,
        };
    }, [
        // React state tuples are fresh on every render; their values and stable
        // setters define the published continuity, not the tuple wrappers.
        announcement[0],
        addRequest[0],
        activeEditorOwnerId,
        activateEditor,
        saving[0],
        deactivateEditor,
        focusedItemId[0],
        hostedHtmlDraft[0],
        headingFocusRequest[0],
        lastOutcome[0],
        retainedMutation[0],
        noteDraft[0],
        presentationPositions,
        props.address,
        registerEditorFlush,
        request,
        requestedViewId,
        requestWithUndo,
        viewRemovalFocusRequest[0],
    ]);

    return (
        <SessionBoardContinuityContext.Provider value={value}>
            {props.children}
        </SessionBoardContinuityContext.Provider>
    );
}

/** Returns continuity only when the caller names the provider's exact Session. */
export function useSessionBoardContinuity(address: SessionAddress | null): SessionBoardContinuity | null {
    const continuity = React.useContext(SessionBoardContinuityContext);
    if (!continuity || !address) return null;
    return sessionAddressKey(continuity.address) === sessionAddressKey(address) ? continuity : null;
}

/** Editors are already nested beneath an exact-qualified Board pane. */
export function useMountedSessionBoardContinuity(): SessionBoardContinuity | null {
    return React.useContext(SessionBoardContinuityContext);
}
