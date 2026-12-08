export type FrameRect = Readonly<{ x: number; y: number; width: number; height: number }>;
export type FloatingFrameMode = 'floating' | 'expanded' | 'docked' | 'closed';
export type FloatingFrameGeometry = Readonly<{ rect: FrameRect; fits: boolean }>;
export type FloatingFrameCorner = 'tl' | 'tr' | 'bl' | 'br';

export function resolveFloatingFrameAspectRatio(aspectRatio: number): number {
    'worklet';
    return aspectRatio > 0 && Number.isFinite(aspectRatio) ? aspectRatio : 16 / 10;
}

export function resolveFloatingFrameCorner(
    point: Readonly<{ x: number; y: number }>,
    availableRect: FrameRect,
): FloatingFrameCorner {
    'worklet';
    const left = point.x < availableRect.x + availableRect.width / 2;
    const top = point.y < availableRect.y + availableRect.height / 2;
    return top ? (left ? 'tl' : 'tr') : left ? 'bl' : 'br';
}

export function resolveFloatingFrameCornerRect(
    corner: FloatingFrameCorner,
    size: Readonly<{ width: number; height: number }>,
    availableRect: FrameRect,
): FrameRect {
    'worklet';
    return {
        x: corner === 'tl' || corner === 'bl' ? availableRect.x : availableRect.x + availableRect.width - size.width,
        y: corner === 'tl' || corner === 'tr' ? availableRect.y : availableRect.y + availableRect.height - size.height,
        width: size.width,
        height: size.height,
    };
}

function clamp(value: number, minimum: number, maximum: number): number {
    'worklet';
    return Math.min(maximum, Math.max(minimum, value));
}

/**
 * Move or resize a freeform window in its container's coordinate space. During a gesture, pass the
 * painted starting rect and the pointer's total translation. The caller measures the header and
 * the layout's minimum size. Only the header is kept in view so the body can extend past the edge, and the height is
 * capped at the available height so a window moved to the top always shows its bottom edge.
 */
export function resolveFloatingWindowRect(input: Readonly<{
    rect: FrameRect;
    availableRect: FrameRect;
    minWidth: number;
    minHeight: number;
    headerHeight: number;
    gesture?: Readonly<{ kind: 'move' | 'resize'; deltaX: number; deltaY: number }>;
}>): FrameRect {
    const { rect, availableRect: bounds, gesture } = input;
    const move = gesture?.kind === 'move' ? gesture : undefined;
    const resize = gesture?.kind === 'resize' ? gesture : undefined;
    const width = Math.max(input.minWidth, rect.width + (resize?.deltaX ?? 0));
    // Never taller than the space it floats in: with the header moved to the top, the bottom resize control is on
    // screen. A space shorter than the layout floor wins over the floor for the same reason.
    const height = Math.min(Math.max(0, bounds.height), Math.max(input.minHeight, rect.height + (resize?.deltaY ?? 0)));
    const rightAlignedX = bounds.x + bounds.width - width;

    // An oversized header can slide between its two edges so both ends remain reachable.
    return {
        x: clamp(
            rect.x + (move?.deltaX ?? 0),
            Math.min(bounds.x, rightAlignedX),
            Math.max(bounds.x, rightAlignedX),
        ),
        y: clamp(rect.y + (move?.deltaY ?? 0), bounds.y, bounds.y + Math.max(0, bounds.height - input.headerHeight)),
        width,
        height,
    };
}

export function frameRectsOverlap(a: FrameRect, b: FrameRect): boolean {
    'worklet';
    return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
        && a.x < b.x + b.width && a.x + a.width > b.x
        && a.y < b.y + b.height && a.y + a.height > b.y;
}

/**
 * Nearest usable placement in measured host space. Obstacle edges enumerate every free pocket;
 * no corner preference, fixed size or obstacle registry belongs to the neutral frame.
 * `fits` is false only for a frame with no usable size (no room, or no body height); a host that
 * wants no obstacle avoidance passes none and always receives the clamped rectangle.
 *
 * `aspectRatio` is the body's own width ÷ height; `chromeHeight` is the frame's fixed vertical
 * space around the body (its controls band, gaps and footer), so shrinking keeps the picture's
 * shape instead of squeezing one axis. `minWidth` is the host's measured usable minimum (its
 * controls must fit across): the frame grows to it before fitting available space, and available
 * space narrower than it shrinks the frame to fit.
 */
