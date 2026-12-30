import * as React from 'react';
import { Platform, TextInput, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import type { Href } from 'expo-router';
import Animated, { type SharedValue } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useLaunchCurtainState } from '@/boot/launchCurtain';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { focusNamedPaneRegion } from '@/components/appShell/panes/paneRegionFocus';
import { useFloatingBackdropPicture } from '@/components/atmosphere/atmosphereBackdrop';
import { AtmosphereBandBoundary } from '@/components/atmosphere/atmosphereBandBoundary';
import { useAtmosphereStageSnapshot } from '@/components/atmosphere/atmosphereStage';
import { ComposerBannerCollapseProvider } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';
import { NewSessionScreenEntry } from '../NewSessionScreenEntry';
import { ModalRoutePresentationContext } from '@/modal/context/ModalRoutePresentationContext';
import { leavesNewSession, NewSessionEmbeddedHostProvider, type NewSessionEmbeddedHost } from '../navigation/newSessionHost';
import { useNewSessionDockPillShown, useNewSessionShellHost } from '../navigation/newSessionEntry';
import { isDockPaneShown, readNewSessionDockContentArea, resolveNewSessionDockPaneElement } from './newSessionDockPane';
import { resolveNewSessionDockMoveGeometry, type NewSessionDockMove } from './newSessionDockMove';
import { NewSessionDockMoveFrame } from './NewSessionDockMoveFrame';
import { dockedBandRampHeight, dockedBandRise } from './dockedBandGeometry';
import { usePageBarShown } from '@/components/navigation/mobile/chrome/pageBarChromeFold';
import { useFloatingComposerEntrance } from './useFloatingComposerEntrance';
import { requestRegisteredComposerBlur } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { ComposerKeyboardScaffold } from '@/components/sessions/keyboardAvoidance';
import { PopoverScope } from '@/components/ui/popover';
import { EscapeLayerProvider, ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { readDocumentFocusReturnTarget, readFocusReturnTarget, restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import { useKeyboardCommand } from '@/keyboard/KeyboardShortcutProvider';
import { isEligibleFocusTarget } from '@/keyboard/webFocusableElements';
import { resolveOverlayPointerEvents } from '@/components/ui/overlays/resolveOverlayPointerEvents';
import { SCREEN_OVERLAY_Z_INDEX } from '@/components/ui/overlays/overlayLayers';
import { NativeBackLayerBoundary } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { ScrimBand } from '@/components/ui/overlays/ScrimBand';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from '@/components/sessions/agentInput/composerContentInset';
import { useSessionViewContentBottomSpacing } from '@/components/sessions/shell/view/useSessionViewContentBottomSpacing';
import { SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX } from '@/components/sessions/shell/view/resolveSessionViewContentBottomSpacing';
import { useReportSessionCockpitComposerChromeHeight, useReportSessionCockpitPageFloatingCover, useSessionCockpitBottomChromeHeight, useSessionCockpitComposerRects } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useActiveServerAccountScope, useSession, useSetting } from '@/sync/store/hooks';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { focusNewSessionComposerWhenPresented } from '../navigation/newSessionComposerFocus';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { OVERLAY_CAPSULE_BUTTON_SIZE, OverlayCapsuleButton } from '@/components/ui/overlays/OverlayCapsuleButton';
import { ResizableDockedPane } from '@/components/ui/panels/ResizableDockedPane';
import { AgentInputPopoverWidthContext } from '@/components/sessions/agentInput/selection/useAgentInputPopoverLayout';
import { AGENT_INPUT_QUIET_ICON_SIZE_PX } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { shadowLevelStyle } from '@/shadowElevation';
import { NewSessionComposerCloseButton } from './NewSessionComposerCloseButton';
import { useNewSessionDraftDockPresentation } from '../hooks/useNewSessionDraftPresentation';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { t } from '@/text';

/** A narrowed card stops at the dialog width (or the pane's composer width, when that is narrower). */
const DOCK_MIN_WIDTH = PAGE_LIST_METRICS.dialogWidthPx.default;

/** The page column the dock centres on, in window coordinates: its left edge, width and bottom edge. */
type DockPane = Readonly<{ left: number; width: number; bottom: number }>;

/**
 * Where the page column sits, measured from the shell the page draws (web desktop). Elsewhere the window is the column.
 *
 * The open card is seated in the column it was opened in and keeps that place from page to page (owner 2026-12-17);
 * only a resized window, navigation column or side panel, or opening it again, seats it afresh. Its folded pill
 * (`followsPage`) rests under the shown page's own composer instead, so it follows the page.
 *
 * Subscribes to route pathname + ResizeObserver only while a desktop web dock is actually presented,
 * keeping hidden/folded/native hosts completely insulated from route-change re-renders.
 */
const DockPaneObserver = React.memo(function DockPaneObserver(props: Readonly<{
    origin: unknown;
    followsPage: boolean;
    /** Changes when the person opens the dock again. */
    openRequest: number;
    onMeasure: React.Dispatch<React.SetStateAction<DockPane | null>>;
}>) {
    const { origin, followsPage, openRequest, onMeasure } = props;
    const pathname = usePathname();
    const page = followsPage ? pathname : null;
    // A page's column can arrive or change after its navigation (its own load, a side panel): its composer moves then.
    const composers = useSessionCockpitComposerRects();
    const pageComposers = followsPage ? composers : null;
    React.useEffect(() => {
        if (typeof document === 'undefined' || typeof ResizeObserver === 'undefined') return undefined;
        let observed: Element | null = null;
        let contentWidth: number | null = null;
        const area = readNewSessionDockContentArea();
        const measure = (element: Element) => {
            const rect = element.getBoundingClientRect();
            const left = Math.round(rect.left);
            const next = { left, width: Math.round(rect.right) - left, bottom: Math.round(rect.bottom) };
            onMeasure((previous) => previous && previous.left === next.left && previous.width === next.width
                && previous.bottom === next.bottom ? previous : next);
        };
        const update = () => {
            const element = resolveNewSessionDockPaneElement(origin);
            if (element !== observed) {
                if (observed && observed !== area) observer.unobserve(observed);
                observed = element;
                if (element) observer.observe(element);
            }
            if (element) measure(element);
        };
        const observer = new ResizeObserver(() => {
            const width = area?.getBoundingClientRect().width ?? null;
            const shellResized = contentWidth !== null && width !== null && width !== contentWidth;
            contentWidth = width;
            if (shellResized) update();
            // A page that left takes its column with it: the card keeps the place it had there.
            else if (observed && isDockPaneShown(observed)) measure(observed);
        });
        if (area) observer.observe(area);
        update();
        // A page shown by this navigation lays out after it.
        const frame = requestAnimationFrame(update);
        window.addEventListener('resize', update, { passive: true });
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('resize', update);
            observer.disconnect();
        };
    }, [origin, onMeasure, page, pageComposers, openRequest]);
    return null;
});

