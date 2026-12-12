/**
 * Which edge each surface role stands on, per colour scheme — the one place to choose it.
 *
 * - `flat`: the raised edge (`themeRaisedEdge.ts`): one side of the surface's own hairline lit on dark
 *   and lipped on light, with the role's elevation. Controls, fields, rows and in-flow cards always use it.
 * - `rim`: the rim (`SurfaceRim`, recipes in `theme/raisedEdge.ts`): light caught inside the surface's own edge.
 *   On dark, a top line brighter than the bottom one and a faint inner glow; on light, a white top rim over a short
 *   recess, which replaces the role's bottom finish band (`surfaceRimReplacesFinish`).
 *
 * Material D (user pick, 2026-10-07; DESIGN.md → "Flat edge in flow; the rim only for what floats"): the
 * rim where something floats — popovers, menus, dialogs, sheets, toasts and tooltips — in both schemes.
 * Owner 2026-12-11: the composer takes the white top rim on light (Happier 0.2's composer); the segmented
 * thumb takes the control rim on dark (`resolveThemeControlRimStyle`), and a bordered control lights its border. Everything else in flow keeps the flat edge;
 * the message bubble is a fill only (owner, 2026-11-01).
 */
export type SurfaceEdgeTreatment = 'flat' | 'rim';

export type SurfaceEdgeRole = 'card' | 'floating' | 'composer';

export const SURFACE_EDGE_TREATMENT: Readonly<Record<SurfaceEdgeRole, Readonly<{ dark: SurfaceEdgeTreatment; light: SurfaceEdgeTreatment }>>> = Object.freeze({
    /** Grouped sheets, widget and surface cards, rows: they sit in the page, not above it. */
    card: { dark: 'flat', light: 'flat' },
    /** Popovers, menus, tooltips, dialogs, sheets and toasts. */
    floating: { dark: 'rim', light: 'rim' },
    /** The session composer: dark keeps its even glass line; light carries the white top rim. */
    composer: { dark: 'flat', light: 'rim' },
});

export function surfaceUsesRim(role: SurfaceEdgeRole, dark: boolean): boolean {
    return SURFACE_EDGE_TREATMENT[role][dark ? 'dark' : 'light'] === 'rim';
}

/** On light, a role standing on the white top rim drops its bottom finish band: the rim replaces it (owner 2026-12-11). */
export function surfaceRimReplacesFinish(role: SurfaceEdgeRole, dark: boolean): boolean {
    return !dark && surfaceUsesRim(role, dark);
}
