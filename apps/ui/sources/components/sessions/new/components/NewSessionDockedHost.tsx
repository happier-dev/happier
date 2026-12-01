import * as React from 'react';
import { Platform, Pressable, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import type { Href } from 'expo-router';
import Animated, { type SharedValue } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useLaunchCurtainState } from '@/boot/launchCurtain';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useFloatingBackdropPicture } from '@/components/atmosphere/atmosphereBackdrop';
import { AtmosphereBandBoundary } from '@/components/atmosphere/atmosphereBandBoundary';
import { useAtmosphereStageSnapshot } from '@/components/atmosphere/atmosphereStage';
import { ComposerBannerCollapseProvider } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';
import { NewSessionScreenEntry } from '../NewSessionScreenEntry';
import { NewSessionEmbeddedHostProvider, type NewSessionEmbeddedHost } from '../navigation/newSessionHost';
import { useNewSessionShellHost } from '../navigation/newSessionEntry';
import { resolveNewSessionDockPaneElement } from './newSessionDockPane';
import { resolveDockedBandGeometry } from './dockedBandGeometry';
import { useFloatingComposerEntrance } from './useFloatingComposerEntrance';
import { requestRegisteredComposerBlur } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { ComposerKeyboardScaffold } from '@/components/sessions/keyboardAvoidance';
import { PopoverScope } from '@/components/ui/popover';
import { useModalPortalTarget } from '@/modal/portal/ModalPortalTarget';
import { EscapeLayerProvider, ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { resolveOverlayPointerEvents } from '@/components/ui/overlays/resolveOverlayPointerEvents';
import { SCREEN_OVERLAY_Z_INDEX } from '@/components/ui/overlays/overlayLayers';
import { NativeBackLayerBoundary } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ScrimBand } from '@/components/ui/overlays/ScrimBand';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from '@/components/sessions/agentInput/composerContentInset';
import { useSessionViewContentBottomSpacing } from '@/components/sessions/shell/view/useSessionViewContentBottomSpacing';
import { SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX } from '@/components/sessions/shell/view/resolveSessionViewContentBottomSpacing';
import { useReportSessionCockpitFloatingBottomChromeHeight, useSessionCockpitBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useActiveServerAccountScope, useSession, useSetting } from '@/sync/store/hooks';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { focusNewSessionComposerWhenPresented } from '../navigation/newSessionComposerFocus';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { OVERLAY_CAPSULE_BUTTON_SIZE, OverlayCapsuleButton } from '@/components/ui/overlays/OverlayCapsuleButton';
import { ResizableDockedPane } from '@/components/ui/panels/ResizableDockedPane';
import { AgentInputPopoverWidthContext } from '@/components/sessions/agentInput/selection/useAgentInputPopoverLayout';
import { AGENT_INPUT_QUIET_ICON_SIZE_PX } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { NewSessionComposerCloseButton } from './NewSessionComposerCloseButton';
import { useNewSessionDraftDockPresentation } from '../hooks/useNewSessionDraftPresentation';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { t } from '@/text';
import { blurActiveElementOnWeb } from '@/utils/platform/deferOnWeb';

/** A narrowed card stops at the dialog width (or the pane's composer width, when that is narrower). */
const DOCK_MIN_WIDTH = PAGE_LIST_METRICS.dialogWidthPx.default;

/** The page column the dock centres on, in window coordinates: its left edge, width and bottom edge. */
type DockPane = Readonly<{ left: number; width: number; bottom: number }>;

/**
 * Where the page column sits, measured from the shell the page draws (web desktop; it follows the window,
 * the navigation column, a side panel and the page shown). Elsewhere the window is the column.
 */