function useDockPane(enabled: boolean, followsPage: boolean, windowWidth: number, windowHeight: number) {
    const shell = useNewSessionShellHost();
    const [measured, setMeasured] = React.useState<DockPane | null>(null);
    const pane: DockPane = enabled && measured ? measured : { left: 0, width: windowWidth, bottom: windowHeight };
    const observer = enabled ? <DockPaneObserver origin={shell?.origin ?? null} followsPage={followsPage}
        openRequest={shell?.focusRequest ?? 0} onMeasure={setMeasured} /> : null;
    return { pane, observer, coverSeat: enabled ? measured ?? undefined : undefined };
}

/**
 * Where the dock sits: a phone seats it above whatever bar the page has, full width; a desktop seats it in the
 * page's Session composer's column at that composer's width, with half the bottom margin that composer keeps, so
 * New stands just under where the Session continues after Send. The card and its folded pill share the seat.
 */
function useDockSeat(presented: boolean, followsPage: boolean) {
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const phone = isMobileLayoutWidth(width);
    const { pane, observer, coverSeat } = useDockPane(presented && Platform.OS === 'web' && !phone, followsPage, width, height);
    const sessionComposerGap = useSessionViewContentBottomSpacing(pane.width);
    // The card keeps half the margin a Session composer keeps under it (its gap and its own bottom padding): a
    // floating card reads as hovering too high at the full margin (owner 11-08). The pill keeps the Session's band.
    const dockGap = Math.max(0, (sessionComposerGap + SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX) / 2 - SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX);
    const composerMaxWidth = useLayoutMaxWidth('conversation');
    const bottomChrome = useSessionCockpitBottomChromeHeight();
    const reach = phone ? { right: 0, bottom: bottomChrome + theme.space.s8 } : { right: 0, bottom: height - pane.bottom + dockGap };
    // The bar the seat clears on a phone: a keyboard covers it first, so the card rides the keyboard at its gap.
    const clearedChrome = phone ? bottomChrome : 0;
    // The Session composer's own width in this column: the reading width, inside its side insets.
    // The widest the card may be: the column inside the composer's own side insets.
    const columnWidth = Math.max(0, pane.width - COMPOSER_CONTENT_HORIZONTAL_INSET * 2);
    const composerWidth = Math.min(composerMaxWidth, columnWidth);
    // The folded pill rests centred in the band under that composer (its gap and its own bottom padding), so on a
    // Session page it never covers the composer; where the band is narrower it rests on the column's bottom edge.
    const bandBelowComposer = sessionComposerGap + SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX;
    const pillBottom = height - pane.bottom + Math.max(0, (bandBelowComposer - OVERLAY_CAPSULE_BUTTON_SIZE) / 2);
    // Where the resting dock's bottom edge stands above its pane's bottom (the bar under a phone dock included).
    const seatAbovePane = Math.max(0, reach.bottom - (height - pane.bottom));
    return { phone, pane, observer, reach, pillBottom, clearedChrome, composerWidth, columnWidth, seatAbovePane, coverSeat };
}

