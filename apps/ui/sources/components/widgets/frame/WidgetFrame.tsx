import * as React from 'react';
import { Platform, StyleSheet as RNStyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { WidgetPresentationProvider, useWidgetPresentation, type WidgetPresentation as WidgetBodyPresentation } from '@happier-dev/plugin-ui';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HappierPressable,
    HappierScrollArea,
    HappierSurfaceStateFit,
    HappierWidgetFrame,
    HAPPIER_WIDGET_FRAME_METRICS,
    happierPageTextMetrics,
    resolveHappierWidgetFrameInsetPx,
    resolveHappierWidgetSummaryGeometry,
    resolveHappierWidgetSummaryContentGeometry,
    type HappierWidgetFrameSummary,
    type HappierSceneInput,
    type HappierWidgetFrameSourceBinding,
    type HappierWidgetFrameSourceDescriptor,
    type HappierWidgetFrameAnatomy,
    type HappierWidgetFramePlacement,
    type HappierWidgetFrameStyle,
    type HappierWidgetFrameTextRender,
    type HappierLayoutChangeEvent,
    type HappierControlledDisclosure,
    type HappierDisclosureMotionDriver,
} from '@happier-dev/plugin-ui/presentation';

import { resolveThemeCardChromeStyle, resolveThemeSurfaceFinish } from '@/components/ui/surfaces/themeRaisedEdge';
import { renderThemeMaterialSurface } from '@/components/ui/glass/GlassSurface';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { IconsBesideLabel } from '@/components/ui/icons/IconsBesideLabel';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { reanimatedDisclosureMotion } from '@/components/ui/lists/ExpandableItem';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard, SurfaceStateContentContext, type SurfaceStateAction, type SurfaceStateContentReport } from '@/components/ui/surfaces/SurfaceStateCard';
import { projectWidgetGroupCellContent } from '@happier-dev/plugin-ui/components';
import { SurfaceStateSizeProvider, useSurfaceStateCardSize } from '@/components/ui/surfaces/surfaceStateSize';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { ItemRowActionsOverflowLabelContext } from '@/components/ui/lists/ItemRowActions';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { isWidgetResourceQuietRefresh, WidgetFrameResourceActivityContext } from './widgetFrameResourceActivity';
import { useWidgetBodyRowHeight, WidgetFrameBodyRowsContext, WidgetFrameBodySpareRoomClaimContext, WidgetFrameBodySpareRoomContext, widgetFootprintBodyRows } from './widgetFrameBody';
import { WidgetFrameLoadingBody } from './WidgetFrameLoadingBody';
import { WidgetFrameBodyOpenContext, WidgetFrameBodySummaryContext, WidgetFrameHeaderActionContext, type WidgetFrameBodyOpen, type WidgetSummaryReading } from './widgetFrameBodyCaption';
import { WidgetSummary } from './WidgetSummary';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';

export type WidgetFrameStyle = HappierWidgetFrameStyle;
export type WidgetFramePlacement = HappierWidgetFramePlacement;

/** How many rows a Home widget's body keeps room for, whatever state it is in. */
export const HOME_WIDGET_BODY_ROWS = 4;

/**
 * What the body shows. `content` is the widget's own rows (a built-in's, a Board item's renderer, or
 * a plugin surface that draws its own states); the other three are the host's W1 states for a widget
 * whose data the host reads.
 */
export type WidgetFrameBody =
    | Readonly<{ kind: 'content'; children: React.ReactNode }>
    /** First load only: a widget with last-known rows shows them while it refreshes. */
    | Readonly<{ kind: 'loading'; accessibilityLabel: string }>
    | Readonly<{ kind: 'empty'; title: string; reason?: string; iconName?: IconName; action?: SurfaceStateAction;
        /** The Daybreak scene (A5) drawn in the glyph's place where the centred state has room for it. */
        scene?: HappierSceneInput }>
    | Readonly<{
        kind: 'error';
        /**
         * How bad it is, in the shared state vocabulary: a failure (`error`, the default), something to come back to
         * (`warning`: offline, retrying), or something this viewer can't use (`unavailable`: access gone, unsupported).
         */
        tone?: 'error' | 'warning' | 'unavailable';
        title: string;
        reason: string;
        action?: SurfaceStateAction;
        /** Machine code, behind the state's quiet Details disclosure; never the headline. */
        diagnosticCode?: string | null;
        iconName?: IconName;
    }>;

/**
 * The one footer row: where the widget leads, or — while last-known rows are shown after a failed
 * refresh, or after a change to this card was refused — why it is not as expected, with Retry.
 */
export type WidgetFrameFooter =
    | Readonly<{ kind: 'open'; label: string; onPress: () => void; attention?: string;
        secondary?: Readonly<{ label: string; onPress: () => void }> }>
    | Readonly<{ kind: 'refreshFailed'; reason: string; onRetry?: () => void | Promise<unknown> }>
    /** A change to this card waits for someone's approval. */
    | Readonly<{ kind: 'pending'; reason: string }>;

