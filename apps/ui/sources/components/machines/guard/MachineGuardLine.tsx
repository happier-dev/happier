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
import { describeMemoryGuardRow, resolveMemoryGuardRowState } from './guardPresentation';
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
    if (!view) return null;
    const latest = view.recentActivity[0];
    const activity = latest ? describeGuardActivityRow(latest) : null;
    const detail = activity
        ? [activity.title, activity.figure].filter(Boolean).join(' · ')
        : describeMemoryGuardRow(resolveMemoryGuardRowState(view.policy, view.state, Date.now()), view.policy, t('machine.thisMachineInSentence'));
    return (
        <ItemGroup header="none" surface="none">
            <View testID="machine-processes-guard-line" style={styles.line}>
                <Icon name="shield" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text style={styles.text} numberOfLines={1}>{detail}</Text>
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
        ...Typography.variant('body', 'semiBold'),
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
}));
