import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import type { InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { useSessionListRowSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

import { InboxRelativeTime } from '../InboxRelativeTime';
import { InboxWorkRow } from '../InboxWorkRow';
import { readInboxSessionTitle } from '../sessionAttention/inboxSessionPrivacy';

type MachineCause = Extract<InboxSharedCause, { kind: 'machine' }>;
type Affected = MachineCause['affected'][number];

const STANDINGS = {
    waiting: 'waiting', resumed: 'resumed', stopped: 'stopped', needs_you: 'needsYou', unknown: 'noUpdate',
} as const satisfies Record<Affected['standing'], string>;

/**
 * One computer that holds up several workers: one row, one way to repair it, and each worker with what it does now.
 * That the computer is back is said of the computer; that work goes on is said of a worker, and only once it shows.
 */
export function InboxMachineCauseRow(props: Readonly<{
    cause: MachineCause;
    /** The wide page's columns; a phone and the rail popover let the title have the row. */
    wide: boolean;
    showDivider?: boolean;
    navigate: (route: string) => void;
    onOpenItem: (focus: InboxItemFocus) => void;
}>) {
    const { theme } = useUnistyles();
    const { cause, navigate } = props;
    const name = useServerScopedMachine(cause.serverId, cause.machineId, selectMachineName) ?? t('common.machine');
    const repaired = cause.standing === 'repaired';
    const count = cause.affected.length;
    const resumed = cause.affected.filter(worker => worker.standing === 'resumed').length;
    const since = repaired ? cause.repairedAtMs : cause.sinceMs;
    const openMachine = () => navigate(machinePageHref({ door: 'rail', target: { machineId: cause.machineId, serverId: cause.serverId } }));
    const testID = `inbox.cause.${cause.machineId}`;
    const repair = repaired ? undefined : (
        <RoundButton testID={`${testID}.open`} size="small" display="secondary" title={t('inbox.work.sharedCause.openComputer')} onPress={openMachine} />
    );
    return (
        <InboxWorkRow
            testID={testID}
            title={t(repaired ? 'inbox.work.sharedCause.backOnline' : 'inbox.work.sharedCause.offline', { name })}
            facts={[
                repaired ? t('inbox.work.sharedCause.resumedOf', { resumed, count }) : t('inbox.work.sharedCause.holdsUp', { count }),
                cause.idleCount ? t('inbox.work.sharedCause.notAffected', { count: cause.idleCount }) : null,
            ]}
            time={since === null ? undefined : <InboxRelativeTime timestamp={since} />}
            narrow={!props.wide}
            showDivider={props.showDivider}
            mark={<Icon name={repaired ? 'desktop' : 'cloud-slash'} size={18}
                color={repaired ? theme.colors.text.secondary : theme.colors.state.warning.foreground} />}
            accessibilityLiveRegion="polite"
            trailingAccessory={props.wide ? repair : undefined}
            belowAccessory={(
                <View style={styles.workers}>
                    {cause.affected.map(worker => <AffectedWorker key={worker.itemKey} worker={worker} repaired={repaired} onOpen={props.onOpenItem} />)}
                    {props.wide || !repair ? null : <View style={styles.repair}>{repair}</View>}
                </View>
            )}
            onPress={openMachine}
        />
    );
}

function AffectedWorker(props: Readonly<{ worker: Affected; repaired: boolean; onOpen: (focus: InboxItemFocus) => void }>) {
    const { worker } = props;
    const title = useSessionListRowSelector(worker.titleSource?.serverId ?? worker.address.serverId, worker.titleSource?.sessionId ?? worker.address.id,
        row => row ? readInboxSessionTitle(row, worker.address.serverId) : null) ?? t('session.untitled');
    // Before the computer is back everybody waits; afterwards a worker that shows nothing yet says exactly that.
    const standing = t(`inbox.work.sharedCause.${STANDINGS[props.repaired && worker.standing === 'waiting' ? 'unknown' : worker.standing]}`);
    return (
        <HappierPressable testID={`inbox.cause.worker.${worker.address.id}`} accessibilityRole="button" accessibilityLabel={`${title}, ${standing}`}
            onPress={() => props.onOpen(worker.address)}
            style={({ hovered, pressed }) => [styles.worker, (hovered || pressed) && styles.workerHovered]}>
            <Text numberOfLines={1} style={styles.workerTitle}>{title}</Text>
            <Text style={[styles.standing, worker.standing === 'needs_you' && styles.standingAttention]}>{standing}</Text>
        </HappierPressable>
    );
}

function selectMachineName(machine: Machine | null): string | null {
    return getMachineDisplayName(machine);
}

const styles = StyleSheet.create((theme) => ({
    workers: { alignSelf: 'stretch', marginHorizontal: -theme.space.s8 },
    repair: { alignSelf: 'flex-start', paddingHorizontal: theme.space.s8, paddingTop: theme.space.s8 },
    worker: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        minHeight: 32,
        paddingHorizontal: theme.space.s8,
        borderRadius: 6,
    },
    workerHovered: { backgroundColor: theme.colors.surface.inset },
    workerTitle: { ...Typography.variant('body'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    standing: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    standingAttention: { color: theme.colors.state.attention.foreground },
}));