export function resolveFloatingFrameRect(input: Readonly<{
    rect: FrameRect;
    availableRect: FrameRect;
    avoidRects?: readonly FrameRect[];
    aspectRatio?: number;
    chromeHeight?: number;
    minWidth?: number;
    /** Projected top-left from the shared release owner; supplied only when settling a throw. */
    projectedPoint?: Readonly<{ x: number; y: number }>;
}>): FloatingFrameGeometry {
    'worklet';
    const available = input.availableRect;
    const availableWidth = Math.max(0, available.width);
    const availableHeight = Math.max(0, available.height);
    const chrome = Math.max(0, input.chromeHeight ?? 0);
    let width = Math.min(Math.max(0, input.rect.width, input.minWidth ?? 0), availableWidth);
    let height = Math.min(Math.max(0, input.rect.height), availableHeight);
    if (input.aspectRatio && input.aspectRatio > 0) {
        width = Math.max(0, Math.min(width, (availableHeight - chrome) * input.aspectRatio));
        height = chrome + width / input.aspectRatio;
    }
    const maxX = available.x + availableWidth - width;
    const maxY = available.y + availableHeight - height;
    const desired = input.projectedPoint ?? input.rect;
    const rect = {
        x: clamp(desired.x, available.x, maxX),
        y: clamp(desired.y, available.y, maxY),
        width, height,
    };
    if (width <= 0 || height - chrome <= 0) return { rect, fits: false };
    const obstacles = input.avoidRects ?? [];
    if (!obstacles.some((obstacle) => frameRectsOverlap(rect, obstacle))) return { rect, fits: true };

    const xs = [rect.x, available.x, maxX];
    const ys = [rect.y, available.y, maxY];
    for (const obstacle of obstacles) {
        xs.push(clamp(obstacle.x - width, available.x, maxX), clamp(obstacle.x + obstacle.width, available.x, maxX));
        ys.push(clamp(obstacle.y - height, available.y, maxY), clamp(obstacle.y + obstacle.height, available.y, maxY));
    }
    // Sorting makes equally near placements independent of the shell's obstacle projection order.
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    let closest: FrameRect | null = null;
    let closestDistance = Infinity;
    for (const x of xs) {
        for (const y of ys) {
            const candidate = { x, y, width, height };
            if (obstacles.some((obstacle) => frameRectsOverlap(candidate, obstacle))) continue;
            const distance = (x - rect.x) ** 2 + (y - rect.y) ** 2;
            if (distance < closestDistance) {
                closest = candidate;
                closestDistance = distance;
            }
        }
    }
    return closest ? { rect: closest, fits: true } : { rect, fits: false };
}

/** Leading-bottom grip resize; the opposite edge stays anchored and the body keeps its aspect. */
export function resolveFloatingFrameResizeRect(input: Readonly<{
    rect: FrameRect;
    availableRect: FrameRect;
    translationX: number;
    aspectRatio: number;
    chromeHeight: number;
    minWidth: number;
}>): FrameRect {
    'worklet';
    const right = input.rect.x + input.rect.width;
    const aspect = resolveFloatingFrameAspectRatio(input.aspectRatio);
    const width = Math.max(input.minWidth, Math.min(right - input.availableRect.x, input.rect.width - input.translationX));
    const fitted = resolveFloatingFrameRect({
        rect: { x: right - width, y: input.rect.y, width, height: input.chromeHeight + width / aspect },
        availableRect: input.availableRect, aspectRatio: aspect, chromeHeight: input.chromeHeight,
    }).rect;
    // Height fitting may shrink the body; preserve the grip's opposite edge after that fit too.
    return { ...fitted, x: clamp(right - fitted.width, input.availableRect.x,
        input.availableRect.x + input.availableRect.width - fitted.width) };
}