export type WidgetFrameProps = Readonly<{
    testID: string;
    /** Open independently of the frame's native body/menu controls. */
    onOpen?: () => void;
    /** Existing host target retaining its ref, keyboard and drag semantics. */
    openTarget?: React.ReactNode;
    /** Quiet domain facts, without a divided footer band. */
    facts?: React.ReactNode;
    /** Reuse the native body/footer inside a configured instance's existing frame. */
    presentation?: 'frame' | 'body';
    /** Card (its own surface) or plain (on the page, a hairline above). See `useWidgetFrameStyle`. */
    frameStyle: WidgetFrameStyle;
    placement: WidgetFramePlacement;
    /** A card's anatomy: a glance's one identity line (default), or a Collection item's stacked card. */
    anatomy?: HappierWidgetFrameAnatomy;
    /** The source's mark: its glyph, or a brand mark element. */
    mark?: IconName | React.ReactElement;
    /**
     * A string, or an element the placement owns (the Board's rename field). `null` with no mark, meta
     * or menu draws no header row (an untitled widget group: exactly the footprint of what it holds).
     */
    title: string | React.ReactElement | null;
    /** The source's name, quiet beside the title ("Note", a plugin's name), or the placement's own source text. */
    source?: string | React.ReactElement | HappierWidgetFrameSourceDescriptor;
    /** Freshness ("As of 10:42") or a count, only when the source actually knows it. */
    meta?: React.ReactNode;
    /**
     * A live fact that belongs to the title itself (a running call's clock), set right after it. The title
     * line is then full, so the source reads on its own line beneath (lab Voice glance "Voice 2:14" over
     * "Global Voice · OpenAI Realtime") instead of being squeezed to an ellipsis beside them.
     */
    titleMeta?: React.ReactNode;
    /**
     * Where the source reads: inline after the title, or on its own line beneath. The default puts it
     * beneath a `titleMeta`, and on a phone beside the title while both fit, wrapping beneath when they do not
     * (lab d2top-P); a title that is a user-chosen name (a Session's) and can run long asks for `below` so the
     * source is never pushed out of the header by it.
     */
    sourcePlacement?: 'inline' | 'below';
    /** Hold a line for a source the widget declares before its body supplies the text. */
    sourceHeld?: boolean;
    /**
     * The widget is a section of a page (a core page such as Usage): plain, it still heads its section with a title
     * (lab wgusage), where a plain glance among grouped rows is labelled quietly (lab crows B).
     */
    pageSection?: boolean;
    /** A card its host measured as narrow (a Board in a side pane): its header makes room for the title as a phone's does. */
    narrow?: boolean;
    /**
     * "Tell me when…" beside the ⋯, for a widget whose number can be read again. It appears with the pointer or the
     * keyboard and stays, quietly, once a check exists. A finger can't hover: there the ⋯ menu's first line opens it.
     */
    bell?: WidgetFrameBell;
    /** The widget's controls at the end of the header: its ⋯ menu. */
    menu?: React.ReactNode;
    /**
     * A plain frame that is a surface of its own (a popover, a sheet) rather than a section of a column: its
     * controls stay shown, in the header's flow, instead of resting out of sight until the pointer is over it.
     */
    controlsStayShown?: boolean;
    /** A declared value choice remains available when the menu and grip rest out of sight. */
    accessory?: React.ReactNode;
    summary?: HappierWidgetFrameSummary;
    /**
     * The body draws a live picture (an agent's or plugin's HTML page): arbitrary pixels, so the menu
     * and grip open their floating surfaces with the live-picture coat, readable over a white page in dark.
     */
    livePicture?: boolean;
    /** The card's move grip (Canvas, Session Board): always the last control of the header, after the ⋯ menu. */
    grip?: React.ReactNode;
    /** The move handle, before the mark, while the widget's surface is being arranged. */
    leading?: React.ReactNode;
    /** Mounted viewer-local disclosure; never writes the layout or alters Resource activity. */
    disclosure?: HappierControlledDisclosure;
    /**
     * The widget's body. Omitted by a card that says everything in its header (a Board card: title, its
     * description beneath, its quiet facts at the foot), so no empty body room opens between them.
     */
    body?: WidgetFrameBody;
    footer?: WidgetFrameFooter | null;
    /** Reserved body rows. Home keeps {@link HOME_WIDGET_BODY_ROWS}; other placements reserve none. */
    rows?: number;
    /** Resolved presentation facts. Persisted size and native height remain with the placement owner. */
    widgetPresentation?: Pick<WidgetBodyPresentation, 'size' | 'footprint'>;
    /**
     * How the owning surface sizes this frame's body, apart from the body's own size and width:
     * `fixed` (a grid surface: the size's rows, scrolling inside), `footprint` (fixed even when the body is a state),
     * `grow` (at least those rows, taller when the body is) or `content` (exactly the body).
     * Default: `content` on Home, else `fixed`; inside a group, `grow` on a grid and `content` on a phone's stack.
     */
    bodyHeight?: 'fixed' | 'footprint' | 'grow' | 'content';
    /** Existing native Board height, including its Auto lifecycle; not a second saved height. */
    viewportHeight?: number;
    /** Body box (a measured height, full-bleed insets) for a placement that sizes its body. */
    bodyStyle?: React.ComponentProps<typeof HappierWidgetFrame>['bodyStyle'];
    /**
     * It just arrived while you were looking (the agent added it): a one-shot ring that fades. A
     * number replays the ring each time it changes (a caption asked "where is it?" again).
     */
    fresh?: boolean | number;
    /** Fill the grid cell, so cards in one row share a height. */
    fill?: boolean;
    /**
     * Inside a widget group, or alone on a host surface (a popover, a sheet): the host draws the
     * surface and the dividers, so this frame (always plain there) draws no hairline of its own.
     */
    grouped?: boolean;
    /** First in its area: a plain widget's hairline separates it from the one above, so the first draws none. */
    leadsArea?: boolean;
    /**
     * How the area separates this widget from the one above: `rule` (default) a hairline, `space` only the area's gap
     * (the phone Project Overview, lab phone-lists-1115 P1). The area decides it for its surface.
     */
    separator?: 'rule' | 'space';
    accessibilityLabel?: string;
}>;



// The footer links draw at the WCAG 2.2 pointer floor under every pointer; a finger reaches past it through the hit area.
const FOOTER_MIN_TARGET_PX = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;
const FIXED_BODY_FADE_EDGES = { top: true, bottom: true } as const;
/** How long the arrival ring stays before it fades: long enough to find it, short enough to never read as a badge. */
const FRESH_RING_HOLD_MS = 2000;
const FRESH_RING_FADE_MS = 600;

/**
 * The one widget frame (lab `cwidgets` F1, round 2 Card | Plain): mark · title · source · meta · ⋯,
 * a body that keeps its room through loading, empty and error, and one footer — on Home, the Board
 * and the Companion. The structure is `HappierWidgetFrame` (plugin-ui); this adapter supplies
 * Happier's theme, text owner, glyphs, the W1 state bodies and the arrival ring.
 */
/** The room a rendered viewport holds right now, read from the DOM (web only); null until it has one. */
/** A plugin's widget often names its plugin ("New in PRs & Issues"): the header says it once. */
function sourceRepeatsTitle(source: WidgetFrameProps['source'], title: WidgetFrameProps['title']): boolean {
    if (typeof source !== 'string' || typeof title !== 'string') return false;
    const sourceName = source.trim().toLocaleLowerCase();
    const titleName = title.trim().toLocaleLowerCase();
    return titleName.includes(sourceName) || sourceName === `${titleName}s`;
}

function readViewportRoom(node: unknown): WidgetBodyPresentation['geometry'] | null {
    const measure = (node as { getBoundingClientRect?: () => { width: number; height: number } } | null)?.getBoundingClientRect;
    if (typeof measure !== 'function') return null;
    const { width, height } = measure.call(node);
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height >= 0 ? { width, height } : null;
}