/** The folded dock: a capsule in the card's seat that names it and marks a draft with text. Pressing it is New again. */
function DockedPill() {
    const shell = useNewSessionShellHost()!;
    const { pane, observer, pillBottom } = useDockSeat(true, true);
    const scope = useActiveServerAccountScope() ?? null;
    const draftId = typeof shell.host.params.draftId === 'string' ? shell.host.params.draftId : null;
    const { hasText, isBot, name } = useNewSessionDraftDockPresentation(scope, draftId);
    // A named draft folds to its name; the kind's "New …" stands in only until it has one (UI refinements, F6).
    const label = name ?? (isBot ? t('bots.new') : t('sessionDrafts.new.action'));
    const { open } = shell;
    const restore = React.useCallback(() => open(), [open]);
    return <View pointerEvents="box-none" style={[styles.pillSeat, { left: pane.left, width: pane.width, bottom: pillBottom }]}>
        {observer}
        <OverlayCapsuleButton testID="new-session-docked-pill" icon="caret-up" label={label} dot={hasText}
            accessibilityLabel={label} accessibilityValue={hasText ? { text: t('sessionDrafts.badge') } : undefined}
            onPress={restore} />
    </View>;
}

/**
 * The frost around the dock, carrying the picture of whatever the page shows. On every width it is seated on the
 * card itself (`cardTop`, the card's offset in the dock), never on what the draft stacks above it: a Bot's header
 * and the draft's actions stand in its long dissolve (owner 2026-12-15, reversing 2026-11-11 New bot 02, where the
 * header sat in a held tier that read as an opaque slab with a hard top edge). Where the page keeps its own bottom
 * bar, that bar stands directly on the dock: the frost stays within the dock, so the page's actions read sharp.
 */
export function DockedBackdrop(props: Readonly<{ shown: boolean; progress: SharedValue<number>; cardTop: number; reach: Readonly<{ right: number; bottom: number }> }>) {
    const stage = useAtmosphereStageSnapshot().stage;
    const picture = useFloatingBackdropPicture(stage?.backdrop ?? null);
    const strength = useSetting('newSessionBackdropStrengthV1');
    const rampHeight = dockedBandRampHeight(props.cardTop, usePageBarShown());
    return <ScrimBand testID="new-session-docked-band" shown={props.shown} progress={props.progress} picture={picture} strength={strength} reach={props.reach}
        seatTop={props.cardTop} rampHeight={rampHeight} />;
}

/** A dock moved off its seat has no page edge to dissolve into: its name line and card stand on one floating window. */
export function DockedWindowSurface() {
    const { theme } = useUnistyles();
    // Concentric with the card it frames.
    const corners = { borderRadius: theme.parts.composer.radius + theme.space.s12 };
    return <View pointerEvents="none" testID="new-session-docked-window"
        style={[styles.window, corners, shadowLevelStyle(theme.colors.shadowLevels[5])]}>
        <GlassSurface surfaceGroup="floating" floatingRole="panel" finishRole="floating" enabled={false}
            style={[StyleSheet.absoluteFill, corners]}>
            <SurfaceRim role="floating" radius={corners.borderRadius} border="modal" />
        </GlassSurface>
    </View>;
}

