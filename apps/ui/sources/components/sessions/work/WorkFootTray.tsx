import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { shadowLevelStyle } from '@/shadowElevation';

/** What stands over the foot of Work after something was done there: one floating line, with more under it when asked. */
export function WorkFootTray(props: React.PropsWithChildren<Readonly<{ testID: string; below?: React.ReactNode; onWidth?: (width: number) => void }>>) {
    return (
        <View style={styles.foot}>
            <View testID={props.testID} style={styles.tray} onLayout={props.onWidth && (event => props.onWidth!(event.nativeEvent.layout.width))}>
                <View style={styles.line}>{props.children}</View>
                {props.below}
            </View>
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    foot: { paddingHorizontal: theme.space.s8 },
    tray: {
        width: '100%', maxWidth: 622, alignSelf: 'center',
        marginBottom: theme.space.s8, paddingVertical: theme.space.s10, paddingLeft: theme.space.s14, paddingRight: theme.space.s10,
        borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.floatingFill, ...shadowLevelStyle(theme.colors.shadowLevels[6]),
    },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
}));
