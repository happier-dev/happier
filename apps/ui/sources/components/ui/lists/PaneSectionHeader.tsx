import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * A pane section's heading drawn above rows that are not an `ItemGroup`'s own (a discussions list, the Follow rows):
 * the pane's one section heading, the side-pane inspector section's (`ItemGroup` title with its count, and the
 * section's one control at the title line's end), so every section of a pane reads alike (owner 2026-12-01).
 */
export function PaneSectionHeader(props: Readonly<{
    title: string;
    count?: number;
    action?: React.ReactNode;
    testID?: string;
}>) {
    return (
        <SidePaneInspectorSections>
            <ItemGroup
                testID={props.testID}
                title={props.title}
                titleAccessory={props.count !== undefined && props.count > 0 ? <Text style={styles.count}>{props.count}</Text> : undefined}
                action={props.action ?? undefined}
                actionLayout="trailing"
            >
                {/* Heading only: the rows under it are the caller's own, so the section draws no sheet. */}
                {null}
            </ItemGroup>
        </SidePaneInspectorSections>
    );
}

const styles = StyleSheet.create((theme) => ({
    count: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
