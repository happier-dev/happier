import * as React from 'react';

import type { AgentInputResolvedControlLines } from './agentInputControlTypes';

type ControlNodesById = Readonly<Partial<Record<string, ReadonlyArray<React.ReactNode>>>>;

export function resolveRenderedAgentInputControls(params: Readonly<{
    resolvedControls: AgentInputResolvedControlLines;
    coreControlNodesById: ControlNodesById;
    extraControlNodesById: ControlNodesById;
}>): Readonly<{
    chips: readonly React.ReactNode[];
    /** The turn's Stop when it is a chip. Apart from `chips`, so a scrolling rail can't carry it out of sight. */
    stopControls: readonly React.ReactNode[];
    headerControls: readonly React.ReactNode[];
    secondaryLeadingControls: readonly React.ReactNode[];
    secondaryTrailingControls: readonly React.ReactNode[];
    hasPermissionControl: boolean;
}> {
    const controlNodesById = {
        ...params.coreControlNodesById,
        ...params.extraControlNodesById,
    };
    const resolveNodes = (ids: readonly string[]) =>
        ids.flatMap((id) => controlNodesById[id] ?? []).filter(Boolean);
    const { header, primary, secondary } = params.resolvedControls;

    return {
        chips: [
            ...(controlNodesById.actionMenu ?? []),
            ...resolveNodes(primary),
        ].filter(Boolean),
        stopControls: resolveNodes(['stop']),
        headerControls: resolveNodes(header),
        secondaryLeadingControls: resolveNodes(secondary),
        secondaryTrailingControls: [],
        hasPermissionControl: [...primary, ...secondary].includes('permission')
            && (controlNodesById.permission?.length ?? 0) > 0,
    };
}