export const WidgetFrame = React.memo(function WidgetFrame(props: WidgetFrameProps) {
    const reducedMotion = useReducedMotionPreference();
    const { theme } = useUnistyles();
    const resolvedTextScale = useResolvedUiTextScale();
    const styles = stylesheet;
    const phone = useDeviceType() === 'phone';
    const inheritedStateSize = useSurfaceStateCardSize();
    const [replacementStates, setReplacementStates] = React.useState<ReadonlyMap<symbol, SurfaceStateContentReport>>(() => new Map());
    const reportContentState = React.useCallback((key: symbol, report: SurfaceStateContentReport | null) => {
        setReplacementStates(previous => {
            const current = previous.get(key);
            if (report === null ? current === undefined
                : current !== undefined && current.empty === report.empty && current.line === report.line && current.loading === report.loading
                    && current.ownsAction === report.ownsAction) return previous;
            const next = new Map(previous);
            if (report === null) next.delete(key); else next.set(key, report);
            return next;
        });
    }, []);
    const body = props.body;
    const bodyStates = body?.kind === 'content' ? [...replacementStates.values()] : [];
    const loadingBody = body?.kind === 'loading' || bodyStates.some(report => report.loading);
    const emptyBody = body?.kind === 'empty' || (bodyStates.length > 0 && bodyStates.every(report => report.empty));
    // Phone cards with a whole-body state hug the composition. Data restores its ordinary footprint.
    const phoneEmpty = phone && emptyBody;
    // A body whose only content is one-line states (offline with nothing cached, "36 machines are offline") is that
    // line on every placement: no reserved rows, and it does not stretch to a taller card beside it (owner 2026-11-11).
    // Loading keeps its declared room during the read; an empty state keeps the empty rule above.
    const lineBody = bodyStates.length > 0 && bodyStates.every(report => report.line && !report.loading && !report.empty);
    const holdsFootprint = props.bodyHeight === 'footprint';
    const contentSized = !holdsFootprint && (phoneEmpty || lineBody);
    const bodyFootprint = props.widgetPresentation ? projectWidgetGroupCellContent(
        { id: props.testID, ...props.widgetPresentation.footprint }, props.grouped && emptyBody && !holdsFootprint ? 'empty' : undefined,
    ) : undefined;
    const reservedRows = bodyFootprint ? widgetFootprintBodyRows(bodyFootprint)
        : props.rows ?? (props.placement === 'home' ? HOME_WIDGET_BODY_ROWS : 0);
    const rows = contentSized ? 0 : reservedRows;
    const rowHeight = useWidgetBodyRowHeight();
    const inheritedPresentation = useWidgetPresentation();
    const inset = resolveHappierWidgetFrameInsetPx(props.frameStyle);
    // Inside a group nothing clips (A6): a grid cell keeps its rows' room and grows; a phone's stack is its content.
    // Empty content changes the room, never the wrapper: remounting a body withdraws its empty-state
    // report, restores the fixed wrapper, and starts its credential/data read again.
    // A Home card hugs what it shows, never an empty footprint; its host's `fill` lines a grid row up to the row's
    // tallest card (owner 2026-11-18). Other grid surfaces (the Board, the Companion) keep their fixed rows.
    const bodyHeight = props.bodyHeight ?? (props.grouped ? phone ? 'content' : 'grow' : props.placement === 'home' ? 'content' : 'fixed');
    const fixedBody = bodyHeight === 'fixed' || holdsFootprint;
    const reserveBodyRoom = bodyHeight === 'grow' || loadingBody;
    const [viewportLayout, setViewportLayout] = React.useState<Readonly<{ width: number; height?: number }>>();
    const [bodySummary, lendBodySummary] = React.useState<WidgetSummaryReading | null>(null);
    // A page's own section (Usage) keeps the headline in its body, beside the page's period and metric controls.
    const acceptsBodySummary = props.placement === 'home' && props.pageSection !== true && props.presentation !== 'body'
        && props.title !== null && props.body?.kind === 'content' && !props.summary;
    const summaryWidthPx = viewportLayout?.width;
    const summary = props.summary ?? (acceptsBodySummary && bodySummary ? {
        content: <WidgetSummary {...bodySummary} hairline={false} widthPx={summaryWidthPx} />,
        ...resolveHappierWidgetSummaryContentGeometry({
            unit: Boolean(bodySummary.unit),
            sentence: Boolean(bodySummary.sentence),
            widthPx: summaryWidthPx,
            textScale: resolvedTextScale,
        }),
        textScale: resolvedTextScale,
        firstBodyLine: 'label',
        dividerColor: theme.colors.border.default,
    } satisfies HappierWidgetFrameSummary : undefined);
    const summaryHeight = summary ? resolveHappierWidgetSummaryGeometry(summary, Platform.OS, resolvedTextScale).height : 0;
    // The one footer row: a failed refresh or a pending change says so first; else the page a plugin body names
    // ("Open Tasks", lent through `PaneHeaderContent onOpen`) leads past whatever its glance left out, in place of
    // the placement's generic Open. A headerless frame belongs to a page section that draws its own link row.
    const [lentOpen, setLentOpen] = React.useState<WidgetFrameBodyOpen | null>(null);
    const hidesOpen = loadingBody || bodyStates.some(report => report.ownsAction);
    const placementFooter = props.footer ?? null;
    const [headerAction, setHeaderAction] = React.useState<React.ReactNode>(null);
    const footer = React.useMemo<WidgetFrameFooter | null>(() => (
        placementFooter?.kind === 'refreshFailed' || placementFooter?.kind === 'pending' ? placementFooter
            : hidesOpen ? null
            : lentOpen === null || props.title === null ? placementFooter
            : { kind: 'open', label: t('homeWidgets.open', { destination: lentOpen.destination }), onPress: lentOpen.onPress, attention: lentOpen.attention }
    ), [lentOpen, hidesOpen, placementFooter, props.title]);
    // A Small card at the regular height draws one picture to fit: it gives way to the footer row, so the cards beside it
    // (or above it in a phone's stack) stand at one height.
    const footerRoom = footer !== null && props.placement === 'home' && props.widgetPresentation?.size === 'small'
        && props.widgetPresentation.footprint.height === 'regular' ? FOOTER_MIN_TARGET_PX + inset : 0;
    const declaredRoomHeight = Math.max(0, (props.viewportHeight ?? rows * rowHeight) - summaryHeight - footerRoom);
    const updateViewportLayout = React.useCallback(({ width, height }: NonNullable<WidgetBodyPresentation['geometry']>) => {
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height < 0) return;
        // Only a fixed viewport supplies its own height. A content-sized body can draw a plot plus an
        // axis or legend, so publishing that body's height back to it makes the plot grow on each layout.
        const measuredViewportHeight = fixedBody ? height : undefined;
        setViewportLayout(previous => previous?.width === width && previous.height === measuredViewportHeight
            ? previous : { width, height: measuredViewportHeight });
    }, [fixedBody]);
    // A stretched cell's spare room: its box less its body's own flow height (lent to a body that fills its cell).
    // Only a body that declares it reads the room (`useWidgetFrameBodySpareRoom`) has the cell watched.
    const [spareRoomReaders, setSpareRoomReaders] = React.useState(0);
    const claimSpareRoom = React.useCallback(() => {
        setSpareRoomReaders(count => count + 1);
        return () => setSpareRoomReaders(count => count - 1);
    }, []);
    const measuresSpareRoom = !fixedBody && spareRoomReaders > 0;
    const measuresSpareRoomRef = React.useRef(measuresSpareRoom);
    measuresSpareRoomRef.current = measuresSpareRoom;
    const bodyFlowHeightRef = React.useRef<number | undefined>(undefined);
    const cellRef = React.useRef<View | null>(null);
    const band = React.useRef<{ cell?: number; body?: number }>({});
    const [measuredSpareRoom, setMeasuredSpareRoom] = React.useState(0);
    const setBandEdge = React.useCallback((edge: 'cell' | 'body', value: number) => {
        if (!Number.isFinite(value) || band.current[edge] === value) return;
        band.current[edge] = value;
        const { cell, body } = band.current;
        if (cell !== undefined && body !== undefined) setMeasuredSpareRoom(Math.max(0, Math.floor(cell - body)));
    }, []);
    const spareRoom = measuresSpareRoom ? measuredSpareRoom : 0;
    const onCellLayout = React.useCallback((event: HappierLayoutChangeEvent) => setBandEdge('cell', event.nativeEvent.layout.height), [setBandEdge]);
    const onBodyLayout = React.useCallback((event: HappierLayoutChangeEvent) => {
        updateViewportLayout(event.nativeEvent.layout);
        bodyFlowHeightRef.current = event.nativeEvent.layout.height;
        if (measuresSpareRoomRef.current) setBandEdge('body', event.nativeEvent.layout.height);
    }, [updateViewportLayout, setBandEdge]);
    // A reader can mount after both boxes were laid out: take the body's last flow height, and on native read the cell
    // once, since a stretched cell whose height did not change sends no layout event to a newly attached listener.
    // The web observer reports a newly watched cell itself. A host view without window measurement leaves the cell to
    // its next layout event, as every other native window read in the app does.
    React.useLayoutEffect(() => {
        if (!measuresSpareRoom) return;
        if (bodyFlowHeightRef.current !== undefined) setBandEdge('body', bodyFlowHeightRef.current);
        if (Platform.OS !== 'web') cellRef.current?.measureInWindow?.((_x, _y, _width, height) => setBandEdge('cell', height));
    }, [measuresSpareRoom, setBandEdge]);
    const width = viewportLayout?.width;
    const height = fixedBody ? viewportLayout?.height : declaredRoomHeight;
    const bodyAllowance = fixedBody ? height ?? declaredRoomHeight
        : props.placement === 'home' ? declaredRoomHeight : undefined;
    const widgetPresentation = React.useMemo(() => props.widgetPresentation
        ? { ...props.widgetPresentation,
            ...(width !== undefined && height !== undefined ? { geometry: { width, height } } : {}),
            ...(bodyAllowance !== undefined ? { bodyAllowance } : {}) }
        : inheritedPresentation, [props.widgetPresentation, width, height, bodyAllowance, inheritedPresentation]);
    // Read the first layout before paint on the web. A deferred body already has useful width at zero
    // height. Retry when it activates if its width was unavailable.
    const viewportContentRef = React.useRef<View | null>(null);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || !props.widgetPresentation || widgetPresentation?.geometry) return;
        const content = viewportContentRef.current as unknown as Element | null;
        const room = readViewportRoom(fixedBody ? content?.closest?.(`[data-testid="${props.testID}.viewport"]`) : content);
        if (room) updateViewportLayout(room);
    }, [props.testID, props.widgetPresentation, props.body, fixedBody, height, widgetPresentation, updateViewportLayout]);
    // A fixed body whose rows run past it fades at the cut edge, so no line reads as cut off mid-height.
    const bodyFades = useScrollEdgeFades({ enabledEdges: FIXED_BODY_FADE_EDGES });
    const onFixedViewportLayout = React.useCallback((event: HappierLayoutChangeEvent) => {
        onBodyLayout(event);
        // The fades read only `nativeEvent.layout`, which the portable layout event carries.
        bodyFades.onViewportLayout(event as unknown as LayoutChangeEvent);
    }, [bodyFades.onViewportLayout, onBodyLayout]);
    const onFixedContentLayout = React.useCallback((event: HappierLayoutChangeEvent) => {
        bodyFades.onContentSizeChange(event.nativeEvent.layout.width, event.nativeEvent.layout.height);
    }, [bodyFades.onContentSizeChange]);
    const bodyFadeMask = Platform.OS === 'web' ? resolveVerticalScrollEdgeMaskStyle(bodyFades.visibility) : null;
    const [refreshingResources, setRefreshingResources] = React.useState<ReadonlyMap<symbol, boolean>>(() => new Map());
    const reportResourceActivity = React.useCallback((key: symbol, refreshing: boolean, hasResult = true) => {
        setRefreshingResources(previous => {
            if (previous.get(key) === (refreshing ? hasResult : undefined)) return previous;
            const next = new Map(previous);
            if (refreshing) next.set(key, hasResult); else next.delete(key);
            return next;
        });
    }, []);
    // While a read refreshes, the meta slot says so in place of its time (lab ST "Refreshing"): the
    // shared activity glyph and the word, then the time returns. The content below never moves.
    const refreshing = refreshingResources.size > 0;
    // A refresh nobody asked for is quiet work however long it runs: the glyph alone. The frame owns the one
    // refresh button the person presses (the footer's Retry), so only a refresh that button started says the word,
    // and a read for a question the shown facts do not answer yet (a changed period), which the person asked for too.
    const [retrying, setRetrying] = React.useState(false);
    const refreshingWords = refreshing && !isWidgetResourceQuietRefresh([...refreshingResources.values()].every(Boolean), retrying);
    const retryFooter = footer?.kind === 'refreshFailed' ? footer.onRetry : undefined;
    const onRetry = React.useMemo(() => retryFooter ? () => {
        setRetrying(true);
        return Promise.resolve(retryFooter()).finally(() => setRetrying(false));
    } : undefined, [retryFooter]);
    // Where the header is narrow (the frame's own measured width, never its footprint) the word leaves and the glyph
    // stays, named for assistive technology: a lone dot-matrix glyph beside the grip reads as a second grip, so it
    // is only the fallback for a header with no room for the word.
    const refreshingMark = refreshing ? (
        <View testID={`${props.testID}.refreshing`} style={styles.refreshing} accessibilityLiveRegion="polite"
            accessible accessibilityLabel={t('widgetDefinition.refreshing')}>
            <ActivitySpinner size={ICON_SIZE.xs - 2} color={theme.colors.text.tertiary} />
        </View>
    ) : undefined;
    // A frame drawn headerless (`title={null}`: a page section that owns its title) stays headerless: a refresh
    // never grows an empty header row around a lone spinner; the body's own freshness line speaks for it.
    // The documented meta is "a string, or an element": a string reads in the frame's meta text role on every
    // presentation, never as a raw text node beside the body.
    const authoredMeta = typeof props.meta === 'string' || typeof props.meta === 'number'
        ? <Text testID={`${props.testID}.meta`} style={styles.source} numberOfLines={1}>{props.meta}</Text>
        : props.meta;
    const metaContent = !refreshing || props.title === null ? authoredMeta : (
        <View testID={`${props.testID}.refreshing`} style={styles.refreshing} accessibilityLiveRegion="polite"
            accessible accessibilityLabel={t('widgetDefinition.refreshing')}>
            <ActivitySpinner size={ICON_SIZE.xs - 2} color={theme.colors.text.tertiary} />
            {refreshingWords ? <Text style={styles.source} numberOfLines={1}>{t('widgetDefinition.refreshing')}</Text> : null}
        </View>
    );
    const meta = headerAction === null ? metaContent : (
        <View style={styles.headerActions}>{metaContent}{headerAction}</View>
    );
    // The frame sizes every state inside it (W1 bodies, a refusal, a plugin's own): a card's states on
    // Home and a Board, one line under the header in a Companion or other column (lab ST "Compact").
    const stateSize = props.presentation === 'body' ? inheritedStateSize ?? (props.placement === 'companion' ? 'line' : 'pane')
        : props.placement === 'companion' ? 'line'
        : emptyBody && (phone || props.widgetPresentation?.footprint.columnSpan === 1) ? 'pane'
        // A card spanning the whole band has a drawer's room: its state reads at that measure, not a side pane's.
        : props.widgetPresentation?.footprint.width === 'full' ? 'details' : 'pane';

    // A single-line source preserves the suffix that tells near-identical names apart. A stacked phone source
    // uses the frame's full-width two-line measure; a title keeps its tail ellipsis.
    const pageSection = props.pageSection === true;
    const home = props.placement === 'home' && !pageSection;
    const renderText = React.useCallback<HappierWidgetFrameTextRender>((input) => input.role !== 'title' && (input.numberOfLines ?? 1) === 1 && input.text.includes(' · ') ? (
        <MiddleEllipsisText testID={input.testID} style={styles.source} value={input.text} />
    ) : (
        <Text testID={input.testID} style={input.role !== 'title' ? styles.source : home ? styles.homeTitle : input.frameStyle === 'plain' && !pageSection ? styles.sectionLabel : styles.title}
            numberOfLines={input.numberOfLines ?? 1} accessibilityRole={input.role === 'title' ? 'header' : undefined} aria-level={input.role === 'title' ? input.headingLevel ?? 2 : undefined}>{input.text}</Text>
    ), [styles.homeTitle, styles.sectionLabel, styles.source, styles.title, home, pageSection]);
    // A bound source's glyph from the app's icon family: the pin it is set by, or the link it follows.
    const renderSourceGlyph = React.useCallback((binding: HappierWidgetFrameSourceBinding) => (
        <Icon name={binding === 'pin' ? 'push-pin' : 'link'} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
    ), [theme.colors.text.tertiary]);

    const mark = props.mark === undefined
        ? null
        : typeof props.mark === 'string'
            ? <IconsBesideLabel><Icon name={props.mark} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /></IconsBesideLabel>
            : props.mark;

    // A card's footer stands on the inset its frame already gives its facts, so the link keeps the title's edge;
    // plain has no card inset and pads its link itself.
    const footerInset = props.frameStyle === 'plain' ? inset : 0;
    const footerNode = footer?.kind === 'open' ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
        <HappierPressable
            testID={`${props.testID}.open`}
            accessibilityRole="link"
            accessibilityLabel={footer.attention ? `${footer.attention} · ${footer.label}` : footer.label}
            onPress={footer.onPress}
            style={(state) => [
                styles.footer, { flexGrow: 1 },
                { paddingHorizontal: footerInset, minHeight: props.frameStyle === 'plain' ? undefined : FOOTER_MIN_TARGET_PX },
                state.pressed ? styles.footerPressed : null,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
            ]}
        >
            <Text style={styles.footerLabel} numberOfLines={1}>
                {footer.attention ? <Text style={styles.footerAttention}>{footer.attention} · </Text> : null}
                {footer.label}
            </Text>
            <Icon name="caret-right" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
        </HappierPressable>
        {footer.secondary ? (
            <HappierPressable
                testID={`${props.testID}.secondary-open`}
                accessibilityRole="link"
                accessibilityLabel={footer.secondary.label}
                onPress={footer.secondary.onPress}
                style={(state) => [styles.footer,
                    { paddingHorizontal: footerInset, minHeight: FOOTER_MIN_TARGET_PX },
                    state.pressed ? styles.footerPressed : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
            >
                <Text style={styles.footerLabel}>{footer.secondary.label}</Text>
            </HappierPressable>
        ) : null}
        </View>
    ) : footer?.kind === 'refreshFailed' ? (
        <View style={styles.footerFill}>
            <SurfaceFreshnessLine
                testID={`${props.testID}.stale`}
                reason={footer.reason}
                tone="warning"
                {...(onRetry ? { action: { label: t('common.retry'), onPress: onRetry } } : {})}
            />
        </View>
    ) : footer?.kind === 'pending' ? (
        <View style={styles.footerFill}>
            <SurfaceFreshnessLine testID={`${props.testID}.pending`} reason={footer.reason} busy />
        </View>
    ) : null;

    const frameTitle = typeof props.title === 'string' ? props.title.trim() : '';
    const nameOptions = React.useCallback((rowTitle: string) =>
        t('widgetAdd.widgetOptions', { title: frameTitle || rowTitle }), [frameTitle]);
    const menu = props.menu ? <ItemRowActionsOverflowLabelContext.Provider value={nameOptions}>
        {props.menu}
    </ItemRowActionsOverflowLabelContext.Provider> : props.menu;
    const hoverCapable = useHoverCapablePrimaryPointer();
    const [engagement] = React.useState(createPlainControlsEngagement);
    const bell = props.bell && (props.bell.active || hoverCapable) ? props.bell : null;
    const bellControl = bell ? <WidgetFrameBellControl bell={bell} engagement={engagement} testID={props.testID} /> : null;
    // A bell with a check stays while the other controls rest, so it stands before them in the header's own flow.
    const restingBell = bell && !bell.active ? bellControl : null;
    const controls = props.grip || restingBell ? <View style={styles.chrome}>{restingBell}{menu}{props.grip}</View> : menu;
    // A plain widget is a section of its column (lab crows B): with a mouse or trackpad its controls rest out of
    // sight and appear while the pointer is over it or focus is inside it. A finger cannot hover, so on touch they
    // stay shown; a card always shows them.
    const revealOnHover = props.frameStyle === 'plain' && !props.controlsStayShown && hoverCapable && Boolean(props.menu || props.grip);
    const leadingAccessory = bell?.active ? <>{props.accessory}{bellControl}</> : props.accessory;
    const overlayControls = revealOnHover && !leadingAccessory;
    // One element topology for every style: switching Card and Plain never remounts the menu that made the switch.
    const plainControls = controls
        ? <PlainControls engagement={engagement} revealOnHover={revealOnHover} testID={props.testID}>{controls}</PlainControls>
        : null;
    // Resting out of sight, the controls take no room in the header: they stand over its end, so the meta (a count,
    // "7 needs you") ends on the content edge where the rows' trailing words end. Shown, they keep that place and the
    // meta steps aside by their width (owner 2026-11-11).
    const accessory = leadingAccessory
        ? <View style={styles.chrome}>{leadingAccessory}{plainControls}</View>
        : plainControls ?? controls;
    const shiftedMeta = overlayControls && meta ? <PlainMetaShift engagement={engagement} testID={props.testID}>{meta}</PlainMetaShift> : meta;
    const compactMeta = headerAction === null ? refreshingMark : meta;
    const shiftedCompactMeta = overlayControls && compactMeta
        ? <PlainMetaShift engagement={engagement} testID={`${props.testID}.compact`}>{compactMeta}</PlainMetaShift> : compactMeta;
    if (props.presentation === 'body') {
        return <>{authoredMeta}{body ? <SurfaceStateSizeProvider size={stateSize} actions="quiet">
            <WidgetFrameBodyOpenContext.Provider value={setLentOpen}>
            <WidgetFrameBodyView testID={props.testID} body={body} rows={0} />
            </WidgetFrameBodyOpenContext.Provider>
        </SurfaceStateSizeProvider> : null}{footerNode}</>;
    }
    const frame = (
        <HappierWidgetFrame
            testID={props.testID}
            onOpen={props.onOpen}
            openTarget={props.openTarget}
            facts={props.facts}
            frameStyle={props.frameStyle}
            placement={props.placement}
            summary={summary}
            anatomy={props.anatomy ?? (props.placement === 'board' && (phone || props.narrow) && headerAction !== null ? 'row' : undefined)}
            cardStyle={styles.card}
            gradient={resolveThemeSurfaceFinish(theme, 'card')}
            renderMaterialSurface={renderThemeMaterialSurface}
            {...(props.grouped || props.separator === 'space' || (props.leadsArea && props.frameStyle === 'plain') ? {} : { dividerColor: theme.colors.border.default })}
            mark={mark}
            title={props.titleMeta && typeof props.title === 'string' ? (
                <View style={styles.titleWithMeta}>
                    {renderText({ role: 'title', text: props.title, testID: `${props.testID}.title`, frameStyle: props.frameStyle })}
                    {props.titleMeta}
                </View>
            ) : props.title}
            {...(props.source && !sourceRepeatsTitle(props.source, props.title) ? { source: props.source } : {})}
            renderSourceGlyph={renderSourceGlyph}
            sourcePlacement={props.sourcePlacement ?? (props.titleMeta ? 'below' : phone ? 'fit' : 'inline')}
            {...(props.sourceHeld ? { sourceHeld: true } : {})}
            meta={shiftedMeta}
            {...(shiftedCompactMeta ? { compactMeta: shiftedCompactMeta } : {})}
            {...(props.leading ? { leading: props.leading } : {})}
            {...(overlayControls ? { accessoryPlacement: 'overlay' as const } : {})}
            accessory={props.livePicture && accessory
                ? <GlassLivePictureBackdropContext.Provider value>{accessory}</GlassLivePictureBackdropContext.Provider>
                : accessory}
            disclosure={props.disclosure}
            // The public driver erases Reanimated's host-private value types, as at the plugin presentation boundary.
            disclosureMotion={reanimatedDisclosureMotion as unknown as HappierDisclosureMotionDriver}
            reducedMotion={reducedMotion}
            disclosureColors={props.disclosure ? {
                glyph: theme.colors.text.secondary,
                glyphActive: theme.colors.text.primary,
                focus: theme.colors.border.focus,
            } : undefined}
            renderText={renderText}
            footer={footerNode}
            // A card with a footprint keeps its rows' height unless its host asks it to fill its grid cell (so
            // cards sharing a row share its height); inside a group its cell is the band's, so it fills it.
            fill={contentSized ? false : props.fill ?? (props.widgetPresentation && !props.grouped ? false : props.grouped)}
            bodyStyle={props.bodyStyle}
            accessibilityLabel={props.accessibilityLabel
                ?? (typeof props.source === 'string' && typeof props.title === 'string' ? `${props.title}, ${props.source}` : undefined)}
            overlay={props.fresh ? <WidgetFrameArrivalRing key={String(props.fresh)} frameStyle={props.frameStyle} /> : null}
        >
            {/* A card never owns its page's one primary action: its states' actions are quiet (F1). */}
            {body ? <SurfaceStateSizeProvider size={stateSize} actions="quiet">
                <WidgetFrameBodyRowsContext.Provider value={rows}>
                <WidgetFrameBodySummaryContext.Provider value={acceptsBodySummary ? lendBodySummary : null}>
                <WidgetFrameBodyOpenContext.Provider value={setLentOpen}>
                <WidgetFrameHeaderActionContext.Provider value={props.title === null ? null : setHeaderAction}>
                <WidgetPresentationProvider value={widgetPresentation}>
                {props.widgetPresentation && !fixedBody ? (
                    // A first-read placeholder keeps the declared room until a content-height body answers.
                    <View ref={cellRef} testID={`${props.testID}.viewport`} onLayout={measuresSpareRoom ? onCellLayout : undefined}
                        style={{ minHeight: reserveBodyRoom ? declaredRoomHeight : undefined, flexGrow: 1, minWidth: 0 }}>
                        <View ref={viewportContentRef} testID={`${props.testID}.viewportBody`} onLayout={onBodyLayout}
                            style={{ minWidth: 0, ...(reserveBodyRoom ? { minHeight: declaredRoomHeight } : {}) }}>
                            <WidgetFrameBodySpareRoomClaimContext.Provider value={claimSpareRoom}>
                            <WidgetFrameBodySpareRoomContext.Provider value={spareRoom}>
                                <WidgetFrameBodyView testID={props.testID} body={body} rows={rows} />
                            </WidgetFrameBodySpareRoomContext.Provider>
                            </WidgetFrameBodySpareRoomClaimContext.Provider>
                        </View>
                    </View>
                ) : props.widgetPresentation ? (
                    <HappierScrollArea testID={`${props.testID}.viewport`} onLayout={onFixedViewportLayout}
                        onScroll={bodyFades.onScroll} scrollEventThrottle={16}
                        scrollEnabled={!contentSized}
                        style={{ height: contentSized ? undefined : declaredRoomHeight, minWidth: 0,
                            ...(!contentSized && bodyFadeMask ? { maskImage: bodyFadeMask.maskImage, WebkitMaskImage: bodyFadeMask.WebkitMaskImage } : {}) }}
                        contentContainerStyle={{ minHeight: contentSized ? undefined : '100%' }}>
                        <View ref={viewportContentRef} testID={`${props.testID}.viewportContent`} onLayout={onFixedContentLayout} style={styles.fixedBodyContent}>
                            {/* A held one-row room is shorter than a sized state, so the state keeps to its content. */}
                            <HappierSurfaceStateFit.Provider value={holdsFootprint && props.widgetPresentation.footprint.height === 'compact' ? 'compact' : 'fill'}>
                                <WidgetFrameBodyView testID={props.testID} body={body} rows={rows} />
                            </HappierSurfaceStateFit.Provider>
                        </View>
                    </HappierScrollArea>
                ) : reservedRows > 0 ? (
                    <WidgetFrameReservedRows rows={rows} rowHeight={rowHeight} centered={body.kind !== 'content'}>
                        <WidgetFrameBodyView testID={props.testID} body={body} rows={rows} />
                    </WidgetFrameReservedRows>
                ) : (
                    <WidgetFrameBodyView testID={props.testID} body={body} rows={rows} />
                )}
                </WidgetPresentationProvider>
                </WidgetFrameHeaderActionContext.Provider>
                </WidgetFrameBodyOpenContext.Provider>
                </WidgetFrameBodySummaryContext.Provider>
                </WidgetFrameBodyRowsContext.Provider>
            </SurfaceStateSizeProvider> : null}
        </HappierWidgetFrame>
    );
    return (
        <SurfaceStateContentContext.Provider value={body?.kind === 'content' ? reportContentState : null}>
        <WidgetFrameResourceActivityContext.Provider value={reportResourceActivity}>
        <View testID={`${props.testID}.hover`} style={props.fill && !contentSized ? styles.hoverFill : styles.hover}
            onPointerEnter={engagement.engage} onPointerLeave={engagement.release}
            // Focus within (a keyboard reaching the ⋯) reveals the controls too. A web View forwards only the bubbling pair.
            {...(Platform.OS === 'web' ? { onFocus: engagement.engage, onBlur: engagement.release } : null)}>
            {frame}
        </View>
        </WidgetFrameResourceActivityContext.Provider>
        </SurfaceStateContentContext.Provider>
    );
});

