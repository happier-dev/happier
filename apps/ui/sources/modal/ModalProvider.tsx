import { findLast, findLastIndex } from '@/utils/findLast';
import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Platform } from 'react-native';
import { shallow } from 'zustand/shallow';
import { ModalConfig, type ModalShowConfig, ModalContextValue, ModalType, type CustomModalConfig } from './types';
import { Modal } from './ModalManager';
import { ModalDialogHost } from './ModalDialogHost';
import { resolveCustomModalPresentation } from './components/customModalChrome';
import { useDeviceType } from '@/utils/platform/responsive';
import { OverlayPortalHost, OverlayPortalProvider } from '@/components/ui/popover/OverlayPortal';
import { readDocumentFocusReturnRef } from '@/keyboard/focusReturn';
import { MODAL_Z_INDEX, MODAL_Z_INDEX_STEP, SCREEN_OVERLAY_Z_INDEX } from '@/components/ui/overlays/overlayLayers';
import { ModalContentIdProvider, PageDialogInFrontContext, useModalContentId, VisibleModalIdContext } from './context/ModalContentIdContext';
import { ModalCoveredProvider } from './context/ModalCoveredContext';
import { ModalRoutePresentationContext } from './context/ModalRoutePresentationContext';
import { readAdmittedWorkspaceEntryHref, subscribeAdmittedWorkspaceEntryHref } from '@/components/appShell/workspace/workspaceBrowserHistory';
import { normalizeCurrentRouteHref, useCurrentRouteHref } from '@/components/appShell/workspace/currentRouteLocation';

export type ModalKeyboardLiftStore = Readonly<{
    getSnapshot(): boolean;
    subscribe(listener: () => void): () => void;
}>;

const ModalContext = createContext<ModalContextValue | undefined>(undefined);
const ModalKeyboardLiftStoreContext = createContext<ModalKeyboardLiftStore | null>(null);
const subscribeModalNoop = () => () => {};
const readModalFalse = () => false;
const readNoBrowserEntry = () => null;
function readAdmittedModalRouteHref(): string | null {
    const href = readAdmittedWorkspaceEntryHref();
    return href === null ? null : normalizeCurrentRouteHref(href, '/');
}
// Consumers that only need presentation context must not receive titles,
// prompts, callbacks, or custom modal props from the modal host state.
const VisibleModalKindContext = createContext<ModalType | null>(null);

type VisibleModal = Readonly<{ kind: ModalType; id: string }>;
/**
 * A modally presented route (Settings, `/new`) hosts its own provider inside the app's root one. The
 * dialog in front may live in that nested host, while its readers (the current-UI context) sit above it,
 * so each host reports its front dialog to its parent. A host's own dialog renders above everything in
 * its children, so it wins over a nested report.
 */
const NestedVisibleModalReportContext = createContext<((host: object, visible: VisibleModal | null) => void) | null>(null);

/** Host-owned identities let contextual controls distinguish the foreground dialog from retained content. */
export const useVisibleModalId = () => useContext(VisibleModalIdContext);
export { useModalContentId };

type ModalProviderProps = Readonly<{
    active?: boolean;
    /** Optional: a bare host (no wrapped tree) presents dialogs opened through the global `Modal` API. */
    children?: React.ReactNode;
}>;

type ModalDeparture = Readonly<{
    origin: string;
    /** Null once the requested destination becomes current. */
    destination: string | null;
}>;

type ModalHostEntry = ModalConfig & Readonly<{
    visible: boolean;
    /** The dialog a card hung from a control belongs to: it closes with that dialog. */
    hostId?: string;
    departure?: ModalDeparture;
}>;

/** Expo keeps the path parameters of a page opened by its address on every later page, so more parameters than the link named still are its page. */
function hasReachedDestination(departure: ModalDeparture, href: string): boolean {
    if (departure.destination === null || href === departure.origin) return false;
    const [path, query] = href.split('?', 2);
    const [destinationPath, destinationQuery] = departure.destination.split('?', 2);
    const params = new URLSearchParams(query);
    return path === destinationPath
        && [...new URLSearchParams(destinationQuery)].every(([key, value]) => params.getAll(key).includes(value));
}

