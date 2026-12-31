import * as React from 'react';
import { Animated, Image, PixelRatio, Platform, View, type LayoutChangeEvent, type PointerEvent } from 'react-native';
import Reanimated, { FadeIn, ReduceMotion } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { MachineLiveStreamControlSidebandV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';
import type { BrowserEventBatchV1 } from '@happier-dev/protocol/browser/events/v1';
import { BrowserInputModifierV1Schema, type BrowserInputEventV1, type BrowserInteractionStateV1 } from '@happier-dev/protocol/browser/input/v1';

import { RemoteViewerStage, remoteViewerFillTransform, useRemoteViewerFillsPane, type RemoteViewerStageControls, type RemoteViewerHostActions } from '@/components/stream/RemoteViewerStage';
import { useHappierPrecisePrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { useRemoteViewerActions, type RemoteViewerKeyboard } from '@happier-dev/plugin-ui/presentation';
import { RemoteViewerControlBar } from '@/components/stream/RemoteViewerControlBar';
import type { RemoteViewerClipboardShortcut } from '@happier-dev/plugin-ui/presentation';
import { LiveStreamInputLayer } from '@/components/stream/LiveStreamInputLayer';
import { LiveStreamPlayer, useDisplayedFrameSize, type LiveStreamPlayerDisplayState } from '@/components/stream/LiveStreamPlayer';
import type { LiveStreamInputGesture, LiveStreamPoint } from '@/sync/domains/machines/peer/mediation/stream/inputGesture';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { AnchoredTooltipBubble } from '@/components/ui/overlays/AnchoredTooltip';
import { TextInput } from '@/components/ui/text/Text';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { t } from '@/text';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import type { BrowserDaemonControlDispatchClientResult } from '@/sync/domains/browser/control/machineRpc';
import { Icon } from '@/components/ui/icons/Icon';
import type { ChromeTabEnd } from '@/sync/domains/browser/control/chromeTabEnd';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';

import { BrowserFrameStatusCapsule } from '../frame/BrowserFrameStatusCapsule';
import { BrowserPageInteractions } from '../streamed/BrowserPageInteractions';
import { readBrowserUploadFile } from '../streamed/browserUploadFiles';
import { BrowserSoftKeyboardButton } from '../streamed/BrowserSoftKeyboardButton';
import { useBrowserSoftKeyboard } from '../streamed/useBrowserSoftKeyboard';
import { useBrowserViewerViewport } from '../streamed/useBrowserViewerViewport';
import { buildBrowserStreamSidebandControl, buildBrowserViewerInput } from './browserStreamSidebandControl';
import type { PageEditorPress } from '@/sync/domains/browser/pageEdits/types';
import { mapLiveStreamPointToContent } from '@/sync/domains/machines/peer/mediation/stream/inputGesture';

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.colors.surface.inset,
    },
    picture: {
        flex: 1,
        minHeight: 0,
    },
    noPicture: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    pictureFrame: {
        position: 'absolute',
    },
    hoveredLink: {
        position: 'absolute',
        left: 0,
        bottom: 0,
        maxWidth: '100%',
    },
    inputOverlay: {
        ...StyleSheet.absoluteFill,
    },
    // A letterboxed page (another viewer's screen sets its size) keeps an edge of its own against the
    // inset around it, so the bars read as space outside the page, not as part of it.
    letterboxEdge: {
        position: 'absolute',
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        pointerEvents: 'none',
    },
    // The person drives this page: an ink edge around it says so from anywhere in the pane.
    controlRing: {
        ...StyleSheet.absoluteFill,
        borderWidth: 2,
        borderColor: theme.colors.text.primary,
        pointerEvents: 'none',
    },
    // The phone keyboard's host: focusable and present (a hidden input cannot summon a keyboard), but
    // drawn nowhere a person sees it. It never holds the page's value.
    keyboardSentinel: {
        position: 'absolute',
        left: 0,
        bottom: 0,
        width: 1,
        height: 1,
        opacity: 0,
    },
}));

/**
 * The live picture of a browser that runs somewhere else — the agent's managed Chromium on a
 * machine — as the stream consumer sees it. One capture source (kind `browser`, family
 * `browser.streamed`, keyed by the view) feeds it; the daemon owns the producer.
 */
