import * as React from 'react';
import { StyleSheet, View, type View as ViewInstance } from 'react-native';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { Text } from '@/components/ui/text/Text';
import { ICON_LABEL_OPTICAL_NUDGE_STYLE } from '@/components/ui/icons/iconOpticalAlignment';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';
import { agentInputChipInkStyles } from '@/components/sessions/agentInput/definitions/agentInputChipInk';

// The mark takes the row's glyph slot, so it centres and sits on the label like the chips' glyphs beside it.
const AGENT_CHIP_LOGO_SLOT_STYLE = {
    width: AGENT_INPUT_CHIP_ICON_SIZE_PX,
    height: AGENT_INPUT_CHIP_ICON_SIZE_PX,
    alignItems: 'center',
    justifyContent: 'center',
} as const;

const styles = StyleSheet.create({
    chip: { minWidth: 0, flexShrink: 1 },
    label: { minWidth: 0, flexShrink: 1 },
});

export function createAgentSelectionActionChip(params: Readonly<{
    readOnly?: boolean;
    anchorRef: React.RefObject<ViewInstance | null>;
    agentId: string;
    agentIdentityIcon?: React.ReactNode;
    tint: string;
    showLabel: boolean;
    label: string;
    /** The person chose it: its name stands in ink, like the mark the composer draws. */
    chosen?: boolean;
    chipStyle: (pressed: boolean) => any;
    textStyle: any;
    onPress: () => void;
}>): React.ReactNode {
    const testID = 'agent-input-agent-chip';
    return (
        <AgentInputRailChip
            shortcutCommandId="session.model.choose"
            ref={params.anchorRef}
            key="agent"
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={params.label}
            disabled={params.readOnly}
            onPress={params.onPress}
            style={(pressed) => [params.chipStyle(pressed), styles.chip]}
        >
            {params.agentIdentityIcon ? (
                <View style={[AGENT_CHIP_LOGO_SLOT_STYLE, ICON_LABEL_OPTICAL_NUDGE_STYLE]}>{normalizeNodeForView(params.agentIdentityIcon)}</View>
            ) : (
                // The shared text-baseline nudge every chip glyph gets rides on the slot, for either mark.
                <AgentGlyphSlotMark
                    agentId={params.agentId}
                    slotPx={AGENT_INPUT_CHIP_ICON_SIZE_PX}
                    color={params.tint}
                    besideLabel
                    style={ICON_LABEL_OPTICAL_NUDGE_STYLE}
                    testID="agent-input-agent-chip-logo"
                />
            )}
            {params.showLabel ? (
                <Text numberOfLines={1} style={[params.textStyle, styles.label, params.chosen ? agentInputChipInkStyles.label : null]}>{params.label}</Text>
            ) : null}
        </AgentInputRailChip>
    );
}
