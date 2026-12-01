import * as React from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import { useUnistyles } from 'react-native-unistyles';

import type { ConnectionHealthPresentation } from './connectionHealthTypes';

const LOGO_SOURCE = require('@/assets/images/logo-black.png');
// The logo's inner shape on its own, so it keeps its look while the outline carries the status colour.
const LOGO_INNER_MASK_SOURCE = require('@/assets/images/logo-inner-mask.png');

/** The status palette for the logo: grey while connecting or unknown, then green, orange or red. */
export function resolveConnectionStatusLogoColor(
    tone: ConnectionHealthPresentation['tone'],
    status: Readonly<{ connected: string; actionRequired: string; error: string; default: string }>,
): string {
    switch (tone) {
        case 'positive':
            return status.connected;
        case 'attention':
            return status.actionRequired;
        case 'danger':
            return status.error;
        case 'neutral':
            return status.default;
    }
}

/** The Happier logo coloured by connection status, for the phone header. */
export const ConnectionStatusLogo = React.memo(function ConnectionStatusLogo(props: Readonly<{
    tone: ConnectionHealthPresentation['tone'];
    size?: number;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const size = props.size ?? 24;
    const color = resolveConnectionStatusLogoColor(props.tone, theme.colors.status);
    const imageStyle = { position: 'absolute' as const, top: 0, left: 0, width: size, height: size };
    return (
        <View testID={props.testID} style={{ width: size, height: size }}>
            <Image source={LOGO_SOURCE} contentFit="contain" tintColor={color} style={imageStyle} />
            <Image
                source={LOGO_INNER_MASK_SOURCE}
                contentFit="contain"
                tintColor={theme.colors.chrome.header.background}
                style={imageStyle}
            />
        </View>
    );
});
