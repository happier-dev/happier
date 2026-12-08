import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useBundledPluginBrandPresentation } from '@/components/plugins/shared/installedPluginBrandPresentation';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { HappierBrandMark, type HostCatalogMark } from '@/components/ui/media/HappierBrandMark';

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
        // The slot's own size: the mark owner's optical scale is the one place a mark is drawn smaller than its box.
        return <HappierBrandMark brand={brand} externallyLabelled pixelSize={props.size} />;
    }
    return (
        <Icon
            name={props.fallbackGlyph ?? 'terminal'}
            size={props.size}
            color={theme.colors.text.secondary}
        />
    );
}
