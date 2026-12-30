import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { InboxMachineCause } from '@/activity/presentation/inboxSharedCauses';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

import { InboxRelativeTime } from '../InboxRelativeTime';
import { InboxWorkRow } from '../InboxWorkRow';
import { InboxCauseSessions } from './InboxCauseSessions';

/**
 * One computer that holds up several workers: one row, one way to repair it, and each worker with what it does now.
 * That the computer is back is said of the computer; that work goes on is said of a worker, and only once it shows.
 */
export function InboxMachineCauseRow(props: Readonly<{
    cause: InboxMachineCause;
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
                // Before the computer is back everybody waits; afterwards a worker that shows nothing yet says exactly that.
                <InboxCauseSessions sessions={cause.affected.map(worker =>
                    repaired && worker.standing === 'waiting' ? { ...worker, standing: 'unknown' } : worker)}
                    onOpen={props.onOpenItem} repair={props.wide ? undefined : repair} />
            )}
            onPress={openMachine}
        />
    );
}

function selectMachineName(machine: Machine | null): string | null {
    return getMachineDisplayName(machine);
}
