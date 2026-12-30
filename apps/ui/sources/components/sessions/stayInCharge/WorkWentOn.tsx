import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

export type WorkWentOnRow = Readonly<{
    key: string;
    title: string;
    agentId: string | null;
    /** What it does now, or why the change was refused. */
    line: string;
    changed: 'pending' | 'done' | 'refused';
    /** Only work that was really seen after the change is `seen`; `not_seen` ran into a limit again, `stopped` ended otherwise. */
    wentOn: 'pending' | 'seen' | 'not_seen' | 'stopped';
}>;

/** Two moments for each helper, never one: what was changed, then that its work was really seen going on. */
export const WorkWentOn = React.memo(function WorkWentOn({ rows, changedLabel, wentOnLabel, testID }: Readonly<{
    rows: readonly WorkWentOnRow[];
    changedLabel: string;
    wentOnLabel: string;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const check = <Icon name="check" size={11} color={theme.colors.surface.base} />;
    return <View testID={testID}>
        <View style={styles.row}>
            <View style={styles.who} />
            <View style={styles.moments}>
                <Text style={styles.head}>{changedLabel}</Text>
                <Text style={styles.head}>{wentOnLabel}</Text>
            </View>
        </View>
        {rows.map(row => <View key={row.key} testID={`${testID}:${row.key}`} accessible style={styles.row}
            accessibilityLabel={[row.title, row.line, row.changed === 'done' ? changedLabel : null, row.wentOn === 'seen' ? wentOnLabel : null].filter(Boolean).join(', ')}>
            <View style={styles.who}>
                <AgentIcon agentId={row.agentId} size={16} />
                <View style={styles.words}>
                    <Text numberOfLines={1} style={styles.title}>{row.title}</Text>
                    <Text numberOfLines={2} style={styles.line}>{row.line}</Text>
                </View>
            </View>
            <View style={styles.moments}>
                <View style={styles.slot}><View style={[styles.dot, row.changed === 'done' ? styles.dotDone : styles.dotOpen]}>
                    {row.changed === 'done' ? check : row.changed === 'pending' ? <ActivitySpinner size={14} /> : null}
                </View></View>
                <View style={[styles.link, row.wentOn === 'seen' ? styles.linkDone : null]} />
                <View style={styles.slot}><View style={[styles.dot, row.wentOn === 'seen' ? styles.dotDone : styles.dotOpen]}>
                    {row.wentOn === 'seen' ? check : row.wentOn === 'pending' && row.changed === 'done' ? <ActivitySpinner size={14} /> : null}
                </View></View>
            </View>
        </View>)}
    </View>;
});

const MOMENTS = 208;

const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingVertical: theme.space.s4 },
    who: { flex: 1, minWidth: 0, maxWidth: 300, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    words: { flex: 1, minWidth: 0 },
    title: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.primary },
    line: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    moments: { width: { xs: 148, md: MOMENTS }, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    head: { ...Typography.variant('micro'), color: theme.colors.text.secondary, flex: 1, textAlign: 'center' },
    slot: { flex: 1, alignItems: 'center' },
    dot: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
    dotDone: { backgroundColor: theme.colors.text.primary },
    dotOpen: { borderWidth: 1.5, borderColor: theme.colors.border.default },
    // The line runs from one dot to the other, across both slots.
    link: { position: 'absolute', left: '25%', right: '25%', marginHorizontal: 14, height: 2, borderRadius: 1, backgroundColor: theme.colors.border.default },
    linkDone: { backgroundColor: theme.colors.text.primary },
}));
