import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useBundledPluginBrandPresentation } from '@/components/plugins/shared/installedPluginBrandPresentation';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { HappierBrandMark, type HostCatalogMark } from '@/components/ui/media/HappierBrandMark';

// Matches `ManagedProvisionerBrandArt` in `useManagedProvisionerPresentation.tsx`:
// full-bleed brand art drawn at the 20/24 glyph ink extent inside the slot.
const GLYPH_INK_RATIO = 20 / 24;

function withArt(brand: HostCatalogMark | null): HostCatalogMark | null {
    return brand && (brand.bytes || brand.light || brand.dark) ? brand : null;
}

/**
 * Leaf provider brand mark mounted only when a non-SSH remote workspace outcome or Where row is rendered.
 * Keeps ordinary New Session screens free of provisioner and availability subscriptions.
 */
export function RemoteWorkspaceProviderMark(props: Readonly<{
    pluginId: string;
    size: number;
    fallbackGlyph?: IconName;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const brand = withArt(useBundledPluginBrandPresentation(props.pluginId));
    if (brand) {
        return (
            <View style={{ width: props.size, height: props.size, alignItems: 'center', justifyContent: 'center' }}>
                <HappierBrandMark
                    brand={brand}
                    externallyLabelled
                    pixelSize={Math.round(props.size * GLYPH_INK_RATIO)}
                />
            </View>
        );
    }
    return (
        <Icon
            name={props.fallbackGlyph ?? 'terminal'}
            size={props.size}
            color={theme.colors.text.secondary}
        />
    );
}
