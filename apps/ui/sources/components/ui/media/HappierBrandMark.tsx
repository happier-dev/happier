import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { HappierImageSize } from '@happier-dev/plugin-ui/presentation';

// Private same-realm binding: URI-bearing inputs never enter package exports.
import { HappierBrandMarkInternal, type HostCatalogMark } from '../../../../../../packages/plugin-ui/src/presentation/content/Image';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SafeExpoImage } from './SafeExpoImage';

export type { HostCatalogMark };

type BrandMarkImageProps = React.ComponentProps<NonNullable<React.ComponentProps<typeof HappierBrandMarkInternal>['imageHost']>>;

/**
 * An untinted mark that already is a data address has nothing to fetch, cache or fade in: on the web the browser's own
 * image draws it. Lists show one per row, so the shared image's wrappers would be paid on every row that scrolls in.
 */
function BrandMarkImage(props: BrandMarkImageProps): React.ReactElement {
    const { source, style } = props;
    const address = Platform.OS === 'web' && props.tintColor === undefined && typeof source === 'object' && !Array.isArray(source)
        && 'uri' in source && source.uri?.startsWith('data:') ? source.uri : null;
    return address === null ? <SafeExpoImage {...props} />
        // A picture is dragged by itself; this one belongs to the row or card it marks, so a drag on it moves that.
        : <img src={address} alt={props.accessibilityLabel ?? ''} draggable={false} data-testid={props.testID} onError={props.onError}
            style={{ display: 'block', width: style.width, height: style.height, objectFit: 'contain' }} />;
}

/** Host theme/platform binding to the one identity drawing and fallback owner. */
export function HappierBrandMark(props: Readonly<{
    brand: HostCatalogMark;
    size?: HappierImageSize;
    pixelSize?: number;
    showName?: boolean;
    externallyLabelled?: boolean;
    /** A surface that does not follow the app's theme (a night card in a light app): the mark is drawn for it instead. */
    ground?: Readonly<{ dark: boolean; ink: string }>;
    /** The ink of the name beside it, for the letter that stands in for a missing logo. */
    letterInk?: string;
    testID?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const presentationTheme = usePluginUiTheme(theme);
    const ink = props.ground ? { text: props.ground.ink, secondaryText: props.ground.ink }
        : props.letterInk ? { secondaryText: props.letterInk } : null;
    return <HappierBrandMarkInternal
        displayName={props.brand.displayName}
        bytes={props.brand.bytes}
        source={(props.ground?.dark ?? theme.dark) ? props.brand.dark ?? props.brand.light : props.brand.light}
        imageHost={BrandMarkImage}
        monochrome={props.brand.monochrome}
        opticalScale={props.brand.opticalScale}
        resolving={props.brand.resolving}
        size={props.size ?? (props.pixelSize === undefined ? 'medium' : 'small')}
        pixelSize={props.pixelSize}
        theme={ink ? { ...presentationTheme, colors: { ...presentationTheme.colors, ...ink } } : presentationTheme}
        showName={props.showName}
        externallyLabelled={props.externallyLabelled}
        testID={props.testID}
    />;
}
