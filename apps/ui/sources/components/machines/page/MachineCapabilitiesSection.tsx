import * as React from 'react';

import { CapabilityScopeSection } from '@/components/capabilities/scope/CapabilityScopeSection';
import { t } from '@/text';

/**
 * "Skills and MCP servers" for one machine (P8 U8.6, lab xs-M): what sessions on this machine get, with a switch per
 * row that sets a rule for this machine only. Agents & tools stacks the two lists as its own sections (lab b4).
 */
export const MachineCapabilitiesSection = React.memo(function MachineCapabilitiesSection(props: Readonly<{
    machineId: string;
    machineName: string;
    /** The machine page already says this machine is offline (its Overview banner). */
    offline?: boolean;
    presentation?: 'paired' | 'stacked';
    lists?: readonly ('skill' | 'mcp_server')[];
    query?: string;
    onTotalsChange?: (totals: Readonly<{ skill: number | null; mcp_server: number | null }>) => void;
}>) {
    const place = React.useMemo(() => ({ t: 'machine' as const, machineId: props.machineId }), [props.machineId]);
    return (
        <CapabilityScopeSection
            testID="machine-page-capabilities"
            place={place}
            placeLabel={props.machineName}
            description={t('capabilities.scopeSection.descMachine', { machine: props.machineName })}
            offlineStatedAbove={props.offline === true}
            {...(props.presentation ? { presentation: props.presentation } : {})}
            {...(props.lists ? { lists: props.lists } : {})}
            {...(props.query === undefined ? {} : { query: props.query })}
            {...(props.onTotalsChange ? { onTotalsChange: props.onTotalsChange } : {})}
        />
    );
});