export type BrowserStreamedSurfaceRuntime = Readonly<{
    /** Where the browser runs, for honest copy ("It runs on MacBook Pro"). */
    machineName: string | null;
    closedAfterRestart?: Extract<import('@happier-dev/protocol/browser/control/v1').BrowserCommandV1, { kind: 'openView' }>;
    onReopen?: (address?: string) => Promise<void>;
    /** The player's state for this view's stream, or null when no stream could be opened. */
    playerState: (LiveStreamPlayerDisplayState & Readonly<{ avccChunks?: readonly Uint8Array[] }>) | null;
    /** The view's source is known and the stream is opening (no frame yet). */
    connecting?: boolean;
    /** The discovery owner's typed prerequisite/failure, distinct from a stream failure. */
    unavailableReason?: Extract<BrowserDaemonControlDispatchClientResult, { ok: false }>['reason'];
    discoveryFailure?: ActionExecuteFailure;
    /** The lifecycle owner's terminal cause survives retirement of the capture stream. */
    diagnosticCode?: string;
    /** Discovery succeeded and the selected view has no registration on its machine. */
    missingView?: true;
    /** The selected view ended or its adapter is unavailable. */
    terminal?: boolean;
    /** Try to open the stream again after it failed. */
    onRetry?: () => void;
    /**
     * Where the agent's first open stands before its page can be streamed, read from the typed Machine
     * Action operation and the discovery owner: `preparing` (the Machine is downloading Chromium),
     * `opening` (the open went through; the page is on its way), `installFailed`, `sandboxUnavailable`, `rootUnsupported`.
     */
    firstUse?: 'preparing' | 'opening' | 'installFailed' | 'sandboxUnavailable' | 'rootUnsupported';
    /** The page the agent asked for while its browser is preparing or opening: the chrome's address shows it. */
    firstUseTargetUrl?: string;
    firstUseFailure?: ActionExecuteFailure;
    /**
     * Viewer input back to the registered source: tap, scroll and typing reach the page, and the
     * daemon turns them into a human takeover. Absent when the source accepts no input.
     */
    input?: Readonly<{
        viewerKey?: string;
        sourceId: string;
        streamId: string;
        send: (control: MachineLiveStreamControlSidebandV1) => void;
        viewport?: BrowserEventBatchV1['viewport'] | null;
        viewerInput?: BrowserEventBatchV1['viewerInput'] | null;
        editableTarget?: BrowserEventBatchV1['editableTarget'] | null;
        hoveredLink?: BrowserEventBatchV1['hoveredLink'];
        /** The page's open dialog, file request and downloads, as the daemon last projected them. */
        interaction?: BrowserInteractionStateV1 | null;
        /** Answers the page as this viewer at the admitted control epoch; absent until one is known. */
        sendInput?: (event: BrowserViewerInputEvent) => void;
        /** Fetches a finished download's bytes and saves them on this device; absent where it cannot. */
        saveDownload?: (downloadId: string) => void;
        /** Focused controlling-viewer clipboard intent; never encoded as a letter key. */
        clipboardShortcut?: RemoteViewerClipboardShortcut;
    }> | null;
}>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** A human page input before the runtime stamps its target and sequence. */
export type BrowserViewerInputEvent = DistributiveOmit<BrowserInputEventV1, 'target' | 'sequence'>;

/** The gestures a browser source turns into page input (tap, scroll, typed text, keys). */
const BROWSER_INPUT_KINDS: ReadonlySet<LiveStreamInputGesture['kind']> = new Set([
    'tap', 'swipe', 'drag', 'wheel', 'keyboard_text', 'keyboard_key',
]);
const supportsBrowserInput = (kind: LiveStreamInputGesture['kind']): boolean => BROWSER_INPUT_KINDS.has(kind);

/**
 * Where a `contain`-fitted frame of `frame` size is drawn inside `viewport`. `maxScale` caps the fit
 * (a picture that must not be drawn larger than its own pixels passes `1 / devicePixelRatio`).
 * `align: 'top'` keeps the frame against the top edge, as a page reads, while it spans the viewport; a frame held
 * at its cap is smaller than the viewport both ways, so it centres like a picture. `center` letterboxes evenly.
 */
export function containRect(
    viewport: Readonly<{ width: number; height: number }>,
    frame: Readonly<{ width: number; height: number }> | null,
    maxScale: number = Number.POSITIVE_INFINITY,
    align: 'center' | 'top' = 'center',
) {
    if (!frame || !(frame.width > 0 && frame.height > 0) || !(viewport.width > 0 && viewport.height > 0)) {
        return { x: 0, y: 0, width: viewport.width, height: viewport.height };
    }
    const fit = Math.min(viewport.width / frame.width, viewport.height / frame.height);
    const scale = Math.min(fit, maxScale);
    const width = frame.width * scale;
    const height = frame.height * scale;
    return { x: (viewport.width - width) / 2, y: align === 'top' && scale === fit ? 0 : (viewport.height - height) / 2, width, height };
}

/** A kept last frame is not the live page: it recedes while the status capsule says why (lab ST). */
const STALE_PICTURE_OPACITY = 0.72;
/** A page whose browser ended is a memory, not a page to read: it steps further back than a reconnecting one. */
const ENDED_PICTURE_OPACITY = 0.45;
type PictureStanding = 'live' | 'stalled' | 'ended';
const PICTURE_OPACITY: Record<PictureStanding, number> = { live: 1, stalled: STALE_PICTURE_OPACITY, ended: ENDED_PICTURE_OPACITY };