/**
 * Whether the pointer is over a plain widget or focus is inside it. Kept in a per-frame store read only by its
 * controls, so hovering a widget re-renders its ⋯ and move handle, never its body.
 */
type PlainControlsEngagement = Readonly<{
    engage: () => void;
    release: () => void;
    subscribe: (listener: () => void) => () => void;
    read: () => boolean;
    /** How far the meta steps aside while the controls show: their measured width and the header gap. */
    readMetaShift: () => number;
    /** The room the meta keeps for that step at rest, so nothing before it lies where it steps. */
    readMetaReserve: () => number;
    measureControls: (width: number) => void;
}>;

function createPlainControlsEngagement(): PlainControlsEngagement {
    let engaged = false;
    let controlsWidth = 0;
    const listeners = new Set<() => void>();
    const notify = () => { for (const listener of listeners) listener(); };
    const set = (next: boolean) => {
        if (engaged === next) return;
        engaged = next;
        notify();
    };
    return {
        engage: () => set(true),
        release: () => set(false),
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        read: () => engaged,
        readMetaShift: () => engaged && controlsWidth > 0 ? -(controlsWidth + HAPPIER_WIDGET_FRAME_METRICS.headerGapPx) : 0,
        readMetaReserve: () => controlsWidth > 0 ? controlsWidth + HAPPIER_WIDGET_FRAME_METRICS.headerGapPx : 0,
        measureControls: (width) => {
            const next = Math.round(width);
            if (next === controlsWidth) return;
            controlsWidth = next;
            // The meta's reserved room follows the controls' width at rest too.
            notify();
        },
    };
}

