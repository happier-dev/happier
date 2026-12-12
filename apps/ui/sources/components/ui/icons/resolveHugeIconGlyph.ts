import type { IconName, IconWeight } from './Icon';
import {
    BOOT_FILLED_ICON_PATHS,
    HUGE_ICON_REGISTRY,
    type BootFilledIconName,
    type HugeIconName,
} from './iconRegistryHuge.generated';

type HugeIconRegistry = typeof HUGE_ICON_REGISTRY;
type HugeGlyphElement = readonly [string, Readonly<Record<string, string>>];

let lazyPreparedRegistry: HugeIconRegistry | undefined;
const preparedGlyphCache = new Map<HugeIconName, HugeIconRegistry[HugeIconName] | undefined>();

/**
 * Concepts whose mapped HugeIcons drawing needs one fixed adjustment to stay in the family's hairline, applied once
 * when that glyph is first resolved (the remote viewer's keys, DESIGN-REVIEW-GLASS-BAR-1129):
 * - `arrow-line-right` (End, Tab): the free set's →| is a filled outline that reads bold beside |←, so it is the
 *   mapped |← turned left to right, stroke for stroke.
 * - `keyboard`: the set's only keyboard carries a cable that reads as a face at 20 px, so it is the key grid alone,
 *   moved up to the box's centre.
 */
const HUGE_GLYPH_ADJUSTMENTS: Partial<Record<HugeIconName, Readonly<{ transform: string; omitPathsStartingWith?: string }>>> = {
    'arrow-line-right': { transform: 'matrix(-1 0 0 1 24 0)' },
    keyboard: { transform: 'translate(0 -2.5)', omitPathsStartingWith: 'M12 7V5' },
};

/**
 * `HugeiconsIcon` draws path, circle, rect, line and g, and silently drops any other element: every HugeIcons
 * cylinder (database) lost its top `ellipse`. An ellipse becomes the same outline as two arcs, once, when that
 * glyph is first resolved; glyphs without one keep their identity.
 */
function normalizeDrawableGlyph(glyph: ReadonlyArray<HugeGlyphElement>): ReadonlyArray<HugeGlyphElement> {
    return glyph.some(([tag]) => tag === 'ellipse')
        ? glyph.map(([tag, attributes]) => {
            if (tag !== 'ellipse') return [tag, attributes] as const;
            const { cx, cy, rx, ry, ...rest } = attributes;
            const [x, y, width] = [Number(cx) - Number(rx), Number(cy), 2 * Number(rx)];
            return ['path', { ...rest, d: `M${x} ${y}a${rx} ${ry} 0 1 0 ${width} 0a${rx} ${ry} 0 1 0 ${-width} 0` }] as const;
        })
        : glyph;
}

function prepareHugeIconGlyph(name: HugeIconName): HugeIconRegistry[HugeIconName] | undefined {
    const raw = HUGE_ICON_REGISTRY[name] as unknown as ReadonlyArray<HugeGlyphElement> | undefined;
    if (!raw) return undefined;
    const drawable = normalizeDrawableGlyph(raw);
    const adjustment = HUGE_GLYPH_ADJUSTMENTS[name];
    if (!adjustment) return drawable as unknown as HugeIconRegistry[HugeIconName];
    return drawable
        .filter(([, attributes]) => !(adjustment.omitPathsStartingWith && attributes.d?.startsWith(adjustment.omitPathsStartingWith)))
        .map(([tag, attributes]) => [tag, { ...attributes, transform: adjustment.transform }] as const) as unknown as HugeIconRegistry[HugeIconName];
}

function getPreparedHugeIconGlyph(name: HugeIconName): HugeIconRegistry[HugeIconName] | undefined {
    if (preparedGlyphCache.has(name)) {
        return preparedGlyphCache.get(name);
    }
    if (!Object.prototype.hasOwnProperty.call(HUGE_ICON_REGISTRY, name)) {
        return undefined;
    }
    const prepared = prepareHugeIconGlyph(name);
    preparedGlyphCache.set(name, prepared);
    return prepared;
}

function getPreparedHugeIconRegistry(): HugeIconRegistry {
    if (lazyPreparedRegistry) return lazyPreparedRegistry;
    const prepared = {} as Record<string, unknown>;
    for (const name of Object.keys(HUGE_ICON_REGISTRY) as HugeIconName[]) {
        Object.defineProperty(prepared, name, {
            enumerable: true,
            configurable: true,
            get: () => getPreparedHugeIconGlyph(name),
        });
    }
    lazyPreparedRegistry = prepared as HugeIconRegistry;
    return lazyPreparedRegistry;
}

export function preloadHugeIconRegistry(): Promise<HugeIconRegistry> {
    return Promise.resolve(getPreparedHugeIconRegistry());
}

/** HugeIcons is the default family and is synchronously available without a cold-boot chunk waterfall. */
export function useHugeIconRegistry(enabled: boolean): HugeIconRegistry | undefined {
    return enabled ? getPreparedHugeIconRegistry() : undefined;
}

/**
 * Concepts pinned to Phosphor regardless of the selected family.
 *
 * Not a fallback for a missing glyph — these are ones where Phosphor's drawing was judged better on
 * the actual surface. Keep this short: every entry is a second family loaded into the bundle and a
 * glyph that will not match its neighbours' grid.
 */
const PHOSPHOR_PINNED = new Set<IconName>([
    // HugeIcons' star is a thin, wide five-point outline that reads as a rating widget next to the
    // dense favourite rows it sits in; Phosphor's is tighter and more compact.
    'star',
    // The hang-up handset. Every HugeIcons `CallEnd*` carries a second mark (a down arrow or an
    // ×) that reads as "missed call" at 15-18px; Phosphor's plain handset, turned flat by
    // Icon's ICON_ROTATION_DEG, is the universal hang-up glyph.
    'phone-hang-up',
]);

/**
 * The HugeIcons drawing for a concept under the selected family, or undefined when Phosphor draws it.
 * HugeIcons draws outline only. `fill` is a Phosphor capability, so a filled request always goes
 * there regardless of the chosen family — and so does any concept HugeIcons has no glyph for.
 */
export function resolveHugeIconGlyph(name: IconName, weight: IconWeight | undefined, family: string) {
    if (family !== 'hugeicons' || weight === 'fill' || PHOSPHOR_PINNED.has(name)) return undefined;
    return getPreparedHugeIconGlyph(name as HugeIconName);
}

/**
 * Exact Phosphor fill SVG paths (viewBox 0 0 256 256) bundled for boot-critical chrome (active
 * AppRail destinations and the title-strip theme toggle) so they render identically without
 * loading the ~903 kB Phosphor fallback chunk.
 */
export function resolveBootFilledIconPaths(
    name: IconName,
    weight: IconWeight | undefined,
): readonly string[] | undefined {
    if (weight !== 'fill') return undefined;
    return Object.prototype.hasOwnProperty.call(BOOT_FILLED_ICON_PATHS, name)
        ? BOOT_FILLED_ICON_PATHS[name as BootFilledIconName]
        : undefined;
}
