import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useHomeSignIn } from '@/components/settings/server/navigation/useHomeSignIn';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { describeConfidentialEntryBlock, type ConfidentialEntryBlock } from './confidentialSecretApprovalModel';

/** Why the secret can't be entered here, and that nothing reached the agent. The tray speaks in lines, the page in rows. */
export function ConfidentialEntryNotice(props: Readonly<{ block: ConfidentialEntryBlock; presentation: 'tray' | 'row';
    serverId: string | null; machineId: string | null }>) {
    const { theme } = useUnistyles();
    const machineName = useServerScopedMachineLabel(props.serverId, props.machineId);
    const reason = describeConfidentialEntryBlock(props.block, machineName);
    if (props.presentation === 'row') {
        return <Item testID="approvals.secret-unavailable" title={t('approvals.confidential.unavailable')} subtitle={reason}
            titleLines={0} subtitleLines={0} mode="info" showChevron={false} />;
    }
    return <View style={styles.row} testID="approvals.secret-unavailable" accessibilityLiveRegion="polite">
        <Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.danger.foreground} />
        <View style={styles.words}>
            <Text variant="meta" emphasis="medium" style={styles.title}>{t('approvals.confidential.unavailable')}</Text>
            <Text variant="meta" style={styles.reason}>{reason}</Text>
        </View>
    </View>;
}

/** A signed-out Home is repaired by signing in, not by retrying: the Home's own recovery page, then back here. */
export function useConfidentialHomeSignIn(serverId: string | null) {
    const signIn = useHomeSignIn();
    return React.useMemo(() => serverId ? {
        testID: 'approvals.secret-sign-in', label: t('connect.restoreAccount'),
        onPress: () => signIn(serverId),
    } : undefined, [serverId, signIn]);
}

const styles = StyleSheet.create((theme) => ({
    // Nothing was sent: one quiet line and its reason, only the glyph in the trouble hue.
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
    words: { flexShrink: 1, gap: theme.space.s2 },
    title: { color: theme.colors.text.primary },
    reason: { color: theme.colors.text.secondary },
}));