/** At rest the controls are transparent, not removed: they stay reachable by keyboard. */
const PLAIN_CONTROLS_AT_REST = { opacity: 0 } as const;

/**
 * The meta of a plain widget whose controls rest out of sight: it stays on the header's end and steps aside by a
 * transform while the controls show, so nothing in the header re-lays out. Only this leaf reads the engagement.
 */
const PlainMetaShift = React.memo(function PlainMetaShift(props: Readonly<{
    engagement: PlainControlsEngagement;
    testID: string;
    children: React.ReactNode;
}>) {
    const shift = React.useSyncExternalStore(props.engagement.subscribe, props.engagement.readMetaShift, props.engagement.readMetaShift);
    // The room it steps into is its own from the first frame: the title and caption stop short of it, so a link that
    // steps aside never draws over them (cut 81 R3: "Plans and resets" over the Limits caption at 390).
    const reserve = React.useSyncExternalStore(props.engagement.subscribe, props.engagement.readMetaReserve, props.engagement.readMetaReserve);
    return <View testID={`${props.testID}.metaShift`} pointerEvents="box-none"
        style={{ paddingLeft: reserve, transform: [{ translateX: shift }] }}>{props.children}</View>;
});

export type WidgetFrameBell = Readonly<{
    label: string;
    /** What it does, under its line in a menu; the bell itself carries only its label. */
    hint?: string;
    /** This widget has a check: the bell stays and opens it. */
    active: boolean;
    onPress: () => void;
}>;

