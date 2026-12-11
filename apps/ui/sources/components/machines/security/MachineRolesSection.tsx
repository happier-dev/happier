import * as React from 'react';
import { CoreMachineRoleIdV1Schema, type CoreMachineRoleIdV1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { useMachineRolesEditor } from './useMachineRolesEditor';

const CORE_MACHINE_ROLE_IDS: ReadonlySet<string> = new Set(CoreMachineRoleIdV1Schema.options);

function isCoreRoleId(id: string): id is CoreMachineRoleIdV1 {
    return CORE_MACHINE_ROLE_IDS.has(id);
}

/** Single-pass O(R) grouping of switchable machine roles and their attached plugin parts (`partOf`). */
export function groupMachineRolesForSection<
    TRole extends Readonly<{ id: string; title: string; partOf?: string }>,
>(roles: readonly TRole[]): Readonly<{
    switchable: readonly TRole[];
    partsByRoleId: ReadonlyMap<string, readonly string[]>;
}> {
    const switchable: TRole[] = [];
    const partsByRoleId = new Map<string, string[]>();
    for (let i = 0; i < roles.length; i += 1) {
        const role = roles[i]!;
        if (role.partOf === undefined) {
            switchable.push(role);
        } else {
            let parts = partsByRoleId.get(role.partOf);
            if (parts === undefined) {
                parts = [];
                partsByRoleId.set(role.partOf, parts);
            }
            parts.push(role.title);
        }
    }
    return { switchable, partsByRoleId };
}

const EMPTY_PART_TITLES: readonly string[] = Object.freeze([]);

/**
 * Machine → Security → Roles (OWNER-RULINGS 2026-11-12): what this Machine runs, one switch per role. The state is
 * the synced `rolesV1` read by the protocol roles owner, so it shows while the Machine is offline; a change is one
 * `machines.roles.set` (Machine Manage, compare-and-swap) applied by the daemon. Plugin parts of a built-in role
 * (`partOf`) follow that role and get no switch of their own.
 */
export const MachineRolesSection = React.memo(function MachineRolesSection(props: Readonly<{
    serverId: string;
    machine: Machine;
    machineName: string;
    online: boolean | null;
}>) {
    const { machine, serverId, machineName, online } = props;
    const { list, shownActive, readOnlyReason, busy, setRole } = useMachineRolesEditor({ scope: serverId, machine, machineName, online });
    const grouped = React.useMemo(
        () => (list.status === 'ready' ? groupMachineRolesForSection(list.roles) : null),
        [list],
    );

    if (list.status !== 'ready' || grouped === null) return null;
    const { switchable, partsByRoleId } = grouped;
    return (
        <ItemGroup testID="machine-roles-section" title={t('machineDetailPage.roles.title')}
            description={readOnlyReason ?? t('machineDetailPage.roles.description', { machine: machineName })}>
            {switchable.map(role => {
                const on = shownActive.has(role.id);
                const copy = isCoreRoleId(role.id) ? {
                    title: t(`machineDetailPage.roles.${role.id}.title`),
                    description: t(`machineDetailPage.roles.${role.id}.description`),
                } : { title: role.title, description: role.description };
                // Plugin parts (`partOf`) follow this switch; name them so the owner knows what it turns off.
                const parts = partsByRoleId.get(role.id) ?? EMPTY_PART_TITLES;
                const subtitle = [copy.description,
                    ...(parts.length > 0 ? [t('machineDetailPage.roles.pluginParts', { parts: parts.join(', ') })] : []),
                    ...(role.id === 'sessions' && !on ? [t('machineDetailPage.roles.sessionsOffNote')] : [])].join(' ');
                const disabled = readOnlyReason !== null || busy;
                return (
                    <Item key={role.id} testID={`machine-roles-row-${role.id}`} title={copy.title} subtitle={subtitle}
                        showChevron={false} disabled={disabled}
                        onPress={() => { void setRole(role.id, !on); }}
                        rightElement={<Switch value={on} disabled={disabled} onValueChange={next => { void setRole(role.id, next); }} />}
                    />
                );
            })}
        </ItemGroup>
    );
});
