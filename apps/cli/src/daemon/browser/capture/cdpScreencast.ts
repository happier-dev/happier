import { BROWSER_HOVERED_LINK_BINDING } from '@happier-dev/peer-mediation/browser/collector/build';
import { BrowserHttpUrlV1Schema } from '@happier-dev/protocol/browser/url';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';

import { BrowserSidecarCdpInactivePageError } from '../sidecar/cdpTransport';
import type { BrowserSidecarContextCaptureSurface, BrowserSidecarCdpPageHandle } from '../sidecar/controlAdapter';
import type { SurfaceInputControl } from '../../surfaces/inputControl';
import type { BrowserViewportOwner } from '../sidecar/viewport';

// BR-STREAM-QUALITY's Chrome 155 encoding sweep: 0.75 / 65 used 66,793 B
// versus 150,298 B at the native default, retaining readable moving text.
// 80 matched native-default size/detail in that sweep for stills and recording.
const STILL_QUALITY = 80;
const MOTION_QUALITY = 65;
const MOTION_SCALE = 0.75;
// Three observed QA frame periods (~78 ms) plus a compositor tick. This is a
// one-shot quiet deadline, not a capture cadence or an operation timeout.
const MOTION_SETTLE_MS = 250;
type Encoding = Readonly<{ format: 'jpeg'; quality: number; maxWidth?: number; maxHeight?: number }>;

export type BrowserCaptureView = Readonly<{ browserSessionId: string; viewId: string }>;
export type BrowserCdpScreencastFrame = Readonly<{
    sessionId: number;
    dataBase64: string;
    timestampMs: number;
    width?: number;
    height?: number;
}>;
type Consumer = Readonly<{
    /** Only the separately admitted present-human stream uses this purpose. */
    purpose?: 'humanViewer';
    onFrame: (frame: BrowserCdpScreencastFrame) => void;
    onError?: (error: unknown) => void;
    onHoveredLink?: (destination: string | null) => void;
}>;
export type BrowserCdpScreencastSubscription = Readonly<{ stop(): Promise<void> }>;
export type BrowserCdpScreencastProducer = Readonly<{
    start(input: Consumer & Readonly<{ view: BrowserCaptureView }>): Promise<BrowserCdpScreencastSubscription | null>;
    closeView(view: BrowserCaptureView): Promise<void>;
    dispose(): Promise<void>;
}>;
type Capture = {
    handle: BrowserSidecarCdpPageHandle;
    consumers: Set<Consumer>;
    lastFrame: BrowserCdpScreencastFrame | null;
    started: Promise<boolean>;
    stopping: Promise<void> | null;
    closed: boolean;
    unsubscribe: () => void;
    viewportOwner?: BrowserViewportOwner;
    encoding: Encoding | null;
    updating: Promise<void>;
    motion: boolean;
    previousFrameAt: number | null;
    settleTimer: ReturnType<typeof setTimeout> | null;
};

