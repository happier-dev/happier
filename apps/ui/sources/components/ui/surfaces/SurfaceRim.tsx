import * as React from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { Theme } from '@/theme';

import { surfaceUsesRim, type SurfaceEdgeRole } from './surfaceEdgeTreatment';

const HAIRLINE = StyleSheet.hairlineWidth || 1;

/** The role's rim recipe in this theme (`theme/raisedEdge.ts`). */
function rimRecipe(theme: Theme, role: SurfaceEdgeRole): string | null {
    const edge = theme.colors.edge;
    if (role === 'floating') return edge.floatingRim;
    if (role === 'composer') return edge.composerRim;
    return null;
}

/** The rim lit from below: a surface flush against the top of the screen (the desktop notch) catches its light there. */
function flipRim(rim: string): string {
    return rim.replace(/inset 0 (-?)(\d+(?:\.\d+)?)px/g, (_match, sign: string, px: string) => `inset 0 ${sign ? '' : '-'}${px}px`);
}

/**
 * The rim of a surface (owner 2026-12-11): light caught inside its own edge, drawn as inset lines over its content,
 * so it follows the surface's corners and stays above a material layer that fills the surface. On dark a top line
 * brighter than the bottom one and a faint inner glow; on light a white top rim over a short recess. The recipes
 * are the theme's (`edge.floatingRim`, `edge.composerRim`); `SURFACE_EDGE_TREATMENT` decides
 * which role carries one in which scheme.
 *
 * It also draws the surface's hairline when `border` names one (on dark as an inset ring the rim's lines light), so a surface whose role uses the rim has no border of
 * its own (`resolveThemeSurfaceBorderStyle({ rim })`). Mount it as the surface's last child; it fills the surface,
 * matches its corner radius and never takes a touch. Where the role's treatment is the flat edge, it renders
 * nothing. One view on every platform React Native renders to (inset box shadows need the new architecture).
 */
export const SurfaceRim = React.memo(function SurfaceRim(props: Readonly<{
    role: SurfaceEdgeRole;
    /** The surface's corner radius, or its per-corner radii (`shape`) when they differ. */
    radius?: number;
    shape?: Readonly<ViewStyle>;
    /**
     * The border role whose hairline the rim draws under its light (the surface's own `border.<role>`), or `null`
     * for the light alone: a tooltip or a held-key badge is too small to box in a full hairline (owner, 2026-11-11).
     */
    border: 'default' | 'surface' | 'modal' | null;
    /** The edge the light stands on; a surface flush against the top of the screen catches it at the bottom. */
    anchor?: 'top-left' | 'bottom-left';
    /** A static preview's theme; defaults to the active one. */
    theme?: Theme;
}>) {
    const { theme: activeTheme } = useUnistyles();
    const theme = props.theme ?? activeTheme;
    if (!surfaceUsesRim(props.role, theme.dark)) return null;
    const rim = rimRecipe(theme, props.role);
    if (!rim && !props.border) return null;
    const lit = rim ? (props.anchor === 'bottom-left' ? flipRim(rim) : rim) : null;
    const borderColor = props.border ? theme.colors.border[props.border] : null;
    // On dark the rim's top and bottom lines would sit just inside a CSS border and read as a second line (owner
    // 2026-12-11). There the hairline is an inset ring listed after the rim, so both paint the same pixel rows and
    // each edge is one line, lit where the rim lights it. Light keeps the border: its white top line reads under it.
    const ringed = theme.dark && lit !== null && borderColor !== null;
    return (
        <View
            pointerEvents="none"
            style={[
                StyleSheet.absoluteFill,
                props.shape ?? { borderRadius: props.radius },
                borderColor && !ringed ? { borderWidth: HAIRLINE, borderColor } : null,
                lit ? { boxShadow: ringed ? `${lit}, inset 0 0 0 ${HAIRLINE}px ${borderColor}` : lit } : null,
            ]}
        />
    );
});
