import type { BrowserBridgeTabGroupColorV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { chromeTabGroupColor } from './chromeTabGroupColor';

/** The small square Chrome draws on the group's tab strip; `stale` while Chrome is not connected. */
export function TabGroupSwatch(props: Readonly<{ color?: BrowserBridgeTabGroupColorV1; stale?: boolean; testID?: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    return <View testID={props.testID} style={[styles.swatch, props.stale ? styles.stale : null,
        { backgroundColor: chromeTabGroupColor(props.color, theme.dark) }]} />;
}

const styles = StyleSheet.create(() => ({
    swatch: { width: 10, height: 10, borderRadius: 3, flexShrink: 0 },
    stale: { opacity: 0.55 },
}));
