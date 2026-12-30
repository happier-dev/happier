import * as React from 'react';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { MACHINE_SERVICES_ROLE_ID } from '@happier-dev/plugins-machine-services/health-results';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { useMachineRoleOff } from './useMachineRoleOff';

/**
 * One sentence where a saved check or a trigger names a machine that doesn't run checks or watch for events, because the
 * role that does is off there, with the press that turns it on. A person who may not change roles reads who can. It says
 * nothing while the role is on or the machine's roles can't be read.
 */
export function MachineWatchOffNotice(props: Readonly<{
    serverId: string | null;
    machineId: string | null;
    /** What the machine is named for here: running a check, or watching for an event. */
    watches: 'checks' | 'events';
    testID: string;
}>) {
    const off = useMachineRoleOff(props.serverId, props.machineId, MACHINE_SERVICES_ROLE_ID);
    if (!off) return null;
    const { turnOn } = off;
    const said = { machine: off.machineName, role: t('machineDetailPage.roles.deployments.title') };
    // It stands on the edge of the field or section it speaks for.
    return (
        <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID={props.testID} kind="warning" size="line"
            title={t(props.watches === 'checks' ? 'projects.deployments.monitoring.roleOffChecks' : 'projects.deployments.monitoring.roleOffEvents', said)}
            {...(off.reason ? { reason: off.reason } : {})}
            {...(turnOn ? { action: { label: t('workflows.triggers.row.turnOn', { name: said.role }), busy: off.busy, testID: `${props.testID}.turnOn`,
                onPress: () => { void turnOn(); } } } : {})} /></HappierBodyEdgeContext.Provider>
    );
}