/**
 * The card's offset in the dock, where its band is seated on every width. Any change above the card (a Bot header,
 * the status line appearing or wrapping) also resizes the dock, so the dock's layout is when to re-read it.
 */
export function useDockedCardTop() {
    const dockRef = React.useRef<View | null>(null);
    const panelRef = React.useRef<View | null>(null);
    const [cardTop, setCardTop] = React.useState(0);
    const measureCardTop = React.useCallback(() => {
        const dockNode = dockRef.current;
        const seat = panelRef.current;
        if (!seat || !dockNode) return;
        seat.measureLayout(dockNode, (_x, y) => setCardTop((previous) => Math.abs(previous - y) < 0.5 ? previous : y), () => {});
    }, []);
    return { dockRef, panelRef, cardTop, measureCardTop };
}

/**
 * The dock's own way out, after the draft's actions: fold (not on a phone, where portrait Docked is never collapsed)
 * and close, as quiet icons. Unwrapped, so each icon is its row's own item and takes the row's one gap.
 */
export function DockedHostActions(props: Readonly<{ phone: boolean; onFold: () => void; onClose: () => void }>) {
    return <>
        {props.phone ? null : <IconButton testID="new-session-docked-collapse" variant="plain" iconName="caret-down" tooltipPlacement="top"
            size={AGENT_INPUT_QUIET_ICON_SIZE_PX}
            accessibilityLabel={t('common.collapse')} tooltip={t('common.collapse')} onPress={props.onFold} />}
        <NewSessionComposerCloseButton onPress={props.onClose} />
    </>;
}

/** The root keeps the card above the navigator and leaves the uncovered page interactive. */
export function NewSessionDockedHost(props: React.PropsWithChildren<{ enabled?: boolean }>) {
    return <View style={{ flex: 1 }}>
        {props.children}
        {props.enabled !== false ? <NewSessionDockedRuntime /> : null}
    </View>;
}

export const NewSessionDockedRuntime = React.memo(function NewSessionDockedRuntime() {
    const curtain = useLaunchCurtainState();
    React.useEffect(() => {
        if (curtain !== 'gone') return;
        if (typeof globalThis.requestIdleCallback === 'function' && typeof globalThis.cancelIdleCallback === 'function') {
            const idle = globalThis.requestIdleCallback(NewSessionScreenEntry.preload);
            return () => globalThis.cancelIdleCallback(idle);
        }
        // Yield a task on runtimes without an idle callback, after the curtain has painted out.
        const task = setTimeout(NewSessionScreenEntry.preload, 0);
        return () => clearTimeout(task);
    }, [curtain]);
    const shell = useNewSessionShellHost();
    const pillShown = useNewSessionDockPillShown();
    const pointer = resolveOverlayPointerEvents('box-none');
    const shown = shell?.visible === true && !shell.collapsed;
    const active = shell?.interactive === true;
    // Reported from here: the kept card stops updating as it leaves, and would hold the page's room once folded.
    const reportPageCover = useReportSessionCockpitPageFloatingCover(shown);
    const reportComposer = useReportSessionCockpitComposerChromeHeight(shown);
    const setRetainedView = React.useCallback((view: View | null) => {
        // React Native Web does not forward the HTML inert attribute.
        if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && view instanceof HTMLElement) {
            view.toggleAttribute('inert', !active);
        }
    }, [active]);
    return <>
        <DockedFocusReturnObserver active={active} origin={shell?.origin} />
        {/* Keep one mounted editor after the first open. Its exact document remains readable while
            navigating to a picker, and close releases document authority separately. */}
        {shell?.composerMounted ?
            <View ref={setRetainedView} testID="new-session-docked-retained" pointerEvents={active ? pointer.nativePointerEvents : 'none'}
                aria-hidden={active ? undefined : true}
                importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
                style={[StyleSheet.absoluteFill, styles.layer, pointer.webStyle, shown ? null : styles.hidden]}>
                {/* Closing retires document access; let that lifecycle update through even if folded. */}
                <RetainedPanelSurface testID="new-session-docked-surface" activePointerEvents="box-none" isActive={active || !shell.retained} focusActive={active} presentationActive={active} suspendWhenHidden>
                    <React.Suspense fallback={null}>
                        <PopoverScope><DockedComposer shown={shown} reportPageCover={reportPageCover} reportComposer={reportComposer} /></PopoverScope>
                    </React.Suspense>
                </RetainedPanelSurface>
            </View>
        : null}
        {pillShown ? <DockedPill /> : null}
    </>;
});