function isSuspended(modal: ModalHostEntry, href: string): boolean {
    const departure = modal.departure;
    return departure !== undefined && (departure.destination === null ? href !== departure.origin : hasReachedDestination(departure, href));
}

type ModalHostState = Readonly<{
    modals: ModalHostEntry[];
}>;

export function useModal() {
    const context = useContext(ModalContext);
    if (!context) {
        throw new Error('useModal must be used within a ModalProvider');
    }
    return context;
}

export function useOptionalModal() {
    return useContext(ModalContext);
}

/** Non-subscribing store handle for keyboard-lift suppression; avoids re-rendering callers on modal state churn. */
export function useModalKeyboardLiftSuppressedStore(): ModalKeyboardLiftStore | null {
    return useContext(ModalKeyboardLiftStoreContext);
}

/** Subscribes to `isKeyboardLiftSuppressedByModal` only when `enabled` is true. */
export function useModalKeyboardLiftSuppressed(enabled = true): boolean {
    const store = useContext(ModalKeyboardLiftStoreContext);
    return React.useSyncExternalStore(
        enabled && store ? store.subscribe : subscribeModalNoop,
        enabled && store ? store.getSnapshot : readModalFalse,
        readModalFalse,
    );
}

/** Returns only the top visible dialog kind; modal content remains host-private. */
export function useVisibleModalKind(): ModalType | null {
    return useContext(VisibleModalKindContext);
}

function ModalEntryPresentation({ id, suspended, hasDeparture, willNavigate, children }: React.PropsWithChildren<Readonly<{
    id: string;
    suspended: boolean;
    hasDeparture: boolean;
    willNavigate: (id: string, href: string) => void;
}>>) {
    const navigate = React.useCallback((href: string) => willNavigate(id, href), [id, willNavigate]);
    const value = React.useMemo(() => ({ suspended, hasDeparture, willNavigate: navigate }), [hasDeparture, navigate, suspended]);
    return <ModalRoutePresentationContext.Provider value={value}>{children}</ModalRoutePresentationContext.Provider>;
}

