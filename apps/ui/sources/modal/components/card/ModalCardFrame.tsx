import * as React from 'react';
import { Animated, Dimensions, Platform, ScrollView, StyleSheet as NativeStyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { shadowLevelStyle } from '@/shadowElevation';
import { resolveThemeSurfaceBorderStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { resolveThemeRaisedEdge } from '@/components/ui/surfaces/themeRaisedEdge';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { surfaceUsesRim } from '@/components/ui/surfaces/surfaceEdgeTreatment';
import { RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';
import { ContainedPageScopeProvider, SCROLL_CONTENT_EDGE_CLIP } from '@/components/ui/lists/listPresentation';
import { SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { ModalCardBody } from './ModalCardBody';
import { PopoverScrollSourceProvider, usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { PopoverBoundaryProvider, usePopoverBoundary } from '@/components/ui/popover/PopoverBoundary';
import { ModalCardHeader } from './ModalCardHeader';
import { ModalCardFlowBackContext, type ModalCardFlowBack } from './ModalCardFooterActions';
import { HAPPIER_MODAL_HEADER_METRICS } from '@happier-dev/plugin-ui/presentation';
import { SHEET_GRABBER_ZONE_PX, SheetDragHandlersProvider, SheetDragZone, SheetGrabber, useIsBottomSheet, useSheetDismiss, useSheetDrag } from './sheetDragDismiss';
import { resolveHappierFlowSheetGeometry } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { ModalCardShownHeightContext, type ModalCardShownHeight } from './modalCardShownHeight';
import { useBottomFooterReport } from './bottomFooterExtent';
import { useReportOpenMenuRect, type OpenMenuRect } from '@/components/ui/overlays/openMenuRects';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { useModalCardDimensions, type ModalCardDimensionOptions, type ModalCardSizePreset } from './useModalCardDimensions';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { resolveOverlayMotionPreset, useOverlayMotionAnimation } from '@/components/ui/overlays/motion/overlayMotion';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { useIsInsideModalBoundary, useModalContentViewport } from '../../context/ModalBoundaryContext';

const UNDER_SCROLLBAR_CLIP = { overflowX: 'clip' } as unknown as ViewStyle;
const MENU_FOOTER_EDGE = Object.freeze({ paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx });

/** A flow sheet's one gutter, footer padding and phone body room: the geometry a hosted guest's sheet reads too. */
function resolveFlowSheetGeometry(theme: Readonly<{ space: Readonly<{ s12: number; s16: number; s20: number; s24: number }> }>, bottomSheet: boolean) {
    return resolveHappierFlowSheetGeometry(theme.space, bottomSheet);
}

/**
 * The edge a flow sheet's (`header: 'question'`) body content stands on, the same edge as its footer: bodies take
 * their horizontal padding from here, never a literal of their own (deploy-flow-final: 24 wide, 20 on a phone).
 */
export function useFlowSheetGutterPx(): number {
    const { theme } = useUnistyles();
    const bottomSheet = useIsBottomSheet();
    const pageGutter = React.useContext(FlowSheetPageGutterContext);
    return pageGutter ?? resolveFlowSheetGeometry(theme, bottomSheet).gutterPx;
}

/**
 * A flow's body placed on a page (`ModalCardPageFlow`) stands on the page section's own edge, not a sheet's gutter:
 * inside this scope `useFlowSheetGutterPx` answers 0 and the page's section owns the inset.
 */
const FlowSheetPageGutterContext = React.createContext<number | null>(null);

export function FlowSheetPageGutterScope(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    return <FlowSheetPageGutterContext.Provider value={0}>{props.children}</FlowSheetPageGutterContext.Provider>;
}

/** The flow sheet's edges its footer pads, for what a footer draws out to the sheet's own edge (a question's planet). */
export function useFlowSheetFooterEdges(bottomSheet: boolean): Readonly<{ gutterPx: number; bottomPx: number }> {
    const { theme } = useUnistyles();
    const geometry = resolveFlowSheetGeometry(theme, bottomSheet);
    return { gutterPx: geometry.gutterPx, bottomPx: geometry.footerPadding.paddingBottom };
}

/** The flow sheet's wide footer room above its actions, which a page placement keeps between its body and footer. */
export function useFlowSheetFooterTopPx(): number {
    const { theme } = useUnistyles();
    return resolveFlowSheetGeometry(theme, false).footerPadding.paddingTop;
}

/** The rail an `aside` takes beside the card's own width (plans-system r2: 300 beside the 560 sheet). */
export const MODAL_CARD_ASIDE_WIDTH_PX = 300;

const NO_POPOVER_BOUNDARY: React.RefObject<unknown> = { current: null };

type ModalCardFrameProps = Readonly<{
    children: React.ReactNode;
    /** Pending initial reads lay out without painting, preserving their mounted content. */
    contentReady?: boolean;
    /** Raw custom-modal bodies retain this same ancestry when they publish card chrome. */
    framed?: boolean;
    /** `overContent`: the card's glass stands over whatever the page shows (see the chrome's `material`). */
    material?: 'glass' | 'solid' | 'overContent';
    /**
     * `none`: no title band; the content is the top of the card. The title remains the accessible name.
     * `question`: a flow sheet's head (`HappierModalHeader` `question`): the brand band, `headerTop`, the step's
     * question centred with its lead. Flows pair it with `size: 'md'`, `scrollHost: 'bounded'`, a `screenKey` per step
     * and the modal's `webPlacement: 'top'`, so the width never moves and the head stays put between steps.
     */
    header?: 'band' | 'none' | 'question';
    /** `question` only: the flow's step dots (`WizardStepDots kind="flow"`) or a result's `HappierFlowResultLine`. */
    headerTop?: React.ReactNode;
    /**
     * `wide`: the band's text and close stand on the content's 24 edge (a phone keeps the page gutter).
     * `menu`: the band and the footer stand on the menu text edge, with the menu's group titles and rows (a popover's sheet).
     */
    headerInset?: 'wide' | 'menu';
    leading?: React.ReactNode;
    /** `above`: on a phone the leading slot takes its own row; the title stands beneath it. */
    leadingPlacement?: 'above' | null;
    title?: React.ReactNode;
    subtitle?: React.ReactNode;
    /** `1`: the subtitle stays on one line and ends in an ellipsis. */
    subtitleLines?: 1 | 2;
    actions?: React.ReactNode;
    /** `icons`: icon-only actions, kept on the title's line (see `HappierModalHeader`). */
    actionsFit?: 'icons';
    /** A form's completion control in the close control's place (see `ModalCardHeader`). */
    completion?: React.ReactNode;
    footer?: React.ReactNode;
    /**
     * A flow's way back one step, declared once and drawn once: a phone flow sheet (`header: 'question'`) draws it as
     * the head's chevron opposite the close (deploy-flow-final f-*-390); everywhere else, a band header on a phone sheet
     * included, the footer draws it as the ghost Back beside its primary (`ModalCardFooterActions`).
     */
    back?: ModalCardFlowBack;
    /** A left rail the card's full height beside its head, body and footer (see the chrome's `aside`). */
    aside?: React.ReactNode;
    scrollHost?: 'overlay' | 'body' | 'bounded';
    /**
     * `bounded` only: names the screen the card shows. The card keeps its tallest height within one screen (a
     * narrowed list never shrinks under the person); a new key, such as a wizard's next step or a settled run,
     * lets it fit the new content. A card that names no screens takes each new title as a new screen (a scanner's
     * paste view under its own question fits that view).
     */
    screenKey?: string;
    bodyScroll?: 'none' | 'auto';
    onClose?: () => void;
    onFrameHeightChange?: (height: number) => void;
    size?: ModalCardSizePreset;
    testID?: string;
    titleTestID?: string;
    subtitleTestID?: string;
    closeButtonTestID?: string;
    style?: StyleProp<ViewStyle>;
    headerStyle?: StyleProp<ViewStyle>;
    bodyStyle?: StyleProp<ViewStyle>;
    footerStyle?: StyleProp<ViewStyle>;
    dimensions?: ModalCardDimensionOptions;
    /**
     * The shell holds this card's top edge high in the window (`webPlacement: 'top'`): how many top-placed cards lie
     * under it. Its bound is what remains below that edge.
     */
    topPlacementDepth?: number;
    /** `sheet`: a phone bottom sheet — full width, top corners only, the safe area inside its body. */
    presentation?: 'card' | 'sheet' | 'fullscreen';
    /** A card standing in a column narrower than its own width: its question head reads as a phone sheet's. */
    compact?: boolean;
    /** A card whose question head scrolls with its body, as a phone sheet's does (the words come from outside Happier). */
    scrollsHead?: boolean;
    /** Full-page chrome paints to the edge and keeps its controls inside the safe area. */
    safeAreaInsets?: Readonly<{ top: number; right: number; bottom: number; left: number }>;
    /** The bottom safe area a sheet pads inside itself (its host reached the edge). */
    sheetBottomInset?: number;
}>;


const sheetFrameGeometry = {
    alignSelf: 'stretch',
    flexShrink: 1,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
} satisfies ViewStyle;

const stylesheet = StyleSheet.create((theme) => ({
    shadowFrame: (sheet: boolean) => ({
        backgroundColor: 'transparent',
        borderRadius: theme.borderRadius.modalCard,
        // Web draws the elevation on its own plate (`elevationPlate`).
        ...(Platform.OS === 'web' ? null : shadowLevelStyle(theme.colors.shadowLevels[4])),
        alignSelf: 'center',
        minHeight: 0,
        ...(sheet ? sheetFrameGeometry : null),
    }),
    // On web the card's elevation is a layer beside its glass, never on an ancestor of it: a leaving card then drops
    // its shadow by opacity on the compositor with its paint and content. Drawn on the frame, the shadow could only
    // fade on the main thread, and a busy close left it standing as an empty outline (MACH-SANDBOX r10 add-close).
    elevationPlate: (sheet: boolean) => ({
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        pointerEvents: 'none',
        borderRadius: theme.borderRadius.modalCard,
        ...shadowLevelStyle(theme.colors.shadowLevels[4]),
        ...(sheet ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 } : null),
    }),
    clipSurface: {
        borderRadius: theme.borderRadius.modalCard,
        ...resolveThemeSurfaceBorderStyle({
            borderColor: theme.colors.border.modal,
            edge: resolveThemeRaisedEdge(theme, 'modal'),
            rim: surfaceUsesRim('floating', theme.dark),
        }),
        overflow: 'hidden',
        flexDirection: 'column',
        minHeight: 0,
    },
    sheetFrame: sheetFrameGeometry,
    fullscreenFrame: {
        alignSelf: 'stretch',
        minHeight: 0,
    },
    fullscreenSurface: {
        overflow: 'hidden',
        flexDirection: 'column',
        minHeight: 0,
    },
    // Card chrome owns the edge inset; consumers arrange actions, not the card's padding.
    footer: {
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s12,
    },
    bodyScrollView: {
        flexGrow: 1,
        flexShrink: 1,
        minHeight: 0,
    },
    bodyScrollContent: {
        flexGrow: 1,
        minHeight: 0,
    },
    bodyBounded: {
        flexGrow: 1,
        flexShrink: 1,
        minHeight: 0,
        overflow: 'hidden',
    },
    boundedSurface: {
        // Fills a frame that kept its earlier height; sized by content otherwise.
        flexGrow: 1,
        flexShrink: 1,
        minHeight: 0,
    },
    // Drawn after the card's own column, so what leaves the picture (the pass's assembling digits) passes over it.
    aside: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        width: MODAL_CARD_ASIDE_WIDTH_PX,
        pointerEvents: 'box-none',
    },
    asideGround: {
        ...StyleSheet.absoluteFill,
        backgroundColor: theme.colors.surface.inset,
        borderRightWidth: StyleSheet.hairlineWidth,
        borderRightColor: theme.colors.border.default,
        pointerEvents: 'none',
    },
    asideContent: {
        alignItems: 'center',
        paddingTop: theme.space.s32,
        paddingBottom: theme.space.s24,
    },
    bodyUnscrolled: {
        flexGrow: 0,
        flexShrink: 0,
        overflow: 'visible',
    },
}));

export function ModalCardFrame(props: ModalCardFrameProps) {
    const { theme } = useUnistyles();
    const overLivePicture = React.useContext(GlassLivePictureBackdropContext);
    const styles = stylesheet;
    const framed = props.framed !== false;
    const scrollHost = framed ? props.scrollHost ?? 'overlay' : 'overlay';
    const sheet = framed && props.presentation === 'sheet';
    const fullscreen = framed && props.presentation === 'fullscreen';
    const bodyScroll = framed ? props.bodyScroll ?? 'none' : 'none';
    // `bounded` sizes to its content up to the viewport bound; `body` and fullscreen take the bound as their height.
    const bounded = framed && scrollHost === 'bounded' && !fullscreen;
    const fixedHeight = framed && (scrollHost === 'body' || fullscreen);
    const reducedMotion = useReducedMotionPreference();
    const flowSheetGeometry = resolveFlowSheetGeometry(theme, sheet);
    // A card that scrolls its own body is the scroll source of the lists inside it; otherwise they keep the modal's.
    const bodyScrollRef = React.useRef<ScrollView | null>(null);
    const inheritedScrollSource = usePopoverScrollSourceRef();
    // A body that does not scroll hands its content exactly its own height, so content that owns its
    // scrolling (a placement list, a catalog beside its details) is the one scroller and reaches its end.
    // The viewport is a View, not a disabled ScrollView: native virtualized children must remain the only scroll owner.
    // A fixed-height body gives an exact height: under a mere cap, native flex children below it still lay
    // out at their full height (iOS QA: the Customize list stayed 1122 pt tall in a 522 pt body).
    const boundsContent = (fixedHeight || bounded) && bodyScroll !== 'auto';
    // Choose once at presentation: publishing chrome must not retire the body's pending input.
    // On native, content framed as bounded from the start owns its scrolling in a plain View. Content that opens
    // unframed can still ask for any frame, so it opens in a ScrollView that stays off until its frame scrolls:
    // in a View a sheet that asked for `bodyScroll: 'auto'` could never reach its last row. A picker with its own
    // virtualized list therefore gives `Modal.show` its frame.
    const [usesScrollView] = React.useState(() => Platform.OS === 'web' || !boundsContent);
    // A scrolled body fades into the head and the footer at whichever edge has more to read, as other scrolled
    // surfaces do, so content never meets them with no cue (REREVIEW-C-1207 #10). The mask is a web style.
    const bodyFaded = bodyScroll === 'auto' && Platform.OS === 'web';
    // A phone flow sheet whose body the frame scrolls carries its question head in that scroll: a tall head (a connect
    // picture over long names) leaves with the content instead of holding the short screen, and the footer stays pinned.
    // Its back and close stay pinned beside the grabber (mcp-connect r5 a-phone-summary), so the frame tracks the top
    // edge on every platform: once scrolled, the viewport starts below them (`pinnedRowPx`). A wide card keeps its head in place
    // unless it asks to scroll it (`scrollsHead`);
    // content that owns its own scrolling (`bodyScroll: 'none'`) needs the exact viewport under a fixed head, and a
    // form's completion keeps the title's row. The grabber stays the drag handle.
    const headScrolls = (sheet || props.scrollsHead === true) && props.header === 'question' && bodyScroll === 'auto' && props.completion == null;
    const tracksBodyEdges = bodyFaded || headScrolls;
    const bodyFades = useScrollEdgeFades({ enabledEdges: { top: tracksBodyEdges, bottom: bodyFaded } });
    const clearedTopPx = headScrolls && bodyFades.visibility.top
        ? HAPPIER_MODAL_HEADER_METRICS.question.compact.pinnedRowPx + (sheet ? 0 : SHEET_GRABBER_ZONE_PX) : 0;
    const bodyMaskStyle = React.useMemo(() => bodyFaded
        ? resolveVerticalScrollEdgeMaskStyle(bodyFades.visibility, { fadeSize: theme.space.s16 }) : null,
    [bodyFaded, bodyFades.visibility, theme.space.s16]);
    const [bodyHeight, setBodyHeight] = React.useState(0);
    const onBodyLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.round(event.nativeEvent.layout.height);
        setBodyHeight(previous => (previous === height ? previous : height));
    }, []);
    const aside = framed && !sheet && !fullscreen ? props.aside ?? null : null;
    const [asideHeight, setAsideHeight] = React.useState(0);
    const onAsideLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.round(event.nativeEvent.layout.height);
        setAsideHeight(previous => (previous === height ? previous : height));
    }, []);
    const cardDimensions = useModalCardDimensions({
        ...props.dimensions,
        size: props.size ?? props.dimensions?.size,
        fullscreen,
        sheet,
        ...(props.topPlacementDepth !== undefined && !sheet ? { topPlacementDepth: props.topPlacementDepth } : null),
    });
    const dimensions = aside === null ? cardDimensions
        : { ...cardDimensions, width: cardDimensions.width + MODAL_CARD_ASIDE_WIDTH_PX };
    // A scrollbar that takes room would end a flow's fields short of its footer's actions: the content keeps the card's
    // width and the bar runs over its gutter. What lies under the bar is clipped: room to scroll sideways would let
    // whatever brings a row into view move the whole body.
    const underScrollbarWidth = Platform.OS === 'web' && props.header === 'question' && bodyScroll === 'auto'
        && !fullscreen && !sheet ? { minWidth: cardDimensions.width } : null;
    const modalViewport = useModalContentViewport();
    const nativeSheetViewportHeight = Platform.OS !== 'web' && bounded && sheet ? modalViewport?.height : undefined;
    const preferredSheetMaxHeight = nativeSheetViewportHeight === undefined
        ? undefined
        : NativeStyleSheet.flatten(props.style)?.maxHeight;
    // The host's measured viewport includes the space taken by the keyboard. A window-based cap can only reduce it.
    const nativeSheetMaxHeight = typeof preferredSheetMaxHeight === 'number' && nativeSheetViewportHeight !== undefined
        ? Math.min(preferredSheetMaxHeight, nativeSheetViewportHeight)
        : undefined;
    // A fullscreen page's width changes only with the window, so it follows the window at once both ways, into the
    // phone page and back out to the centred card: a frame drawn mid-travel overflowed a phone (Artifact History at 390).
    const committedFullscreen = React.useRef(fullscreen);
    React.useEffect(() => { committedFullscreen.current = fullscreen; }, [fullscreen]);
    const widthTravels = Platform.OS === 'web' && !fullscreen && !committedFullscreen.current;

    // A sheet its modal can dismiss draws the grabber and follows a downward drag (lab A2p).
    const sheetDismiss = useSheetDismiss();
    const dismiss = sheet ? sheetDismiss : null;
    // A head that scrolls with the body still takes the sheet down from its words while the body is at its top.
    const bodyScrolledRef = React.useRef(false);
    bodyScrolledRef.current = bodyFades.visibility.top;
    const headAtRest = React.useCallback(() => !bodyScrolledRef.current, []);
    const drag = useSheetDrag(dismiss, headScrolls ? headAtRest : undefined);
    // A centred bounded card keeps the tallest height the person has acted on while it is presented, so a pushed child
    // (a folder browser) or a narrowed list never shrinks and re-centres the container under them; it still grows. Other
    // layouts before they act (tiles measuring their width) are not kept: a screen first fits its settled content. A
    // placeholder the person watched (`useKeepModalCardHeightOnLeave`) is kept too, when its answer replaces it.
    // A top-placed flow sheet never re-centres, so a press keeps nothing there: it fits its content per step, and a
    // closed disclosure gives its room back (owner ruling 2026-12-06). A phone's flow sheet keeps the height a press
    // acted on, so a search narrowing its list never shrinks it under the finger, and a disclosure the person closes
    // (`useGiveBackModalCardHeightOnClose`) gives its room back (REREVIEW-E-1208, owner item 5).
    const fitsPerStep = props.topPlacementDepth !== undefined && !sheet;
    const givesBackOnClose = sheet && props.header === 'question';
    const [shownHeight, setShownHeight] = React.useState(0);
    const latestHeight = React.useRef(0);
    const keepActedHeight = React.useCallback(() => {
        const height = latestHeight.current;
        setShownHeight(previous => (height > previous ? height : previous));
    }, []);
    // On the web a press or key anywhere in the card is heard in the capture phase, before a control moves the flow on.
    // react-native-web drops capture-phase pointer props, so the frame listens on its own element.
    const frameRef = React.useRef<unknown>(null);
    const contentReady = props.contentReady !== false;
    const heldContent = React.useRef(false);
    React.useLayoutEffect(() => {
        if (!contentReady) heldContent.current = true;
    }, [contentReady]);
    const revealPreset = React.useMemo(() => resolveOverlayMotionPreset({
        kind: 'modal', direction: sheet ? 'bottom' : 'center',
        travelPx: sheet ? Dimensions.get('window').height : undefined,
    }), [sheet]);
    // The shell enters while initial reads settle. Once held content is ready, the mounted card gets
    // that same entrance; ordinary cards keep their shell's motion as their only entrance.
    const revealMotion = useOverlayMotionAnimation({
        visible: contentReady, disabled: !heldContent.current || !contentReady,
        preset: revealPreset, elementRef: frameRef, material: true,
    });
    const revealStyle = heldContent.current ? NativeStyleSheet.flatten(revealMotion.style) : undefined;
    React.useLayoutEffect(() => {
        const element = frameRef.current;
        if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && element instanceof HTMLElement) {
            element.inert = props.contentReady === false;
        }
    }, [props.contentReady]);
    React.useEffect(() => {
        const element = frameRef.current;
        if (!bounded || fitsPerStep || Platform.OS !== 'web' || typeof HTMLElement === 'undefined' || !(element instanceof HTMLElement)) return;
        element.addEventListener('pointerdown', keepActedHeight, true);
        element.addEventListener('keydown', keepActedHeight, true);
        return () => {
            element.removeEventListener('pointerdown', keepActedHeight, true);
            element.removeEventListener('keydown', keepActedHeight, true);
        };
    }, [bounded, fitsPerStep, keepActedHeight]);
    const screenKey = props.screenKey ?? (typeof props.title === 'string' ? `title:${props.title}` : undefined);
    const [shownScreen, setShownScreen] = React.useState(screenKey);
    if (shownScreen !== screenKey) {
        setShownScreen(screenKey);
        setShownHeight(0);
    }
    // A placeholder keeps its height for its own screen only: one that leaves because the step changed keeps nothing,
    // so the new step fits its own content.
    const presentedScreen = React.useRef(screenKey);
    presentedScreen.current = screenKey;
    const shownHeightIntents = React.useMemo<ModalCardShownHeight>(() => ({
        keep: () => {
            if (presentedScreen.current === screenKey) keepActedHeight();
        },
        giveBack: givesBackOnClose ? () => setShownHeight(0) : null,
    }), [givesBackOnClose, keepActedHeight, screenKey]);
    // A new screen opens at the top of its body: the previous step's scroll would hide the new step's summary, which
    // sits first (PAGE-ACCEPT-176 R7-D2: Vercel's details opened past its Source / Runs on rows).
    // Only a change of screen resets it: a body that has just mounted is already at its top, so nothing scrolls then.
    const scrolledScreen = React.useRef(screenKey);
    React.useLayoutEffect(() => {
        if (scrolledScreen.current === screenKey) return;
        scrolledScreen.current = screenKey;
        bodyScrollRef.current?.scrollTo({ y: 0, animated: false });
    }, [screenKey]);
    const [frameHeight, setFrameHeight] = React.useState(0);
    // A bottom-anchored card (a phone sheet, a fullscreen page) owns the window's bottom edge and its footer carries the
    // primary: the frame reports how far its footer reaches up, so what floats at the bottom stands above it.
    const reportBottomFooter = useBottomFooterReport(framed && props.footer != null
        ? sheet ? props.sheetBottomInset ?? 0 : fullscreen ? props.safeAreaInsets?.bottom ?? 0 : null
        : null);
    // A centred dialog can stand where the notice docks: it reports its place, like an open menu, and its footer's.
    const reportsPlace = useIsInsideModalBoundary() && framed && !sheet && !fullscreen;
    const hasFooter = props.footer != null;
    const footerRef = React.useRef<React.ComponentRef<typeof View>>(null);
    const reportPlace = useReportOpenMenuRect();
    const measurePlace = React.useCallback(() => {
        const frame = frameRef.current as React.ComponentRef<typeof View> | null;
        if (!reportsPlace || !frame) return;
        frame.measureInWindow((x, y, width, height) => {
            if (!frameRef.current || height <= 0) return;
            const report = (dialogActions: OpenMenuRect['dialogActions']) => reportPlace({ x, y, width, height, dialogActions });
            if (!hasFooter || !footerRef.current) { report(null); return; }
            footerRef.current.measureInWindow((footerX, footerY, footerWidth, footerHeight) => {
                if (frameRef.current) report({ x: footerX, y: footerY, width: footerWidth, height: footerHeight });
            });
        });
    }, [hasFooter, reportPlace, reportsPlace]);
    React.useLayoutEffect(() => {
        if (!reportsPlace) return;
        // A resized window moves a centred card without changing its size.
        measurePlace();
        return () => reportPlace(null);
    }, [dimensions.maxHeight, dimensions.width, measurePlace, reportPlace, reportsPlace]);
    const onFooterLayout = React.useCallback((event: LayoutChangeEvent) => {
        reportBottomFooter(event);
        measurePlace();
    }, [measurePlace, reportBottomFooter]);
    const dragLayout = dismiss ? drag.onLayout : null;
    const reportFrameHeight = props.onFrameHeightChange;
    const onFrameLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = event.nativeEvent.layout.height;
        const rounded = Math.round(height);
        if (bounded) {
            latestHeight.current = height;
            setFrameHeight(previous => (previous === rounded ? previous : rounded));
        }
        reportFrameHeight?.(rounded);
        dragLayout?.(event);
        measurePlace();
    }, [bounded, dragLayout, measurePlace, reportFrameHeight]);
    // A bounded body may grow by the room its card still has under its bound (a row that stacks its control,
    // a command's output); held to its first height, a phone sheet clipped the rest under its footer.
    const bodyCap = bounded && frameHeight > 0
        ? bodyHeight + Math.max(0, Math.round(dimensions.maxHeight) - frameHeight)
        : bodyHeight;

    // A menu opened in a centred card stays within the card's width: hung from a field near its edge, it opens from
    // the field's other edge instead of overhanging the card (U8 R4 E2). A sheet or fullscreen card already spans the
    // window, so popovers there keep whatever boundary they inherit.
    const inheritedPopoverBoundary = usePopoverBoundary();
    const ownsPopoverBoundary = framed && !sheet && !fullscreen;
    const headBack = props.back !== undefined && sheet && props.header === 'question' ? props.back : null;
    const hasHeader = framed && props.header !== 'none' && (props.leading != null || headBack !== null
        || (props.header === 'question' && props.headerTop != null)
        || props.title != null
        || props.subtitle != null
        || props.actions != null
        || props.completion != null
        || typeof props.onClose === 'function');

    const header = (part?: 'words' | 'controls') => (
        <ModalCardHeader
            {...(part ? { part } : {})}
            compact={props.compact}
            presentation={props.header === 'question' ? 'question' : 'band'}
            top={props.header === 'question' ? props.headerTop : undefined}
            leading={props.leading}
            {...(headBack ? { back: headBack } : {})}
            leadingPlacement={props.leadingPlacement}
            title={props.title}
            subtitle={props.subtitle}
            subtitleLines={props.subtitleLines}
            actions={props.actions}
            actionsFit={props.actionsFit}
            completion={props.completion}
            onClose={props.onClose}
            inset={props.headerInset}
            titleTestID={props.titleTestID}
            subtitleTestID={props.subtitleTestID}
            closeButtonTestID={props.closeButtonTestID}
            style={props.headerStyle}
        />
    );

    const body = (
        <PopoverScrollSourceProvider scrollSourceRef={usesScrollView && bodyScroll === 'auto' ? bodyScrollRef : inheritedScrollSource}>
            <ModalCardBody fill={framed && bodyScroll !== 'auto'}
                // Native flex children need the exact fixed viewport, rather than their intrinsic content height.
                style={[boundsContent && bodyHeight > 0
                    ? fixedHeight ? { height: bodyHeight, flexGrow: 0, flexShrink: 0 } : { maxHeight: bodyCap }
                    : null,
                    // A phone flow sheet's footer stands 12 under the body, so the body keeps 16 of its own below its
                    // last field (deploy-flow-final `.wb3.p`); inside the scroll, a scrolled body shows it only at its end.
                    sheet && props.header === 'question' ? { paddingBottom: flowSheetGeometry.bodyBottomPx } : null,
                    underScrollbarWidth,
                    props.bodyStyle]}>
                <PopoverBoundaryProvider boundaryRef={ownsPopoverBoundary ? frameRef : inheritedPopoverBoundary?.ref ?? NO_POPOVER_BOUNDARY}
                    axis={ownsPopoverBoundary ? 'horizontal' : inheritedPopoverBoundary?.axis ?? 'horizontal'}>
                    <ModalCardShownHeightContext.Provider value={bounded ? shownHeightIntents : null}>
                        <SurfaceFreshnessOnSheetProvider onSheet={framed && !fullscreen}>{props.children}</SurfaceFreshnessOnSheetProvider>
                    </ModalCardShownHeightContext.Provider>
                </PopoverBoundaryProvider>
            </ModalCardBody>
        </PopoverScrollSourceProvider>
    );

    return (
        <CorePluginUiPresentationScope inherit>
        <Animated.View
            ref={frameRef as React.Ref<View>}
            testID={props.testID}
            pointerEvents={props.contentReady === false ? 'none' : undefined}
            aria-hidden={props.contentReady === false || undefined}
            accessibilityElementsHidden={props.contentReady === false}
            importantForAccessibility={props.contentReady === false ? 'no-hide-descendants' : 'auto'}
            {...(framed && Platform.OS === 'web'
                ? ({ dataSet: { happyModalCardBoundary: 'true' } } as unknown as Record<string, unknown>)
                : null)}
            {...(dismiss || bounded || reportFrameHeight || reportsPlace ? { onLayout: onFrameLayout } : {})}
            {...(bounded && !fitsPerStep && Platform.OS !== 'web' ? { onTouchStart: keepActedHeight } : {})}
            style={[
                revealStyle,
                dismiss ? { transform: [
                    ...(Array.isArray(revealStyle?.transform) ? revealStyle.transform : []),
                    { translateY: drag.offset },
                ] } : null,
                // Native Animated flattens this array; one registered frame keeps its complete Unistyles link.
                framed ? (fullscreen ? styles.fullscreenFrame : styles.shadowFrame(sheet)) : null,
                sheet
                    ? { width: '100%', maxWidth: '100%' }
                    : framed ? {
                        width: dimensions.width,
                        maxWidth: dimensions.width,
                        // A card whose owner changes its width (a command surface widening for a detail
                        // column) travels to the new width instead of jumping; reduced motion snaps.
                        ...(widthTravels ? {
                            transitionProperty: 'width, max-width',
                            transitionDuration: `${reducedMotion ? 0 : motionTokens.durationMs.base}ms`,
                            transitionTimingFunction: motionTokens.easingCss.standard,
                        } as unknown as ViewStyle : null),
                    } : null,
                fixedHeight
                    ? {
                        height: dimensions.maxHeight,
                    }
                    : bounded ? { maxHeight: dimensions.maxHeight, ...(shownHeight > 0 ? { minHeight: Math.min(shownHeight, dimensions.maxHeight) } : null) } : null,
                props.style,
                nativeSheetMaxHeight === undefined ? null : { maxHeight: nativeSheetMaxHeight },
                props.contentReady === false ? { opacity: 0 } : null,
            ]}
        >
            {framed && !fullscreen && Platform.OS === 'web' ? <View style={styles.elevationPlate(sheet)} /> : null}
            <GlassLivePictureBackdropContext.Provider value={overLivePicture || props.material === 'overContent'}>
            <GlassSurface themeSurface={{ surface: 'dialog', part: 'root' }} surfaceGroup="floating" floatingRole="panel" enabled={framed && !fullscreen && props.material !== 'solid'}
                finishRole={framed ? undefined : null}
                solidColor={!framed ? 'transparent' : fullscreen ? theme.colors.surface.base : undefined} style={[
                framed ? (fullscreen ? styles.fullscreenSurface : styles.clipSurface) : null,
                scrollHost === 'body' || fullscreen ? { flex: 1 } : bounded ? styles.boundedSurface : null,
                fullscreen ? {
                    paddingTop: props.safeAreaInsets?.top ?? 0,
                    paddingRight: props.safeAreaInsets?.right ?? 0,
                    paddingBottom: props.safeAreaInsets?.bottom ?? 0,
                    paddingLeft: props.safeAreaInsets?.left ?? 0,
                } : null,
                sheet ? styles.sheetFrame : null,
                aside !== null ? { paddingLeft: MODAL_CARD_ASIDE_WIDTH_PX, minHeight: Math.min(asideHeight, dimensions.maxHeight) } : null,
            ]}>
                <SheetDragHandlersProvider panHandlers={dismiss ? drag.panHandlers : null}>
                {dismiss ? <SheetGrabber panHandlers={drag.panHandlers} {...(props.testID ? { testID: `${props.testID}.grabber` } : {})} />
                    // A phone flow's head is measured under the grabber (`HAPPIER_MODAL_HEADER_METRICS.question.compact`).
                    : sheet && hasHeader && props.header === 'question'
                        ? <SheetGrabber panHandlers={null} {...(props.testID ? { testID: `${props.testID}.grabber-room` } : {})} /> : null}
                {hasHeader ? headScrolls ? header('controls') : (
                    <SheetDragZone>{header()}</SheetDragZone>
                ) : null}

                {/* A card (not fullscreen) is a contained scope: page lists inside take its width (R-APP-7). */}
                {/* A flow sheet's lists stand on its one gutter, the footer's edge (deploy-flow-final: 24 wide, 20 on a phone). */}
                <ContainedPageScopeProvider contained={framed && !fullscreen}
                    gutterPx={props.header === 'question' ? flowSheetGeometry.gutterPx : undefined}>
                    {!usesScrollView ? (
                        <View testID={boundsContent ? 'modal-card-body-viewport' : undefined}
                            style={boundsContent ? styles.bodyBounded : styles.bodyUnscrolled}
                            onLayout={boundsContent ? onBodyLayout : undefined}>
                            {body}
                        </View>
                    ) : <ScrollView
                        ref={bodyScrollRef}
                        testID={bodyScroll === 'auto' ? 'modal-card-body-scroll' : boundsContent ? 'modal-card-body-viewport' : undefined}
                        // Raw/overlay bodies keep their parent while publishing scrolling chrome, retaining pending input custody.
                        style={bodyScroll === 'auto' ? [styles.bodyScrollView, bodyMaskStyle, headScrolls ? { marginTop: clearedTopPx } : null] : boundsContent ? styles.bodyBounded : styles.bodyUnscrolled}
                        onLayout={boundsContent ? onBodyLayout : tracksBodyEdges ? bodyFades.onViewportLayout : undefined}
                        {...(tracksBodyEdges ? { onContentSizeChange: bodyFades.onContentSizeChange, onScroll: bodyFades.onScroll,
                            onMomentumScrollEnd: bodyFades.onMomentumScrollEnd, scrollEventThrottle: 16 } : null)}
                        contentContainerStyle={bodyScroll === 'auto' ? [styles.bodyScrollContent, SCROLL_CONTENT_EDGE_CLIP, underScrollbarWidth ? UNDER_SCROLLBAR_CLIP : null, headScrolls ? { marginTop: -clearedTopPx } : null]
                            : boundsContent ? [styles.bodyBounded, bodyHeight > 0 ? (fixedHeight ? { height: bodyHeight } : { maxHeight: bodyCap }) : null] : undefined}
                        scrollEnabled={bodyScroll === 'auto'}
                        keyboardShouldPersistTaps="handled"
                        nestedScrollEnabled={bodyScroll === 'auto'}
                    >
                        {hasHeader && headScrolls ? (
                            <View testID={props.testID ? `${props.testID}.head-drag` : undefined} style={underScrollbarWidth} {...(dismiss ? drag.headPanHandlers : null)}>{header('words')}</View>
                        ) : null}
                        {body}
                    </ScrollView>}
                </ContainedPageScopeProvider>

                {framed && props.footer != null ? (
                    // A flow sheet's footer stands on its body's gutter (`useFlowSheetGutterPx`), 24 below the last field
                    // (deploy-flow-final: every scene); a phone uses 12 above (after the body's own 16) / 24 below, with
                    // the home-indicator strip added under it by `SheetSafeAreaFoot`.
                    // Any phone sheet's footer keeps the flow footer's room under its actions (header or not).
                    <View ref={footerRef} testID="modal-card-footer" onLayout={onFooterLayout} style={[styles.footer, props.header === 'question' ? flowSheetGeometry.footerPadding
                        : sheet ? { paddingBottom: flowSheetGeometry.footerPadding.paddingBottom } : null,
                        // A menu sheet's footer stands on the menu text edge with its band and rows (Visual Check p323).
                        props.headerInset === 'menu' ? MENU_FOOTER_EDGE : null, props.footerStyle]}>
                        {/* Dialog actions are one `normal`-tier family: primary, secondary and destructive all take
                            the same `label` words and geometry a WebAlert action uses. */}
                        <ModalCardFlowBackContext.Provider value={headBack === null ? props.back ?? null : null}>
                            {/* Every phone sheet's footer actions stand at the touch height (`sheet`). */}
                            <RoundButtonSizeScope size={sheet ? 'sheet' : 'normal'} presentation="uniform">{props.footer}</RoundButtonSizeScope>
                        </ModalCardFlowBackContext.Provider>
                    </View>
                ) : null}
                {sheet ? (
                    <SheetSafeAreaFoot inset={props.sheetBottomInset ?? 0}
                        endInset={framed ? resolveSheetEndInset(theme.space, props.footer != null) : theme.space.s12}
                        testID={props.testID ? `${props.testID}.safe-area-foot` : undefined} />
                ) : null}
                </SheetDragHandlersProvider>
                {aside !== null ? (
                    <View testID="modal-card-aside" style={styles.aside}>
                        <View style={styles.asideGround} />
                        <View testID="modal-card-aside-content" style={styles.asideContent} onLayout={onAsideLayout}>{aside}</View>
                    </View>
                ) : null}
                {framed && !fullscreen ? <SurfaceRim role="floating" radius={theme.borderRadius.modalCard} border="modal" /> : null}
            </GlassSurface>
            </GlassLivePictureBackdropContext.Provider>
        </Animated.View>
        </CorePluginUiPresentationScope>
    );
}

/** A footer's own padding ends the sheet; a body's last control gets the same room below it, which a body sized to its sheet leaves free. */
export function resolveSheetEndInset(space: Readonly<{ s12: number }>, hasFooter: boolean): number {
    return hasFooter ? 0 : space.s12;
}

/**
 * The foot a phone sheet keeps under its content: the room its last control needs (`endInset`), then the
 * home-indicator strip. A raised keyboard already covers that strip and the frame rides the keyboard, so the
 * sheet then ends its content at the keyboard's top instead of leaving a second edge above it. Its own leaf,
 * so only sheets follow the keyboard.
 */
function SheetSafeAreaFoot(props: Readonly<{ inset: number; endInset: number; testID?: string }>): React.ReactElement | null {
    const keyboardHeight = useKeyboardHeight();
    const height = props.endInset + (keyboardHeight > 0 ? 0 : props.inset);
    return height > 0 ? <View testID={props.testID} pointerEvents="none" style={{ height }} /> : null;
}
