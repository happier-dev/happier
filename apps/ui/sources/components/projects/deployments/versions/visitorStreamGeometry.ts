/** The visitors run down from one place into the versions below them, as many into each as it gets. */
/** On a phone the lanes stand closer and the way down is shorter. */
const PHONE_LANES_PX = 480;
export const visitorStreamHeightPx = (widthPx: number): number => widthPx > 0 && widthPx < PHONE_LANES_PX ? 64 : 76;
export const versionLaneGapPx = (widthPx: number): number => widthPx > 0 && widthPx < PHONE_LANES_PX ? 8 : 16;
export const VISITOR_DOT_COUNT = 170;

/** Both edges of one lane, above and below, and its part of the visitors. */
export type VisitorStreamLane = Readonly<{ top: readonly [number, number]; bottom: readonly [number, number]; part: number }>;

/** Left edge and width of every lane; a lane with twice the weight is twice as wide. */
export function versionLaneBoxes(count: number, widthPx: number, weights?: readonly number[]): readonly Readonly<{ left: number; width: number }>[] {
    const all = weights?.reduce((sum, weight) => sum + weight, 0) ?? count;
    const gap = versionLaneGapPx(widthPx);
    const room = widthPx - gap * (count - 1);
    let left = 0;
    return Array.from({ length: count }, (_, index) => {
        const width = room * (weights?.[index] ?? 1) / all;
        const box = { left, width };
        left += width + gap;
        return box;
    });
}

export function visitorStreamLanes(shares: readonly number[], widthPx: number, weights?: readonly number[]): readonly VisitorStreamLane[] {
    const count = shares.length;
    const all = shares.reduce((sum, share) => sum + share, 0);
    if (count === 0 || widthPx <= 0 || all <= 0) return [];
    const source = Math.min(widthPx * 0.34, 220);
    const boxes = versionLaneBoxes(count, widthPx, weights);
    let left = widthPx / 2 - source / 2;
    return shares.map((share, index) => {
        const part = share / all;
        const start = left;
        left += part * source;
        const width = Math.min(0.94, part * count * 0.78) * boxes[index]!.width;
        const middle = boxes[index]!.left + boxes[index]!.width / 2;
        return { top: [start, left], bottom: [middle - width / 2, middle + width / 2], part };
    });
}

const ease = (t: number) => t * t * (3 - 2 * t);

/** Where across the lane (0 to 1) and how far down (0 to 1) stands, in pixels from the left. */
export function visitorStreamX(lane: VisitorStreamLane, across: number, down: number): number {
    const top = lane.top[0] + (lane.top[1] - lane.top[0]) * across;
    const bottom = lane.bottom[0] + (lane.bottom[1] - lane.bottom[0]) * across;
    return top + (bottom - top) * ease(down);
}

/** The lane a place between 0 and 1 falls into, by the shares. */
export function visitorStreamLaneAt(lanes: readonly VisitorStreamLane[], place: number): number {
    let sum = 0;
    for (let index = 0; index < lanes.length; index += 1) {
        sum += lanes[index]!.part;
        if (place < sum) return index;
    }
    return Math.max(0, lanes.length - 1);
}

export function visitorStreamDot(index: number): Readonly<{ across: number; down: number; speed: number; radius: number; place: number }> {
    return {
        across: 0.04 + ((index * 0.754877) % 1) * 0.92,
        down: (index * 0.56984) % 1,
        speed: 0.8 + ((index * 0.3247) % 1) * 0.5,
        radius: 0.9 + ((index * 0.4142) % 1) * 0.8,
        place: (index * 0.618034) % 1,
    };
}

export function visitorStreamDotOpacity(down: number): number {
    return Math.min(1, down * 7, (1 - down) * 9) * 0.62;
}