const ModalProviderStack = React.memo(function ModalProviderStack(props: Readonly<{
    modals: readonly ModalHostEntry[];
    active: boolean;
    routeHref: string;
    topVisibleIndex: number;
    zIndexBase: number;
    zIndexStep: number;
    willNavigate: (id: string, href: string) => void;
    hideModal: (id: string) => void;
    removeModalNow: (id: string) => void;
}>) {
    // A card hung from a control (an anchored popover) draws no scrim of its own, so the scrim stays with the
    // topmost visible modal that draws one: a dialog keeps dimming the page while its Add key card is open.
    // Subscribed only while at least one modal is mounted so idle app roots hold zero window-dimension subscriptions.
    const deviceType = useDeviceType();
    const { modals, active, routeHref, topVisibleIndex, zIndexBase, zIndexStep, willNavigate, hideModal, removeModalNow } = props;
    // A window that grows replaces the phone's header, and with it the control a sheet came from. Such a sheet
    // becomes a centred dialog instead of hanging from a control that is about to leave the page.
    const [phoneShownIds, setPhoneShownIds] = useState<ReadonlySet<string>>(() => new Set());
    if (deviceType === 'phone' && modals.some(modal => !phoneShownIds.has(modal.id))) {
        setPhoneShownIds(new Set(modals.map(modal => modal.id)));
    }
    const topScrimIndex = modals.reduce((scrimIndex, modal, index) => (
        modal.visible && !isSuspended(modal, routeHref) && !(modal.type === 'custom' && resolveCustomModalPresentation(modal.chrome, deviceType, undefined, phoneShownIds.has(modal.id)).anchor) ? index : scrimIndex
    ), -1);

    return (
        <>
            {modals.map((modal, index) => {
                // A topmost modal that is leaving keeps its scrim, which fades with it, instead of dropping it at once.
                const suspended = isSuspended(modal, routeHref);
                const showBackdrop = !suspended && (index === topScrimIndex || (!modal.visible && index === modals.length - 1));
                const modalZIndexBase = zIndexBase + index * zIndexStep;
                // A top-placed card opened over others (Compare plans over Deploy an app) sits a step lower, so each
                // card beneath keeps its title band in view (lab deploy-target-step-1129 dt13).
                const topPlacementDepth = modal.type !== 'custom' || modal.webPlacement !== 'top' ? 0
                    : modals.slice(0, index).filter((under) => under.type === 'custom' && under.webPlacement === 'top'
                        && under.visible && !isSuspended(under, routeHref)).length;

                // A dialog with another one in front of it is covered: its shell goes inert until the front one closes.
                return <ModalContentIdProvider key={modal.id} id={modal.id}>
                    <ModalCoveredProvider covered={modal.visible && index < topVisibleIndex}>
                        <ModalEntryPresentation id={modal.id} suspended={suspended} hasDeparture={modal.departure !== undefined} willNavigate={willNavigate}>
                            <ModalDialogHost
                                modal={modal}
                                active={active}
                                index={index}
                                topVisibleIndex={topVisibleIndex}
                                suspended={suspended}
                                showBackdrop={showBackdrop}
                                modalZIndexBase={modalZIndexBase}
                                topPlacementDepth={topPlacementDepth}
                                shownOnPhone={phoneShownIds.has(modal.id)}
                                hideModal={hideModal}
                                removeModalNow={removeModalNow}
                            />
                        </ModalEntryPresentation>
                    </ModalCoveredProvider>
                </ModalContentIdProvider>;
            })}
        </>
    );
});

const ModalRouteHrefBridge = React.memo(function ModalRouteHrefBridge(props: Readonly<{
    routeHrefRef: React.MutableRefObject<string>;
    trackChanges: boolean;
    onRouteHrefChange: (href: string) => void;
}>) {
    const projectedHref = useCurrentRouteHref();
    // The browser workspace can show the destination before its React route projection commits.
    // Yield to that admitted entry before any focus or pointer event can dismiss the retained dialog.
    const admittedHref = React.useSyncExternalStore(
        props.trackChanges ? subscribeAdmittedWorkspaceEntryHref : subscribeModalNoop,
        props.trackChanges ? readAdmittedModalRouteHref : readNoBrowserEntry,
        readNoBrowserEntry,
    );
    const routeHref = admittedHref ?? projectedHref;
    props.routeHrefRef.current = routeHref;
    React.useLayoutEffect(() => {
        props.routeHrefRef.current = routeHref;
        if (props.trackChanges) props.onRouteHrefChange(routeHref);
    }, [props.onRouteHrefChange, props.routeHrefRef, props.trackChanges, routeHref]);
    return null;
});