const DockedFocusReturnObserver = React.memo(function DockedFocusReturnObserver(props: Readonly<{
    active: boolean;
    origin: unknown;
}>) {
    const { active, origin } = props;
    const pathname = usePathname();
    const executeKeyboardCommand = useKeyboardCommand();
    const current = React.useRef({ active, pathname, origin, executeKeyboardCommand });
    current.current = { active, pathname, origin, executeKeyboardCommand };
    React.useLayoutEffect(() => {
        if (!active) return;
        const web = Platform.OS === 'web' && typeof document !== 'undefined';
        const returnTarget = readFocusReturnTarget(current.current.origin) ?? (web
            ? readDocumentFocusReturnTarget(document)
            : TextInput.State?.currentlyFocusedInput?.());
        return () => queueMicrotask(() => {
            // Let the retained input blur and React finish restoring selection before returning focus.
            if (current.current.active || current.current.pathname !== pathname) return;
            if (restoreFocusToBestTarget({ current: returnTarget })) return;
            if (current.current.executeKeyboardCommand('composer.focus')
                && (!web || isEligibleFocusTarget(readDocumentFocusReturnTarget(document)))) return;
            if (!focusNamedPaneRegion('sessionList', 'first')) focusNamedPaneRegion('main');
        });
    }, [active, pathname]);
    return null;
});

