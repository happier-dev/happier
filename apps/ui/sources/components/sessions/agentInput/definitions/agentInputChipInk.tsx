import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE } from './agentInputChipIconMetrics';

/** The composer's controls a person chose for this start themselves, as the start's own sources say it. */
export type AgentInputChosenForStart = Readonly<Record<'startAs' | 'agent' | 'permission' | 'machine', boolean>>;

/** A chip that speaks (a Machine still to choose, something the person chose other than the usual) stands in ink beside the settled, quieter ones. */
export const agentInputChipInkStyles = StyleSheet.create((theme) => ({
    label: { color: theme.colors.text.primary },
}));

export function AgentInputChipInkIcon(props: Readonly<{ name: IconName; ink: boolean; tint: string }>) {
    const { theme } = useUnistyles();
    return <Icon name={props.name} size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={props.ink ? theme.colors.text.primary : props.tint}
        style={AGENT_INPUT_CHIP_ICON_STYLE} />;
}
