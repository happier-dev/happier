import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { InboxMachineCause } from '@/activity/presentation/inboxSharedCauses';
import { Icon } from '@/components/ui/icons/Icon';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

import { InboxRelativeTime } from '../InboxRelativeTime';
import { InboxWorkRow } from '../InboxWorkRow';

/**
 * One computer that holds up several workers, as one Inbox row; its detail names each of them.
 * That the computer is back is said of the computer; that work goes on is said of a worker, and only once it shows.
 */
export function InboxMachineCauseRow(props: Readonly<{
    cause: InboxMachineCause;
    /** The wide page's columns; a phone and the rail popover let the title have the row. */
    wide: boolean;
    showDivider?: boolean;
    selected?: boolean;
    onOpen: () => void;
}>) {
    const { theme } = useUnistyles();
    const { cause } = props;
    const name = useMachineCauseName(cause);
    const repaired = cause.standing === 'repaired';
    const count = cause.affected.length;
    const resumed = cause.affected.filter(worker => worker.standing === 'resumed').length;
    const needsYou = cause.affected.some(worker => worker.standing === 'needs_you');
    const since = repaired ? cause.repairedAtMs : cause.sinceMs;
    return (
        <InboxWorkRow
            testID={`inbox.cause.${cause.machineId}`}
            title={t(repaired ? 'inbox.work.sharedCause.backOnline' : 'inbox.work.sharedCause.offline', { name })}
            facts={repaired ? [t('inbox.work.sharedCause.resumedOf', { resumed, count })]
                : [t('inbox.work.sharedCause.lastSeenWorking', { count }), props.wide ? t('inbox.work.sharedCause.runThere', { count: cause.workerCount }) : null]}
            status={!repaired ? { word: t('sessionWork.workerFollow.offline'), tone: 'attention' }
                : needsYou ? { word: t('inbox.work.sharedCause.needsYou'), tone: 'attention' } : undefined}
            time={since === null ? undefined : <InboxRelativeTime timestamp={since} />}
            narrow={!props.wide}
            showDivider={props.showDivider}
            selected={props.selected}
            mark={<Icon name="desktop" size={18} color={theme.colors.text.secondary} />}
            accessibilityLiveRegion="polite"
            onPress={props.onOpen}
        />
    );
}

export function useMachineCauseName(cause: InboxMachineCause): string {
    return useServerScopedMachine(cause.serverId, cause.machineId, selectMachineName) ?? t('common.machine');
}

function selectMachineName(machine: Machine | null): string | null {
    return getMachineDisplayName(machine);
}