function WidgetFrameBellControl(props: Readonly<{ bell: WidgetFrameBell; engagement: PlainControlsEngagement; testID: string }>) {
    const { bell } = props;
    const engaged = React.useSyncExternalStore(props.engagement.subscribe, props.engagement.read, props.engagement.read);
    return <View style={bell.active || engaged ? null : PLAIN_CONTROLS_AT_REST}>
        <IconButton testID={`${props.testID}.bell`} iconName="bell" variant="plain" size={28} accessibilityLabel={bell.label} tooltip={bell.label} onPress={bell.onPress} />
    </View>;
}

const PlainControls = React.memo(function PlainControls(props: Readonly<{
    engagement: PlainControlsEngagement;
    /** A plain widget under a hover-capable pointer; otherwise the controls are always shown. */
    revealOnHover: boolean;
    testID: string;
    children: React.ReactNode;
}>) {
    const engaged = React.useSyncExternalStore(props.engagement.subscribe, props.engagement.read, props.engagement.read);
    const measure = props.engagement.measureControls;
    const onLayout = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
        measure(event.nativeEvent.layout.width);
    }, [measure]);
    return <View testID={`${props.testID}.controls`} {...(props.revealOnHover ? { onLayout } : {})}
        style={!props.revealOnHover || engaged ? null : PLAIN_CONTROLS_AT_REST}>{props.children}</View>;
});

