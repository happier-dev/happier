import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_FRESHNESS_LINE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';

const stylesheet = StyleSheet.create(theme => ({
    destination: {
        ...HAPPIER_FRESHNESS_LINE_METRICS.text,
        color: theme.colors.text.secondary,
        writingDirection: 'ltr',
    },
}));

export function BrowserHoveredLinkText(props: Readonly<{ destination: string; testID?: string }>): React.ReactElement {
    return <Text testID={props.testID} style={stylesheet.destination} numberOfLines={1} ellipsizeMode="tail">
        {props.destination}
    </Text>;
}
