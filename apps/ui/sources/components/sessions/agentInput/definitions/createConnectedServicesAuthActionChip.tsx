import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import * as React from 'react';
import { Platform } from 'react-native';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputContentPopoverHeader, AgentInputPopoverContent } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { AgentInputChipLabel } from '@/components/sessions/agentInput/components/AgentInputChipLabel';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { Icon } from '@/components/ui/icons/Icon';
import { getAgentCore, isBundledAgentId } from '@/agents/catalog/catalog';
import { t } from '@/text';
import { getConnectedServicesAuthActionChipPlacement } from './agentInputActionChipPlacements';
export { getConnectedServicesAuthActionChipPlacement } from './agentInputActionChipPlacements';

import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from './agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';

export type ConnectedServicesAuthActionChipSource = 'native' | 'connected' | 'mixed' | 'unknown';
export const CONNECTED_SERVICES_AUTH_CHIP_KEY = 'new-session-connected-services-auth';

/** The lab's narrow source list (RT1): one column of sources, not a wide sheet. */
const RUNS_THROUGH_POPOVER_MAX_WIDTH_PX = 400;
const RUNS_THROUGH_POPOVER_MAX_HEIGHT_PX = 560;

/** The popover names itself and the Agent it routes (lab RT1/RT1p). */
function resolveRunsThroughPopoverHeader(agentId: string | null | undefined, agentTitle?: string): AgentInputContentPopoverHeader {
    const id = typeof agentId === 'string' ? agentId.trim() : '';
    const core = !agentTitle && id && isBundledAgentId(id) ? getAgentCore(id) : null;
    const agent = agentTitle || (core ? formatAgentLikeIdForDisplay(core.id) : id);
    return {
        title: t('connectedServices.authChip.popoverTitle'),
        ...(agent ? { description: t('connectedServices.authChip.popoverDescription', { agent }) } : {}),
    };
}

/**
 * The composer's "Runs through" chip (D6): it names where the session's models come from — the
 * Agent's own sign-in, a pool, a gateway or a Provider — derived from the route presentation owner,
 * and opens the existing account choice. It never decides the route itself.
 */
export function createConnectedServicesAuthActionChip(params: Readonly<{
    label: string;
    /** The route's source alone, for the field select that says "Runs through" as its field's name. */
    fieldValue?: string;
    connectedCount: number;
    authSource: ConnectedServicesAuthActionChipSource;
    popoverContent: AgentInputPopoverContent;
    /** The Agent whose models the popover routes, using its resolved title when available. */
    agentId?: string | null;
    agentTitle?: string;
    testID?: string;
    pending?: boolean;
    placementId?: string;
}>): AgentInputExtraActionChip {
    const webAuthSourceProps = Platform.OS === 'web'
        ? { dataSet: { authSource: params.authSource } }
        : {};

    return {
        key: CONNECTED_SERVICES_AUTH_CHIP_KEY,
        controlId: 'connectedServices',
        placement: { ...getConnectedServicesAuthActionChipPlacement(), ...(params.placementId ? { id: params.placementId } : {}), pending: params.pending === true },
        collapsedContentPopover: {
            title: params.label,
            label: params.label,
            ...(params.fieldValue === undefined ? {} : { fieldValue: params.fieldValue }),
            icon: (tint: string) =>
                normalizeNodeForView(<Icon name="path" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />),
            renderContent: params.popoverContent,
            header: resolveRunsThroughPopoverHeader(params.agentId, params.agentTitle),
            maxHeightCap: RUNS_THROUGH_POPOVER_MAX_HEIGHT_PX,
            maxWidthCap: RUNS_THROUGH_POPOVER_MAX_WIDTH_PX,
            scrollEnabled: false,
        },
        render: ({ chipStyle, iconColor, showLabel, textStyle, countTextStyle, chipAnchorRef, toggleCollapsedPopover }) => (
            <AgentInputRailChip
                ref={chipAnchorRef}
                testID={params.testID ?? 'new-session-connected-services-auth-chip'}
                accessibilityLabel={params.label}
                webAttributes={webAuthSourceProps}
                onPress={() => toggleCollapsedPopover?.(CONNECTED_SERVICES_AUTH_CHIP_KEY)}
                style={chipStyle}
            >
                {normalizeNodeForView(<Icon name="path" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />)}
                {showLabel ? (
                    <AgentInputChipLabel
                        label={params.label}
                        textStyle={textStyle}
                        countTextStyle={countTextStyle}
                    />
                ) : null}
            </AgentInputRailChip>
        ),
    };
}
