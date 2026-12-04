import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { isMachineGuardOn } from '@/sync/domains/machines/guard/useMachineGuardView';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { t } from '@/text';

/**
 * Guard in one line under Processes' tiles (machine-surfaces-1204 b2): whether it is on, from the machine's synced
 * policy, and the way to its page. Nothing shows until the policy is read.
 */
export const MachineGuardLine = React.memo(function MachineGuardLine(props: Readonly<{
    serverId: string;
    machineId: string;
    onOpenGuard: () => void;
}>) {
    const { theme } = useUnistyles();
    const policy = useMachineResourcesPolicy({ serverId: props.serverId, machineId: props.machineId }).policy?.guard ?? null;
    if (policy === null) return null;
    return (
        <ItemGroup header="none" surface="none">
            <View testID="machine-processes-guard-line" style={styles.line}>
                <Icon name="shield" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text style={styles.text} numberOfLines={1}>{isMachineGuardOn(policy) ? t('machineGuard.lineOn') : t('machineGuard.lineOff')}</Text>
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