function useDockPane(enabled: boolean, windowWidth: number, windowHeight: number, origin: unknown): DockPane {
    const pathname = usePathname();
    const [measured, setMeasured] = React.useState<DockPane | null>(null);
    React.useEffect(() => {
        if (!enabled || typeof document === 'undefined' || typeof ResizeObserver === 'undefined') return undefined;
        let observed: Element | null = null;
        const update = () => {
            const element = resolveNewSessionDockPaneElement(origin);
            if (element !== observed) {
                if (observed) observer.unobserve(observed);
                observed = element;
                if (element) observer.observe(element);
            }
            if (!element) return;
            const rect = element.getBoundingClientRect();
            const next = { left: Math.round(rect.left), width: Math.round(rect.width), bottom: Math.round(rect.bottom) };
            setMeasured((previous) => previous && previous.left === next.left && previous.width === next.width
                && previous.bottom === next.bottom ? previous : next);
        };
        const observer = new ResizeObserver(update);
        update();
        // A page shown by this navigation lays out after it.
        const frame = requestAnimationFrame(update);
        window.addEventListener('resize', update);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('resize', update);
            observer.disconnect();
        };
    }, [enabled, pathname, origin]);
    return enabled && measured ? measured : { left: 0, width: windowWidth, bottom: windowHeight };
}

/**
 * Where the dock sits: a phone seats it above whatever bar the page has, full width; a desktop seats it in the
 * page's Session composer's column at that composer's width, with half the bottom margin that composer keeps, so
 * New stands just under where the Session continues after Send. The card and its folded pill share the seat.
 */
function useDockSeat(presented = true) {
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const phone = isMobileLayoutWidth(width);
    const origin = useNewSessionShellHost()?.origin ?? null;
    const pane = useDockPane(presented && Platform.OS === 'web' && !phone, width, height, origin);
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
    // What stands above the dock (a Session composer) ends this far above it: its own gap and bottom padding.
    const clearanceAbove = sessionComposerGap + SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX;
    return { phone, pane, reach, pillBottom, clearedChrome, dockGap, clearanceAbove, composerWidth, columnWidth, windowWidth: width };
}

/** The folded dock: a capsule in the card's seat that names it and marks a draft with text. Pressing it is New again. */
function DockedPill() {
    const shell = useNewSessionShellHost()!;
    const { pane, pillBottom } = useDockSeat();
    const scope = useActiveServerAccountScope() ?? null;
    const draftId = typeof shell.host.params.draftId === 'string' ? shell.host.params.draftId : null;
    const { hasText, isBot, name } = useNewSessionDraftDockPresentation(scope, draftId);
    // A named draft folds to its name; the kind's "New …" stands in only until it has one (UI refinements, F6).
    const label = name ?? (isBot ? t('bots.new') : t('sessionDrafts.new.action'));
    const { open } = shell;
    const restore = React.useCallback(() => open(), [open]);
    return <View pointerEvents="box-none" style={[styles.pillSeat, { left: pane.left, width: pane.width, bottom: pillBottom }]}>
        <OverlayCapsuleButton testID="new-session-docked-pill" icon="caret-up" label={label} dot={hasText}
            accessibilityLabel={label} accessibilityValue={hasText ? { text: t('sessionDrafts.badge') } : undefined}
            onPress={restore} />
    </View>;
}

/**
 * The frost around the dock, carrying the picture of whatever the page shows. On a phone it is seated on the
 * card itself, not on the status row above it (`cardTop`, the card's offset in the dock), so it eases out from
 * the card's edge as 0.2's did; seated on the header it started a header-plus-gap too high. A desktop band
 * seats the whole dock: its header stands inside the band's held tier.
 */
function DockedBackdrop(props: Readonly<{ shown: boolean; progress: SharedValue<number>; phone: boolean; cardTop: number; clearanceAbove: number; reach: Readonly<{ left?: number; right: number; bottom: number }> }>) {
    const stage = useAtmosphereStageSnapshot().stage;
    const picture = useFloatingBackdropPicture(stage?.backdrop ?? null);
    const strength = useSetting('newSessionBackdropStrengthV1');
    // One seat rule for every width: the band holds the docked stack's measured content and dissolves upward
    // from its top over the same short ramp (owner 2026-11-11, item 20).
    const geometry = resolveDockedBandGeometry({ phone: props.phone, cardTop: props.cardTop, clearanceAbove: props.clearanceAbove });
    return <ScrimBand testID="new-session-docked-band" shown={props.shown} progress={props.progress} picture={picture} strength={strength} reach={props.reach}
        seatTop={geometry.seatTop} axes={geometry.axes} rampHeight={geometry.rampHeight} />;
}