/** One page screencast and one CDP ACK owner, shared by recording and live viewers. */
export function createBrowserCdpScreencastProducer(input: Readonly<{
    contextCapture: BrowserSidecarContextCaptureSurface;
    resolveInputControl?: (view: BrowserCaptureView) => SurfaceInputControl | undefined;
    nowMs?: () => number;
}>): BrowserCdpScreencastProducer {
    const captures = new Map<string, Capture>();
    const nowMs = input.nowMs ?? Date.now;
    const dispatch = input.contextCapture.transport.dispatchPageCommand;
    let disposed = false;

    function report(consumer: Consumer, error: unknown): void {
        try { consumer.onError?.(error); } catch { /* A failing subscriber cannot break other consumers. */ }
    }
    function sameHandle(handle: BrowserSidecarCdpPageHandle | null | undefined, other: BrowserSidecarCdpPageHandle): boolean {
        return handle?.targetId === other.targetId && handle.sessionId === other.sessionId;
    }
    function reportCommandFailure(capture: Capture, view: BrowserCaptureView, handle: BrowserSidecarCdpPageHandle, error: unknown): void {
        // The update queue may still use the old native page after the view was rebound.
        if (capture.closed || !sameHandle(input.contextCapture.resolvePageHandle(view), handle)) return;
        for (const subscriber of capture.consumers) report(subscriber, error);
    }
    function clearMotion(capture: Capture): void {
        if (capture.settleTimer !== null) clearTimeout(capture.settleTimer);
        capture.settleTimer = null;
        capture.motion = false;
        capture.previousFrameAt = null;
    }
    function needsNativeDetail(capture: Capture): boolean {
        for (const consumer of capture.consumers) if (consumer.purpose !== 'humanViewer') return true;
        return false;
    }
    function encodingFor(capture: Capture, view: BrowserCaptureView): Encoding {
        // Recording/observation consumes native detail, independently of viewers.
        const nativeDetail = needsNativeDetail(capture);
        const viewport = nativeDetail ? undefined : capture.viewportOwner?.getViewport(view);
        // Chrome's emulated high-DPR screencast can still be CSS-sized (measured
        // 1280x800 at DPR 2). Motion targets CSS detail so the cap actually shrinks
        // pixels there too; settled capture allows the entire viewer backing store.
        const scale = capture.motion && !nativeDetail ? MOTION_SCALE : (viewport?.deviceScaleFactor ?? 1);
        return { format: 'jpeg', quality: capture.motion && !nativeDetail ? MOTION_QUALITY : STILL_QUALITY,
            ...(viewport ? { maxWidth: Math.max(1, Math.round(viewport.width * scale)),
                maxHeight: Math.max(1, Math.round(viewport.height * scale)) } : {}) };
    }
    function updateEncoding(capture: Capture, view: BrowserCaptureView, refreshFrame = false): void {
        // CDP has no in-place parameter update. Serialize stop/start with final stop;
        // read the geometry owner's latest applied value when this change takes effect.
        capture.updating = capture.updating.then(async () => {
            if (capture.closed || !await capture.started) return;
            const next = encodingFor(capture, view);
            const previous = capture.encoding;
            if (!refreshFrame && previous && next.quality === previous.quality
                && next.maxWidth === previous.maxWidth && next.maxHeight === previous.maxHeight) return;
            const handle = capture.handle;
            try {
                if (previous) await dispatch({ ...handle, method: 'Page.stopScreencast' });
                if (capture.closed) return;
                // A commit can arrive before Chromium replies to the restart.
                capture.encoding = null;
                capture.previousFrameAt = null;
                await dispatch({ ...handle, method: 'Page.startScreencast', params: next });
                capture.encoding = next;
            } catch (error) {
                if (capture.encoding === null && error instanceof BrowserSidecarCdpInactivePageError
                    && !needsNativeDetail(capture)) return;
                // Preserve the existing failure path for recording and observation and for other CDP errors.
                if (capture.encoding === null) capture.encoding = next;
                reportCommandFailure(capture, view, handle, error);
            }
        });
    }
    function observeMotion(capture: Capture, view: BrowserCaptureView, arrivedAt: number): void {
        if (needsNativeDetail(capture)) return;
        const previous = capture.previousFrameAt;
        capture.previousFrameAt = arrivedAt;
        if (!capture.motion && previous !== null && arrivedAt - previous < MOTION_SETTLE_MS) {
            capture.motion = true;
            updateEncoding(capture, view);
        }
        if (!capture.motion) return;
        if (capture.settleTimer !== null) clearTimeout(capture.settleTimer);
        capture.settleTimer = setTimeout(() => {
            clearMotion(capture);
            // Restart pushes the detailed still even when the page no longer repaints.
            updateEncoding(capture, view);
        }, MOTION_SETTLE_MS);
        // The Node daemon handle also supports unref; browser ambient timer overloads omit it.
        (capture.settleTimer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
    }
    function close(key: string, capture: Capture): Promise<void> {
        if (capture.stopping) return capture.stopping;
        capture.closed = true;
        clearMotion(capture);
        capture.lastFrame = null;
        capture.unsubscribe();
        capture.stopping = (async () => {
            try {
                await capture.updating;
                if (await capture.started) {
                    try { await dispatch({ ...capture.handle, method: 'Page.stopScreencast' }); }
                    finally {
                        await dispatch({ ...capture.handle, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: false } });
                    }
                }
            } finally {
                if (captures.get(key) === capture) captures.delete(key);
            }
        })();
        return capture.stopping;
    }

    function rebind(capture: Capture, view: BrowserCaptureView, handle: BrowserSidecarCdpPageHandle): void {
        clearMotion(capture);
        capture.lastFrame = null;
        // A logical view survives an ordinary reopen. Move its existing consumers through
        // the same serialized CDP queue as encoding and final stop; do not retire streams.
        capture.updating = capture.updating.then(async () => {
            if (capture.closed || !await capture.started) return;
            try { await dispatch({ ...capture.handle, method: 'Page.stopScreencast' }); }
            catch { /* The replaced native target may already have disappeared. */ }
            try { await dispatch({ ...capture.handle, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: false } }); }
            catch { /* A retired handle must not prevent capture of the current binding. */ }
            capture.handle = handle;
            capture.encoding = encodingFor(capture, view);
            try {
                await dispatch({ ...handle, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } });
                await dispatch({ ...handle, method: 'Page.startScreencast', params: capture.encoding });
            } catch (error) {
                try { await dispatch({ ...handle, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: false } }); }
                catch { /* Preserve the new source's original capture failure. */ }
                throw error;
            }
        }).catch((error: unknown) => {
            reportCommandFailure(capture, view, handle, error);
        });
    }

    function retire(key: string, capture: Capture): Promise<void> {
        if (capture.closed) return capture.stopping ?? Promise.resolve();
        const consumers = [...capture.consumers];
        const stopping = close(key, capture);
        for (const consumer of consumers) report(consumer, new Error('capture_source_unavailable'));
        return stopping;
    }
    const unsubscribeLifecycle = input.contextCapture.subscribeViewLifecycle?.((event) => {
        const key = browserViewKey(event);
        const capture = captures.get(key);
        if (!capture) return;
        const handle = input.contextCapture.resolvePageHandle(event);
        if (event.type === 'unbound' || !handle?.sessionId) {
            void retire(key, capture).catch(() => undefined);
        } else if (!sameHandle(handle, capture.handle)) {
            rebind(capture, event, handle);
        }
    });

    return {
        async start(consumer) {
            if (disposed) return null;
            const control = input.resolveInputControl?.(consumer.view);
            if (consumer.purpose !== 'humanViewer' && control?.isObservationHeld()) return null;
            const key = browserViewKey(consumer.view);
            let capture = captures.get(key);
            while (capture?.stopping) {
                await capture.stopping.catch(() => undefined);
                capture = captures.get(key);
            }
            if (disposed) return null;
            if (!capture) {
                const handle = input.contextCapture.resolvePageHandle(consumer.view);
                const subscribe = input.contextCapture.subscribeCdpEvents;
                // The shared CDP connection identifies page notifications by attached session.
                if (!handle?.sessionId || !subscribe) return null;
                const created: Capture = {
                    handle, consumers: new Set(), lastFrame: null, started: Promise.resolve(false), stopping: null,
                    closed: false, unsubscribe: () => undefined,
                    viewportOwner: input.contextCapture.resolveViewportOwner?.(consumer.view),
                    encoding: { format: 'jpeg', quality: STILL_QUALITY }, updating: Promise.resolve(),
                    motion: false, previousFrameAt: null, settleTimer: null,
                };
                capture = created;
                captures.set(key, created);
                created.consumers.add(consumer);
                created.unsubscribe = subscribe((notification) => {
                    const handle = created.handle;
                    if (created.closed || notification.sessionId !== handle.sessionId) return;
                    const params = notification.params;
                    if (notification.method === 'Runtime.bindingCalled' && params?.name === BROWSER_HOVERED_LINK_BINDING
                        && typeof params.payload === 'string') {
                        try {
                            const value: unknown = JSON.parse(params.payload);
                            const parsed = BrowserHttpUrlV1Schema.safeParse(value);
                            const destination = parsed.success ? parsed.data : null;
                            for (const subscriber of created.consumers) subscriber.onHoveredLink?.(destination);
                        } catch { /* An invalid observation does not affect capture. */ }
                        return;
                    }
                    if (notification.method === 'Page.frameNavigated' && created.encoding === null) {
                        const frame = params?.frame;
                        if (frame && typeof frame === 'object' && 'id' in frame && typeof frame.id === 'string'
                            && !('parentId' in frame)) updateEncoding(created, consumer.view);
                        return;
                    }
                    if (notification.method !== 'Page.screencastFrame') return;
                    const sessionId = params?.sessionId;
                    if (typeof sessionId !== 'number' || !Number.isInteger(sessionId)) return;
                    try {
                        if (typeof params?.data !== 'string' || !params.data) return;
                        const metadata = params.metadata;
                        const dimensions = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
                            ? metadata as Record<string, unknown> : {};
                        const frame: BrowserCdpScreencastFrame = {
                            sessionId, dataBase64: params.data, timestampMs: nowMs(),
                            ...(typeof dimensions.deviceWidth === 'number' && dimensions.deviceWidth > 0 ? { width: dimensions.deviceWidth } : {}),
                            ...(typeof dimensions.deviceHeight === 'number' && dimensions.deviceHeight > 0 ? { height: dimensions.deviceHeight } : {}),
                        };
                        created.lastFrame = frame;
                        observeMotion(created, consumer.view, frame.timestampMs);
                        for (const subscriber of [...created.consumers]) {
                            if (subscriber.purpose !== 'humanViewer' && control?.isObservationHeld()) continue;
                            try { subscriber.onFrame(frame); } catch (error) { report(subscriber, error); }
                        }
                    } finally {
                        void dispatch({ ...handle, method: 'Page.screencastFrameAck', params: { sessionId } })
                            .catch((error: unknown) => reportCommandFailure(created, consumer.view, handle, error));
                    }
                });
                const unsubscribeFrames = created.unsubscribe;
                const unsubscribeViewport = created.viewportOwner?.subscribe(view => {
                    if (browserViewKey(view) === key) updateEncoding(created, view);
                });
                created.unsubscribe = () => { unsubscribeFrames(); unsubscribeViewport?.(); };
                const initialEncoding = encodingFor(created, consumer.view);
                created.encoding = initialEncoding;
                // Hidden pages otherwise stop painting. Rendering belongs to this shared
                // capture lifetime, so a recording cannot turn it off beneath a live viewer.
                created.started = dispatch({ ...handle, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } })
                    .then(() => dispatch({ ...handle, method: 'Page.startScreencast', params: initialEncoding }))
                    .then(() => true, async (error: unknown) => {
                        created.closed = true;
                        clearMotion(created);
                        created.unsubscribe();
                        try { await dispatch({ ...handle, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: false } }); }
                        catch { /* Preserve the original capture failure for all subscribers. */ }
                        if (captures.get(key) === created) captures.delete(key);
                        for (const subscriber of created.consumers) report(subscriber, error);
                        return false;
                    });
            } else {
                capture.consumers.add(consumer);
                if (consumer.purpose !== 'humanViewer') clearMotion(capture);
                // A static page may never repaint after admission. Restart through the same
                // owner to obtain a fresh frame; cached viewer pixels are not observation evidence.
                updateEncoding(capture, consumer.view, consumer.purpose !== 'humanViewer' && capture.lastFrame !== null);
                // Chromium only emits on repaint. A newly admitted human viewer needs the
                // current picture even while another viewer/recording keeps this capture alive.
                // Observation subscribers still wait for fresh, non-confidential evidence.
                if (consumer.purpose === 'humanViewer' && capture.lastFrame) {
                    try { consumer.onFrame(capture.lastFrame); } catch (error) { report(consumer, error); }
                }
            }
            const current = capture;
            if (!await current.started || current.closed) return null;
            await current.updating;
            if (current.closed) return null;
            if (consumer.purpose !== 'humanViewer' && control?.isObservationHeld()) {
                current.consumers.delete(consumer);
                if (!current.consumers.size) await close(key, current);
                else updateEncoding(current, consumer.view);
                return null;
            }
            let released = false;
            return {
                async stop() {
                    if (released) return;
                    released = true;
                    current.consumers.delete(consumer);
                    if (!current.consumers.size) await close(key, current);
                    else updateEncoding(current, consumer.view);
                },
            };
        },
        async closeView(view) {
            const key = browserViewKey(view);
            const capture = captures.get(key);
            if (!capture) return;
            await retire(key, capture);
        },
        async dispose() {
            disposed = true;
            unsubscribeLifecycle?.();
            await Promise.all([...captures].map(([key, capture]) => retire(key, capture)));
        },
    };
}
