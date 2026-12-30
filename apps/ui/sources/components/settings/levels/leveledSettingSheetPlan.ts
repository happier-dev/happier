/**
 * Where one sheet lies. `top` is the height it slides out from; `covered` is how much of its left side lies under the
 * sheet before it; a crowded one keeps only its mark and its number.
 */
export type LeveledSettingSheetPlacement = Readonly<{
    kind: 'front' | 'behind' | 'apart';
    x: number; y: number; top: number; width: number; height: number; rotate: number; covered: number;
    crowded: 'short' | 'number' | null;
}>;

/** Each sheet behind the front one starts this far under the one before it. */
const TUCK = 20;
const WIDE = { front: 240, height: 150, behind: 164, behindHeight: 112, apartHeight: 104, top: 38, step: 140, apartOne: 190 };
const COMPACT = { front: 196, height: 134, behind: 124, behindHeight: 100, apartHeight: 94, top: 34, step: 104, apartOne: 176 };
const NARROW = { height: 116, row: 54, top: 104, step: 42 };
const COMPACT_BELOW = 500;
/** Narrower than this the sheets lie under one another at full width: a phone. */
const NARROW_BELOW = 400;
const APART_SEVERAL = 122;
const LEAST_STEP = 50;
const LEAST_BEHIND = 96;

/**
 * Lays out the sheets in the width there is: the front one whole, the nearest one it beats whole, and of the others at
 * least whose it is and the number. The ones that cancel each other out stand apart, slightly turned.
 */
export function planLeveledSettingSheets(input: Readonly<{ width: number; behind: number; apart: number }>): Readonly<{
    size: 'wide' | 'compact' | 'narrow'; height: number; sheets: readonly LeveledSettingSheetPlacement[];
}> {
    const { width, behind, apart } = input;
    const others = behind + apart;
    const compact = width < COMPACT_BELOW;
    // Beside one another the sheets behind keep their least width; where the ones apart don't fit too, all lie under one another.
    const least = COMPACT.front + (behind > 0 ? LEAST_BEHIND - TUCK + (behind - 1) * LEAST_STEP : 0) + apart * APART_SEVERAL;
    if (width < NARROW_BELOW || compact && least > width) return {
        size: 'narrow',
        height: others === 0 ? NARROW.height : NARROW.height + others * NARROW.step + 8,
        sheets: Array.from({ length: others + 1 }, (_, index): LeveledSettingSheetPlacement => ({
            kind: index === 0 ? 'front' : index <= behind ? 'behind' : 'apart',
            x: 0, y: index === 0 ? 0 : NARROW.top + (index - 1) * NARROW.step, top: 0,
            width, height: index === 0 ? NARROW.height : NARROW.row, rotate: 0, covered: 0, crowded: null,
        })),
    };
    const size = compact ? COMPACT : WIDE;
    const apartWidth = apart === 1 ? size.apartOne : APART_SEVERAL;
    const gap = apart === 1 ? 14 : 10;
    const room = width - size.front + TUCK - apart * (apartWidth + gap);
    let behindWidth = size.behind;
    let step = behind > 1 ? Math.min(size.step, (room - behindWidth) / (behind - 1)) : 0;
    if (behind > 1 && step < LEAST_STEP) {
        step = LEAST_STEP;
        behindWidth = Math.max(LEAST_BEHIND, room - LEAST_STEP * (behind - 1));
    }
    const first = size.front - TUCK;
    const end = behind > 0 ? first + (behind - 1) * step + behindWidth : size.front;
    return {
        size: compact ? 'compact' : 'wide', height: size.height,
        sheets: Array.from({ length: others + 1 }, (_, index): LeveledSettingSheetPlacement => {
            if (index === 0) return { kind: 'front', x: 0, y: 0, top: 0, width: size.front, height: size.height, rotate: 0, covered: 0, crowded: null };
            const aside = index - 1 - behind;
            if (aside >= 0) return {
                kind: 'apart', x: end + gap + aside * (apartWidth + gap), y: size.top, top: size.top,
                width: apartWidth, height: size.apartHeight, rotate: aside === 0 ? 2.5 : -2, covered: 0, crowded: null,
            };
            return {
                kind: 'behind', x: first + (index - 1) * step, y: size.top, top: size.top, width: behindWidth, height: size.behindHeight, rotate: 0,
                covered: index === 1 ? TUCK : behindWidth - step,
                crowded: index > 1 && step < 84 ? step < 64 ? 'number' : 'short' : null,
            };
        }),
    };
}
