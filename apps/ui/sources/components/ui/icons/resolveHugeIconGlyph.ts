import type { IconName, IconWeight } from './Icon';
import * as React from 'react';
import type { HugeIconName } from './iconRegistryHuge.generated';

type HugeIconRegistry = typeof import('./iconRegistryHuge.generated').HUGE_ICON_REGISTRY;
let registry: HugeIconRegistry | undefined;
let pending: Promise<HugeIconRegistry> | undefined;
const listeners = new Set<() => void>();

export function preloadHugeIconRegistry(): Promise<HugeIconRegistry> {
    if (registry) return Promise.resolve(registry);
    return pending ??= import('./iconRegistryHuge.generated').then(({ HUGE_ICON_REGISTRY }) => {
        registry = withAdjustedGlyphs(withDrawableElements(HUGE_ICON_REGISTRY));
        for (const listener of listeners) listener();
        return registry;
    }).catch((error: unknown) => {
        pending = undefined;
        console.warn('[Icon] Unable to load HugeIcons registry', error);
        throw error;
    });
}

type HugeGlyphElement = readonly [string, Readonly<Record<string, string>>];

/**
 * `HugeiconsIcon` draws path, circle, rect, line and g, and silently drops any other element: every HugeIcons
 * cylinder (database) lost its top `ellipse`. An ellipse becomes the same outline as two arcs, once, when the
 * registry loads; glyphs without one keep their identity.
 */
function withDrawableElements(source: HugeIconRegistry): HugeIconRegistry {
    const drawable: Record<string, unknown> = {};
    for (const [name, glyph] of Object.entries(source) as Array<[string, ReadonlyArray<HugeGlyphElement>]>) {
        drawable[name] = glyph.some(([tag]) => tag === 'ellipse') ? glyph.map(([tag, attributes]) => {
            if (tag !== 'ellipse') return [tag, attributes] as const;
            const { cx, cy, rx, ry, ...rest } = attributes;
            const [x, y, width] = [Number(cx) - Number(rx), Number(cy), 2 * Number(rx)];
            return ['path', { ...rest, d: `M${x} ${y}a${rx} ${ry} 0 1 0 ${width} 0a${rx} ${ry} 0 1 0 ${-width} 0` }] as const;
        }) : glyph;
    }
    return drawable as HugeIconRegistry;
}

/**
 * Concepts whose mapped HugeIcons drawing needs one fixed adjustment to stay in the family's hairline, applied once
 * when the registry loads (the remote viewer's keys, DESIGN-REVIEW-GLASS-BAR-1129):
 * - `arrow-line-right` (End, Tab): the free set's →| is a filled outline that reads bold beside |←, so it is the
 *   mapped |← turned left to right, stroke for stroke.
 * - `keyboard`: the set's only keyboard carries a cable that reads as a face at 20 px, so it is the key grid alone,
 *   moved up to the box's centre.
 */
const HUGE_GLYPH_ADJUSTMENTS: Partial<Record<HugeIconName, Readonly<{ transform: string; omitPathsStartingWith?: string }>>> = {
    'arrow-line-right': { transform: 'matrix(-1 0 0 1 24 0)' },
    keyboard: { transform: 'translate(0 -2.5)', omitPathsStartingWith: 'M12 7V5' },
};

function withAdjustedGlyphs(source: HugeIconRegistry): HugeIconRegistry {
    const adjusted: Record<string, unknown> = { ...source };
    for (const [name, adjustment] of Object.entries(HUGE_GLYPH_ADJUSTMENTS)) {
        const glyph = source[name as HugeIconName] as unknown as ReadonlyArray<HugeGlyphElement> | undefined;
        if (!glyph || !adjustment) continue;
        adjusted[name] = glyph
            .filter(([, attributes]) => !(adjustment.omitPathsStartingWith && attributes.d?.startsWith(adjustment.omitPathsStartingWith)))
            .map(([tag, attributes]) => [tag, { ...attributes, transform: adjustment.transform }] as const);
    }
    return adjusted as HugeIconRegistry;
}

const readRegistry = () => registry;
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** Icon and CSS-mask consumers share the same demand, readiness and retry owner. */
export function useHugeIconRegistry(enabled: boolean) {
    const loaded = React.useSyncExternalStore(subscribe, readRegistry, readRegistry);
    React.useEffect(() => {
        if (enabled && !loaded) void preloadHugeIconRegistry().catch(() => { /* The loader reports the failure. */ });
    }, [enabled, loaded]);
    return loaded;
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
    return registry?.[name as HugeIconName];
}
