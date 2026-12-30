import * as React from 'react';
import type { ShellColumnActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { makeMutable, type SharedValue } from 'react-native-reanimated';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';

import type { SessionCockpitMobileCatalogEntry } from './sessionCockpitMobileCatalog';
import type { SessionMobileSurface } from './sessionCockpitState';
import type { PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import type { ResolveRightSidebarTabsInput } from '@/components/appShell/rightSidebar/rightSidebarTabRegistry';

export type SessionCockpitChromeRegistration = Readonly<{
    sessionId: string;
    serverId?: string | null;
    activeSurface: SessionMobileSurface;
    terminalTabAvailable: boolean;
    openDetailsTabCount: number;
    catalog: readonly SessionCockpitMobileCatalogEntry[];
    readColumn: (column: 'main' | 'side') => ShellColumnActionOwner;
    pluginPlacements?: readonly PluginUiSurfacePlacementProjection[];
    /** The mounted Session's detail-list inputs, for Customize's other-device list. */
    detailInput?: ResolveRightSidebarTabsInput;
    /** `ownTab`: a phone opened the pane's Details page as its own rail tab, so the Session tab stays where it is. */
    switchSurface: (surface: SessionMobileSurface) => 'ownTab' | void;
}>;

type SessionCockpitChromeRegister = (registration: SessionCockpitChromeRegistration) => () => void;
type SessionCockpitBottomChromeHeightSetter = (height: number) => void;
/** `centred`: the rectangle is a whole band whose composer stands centred in it, up to the reading width. */
export type SessionCockpitComposerRect = FrameRect & Readonly<{ centred: boolean }>;
type SessionCockpitComposerChromeMeasurement = Readonly<{ height: number; topFromBottom: number; rightInset: number; rect: SessionCockpitComposerRect | null }>;
type SessionCockpitComposerChromeReporter = (id: string, measurement: SessionCockpitComposerChromeMeasurement | null) => void;

/**
 * Lets the session screen flag that its cockpit is dismissing (gesture/native
 * back), before `usePathname()` commits the destination route. The chrome host
 * uses it to cross-fade to the main bar — and dissolve the reserved band — at the
 * **start** of the slide instead of the end. It drives visuals only (opacity +
 * which bar is rendered); the in-flow reservation is keyed off the route, so a
 * cancelled gesture (`closing:false`) self-corrects and the composer never moves.
 */
export type SessionCockpitDismissController = Readonly<{
    markDismissing: (sessionId: string) => void;
    clearDismissing: (sessionId: string) => void;
}>;

const NOOP_REGISTER: SessionCockpitChromeRegister = () => () => {};
const NOOP_SET_BOTTOM_CHROME_HEIGHT: SessionCockpitBottomChromeHeightSetter = () => {};
const NOOP_REPORT_COMPOSER_CHROME: SessionCockpitComposerChromeReporter = () => {};
const NOOP_DISMISS_CONTROLLER: SessionCockpitDismissController = {
    markDismissing: () => {},
    clearDismissing: () => {},
};

/**
 * The registration as a store: it names the Session the phone shows, so it moves on every Session switch. Its
 * app chrome follows the whole value; a Session view reads only its own facts (a selector, or a read on a tap),
 * so a retained Session's view draws nothing when another Session is shown or this one is shown again.
 */
type SessionCockpitChromeRegistrationStore = Readonly<{
    get: () => SessionCockpitChromeRegistration | null;
    subscribe: (listener: () => void) => () => void;
}>;
const NO_REGISTRATION_STORE: SessionCockpitChromeRegistrationStore = { get: () => null, subscribe: () => () => {} };
const SessionCockpitChromeRegistrationContext = React.createContext<SessionCockpitChromeRegistrationStore>(NO_REGISTRATION_STORE);
const SessionCockpitChromeRegisterContext = React.createContext<SessionCockpitChromeRegister>(NOOP_REGISTER);

/**
 * The live state of the phone's session switcher, published as shared values so every reader
 * animates on the UI thread and no frame of the gesture reaches React.
 *
 * It lives on this registry because the registry already spans the band and the session screen:
 * the bar's gesture is mounted in the bottom chrome (outside the navigator) while the session
 * content that recedes behind the switcher lives inside it. Nothing here navigates: scrubbing
 * only moves the selection, because a session switch remounts a transcript and that cost is paid
 * once, on release. The decisions are `sessionSwitcherGesture`'s.
 */
export type SessionSwitcherSharedState = Readonly<{
    /** 0 = closed, 1 = open. Drives the session recede, the scrim and the panel's presence. */
    open: SharedValue<number>;
    /** 0..1 of the ghost's way to the lock; 1 once locked, sideways or docked. */
    ghost: SharedValue<number>;
    /** How far the bar has risen with the finger, in points. */
    lift: SharedValue<number>;
    /** The selected row, nearest first; -1 = stay where you are. */
    index: SharedValue<number>;
    /** How far the panel's list has scrolled to show further rows, in points. */
    scroll: SharedValue<number>;
}>;

/**
 * There is exactly one bottom band and one session screen on a phone, so the state is a process
 * singleton rather than provider state: a per-provider instance would buy no isolation the single
 * band does not already have, and would put a `useSharedValue` call in a provider mounted on
 * EVERY route.
 *
 * Built on FIRST USE rather than at module evaluation: `makeMutable` reaches into the animation
 * runtime, so constructing it eagerly made merely IMPORTING this registry touch Reanimated
 * (`motionSprings.ts` records the same lesson). Identity is stable, so it is safe in dependency arrays.
 */
let sessionSwitcherState: SessionSwitcherSharedState | null = null;

function getSessionSwitcherState(): SessionSwitcherSharedState {
    sessionSwitcherState ??= {
        open: makeMutable(0),
        ghost: makeMutable(0),
        lift: makeMutable(0),
        index: makeMutable(-1),
        scroll: makeMutable(0),
    };
    return sessionSwitcherState;
}

/** Drops the singleton so one suite's gesture state cannot leak into the next. */
export function resetSessionSwitcherStateForTests(): void {
    sessionSwitcherState = null;
}

// Exported so a screen-level surface that already reserves the bottom-chrome
// height (e.g. the side chat's pane) can provide `0` to its subtree,
// preventing nested scroll content (`ItemList`) from reserving it a second time.
export const SessionCockpitBottomChromeHeightContext = React.createContext(0);
const SessionCockpitBottomChromeHeightSetterContext = React.createContext<SessionCockpitBottomChromeHeightSetter>(NOOP_SET_BOTTOM_CHROME_HEIGHT);
// The shell's reserved floating band above the bar (such as the phone Voice Island), measured independently of
// the bar: each producer reports its own height and the band is the tallest, since they share the same edge.
type SessionCockpitFloatingBottomChromeReporter = (producer: string, height: number) => void;
const SessionCockpitFloatingBottomChromeHeightContext = React.createContext(0);
// The shell's own bar, which no subtree rebases: zero means this window has no bar (a desktop), so a page
// clears the floating band itself; under a bar a rebased subtree's screen already lifts content past the band.
const SessionCockpitShellBarHeightContext = React.createContext(0);
const SessionCockpitFloatingBottomChromeReporterContext = React.createContext<SessionCockpitFloatingBottomChromeReporter>(() => {});
/**
 * What a floating companion covers of the transcript's last rows while it rests above the composer (the
 * desktop Voice Island or Orb). Only the transcript reserves it, as space after its last row; the composer
 * and every other page keep their place, so it never joins the floating band above.
 */
const SessionCockpitTranscriptBottomClearanceContext = React.createContext(0);
const SessionCockpitTranscriptBottomClearanceReporterContext = React.createContext<SessionCockpitFloatingBottomChromeReporter>(() => {});
/**
 * What a card floating over a scrolling page covers of its last rows (the docked New session composer), as a
 * distance up from the page's bottom edge, the bar beneath it included. Only page scrollers reserve it, as room
 * after their last row; a Session's transcript and composer keep their place under the dock, so it never joins
 * the floating band above the bar.
 */
type PageFloatingCover = Readonly<{ cover: number; reach: number }>;
/** The existing measured desktop seat, in window coordinates. An unseated report applies window-wide. */
type PageFloatingCoverSeat = Readonly<{ left: number; width: number; bottom: number }>;
type PageFloatingCoverReport = PageFloatingCover & Readonly<{ seat?: PageFloatingCoverSeat }>;
type PageFloatingCoverReporter = (producer: string, value: PageFloatingCoverReport) => void;
const NO_PAGE_COVER: PageFloatingCover = Object.freeze({ cover: 0, reach: 0 });
const SessionCockpitPageFloatingCoverContext = React.createContext<PageFloatingCover>(NO_PAGE_COVER);
const SessionCockpitPageFloatingCoverReportsContext = React.createContext<readonly PageFloatingCoverReport[]>([]);
const SessionCockpitPageFloatingCoverReporterContext = React.createContext<PageFloatingCoverReporter>(() => {});
/**
 * The composer band that floats **above** the bottom chrome, published separately from it.
 *
 * The tab bar and the composer are two different obstacles: the bar reserves nothing and each
 * surface clears it itself, while the composer is lifted above the bar inside the session screen.
 * A floating app-shell companion (the Voice orb) is outside both and can only see them if they are
 * published here, so this stays a distinct value — folding it into `bottomChromeHeight` would make
 * every existing consumer reserve the composer's height a second time.
 */
const SessionCockpitComposerChromeHeightContext = React.createContext(0);
/** Where that band starts: its measured top edge as a distance up from the window's bottom edge. */
const SessionCockpitComposerChromeTopContext = React.createContext(0);
/** Where the session column ends: the composer band's right edge as a distance in from the window's right edge. */
const SessionCockpitComposerChromeRightInsetContext = React.createContext(0);
/** The window rectangle of every composer on screen, at rest (the keyboard lift is the keyboard owner's fact). */
const NO_COMPOSER_RECTS: readonly SessionCockpitComposerRect[] = [];
const SessionCockpitComposerRectsContext = React.createContext<readonly SessionCockpitComposerRect[]>(NO_COMPOSER_RECTS);
const SessionCockpitComposerChromeReporterContext = React.createContext<SessionCockpitComposerChromeReporter>(NOOP_REPORT_COMPOSER_CHROME);
const SessionCockpitDismissingSessionIdContext = React.createContext<string | null>(null);
const SessionCockpitDismissControllerContext = React.createContext<SessionCockpitDismissController>(NOOP_DISMISS_CONTROLLER);

/** One mounted lifetime of a reporter; its identity retires that lifetime's late measurements. */
type MeasuredRectBinding = Readonly<Record<never, never>>;
type MountedMeasuredRect = Readonly<{ binding: MeasuredRectBinding; rect: FrameRect | null }>;
type MeasuredRectReporter = Readonly<{
    mount: (binding: MeasuredRectBinding) => () => void;
    report: (binding: MeasuredRectBinding, rect: FrameRect | null) => void;
}>;
const NOOP_MEASURED_RECT_REPORTER: MeasuredRectReporter = { mount: () => () => {}, report: () => {} };
const SessionCockpitPetRectContext = React.createContext<FrameRect | null>(null);
const SessionCockpitPetRectReporterContext = React.createContext(NOOP_MEASURED_RECT_REPORTER);
const SessionCockpitActionRailRectContext = React.createContext<FrameRect | null>(null);
const SessionCockpitActionRailRectReporterContext = React.createContext(NOOP_MEASURED_RECT_REPORTER);

function sameRect(a: FrameRect | null, b: FrameRect | null): boolean {
    return a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

/** A named mounted shell fact; the in-app pet and the pane action rail each have one slot. */
function useMountedMeasuredRect(): Readonly<{ rect: FrameRect | null; reporter: MeasuredRectReporter }> {
    const [mounted, setMounted] = React.useState<MountedMeasuredRect | null>(null);
    const mount = React.useCallback((binding: MeasuredRectBinding) => {
        setMounted((current) => current?.binding === binding ? current : { binding, rect: null });
        return () => {
            setMounted((current) => current?.binding === binding ? null : current);
        };
    }, []);
    const report = React.useCallback((binding: MeasuredRectBinding, rect: FrameRect | null) => {
        setMounted((current) => {
            if (current?.binding !== binding) return current;
            const previous = current.rect;
            if (sameRect(previous, rect)) return current;
            return { ...current, rect };
        });
    }, []);
    const reporter = React.useMemo(() => ({ mount, report }), [mount, report]);
    return { rect: mounted?.rect ?? null, reporter };
}

function useMountedMeasuredRectReporter(reporter: MeasuredRectReporter, enabled: boolean) {
    // The callback captures this mounted lifetime, rather than reading a latest ref: reopening
    // the same component must not give its retired asynchronous measurements authority again.
    const binding = React.useMemo<MeasuredRectBinding | null>(() => enabled ? {} : null, [enabled]);
    React.useEffect(() => {
        if (binding) return reporter.mount(binding);
    }, [binding, reporter]);
    return React.useCallback((rect: FrameRect | null) => {
        if (binding) reporter.report(binding, rect);
    }, [binding, reporter]);
}

/** A band several producers float over the same edge: each reports its own height and the band is the tallest. */
function useProducerBand(): Readonly<{ height: number; report: SessionCockpitFloatingBottomChromeReporter }> {
    const [byProducer, setByProducer] = React.useState<Readonly<Record<string, number>>>({});
    const report = React.useCallback<SessionCockpitFloatingBottomChromeReporter>((producer, height) => {
        setByProducer((current) => {
            if ((current[producer] ?? 0) === height) return current;
            const next = { ...current };
            if (height > 0) next[producer] = height;
            else delete next[producer];
            return next;
        });
    }, []);
    const height = React.useMemo(() => Math.max(0, ...Object.values(byProducer)), [byProducer]);
    return { height, report };
}

/** Project the shared floating band onto one page column. undefined denotes the single, unsplit page. */
function resolvePageFloatingCover(reports: readonly PageFloatingCoverReport[], column?: FrameRect | null): PageFloatingCover {
    let cover = 0;
    let reach = 0;
    for (const entry of reports) {
        let offset = 0;
        if (entry.seat && column !== undefined) {
            const { left, width, bottom } = entry.seat;
            if (!column || column.width <= 0 || column.height <= 0 ||
                Math.round(column.x + column.width) <= left || Math.round(column.x) >= left + width ||
                column.y >= bottom) continue;
            offset = column.y + column.height - bottom;
        }
        cover = Math.max(cover, Math.round(entry.cover + offset));
        reach = Math.max(reach, Math.round(entry.reach + offset));
    }
    return cover || reach ? { cover, reach } : NO_PAGE_COVER;
}

/** The page's cover and frost share the same producer and lifetime. */
function usePageFloatingCoverBand() {
    const [byProducer, setByProducer] = React.useState<Readonly<Record<string, PageFloatingCoverReport>>>({});
    const report = React.useCallback<PageFloatingCoverReporter>((producer, value) => {
        setByProducer((current) => {
            const held: PageFloatingCoverReport = current[producer] ?? NO_PAGE_COVER;
            if (held.cover === value.cover && held.reach === value.reach &&
                held.seat?.left === value.seat?.left && held.seat?.width === value.seat?.width &&
                held.seat?.bottom === value.seat?.bottom) return current;
            const next = { ...current };
            if (value.reach > 0) next[producer] = value;
            else delete next[producer];
            return next;
        });
    }, []);
    const reports = React.useMemo(() => Object.values(byProducer), [byProducer]);
    const { cover, reach } = resolvePageFloatingCover(reports);
    const value = React.useMemo(() => ({ cover, reach }), [cover, reach]);
    return { reports, value, report };
}

/** A physical pane projects the band once for all its bars and scrolling views. */
export function SessionCockpitPageFloatingCoverColumn({ paneRef, children }: React.PropsWithChildren<{
    paneRef: React.RefObject<unknown>;
}>) {
    const reports = React.useContext(SessionCockpitPageFloatingCoverReportsContext);
    const hasSeatedCover = reports.some(entry => entry.seat !== undefined);
    const [column, setColumn] = React.useState<FrameRect | null>(null);
    React.useLayoutEffect(() => {
        const node = paneRef.current;
        if (!hasSeatedCover || typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) return;
        const measure = () => {
            const { x, y, width, height } = node.getBoundingClientRect();
            setColumn(previous => previous?.x === x && previous.y === y &&
                previous.width === width && previous.height === height ? previous : { x, y, width, height });
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [hasSeatedCover, paneRef]);
    const { cover, reach } = resolvePageFloatingCover(reports, column);
    const value = React.useMemo(() => ({ cover, reach }), [cover, reach]);
    return <SessionCockpitPageFloatingCoverContext.Provider value={value}>{children}</SessionCockpitPageFloatingCoverContext.Provider>;
}

/** A retained body keeps the clearance of the physical column that presents it. */
export function useRetainedPageFloatingCoverNode(children: React.ReactNode): React.ReactElement {
    const value = React.useContext(SessionCockpitPageFloatingCoverContext);
    return React.useMemo(() => <SessionCockpitPageFloatingCoverContext.Provider value={value}>
        {children}
    </SessionCockpitPageFloatingCoverContext.Provider>, [children, value]);
}

/** One producer's report into a band, withdrawn on suppression or unmount. */
function useProducerBandReporter(report: SessionCockpitFloatingBottomChromeReporter, enabled: boolean): (height: number) => void {
    const producer = React.useId();
    React.useEffect(() => {
        if (!enabled) report(producer, 0);
        return () => report(producer, 0);
    }, [enabled, producer, report]);
    return React.useCallback((height: number) => {
        if (enabled) report(producer, Number.isFinite(height) ? Math.max(0, Math.round(height)) : 0);
    }, [enabled, producer, report]);
}

function roundedNonNegative(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export function SessionCockpitChromeRegistryProvider(props: Readonly<{ children: React.ReactNode }>) {
    const pet = useMountedMeasuredRect();
    const actionRail = useMountedMeasuredRect();
    const [bottomChromeHeight, setBottomChromeHeightState] = React.useState(0);
    const floatingBottomChrome = useProducerBand();
    const transcriptBottomClearance = useProducerBand();
    const pageFloatingCover = usePageFloatingCoverBand();
    const [composerChromeById, setComposerChromeById] = React.useState<Readonly<Record<string, SessionCockpitComposerChromeMeasurement>>>({});
    const [registrationStore] = React.useState(() => {
        let current: SessionCockpitChromeRegistration | null = null;
        const listeners = new Set<() => void>();
        return {
            get: () => current,
            subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            update: (next: (current: SessionCockpitChromeRegistration | null) => SessionCockpitChromeRegistration | null) => {
                const value = next(current);
                if (value === current) return;
                current = value;
                for (const listener of [...listeners]) listener();
            },
        };
    });
    const [dismissingSessionId, setDismissingSessionId] = React.useState<string | null>(null);
    const latestRegistrationRef = React.useRef<SessionCockpitChromeRegistration | null>(null);
    const latestRegistrationTokenRef = React.useRef(0);
    const mountedRef = React.useRef(true);

    React.useEffect(() => () => {
        mountedRef.current = false;
    }, []);

    const register = React.useCallback((nextRegistration: SessionCockpitChromeRegistration) => {
        const registrationToken = latestRegistrationTokenRef.current + 1;
        latestRegistrationTokenRef.current = registrationToken;
        latestRegistrationRef.current = nextRegistration;

        registrationStore.update((currentRegistration) => {
            if (
                currentRegistration?.sessionId === nextRegistration.sessionId
                && currentRegistration.serverId === nextRegistration.serverId
                && currentRegistration.activeSurface === nextRegistration.activeSurface
                && currentRegistration.terminalTabAvailable === nextRegistration.terminalTabAvailable
                && currentRegistration.openDetailsTabCount === nextRegistration.openDetailsTabCount
                && currentRegistration.pluginPlacements === nextRegistration.pluginPlacements
                && currentRegistration.catalog === nextRegistration.catalog
            ) {
                return currentRegistration;
            }

            return {
                sessionId: nextRegistration.sessionId,
                serverId: nextRegistration.serverId,
                activeSurface: nextRegistration.activeSurface,
                terminalTabAvailable: nextRegistration.terminalTabAvailable,
                openDetailsTabCount: nextRegistration.openDetailsTabCount,
                pluginPlacements: nextRegistration.pluginPlacements,
                catalog: nextRegistration.catalog,
                readColumn: column => {
                    const latest = latestRegistrationRef.current;
                    return latest?.sessionId === nextRegistration.sessionId && latest.serverId === nextRegistration.serverId
                        ? latest.readColumn(column)
                        : { present: false, visible: false, available: false, setVisible: () => {} };
                },
                switchSurface: (surface) => {
                    const latest = latestRegistrationRef.current;
                    if (latest?.sessionId !== nextRegistration.sessionId || latest.serverId !== nextRegistration.serverId) return;
                    return latest.switchSurface(surface);
                },
            };
        });

        return () => {
            queueMicrotask(() => {
                if (!mountedRef.current) return;
                if (latestRegistrationTokenRef.current !== registrationToken) return;

                latestRegistrationRef.current = null;
                registrationStore.update((currentRegistration) => (
                    currentRegistration?.sessionId === nextRegistration.sessionId
                        ? null
                        : currentRegistration
                ));
            });
        };
    }, [registrationStore]);

    const setBottomChromeHeight = React.useCallback((height: number) => {
        const nextHeight = Number.isFinite(height) ? Math.max(0, Math.round(height)) : 0;
        setBottomChromeHeightState((currentHeight) => (
            currentHeight === nextHeight ? currentHeight : nextHeight
        ));
    }, []);

    // Keyed by reporter, not a single slot: two composers are mounted at once while one session
    // slides out and the next slides in, and a single slot would let the outgoing screen's unmount
    // publish `0` over the incoming screen's real height.
    const reportComposerChromeHeight = React.useCallback((id: string, measurement: SessionCockpitComposerChromeMeasurement | null) => {
        setComposerChromeById((current) => {
            if (measurement === null) {
                if (!(id in current)) return current;
                const next = { ...current };
                delete next[id];
                return next;
            }
            const height = roundedNonNegative(measurement.height);
            const topFromBottom = roundedNonNegative(measurement.topFromBottom);
            const rightInset = roundedNonNegative(measurement.rightInset);
            const previous = current[id];
            const rect = measurement.rect;
            if (previous?.height === height && previous.topFromBottom === topFromBottom && previous.rightInset === rightInset
                && sameRect(previous.rect, rect)) return current;
            return { ...current, [id]: { height, topFromBottom, rightInset, rect } };
        });
    }, []);

    const composerChromeHeight = React.useMemo(() => {
        let tallest = 0;
        for (const { height } of Object.values(composerChromeById)) {
            if (height > tallest) tallest = height;
        }
        return tallest;
    }, [composerChromeById]);
    const composerChromeTop = React.useMemo(() => {
        let highest = 0;
        for (const { topFromBottom } of Object.values(composerChromeById)) {
            if (topFromBottom > highest) highest = topFromBottom;
        }
        return highest;
    }, [composerChromeById]);
    // While two composers are mounted (a session sliding in), the inset one wins: a float anchored to
    // it stays clear of a pane beside either column.
    const composerChromeRightInset = React.useMemo(() => {
        let widest = 0;
        for (const { rightInset } of Object.values(composerChromeById)) {
            if (rightInset > widest) widest = rightInset;
        }
        return widest;
    }, [composerChromeById]);
    const composerRects = React.useMemo(() => {
        const rects = Object.values(composerChromeById).flatMap(({ rect }) => rect ? [rect] : []);
        return rects.length > 0 ? rects : NO_COMPOSER_RECTS;
    }, [composerChromeById]);

    const dismissController = React.useMemo<SessionCockpitDismissController>(() => ({
        markDismissing: (sessionId) => {
            setDismissingSessionId((current) => (current === sessionId ? current : sessionId));
        },
        // Clearing is scoped to the matching session so a stale clear from a
        // previous screen can't drop the active dismiss flag.
        clearDismissing: (sessionId) => {
            setDismissingSessionId((current) => (current === sessionId ? null : current));
        },
    }), []);

    return (
        <SessionCockpitChromeRegisterContext.Provider value={register}>
            <SessionCockpitBottomChromeHeightSetterContext.Provider value={setBottomChromeHeight}>
                <SessionCockpitBottomChromeHeightContext.Provider value={bottomChromeHeight}>
                    <SessionCockpitFloatingBottomChromeReporterContext.Provider value={floatingBottomChrome.report}>
                        <SessionCockpitFloatingBottomChromeHeightContext.Provider value={floatingBottomChrome.height}>
                        <SessionCockpitTranscriptBottomClearanceReporterContext.Provider value={transcriptBottomClearance.report}>
                        <SessionCockpitTranscriptBottomClearanceContext.Provider value={transcriptBottomClearance.height}>
                        <SessionCockpitPageFloatingCoverReporterContext.Provider value={pageFloatingCover.report}>
                        <SessionCockpitPageFloatingCoverReportsContext.Provider value={pageFloatingCover.reports}>
                        <SessionCockpitPageFloatingCoverContext.Provider value={pageFloatingCover.value}>
                        <SessionCockpitShellBarHeightContext.Provider value={bottomChromeHeight}>
                            <SessionCockpitComposerChromeReporterContext.Provider value={reportComposerChromeHeight}>
                                <SessionCockpitComposerChromeHeightContext.Provider value={composerChromeHeight}>
                                <SessionCockpitComposerChromeTopContext.Provider value={composerChromeTop}>
                                <SessionCockpitComposerChromeRightInsetContext.Provider value={composerChromeRightInset}>
                                <SessionCockpitComposerRectsContext.Provider value={composerRects}>
                                    <SessionCockpitDismissControllerContext.Provider value={dismissController}>
                                        <SessionCockpitDismissingSessionIdContext.Provider value={dismissingSessionId}>
                                            <SessionCockpitChromeRegistrationContext.Provider value={registrationStore}>
                                                <SessionCockpitPetRectReporterContext.Provider value={pet.reporter}>
                                                    <SessionCockpitPetRectContext.Provider value={pet.rect}>
                                                        <SessionCockpitActionRailRectReporterContext.Provider value={actionRail.reporter}>
                                                            <SessionCockpitActionRailRectContext.Provider value={actionRail.rect}>
                                                                {props.children}
                                                            </SessionCockpitActionRailRectContext.Provider>
                                                        </SessionCockpitActionRailRectReporterContext.Provider>
                                                    </SessionCockpitPetRectContext.Provider>
                                                </SessionCockpitPetRectReporterContext.Provider>
                                            </SessionCockpitChromeRegistrationContext.Provider>
                                        </SessionCockpitDismissingSessionIdContext.Provider>
                                    </SessionCockpitDismissControllerContext.Provider>
                                </SessionCockpitComposerRectsContext.Provider>
                                </SessionCockpitComposerChromeRightInsetContext.Provider>
                                </SessionCockpitComposerChromeTopContext.Provider>
                                </SessionCockpitComposerChromeHeightContext.Provider>
                            </SessionCockpitComposerChromeReporterContext.Provider>
                        </SessionCockpitShellBarHeightContext.Provider>
                        </SessionCockpitPageFloatingCoverContext.Provider>
                        </SessionCockpitPageFloatingCoverReportsContext.Provider>
                        </SessionCockpitPageFloatingCoverReporterContext.Provider>
                        </SessionCockpitTranscriptBottomClearanceContext.Provider>
                        </SessionCockpitTranscriptBottomClearanceReporterContext.Provider>
                        </SessionCockpitFloatingBottomChromeHeightContext.Provider>
                    </SessionCockpitFloatingBottomChromeReporterContext.Provider>
                </SessionCockpitBottomChromeHeightContext.Provider>
            </SessionCockpitBottomChromeHeightSetterContext.Provider>
        </SessionCockpitChromeRegisterContext.Provider>
    );
}

/** In-app pet geometry only; an external desktop mascot window is a separate surface. */
export function useSessionCockpitPetRect(): FrameRect | null {
    return React.useContext(SessionCockpitPetRectContext);
}

export function useReportSessionCockpitPetRect(enabled: boolean): (rect: FrameRect | null) => void {
    return useMountedMeasuredRectReporter(React.useContext(SessionCockpitPetRectReporterContext), enabled);
}

/** The pane action rail's window rectangle (the session's tool rail): a floating companion keeps clear of it. */
export function useSessionCockpitActionRailRect(): FrameRect | null {
    return React.useContext(SessionCockpitActionRailRectContext);
}

export function useReportSessionCockpitActionRailRect(enabled: boolean): (rect: FrameRect | null) => void {
    return useMountedMeasuredRectReporter(React.useContext(SessionCockpitActionRailRectReporterContext), enabled);
}

/** The whole registration, for the app chrome that presents it. A Session view reads its own facts below. */
export function useSessionCockpitChromeRegistration(): SessionCockpitChromeRegistration | null {
    const store = React.useContext(SessionCockpitChromeRegistrationContext);
    return React.useSyncExternalStore(store.subscribe, store.get, store.get);
}

/**
 * Whether this Session's cockpit chrome offers a Terminal tab, as this Session last registered it. The chrome
 * names only the shown Session: another Session's show (a phone rail switch) leaves this answer as it was, so a
 * retained Session view renders neither when it is hidden nor when it is shown again with nothing changed.
 */
export function useSessionCockpitTerminalTabAvailable(sessionId: string): boolean {
    const store = React.useContext(SessionCockpitChromeRegistrationContext);
    const read = React.useMemo(() => {
        let own = false;
        return () => {
            const registration = store.get();
            if (registration?.sessionId === sessionId) own = registration.terminalTabAvailable;
            return own;
        };
    }, [sessionId, store]);
    return React.useSyncExternalStore(store.subscribe, read, read);
}

/** Reads the current registration when acting (a tap, a reveal), without following it. Its identity is stable. */
export function useReadSessionCockpitChromeRegistration(): () => SessionCockpitChromeRegistration | null {
    return React.useContext(SessionCockpitChromeRegistrationContext).get;
}

export function useSessionCockpitChromeRegister(): ((registration: SessionCockpitChromeRegistration) => () => void) {
    return React.useContext(SessionCockpitChromeRegisterContext);
}

export function useSessionCockpitBottomChromeHeight(): number {
    return React.useContext(SessionCockpitBottomChromeHeightContext);
}

export function useSessionCockpitBottomChromeHeightSetter(): (height: number) => void {
    return React.useContext(SessionCockpitBottomChromeHeightSetterContext);
}

/** Composer reservation; content lists still consume the bar alone. */
export function useSessionCockpitComposerBottomChromeHeight(): number {
    return useSessionCockpitBottomChromeHeight() + React.useContext(SessionCockpitFloatingBottomChromeHeightContext);
}

/**
 * How far the shell's floating bottom chrome covers a scrolling page: the tab bar plus the docked
 * floating band above it (the phone Voice Island). Both float over content and reserve nothing
 * themselves, so a page clears them here. A subtree whose screen already rebased the bar to zero
 * (the session screen lifts its own composer by the band) clears nothing, so the band is never
 * reserved twice.
 */
export function useSessionCockpitPageBottomClearance(): number {
    const bar = useSessionCockpitBottomChromeHeight();
    const floating = React.useContext(SessionCockpitFloatingBottomChromeHeightContext);
    const shellBar = React.useContext(SessionCockpitShellBarHeightContext);
    if (bar > 0) return bar + floating;
    return shellBar === 0 ? floating : 0;
}

/** What still floats over the bottom of a subtree: the tab bar and the band above it. */
export type SessionCockpitBottomChrome = Readonly<{ bar: number; floating: number }>;

/** For the content of a screen that keeps both clear itself: nothing inside, not even a composer, reserves them again. */
export const CLEARED_SESSION_COCKPIT_BOTTOM_CHROME: SessionCockpitBottomChrome = Object.freeze({ bar: 0, floating: 0 });

export function useSessionCockpitBottomChrome(): SessionCockpitBottomChrome {
    const bar = useSessionCockpitBottomChromeHeight();
    const floating = React.useContext(SessionCockpitFloatingBottomChromeHeightContext);
    return React.useMemo(() => ({ bar, floating }), [bar, floating]);
}

export function SessionCockpitBottomChromeProvider(props: React.PropsWithChildren<Readonly<{ value: SessionCockpitBottomChrome }>>) {
    return (
        <SessionCockpitBottomChromeHeightContext.Provider value={props.value.bar}>
            <SessionCockpitFloatingBottomChromeHeightContext.Provider value={props.value.floating}>
                {props.children}
            </SessionCockpitFloatingBottomChromeHeightContext.Provider>
        </SessionCockpitBottomChromeHeightContext.Provider>
    );
}

/** The shell withdraws its measured floating band on suppression, container change or unmount. */
export function useReportSessionCockpitFloatingBottomChromeHeight(enabled: boolean): (height: number) => void {
    return useProducerBandReporter(React.useContext(SessionCockpitFloatingBottomChromeReporterContext), enabled);
}

/** Space the transcript keeps after its last row so a floating companion resting above the composer never covers it. */
export function useSessionCockpitTranscriptBottomClearance(): number {
    return React.useContext(SessionCockpitTranscriptBottomClearanceContext);
}

/** A floating companion reports what it covers above the composer; withdrawn on suppression or unmount. */
export function useReportSessionCockpitTranscriptBottomClearance(enabled: boolean): (height: number) => void {
    return useProducerBandReporter(React.useContext(SessionCockpitTranscriptBottomClearanceReporterContext), enabled);
}

/** How far a floating card covers the bottom of the page, for the bars a page keeps above it. */
export function useSessionCockpitPageFloatingCover(): number {
    return React.useContext(SessionCockpitPageFloatingCoverContext).cover;
}

/** How far up a floating card and the frost over it reach: a scrolling page keeps this room after its last row. */
export function useSessionCockpitPageFloatingReach(): number {
    return React.useContext(SessionCockpitPageFloatingCoverContext).reach;
}

/**
 * A card floating over pages reports what it covers from the page's bottom edge, and how far its frost rises above
 * that; withdrawn on suppression or unmount.
 */
export function useReportSessionCockpitPageFloatingCover(enabled: boolean): (height: number, frost?: number, seat?: PageFloatingCoverSeat) => void {
    const report = React.useContext(SessionCockpitPageFloatingCoverReporterContext);
    const producer = React.useId();
    React.useEffect(() => {
        if (!enabled) report(producer, NO_PAGE_COVER);
        return () => report(producer, NO_PAGE_COVER);
    }, [enabled, producer, report]);
    return React.useCallback((height: number, frost = 0, seat?: PageFloatingCoverSeat) => {
        if (!enabled) return;
        const cover = roundedNonNegative(height);
        report(producer, cover === 0 ? NO_PAGE_COVER : { cover, reach: cover + roundedNonNegative(frost), seat });
    }, [enabled, producer, report]);
}

/**
 * Height of the tallest composer band currently floating above the bottom chrome, for overlays that
 * live outside the session screen and therefore cannot see it any other way.
 */
export function useSessionCockpitComposerChromeHeight(): number {
    return React.useContext(SessionCockpitComposerChromeHeightContext);
}

/**
 * Where the highest composer band starts, as a distance up from the window's bottom edge (0 when
 * none reported one). Window-space overlays need it: on desktop the workspace frame lifts the band
 * off the window edge, so its height alone does not say where it is.
 */
export function useSessionCockpitComposerChromeTop(): number {
    return React.useContext(SessionCockpitComposerChromeTopContext);
}

/**
 * Where the session column ends on the right: the composer band's right edge as a distance in from
 * the window's right edge (0 when unmeasured or none is on screen). A pane docked beside the column
 * (Info, Files) moves it; a floating companion anchored here moves with the column and never rests
 * over that pane.
 */
export function useSessionCockpitComposerChromeRightInset(): number {
    return React.useContext(SessionCockpitComposerChromeRightInsetContext);
}

/**
 * Where the composers on screen stand in the window, a docked New session card included: a companion that floats
 * anywhere over the app (the pet) rests clear of them.
 */
export function useSessionCockpitComposerRects(): readonly SessionCockpitComposerRect[] {
    return React.useContext(SessionCockpitComposerRectsContext);
}

/**
 * Publishes one composer's measured band to the shell — its height and, when the composer can
 * measure it, its top edge up from the window's bottom — and withdraws it on unmount.
 *
 * `enabled` is the caller's own answer to "is this a bottom-anchored app-shell composer": a composer
 * inside a modal is covered by the modal itself and must not push shell overlays around.
 *
 * `rect` is where it stands in the window. A card that floats over the page reports only that, with
 * no band of its own.
 */
export function useReportSessionCockpitComposerChromeHeight(enabled: boolean): (height: number | null, topFromBottom?: number, rightInset?: number, rect?: SessionCockpitComposerRect) => void {
    const id = React.useId();
    const report = React.useContext(SessionCockpitComposerChromeReporterContext);

    React.useEffect(() => {
        if (enabled) return;
        report(id, null);
    }, [enabled, id, report]);

    React.useEffect(() => () => {
        report(id, null);
    }, [id, report]);

    // `null` withdraws a composer that is mounted but not rendered (a hidden workspace screen).
    return React.useCallback((height: number | null, topFromBottom?: number, rightInset?: number, rect?: SessionCockpitComposerRect) => {
        if (!enabled) return;
        report(id, height === null ? null : { height, topFromBottom: topFromBottom ?? 0, rightInset: rightInset ?? 0, rect: rect ?? null });
    }, [enabled, id, report]);
}

export function useSessionCockpitDismissController(): SessionCockpitDismissController {
    return React.useContext(SessionCockpitDismissControllerContext);
}

export function useSessionCockpitDismissingSessionId(): string | null {
    return React.useContext(SessionCockpitDismissingSessionIdContext);
}

/** The live switcher shared values. The bar's gesture writes them; the panel and the session content read them. */
export function useSessionSwitcherState(): SessionSwitcherSharedState {
    return getSessionSwitcherState();
}
