import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0, maxWidth: '100%' },
    // A bar that fits itself spans its parent: without a cell of its own it takes the whole row and pushes
    // its neighbours past the page's edge.
    tabs: { flex: 1, minWidth: 0 },
}));

/** The Inbox header's controls on one line: earlier answers, the views, and what comes first. */
export function InboxHeaderControls(props: Readonly<{ before: React.ReactNode; tabs: React.ReactNode; after: React.ReactNode }>): React.ReactElement {
    return <View style={styles.row}>{props.before}<View style={styles.tabs}>{props.tabs}</View>{props.after}</View>;
}