/** The root keeps the card above the navigator and consumes only the first outside keyboard-dismissal tap. */
export function NewSessionDockedHost(props: React.PropsWithChildren<{ enabled?: boolean }>) {
    return <View style={{ flex: 1 }}>
        {props.children}
        {props.enabled !== false ? <NewSessionDockedRuntime /> : null}
    </View>;
}

function NewSessionDockedRuntime() {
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
    const pointer = resolveOverlayPointerEvents('box-none');
    const shown = shell?.visible === true && !shell.collapsed;
    const active = shell?.holdsComposerSeat === true;
    const setRetainedView = React.useCallback((view: View | null) => {
        // React Native Web does not forward the HTML inert attribute.
        if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && view instanceof HTMLElement) {
            view.toggleAttribute('inert', !active);
        }
    }, [active]);
    return <>
        {/* Keep one mounted editor after the first open. Its exact document remains readable while
            navigating to a picker, and close releases document authority separately. */}
        {shell?.composerMounted ? <PluginSurfaceFocusEligibilityProvider active={active}>
            <View ref={setRetainedView} testID="new-session-docked-retained" pointerEvents={active ? pointer.nativePointerEvents : 'none'}
                aria-hidden={active ? undefined : true}
                importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
                style={[StyleSheet.absoluteFillObject, styles.layer, pointer.webStyle, shown ? null : styles.hidden]}>
                <React.Suspense fallback={null}>
                    <PopoverScope><DockedComposer shown={shown} /></PopoverScope>
                </React.Suspense>
            </View>
        </PluginSurfaceFocusEligibilityProvider> : null}
        {shell?.visible && shell.collapsed ? <DockedPill /> : null}
    </>;
}

