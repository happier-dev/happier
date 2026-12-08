import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { OrganizationPolicyMachineNotice } from '@/components/organizationPolicy/OrganizationPolicyMachineNotice';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { ManagedMachineNativeObservation, useManagedEnrolledMachine } from '@/components/settings/machines/managed/ManagedMachineSections';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { formatOSPlatform } from '@/utils/sessions/sessionUtils';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { machineIdentifierStyles } from './machineIdentifierStyles';
import { useMachineRemoval } from './useMachineRemoval';

const styles = StyleSheet.create((theme) => ({
    leaveActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    footnote: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        marginTop: theme.space.s10,
        marginHorizontal: theme.space.s2,
    },
}));

function MachineLastSeenItem({ activeAt }: Readonly<{ activeAt: number | null }>) {
    return <Item title={t('machine.lastSeen')}
        detail={activeAt ? formatAsOfTime(activeAt) : t('machine.never')}
        mode="info" showChevron={false} />;
}

/**
 * The machine's identifiers and facts (Details sub-page), then Remove machine: the irreversible action
 * closes the page, with its consequence beneath it.
 */
export const MachineDetailsSection = React.memo(function MachineDetailsSection(props: Readonly<{
    machine: Machine;
    serverId: string;
    lastSeenAtOnOpen?: number | null;
}>) {
    const { machine } = props;
    const machineId = machine.id;
    const metadata = machine.metadata;
    const managed = useManagedEnrolledMachine({ enrolledMachineId: machine.id, serverId: props.serverId });
    const presence = useMachinePresenceSummary(props.serverId, machine.id);
    const startedAt = machine.daemonState?.startedAt;
    const removal = useMachineRemoval({ machine, serverId: props.serverId });

    return (
        <>
            <ItemGroup title={t('machineDetailPage.detailsTitle')}>
                {managed.machine ? <ManagedMachineNativeObservation machine={managed.machine}
                    runningSince={presence.reachability === 'reachable' && typeof startedAt === 'number' ? startedAt : undefined} /> : null}
                <Item
                    title={t('machine.host')}
                    detail={metadata?.host || t('status.unknown')}
                    mode="info"
                    showChevron={false}
                />
                <Item
                    title={t('machine.machineId')}
                    detail={machineId}
                    detailStyle={machineIdentifierStyles.identifier}
                    copy={machineId}
                    mode="info"
                    showChevron={false}
                />
                {metadata?.username && (
                    <Item
                        title={t('machine.username')}
                        detail={metadata.username}
                        mode="info"
                        showChevron={false}
                    />
                )}
                {metadata?.homeDir && (
                    <Item
                        title={t('machine.homeDirectory')}
                        detail={metadata.homeDir}
                        detailStyle={machineIdentifierStyles.identifier}
                        mode="info"
                        showChevron={false}
                    />
                )}
                {metadata?.platform && (
                    <Item
                        title={t('machine.platform')}
                        detail={formatOSPlatform(metadata.platform)}
                        mode="info"
                        showChevron={false}
                    />
                )}
                {metadata?.arch && (
                    <Item
                        title={t('machine.architecture')}
                        detail={metadata.arch}
                        mode="info"
                        showChevron={false}
                    />
                )}
                <MachineLastSeenItem activeAt={props.lastSeenAtOnOpen ?? machine.activeAt} />
                <Item
                    title={t('machine.metadataVersion')}
                    detail={String(machine.metadataVersion)}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>

            <OrganizationPolicyMachineNotice summary={metadata?.organizationPolicySummaryV1}
                lastReported={presence.reachability === 'unreachable'} />

            {removal.offered ? <ItemGroup surface="none" accessibilityLabel={t('machine.actions.removeMachine')}>
                <View style={styles.leaveActions}>
                    <RoundButton
                        testID="machine-detail-remove"
                        size="small"
                        display="destructive"
                        title={t('machine.actions.removeMachine')}
                        titleNumberOfLines="complete"
                        accessibilityHint={removal.consequence}
                        disabled={removal.disabled}
                        loading={removal.loading}
                        onPress={removal.remove}
                    />
                </View>
                <Text testID="machine-detail-remove-footnote" style={styles.footnote}>{removal.consequence}</Text>
            </ItemGroup> : null}
        </>
    );
});
