import * as React from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import type { AgentInputChoiceMark } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE } from './agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';

export function createProfileActionChip(params: Readonly<{
    anchorRef: React.RefObject<View | null>;
    profileIcon: IconName | AgentInputChoiceMark;
    profileIconColor?: string;
    accessibilityLabel?: string;
    profileLabel: string | null;
    tint: string;
    showLabel: boolean;
    chipStyle: (pressed: boolean) => any;
    textStyle: any;
    onPress: () => void;
}>): React.ReactNode {
    const testID = 'agent-input-profile-chip';
    const label = params.profileLabel ?? t('profiles.noProfile');
    const accessibilityLabel = params.accessibilityLabel
        ?? (params.showLabel ? undefined : `${t('newSession.wizardSection.startAs')}: ${label}`);
    return (
        <AgentInputRailChip
            ref={params.anchorRef}
            testID={testID}
            key="profile"
            accessibilityLabel={accessibilityLabel}
            onPress={params.onPress}
            style={params.chipStyle}
        >
            {typeof params.profileIcon === 'function'
                ? <View style={AGENT_INPUT_CHIP_ICON_STYLE}>{params.profileIcon(AGENT_INPUT_CHIP_ICON_SIZE_PX)}</View>
                : <Icon name={params.profileIcon} size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={params.profileIconColor ?? params.tint} style={AGENT_INPUT_CHIP_ICON_STYLE} />}
            {params.showLabel ? (
                <Text style={params.textStyle}>
                    {label}
                </Text>
            ) : null}
        </AgentInputRailChip>
    );
}
