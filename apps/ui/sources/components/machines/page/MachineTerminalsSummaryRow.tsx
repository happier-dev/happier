import * as React from 'react';
import type { DaemonTerminalListEntryV1 } from '@happier-dev/protocol/daemon/terminal';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMachineShellAvailability } from '@/hooks/machine/useMachineShellAvailability';
import { isForeignMachineRestricted } from '@/sync/domains/machines/canManageMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';

/** "2 open · storefront, billing-api": the running terminals, then the folders they stand in, each once. */
export function describeOpenTerminals(terminals: readonly Pick<DaemonTerminalListEntryV1, 'cwd' | 'ended'>[]): string {
    const open = terminals.filter(terminal => !terminal.ended);
    if (open.length === 0) return t('machineDetailPage.workHere.terminalsNone');
    const folders = [...new Set(open.map(terminal => leafFolderName(terminal.cwd)))].filter(Boolean).join(', ');
    return [t('machineDetailPage.workHere.terminalsOpen', { count: open.length }), folders].filter(Boolean).join(' · ');
}

/**
 * Work here's Terminals row says what the shell owner's own list holds, read each time the page is shown. Without a
 * current answer (another Account, a lost right, offline, a failed read) the row's title stands alone.
 */
export const MachineTerminalsSummaryRow = React.memo(function MachineTerminalsSummaryRow(props: Readonly<{
    serverId: string;
    machineId: string;
    accountId: string | null;
    online: boolean | null;
    title: string;
    icon: IconName;
    onPress(): void;
}>) {
    const presented = useLayoutPresentationActive();
    const { accountId } = props;
    const restricted = useServerScopedMachine(props.serverId, props.machineId, React.useCallback(
        (machine: Machine | null) => isForeignMachineRestricted(machine, accountId ?? undefined), [accountId]));
    const enabled = presented && props.online === true && accountId !== null && !restricted;
    const shell = useMachineShellAvailability({ serverId: props.serverId, machineId: props.machineId, enabled });
    return <Item testID="machine-work-here-terminals" title={props.title} icon={<Icon name={props.icon} />}
        // The line's place stands while the first list is on its way, so the answer moves nothing.
        subtitle={shell.terminals ? describeOpenTerminals(shell.terminals) : enabled && shell.state.kind === 'loading' ? ' ' : undefined}
        showChevron onPress={props.onPress} />;
});
