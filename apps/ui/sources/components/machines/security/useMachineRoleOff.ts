import * as React from 'react';
import type { PluginUiMachineRoleOff } from '@happier-dev/plugin-ui/advanced';

import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { useMachineRolesEditor } from './useMachineRolesEditor';

/**
 * A machine role something on a page needs while it is switched off, with the one switch that turns it on: the same
 * editor as Machine, Security, Roles. `reason` says why this person can't switch it now. Null once the role is on,
 * and while the machine's roles can't be read: nothing is said on a guess.
 */
export function useMachineRoleOff(serverId: string | null, machineId: string | null, roleId: string): PluginUiMachineRoleOff | null {
    const machine = useServerScopedMachine(serverId, machineId ?? '');
    const presence = useMachinePresenceSummary(serverId, serverId ? machineId : null);
    const machineName = presence.sentenceName ?? presence.name ?? t('common.machine');
    const { list, shownActive, readOnlyReason, busy, setRole } = useMachineRolesEditor({ scope: serverId ?? '', machine, machineName,
        online: presence.reachability === 'reachable' ? true : presence.reachability === 'unreachable' ? false : null });
    const off = machineId !== null && list.status === 'ready' && !shownActive.has(roleId);
    return React.useMemo(() => off ? {
        machineName,
        busy,
        ...(readOnlyReason === null ? { turnOn: () => setRole(roleId, true) } : { reason: readOnlyReason }),
    } : null, [busy, machineName, off, readOnlyReason, roleId, setRole]);
}
