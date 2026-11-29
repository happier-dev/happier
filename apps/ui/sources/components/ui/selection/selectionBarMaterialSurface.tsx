import type { HappierMaterialSurfaceRender } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { renderThemeMaterialSurface } from '@/components/ui/glass/GlassSurface';
import { resolveThemeRaisedEdge } from '@/components/ui/surfaces/themeRaisedEdge';
import { resolveThemeSurfaceBorderStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { surfaceUsesRim } from '@/components/ui/surfaces/surfaceEdgeTreatment';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { readSurfaceStyleProperty } from '@/components/ui/surfaces/surfaceStyle';
import { shadowLevelStyle } from '@/shadowElevation';

/**
 * The one material every selection bar floats on, core's and a plugin's alike (the plugin presentation host hands
 * plugins this same render). The bar floats over its page's content, so it stands on the floating edge menus wear: the
 * floating hairline drawn by the rim, and the menu step of elevation on a frame around the glass (DESIGN.md → Materials).
 */
export const renderSelectionBarMaterialSurface: HappierMaterialSurfaceRender = (input) => <SelectionBarMaterialSurface {...input} />;

function SelectionBarMaterialSurface(input: Parameters<HappierMaterialSurfaceRender>[0]): React.ReactElement {
    const radius = readSurfaceStyleProperty(input.style, 'borderRadius');
    const corner = typeof radius === 'number' ? radius : 0;
    return (
        <View style={[materialStyles.lift, { borderRadius: corner }]}>
            {renderThemeMaterialSurface({
                ...input,
                style: [input.style, materialStyles.edge],
                children: <>{input.children}<SurfaceRim role="floating" radius={corner} border="modal" /></>,
            })}
        </View>
    );
}

const materialStyles = StyleSheet.create((theme) => ({
    lift: { maxWidth: '100%', ...shadowLevelStyle(theme.colors.shadowLevels[2]) },
    edge: resolveThemeSurfaceBorderStyle({
        borderColor: theme.colors.border.modal,
        edge: resolveThemeRaisedEdge(theme, 'modal'),
        rim: surfaceUsesRim('floating', theme.dark),
    }),
}));