function DockedComposer({ shown }: Readonly<{ shown: boolean }>) {
    const shell = useNewSessionShellHost()!;
    const router = useRouter();
    const { phone, pane, reach, clearedChrome, dockGap, clearanceAbove, composerWidth, columnWidth, windowWidth: width } = useDockSeat(shown);
    const portalTarget = useModalPortalTarget();
    const composerRef = React.useRef<View | null>(null);
    // The keyboard catcher belongs to the visible card. Folding and hiding explicitly release it.
    const [nativeFocused, setNativeFocused] = React.useState(false);
    const bandBoundary = React.useMemo(() => ({ ref: undefined, onLayout: () => {},
        onFocusChange: (next: boolean) => { if (Platform.OS !== 'web') setNativeFocused(next); },
    }), []);
    const active = shell.holdsComposerSeat;
    const entrance = useFloatingComposerEntrance(true);
    // The page under the dock clears it like the shell's other floating band, so nothing it covers is out of reach.
    const reportCoveredBottom = useReportSessionCockpitFloatingBottomChromeHeight(active);
    // What the page under the card must clear past its own bottom edge: on a phone the gap above the bar; on a
    // desktop the card sits in the page's pane, so only its gap above that pane's bottom.
    const coveredGap = phone ? reach.bottom - clearedChrome : dockGap;
    // The card's offset under the dock's status row, where a phone band is seated. Any change above the card
    // (the status line appearing or wrapping) also resizes the dock, so its layout is when to re-read it.
    const panelRef = React.useRef<View | null>(null);
    // What the draft stacks above its card (a New bot's name and purpose) is part of the docked composer: the band
    // rises from there, so page rows never show through that text (owner 2026-11-11, New bot 02).
    const topContentRef = React.useRef<View | null>(null);
    const [cardTop, setCardTop] = React.useState(0);
    const onDockLayout = React.useCallback((event: LayoutChangeEvent) => {
        reportCoveredBottom(event.nativeEvent.layout.height + coveredGap);
        const dockNode = composerRef.current;
        const seat = topContentRef.current ?? panelRef.current;
        if (!phone || !seat || !dockNode) return;
        seat.measureLayout(dockNode, (_x, y) => setCardTop((previous) => Math.abs(previous - y) < 0.5 ? previous : y), () => {});
    }, [coveredGap, phone, reportCoveredBottom]);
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
    // Open hands the seat to the Session it started: that page's own composer and its permission footer take the
    // card's column, so the card folds to its pill (same exit, draft kept) as the Session opens.
    const openCreated = React.useCallback((href: string) => {
        router.push(href as Href);
        fold();
    }, [fold, router]);
    const host = React.useMemo<NewSessionEmbeddedHost>(() => ({
        ...shell.host,
        documentActive: shell.retained,
        onOpenStartedSession: openCreated,
        composerPanelRef: panelRef,
        composerTopContentRef: topContentRef,
        // The status row is the card's header, seated on the dock's frost: quiet icons, as on every width.
        // A phone keeps its labelled draft actions and has no fold (portrait Docked is never collapsed).
        // Unwrapped, so each icon is the row's own item and takes the row's one gap, like the draft actions.
        statusTrailingActions: <>
            {phone ? null : <IconButton testID="new-session-docked-collapse" variant="plain" iconName="caret-down" tooltipPlacement="top"
                size={AGENT_INPUT_QUIET_ICON_SIZE_PX}
                accessibilityLabel={t('common.collapse')} tooltip={t('common.collapse')} onPress={fold} />}
            <NewSessionComposerCloseButton onPress={dismiss} />
        </>,
    }), [dismiss, fold, openCreated, phone, shell.host, shell.retained]);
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
        onEscape: () => { dismiss(); return true; },
    });

    React.useEffect(() => {
        if (!active || !draftId) return;
        return focusNewSessionComposerWhenPresented(draftId);
    }, [active, draftId, shell.focusRequest]);

    React.useEffect(() => {
        if (!active || Platform.OS !== 'web' || !isMobileLayoutWidth(width) || typeof document === 'undefined') return;
        let dismissingKeyboard = false;
        const dismissKeyboardFirst = (event: PointerEvent) => {
            dismissingKeyboard = false;
            const node = composerRef.current as unknown as HTMLElement | null;
            const active = document.activeElement;
            const target = event.target;
            if (!(target instanceof Node) || !node || !(active instanceof HTMLElement)) return;
            if (node.contains(target) || portalTarget?.contains(target)) return;
            if (!node.contains(active) || !active.matches('input, textarea, [contenteditable="true"]')) return;
            dismissingKeyboard = true;
            blurActiveElementOnWeb();
            event.preventDefault();
            event.stopPropagation();
        };
        const consumeDismissalClick = (event: MouseEvent) => {
            if (!dismissingKeyboard) return;
            dismissingKeyboard = false;
            event.preventDefault();
            event.stopPropagation();
        };
        document.addEventListener('pointerdown', dismissKeyboardFirst, true);
        document.addEventListener('click', consumeDismissalClick, true);
        return () => {
            document.removeEventListener('pointerdown', dismissKeyboardFirst, true);
            document.removeEventListener('click', consumeDismissalClick, true);
        };
    }, [active, portalTarget, width]);

    const pointer = resolveOverlayPointerEvents('box-none');
    // A desktop web card opens at the Session composer's width and narrows or widens from either side edge
    // around its centre, up to the column; kept on this device like the shell's pane widths, and clamped
    // to the column it is in now (a side panel opening, a narrower window).
    const resizable = Platform.OS === 'web' && !phone;
    const minWidth = Math.min(DOCK_MIN_WIDTH, composerWidth);
    const storedWidth = useLocalSetting('newSessionDockedWidthPx');
    const writeSetting = useSettingActionWriter();
    const commitDockWidth = React.useCallback(async (widthPx: number | null) => {
        await writeSetting({ anchor: 'appearance.newSessionDockedWidth' }, widthPx);
    }, [writeSetting]);
    const resetDockWidth = React.useCallback(() => commitDockWidth(null), [commitDockWidth]);
    const dockWidth = storedWidth === null ? composerWidth : Math.min(columnWidth, Math.max(minWidth, storedWidth));
    // The frost clears within the page column: it never spills over the navigation column or a side panel.
    const sideRoom = Math.max(0, (pane.width - dockWidth) / 2);
    // The seat follows the route, the window and the bar under it; the card's content does not. One element per
    // content input lets a seat-only render (a navigation or resize, also while folded) stop at the card's frame
    // instead of redrawing the New Session screen.
    const cardContent = React.useMemo(() => <AtmosphereBandBoundary.Provider value={bandBoundary}>
        <NewSessionEmbeddedHostProvider host={host}>
            <AgentInputPopoverWidthContext.Provider value="window">
                <ComposerBannerCollapseProvider key={draftId}>
                    <NewSessionScreenEntry presentation="embedded" />
                </ComposerBannerCollapseProvider>
            </AgentInputPopoverWidthContext.Provider>
        </NewSessionEmbeddedHostProvider>
        </AtmosphereBandBoundary.Provider>, [bandBoundary, draftId, host]);
    const card = <Animated.View onLayout={entrance.onComposerLayout} style={entrance.style}>{cardContent}</Animated.View>;
    const dock = <View
        ref={composerRef}
        testID="new-session-docked-host"
        onLayout={onDockLayout}
        style={phone ? [styles.phone, { marginBottom: reach.bottom }] : resizable ? null : { width: dockWidth }}
    >
        {/* The card clears the bar; its paint reaches only through the gap above that bar. */}
        {shown ? <DockedBackdrop shown={active} progress={entrance.enterProgress} phone={phone} cardTop={cardTop} clearanceAbove={clearanceAbove}
            reach={phone ? { right: reach.right, bottom: reach.bottom - clearedChrome } : { left: sideRoom, right: sideRoom, bottom: reach.bottom }} /> : null}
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
        {dock}
    </View>;
    return <EscapeLayerProvider layer={layer}>
        <NativeBackLayerBoundary active={active && nativeFocused} onRequestClose={dismiss} forwardInputBack>
        <View pointerEvents={pointer.nativePointerEvents} style={[{ flex: 1 }, pointer.webStyle]}>
            {/* With the keyboard up, the first tap outside the card only puts it away. */}
            {active && Platform.OS !== 'web' && nativeFocused ? <Pressable
                testID="new-session-docked-dismiss-keyboard" style={StyleSheet.absoluteFillObject}
                accessibilityRole="button" accessibilityLabel={t('common.dismissKeyboard')}
                onPress={() => {
                    if (draftId) requestRegisteredComposerBlur({ kind: 'newSession', instanceId: draftId });
                }} /> : null}
            <ComposerKeyboardScaffold mode="newSession" surface="transparent" layoutBottomInset={clearedChrome} composer={composer} composerPointerEvents="box-none" pointerEvents="box-none"
                contentProps={{ pointerEvents: 'box-none' }}
                style={pointer.webStyle} contentStyle={pointer.webStyle}>
                {null}
            </ComposerKeyboardScaffold>
        </View>
        </NativeBackLayerBoundary>
    </EscapeLayerProvider>;
}

const styles = StyleSheet.create((theme) => ({
    layer: { zIndex: SCREEN_OVERLAY_Z_INDEX },
    hidden: { display: 'none' },
    desktopSeat: { alignSelf: 'flex-start', alignItems: 'center' },
    // The docked card stands on the composer's one edge, like the Session composer it becomes (boxes on 16).
    phone: { width: '100%', paddingHorizontal: COMPOSER_CONTENT_HORIZONTAL_INSET },
    pillSeat: { position: 'absolute', alignItems: 'center' },
}));
