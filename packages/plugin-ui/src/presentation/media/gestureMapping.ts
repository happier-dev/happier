import type { HappierLiveStreamGestureGeometry, HappierLiveStreamInputGesture, HappierLiveStreamInputSupports,
    HappierLiveStreamInputMode, HappierLiveStreamPoint, HappierLiveStreamViewTransform } from './inputGesture.js';
import { HAPPIER_GESTURE_TIMING } from './inputGesture.js';

type Point = HappierLiveStreamPoint;
type TouchPair = readonly [Point, Point];
type Context = HappierLiveStreamGestureGeometry & Readonly<{
    mode: HappierLiveStreamInputMode;
    localZoom: boolean;
    /** A zoomed-in picture pans under one finger (a viewer who watches and does not drive the source). */
    dragPans?: boolean;
    /**
     * How much of the stage's foot this viewer's own controls cover, floating over the picture. The view rests
     * full-bleed, and the picture's foot may be lifted until it clears them.
     */
    coveredBottom?: number;
    supports: HappierLiveStreamInputSupports;
}>;
type Input = Readonly<{ phase: 'start' | 'move' | 'end' | 'cancel'; point: Point; at: number; mouse?: boolean; touches?: readonly Point[] }>;
type Stroke = {
    start: Point; latest: Point; at: number; latestAt: number; pointerStart: Point; trail: Point[];
    multiStart?: TouchPair; multiLatest?: TouchPair; transformStart: HappierLiveStreamViewTransform;
    intent?: 'pinch' | 'scroll' | 'drag' | 'move' | 'pan';
    held: boolean;
    mouse: boolean;
};

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const center = (pair: TouchPair): Point => ({ x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 });
const angle = (pair: TouchPair) => Math.atan2(pair[1].y - pair[0].y, pair[1].x - pair[0].x);
const pair = (touches?: readonly Point[]): TouchPair | undefined => touches && touches.length >= 2 ? [touches[0], touches[1]] : undefined;
const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));
const WHOLE_PICTURE: HappierLiveStreamViewTransform = Object.freeze({ scale: 1, x: 0, y: 0 });
const sameTransform = (a: HappierLiveStreamViewTransform, b: HappierLiveStreamViewTransform) => a.scale === b.scale && a.x === b.x && a.y === b.y;
/**
 * One axis of a zoomed view. A picture that covers the pane after zooming stays over it, never panned past its own
 * edge into the empty stage around it; a smaller one keeps the pane's own bounds. Where controls cover the pane's
 * far edge (`covered`), the picture's far edge may also rise to meet them, at any scale, so what lies under them can
 * be brought clear.
 */
const boundAxis = (offset: number, scale: number, viewportSize: number, contentStart: number, contentSize: number, covered = 0) => {
    const [low, high] = contentSize * scale >= viewportSize
        ? [viewportSize - (contentStart + contentSize) * scale, -contentStart * scale]
        : [viewportSize * (1 - scale), 0];
    return clamp(offset, Math.min(low, viewportSize - covered - (contentStart + contentSize) * scale), high) || 0;
};
/**
 * Two fingers move this viewer's own view of a locally zoomed picture: a pinch in either mode, and a two-finger drag
 * in direct mode (in trackpad mode it scrolls the source).
 */
const movesLocalView = (intent: Stroke['intent'], context: Context) =>
    context.localZoom && (intent === 'pinch' || intent === 'scroll' && context.mode === 'direct');

/**
 * The view that fills the pane with the picture, from its top-left corner: the picture's shorter side meets the
 * pane and the rest continues past the far edges. A picture that already fills the pane is shown whole, and so is
 * one the fill would draw past its own size in device pixels (`native`: the picture's own size in the same units as
 * the pane; `pixelRatio`: device pixels per pane unit). A page a little shorter than the pane fills it, while a
 * small window that would be blown up many times stays sharp and whole (owner 2026-11-20). A page the whole view
 * already draws at its own width (one laid out for this stage, as after a phone controlled it) stays whole: filling
 * would only crop its side.
 */
