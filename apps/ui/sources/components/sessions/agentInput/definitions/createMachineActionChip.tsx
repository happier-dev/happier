import * as React from 'react';
import type { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE } from './agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';

const styles = StyleSheet.create((theme) => ({
    chip: { maxWidth: '100%', flexShrink: 1 },
    label: { minWidth: 0, flexShrink: 1 },
    /** Nothing starts without a Machine: the open choice stands in ink beside the settled, quieter ones. */
    asks: { color: theme.colors.text.primary },
}));

function MachineChipIcon(props: Readonly<{ asks: boolean; tint: string }>) {
    const { theme } = useUnistyles();
    return <Icon name="desktop" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={props.asks ? theme.colors.text.primary : props.tint}
        style={AGENT_INPUT_CHIP_ICON_STYLE} />;
}

export function createMachineActionChip(params: Readonly<{
    anchorRef: React.RefObject<View | null>;
    machineName?: string | null;
    tint: string;
    showLabel: boolean;
    chipStyle: (pressed: boolean) => any;
    textStyle: any;
    onPress: () => void;
    /** A host whose Machine is fixed shows it without offering a choice. */
    disabled?: boolean;
}>): React.ReactNode {
    // `null`: no machine yet, so the chip asks where to run (58d AF1); its picker offers creating or adding one.
    const asks = params.machineName === null;
    const label = asks
        ? t('agentInput.runOn')
        : (typeof params.machineName === 'string'
            ? params.machineName
            : t('newSession.selectMachineTitle'));
    return (
        <AgentInputRailChip
            ref={params.anchorRef}
            key="machine"
            testID="agent-input-machine-chip"
            onPress={params.onPress}
            disabled={params.disabled === true}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: params.disabled === true }}
            style={(pressed) => [params.chipStyle(pressed), styles.chip]}
        >
            {normalizeNodeForView(<MachineChipIcon asks={asks} tint={params.tint} />)}
            {/* Optional origin/Home context precedes the exact Machine, so width pressure
                removes that context before truncating the execution destination. */}
            {params.showLabel ? (
                <Text numberOfLines={1} ellipsizeMode="head" style={[params.textStyle, styles.label, asks ? styles.asks : null]}>
                    {label}
                </Text>
            ) : null}
        </AgentInputRailChip>
    );
}
