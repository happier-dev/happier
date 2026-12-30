import type { HappierMaterialSurfaceRender } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { renderModalRimMaterialSurface } from '@/components/ui/glass/GlassSurface';
import { resolveThemeRaisedEdge } from '@/components/ui/surfaces/themeRaisedEdge';
import { resolveThemeSurfaceBorderStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { surfaceUsesRim } from '@/components/ui/surfaces/surfaceEdgeTreatment';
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
        <View style={[materialStyles.frame, input.lifted ? null : materialStyles.lift, { borderRadius: corner }]}>
            {renderModalRimMaterialSurface({ ...input, style: [input.style, materialStyles.edge] })}
        </View>
    );
}

const materialStyles = StyleSheet.create((theme) => ({
    frame: { maxWidth: '100%' },
    lift: shadowLevelStyle(theme.colors.shadowLevels[2]),
    edge: resolveThemeSurfaceBorderStyle({
        borderColor: theme.colors.border.modal,
        edge: resolveThemeRaisedEdge(theme, 'modal'),
        rim: surfaceUsesRim('floating', theme.dark),
    }),
}));