export function fillViewTransform(viewport: Readonly<{ width: number; height: number }>, content: HappierLiveStreamGestureGeometry['content'],
    native: Readonly<{ width: number; height: number }>, pixelRatio = 1): HappierLiveStreamViewTransform {
    if (!(content.width > 0 && content.height > 0 && viewport.width > 0 && viewport.height > 0)) return WHOLE_PICTURE;
    if (content.width >= native.width - 0.5) return WHOLE_PICTURE;
    const scale = Math.max(viewport.width / content.width, viewport.height / content.height);
    const nativeScale = native.width * Math.max(1, pixelRatio) / content.width;
    return scale > 1 && scale <= nativeScale ? { scale, x: -content.x * scale || 0, y: -content.y * scale || 0 } : WHOLE_PICTURE;
}

/** One gesture owner for direct device interaction and relative remote-desktop interaction. */
export function createLiveStreamGestureMapper() {
    let stroke: Stroke | undefined;
    let pointer: Point = { x: 0.5, y: 0.5 };
    let transform: HappierLiveStreamViewTransform = WHOLE_PICTURE;
    // Where the view rests and where Reset returns: the whole picture, or the fill a passive phone viewer gets.
    let rest: HappierLiveStreamViewTransform = WHOLE_PICTURE;
    const boundTransform = (next: HappierLiveStreamViewTransform, context: Context) => ({
        scale: next.scale,
        x: boundAxis(next.x, next.scale, context.viewport.width, context.content.x, context.content.width),
        y: boundAxis(next.y, next.scale, context.viewport.height, context.content.y, context.content.height, context.coveredBottom),
    });
    /**
     * A pinch out stops at the whole picture across the pane (the picture drawn at its own size can be smaller
     * than the pane), never below it, and never below where the view rests: a small window resting whole at
     * its own pixels is not blown up to the pane by a pinch out.
     */
    const minimumScale = (context: Context) => {
        const whole = Math.min(context.viewport.width / context.content.width, context.viewport.height / context.content.height);
        return Math.min(rest.scale, Number.isFinite(whole) ? Math.max(1, whole) : 1);
    };
    const normalize = (point: Point, context: Context): Point => ({
        x: (point.x - transform.x) / transform.scale / context.viewport.width,
        y: (point.y - transform.y) / transform.scale / context.viewport.height,
    });
    const pointerPoint = (context: Context): Point => ({
        x: (context.content.x + pointer.x * context.content.width) / context.viewport.width,
        y: (context.content.y + pointer.y * context.content.height) / context.viewport.height,
    });
    const updatePointer = (normalized: Point, context: Context) => {
        pointer = {
            x: clamp((normalized.x * context.viewport.width - context.content.x) / context.content.width, 0, 1),
            y: clamp((normalized.y * context.viewport.height - context.content.y) / context.content.height, 0, 1),
        };
    };
    const result = (actions: HappierLiveStreamInputGesture[] = []) => ({ actions, pointer, transform, trail: stroke?.trail ?? [] });
    return {
        resetZoom() { transform = rest; return result(); },
        /** A view the person has not moved follows its resting view; one they zoomed or panned stays theirs. */
        setRestTransform(next: HappierLiveStreamViewTransform) {
            if (sameTransform(transform, rest)) transform = next;
            rest = next;
            return result();
        },
        /** Hardware hover is absolute in either touch mode. */
        hover(point: Point, context: Context) {
            const normalized = normalize(point, context);
            updatePointer(normalized, context);
            return { ...result(), point: normalized };
        },
        map(input: Input, context: Context) {
            const geometry: HappierLiveStreamGestureGeometry = { viewport: context.viewport, content: context.content, orientation: context.orientation };
            if (input.phase === 'start' && !stroke) {
                const multi = pair(input.touches);
                stroke = { start: input.point, latest: input.point, at: input.at, latestAt: input.at,
                    pointerStart: pointerPoint(context), trail: [], transformStart: transform, held: false, mouse: input.mouse === true,
                    ...(multi ? { multiStart: multi, multiLatest: multi } : {}) };
                return result();
            }
            if (!stroke || (input.mouse !== undefined && input.mouse !== stroke.mouse)) return result();
            const current = stroke;
            const actions: HappierLiveStreamInputGesture[] = [];
            const elapsedMs = Math.max(0, input.at - current.at);
            // Browser timestamps have sub-millisecond precision; wire gesture durations are positive integers.
            const durationMs = Math.max(1, Math.round(elapsedMs));
            const point = pointerPoint(context);
            if (input.phase === 'cancel') {
                if (current.held) actions.push({ kind: 'pointer', phase: 'cancel', point, ...geometry });
                stroke = undefined;
                return result(actions);
            }
            if (current.mouse && context.supports('pointer')) {
                if (input.phase === 'start') return result();
                const normalized = normalize(input.point, context);
                updatePointer(normalized, context);
                const position = pointerPoint(context);
                if (input.phase === 'end') {
                    stroke = undefined;
                    if (current.held) return result([{ kind: 'pointer', phase: 'up', point: position, ...geometry }]);
                    return result(context.supports('tap') ? [{ kind: 'tap', point: normalized, ...geometry }] : []);
                }
                // A plain click takes the existing tap path. A drag starts at the original press.
                if (!current.held && distance(current.start, input.point) >= HAPPIER_GESTURE_TIMING.slopPx) {
                    actions.push({ kind: 'pointer', phase: 'down', point: normalize(current.start, context), ...geometry });
                    current.held = true;
                }
                if (current.held) actions.push({ kind: 'pointer', phase: 'move', point: position, ...geometry });
                return result(actions);
            }
            if (input.phase === 'start' || input.phase === 'move') {
                const multi = pair(input.touches);
                // A second finger can join after the responder was granted to the first.
                if (multi && !current.multiStart) {
                    if (current.held) actions.push({ kind: 'pointer', phase: 'cancel', point, ...geometry });
                    current.held = false;
                    current.trail = [];
                    current.multiStart = multi;
                    current.multiLatest = multi;
                    current.transformStart = transform;
                    current.intent = undefined;
                }
                if (input.phase === 'start') return result(actions);
                if (multi && current.multiStart && current.multiLatest) {
                    const startDistance = distance(...current.multiStart);
                    const endDistance = distance(...multi);
                    const previousCenter = center(current.multiLatest);
                    const latestCenter = center(multi);
                    if (!current.intent && Math.abs(endDistance - startDistance) >= 8) current.intent = 'pinch';
                    if (!current.intent && distance(center(current.multiStart), latestCenter) >= HAPPIER_GESTURE_TIMING.slopPx) current.intent = 'scroll';
                    if (movesLocalView(current.intent, context) && startDistance > 0) {
                        const scale = Math.max(minimumScale(context), current.transformStart.scale * endDistance / startDistance);
                        const anchor = center(current.multiStart);
                        transform = boundTransform({ scale,
                            x: latestCenter.x - (anchor.x - current.transformStart.x) * scale / current.transformStart.scale,
                            y: latestCenter.y - (anchor.y - current.transformStart.y) * scale / current.transformStart.scale }, context);
                    } else if (current.intent === 'scroll' && context.mode === 'trackpad' && context.supports('wheel')) {
                        actions.push({ kind: 'wheel', point, deltaX: previousCenter.x - latestCenter.x,
                            deltaY: previousCenter.y - latestCenter.y, ...geometry });
                    }
                    current.multiLatest = multi;
                } else if (!current.multiStart && context.mode === 'direct' && context.dragPans && current.transformStart.scale > 1) {
                    if (!current.intent && distance(current.start, input.point) >= HAPPIER_GESTURE_TIMING.slopPx) current.intent = 'pan';
                    if (current.intent === 'pan') {
                        transform = boundTransform({ scale: current.transformStart.scale,
                            x: current.transformStart.x + input.point.x - current.start.x,
                            y: current.transformStart.y + input.point.y - current.start.y }, context);
                    }
                } else if (!current.multiStart && context.mode === 'trackpad') {
                    const dx = input.point.x - current.latest.x;
                    const dy = input.point.y - current.latest.y;
                    if (!current.intent && distance(current.start, input.point) >= HAPPIER_GESTURE_TIMING.slopPx) {
                        current.intent = elapsedMs >= HAPPIER_GESTURE_TIMING.longPressMs ? 'drag' : 'move';
                        if (current.intent === 'drag' && context.supports('pointer')) {
                            actions.push({ kind: 'pointer', phase: 'down', point, ...geometry });
                            current.held = true;
                        } else if (current.intent === 'drag') {
                            current.trail.push(current.pointerStart);
                        }
                    }
                    const speed = Math.hypot(dx, dy) / Math.max(1, input.at - current.latestAt);
                    // A continuous gain curve preserves fine movement and accelerates fast strokes.
                    const gain = 0.5 + 2.5 * speed / (1 + speed);
                    pointer = {
                        x: clamp(pointer.x + dx * gain / (context.content.width * transform.scale), 0, 1),
                        y: clamp(pointer.y + dy * gain / (context.content.height * transform.scale), 0, 1),
                    };
                    // The view follows the pointer past the visible pane's edges: zoomed in, or into the covered foot.
                    const covered = context.coveredBottom ?? 0;
                    if (transform.scale > 1 || covered > 0) {
                        const remote = pointerPoint(context);
                        const visible = { x: remote.x * context.viewport.width * transform.scale + transform.x,
                            y: remote.y * context.viewport.height * transform.scale + transform.y };
                        transform = boundTransform({ ...transform,
                            x: transform.x - Math.max(0, visible.x - context.viewport.width) - Math.min(0, visible.x),
                            y: transform.y - Math.max(0, visible.y - (context.viewport.height - covered)) - Math.min(0, visible.y) }, context);
                    }
                    if (dx !== 0 || dy !== 0) {
                        if (current.intent === 'drag' && !current.held) current.trail.push(pointerPoint(context));
                        if (current.held) actions.push({ kind: 'pointer', phase: 'move', point: pointerPoint(context), ...geometry });
                        else if (current.intent !== 'drag' && context.supports('move')) actions.push({ kind: 'move', point: pointerPoint(context), ...geometry });
                    }
                } else if (current.mouse && context.supports('drag')) {
                    const normalized = normalize(input.point, context);
                    updatePointer(normalized, context);
                    if (!current.intent && distance(current.start, input.point) >= HAPPIER_GESTURE_TIMING.slopPx) {
                        current.intent = 'drag';
                        current.trail.push(normalize(current.start, context));
                    }
                    if (current.intent === 'drag') current.trail.push(normalized);
                }
                current.latest = input.point;
                current.latestAt = input.at;
                return result(actions);
            }
            stroke = undefined;
            if (current.held) return result([{ kind: 'pointer', phase: 'up', point, ...geometry }]);
            if (current.multiStart && current.multiLatest) {
                if (movesLocalView(current.intent, context) || current.intent === 'scroll' && context.mode === 'trackpad') return result();
                const startDistance = distance(...current.multiStart);
                const endDistance = distance(...current.multiLatest);
                if (context.supports('pinch') && Math.abs(endDistance - startDistance) >= 8) return result([{
                    kind: 'pinch', center: normalize(center(current.multiLatest), context), startDistance, endDistance,
                    angle: angle(current.multiLatest), durationMs, ...geometry,
                }]);
                if (context.supports('rotate') && Math.abs(angle(current.multiLatest) - angle(current.multiStart)) >= 0.1) return result([{
                    kind: 'rotate', center: normalize(center(current.multiStart), context), radius: startDistance / 2,
                    startAngle: angle(current.multiStart), endAngle: angle(current.multiLatest), durationMs, ...geometry,
                }]);
                if (!current.intent || context.mode === 'trackpad') {
                    const tapPoint = current.intent ? point : normalize(center(current.multiLatest), context);
                    return result(context.supports('tap', 'right') ? [{ kind: 'tap', button: 'right', point: tapPoint, ...geometry }] : []);
                }
            }
            // A one-finger pan moved only this viewer's picture.
            if (current.intent === 'pan') return result();
            if (context.mode === 'trackpad') {
                // Native drivers expose one atomic drag. The client previews its path until release.
                if (current.intent === 'drag') return result(context.supports('drag') ? [{kind: 'drag', from: current.pointerStart, to: point, durationMs, ...geometry}] : []);
                if (current.intent === 'move') return result();
                return result(context.supports('tap') ? [{ kind: 'tap', point, ...geometry }] : []);
            }
            const end = current.mouse ? input.point : current.latest;
            if (current.intent === 'drag' || distance(current.start, end) >= HAPPIER_GESTURE_TIMING.slopPx) {
                const kind = context.supports('swipe') ? 'swipe' : context.supports('drag') ? 'drag' : null;
                if (kind) return result([{ kind, from: normalize(current.start, context), to: normalize(end, context), durationMs, ...geometry }]);
            }
            if (elapsedMs >= HAPPIER_GESTURE_TIMING.longPressMs && context.supports('long_press')) return result([{ kind: 'long_press', point: normalize(current.latest, context), durationMs, ...geometry }]);
            return result(context.supports('tap') ? [{ kind: 'tap', point: normalize(input.point, context), ...geometry }] : []);
        },
    };
}
