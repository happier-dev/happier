import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';

/** A question without a row of its own keeps the conversation's column, as a tool's row does. */
export function PendingUserActionColumn(props: React.PropsWithChildren) {
    const maxWidth = useLayoutMaxWidthStyle();
    return <View style={[styles.column, maxWidth]}><View style={styles.content}>{props.children}</View></View>;
}

const styles = StyleSheet.create(theme => ({
    column: { width: '100%', minWidth: 0, alignSelf: 'center' },
    content: { marginHorizontal: theme.space.s16 },
}));
