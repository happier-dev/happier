import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Keyboard, Platform, TextInput, View, useWindowDimensions, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { VisibleModalIdContext } from '@/modal/context/ModalContentIdContext';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { HAPPIER_ICON_BUTTON_SIZE, resolveFloatingWindowRect, resolveHappierTitleRowInsetPx, type FrameRect } from '@happier-dev/plugin-ui/presentation';

import { useCurrentRoutePathnameSelector } from '@/components/appShell/workspace/currentRouteLocation';
import {
    claimSideChatCurrentUiRoute,
    readClaimedSideChatRenderer,
    readSideChatRendererBinding,
    readSideChatRendererId,
    subscribeSideChatRendererId,
} from '@/components/appShell/currentUiContext/sideChatCurrentUiRoute';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { AppShellTailSlot } from '@/components/navigation/shell/appShellTail';
import { DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX } from '@/components/navigation/shell/desktopChrome/desktopChromeMetrics';
import { useComposerKeyboardLayout } from '@/components/sessions/keyboardAvoidance';
import { resolveKeyboardHeightWithinScaffold } from '@/components/sessions/keyboardAvoidance/composerKeyboardGeometry';
import { ReportComposerBandHeightContext, ReportComposerBottomSheetHeightContext } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { findLast } from '@/utils/findLast';
import { appendHostComposerAttachment, useSideChatBodyTakenOver } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { useHorizontalSafeAreaContentPadding } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { DEFAULT_RIGHT_PREFERRED_PX, DEFAULT_SESSION_MIN_PX } from '@/components/ui/panels/paneBreakpoints';
import { NativeBackLayerBoundary } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { resolveOverlayPointerEvents } from '@/components/ui/overlays/resolveOverlayPointerEvents';
import { ResizableDockedPane } from '@/components/ui/panels/ResizableDockedPane';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { resolveVoicePresenceContentBottom, VOICE_ORB_Z_INDEX } from '@/components/voice/presence/voicePresenceGeometry';
import {
    useReportSessionCockpitComposerChromeHeight,
    useReportSessionCockpitPageFloatingCover,
    useSessionCockpitComposerChromeHeight,
    useSessionCockpitComposerChromeTop,
    useSessionCockpitPageBottomClearance,
    useSessionCockpitTranscriptBottomClearance,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { readDocumentFocusReturnTarget, readPressFocusReturnTarget, restoreFocusToBestTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import { Modal } from '@/modal';
import { resolveSideChatFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isSessionWriteKnownDenied } from '@/utils/sessions/deriveTranscriptInteraction';
import { useActiveServerAccountScopeLifetime, useSessionSelector } from '@/sync/store/hooks';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { isSessionRoutePathActive } from '@/sync/domains/session/sessionSurfaceVisibility';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { sync } from '@/sync/sync';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { EntityDragDropLayerProvider, TreeDropOutline, useEntityDragDropRuntime, useEntityDropDomBinding, useEntityDropTargetState,
    type WindowBounds } from '@/components/ui/treeDragDrop';
import { useOptionalWorkspaceNavigation, useWorkspaceRouterFacts, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { hrefForDestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { resolveWorkspaceDestinationEntityItem } from '@/components/appShell/workspace/workspaceEntitySource';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import type { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { placeSideChatDraft } from './sideChatDraftPlacement';
import { SideChatContext, SideChatDraftRecordContext, type SideChatTarget } from './SideChatProvider';
import {
    SideChatDockedContext,
    SideChatInFlowLauncherContext,
    SideChatLauncherReserveContext,
    SideChatLauncherSlotContext,
    type SideChatInFlowLauncher,
    useSideChatTitleRowClaims,
} from './sideChatLauncherReserve';
import { SideChatFloatingFrame } from './SideChatFloatingFrame';
import { SideChatAgentEditStrip } from './SideChatAgentEditStrip';
import { resolveSideChatFloatingMinHeight } from './sideChatFloatingMinHeight';
import { SIDE_CHAT_CONTEXT_CHIP_MIN_HEIGHT, SideChatContextChip, SideChatSessionContext, SideChatSheetGrabber, SideChatWindowSurface, SideChatWindowTitle, type SideChatDraftIdentity, type SideChatPinTitle } from './SideChatWindowChrome';
import { SIDE_CHAT_SHEET_LARGE as SHEET_LARGE, SIDE_CHAT_SHEET_MEDIUM as SHEET_MEDIUM, type SideChatSheetDetentChange } from './sideChatSheetDetent';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { isPresentedSideChatBody, registerSideChatActionOwner } from './sideChatActionOwner';
import { createSideChatLauncherDropTarget } from './sideChatEntityDrop';
import { subscribeSideChatSessionRetirement } from '@/sync/domains/session/sideChatDeviceState';
import { readSideChatDeviceState, saveSideChatDeviceState } from './sideChatDeviceState';
import { createSideChatPresentation, isSideChatBodyVisible, isSideChatOpenPresented, isSideChatOverlayPresented, readSideChatRecordMatch, sideChatFloatingDragLayer, type SideChat, type SideChatFrame, type SideChatOpenResult, type SideChatPlacement, type SideChatPresentation } from './sideChatPresentation';
import { openSideChatFromUi } from './openSideChatFromUi';
import { useSideChatSwitcherShortcut } from './useSideChatSwitcherShortcut';

const EMPTY_ADDRESSES: readonly SideChatTarget[] = Object.freeze([]);
type FrontDoorActionExecute = ReturnType<typeof createFrontDoorActionExecute>;
let cachedFrontDoorActionExecute: FrontDoorActionExecute | null = null;
async function loadFrontDoorActionExecute(): Promise<FrontDoorActionExecute> {
    if (cachedFrontDoorActionExecute) return cachedFrontDoorActionExecute;
    const mod = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    cachedFrontDoorActionExecute = mod.createFrontDoorActionExecute();
    return cachedFrontDoorActionExecute;
}
type SideChatWindowEntry = Readonly<{ sessionId: string; stagger: number }>;
const EMPTY_HOST_LAYOUT = Object.freeze({
    expandedDockSessionId: null as string | null,
    windows: Object.freeze([]) as readonly SideChatWindowEntry[],
});
const selectSideChatWorkspaceCatalog = (value: WorkspaceNavigationContextValue | null) => value?.catalog ?? null;
const noChanges = () => () => {};
const noRecord = () => null;

function sameWindowList(a: readonly SideChatWindowEntry[], b: readonly SideChatWindowEntry[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
        if (a[i]?.stagger !== b[i]?.stagger || a[i]?.sessionId !== b[i]?.sessionId) return false;
    }
    return true;
}

function readExpandedDockSessionId(chats: readonly SideChat[]): string | null {
    return chats.find(chat => chat.placement === 'docked' && !chat.collapsed)?.address.sessionId ?? null;
}

function useSideChatHostLayout(presentation: SideChatPresentation | null, desktop: boolean) {
    const cache = React.useRef(EMPTY_HOST_LAYOUT);
    const getSnapshot = React.useCallback(() => {
        if (!presentation) return EMPTY_HOST_LAYOUT;
        const chats = presentation.read();
        if (chats.length === 0) {
            cache.current = EMPTY_HOST_LAYOUT;
            return EMPTY_HOST_LAYOUT;
        }
        const expandedDockSessionId = desktop ? readExpandedDockSessionId(chats) : null;
        // Focus changes stacking without reordering mounted DOM nodes or a live pointer capture.
        const windows = chats.map(chat => ({ sessionId: chat.address.sessionId, stagger: chat.stagger }))
            .sort((a, b) => a.stagger - b.stagger);
        const previous = cache.current;
        if (previous.expandedDockSessionId === expandedDockSessionId
            && sameWindowList(previous.windows, windows)) {
            return previous;
        }
        const next = Object.freeze({ expandedDockSessionId, windows });
        cache.current = next;
        return next;
    }, [desktop, presentation]);
    return React.useSyncExternalStore(
        presentation?.subscribeLayout ?? presentation?.subscribe ?? noChanges,
        getSnapshot,
        () => EMPTY_HOST_LAYOUT,
    );
}

type SideChatWindowSlice = Readonly<{
    chat: SideChat;
    focused: boolean;
    dockWidth: number | undefined;
}>;

function useSideChatWindowSlice(
    presentation: SideChatPresentation,
    sessionId: string | null,
    docked: boolean,
): SideChatWindowSlice | null {
    const cache = React.useRef<SideChatWindowSlice | null>(null);
    const getSnapshot = React.useCallback((): SideChatWindowSlice | null => {
        if (sessionId === null) return null;
        const chats = presentation.read();
        const index = chats.findIndex(entry => entry.address.sessionId === sessionId);
        if (index < 0) return null;
        const chat = chats[index]!;
        const focused = index === chats.length - 1;
        const dockWidth = docked ? presentation.readDevice().dockWidth : undefined;
        const previous = cache.current;
        if (previous && previous.chat === chat
            && previous.focused === focused && previous.dockWidth === dockWidth) {
            return previous;
        }
        const next: SideChatWindowSlice = { chat, focused, dockWidth };
        cache.current = next;
        return next;
    }, [docked, presentation, sessionId]);
    const subscribe = React.useCallback(
        (listener: () => void) => sessionId === null ? noChanges() : presentation.subscribeWindow
            ? presentation.subscribeWindow(sessionId, listener)
            : presentation.subscribe(listener),
        [presentation, sessionId],
    );
    return React.useSyncExternalStore(subscribe, getSnapshot, () => null);
}
const CHAT_MIN_WIDTH = PAGE_LIST_METRICS.dialogWidthPx.default;
// The lab's 384px panel opens below the 96px header and reserves 80px below the canvas.
const FLOATING_WINDOW_WIDTH = 384;
const FLOATING_WINDOW_PAGE_HEADER = 96;
const FLOATING_WINDOW_FOOTER = 80;
/**
 * The launcher's hit area in the desktop title strip, as Voice's resting mic beside it: 6 px above stops at the window
 * edge, 4 below. It reaches its whole leading gap and none of the trailing one, which Voice's mic takes.
 */
const TITLE_STRIP_LAUNCHER_TARGET_EDGES_PX = { leading: 8, trailing: 0, top: 6, bottom: 4 } as const;
/** Elsewhere the launcher stands on the shell's one title row, level with the page header's trailing controls. */
const TITLE_ROW_LAUNCHER_TOP_PX = resolveHappierTitleRowInsetPx(HAPPIER_ICON_BUTTON_SIZE);
const NO_SHORTCUTS = Object.freeze({});
// The floating window's header is its drag handle; touch on a wide tablet browser must not pan the page instead.
const GRAB_CURSOR_STYLE = (Platform.OS === 'web' ? { cursor: 'grab', touchAction: 'none', userSelect: 'none' } : {}) as ViewStyle;

const SessionInPane = retryableLazy(() => import('@/components/sessions/panes/SessionInPane')
    .then(({ SessionInPane }) => ({ default: SessionInPane })));
const SideChatSwitcher = retryableLazy(() => import('./SideChatSwitcher')
    .then(({ SideChatSwitcher }) => ({ default: SideChatSwitcher })));
const SideChatDraft = retryableLazy(() => import('./SideChatDraft')
    .then(({ SideChatDraft }) => ({ default: SideChatDraft })));

type DesktopBreakpointStore = Readonly<{
    get: () => boolean;
    set: (next: boolean) => void;
    subscribe: (listener: () => void) => () => void;
}>;

function createDesktopBreakpointStore(initial: boolean): DesktopBreakpointStore {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
        get: () => value,
        set: (next: boolean) => {
            if (value === next) return;
            value = next;
            for (const listener of listeners) listener();
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

/**
 * Isolated leaf that reads `useWindowDimensions()` so pixel-by-pixel desktop window resizes
 * never re-render `SideChatHost` or the wrapped application tree while 0 Side Chats are open.
 */
const SideChatDesktopBreakpointSync = React.memo(function SideChatDesktopBreakpointSync(props: Readonly<{
    store: DesktopBreakpointStore;
    presentation: SideChatPresentation | null;
}>): null {
    const { width } = useWindowDimensions();
    const desktop = Platform.OS === 'web' && !isMobileLayoutWidth(width);
    // Sync synchronously during render if the breakpoint flipped so first paint matches (e.g. phone test mount),
    // and publish to subscribers + presentation in layout effect.
    const prevRef = React.useRef(desktop);
    if (prevRef.current !== desktop) prevRef.current = desktop;
    React.useLayoutEffect(() => {
        props.store.set(desktop);
        props.presentation?.setDesktop(desktop);
    }, [desktop, props.presentation, props.store]);
    return null;
});

function useSideChatViewport(): FrameRect {
    const { width, height } = useWindowDimensions();
    const insets = useChromeSafeAreaInsets();
    return React.useMemo<FrameRect>(() => ({
        x: insets.left, y: insets.top,
        width: Math.max(0, width - insets.left - insets.right),
        height: Math.max(0, height - insets.top - insets.bottom),
    }), [height, insets.bottom, insets.left, insets.right, insets.top, width]);
}

function useSideChatDockedViewport(): FrameRect {
    const { width } = useWindowDimensions();
    const insets = useChromeSafeAreaInsets();
    const availableWidth = Math.max(0, width - insets.left - insets.right);
    return React.useMemo<FrameRect>(() => ({
        x: 0, y: 0, width: availableWidth, height: 0,
    }), [availableWidth]);
}

function useSideChatPresentationHost(enabled: boolean, desktop: boolean) {
    const lifetime = useActiveServerAccountScopeLifetime(enabled);
    const desktopRef = React.useRef(desktop);
    desktopRef.current = desktop;
    const presentation = React.useMemo(() => lifetime ? createSideChatPresentation(
        lifetime.scope.serverId, desktopRef.current, readSideChatDeviceState(lifetime.scope),
        state => saveSideChatDeviceState(lifetime.scope, state),
    ) : null, [lifetime]);
    React.useLayoutEffect(() => presentation?.setDesktop(desktop), [desktop, presentation]);
    React.useLayoutEffect(() => {
        if (lifetime && presentation) return subscribeSideChatSessionRetirement(lifetime.scope, presentation.retireSession);
    }, [lifetime, presentation]);
    React.useLayoutEffect(() => {
        if (!lifetime || !presentation) return;
        let lastConnectedRendererId = readSideChatRendererId();
        let claimedPreviousRenderers = new Set<string>();
        return subscribeSideChatRendererId(rendererId => {
            if (!rendererId || rendererId === lastConnectedRendererId) return;
            if (!lifetime.isCurrent()) return;
            const reconnectFromRenderers = claimedPreviousRenderers;
            if (lastConnectedRendererId) reconnectFromRenderers.add(lastConnectedRendererId);
            lastConnectedRendererId = rendererId;
            claimedPreviousRenderers = new Set();

            const { sessions } = storage.getState();
            for (const { address } of presentation.read()) {
                const incumbent = readClaimedSideChatRenderer(sessions[address.sessionId]);
                if (!incumbent || !reconnectFromRenderers.has(incumbent)) continue;
                // The old renderer is still ours until its durable route is replaced.
                claimedPreviousRenderers.add(incumbent);
                void claimSideChatCurrentUiRoute({
                    ...lifetime.scope,
                    sessionId: address.sessionId,
                    reconnectFromRenderers,
                    isCallerCurrent: lifetime.isCurrent,
                });
            }
        });
    }, [lifetime, presentation]);
    return { lifetime, presentation };
}

function readSideChatRecordPin(session: Session | null | undefined): CurrentUiContextRecordRef | null | undefined {
    const ownerMetadata = session && readSessionOwnerMetadataView(session);
    return ownerMetadata ? ownerMetadata.sideChatUiRouteV1?.recordPin ?? null : undefined;
}

function readSavedSideChatRecord({ sessionId }: SideChatTarget): CurrentUiContextRecordRef | undefined {
    return readSideChatRecordPin(storage.getState().sessions[sessionId]) ?? undefined;
}

function selectSideChatRecordBinding(session: Session | null) {
    return { savedPin: readSideChatRecordPin(session), writeDenied: isSessionWriteKnownDenied(session) };
}

type SwitcherAnchor = React.RefObject<unknown>;
type SwitcherRecordDraft = Readonly<{ draftId: string; record: CurrentUiContextRecordRef }>;
type ToggleSwitcher = (anchor: SwitcherAnchor, origin?: FocusReturnTarget, fromDraft?: boolean) => void;
type SeededDraft = Parameters<NonNullable<React.ContextType<typeof SideChatContext>>['openDraft']>[1];
type ActiveSideChatDraft = Readonly<{
    owner: SideChatPresentation;
    seed: SeededDraft;
    frame: SideChatFrame;
    phoneOriginSessionId?: string;
    coveredBy?: string;
    identity?: SideChatDraftIdentity;
    /** Minimized to its bar at the foot of the window; the draft stays mounted behind it. */
    collapsed?: boolean;
}>;

export function SideChatHost({ enabled, children }: React.PropsWithChildren<{ enabled: boolean }>): React.ReactElement {
    const desktopStore = React.useMemo(() => {
        const initialWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1024;
        return createDesktopBreakpointStore(Platform.OS === 'web' && !isMobileLayoutWidth(initialWidth));
    }, []);
    const desktop = React.useSyncExternalStore(desktopStore.subscribe, desktopStore.get, desktopStore.get);
    const desktopRef = React.useRef(desktop);
    desktopRef.current = desktop;
    const { lifetime, presentation } = useSideChatPresentationHost(enabled, desktop);
    const layout = useSideChatHostLayout(presentation, desktop);
    const launcher = React.useRef<View>(null);
    const [dockHost, setDockHost] = React.useState<HTMLElement | null>(null);
    const attachDockHost = React.useCallback((node: unknown) => setDockHost(node as HTMLElement | null), []);
    const [barHost, setBarHost] = React.useState<HTMLElement | null>(null);
    const attachBarHost = React.useCallback((node: unknown) => setBarHost(node as HTMLElement | null), []);
    // A desktop window's title strip offers the launcher a place in its trailing controls, before Voice.
    const [launcherSlot, setLauncherSlot] = React.useState<HTMLElement | null>(null);
    const attachLauncherSlot = React.useCallback((node: unknown) => setLauncherSlot(node as HTMLElement | null), []);
    const launcherControl = React.useRef<FocusReturnTarget>(null);
    const registerLauncherControl = React.useCallback((target: FocusReturnTarget) => { launcherControl.current = target; }, []);
    const focusOrigin = React.useRef<FocusReturnTarget>(null);
    const switcherOrigin = React.useRef<{ owner: SideChatPresentation; target: FocusReturnTarget } | null>(null);
    const [switcher, setSwitcher] = React.useState<{ owner: SideChatPresentation; anchor: SwitcherAnchor; recordDraft?: SwitcherRecordDraft } | null>(null);
    const [draft, setDraft] = React.useState<ActiveSideChatDraft | null>(null);
    const uiContext = useOptionalCurrentUiContextReader();
    const draftPresented = React.useRef<typeof draft>(null);
    const activeSwitcher = switcher && switcher.owner === presentation ? switcher : null;
    const activeDraft = draft?.owner === presentation ? draft : null;
    React.useLayoutEffect(() => { draftPresented.current = activeDraft; }, [activeDraft]);
    // OF-5: one expanded transient overlay on a phone. While the switcher's sheet is up, the chat or draft sheet
    // steps aside, still mounted, and comes back at the same detent when it closes.
    const phoneSwitcherOpen = !desktop && activeSwitcher !== null;
    const draftCovered = activeDraft?.coveredBy !== undefined && layout.windows.some(window => window.sessionId === activeDraft.coveredBy);
    // A phone has no minimized draft: the fold is a desktop window's, and the draft returns as its sheet.
    const draftCollapsed = desktop && activeDraft?.collapsed === true;
    const phoneOriginSessionId = activeDraft?.phoneOriginSessionId;
    const draftOffScreen = useCurrentRoutePathnameSelector(React.useCallback(
        pathname => !desktop && phoneOriginSessionId !== undefined && !isSessionRoutePathActive(pathname, phoneOriginSessionId),
        [desktop, phoneOriginSessionId],
    ));
    const draftVisible = activeDraft !== null && !draftCovered && !draftCollapsed && !draftOffScreen;
    const draftDocked = draftVisible && desktop && activeDraft.frame.placement === 'docked';
    const isWindowPresented = useEventCallback((chat: SideChat) =>
        !phoneSwitcherOpen && (desktop ? !draftDocked || chat.placement !== 'docked' || chat.collapsed : !draftVisible));

    const closeSwitcher = React.useCallback(() => {
        switcherOrigin.current = null;
        setSwitcher(null);
    }, []);
    const toggleSwitcher = React.useCallback((anchor: SwitcherAnchor = launcher, origin?: FocusReturnTarget, fromDraft = false) => {
        if (!presentation || !lifetime?.isCurrent()) return;
        switcherOrigin.current = { owner: presentation, target: origin
            ?? (typeof document === 'undefined' ? null : readDocumentFocusReturnTarget(document))
            ?? launcherControl.current };
        const seed = fromDraft ? draftPresented.current?.seed : undefined;
        const draftId = seed?.params.draftId;
        const record = seed?.recordRef;
        const recordDraft = typeof draftId === 'string' && record ? { draftId, record } : undefined;
        setSwitcher(current => current?.owner === presentation && current.anchor === anchor
            ? null : { owner: presentation, anchor, recordDraft });
    }, [lifetime, presentation]);
    const toggleFromShell = React.useCallback(() => toggleSwitcher(), [toggleSwitcher]);
    useSideChatSwitcherShortcut(presentation ? toggleFromShell : undefined);
    const coverDraft = React.useCallback((openingDraft: ActiveSideChatDraft | null, sessionId: string) => {
        if (!openingDraft) return;
        setDraft(current => current?.owner === openingDraft.owner && current.frame.stagger === openingDraft.frame.stagger
            && current.coveredBy !== sessionId ? { ...current, coveredBy: sessionId } : current);
    }, []);
    const placeChat = React.useCallback<SideChatPresentation['place']>((...request) => {
        if (!presentation?.place(...request)) return false;
        const [sessionId, placement] = request;
        const current = draftPresented.current;
        if (placement === 'docked' && current?.frame.placement === 'docked'
            && readExpandedDockSessionId(presentation.read()) === sessionId) coverDraft(current, sessionId);
        return true;
    }, [coverDraft, presentation]);
    const claimRecord = React.useCallback(async (
        target: SideChatTarget, pin: CurrentUiContextRecordRef | undefined, isCurrent: () => boolean,
        preserveExistingRecordPin?: boolean,
    ) => {
        if (!lifetime) return { status: 'unavailable' as const, reason: 'side_chat_scope_retired' };
        const session = storage.getState().sessions[target.sessionId];
        // Recipients may read the Session but cannot write its owner's private routing metadata.
        if (session && !isSessionAccessOwner(session.access, session.accessLevel)) return null;
        return claimSideChatCurrentUiRoute({
            ...target, accountId: lifetime.scope.accountId, recordPin: pin, preserveExistingRecordPin, isCallerCurrent: isCurrent,
        });
    }, [lifetime]);
    const open = React.useCallback(async (
        target: SideChatTarget,
        recordRef?: CurrentUiContextRecordRef,
        isCallerCurrent: () => boolean = () => true,
        requireSavedRecord?: true,
    ): Promise<SideChatOpenResult> => {
        if (!presentation || !lifetime || !areServerProfileIdentifiersEquivalent(target.serverId, lifetime.scope.serverId)) {
            return { status: 'unavailable', reason: 'side_chat_target_unavailable' };
        }
        const address = normalizeSessionAddress(lifetime.scope.serverId, target.sessionId);
        if (!address) return { status: 'unavailable', reason: 'side_chat_target_unavailable' };
        const origin = (switcherOrigin.current?.owner === presentation ? switcherOrigin.current.target : null)
            ?? (typeof document === 'undefined' ? TextInput.State?.currentlyFocusedInput?.() ?? null : readDocumentFocusReturnTarget(document));
        const isCurrent = () => lifetime.isCurrent() && isCallerCurrent();
        const openingDraft = draftPresented.current;
        const fromOutsideOverlay = !isSideChatOverlayPresented(presentation.read(), openingDraft !== null);
        const result = await presentation.openExisting(address, recordRef, {
            isCurrent,
            resolve: async ({ sessionId, serverId }) => {
                const hydrated = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
                    serverId, forceRefresh: true, scopeCurrentness: isCurrent,
                });
                if (hydrated.kind === 'available') return null;
                return hydrated.kind === 'awaiting_push' ? hydrated.errorCode : hydrated.errorCode ?? hydrated.cause;
            },
            claim: (target, pin) => claimRecord(target, pin, isCurrent, requireSavedRecord),
            readSavedRecord: readSavedSideChatRecord,
            readCurrentRouteClaim: ({ sessionId }) => readSideChatRendererBinding(
                readClaimedSideChatRenderer(storage.getState().sessions[sessionId]), readSideChatRendererId(),
            ),
        });
        if (isSideChatOpenPresented(result)) {
            if (fromOutsideOverlay) focusOrigin.current = origin;
            coverDraft(openingDraft, address.sessionId);
            closeSwitcher();
        }
        return result;
    }, [claimRecord, closeSwitcher, coverDraft, lifetime, presentation]);
    const openDraft = React.useCallback((scope: ServerAccountScope, seed: SeededDraft, followSessionRoute = false) => {
        if (!presentation || !lifetime?.isCurrent() || !areServerAccountScopesEqual(scope, lifetime.scope)) return false;
        if (!isSideChatOverlayPresented(presentation.read(), draftPresented.current !== null)) {
            focusOrigin.current = (switcherOrigin.current?.owner === presentation ? switcherOrigin.current.target : null)
                ?? (typeof document === 'undefined'
                    ? TextInput.State?.currentlyFocusedInput?.() ?? null : readDocumentFocusReturnTarget(document));
        }
        const sessionAddress = uiContext?.readCurrentSessionAddress?.() ?? null;
        const params = placeSideChatDraft(scope, sessionAddress, seed.params);
        setDraft({ owner: presentation, seed: { ...seed, params }, frame: presentation.createFrame(),
            phoneOriginSessionId: followSessionRoute && !desktopRef.current ? sessionAddress?.sessionId : undefined });
        closeSwitcher();
        return true;
    }, [closeSwitcher, lifetime, presentation, uiContext]);
    const openNew = React.useCallback((recordRef?: CurrentUiContextRecordRef) => {
        if (lifetime) openDraft(lifetime.scope, { params: {}, recordRef }, recordRef === undefined);
    }, [lifetime, openDraft]);
    const restoreDraft = React.useCallback((current: ActiveSideChatDraft) => {
        const { owner, frame } = current;
        const raised = frame.placement === 'floating' ? owner.raiseFrame(frame) : frame;
        setDraft(draft => draft?.owner === owner && draft.frame.stagger === frame.stagger
            && (draft.collapsed || draft.coveredBy !== undefined || draft.frame.zOrder !== raised.zOrder) ? {
                ...draft, collapsed: false, coveredBy: undefined,
                frame: raised === frame ? draft.frame : { ...draft.frame, zOrder: raised.zOrder },
            } : draft);
    }, []);
    const resumeDraft = React.useCallback((scope: ServerAccountScope, draftId: string) => {
        const current = draftPresented.current;
        if (!lifetime?.isCurrent() || !areServerAccountScopesEqual(scope, lifetime.scope)
            || !current || current.owner !== presentation || current.seed?.params.draftId !== draftId) return false;
        restoreDraft(current);
        closeSwitcher();
        return true;
    }, [closeSwitcher, lifetime, presentation, restoreDraft]);
    const closeNew = React.useCallback(() => {
        setDraft(null);
        restoreFocusToBestTarget({ current: focusOrigin.current }, launcherControl);
    }, []);
    const draftWindowId = activeDraft?.frame.stagger;
    const reportDraftAgent = React.useCallback((agentId: string | null, label: string | null, machineId: string | null) => {
        setDraft(current => {
            if (!current || current.owner !== presentation || current.frame.stagger !== draftWindowId) return current;
            const previous = current.identity;
            if (previous && previous.agentId === agentId && previous.label === label && previous.machineId === machineId) return current;
            return { ...current, identity: { agentId, label, machineId } };
        });
    }, [draftWindowId, presentation]);
    const handoffNew = React.useCallback((target: SideChatTarget) => {
        const current = draftPresented.current;
        if (!current || current.owner !== presentation || current.frame.stagger !== draftWindowId || !lifetime?.isCurrent()) return;
        if (!current.owner.open(target, current.seed.recordRef, current.frame)) return;
        setDraft(null);
        current.seed.onCreated?.(target);
    }, [draftWindowId, lifetime, presentation]);
    const placeDraft = useEventCallback((placement: SideChatPlacement, options?: { remember: boolean }) => {
        const current = draftPresented.current;
        if (!desktopRef.current || !current || current.owner !== presentation) return false;
        const { owner, frame } = current;
        if (options?.remember !== false) owner.choosePlacement(placement);
        setDraft(draft => draft?.owner === owner && draft.frame.stagger === frame.stagger
            ? { ...draft, frame: { ...draft.frame, placement } } : draft);
        return true;
    });
    const placeActionDraft = React.useCallback((placement: SideChatPlacement) =>
        placeDraft(placement, { remember: false }), [placeDraft]);
    const commitDraftRect = React.useCallback((rect: FrameRect) => {
        setDraft(current => current?.owner === presentation && current.frame.stagger === draftWindowId
            ? { ...current, frame: { ...current.frame, rect } } : current);
    }, [draftWindowId, presentation]);
    const reclaim = React.useCallback(async (chat: SideChat) => {
        if (!lifetime?.isCurrent()) return;
        const result = await claimSideChatCurrentUiRoute({
            ...chat.address, accountId: lifetime.scope.accountId, reclaim: true,
        });
        if (!lifetime.isCurrent()) return;
        if (result.status === 'applied') {
            presentation?.updateSessionBinding(chat.address.sessionId, { routeClaim: result });
        } else {
            Modal.alert(t('sideChat.reclaim'), resolveSideChatFailureMessage(result.reason));
        }
    }, [lifetime, presentation]);
    const restoreOpener = React.useCallback(() => {
        restoreFocusToBestTarget({ current: focusOrigin.current }, launcherControl);
    }, []);
    // ⌥⌘J moves the front window between Dock and Float, as its header control does; a phone has one sheet.
    const toggleFrontPlacement = React.useCallback(() => {
        if (!presentation || !desktopRef.current) return;
        const current = draftPresented.current;
        const draftFrame = draftVisible && current?.owner === presentation ? current.frame : null;
        const front = findLast(presentation.read(), chat => isPresentedSideChatBody(chat, isWindowPresented));
        const flip = (placement: SideChatPlacement) => placement === 'floating' ? 'docked' : 'floating';
        if (draftFrame && (!front || draftFrame.zOrder >= front.zOrder)) placeDraft(flip(draftFrame.placement));
        else if (front) placeChat(front.address.sessionId, flip(front.placement));
    }, [draftVisible, isWindowPresented, placeChat, placeDraft, presentation]);
    useKeyboardShortcutHandlers(React.useMemo(() => presentation && desktop
        ? { 'sideChat.window.togglePlacement': toggleFrontPlacement } : NO_SHORTCUTS, [desktop, presentation, toggleFrontPlacement]));
    const setDraftCollapsed = React.useCallback((collapsed: boolean) => {
        const current = draftPresented.current;
        if (!desktopRef.current || !current || current.owner !== presentation) return false;
        if (!collapsed) {
            restoreDraft(current);
        } else {
            setDraft(draft => draft && draft.owner === presentation && draft.frame.stagger === current.frame.stagger
                && !draft.collapsed ? { ...draft, collapsed: true } : draft);
            restoreOpener();
        }
        return true;
    }, [presentation, restoreDraft, restoreOpener]);
    const minimizeChat = React.useCallback((sessionId: string) => {
        presentation?.collapse(sessionId);
        if (!desktopRef.current) Keyboard.dismiss();
        restoreOpener();
    }, [presentation, restoreOpener]);
    const close = React.useCallback((sessionId: string) => {
        if (!presentation || !lifetime?.isCurrent()) return;
        presentation.close(sessionId);
        if (!desktopRef.current) Keyboard.dismiss();
        restoreOpener();
    }, [lifetime, presentation, restoreOpener]);
    const focusWindow = useEventCallback((sessionId: string | null) => {
        if (!presentation) return;
        const current = draftPresented.current;
        const floatingDraft = draftVisible && current?.frame.placement === 'floating' ? current : null;
        if (sessionId !== null) {
            presentation.focus(sessionId, floatingDraft?.frame.zOrder);
        } else if (floatingDraft) {
            const raised = presentation.raiseFrame(floatingDraft.frame);
            if (raised === floatingDraft.frame) return;
            setDraft(draft => draft?.owner === presentation && draft.frame.stagger === raised.stagger
                ? { ...draft, frame: { ...draft.frame, zOrder: raised.zOrder } } : draft);
        }
    });
    const draftRecordRef = activeDraft?.seed.recordRef ?? null;
    const value = React.useMemo(() => lifetime && presentation ? {
        serverId: lifetime.scope.serverId, presentation, open, openDraft, resumeDraft, toggleSwitcher,
    } : null, [lifetime, presentation, open, openDraft, resumeDraft, toggleSwitcher]);
    const openActionDraft = React.useCallback((options: Readonly<{ draftId: string; recordRef?: CurrentUiContextRecordRef }>) => (
        lifetime ? openDraft(lifetime.scope, {
            params: { draftId: options.draftId },
            recordRef: options.recordRef,
        }) : false
    ), [lifetime, openDraft]);
    React.useLayoutEffect(() => lifetime && presentation
        ? registerSideChatActionOwner({ lifetime,
            presentation: { ...presentation, place: placeChat, focus: focusWindow, collapse: minimizeChat },
            open, openDraft: openActionDraft, placeDraft: placeActionDraft, setDraftCollapsed, close, isWindowPresented }) : undefined,
    [lifetime, presentation, open, openActionDraft, placeActionDraft, setDraftCollapsed, close, isWindowPresented, placeChat, focusWindow, minimizeChat]);
    const pointer = resolveOverlayPointerEvents('box-none');
    const pressLauncher = React.useCallback(
        (event: Parameters<typeof readPressFocusReturnTarget>[0]) => toggleSwitcher(launcher, readPressFocusReturnTarget(event)),
        [toggleSwitcher],
    );
    const launcherExpanded = activeSwitcher !== null;
    // The launcher stands in the title strip whenever the shell draws one, a narrow (zoomed) desktop window's too; a
    // phone page that draws its own title row claims it for that row (R4-11).
    const inTitleStrip = launcherSlot !== null;
    const phoneLauncher = !desktop && !inTitleStrip;
    // Outside the strip it floats over the page's corner at any width, a phone held sideways too, so headers keep room.
    const titleRow = useSideChatTitleRowClaims(Boolean(presentation && lifetime && phoneLauncher));
    const titleRowClaimant = titleRow.claimant;
    const inTitleRow = titleRowClaimant !== null;
    const launcherButton = React.useMemo(() => presentation && lifetime ? <SideChatLauncherButton
        launcherRef={launcher}
        scope={lifetime.scope}
        isScopeCurrent={lifetime.isCurrent}
        onPress={pressLauncher}
        controlRef={registerLauncherControl}
        expanded={launcherExpanded}
        inTitleStrip={inTitleStrip}
        inTitleRow={inTitleRow}
    /> : null, [inTitleRow, inTitleStrip, launcherExpanded, lifetime, presentation, pressLauncher, registerLauncherControl]);
    const inFlowLauncher = React.useMemo<SideChatInFlowLauncher | null>(() => !phoneLauncher ? null : {
        claim: titleRow.claim,
        claimant: titleRowClaimant,
        launcher: titleRowClaimant === null ? null : launcherButton,
    }, [launcherButton, phoneLauncher, titleRow.claim, titleRowClaimant]);
    const draftWithdrawn = draftCovered || phoneSwitcherOpen || draftCollapsed || draftOffScreen;
    const draftContent = activeDraft && lifetime ? <React.Suspense fallback={null}>
        <SideChatDraft scope={lifetime.scope} params={activeDraft.seed.params} recordPin={activeDraft.seed.recordRef}
            onCreated={handoffNew} onComposerAgentChange={reportDraftAgent} withdrawn={draftWithdrawn} />
    </React.Suspense> : null;
    const sideChatDocked = draftDocked || layout.expandedDockSessionId !== null;

    return <SideChatContext.Provider value={value}><SideChatDraftRecordContext.Provider value={draftRecordRef}>
        <SideChatDesktopBreakpointSync store={desktopStore} presentation={presentation} />
        <View style={styles.shell}>
            <View style={styles.columns}>
                {/* The launcher belongs to the page column: a docked or draft column beside it, or a floating window over
                    it, keeps its own header controls on top (W5 Chromium hit-tested the docked Close to the launcher). */}
                <View style={styles.page} testID="side-chat-page">
                    <SideChatDockedContext.Provider value={sideChatDocked}>
                        <SideChatLauncherSlotContext.Provider value={attachLauncherSlot}>
                            <SideChatLauncherReserveBoundary reserveActive={Boolean(presentation && lifetime && !inTitleStrip)}>
                                <SideChatInFlowLauncherContext.Provider value={inFlowLauncher}>
                                    {children}
                                </SideChatInFlowLauncherContext.Provider>
                            </SideChatLauncherReserveBoundary>
                        </SideChatLauncherSlotContext.Provider>
                    </SideChatDockedContext.Provider>
                    {launcherButton !== null && titleRowClaimant === null ? <AppShellTailSlot host={launcherSlot}>
                        {launcherButton}
                    </AppShellTailSlot> : null}
                </View>
                {desktop ? <View ref={attachDockHost} style={styles.dockHost} /> : null}
            </View>
            {presentation && lifetime ? <>
                <View pointerEvents={pointer.nativePointerEvents} style={[styles.floatLayer, pointer.webStyle]} testID="side-chat-overlay">
                    {desktop ? <SideChatBarStack attach={attachBarHost} /> : null}
                    {layout.windows.length > 0 || activeDraft ? <SideChatActiveOverlay
                        presentation={presentation}
                        scope={lifetime.scope}
                        layout={layout}
                        dockHost={dockHost}
                        barHost={barHost}
                        desktop={desktop}
                        toggleSwitcher={toggleSwitcher}
                        minimizeChat={minimizeChat}
                        placeChat={placeChat}
                        openChat={open}
                        closeChat={close}
                        focusWindow={focusWindow}
                        reclaim={reclaim}
                        withdrawPhoneSession={phoneSwitcherOpen || draftVisible}
                        draftDocked={draftDocked}
                        draft={activeDraft}
                        draftContent={draftContent}
                        draftWithdrawn={draftWithdrawn}
                        placeDraft={placeDraft}
                        commitDraftRect={commitDraftRect}
                        setDraftCollapsed={setDraftCollapsed}
                        closeNew={closeNew}
                    /> : null}
                </View>
                {activeSwitcher ? <OpenSideChatSwitcher anchor={activeSwitcher.anchor} close={closeSwitcher}
                    presentation={presentation} scope={lifetime.scope}
                    recordDraft={activeSwitcher.recordDraft} onNew={openNew} /> : null}
            </> : null}
        </View>
    </SideChatDraftRecordContext.Provider></SideChatContext.Provider>;
}

/** Isolated leaves so safe-area inset or theme updates never re-render `SideChatHost` or re-run host layout selectors. */
const SideChatLauncherReserveBoundary = React.memo(function SideChatLauncherReserveBoundary(props: React.PropsWithChildren<{
    reserveActive: boolean;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const reservePx = props.reserveActive ? HAPPIER_ICON_BUTTON_SIZE + theme.space.s2 : 0;
    return <SideChatLauncherReserveContext.Provider value={reservePx}>
        {props.children}
    </SideChatLauncherReserveContext.Provider>;
});

const LAUNCHER_DROP_KINDS = Object.freeze(['session'] as const);
const LAUNCHER_DROP_OUTLINE_STYLE = Object.freeze({ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, pointerEvents: 'none' } as const);

/** The launcher's drop place; only this leaf subscribes to admission, so pointer frames never rerender the host. */
const SideChatLauncherDropTarget = React.memo(function SideChatLauncherDropTarget(props: Readonly<{
    targetId: string;
    scope: ServerAccountScope;
    isScopeCurrent: () => boolean;
    bounds: () => WindowBounds | null;
    measure: () => Promise<void>;
}>): React.ReactElement | null {
    const runtime = useEntityDragDropRuntime();
    const routerFacts = useWorkspaceRouterFacts();
    const optionalCatalog = useOptionalWorkspaceNavigation(selectSideChatWorkspaceCatalog);
    const catalog = routerFacts?.catalog ?? optionalCatalog;
    const resolveWorkspaceTab = React.useMemo(() => {
        if (!routerFacts || !catalog) return undefined;
        return (tabId: string) => {
            const workspaceNav = routerFacts.read();
            const tab = workspaceNav.state.tabs[tabId];
            if (!tab) return null;
            const href = hrefForDestinationRef(catalog, tab.target);
            return resolveWorkspaceDestinationEntityItem({
                href, scope: props.scope, catalog, resolvedRef: tab.target,
            });
        };
    }, [catalog, props.scope, routerFacts]);
    const executeAction = React.useCallback<(...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>>(
        async (...args) => {
            const execute = await loadFrontDoorActionExecute();
            return execute(...args);
        },
        [],
    );
    const target = React.useMemo(() => createSideChatLauncherDropTarget({
        id: props.targetId, scope: props.scope, getBounds: props.bounds, measureBounds: props.measure,
        isCurrent: props.isScopeCurrent, executeAction, resolveWorkspaceTab,
    }), [executeAction, props.bounds, props.isScopeCurrent, props.measure, props.scope, props.targetId, resolveWorkspaceTab]);
    React.useEffect(() => runtime.registerTarget(target), [runtime, target]);
    const snapshot = useEntityDropTargetState(runtime, props.targetId);
    const visual = React.useMemo(() => ({ kind: 'outline' as const, targetId: props.targetId }), [props.targetId]);
    return snapshot?.admission?.status === 'allowed' && snapshot.phase === 'carrying'
        ? <TreeDropOutline visual={visual} style={LAUNCHER_DROP_OUTLINE_STYLE} /> : null;
});

const SideChatLauncherButton = React.memo(function SideChatLauncherButton(props: Readonly<{
    launcherRef: React.RefObject<View | null>;
    scope: ServerAccountScope;
    isScopeCurrent: () => boolean;
    onPress: (event: Parameters<typeof readPressFocusReturnTarget>[0]) => void;
    controlRef: (target: FocusReturnTarget) => void;
    expanded: boolean;
    /** In the desktop title strip's own flow, before Voice; otherwise it floats in the page column's top corner. */
    inTitleStrip: boolean;
    /** In a phone page's own title row, its last trailing control (`SideChatTitleRowLauncherSlot`), in that row's flow. */
    inTitleRow?: boolean;
}>): React.ReactElement {
    const { top: topInset } = useChromeSafeAreaInsets();
    // The App's root already keeps the page column inside the side insets of a phone held sideways.
    const { paddingRight: sideInset } = useHorizontalSafeAreaContentPadding();
    const { theme } = useUnistyles();
    const { inTitleStrip, inTitleRow = false } = props;
    // On a device, a page such as Settings draws its sheets inside itself, where the floating launcher would stand on them.
    const underDialog = React.useContext(VisibleModalIdContext) !== null && Platform.OS !== 'web';
    const launcherStyle = React.useMemo(
        () => inTitleStrip ? styles.launcherInTitleStrip
            : inTitleRow ? undefined
            : [styles.launcher, { top: topInset + TITLE_ROW_LAUNCHER_TOP_PX, right: sideInset + theme.space.s8 },
                underDialog ? styles.launcherUnderDialog : null],
        [inTitleRow, inTitleStrip, sideInset, theme.space.s8, topInset, underDialog],
    );
    // A Session dragged onto the launcher opens in Side Chat; the switcher and menu stay the keyboard path.
    const runtime = useEntityDragDropRuntime();
    const targetId = React.useId();
    const host = React.useRef<View | null>(null);
    const hostBounds = useDragSessionWindowBounds(runtime, host);
    const dropDomOptions = React.useMemo(() => ({ captureKinds: LAUNCHER_DROP_KINDS, beforeRelease: hostBounds.invalidate }), [hostBounds.invalidate]);
    const dropRef = useEntityDropDomBinding(runtime, dropDomOptions);
    const { launcherRef } = props;
    const attach = React.useCallback((node: View | null) => {
        launcherRef.current = node;
        host.current = node;
        hostBounds.invalidate();
        dropRef(node);
    }, [dropRef, hostBounds, launcherRef]);
    return <View ref={attach} collapsable={false} style={launcherStyle} onLayout={hostBounds.onLayout}>
        {/* A top-bar control like its neighbours: the plain chrome square and glyph ink, never a filled disc. */}
        <IconButton variant="plain" size={HAPPIER_ICON_BUTTON_SIZE}
            icon={<ChromeGlyph name="sparkle" size={inTitleStrip ? DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX : ICON_SIZE.md} />}
            interactiveTargetEdgesPx={inTitleStrip ? TITLE_STRIP_LAUNCHER_TARGET_EDGES_PX : undefined}
            accessibilityLabel={t('sideChat.openSwitcher')} tooltip={t('sideChat.openSwitcher')} tooltipPlacement="bottom"
            onPress={props.onPress}
            controlRef={props.controlRef} expanded={props.expanded} hasPopup="dialog"
            shortcutCommandId="sideChat.switcher.open" testID="side-chat-launcher" />
        <SideChatLauncherDropTarget targetId={targetId} scope={props.scope} isScopeCurrent={props.isScopeCurrent} bounds={hostBounds.getBounds} measure={hostBounds.measure} />
    </View>;
});

/**
 * What of a Side Chat keeps clear of what floats over the window (the companion pet, a notice): the foot of its frame,
 * where its composer stands, or its minimized bar, as a docked New session card reports its own seat. `null` while the
 * frame isn't on screen.
 */
function useReportSideChatSeat(frame: FrameRect | null, footHeight: number) {
    const shown = frame !== null && footHeight > 0;
    const report = useReportSessionCockpitComposerChromeHeight(shown);
    const { x = 0, y = 0, width = 0, height = 0 } = frame ?? {};
    React.useEffect(() => {
        if (shown) report(0, 0, 0, { x, y: y + height - footHeight, width, height: footHeight, centred: false });
    }, [footHeight, height, report, shown, width, x, y]);
}

/** Where minimized chats stand, each its own bar. */
function SideChatBarStack({ attach }: Readonly<{ attach: (node: unknown) => void }>) {
    const { theme } = useUnistyles();
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const [{ width, height }, setSize] = React.useState({ width: 0, height: 0 });
    const onLayout = React.useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => setSize(current =>
        current.width === layout.width && current.height === layout.height ? current : { width: layout.width, height: layout.height }), []);
    useReportSideChatSeat({ x: windowWidth - theme.space.s12 - width, y: windowHeight - theme.space.s12 - height, width, height }, height);
    // The bars lie over the bottom corner of the page and its panes: what stands at their foot keeps clear of them.
    const shown = height > 0;
    const reportPageCover = useReportSessionCockpitPageFloatingCover(shown);
    React.useEffect(() => {
        if (shown) reportPageCover(theme.space.s12 + height);
    }, [height, reportPageCover, shown, theme.space.s12]);
    return <View ref={attach} pointerEvents="box-none" onLayout={onLayout} style={styles.barStack} testID="side-chat-bar-stack" />;
}

/** Its own reader of the window's height, so a height-only resize redraws no docked column. */
function SideChatDockComposerSeat({ columnWidth, footHeight }: Readonly<{ columnWidth: number; footHeight: number }>) {
    const viewport = useSideChatViewport();
    useReportSideChatSeat({ x: viewport.x + viewport.width - columnWidth, y: viewport.y, width: columnWidth, height: viewport.height }, footHeight);
    return null;
}

/**
 * The docked column beside the page, the one width owner for an expanded docked Side Chat and the New Side Chat draft:
 * the device's committed dock width, kept between the chat minimum and what leaves the page its own minimum. It reads
 * the window width here, so a resize never re-renders the chat inside it.
 */
const SideChatDockColumn = React.memo(function SideChatDockColumn(props: Readonly<{
    dockWidth: number | undefined;
    onCommitDockWidth: (widthPx: number) => void;
    onStartShouldSetResponderCapture?: () => boolean;
    testID: string;
    /** The composer and what stands under it, up from the column's foot. */
    composerFootHeight: number;
    withdrawn?: boolean;
    children: React.ReactNode;
}>) {
    const viewport = useSideChatDockedViewport();
    const limit = Math.max(0, viewport.width - CHAT_MIN_WIDTH);
    // A companion column, as a details pane beside the page (lab side-chats-anywhere: the Studio's companion column):
    // the companion's width until dragged, never narrower than a Session column.
    const minWidth = Math.min(DEFAULT_SESSION_MIN_PX, limit);
    const width = Math.min(limit, Math.max(minWidth, props.dockWidth ?? DEFAULT_RIGHT_PREFERRED_PX));
    return <View style={[styles.dock, props.withdrawn ? styles.withdrawn : null]} onStartShouldSetResponderCapture={props.onStartShouldSetResponderCapture}>
        {props.withdrawn ? null : <SideChatDockComposerSeat columnWidth={width} footHeight={props.composerFootHeight} />}
        <ResizableDockedPane widthPx={width} minWidthPx={minWidth} maxWidthPx={limit}
            testID={props.testID} onCommitWidthPx={props.onCommitDockWidth}>
            <View style={styles.dockedSheet}>{props.children}</View>
        </ResizableDockedPane>
    </View>;
});

const readNoDockWidth = () => undefined;

const SideChatFloatingWindowFrame = React.memo(function SideChatFloatingWindowFrame(props: Readonly<{
    chatRect: FrameRect | undefined;
    staggerSlot: number;
    headerHeight: number;
    minHeight: number;
    /** The composer and what stands under it, up from the window's foot. */
    composerFootHeight: number;
    order: number;
    focused: boolean;
    withdrawn?: boolean;
    dragRegionRef: React.RefObject<React.ComponentRef<typeof View> | null>;
    onFocus: () => void;
    onCommit: (rect: FrameRect) => void;
    children: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const viewport = useSideChatViewport();
    const { chatRect, headerHeight, staggerSlot } = props;
    const expandedHeaderHeight = HAPPIER_ICON_BUTTON_SIZE + theme.space.s24;
    const defaultRect = React.useMemo<FrameRect>(() => {
        const stagger = (staggerSlot % Math.max(1, Math.floor(viewport.height / expandedHeaderHeight))) * theme.space.s12;
        const top = FLOATING_WINDOW_PAGE_HEADER + theme.space.s16 + stagger;
        const bottom = FLOATING_WINDOW_FOOTER + theme.space.s8;
        return {
            x: viewport.x + viewport.width - FLOATING_WINDOW_WIDTH - theme.space.s24 - stagger,
            y: viewport.y + top,
            width: FLOATING_WINDOW_WIDTH,
            height: viewport.height - top - bottom,
        };
    }, [expandedHeaderHeight, staggerSlot, theme.space.s8, theme.space.s12, theme.space.s16, theme.space.s24, viewport.height, viewport.width, viewport.x, viewport.y]);
    const rect = chatRect ?? defaultRect;
    useReportSideChatSeat(props.withdrawn ? null : resolveFloatingWindowRect({ rect, availableRect: viewport,
        minWidth: DEFAULT_SESSION_MIN_PX, minHeight: props.minHeight, headerHeight }), props.composerFootHeight);
    return <SideChatFloatingFrame rect={rect} viewport={viewport} order={props.order} withdrawn={props.withdrawn}
        minWidth={DEFAULT_SESSION_MIN_PX} minHeight={props.minHeight} headerHeight={headerHeight}
        dragRegionRef={props.dragRegionRef} onFocus={props.onFocus} onCommit={props.onCommit}>
        <SideChatWindowSurface shape="window" focused={props.focused} testID="side-chat-window">
            {props.children}
        </SideChatWindowSurface>
    </SideChatFloatingFrame>;
});

const SideChatPhoneWindowFrame = React.memo(function SideChatPhoneWindowFrame(props: Readonly<{
    composerBottomSheetHeight: number;
    withdrawn?: boolean;
    onMinimize?: () => void;
    onBack: () => void;
    children: React.ReactNode;
}>) {
    const viewport = useSideChatViewport();
    return <SideChatPhoneFrame height={viewport.height} composerBottomSheetHeight={props.composerBottomSheetHeight}
        withdrawn={props.withdrawn} onMinimize={props.onMinimize} onBack={props.onBack}>
        {props.children}
    </SideChatPhoneFrame>;
});

const SideChatActiveOverlay = React.memo(function SideChatActiveOverlay(props: Readonly<{
    scope: ServerAccountScope;
    presentation: SideChatPresentation;
    layout: typeof EMPTY_HOST_LAYOUT;
    dockHost: HTMLElement | null;
    barHost: HTMLElement | null;
    desktop: boolean;
    toggleSwitcher: ToggleSwitcher;
    minimizeChat: (sessionId: string) => void;
    placeChat: SideChatPresentation['place'];
    openChat: (target: SideChatTarget) => Promise<SideChatOpenResult>;
    closeChat: (sessionId: string) => void;
    focusWindow: (sessionId: string | null) => void;
    reclaim: (chat: SideChat) => Promise<void> | undefined;
    withdrawPhoneSession: boolean;
    draftDocked: boolean;
    draft: ActiveSideChatDraft | null;
    draftContent: React.ReactNode;
    draftWithdrawn: boolean;
    placeDraft: (placement: SideChatPlacement) => void;
    commitDraftRect: (rect: FrameRect) => void;
    setDraftCollapsed: (collapsed: boolean) => void;
    closeNew: () => void;
}>) {
    const { draft, layout } = props;
    const windows = layout.windows.map(({ sessionId, stagger }) => {
        const docked = sessionId === layout.expandedDockSessionId;
        return <SideChatWindow key={stagger} sessionId={sessionId} presentation={props.presentation} scope={props.scope}
                desktop={props.desktop}
                docked={docked} dockHost={props.dockHost} barHost={props.barHost}
                toggleSwitcher={props.toggleSwitcher} minimizeChat={props.minimizeChat}
                placeChat={props.placeChat} openChat={props.openChat} closeChat={props.closeChat} focusWindow={props.focusWindow} reclaim={props.reclaim}
                withdrawn={props.desktop ? docked && props.draftDocked : props.withdrawPhoneSession} />;
    });
    // Both the draft and the Session it creates use the window identity assigned when it opened.
    if (draft && !layout.windows.some(window => window.stagger === draft.frame.stagger)) {
        windows.push(<SideChatWindow key={draft.frame.stagger} sessionId={null} presentation={props.presentation} scope={props.scope}
            desktop={props.desktop} docked={props.desktop && draft.frame.placement === 'docked'} dockHost={props.dockHost} barHost={props.barHost}
            toggleSwitcher={props.toggleSwitcher} minimizeChat={props.minimizeChat}
            placeChat={props.placeChat} openChat={props.openChat} closeChat={props.closeChat} focusWindow={props.focusWindow} reclaim={props.reclaim} withdrawn={props.draftWithdrawn}
            draft={{ frame: draft.frame, recordPin: draft.seed.recordRef, identity: draft.identity, content: props.draftContent,
                collapsed: draft.collapsed === true, setCollapsed: props.setDraftCollapsed,
                place: props.placeDraft, commit: props.commitDraftRect, close: props.closeNew }} />);
    }
    return <>{windows}</>;
});

type SwitcherSnapshot = Readonly<{
    active: readonly SideChatTarget[];
    recents: readonly SideChatTarget[];
}>;
const EMPTY_SWITCHER_SNAPSHOT: SwitcherSnapshot = Object.freeze({
    active: EMPTY_ADDRESSES,
    recents: EMPTY_ADDRESSES,
});
const readEmptySwitcherSnapshot = () => EMPTY_SWITCHER_SNAPSHOT;

function sameAddressOrder(prev: readonly SideChatTarget[], chats: readonly SideChat[]): boolean {
    if (prev.length !== chats.length) return false;
    for (let i = 0; i < prev.length; i += 1) {
        if (prev[i] !== chats[i]!.address) return false;
    }
    return true;
}

function OpenSideChatSwitcher(props: Readonly<{
    anchor: SwitcherAnchor;
    close: () => void;
    presentation: SideChatPresentation;
    scope: ServerAccountScope;
    onNew: (recordRef?: CurrentUiContextRecordRef) => void;
    recordDraft?: SwitcherRecordDraft;
}>) {
    const { presentation, scope, recordDraft } = props;
    const openFromUi = React.useCallback(async (target: SideChatTarget, record?: CurrentUiContextRecordRef) => {
        const execute = await loadFrontDoorActionExecute();
        const result = await openSideChatFromUi(execute, target, { expectedAccountId: scope.accountId }, record);
        if (isSideChatOpenPresented(result) && recordDraft
            && (!record || (record.kind === recordDraft.record.kind && record.id === recordDraft.record.id))
            && readSideChatRecordMatch(presentation.read(), target.sessionId, recordDraft.record) !== 'different') {
            const [{ readNewSessionDraftProjectionFromRepository }, {
                isCurrentUiContextAttachment, resolveCurrentUiContextAttachmentSeed,
            }] = await Promise.all([
                import('../composer/newSessionDraftRepositoryAdapter'),
                import('../new/attachments/currentUiContextAttachmentSeed'),
            ]);
            const draft = readNewSessionDraftProjectionFromRepository({ scope, draftId: recordDraft.draftId })?.draft;
            const attachment = draft?.composerAttachments?.find(item => isCurrentUiContextAttachment(item.attachment))
                ?? draft?.composerAttachmentSeeds?.map(resolveCurrentUiContextAttachmentSeed).find(item => item !== null);
            if (attachment) {
                // A fresh draft for the same record can have a different attachment instance.
                const { kind, id } = recordDraft.record;
                const key = computeCanonicalDomainSeparatedDigest('happier.composer.current-screen.record.v1', [kind, id]);
                const appended = appendHostComposerAttachment({
                    scope, ref: { kind: 'session', sessionId: target.sessionId }, attachment: { ...attachment, key },
                });
                if (appended.status === 'limitExceeded') {
                    Modal.alert(t('common.error'), t('plugins.triage.picker.refusal.attachmentLimit')
                        .replace('{maximum}', formatWithCachedNumberFormatter(appended.maximum)));
                }
            }
        }
        return result;
    }, [presentation, recordDraft, scope]);
    const snapshotCache = React.useRef<SwitcherSnapshot>(EMPTY_SWITCHER_SNAPSHOT);
    const readSwitcherSnapshot = React.useCallback((): SwitcherSnapshot => {
        const chats = presentation.read();
        const recents = presentation.readDevice().recents;
        const previous = snapshotCache.current;
        if (previous.recents === recents && sameAddressOrder(previous.active, chats)) {
            return previous;
        }
        const active = sameAddressOrder(previous.active, chats)
            ? previous.active
            : (chats.length === 0 ? EMPTY_ADDRESSES : chats.map(chat => chat.address));
        const next: SwitcherSnapshot = { active, recents };
        snapshotCache.current = next;
        return next;
    }, [presentation]);
    const switcherState = React.useSyncExternalStore(
        presentation.subscribeSwitcher ?? presentation.subscribe,
        readSwitcherSnapshot,
        readEmptySwitcherSnapshot,
    );
    const reader = useOptionalCurrentUiContextReader();
    const readScopedRecord = React.useCallback(
        () => reader?.readCurrentRecordRef?.(props.scope) ?? null,
        [props.scope, reader],
    );
    const record = React.useSyncExternalStore(reader?.subscribe ?? noChanges, readScopedRecord, noRecord);
    return <React.Suspense fallback={null}>
        <SideChatSwitcher anchorRef={props.anchor} onClose={props.close}
            active={switcherState.active} recents={switcherState.recents} serverId={props.scope.serverId} open={openFromUi} onNew={props.onNew}
            recordRef={record} recordScope={props.scope} />
    </React.Suspense>;
}

const SideChatWindowHeader = React.memo(function SideChatWindowHeader(props: Readonly<{
    headerRef: React.RefObject<React.ComponentRef<typeof View> | null>;
    headerHeight: number;
    floating: boolean;
    address: SideChatTarget | null;
    serverId: string;
    recordPin?: CurrentUiContextRecordRef;
    scope: ServerAccountScope;
    draftIdentity?: SideChatDraftIdentity;
    pageTookSeat: boolean;
    collapsed: boolean;
    canCollapse: boolean;
    desktop: boolean;
    placement: SideChatPlacement;
    openWindowSwitcher: (event: Parameters<typeof readPressFocusReturnTarget>[0]) => void;
    changePlacement: () => void;
    restore: () => void;
    collapse: () => void;
    close: () => void;
}>) {
    const barSessionId = props.collapsed ? props.address?.sessionId : undefined;
    const { recordPin, scope } = props;
    const renderSettled = React.useCallback((status: React.ReactNode) => barSessionId
        ? <SideChatAgentEditStrip compact sessionId={barSessionId} recordPin={recordPin} scope={scope} fallback={status} /> : status,
    [barSessionId, recordPin, scope]);
    return <View ref={props.headerRef} style={[styles.header, { height: props.headerHeight }, props.floating ? GRAB_CURSOR_STYLE : null]}
        testID="side-chat-window-header">
        <SideChatWindowTitle address={props.address} serverId={props.serverId} draftIdentity={props.draftIdentity}
            note={props.pageTookSeat ? t('sideChat.composerOnPage') : null} compact={props.collapsed} renderSettled={renderSettled} />
        {!props.collapsed ? <IconButton iconName="caret-down" iconSize={ICON_SIZE.xs} variant="plain" accessibilityLabel={t('sideChat.openSwitcher')}
            hasPopup="dialog" testID="side-chat-window-switcher"
            onPress={props.openWindowSwitcher} /> : null}
        {props.desktop && !props.collapsed ? <IconButton iconName={props.placement === 'floating' ? 'sidebar-right-open' : 'arrow-square-out'}
            iconSize={ICON_SIZE.sm} variant="plain" accessibilityLabel={t(props.placement === 'floating' ? 'sideChat.dock' : 'sideChat.float')}
            onPress={props.changePlacement} /> : null}
        {props.canCollapse && !props.pageTookSeat ? <IconButton iconName={props.collapsed ? 'caret-up' : 'minus'} iconSize={ICON_SIZE.sm} variant="plain"
            accessibilityLabel={t(props.collapsed ? 'sideChat.restore' : 'sideChat.minimize')} onPress={props.collapsed ? props.restore : props.collapse} /> : null}
        <IconButton iconName="x" iconSize={ICON_SIZE.sm} variant="plain" accessibilityLabel={t('common.close')} onPress={props.close} />
    </View>;
});

const SideChatWindowBody = React.memo(function SideChatWindowBody(props: Readonly<{
    sessionId: string;
    serverId: string;
    focused: boolean;
    withdrawn: boolean;
    desktop: boolean;
    recordPin?: CurrentUiContextRecordRef;
    scope: ServerAccountScope;
}>) {
    const { sessionId, recordPin, scope } = props;
    const agentEditStrip = React.useMemo(() => <SideChatAgentEditStrip sessionId={sessionId} recordPin={recordPin} scope={scope} />,
        [recordPin, scope, sessionId]);
    return <View style={styles.body}>
        <PluginSurfaceFocusEligibilityProvider active={props.focused && !props.withdrawn}
            presentationActive={!props.withdrawn} currentUiContextActive={false}>
            <React.Suspense fallback={null}>
                <SessionInPane sessionId={props.sessionId} serverId={props.serverId} active composer placement="sideChat"
                    focused={props.focused && !props.withdrawn} visible={!props.withdrawn} keyboardLiftSuppressed={!props.desktop}
                    composerStrip={agentEditStrip} />
            </React.Suspense>
        </PluginSurfaceFocusEligibilityProvider>
    </View>;
});

const SideChatWindow = React.memo(function SideChatWindow(props: Readonly<{
    sessionId: string | null;
    presentation: SideChatPresentation;
    scope: ServerAccountScope;
    desktop: boolean;
    docked: boolean;
    dockHost: HTMLElement | null;
    barHost: HTMLElement | null;
    toggleSwitcher: ToggleSwitcher;
    minimizeChat: (sessionId: string) => void;
    placeChat: SideChatPresentation['place'];
    openChat: (target: SideChatTarget) => Promise<SideChatOpenResult>;
    closeChat: (sessionId: string) => void;
    focusWindow: (sessionId: string | null) => void;
    reclaim: (chat: SideChat) => Promise<void> | undefined;
    withdrawn?: boolean;
    draft?: Readonly<{
        frame: SideChatFrame;
        identity?: SideChatDraftIdentity;
        recordPin?: CurrentUiContextRecordRef;
        content: React.ReactNode;
        collapsed: boolean;
        setCollapsed: (collapsed: boolean) => void;
        place: (placement: SideChatPlacement) => void;
        commit: (rect: FrameRect) => void;
        close: () => void;
    }>;
}>) {
    const { theme } = useUnistyles();
    const { sessionId, presentation, desktop, toggleSwitcher, minimizeChat, placeChat, openChat, closeChat, focusWindow, reclaim: reclaimProp } = props;
    const slice = useSideChatWindowSlice(presentation, sessionId, Boolean(props.docked));
    const chat = slice?.chat ?? null;
    const chatRef = React.useRef(chat);
    chatRef.current = chat;
    const frame = chat ?? props.draft?.frame;
    const isDraft = sessionId === null;
    const focused = slice?.focused ?? isDraft;
    const serverId = chat?.address.serverId ?? '';
    const binding = useSessionSelector(sessionId ?? '', serverId, useShallow(selectSideChatRecordBinding));
    React.useLayoutEffect(() => {
        if (sessionId && binding) presentation.updateSessionBinding(sessionId, binding);
    }, [presentation, sessionId, binding]);
    const pageTookSeat = useSideChatBodyTakenOver(chat?.address ?? null);
    const collapsed = chat ? !isSideChatBodyVisible(chat, pageTookSeat) : Boolean(desktop && props.draft?.collapsed);
    const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
    const pinTitle = React.useRef<SideChatPinTitle | null>(null);
    const headerHeight = HAPPIER_ICON_BUTTON_SIZE + (collapsed ? theme.space.s16 : theme.space.s24);
    const focus = React.useCallback(() => focusWindow(sessionId), [focusWindow, sessionId]);
    const setDraftCollapsed = props.draft?.setCollapsed;
    const collapse = React.useCallback(() => {
        if (sessionId === null) setDraftCollapsed?.(true);
        else minimizeChat(sessionId);
    }, [minimizeChat, sessionId, setDraftCollapsed]);
    const closeDraft = props.draft?.close;
    const close = React.useCallback(() => {
        if (sessionId === null) closeDraft?.();
        else closeChat(sessionId);
    }, [closeChat, closeDraft, sessionId]);
    const restore = React.useCallback(() => {
        if (sessionId === null) {
            setDraftCollapsed?.(false);
            return;
        }
        const current = chatRef.current;
        if (current) void openChat(current.address);
    }, [openChat, sessionId, setDraftCollapsed]);
    const placeDraft = props.draft?.place;
    const draftPlacement = props.draft?.frame.placement;
    const changePlacement = React.useCallback(() => {
        const placement = chatRef.current?.placement ?? draftPlacement;
        if (!placement) return;
        const next = placement === 'floating' ? 'docked' : 'floating';
        if (sessionId === null) placeDraft?.(next);
        else placeChat(sessionId, next);
    }, [draftPlacement, placeChat, placeDraft, sessionId]);
    const commitDraftRect = props.draft?.commit;
    const commit = React.useCallback((rect: FrameRect) => {
        if (sessionId === null) commitDraftRect?.(rect);
        else presentation.commitGeometry(sessionId, rect);
    }, [commitDraftRect, presentation, sessionId]);
    const reclaim = React.useCallback(() => {
        const current = chatRef.current;
        return current ? reclaimProp(current) : undefined;
    }, [reclaimProp]);
    const openWindowSwitcher = React.useCallback(
        (event: Parameters<typeof readPressFocusReturnTarget>[0]) => toggleSwitcher(anchor, readPressFocusReturnTarget(event), sessionId === null),
        [sessionId, toggleSwitcher],
    );
    const focusOnDockCapture = React.useCallback(() => {
        focus();
        return false;
    }, [focus]);
    const [composerBandHeight, setComposerBandHeight] = React.useState(0);
    const [composerBottomSheetHeight, setComposerBottomSheetHeight] = React.useState(0);
    const [draftBodyHost, setDraftBodyHost] = React.useState<HTMLElement | null>(null);
    const attachDraftBody = React.useCallback((node: unknown) => setDraftBodyHost(node as HTMLElement | null), []);
    const portalDraft = isDraft && Platform.OS === 'web' && typeof document !== 'undefined';
    const readDraftDockWidth = React.useCallback(() => presentation.readDevice().dockWidth, [presentation]);
    const draftDockWidth = React.useSyncExternalStore(isDraft && props.docked ? presentation.subscribe : noChanges,
        isDraft && props.docked ? readDraftDockWidth : readNoDockWidth, readNoDockWidth);
    if (!frame) return null;
    const floating = desktop && frame.placement === 'floating';

    const header = <SideChatWindowHeader
        headerRef={anchor}
        headerHeight={headerHeight}
        floating={floating && !collapsed}
        address={chat?.address ?? null}
        serverId={serverId || props.scope.serverId}
        recordPin={chat?.recordRef}
        scope={props.scope}
        draftIdentity={props.draft?.identity}
        pageTookSeat={pageTookSeat}
        collapsed={collapsed}
        canCollapse={!isDraft || desktop}
        desktop={desktop}
        placement={frame.placement}
        openWindowSwitcher={openWindowSwitcher}
        changePlacement={changePlacement}
        restore={restore}
        collapse={collapse}
        close={close}
    />;
    const contextChip = collapsed ? null : chat
        ? <SideChatSessionContext scope={props.scope} address={chat.address} pinTitle={pinTitle} reclaim={reclaim} />
        : <SideChatContextChip scope={props.scope} recordPin={props.draft?.recordPin} pinTitle={pinTitle} />;

    const body = isDraft ? <View ref={portalDraft ? attachDraftBody : undefined} style={styles.body}>
        {portalDraft ? null : props.draft?.content}
    </View>
        : (collapsed ? null : <SideChatWindowBody sessionId={sessionId} serverId={serverId} focused={focused}
            withdrawn={Boolean(props.withdrawn)} desktop={desktop} recordPin={chat?.recordRef} scope={props.scope} />);

    let window: React.ReactNode;
    if (!desktop) {
        window = collapsed ? (props.withdrawn ? null : <SideChatPhoneBar header={header} />)
            : <SideChatPhoneWindowFrame composerBottomSheetHeight={composerBottomSheetHeight}
                withdrawn={props.withdrawn} onMinimize={isDraft ? undefined : collapse} onBack={isDraft ? close : collapse}>
            {header}{contextChip}{body}
        </SideChatPhoneWindowFrame>;
    } else {
        // Minimized, docked or floating, a window folds to its bar in the one stack at the foot of the window, as the
        // docked New Session composer folds to its pill; restoring brings back the frame it left. A draft keeps its
        // frame mounted and hidden behind the bar, so nothing typed into it is lost.
        const inBar = collapsed || (!floating && !props.docked);
        // The stack lays its bars out itself, so a bar shown for any reason (minimized, or its Session open on the page)
        // takes its own place; none counts its siblings.
        const bar = inBar ? <AppShellTailSlot host={props.barHost}>
            <View testID="side-chat-collapsed-bar" style={styles.collapsedBar}>
                <SideChatWindowSurface shape="bar" focused={focused}>{header}</SideChatWindowSurface>
            </View>
        </AppShellTailSlot> : null;
        const framed = !inBar || isDraft;
        const hidden = Boolean(props.withdrawn) || collapsed;
        // A draft's composer stands on the foot padding of its body.
        const footPadding = isDraft ? theme.space.s12 : 0;
        const composerFootHeight = composerBandHeight > 0 ? composerBandHeight + footPadding : 0;
        let frameWindow: React.ReactNode = null;
        if (framed && floating) {
            // The smallest window holds its header, the chip row, the composer band the body measured (its notice
            // included) and, for a draft, the foot padding its composer stands on.
            const minHeight = resolveSideChatFloatingMinHeight({
                headerHeight, chipHeight: SIDE_CHAT_CONTEXT_CHIP_MIN_HEIGHT, chipRowGap: theme.space.s8,
                composerBandHeight, footPadding, sessionBody: !isDraft,
            });
            frameWindow = <SideChatFloatingWindowFrame chatRect={frame.rect} staggerSlot={frame.stagger}
                headerHeight={headerHeight} minHeight={minHeight} composerFootHeight={composerFootHeight} order={frame.zOrder} focused={focused}
                dragRegionRef={anchor} onFocus={focus} onCommit={commit} withdrawn={hidden}>
                {inBar ? null : header}{contextChip}{body}
            </SideChatFloatingWindowFrame>;
        } else if (framed && props.docked) {
            frameWindow = <AppShellTailSlot host={props.dockHost}>
                <SideChatDockColumn dockWidth={isDraft ? draftDockWidth : slice?.dockWidth} onCommitDockWidth={presentation.commitDockWidth}
                    onStartShouldSetResponderCapture={focusOnDockCapture} testID={isDraft ? 'side-chat-draft-docked' : 'side-chat-docked'}
                    composerFootHeight={composerFootHeight} withdrawn={hidden}>
                    {inBar ? null : header}{contextChip}{body}
                </SideChatDockColumn>
            </AppShellTailSlot>;
        }
        window = <>{bar}{frameWindow}</>;
    }
    return <ReportComposerBandHeightContext.Provider value={desktop ? setComposerBandHeight : null}>
    <ReportComposerBottomSheetHeightContext.Provider value={desktop ? null : setComposerBottomSheetHeight}>
        {window}
        {portalDraft ? <EntityDragDropLayerProvider layer={floating ? sideChatFloatingDragLayer(frame.zOrder) : 0}>
            <AppShellTailSlot host={draftBodyHost}>{props.draft?.content}</AppShellTailSlot>
        </EntityDragDropLayerProvider> : null}
    </ReportComposerBottomSheetHeightContext.Provider>
    </ReportComposerBandHeightContext.Provider>;
});

const SideChatPhoneBar = React.memo(function SideChatPhoneBar({ header }: { header: React.ReactNode }) {
    const insets = useChromeSafeAreaInsets();
    const { theme } = useUnistyles();
    const bottomChrome = useSessionCockpitPageBottomClearance();
    const composerChromeHeight = useSessionCockpitComposerChromeHeight();
    const composerTopFromBottom = useSessionCockpitComposerChromeTop();
    const keyboardHeight = useKeyboardHeight('layout');
    const transcriptClearance = useSessionCockpitTranscriptBottomClearance();
    const reservedChrome = Math.max(0, bottomChrome - insets.bottom);
    const keyboardLift = resolveKeyboardHeightWithinScaffold(keyboardHeight, reservedChrome);
    const composerClearance = resolveVoicePresenceContentBottom({
        safeAreaBottom: insets.bottom,
        bottomChromeHeight: reservedChrome,
        composerChromeHeight,
        composerTopFromBottom: composerTopFromBottom > 0 ? composerTopFromBottom + keyboardLift : 0,
        keyboardHeight,
        petOffset: 0,
    });
    // The docked Island is in bottomChrome. A floating Voice presence reports above the composer.
    return <View style={[styles.phoneCollapsed, { bottom: composerClearance + transcriptClearance + theme.space.s8 }]}>
        <SideChatWindowSurface shape="bar" focused>{header}</SideChatWindowSurface>
    </View>;
});

const SideChatPhoneFrame = React.memo(function SideChatPhoneFrame(props: React.PropsWithChildren<{
    height: number;
    composerBottomSheetHeight: number;
    /** Hidden with its contents still mounted. */
    withdrawn?: boolean;
    /** Dragging down from the medium detent; a sheet without it settles back. */
    onMinimize?: () => void;
    onBack: () => void;
}>) {
    const { bottom: safeAreaBottom } = useChromeSafeAreaInsets();
    const bottomChrome = useSessionCockpitPageBottomClearance();
    const { keyboardHeightLive } = useComposerKeyboardLayout();
    const { height, composerBottomSheetHeight } = props;
    const [large, setLarge] = React.useState(false);
    const onMinimize = props.onMinimize;
    const changeDetent = React.useCallback((change: SideChatSheetDetentChange) => {
        if (change === 'minimize') onMinimize?.();
        else setLarge(change === 'large');
    }, [onMinimize]);
    const geometry = useAnimatedStyle(() => {
        const keyboardHeight = keyboardHeightLive.value;
        const bottomObstruction = Math.max(keyboardHeight, composerBottomSheetHeight);
        const bottom = bottomObstruction > 0 ? bottomObstruction : Math.max(safeAreaBottom, bottomChrome);
        return { bottom, height: Math.min(height * (large || keyboardHeight > 0 ? SHEET_LARGE : SHEET_MEDIUM),
            Math.max(0, height + safeAreaBottom - bottom)) };
    }, [bottomChrome, composerBottomSheetHeight, height, keyboardHeightLive, large, safeAreaBottom]);
    return <NativeBackLayerBoundary active={!props.withdrawn} onRequestClose={large ? () => changeDetent('medium') : props.onBack} forwardInputBack>
        <Animated.View style={[styles.sheet, geometry, props.withdrawn ? styles.withdrawn : null]} testID="side-chat-sheet">
            {/* Nondimming (OF-5): the page above stays visible and live while the sheet is up. */}
            <SideChatWindowSurface shape="sheet" focused>
                {/* The composer's own sheet (emoji) stands under the chat with its grip: one grip at a time. */}
                {composerBottomSheetHeight > 0 ? null : <SideChatSheetGrabber large={large}
                    sheetHeightPx={height * (large ? SHEET_LARGE : SHEET_MEDIUM)} onChange={changeDetent} />}
                {props.children}
            </SideChatWindowSurface>
        </Animated.View>
    </NativeBackLayerBoundary>;
});

const styles = StyleSheet.create(theme => ({
    shell: { flex: 1, position: 'relative', minWidth: 0 },
    columns: { flex: 1, flexDirection: 'row', minWidth: 0 },
    page: { flex: 1, minWidth: 0, minHeight: 0 },
    // Rows all the way down, so the column (its width set by the pane) takes the shell's full height.
    dockHost: { flexDirection: 'row' },
    dock: { flexDirection: 'row' },
    floatLayer: { position: 'absolute', top: 0, bottom: 0, right: 0, left: 0, zIndex: VOICE_ORB_Z_INDEX - 1 },
    launcher: { position: 'absolute', zIndex: VOICE_ORB_Z_INDEX - 1 },
    launcherUnderDialog: { display: 'none' },
    // Voice follows in the strip's row: the gap its resting mic's hit area takes on its leading side.
    launcherInTitleStrip: { marginRight: TITLE_STRIP_LAUNCHER_TARGET_EDGES_PX.leading },
    header: {
        flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s4,
        paddingLeft: theme.space.s12, paddingRight: theme.space.s4,
    },
    body: {
        flex: 1, minHeight: 0, minWidth: 0,
        borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.divider,
    },
    dockedSheet: {
        flex: 1, minHeight: 0, minWidth: 0, backgroundColor: theme.colors.surface.base,
        borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.subtle,
    },
    sheet: { position: 'absolute', right: 0, left: 0, minHeight: 0 },
    withdrawn: { display: 'none' },
    phoneCollapsed: {
        position: 'absolute', left: theme.space.s12, right: theme.space.s12,
    },
    // Minimized windows stack up from the foot of the window, the newest on top, as the docked New Session composer folds.
    barStack: {
        position: 'absolute', right: theme.space.s12, bottom: theme.space.s12,
        flexDirection: 'column-reverse', alignItems: 'flex-end', gap: theme.space.s8,
    },
    collapsedBar: { width: CHAT_MIN_WIDTH },
}));
