import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMachineGuardView } from '@/sync/domains/machines/guard/useMachineGuardView';
import { t } from '@/text';
import { describeMemoryGuardLine, resolveMemoryGuardRowState } from './guardPresentation';
import { describeGuardActivityRow } from './activity/guardActivityPresentation';

/**
 * Processes consumes the same watched execution view as Guard. Saved rules alone cannot prove
 * operational state; the last receipt says what happened, otherwise the memory rule says what would happen.
 */
export const MachineGuardLine = React.memo(function MachineGuardLine(props: Readonly<{
    serverId: string;
    machineId: string;
    onOpenGuard: () => void;
}>) {
    const { theme } = useUnistyles();
    const guard = useMachineGuardView({ serverId: props.serverId, machineId: props.machineId });
    const view = guard.view;
    const latest = view?.recentActivity[0];
    const activity = latest ? describeGuardActivityRow(latest) : null;
    // Guard leads as the subject; the last receipt says what happened, otherwise the memory rule what would happen.
    const line = view ? describeMemoryGuardLine(resolveMemoryGuardRowState(view.policy, view.state, Date.now()), view.policy, t('machine.thisMachineInSentence')) : null;
    const detail = activity ? [activity.title, activity.figure].filter(Boolean).join(' · ') : line?.detail ?? null;
    return (
        <ItemGroup header="none" surface="none">
            <View testID="machine-processes-guard-line" style={styles.line}>
                <Icon name="shield" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text style={styles.text} numberOfLines={2}>
                    {line ? <Text style={styles.lead}>{line.lead}</Text> : null}
                    {line && detail ? ' ' : null}
                    {detail}
                </Text>
                <SectionActionButton testID="machine-processes-guard-open" title={t('machineGuard.tab')} icon="caret-right" onPress={props.onOpenGuard} />
            </View>
        </ItemGroup>
    );
});

const styles = StyleSheet.create((theme) => ({
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    text: {
        ...Typography.variant('body'),
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
    lead: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
}));