/**
 * Keeps the room of `rows` list rows whatever state the body is in (Home's W1 rule), so nothing
 * below moves when data arrives. Rows are two-line rows of a compact list at the reader's density
 * (widget rows are list rows), so the reserve matches the real rows' box.
 */

/** A state (loading, empty, failed) sits centred in the reserved room; rows start at its top, like any list. */
function WidgetFrameReservedRows(props: Readonly<{ rows: number; rowHeight: number; centered: boolean; children: React.ReactNode }>) {
    return <View style={{ flexGrow: 1, minHeight: props.rows * props.rowHeight, justifyContent: props.centered ? 'center' : 'flex-start' }}>{props.children}</View>;
}

/**
 * The one-shot "just arrived" ring (lab WA): drawn while the frame is fresh, held long enough to be
 * found, then faded. It never persists as a badge. Reduced motion: it simply disappears.
 */
function WidgetFrameArrivalRing(props: Readonly<{ frameStyle: WidgetFrameStyle }>) {
    const styles = stylesheet;
    const reduceMotion = useReducedMotionPreference();
    const opacity = useSharedValue(1);
    React.useEffect(() => {
        opacity.value = withDelay(
            FRESH_RING_HOLD_MS,
            withTiming(0, { duration: reduceMotion ? motionTokens.durationMs.instant : FRESH_RING_FADE_MS }),
        );
    }, [opacity, reduceMotion]);
    const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));
    return (
        <Animated.View
            pointerEvents="none"
            testID="widget-frame.arrival-ring"
            style={[styles.ring, props.frameStyle === 'plain' ? styles.ringPlain : null, animated]}
        />
    );
}