/**
 * The picture's presence: the first frame fades up out of the connecting card instead of popping in,
 * and a kept last frame recedes and returns on the standard curve. Reduced motion: it simply shows.
 */
function usePictureOpacity(standing: PictureStanding): Animated.Value {
    const reducedMotion = useReducedMotionPreference();
    const [opacity] = React.useState(() => new Animated.Value(reducedMotion ? 1 : 0));
    const target = PICTURE_OPACITY[standing];
    React.useEffect(() => {
        if (reducedMotion) {
            opacity.setValue(target);
            return;
        }
        const animation = Animated.timing(opacity, {
            toValue: target,
            duration: motionTokens.durationMs.base,
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        animation.start();
        return () => animation.stop?.();
    }, [opacity, reducedMotion, target]);
    return opacity;
}

/**
 * The page's natural size, read once per (re)connection from the first frame it shows — the page is
 * re-measured when the stream reopens, not decoded on every frame. A view that opens on a kept last
 * frame (a stalled stream) is measured from that frame, so the cursor and input map from the start.
 */
export function useFirstFrameSize(frameUrl: string | null | undefined, phase: string | undefined) {
    const [size, setSize] = React.useState<Readonly<{ width: number; height: number }> | null>(null);
    const live = phase === 'playing' || phase === 'degraded';
    const measuredRef = React.useRef(false);
    React.useEffect(() => {
        // Leaving the live phase ends this connection: its next first frame is measured again.
        if (!live) measuredRef.current = false;
    }, [live]);
    React.useEffect(() => {
        if (!frameUrl || measuredRef.current) return;
        measuredRef.current = true;
        Image.getSize(frameUrl, (width, height) => setSize({ width, height }), () => undefined);
    }, [frameUrl, live]);
    return size;
}

/**
 * The Connecting state (lab `browser` ST): a calm ring that names where the browser runs. Every wait
 * before the first frame draws this one card, whether the stream is opening or the Machine is still
 * preparing its browser, so the page never swaps presentation while it comes up.
 */
export function BrowserStreamedConnecting(props: Readonly<{ testID: string; title: string; reason?: string }>): React.ReactElement {
    return (
        <View testID={props.testID} style={stylesheet.root}>
            <SurfaceStateCard kind="loading" title={props.title} reason={props.reason} />
        </View>
    );
}

const hoverLabelEntering = FadeIn.duration(motionTokens.guardMoment.wordCrossFadeMs).reduceMotion(ReduceMotion.System);

function StreamedPicture(props: Readonly<{
    standing: PictureStanding;
    /** Where the page is drawn once its shape is known; the player then fills exactly that rect. */
    frame: Readonly<{ left: number; top: number; width: number; height: number }> | null;
    children: React.ReactNode;
}>): React.ReactElement {
    const opacity = usePictureOpacity(props.standing);
    const opacityStyle = React.useMemo(() => ({ opacity }), [opacity]);
    return <Animated.View style={[props.frame ? [stylesheet.pictureFrame, props.frame] : stylesheet.picture, opacityStyle]}>{props.children}</Animated.View>;
}

/** An ended tab this device never had a picture of; the footer under it says what happened. */
function NoLastPicture(): React.ReactElement {
    const { theme } = useUnistyles();
    return <View style={stylesheet.noPicture}><Icon name="browsers" size={24} color={theme.colors.text.tertiary} /></View>;
}

/** What the page was and how long ago it was seen, over the last picture of a Chrome tab that ended. */
function ChromeTabEndCapsule(props: Readonly<{
    end: ChromeTabEnd;
    lastFrameAtMs: number;
    phone: boolean;
    action?: Readonly<{ label: string; onPress: () => void }>;
    testID: string;
}>): React.ReactElement {
    const time = useRelativeTime(props.lastFrameAtMs);
    return <BrowserFrameStatusCapsule testID={props.testID} action={props.action}
        text={props.end !== 'tabClosed' ? t('browserPresence.stream.lastFrame', { time })
            : props.phone ? t('browserPresence.chromeEnd.tabClosed')
            : t('browserPresence.stream.tabClosedLastFrame', { time })} />;
}

/**
 * Where the page is drawn inside the live surface (px), for input mapping and the agent cursor, and the
 * page's own size (null until its first frame is measured; the rect is then the whole surface).
 */
export type BrowserStreamedPageRect = Readonly<{
    x: number;
    y: number;
    width: number;
    height: number;
    pageSize: Readonly<{ width: number; height: number }> | null;
}>;

/** A press in pixels of the picture, with that picture's size. The encoder may make it smaller than the page. */
export type BrowserPagePress = ((point: Readonly<{ x: number; y: number }>, picture: Readonly<{ width: number; height: number }>) => void)
    & Pick<PageEditorPress, 'writing' | 'pointer'>;

function BrowserStreamInput(props: Readonly<{
    input: NonNullable<BrowserStreamedSurfaceRuntime['input']>;
    viewport: Readonly<{ width: number; height: number }>;
    content: BrowserStreamedPageRect;
    /** On a phone a tap also asks whether it landed in a field, so the keyboard can follow it. */
    probeEditable: boolean;
    onPagePress?: BrowserPagePress;
    controls: RemoteViewerStageControls;
    keyboard?: RemoteViewerKeyboard;
    onRemoteActionsChange?: (actions: RemoteViewerHostActions | null) => void;
    testID: string;
}>): React.ReactElement {
    const { viewport, content, probeEditable, onPagePress } = props;
    const picking = onPagePress !== undefined;
    const { send, sendInput, sourceId, streamId } = props.input;
    const sendGesture = React.useCallback((gesture: Readonly<{ eventId: string; action: LiveStreamInputGesture }>) => {
        const browserInput = buildBrowserViewerInput(gesture.action);
        if (browserInput && sendInput) { sendInput(browserInput); return; }
        const control = buildBrowserStreamSidebandControl({ sourceId, streamId, eventId: gesture.eventId, gesture: gesture.action });
        if (control) send(control);
        if (probeEditable && sendInput && control?.kind === 'tap') sendInput({ kind: 'editableProbe', x: control.x, y: control.y });
    }, [probeEditable, send, sendInput, sourceId, streamId]);
    const actionSequence = React.useRef(0);
    const sendAction = React.useCallback((action: LiveStreamInputGesture) => sendGesture({eventId: `viewer:${Date.now()}:${++actionSequence.current}`, action}), [sendGesture]);
    const controlling = props.input.viewerInput?.controlling === true;
    const onFileDrop = React.useCallback((files: readonly File[], point: Readonly<{ x: number; y: number }>) => {
        if (!sendInput) return;
        // Use the same picture/content projection as pointer input (including local zoom).
        const target = mapLiveStreamPointToContent({ point, viewport, content });
        if (!target) return;
        void Promise.all(files.map(readBrowserUploadFile)).then(files => {
            sendInput({ kind: 'fileDrop', ...target, files });
        }).catch(() => undefined);
    }, [sendInput, viewport, content]);
    const actions = useRemoteViewerActions({enabled: controlling, sendGesture: sendAction, clipboardShortcut: props.input.clipboardShortcut,
        keyboard: props.keyboard, supportedModifiers: BrowserInputModifierV1Schema.options});
    const onGesture = React.useCallback((gesture: Readonly<{eventId: string; action: LiveStreamInputGesture}>) => {
        const input = gesture.action;
        if (onPagePress && input.kind === 'tap') {
            const point = mapLiveStreamPointToContent(input);
            const size = content.pageSize ?? props.input.viewport;
            if (point && size) onPagePress({ x: point.x * size.width, y: point.y * size.height }, { width: size.width, height: size.height });
            return;
        }
        const action = !controlling || (input.kind === 'pointer' && input.phase === 'cancel') ? input : actions.prepareGesture(input);
        if (action) sendGesture({...gesture, action});
    }, [actions.prepareGesture, content.pageSize, controlling, onPagePress, props.input.viewport, sendGesture]);
    const supports = React.useCallback<React.ComponentProps<typeof LiveStreamInputLayer>['supports']>((kind, tapButton) => {
        if (kind === 'move') return controlling;
        if (onPagePress) return ((kind === 'tap' && tapButton !== 'right') || kind === 'wheel' || kind === 'swipe'
            || (onPagePress.writing === true && (kind === 'keyboard_key' || kind === 'keyboard_text'))) && supportsBrowserInput(kind);
        return kind === 'pointer' ? controlling && Boolean(sendInput) : supportsBrowserInput(kind);
    }, [controlling, onPagePress, sendInput]);
    const published = React.useMemo(() => ({...actions, inputMode: {value: props.controls.mode, setMode: props.controls.setMode},
        resetZoom: props.controls.resetZoom}), [actions, props.controls.mode, props.controls.setMode, props.controls.resetZoom]);
    const publishActions = React.useRef(props.onRemoteActionsChange);
    publishActions.current = props.onRemoteActionsChange;
    React.useEffect(() => { publishActions.current?.(published); return () => publishActions.current?.(null); }, [published]);
    return (
        <View style={stylesheet.inputOverlay}>
            <LiveStreamInputLayer
                // Clear a buffered click and release any captured browser button when changing press owners.
                key={picking ? 'pagePress' : 'browserInput'}
                inputAccepted
                supports={supports}
                mode={props.controls.mode}
                localZoom
                zoomReset={props.controls.zoomReset}
                restTransform={props.controls.restTransform}
                dragPansView={props.controls.dragPansView}
                coveredBottom={props.controls.coveredBottom}
                onViewTransformChange={props.controls.onViewTransformChange}
                renderCursor={props.controls.renderCursor}
                renderDragTrail={props.controls.renderDragTrail}
                viewport={viewport}
                content={content}
                onGesture={onGesture}
                onClipboardShortcut={picking ? undefined : props.input.clipboardShortcut}
                onFileDrop={picking ? undefined : onFileDrop}
                accessibilityLabel={t('browserPresence.stream.inputA11y')}
                testID={props.testID}
            />
            <RemoteViewerControlBar actions={published} controls={props.controls} enabled={controlling}
                onCoverChange={props.controls.onCoverChange} testID={`${props.testID}-controls`} />
        </View>
    );
}

type StreamSurfaceState =
    | 'unavailable'
    | 'connecting'
    | 'live'
    | 'stalled'
    | 'ended'
    /** A Chrome tab ended; its last picture stays, marked as one. */
    | 'lastPicture';

function hasRenderableFrame(state: BrowserStreamedSurfaceRuntime['playerState']): boolean {
    if (!state) return false;
    return (typeof state.lastFrameUrl === 'string' && state.lastFrameUrl.length > 0)
        || (state.avccChunks?.length ?? 0) > 0;
}

/**
 * The honest state of the agent's streamed browser (lab `browser` ST). Never "playing" without a
 * frame: no frame yet is `connecting`; a frame kept while the stream recovers is `stalled`; the
 * producer stopping is `ended`; a stream that cannot be opened is `unavailable`.
 */
export function resolveBrowserStreamedSurfaceState(state: BrowserStreamedSurfaceRuntime['playerState']): StreamSurfaceState {
    if (!state) return 'unavailable';
    const frame = hasRenderableFrame(state);
    switch (state.phase) {
        case 'stopped':
            return 'ended';
        case 'error':
            return frame ? 'stalled' : 'unavailable';
        case 'reconnecting':
            return frame ? 'stalled' : 'connecting';
        case 'idle':
        case 'opening':
            return frame ? 'live' : 'connecting';
        case 'playing':
        case 'degraded':
            return frame ? 'live' : 'connecting';
    }
}

/**
 * Renders the agent's streamed browser view through the canonical `LiveStreamPlayer` (the one
 * decoder/renderer the simulator already uses), with one status capsule while the picture is not
 * live, and a designed card for connecting, ended and unavailable. The presence capsule (who drives
 * the page, Take control) is the shell's and sits above this, so it stays reachable in every state
 * here, including a stalled decoder.
 */
export function BrowserStreamedTarget(props: Readonly<{
    runtime: BrowserStreamedSurfaceRuntime | null;
    onRemoteActionsChange?: (actions: RemoteViewerHostActions | null) => void;
    agentName: string;
    /** No agent resolves: the connecting title names none. */
    agentless?: boolean;
    onOpenPageHere?: () => void;
    onClosePage?: () => void;
    /** The Chrome tab this view showed ended: its last picture stays, and the pane's footer says what to do. */
    chromeTabEnd?: Readonly<{ end: ChromeTabEnd;
        /** Given only where no footer stands under the picture (the floating Session viewer). */
        title?: string; detail?: string; action?: Readonly<{ label: string; onPress: () => void }> }> | null;
    /**
     * Where the page is drawn while the picture is up (`null` otherwise). The frame is fitted with
     * `contain`, so the agent cursor and viewer input both map through this one rect.
     */
    onPageRectChange?: (rect: BrowserStreamedPageRect | null) => void;
    /** Takes presses in picture pixels while the page editor is picking. */
    onPagePress?: BrowserPagePress;
    /** The page editor is open: the page fits this viewer before its first press. */
    takesPage?: boolean;
    /** The page's host for the page's own dialogs ("localhost:5173 says"). */
    pageHost?: string | null;
    /** A person is driving the page; when that is not this viewer, another viewer answers the page. */
    humanInControl?: boolean;
    testID: string;
}>): React.ReactElement {
    const playerState = props.runtime?.playerState ?? null;
    const chromeTabEnd = props.chromeTabEnd ?? null;
    const surfaceState: StreamSurfaceState = chromeTabEnd && playerState?.lastFrameUrl ? 'lastPicture'
        : props.runtime?.terminal ? 'unavailable' : resolveBrowserStreamedSurfaceState(playerState);
    const machineName = props.runtime?.machineName ?? null;
    const pictureUp = surfaceState === 'live' || surfaceState === 'stalled' || surfaceState === 'lastPicture';
    const [viewport, setViewport] = React.useState<Readonly<{ width: number; height: number }> | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        if (width > 0 && height > 0) {
            setViewport((current) => (current && current.width === width && current.height === height ? current : { width, height }));
        }
    }, []);
    // The page's natural size is read only when something maps through it (viewer input, the cursor).
    const wantsPageRect = Boolean(props.runtime?.input) || Boolean(props.onPageRectChange);
    const { frameSize, onImageSize } = useDisplayedFrameSize();
    const input = props.runtime?.input ?? null;
    // The loaded frame owns the painted aspect ratio. The applied viewport still
    // caps its CSS size as the encoder lowers or raises its capture resolution.
    const remoteViewport = input?.viewport;
    const pageShape = React.useMemo(() => {
        if (!frameSize || !remoteViewport) return frameSize ?? remoteViewport ?? null;
        const scale = Math.min(remoteViewport.width / frameSize.width, remoteViewport.height / frameSize.height);
        return { width: frameSize.width * scale, height: frameSize.height * scale };
    }, [frameSize, remoteViewport]);
    // The page fits from the top unless it is held at its own size. Without the applied
    // viewport, keep one image pixel per device pixel.
    const pageCap = remoteViewport ? 1 : 1 / PixelRatio.get();
    const controlling = input?.viewerInput?.controlling === true;
    // The page has the whole stage: a finger's control bar floats over its foot, and the stage lets that foot be
    // lifted clear of the bar. A controlling viewer sizes the remote page to the whole stage.
    const pageRect = pictureUp && viewport ? { ...containRect(viewport, pageShape, pageCap, 'top'), pageSize: frameSize } : null;
    const sendInput = input?.sendInput;
    // The controlling viewer's screen sets the page's size; everyone else letterboxes it.
    useBrowserViewerViewport({
        controlling: controlling && Boolean(sendInput),
        takesPage: props.takesPage && Boolean(sendInput),
        viewport: viewport ? { width: Math.round(viewport.width), height: Math.round(viewport.height), deviceScaleFactor: PixelRatio.get() } : null,
        sendViewport: next => sendInput?.({ kind: 'viewport', ...next }),
    });
    const phone = useSurfaceStateSize() === 'phone';
    const precisePrimaryPointer = useHappierPrecisePrimaryPointer(Platform.OS);
    const [mouseInPage, setMouseInPage] = React.useState(false);
    const pagePointer = props.onPagePress?.pointer;
    const onPointerEnter = React.useCallback((event: PointerEvent) => {
        setMouseInPage(event.nativeEvent.pointerType === 'mouse');
        pagePointer?.(true);
    }, [pagePointer]);
    const onPointerLeave = React.useCallback(() => { setMouseInPage(false); pagePointer?.(false); }, [pagePointer]);
    const canShowHoveredLink = !phone && precisePrimaryPointer && surfaceState === 'live';
    const hoveredLink = canShowHoveredLink && controlling && pageRect && pageShape && mouseInPage ? input?.hoveredLink : null;
    const viewerActions = React.useRef<RemoteViewerHostActions | null>(null);
    const onRemoteActionsChange = React.useCallback((actions: RemoteViewerHostActions | null) => {
        viewerActions.current = actions;
        props.onRemoteActionsChange?.(actions);
    }, [props.onRemoteActionsChange]);
    const keyboard = useBrowserSoftKeyboard({
        enabled: phone && controlling && Boolean(sendInput),
        target: input?.editableTarget ?? null,
        sendText: text => viewerActions.current?.sendText(text),
        sendKey: key => viewerActions.current?.sendKey(key),
    });
    const keyboardActions = React.useMemo(() => phone ? ({available: keyboard.available, focused: keyboard.focused,
        showKeyboard: keyboard.showKeyboard, hideKeyboard: keyboard.hideKeyboard}) : undefined,
        [phone, keyboard.available, keyboard.focused, keyboard.showKeyboard, keyboard.hideKeyboard]);
    // On a phone a viewer who only watches sees the page fill the pane (the stage owns that view); the remote
    // page keeps the size its controller gave it.
    const fillsPane = useRemoteViewerFillsPane(!controlling);
    const letterboxed = !fillsPane && pageRect !== null && viewport !== null
        && (pageRect.width < viewport.width - 1 || pageRect.height < viewport.height - 1);
    const otherViewerControls = props.humanInControl === true && !controlling;
    const onPageRectChange = props.onPageRectChange;
    React.useEffect(() => {
        // The Agent's cursor is drawn over the page where it rests: filled on a passive phone, whole elsewhere.
        // A viewer's own pan or pinch moves only the picture (as local zoom always has).
        const view = fillsPane && pageRect && viewport ? remoteViewerFillTransform(viewport, pageRect, pageShape ?? pageRect) : null;
        onPageRectChange?.(view && pageRect ? { ...pageRect, x: pageRect.x * view.scale + view.x, y: pageRect.y * view.scale + view.y,
            width: pageRect.width * view.scale, height: pageRect.height * view.scale } : pageRect);
    }, [onPageRectChange, fillsPane, viewport, pageRect?.x, pageRect?.y, pageRect?.width, pageRect?.height, frameSize, pageShape?.width, pageShape?.height]); // eslint-disable-line react-hooks/exhaustive-deps
    React.useEffect(() => () => onPageRectChange?.(null), [onPageRectChange]);

    if (chromeTabEnd && surfaceState !== 'lastPicture') {
        return (
            <View testID={`${props.testID}-chrome-ended`} style={stylesheet.root}>
                {chromeTabEnd.title ? <SurfaceStateCard kind="unavailable" iconName="browsers" title={chromeTabEnd.title} reason={chromeTabEnd.detail}
                    action={chromeTabEnd.action} /> : <NoLastPicture />}
            </View>
        );
    }
    if (surfaceState === 'connecting' || (props.runtime?.connecting && !props.runtime.terminal && surfaceState === 'unavailable')) {
        return (
            <BrowserStreamedConnecting
                testID={`${props.testID}-connecting`}
                title={props.agentless ? t('browserPresence.stream.connectingTitleAgentless') : t('browserPresence.stream.connectingTitle', { agent: props.agentName })}
                reason={machineName ? t('browserPresence.stream.connectingBody', { machine: machineName }) : undefined}
            />
        );
    }
    if (surfaceState === 'ended') {
        return (
            <View testID={`${props.testID}-ended`} style={stylesheet.root}>
                <SurfaceStateCard
                    kind="unavailable"
                    iconName="browsers"
                    title={props.agentless ? t('browserPresence.stream.endedTitleAgentless') : t('browserPresence.stream.endedTitle', { agent: props.agentName })}
                    reason={t('browserPresence.stream.endedBody')}
                    action={props.onOpenPageHere ? { label: t('browserPresence.stream.openPageHere'), onPress: props.onOpenPageHere,
                        testID: `${props.testID}-ended-open` } : undefined}
                    secondaryAction={props.onClosePage ? { label: t('session.detailsPanel.closeTabA11y'), onPress: props.onClosePage,
                        testID: `${props.testID}-ended-close` } : undefined}
                />
            </View>
        );
    }
    if (surfaceState === 'unavailable' || !playerState) {
        const onReopen = props.runtime?.onReopen;
        const onRetry = onReopen ? () => onReopen() : props.runtime?.onRetry;
        const fallback = props.runtime?.terminal ? t('browserPresence.stream.endedBody')
            : props.agentless ? t('browserPresence.stream.unavailableBodyAgentless')
            : t('browserPresence.stream.unavailableBody', { agent: props.agentName });
        // Nothing answers for the Session's Machine: the browser isn't running unseen, its Machine is away.
        const offlineTitle = !props.runtime?.terminal && props.runtime?.unavailableReason === 'unavailable'
            ? machineName ? t('localServices.pane.offlineOn', { machine: machineName }) : t('localServices.pane.offline') : null;
        const failure = props.runtime?.diagnosticCode ? undefined : props.runtime?.discoveryFailure;
        const presented = failure ? presentActionExecutionFailure(failure, fallback, { closedCodesOnly: true }) : null;
        return (
            <View testID={`${props.testID}-unavailable`} style={stylesheet.root}>
                <SurfaceStateCard
                    kind="unavailable"
                    iconName="eye-slash"
                    title={offlineTitle ?? (props.runtime?.terminal ? t('browserPresence.stream.stoppedTitle') : props.agentless ? t('browserPresence.stream.unavailableTitleAgentless') : t('browserPresence.stream.unavailableTitle', { agent: props.agentName }))}
                    reason={offlineTitle ? undefined : presented?.reason ?? fallback}
                    diagnosticCode={props.runtime?.diagnosticCode ?? failure?.errorCode ?? playerState?.diagnostic?.reasonCode}
                    diagnosticDetail={presented?.technicalDetails.filter(line => line.key !== 'code')
                        .map(line => `${line.label}: ${line.value}`).join('\n')}
                    action={onRetry ? { label: t('browserPresence.stream.tryAgain'), onPress: onRetry } : undefined}
                />
            </View>
        );
    }
    // While the picture is held, "reconnecting" says it already.
    const discoveryFailure = surfaceState === 'stalled' ? undefined : props.runtime?.discoveryFailure;
    const discoveryPresentation = discoveryFailure ? presentActionExecutionFailure(discoveryFailure,
        t('browserPresence.stream.unavailableBody', { agent: props.agentName }), { closedCodesOnly: true }) : null;
    return (
        <View testID={`${props.testID}-${surfaceState}`} style={stylesheet.root} onLayout={onLayout}
            onPointerEnter={canShowHoveredLink ? onPointerEnter : undefined} onPointerLeave={onPointerLeave}>
            {discoveryFailure && discoveryPresentation ? <SurfaceFreshnessLine testID={`${props.testID}-discovery-failure`} tone="warning"
                reason={discoveryPresentation.reason} action={{ label: t('common.details'), onPress: () => showActionFailureDetails({
                    code: discoveryFailure.errorCode,
                    context: Object.fromEntries(discoveryPresentation.technicalDetails.filter(line => line.key !== 'code').map(line => [line.key, line.value])),
                }) }} /> : null}
            <RemoteViewerStage key={input?.viewerKey} viewerKey={input?.viewerKey} viewport={viewport ?? {width: 1, height: 1}}
                content={pageRect} pictureSize={pageShape} passive={!controlling}
                enabled={Boolean(input && viewport && pageRect && surfaceState === 'live')}
                testID={props.testID} renderInput={controls => input && viewport && pageRect && surfaceState === 'live' ? (
                    <BrowserStreamInput input={input} viewport={viewport} content={pageRect} controls={controls} keyboard={keyboardActions}
                        onRemoteActionsChange={onRemoteActionsChange} onPagePress={props.onPagePress} probeEditable={phone} testID={`${props.testID}-input`} />
                ) : null}>
            <StreamedPicture standing={surfaceState === 'stalled' ? 'stalled' : surfaceState === 'lastPicture' ? 'ended' : 'live'}
                frame={pageRect && pageShape ? { left: pageRect.x, top: pageRect.y, width: pageRect.width, height: pageRect.height } : null}>
                <LiveStreamPlayer
                    testID={`${props.testID}-player`}
                    state={playerState}
                    onImageSize={wantsPageRect ? onImageSize : undefined}
                    statusOwnedByHost
                    avcc={playerState.avccChunks && playerState.avccChunks.length > 0
                        ? { chunks: playerState.avccChunks }
                        : undefined}
                />
                {hoveredLink ? (
                    <Reanimated.View style={stylesheet.hoveredLink} pointerEvents="none" entering={hoverLabelEntering}>
                        <AnchoredTooltipBubble label={hoveredLink} singleLine testID={`${props.testID}-hovered-link`} />
                    </Reanimated.View>
                ) : null}
            </StreamedPicture>
            {letterboxed && pageRect ? <View style={[stylesheet.letterboxEdge, {left: pageRect.x, top: pageRect.y, width: pageRect.width, height: pageRect.height}]}
                testID={`${props.testID}-letterbox`} /> : null}
            {props.humanInControl === true && !props.takesPage && !otherViewerControls && surfaceState === 'live' ? (
                <View style={[stylesheet.controlRing, letterboxed && pageRect ? { right: undefined, bottom: undefined,
                    left: pageRect.x, top: pageRect.y, width: pageRect.width, height: pageRect.height } : null]}
                    testID={`${props.testID}-control-ring`} />
            ) : null}
            </RemoteViewerStage>
            {phone && controlling && sendInput ? (
                <TextInput ref={keyboard.inputRef} {...keyboard.sentinelProps} style={stylesheet.keyboardSentinel}
                    accessibilityLabel={t('browserPresence.interaction.showKeyboard')} testID={`${props.testID}-keyboard-sentinel`} />
            ) : null}
            <BrowserSoftKeyboardButton
                visible={keyboard.available && !keyboard.focused}
                onPress={keyboard.showKeyboard}
                testID={`${props.testID}-keyboard`}
            />
            {input ? (
                <BrowserPageInteractions
                    interaction={input.interaction}
                    pageHost={props.pageHost ?? null}
                    answer={otherViewerControls ? undefined : sendInput}
                    onSaveDownload={input.saveDownload ? download => input.saveDownload?.(download.downloadId) : undefined}
                    testID={`${props.testID}-interaction`}
                />
            ) : null}
            <BrowserFrameStatusCapsule
                visible={surfaceState === 'stalled'}
                testID={`${props.testID}-stalled`}
                text={playerState.phase === 'error'
                    ? resolveReasonCopy({ kind: 'streamPlayer', reasonCode: playerState.diagnostic?.reasonCode }).body
                    : t('browserPresence.stream.stalled')}
                busy={playerState.phase === 'reconnecting'}
                action={playerState.phase === 'error' && props.runtime?.onRetry
                    ? { label: t('browserPresence.stream.tryAgain'), onPress: props.runtime.onRetry } : undefined}
            />
            {chromeTabEnd && playerState.lastFrameAtMs !== undefined ? (
                <ChromeTabEndCapsule end={chromeTabEnd.end} lastFrameAtMs={playerState.lastFrameAtMs} phone={phone}
                    action={chromeTabEnd.action} testID={`${props.testID}-last-picture-note`} />
            ) : null}
        </View>
    );
}