export function ModalProvider({ active = true, children }: ModalProviderProps) {
    const [state, setState] = useState<ModalHostState>({
        modals: []
    });
    const stateRef = React.useRef<ModalHostState>(state);
    const hasDepartures = state.modals.some(modal => modal.departure !== undefined);
    const routeHrefRef = React.useRef('');
    const [departureRouteHref, setDepartureRouteHref] = useState('');
    const routeHref = hasDepartures ? (departureRouteHref || routeHrefRef.current) : routeHrefRef.current;

    const willNavigate = useCallback((id: string, href: string) => {
        const origin = readAdmittedModalRouteHref() ?? routeHrefRef.current;
        const destination = normalizeCurrentRouteHref(href, origin);
        if (destination === null || destination === origin) return;
        // Idle navigation updates only the ref, so start tracking at this departure's origin.
        setDepartureRouteHref(origin);
        setState(previous => {
            if (!previous.modals.some(modal => modal.id === id && modal.visible && !isSuspended(modal, origin))) return previous;
            // Yield the presenting stack together. An underlying dialog or a card hung from it
            // would otherwise still cover the destination after its foreground dialog leaves.
            const departure = { origin, destination };
            return { modals: previous.modals.map(modal => modal.visible && !isSuspended(modal, origin)
                ? { ...modal, departure } : modal) };
        });
    }, []);

    React.useLayoutEffect(() => {
        const needsUpdate = (departure: ModalDeparture | undefined) => departure !== undefined
            && (departure.destination === null ? departure.origin === routeHref : departure.origin !== routeHref);
        if (!state.modals.some(modal => needsUpdate(modal.departure))) return;
        setState(previous => ({
            modals: previous.modals.map(modal => {
                const departure = modal.departure;
                if (!departure || !needsUpdate(departure)) return modal;
                // Returning to the origin consumes the departure. A later page change needs its own departure.
                return { ...modal, departure: hasReachedDestination(departure, routeHref)
                    ? { origin: departure.origin, destination: null } : undefined };
            }),
        }));
    }, [routeHref, state.modals]);
    const reportToParent = useContext(NestedVisibleModalReportContext);
    const [hostKey] = useState(() => ({}));
    const [nestedReports, setNestedReports] = useState<ReadonlyMap<object, VisibleModal>>(() => new Map());
    const reportNested = useCallback((host: object, visible: VisibleModal | null) => setNestedReports(previous => {
        const current = previous.get(host);
        if (current?.id === visible?.id && current?.kind === visible?.kind) return previous;
        const next = new Map(previous);
        if (visible) next.set(host, visible);
        else next.delete(host);
        return next;
    }), []);

    useEffect(() => {
        stateRef.current = state;
    }, [state]);

    // A hidden dialog stays in the stack through its exit; its own overlay says when it has left (`onExited`).
    const removeModalNow = useCallback((id: string) => {
        setState(prev => {
            const nextState = {
                modals: prev.modals.filter(modal => modal.id !== id)
            };
            stateRef.current = nextState;
            return nextState;
        });
    }, []);

    const generateId = useCallback(() => {
        return Date.now().toString(36) + Math.random().toString(36).substr(2);
    }, []);

    const showModal = useCallback((config: ModalShowConfig): string => {
        const href = routeHrefRef.current;
        if (config.type === 'custom') {
            const retained = findLast(stateRef.current.modals, modal => modal.type === 'custom'
                && modal.visible && isSuspended(modal, href)
                && modal.component === config.component && shallow(modal.props, config.props));
            if (retained) {
                setState(previous => {
                    const nextState = { modals: previous.modals.map(modal => modal.id === retained.id
                        ? { ...modal, departure: undefined } : modal) };
                    stateRef.current = nextState;
                    return nextState;
                });
                return retained.id;
            }
        }
        const id = generateId();
        // Child autofocus runs before the modal shell's layout effect. Capture the
        // opener before mounting, then let the existing modal focus owner restore it.
        // A menu item may disappear as it opens a card. Its persistent view anchor
        // owns the return target on both anchored desktop cards and phone sheets.
        const chrome = config.type === 'custom' ? (config as Omit<CustomModalConfig, 'id'>).chrome : undefined;
        const anchor = chrome?.kind === 'card' ? chrome.anchor : undefined;
        const focusReturnRef = config.focusReturnRef ?? (anchor?.kind === 'view' ? anchor.ref : undefined) ?? (
            Platform.OS === 'web' && typeof document !== 'undefined'
                ? readDocumentFocusReturnRef(document)
                : undefined
        );
        // A card hung from a control belongs to the dialog that control sits in (the topmost open one).
        const hostId = anchor ? [...stateRef.current.modals].reverse().find(modal => modal.visible && !isSuspended(modal, href))?.id : undefined;
        const modalConfig = { ...config, focusReturnRef, id, visible: true, ...(hostId ? { hostId } : {}) } as ModalHostEntry;
        setState(prev => {
            const nextState = {
                modals: [...prev.modals, modalConfig]
            };
            stateRef.current = nextState;
            return nextState;
        });

        return id;
    }, [generateId]);

    const hideModal = useCallback(function hide(id: string) {
        const hungCards = stateRef.current.modals.filter(modal => modal.visible && modal.hostId === id);
        setState(prev => {
            const currentTarget = prev.modals.find(modal => modal.id === id);
            if (!currentTarget) return prev;
            const nextState = {
                modals: isSuspended(currentTarget, routeHrefRef.current)
                    ? prev.modals.filter(modal => modal.id !== id)
                    : prev.modals.map(modal => modal.id === id ? { ...modal, visible: false } : modal),
            };
            stateRef.current = nextState;
            return nextState;
        });

        // Cards hung from controls in this dialog leave with it; their openers hear a dismissal.
        for (const card of hungCards) {
            try {
                if (card.type === 'custom') card.onRequestClose?.();
            } catch {
                // One card's observer must not keep the others open.
            }
            hide(card.id);
        }

    }, []);

    /** Close these dialogs at once. Each one's owner hears that its dialog is gone. */
    const removeModals = useCallback((leaves: (modal: ModalHostEntry) => boolean) => {
        const ownedModals = stateRef.current.modals.filter(leaves);
        const nextState = { modals: stateRef.current.modals.filter(modal => !leaves(modal)) };
        stateRef.current = nextState;
        setState(nextState);
        for (const modal of ownedModals) {
            try {
                if (modal.type === 'alert') {
                    Modal.resolveAlert(modal.id);
                } else if (modal.type === 'confirm') {
                    Modal.resolveConfirm(modal.id, false);
                } else if (modal.type === 'prompt') {
                    Modal.resolvePrompt(modal.id, null);
                } else {
                    modal.onHostUnmount?.();
                }
            } catch {
                // One modal owner must not strand the remaining host-owned work.
            }
        }
    }, []);

    // A dialog placed in the root host reports work that outlives the page, such as deleting the Account.
    const hideAllModals = useCallback(() => {
        removeModals(modal => modal.type !== 'custom' || modal.host !== 'root');
    }, [removeModals]);

    const updateCustomModalProps = useCallback((id: string, props: Record<string, unknown>) => {
        setState((prev) => {
            if (!prev.modals.some(modal => modal.id === id && modal.type === 'custom')) return prev;
            const nextState = {
                modals: prev.modals.map((modal) => {
                    if (modal.id !== id || modal.type !== 'custom') {
                        return modal;
                    }

                    return {
                        ...modal,
                        props: {
                            ...(modal.props ?? {}),
                            ...props,
                        },
                    };
                }),
            };
            stateRef.current = nextState;
            return nextState;
        });
    }, []);

    // Registered before any child's effect of the same commit: on a cold launch a link's route mounts together with
    // this host and presents from its own effect, which would otherwise find no host and lose the dialog.
    React.useLayoutEffect(() => {
        if (!active) return undefined;
        return Modal.registerProvider({
            isRoot: reportToParent === null,
            showModal,
            hideModal,
            hideAllModals,
            updateCustomModalProps,
        });
    }, [active, reportToParent, showModal, hideModal, hideAllModals, updateCustomModalProps]);

    useEffect(() => {
        if (!active) return undefined;
        return () => {
            // The layout cleanup above has already restored the previous host, so a
            // continuation settled here re-presents through the canonical provider stack.
            removeModals(() => true);
        };
    }, [active, removeModals]);

    const topVisibleIndex = findLastIndex(state.modals, modal => modal.visible && !isSuspended(modal, routeHref));
    const presentingModal = topVisibleIndex >= 0;
    const keyboardLiftSuppressedRef = React.useRef(presentingModal);
    const keyboardLiftListenersRef = React.useRef<Set<() => void>>(new Set());
    const keyboardLiftStore = React.useMemo<ModalKeyboardLiftStore>(() => ({
        getSnapshot: () => keyboardLiftSuppressedRef.current,
        subscribe: (listener) => {
            keyboardLiftListenersRef.current.add(listener);
            return () => {
                keyboardLiftListenersRef.current.delete(listener);
            };
        },
    }), []);
    React.useLayoutEffect(() => {
        if (keyboardLiftSuppressedRef.current === presentingModal) return;
        keyboardLiftSuppressedRef.current = presentingModal;
        for (const listener of keyboardLiftListenersRef.current) {
            listener();
        }
    }, [presentingModal]);
    const contextValue = React.useMemo<ModalContextValue>(() => ({
        // Derived here rather than at each consumer so "a modal owns the keyboard" has one owner. Only a modal that
        // is showing owns it: one that is leaving stays in the stack for its exit (seconds on a busy JS thread), and
        // a composer focused meanwhile (Bots → New bot) sat behind the keyboard until it was removed.
        isKeyboardLiftSuppressedByModal: presentingModal,
        state,
        showModal,
        hideModal,
        hideAllModals,
        updateCustomModalProps,
    }), [presentingModal, state, showModal, hideModal, hideAllModals, updateCustomModalProps]);

    const ownVisible = topVisibleIndex >= 0 ? state.modals[topVisibleIndex]! : null;
    const nestedVisible = nestedReports.size > 0 ? [...nestedReports.values()].at(-1)! : null;
    const visibleModalKind = ownVisible?.type ?? nestedVisible?.kind ?? null;
    const visibleModalId = ownVisible?.id ?? nestedVisible?.id ?? null;
    // An inactive (unfocused) route host keeps its dialogs but is not in front.
    useEffect(() => {
        if (!reportToParent) return;
        reportToParent(hostKey, active && visibleModalKind && visibleModalId ? { kind: visibleModalKind, id: visibleModalId } : null);
    }, [active, hostKey, reportToParent, visibleModalId, visibleModalKind]);
    useEffect(() => () => reportToParent?.(hostKey, null), [hostKey, reportToParent]);
    const zIndexStep = MODAL_Z_INDEX_STEP;
    const zIndexBase = MODAL_Z_INDEX;
    const screenOverlayPortalZIndex = SCREEN_OVERLAY_Z_INDEX;

    return (
        <OverlayPortalProvider>
            <VisibleModalKindContext.Provider value={visibleModalKind}>
            <VisibleModalIdContext.Provider value={visibleModalId}>
            <PageDialogInFrontContext.Provider value={ownVisible === null && nestedVisible !== null}>
            <NestedVisibleModalReportContext.Provider value={reportNested}>
                <ModalKeyboardLiftStoreContext.Provider value={keyboardLiftStore}>
                <ModalContext.Provider value={contextValue}>
                    <ModalRouteHrefBridge
                        routeHrefRef={routeHrefRef}
                        trackChanges={hasDepartures}
                        onRouteHrefChange={setDepartureRouteHref}
                    />
                    {children}
                    <OverlayPortalHost zIndex={screenOverlayPortalZIndex} />
                    {state.modals.length > 0 ? (
                        <ModalProviderStack
                            modals={state.modals}
                            active={active}
                            routeHref={routeHref}
                            topVisibleIndex={topVisibleIndex}
                            zIndexBase={zIndexBase}
                            zIndexStep={zIndexStep}
                            willNavigate={willNavigate}
                            hideModal={hideModal}
                            removeModalNow={removeModalNow}
                        />
                    ) : null}
                </ModalContext.Provider>
                </ModalKeyboardLiftStoreContext.Provider>
            </NestedVisibleModalReportContext.Provider>
            </PageDialogInFrontContext.Provider>
            </VisibleModalIdContext.Provider>
            </VisibleModalKindContext.Provider>
        </OverlayPortalProvider>
    );
}
