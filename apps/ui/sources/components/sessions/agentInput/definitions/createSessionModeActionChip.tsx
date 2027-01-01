import * as React from 'react';
import { type View } from 'react-native';
import { AgentInputRailChip } from './agentInputChipRowReach';

import { Text } from '@/components/ui/text/Text';
import { SESSION_MODE_CONTROL_ICON } from '../controls/agentInputControlRegistry';
import { AgentInputChipInkIcon, agentInputChipInkStyles } from './agentInputChipInk';

export function createSessionModeActionChip(params: Readonly<{
    anchorRef: React.RefObject<View | null>;
    tint: string;
    showLabel: boolean;
    label: string;
    /** A mode other than the Agent's usual one stands in ink. */
    chosen?: boolean;
    labelTestID?: string;
    accessibilityLabel: string;
    chipStyle: (pressed: boolean) => any;
    textStyle: any;
    onPress: () => void;
}>): React.ReactNode {
    const testID = 'agent-input-session-mode-chip';
    return (
        <AgentInputRailChip
            shortcutCommandId="mode.cycle"
            ref={params.anchorRef}
            testID={testID}
            key="mode"
            onPress={params.onPress}
            style={params.chipStyle}
            accessibilityRole="button"
            accessibilityLabel={params.accessibilityLabel}
        >
            <AgentInputChipInkIcon name={SESSION_MODE_CONTROL_ICON} ink={params.chosen === true} tint={params.tint} />
            {params.showLabel ? (
                <Text testID={params.labelTestID} style={[params.textStyle, params.chosen ? agentInputChipInkStyles.label : null]}>{params.label}</Text>
            ) : null}
        </AgentInputRailChip>
    );
}
