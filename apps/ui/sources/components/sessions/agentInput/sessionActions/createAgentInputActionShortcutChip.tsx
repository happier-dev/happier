import React from 'react';
import { View } from 'react-native';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { Text } from '@/components/ui/text/Text';
import { Icon } from '@/components/ui/icons/Icon';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE } from '../definitions/agentInputChipIconMetrics';
import { getAgentInputActionShortcutPlacement, type AgentInputActionShortcutPresentation } from './agentInputActionShortcutPlacements';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
export { getAgentInputActionShortcutPlacement } from './agentInputActionShortcutPlacements';

type ShortcutChipLayout = 'inline' | 'row';

export function createAgentInputActionShortcutChip(params: AgentInputActionShortcutPresentation & Readonly<{
    onPress: () => void;
    layout?: ShortcutChipLayout;
}>): AgentInputExtraActionChip {
    const layout = params.layout ?? 'inline';

    return {
        key: params.key,
        controlId: 'shortcuts',
        placement: getAgentInputActionShortcutPlacement(params),
        collapsedAction: ({ dismiss }) => ({
            id: params.key,
            label: params.label,
            icon: null,
            onPress: () => {
                dismiss();
                params.onPress();
            },
        }),
        render: ({ chipStyle, iconColor, showLabel, textStyle }) => {
            const iconNode = normalizeNodeForView(<Icon name={params.icon} size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />);
            const labelNode = showLabel ? (
                <Text numberOfLines={1} style={textStyle}>
                    {params.label}
                </Text>
            ) : null;

            return (
                <AgentInputRailChip
                    onPress={params.onPress}
                    accessibilityLabel={params.label}
                    style={chipStyle}
                >
                    {layout === 'row' ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            {iconNode}
                            {labelNode}
                        </View>
                    ) : (
                        <>
                            {iconNode}
                            {labelNode}
                        </>
                    )}
                </AgentInputRailChip>
            );
        },
    };
}