const DockedComposer = React.memo(function DockedComposer({ shown, reportPageCover, reportComposer }: Readonly<{
    shown: boolean;
    reportPageCover: ReturnType<typeof useReportSessionCockpitPageFloatingCover>;
    reportComposer: ReturnType<typeof useReportSessionCockpitComposerChromeHeight>;
}>) {
    const shell = useNewSessionShellHost()!;
    const router = useRouter();
    const { phone, pane, observer, reach, clearedChrome, composerWidth, columnWidth, seatAbovePane, coverSeat } = useDockSeat(shown, false);
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const { claimScreen } = shell;
    // Native Back belongs to the expanded card while its input has focus.
    const [nativeFocused, setNativeFocused] = React.useState(false);
    const bandBoundary = React.useMemo(() => ({ ref: undefined, onLayout: () => {},
        onFocusChange: (next: boolean) => {
            if (next) claimScreen();
            if (Platform.OS !== 'web') setNativeFocused(next);
        },
    }), [claimScreen]);
    const active = shell.interactive;
    const entrance = useFloatingComposerEntrance(true);
    const { dockRef, panelRef, cardTop, measureCardTop } = useDockedCardTop();
    // Where the person moved the open dock, kept while this editor lives: from page to page and through a fold.
    const [move, setMove] = React.useState<NewSessionDockMove | null>(null);
    const movable = Platform.OS === 'web' && !phone;
    const [lifted, setLifted] = React.useState(false);
    const moved = movable && (move !== null || lifted);
    // The page under the open dock keeps room after its last row up to the top of the dock's frost, so nothing stays
    // hidden or blurred there (Home's last row, a Settings page's end); a Session's transcript keeps its place.
    const [dockHeight, setDockHeight] = React.useState(0);
    const frostRise = dockedBandRise(cardTop, usePageBarShown());
    React.useEffect(() => {
        if (dockHeight > 0) reportPageCover(moved ? 0 : seatAbovePane + dockHeight, frostRise, coverSeat);
    }, [coverSeat, dockHeight, frostRise, moved, reportPageCover, seatAbovePane]);
    const onDockLayout = React.useCallback((event: LayoutChangeEvent) => {
        const measured = event.nativeEvent.layout.height;
        setDockHeight((previous) => Math.abs(previous - measured) < 0.5 ? previous : measured);
        measureCardTop();
    }, [measureCardTop]);
    const { beginLeaving, close, collapse } = shell;
    const dismiss = React.useCallback(() => {
        beginLeaving();
        entrance.leave(close);
    }, [beginLeaving, close, entrance.leave]);
    // Folding plays the same exit; the pill takes the seat once the card has gone, and the draft is kept.
    const fold = React.useCallback(() => {
        beginLeaving();
        entrance.leave(collapse);
    }, [beginLeaving, collapse, entrance.leave]);
    const openCreated = React.useCallback((href: string) => { router.push(href as Href); }, [router]);
    const host = React.useMemo<NewSessionEmbeddedHost>(() => ({
        ...shell.host,
        documentActive: shell.retained,
        onOpenStartedSession: openCreated,
        onLeavePendingLaunch: fold,
        composerPanelRef: panelRef,
        // After the draft's own actions, on its title line (a Bot's name) or else its status row.
        ...(shell.host.pageOwned
            ? { onClosePageOwned: dismiss }
            : { statusTrailingActions: <DockedHostActions phone={phone} onFold={fold} onClose={dismiss} /> }),
    }), [dismiss, fold, openCreated, panelRef, phone, shell.host, shell.retained]);
    const draftId = typeof shell.host.params.draftId === 'string' ? shell.host.params.draftId : null;
    const activeBefore = React.useRef(active);
    React.useLayoutEffect(() => {
        if (!active && activeBefore.current) {
            if (draftId) requestRegisteredComposerBlur({ kind: 'newSession', instanceId: draftId });
            setNativeFocused(false);
        } else if (active && !activeBefore.current) {
            entrance.restore();
        }
        activeBefore.current = active;
    }, [active, draftId, entrance.restore]);
    const layer = useEscapeLayer({
        priority: ESCAPE_LAYER_PRIORITIES.overlay,
        enabled: active,
        allowEditableTarget: true,
        // The card stays open while the person works on the page behind it, so a key pressed there is the page's.
        onEscape: () => {
            if (Platform.OS === 'web' && typeof document !== 'undefined' && dockRef.current instanceof Element
                && !dockRef.current.contains(document.activeElement)) return false;
            dismiss();
            return true;
        },
    });

    React.useEffect(() => {
        if (!active || !draftId) return;
        return focusNewSessionComposerWhenPresented(draftId);
    }, [active, draftId, shell.focusRequest]);

    const pointer = resolveOverlayPointerEvents('box-none');
    // A desktop web card opens at the Session composer's width and narrows or widens from either side edge
    // around its centre, up to the column; kept on this device like the shell's pane widths, and clamped
    // to the column it is in now (a side panel opening, a narrower window).
    const resizable = movable;
    const minWidth = Math.min(DOCK_MIN_WIDTH, composerWidth);
    const storedWidth = useLocalSetting('newSessionDockedWidthPx');
    const writeSetting = useSettingActionWriter();
    const commitDockWidth = React.useCallback(async (widthPx: number | null) => {
        await writeSetting({ anchor: 'appearance.newSessionDockedWidth' }, widthPx);
    }, [writeSetting]);
    const resetDockWidth = React.useCallback(() => commitDockWidth(null), [commitDockWidth]);
    const dockWidth = storedWidth === null ? composerWidth : Math.min(columnWidth, Math.max(minWidth, storedWidth));
    // The dock's seat in the window: where a move starts from, and with that move, where a companion rests clear of it.
    const seat = { x: pane.left + (pane.width - dockWidth) / 2, y: windowHeight - reach.bottom - dockHeight, width: dockWidth, height: dockHeight };
    const geometry = resolveNewSessionDockMoveGeometry(
        seat, { x: 0, y: 0, width: windowWidth, height: windowHeight }, movable ? move : null,
    );
    const { x, y, width, height } = geometry.rect;
    React.useEffect(() => {
        if (height > 0) reportComposer(0, 0, 0, { x, y, width, height, centred: false });
    }, [height, reportComposer, width, x, y]);
    // The frost clears within the page column: it never spills over the navigation column or a side panel.
    const sideRoom = Math.max(0, (pane.width - dockWidth) / 2);
    // The seat follows the route, the window and the bar under it; the card's content does not. One element per
    // content input lets a seat-only render (a navigation or resize, also while folded) stop at the card's frame
    // instead of redrawing the New Session screen.
    // A page opened from inside the composer uncovers itself. A phone shows it on its own screen, above the composer.
    const links = React.useMemo(() => phone ? null : { willNavigate: (href: string) => { if (leavesNewSession(href)) fold(); } }, [fold, phone]);
    const cardContent = React.useMemo(() => <AtmosphereBandBoundary.Provider value={bandBoundary}>
        <ModalRoutePresentationContext.Provider value={links}>
        <NewSessionEmbeddedHostProvider host={host}>
            <AgentInputPopoverWidthContext.Provider value="window">
                <ComposerBannerCollapseProvider key={draftId}>
                    <NewSessionScreenEntry presentation="embedded" />
                </ComposerBannerCollapseProvider>
            </AgentInputPopoverWidthContext.Provider>
        </NewSessionEmbeddedHostProvider>
        </ModalRoutePresentationContext.Provider>
        </AtmosphereBandBoundary.Provider>, [bandBoundary, draftId, host, links]);
    const card = <Animated.View onLayout={entrance.onComposerLayout} style={entrance.style}>{cardContent}</Animated.View>;
    const dock = <View
        ref={dockRef}
        testID="new-session-docked-host"
        onLayout={onDockLayout}
        style={phone ? [styles.phone, { marginBottom: reach.bottom }] : resizable ? null : { width: dockWidth }}
    >
        {/* The card clears the bar; its paint reaches only through the gap above that bar. */}
        {moved ? <DockedWindowSurface /> : shown ? <DockedBackdrop shown={active} progress={entrance.enterProgress} cardTop={cardTop}
            reach={phone ? { right: reach.right, bottom: reach.bottom - clearedChrome } : { right: sideRoom, bottom: reach.bottom }} /> : null}
        {Platform.OS === 'web' ? (
            <ResizableDockedPane testID="new-session-docked-resize" resizeEdge="both"
                widthPx={resizable ? dockWidth : columnWidth}
                minWidthPx={resizable ? minWidth : columnWidth} maxWidthPx={columnWidth}
                onCommitWidthPx={commitDockWidth} onResetRequest={resetDockWidth}>
                {card}
            </ResizableDockedPane>
        ) : card}
    </View>;
    // Keep the same seat and card wrappers through a breakpoint. Reparenting
    // the input retires its open plugin dialogs and drops the editor's caret.
    const composer = <View pointerEvents={pointer.nativePointerEvents}
        style={phone ? [pointer.webStyle, { width: '100%' }] : [styles.desktopSeat, pointer.webStyle, { marginLeft: pane.left, width: pane.width, marginBottom: reach.bottom }]}>
        <NewSessionDockMoveFrame enabled={movable} offset={move} onMove={setMove} onLifted={setLifted} cardRef={panelRef}
            seat={seat}
            geometry={geometry}>
            {dock}
        </NewSessionDockMoveFrame>
    </View>;
    return <EscapeLayerProvider layer={layer}>
        {observer}
        <NativeBackLayerBoundary active={active && nativeFocused} onRequestClose={dismiss} forwardInputBack>
        <View pointerEvents={pointer.nativePointerEvents} style={[{ flex: 1 }, pointer.webStyle]}>
            <ComposerKeyboardScaffold composerTestID="new-session-docked-composer-layer" mode="newSession" surface="transparent" reportPageComposerChrome={false} layoutBottomInset={clearedChrome} composer={composer} composerPointerEvents="box-none" pointerEvents="box-none"
                contentProps={{ pointerEvents: 'box-none' }}
                style={pointer.webStyle} contentStyle={pointer.webStyle}>
                {null}
            </ComposerKeyboardScaffold>
        </View>
        </NativeBackLayerBoundary>
    </EscapeLayerProvider>;
});

const styles = StyleSheet.create((theme) => ({
    layer: { zIndex: SCREEN_OVERLAY_Z_INDEX },
    hidden: { display: 'none' },
    desktopSeat: { alignSelf: 'flex-start', alignItems: 'center' },
    // The docked card stands on the composer's one edge, like the Session composer it becomes (boxes on 16).
    phone: { width: '100%', paddingHorizontal: COMPOSER_CONTENT_HORIZONTAL_INSET },
    pillSeat: { position: 'absolute', alignItems: 'center' },
    window: { position: 'absolute', top: -theme.space.s12, bottom: -theme.space.s12, left: -theme.space.s12, right: -theme.space.s12 },
}));