function WidgetFrameBodyView(props: Readonly<{ testID: string; body: WidgetFrameBody; rows: number }>) {
    const body = props.body;
    switch (body.kind) {
        case 'content':
            // A widget draws the same rows on Home, a Board and a configuration page: its body starts its own
            // list scope, as a floating surface does, so a host page's column and row insets never reach it.
            return (
                <ListPresentationProvider value="grouped" pageInsets="contained">
                    <SurfaceFreshnessOnSheetProvider>{body.children}</SurfaceFreshnessOnSheetProvider>
                </ListPresentationProvider>
            );
        case 'loading':
            return <WidgetFrameLoadingBody testID={`${props.testID}.loading`} accessibilityLabel={body.accessibilityLabel} rows={props.rows} />;
        case 'empty':
            return (
                <SurfaceStateCard
                    testID={`${props.testID}.empty`}
                    kind="empty"
                    replacesContent
                    title={body.title}
                    reason={body.reason}
                    {...(body.action ? { action: body.action } : {})}
                    {...(body.iconName ? { iconName: body.iconName } : {})}
                    scene={body.scene}
                />
            );
        case 'error':
            return (
                <SurfaceStateCard
                    testID={`${props.testID}.error`}
                    kind={body.tone ?? 'error'}
                    replacesContent
                    title={body.title}
                    reason={body.reason}
                    accessibilitySemantics="status"
                    {...(body.action ? { action: body.action } : {})}
                    {...(body.diagnosticCode ? { diagnosticCode: body.diagnosticCode } : {})}
                    {...(body.iconName ? { iconName: body.iconName } : {})}
                />
            );
    }
}

const stylesheet = StyleSheet.create((theme) => {
    return {
        // The card is the app's in-flow card: the card fill, hairline, lip and grounding every grouped and
        // page sheet shares (W3 on light).
        card: {
            backgroundColor: theme.colors.edge.cardFill,
            ...resolveThemeCardChromeStyle(theme),
        },
        title: {
            ...Typography.default('semiBold'),
            ...happierPageTextMetrics('sectionTitle'),
            color: theme.colors.text.primary,
        },
        // Home's cards lead with their figure: the name over it is quiet (lab first-open final).
        homeTitle: {
            ...Typography.default('medium'),
            ...happierPageTextMetrics('meta'),
            color: theme.colors.text.secondary,
        },
        // A plain widget's title is the section label over its rows (lab crows B), on every surface.
        sectionLabel: {
            ...Typography.default('regular'),
            ...happierPageTextMetrics('meta'),
            color: theme.colors.text.secondary,
        },
        refreshing: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space.s4,
        },
        // Fills the fixed viewport (a state body keeps its room) and grows past it when the rows do.
        fixedBodyContent: { flexGrow: 1 },
        hover: { minWidth: 0 },
        hoverFill: { minWidth: 0, flexGrow: 1 },
        chrome: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space.s2,
        },
        titleWithMeta: {
            flexDirection: 'row',
            alignItems: 'baseline',
            gap: theme.space.s6,
        },
        source: {
            ...Typography.default('regular'),
            ...happierPageTextMetrics('meta'),
            color: theme.colors.text.tertiary,
        },
        footer: {
            flex: 1,
            alignSelf: 'stretch',
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space.s4,
        },
        footerFill: {
            flex: 1,
        },
        footerPressed: {
            opacity: motionTokens.press.opacity,
        },
        headerActions: {
            flexShrink: 1,
            minWidth: 0,
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space.s6,
        },
        footerAttention: {
            color: theme.colors.state.warning.foreground,
        },
        footerLabel: {
            ...Typography.default('medium'),
            ...happierPageTextMetrics('meta'),
            color: theme.colors.text.primary,
        },
        ring: {
            ...RNStyleSheet.absoluteFill,
            borderRadius: HAPPIER_WIDGET_FRAME_METRICS.cardRadiusPx,
            borderWidth: 2,
            borderColor: theme.colors.state.info.border,
        },
        ringPlain: {
            // A plain widget has no corner of its own; the ring still marks its rows.
            borderRadius: HAPPIER_WIDGET_FRAME_METRICS.cardRadiusPx / 2,
        },
    };
});
