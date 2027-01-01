import * as React from 'react';
import { type View } from 'react-native';
import { AgentInputRailChip } from './agentInputChipRowReach';

import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { AgentInputChipInkIcon, agentInputChipInkStyles } from './agentInputChipInk';

/** The permission control's mark, wherever the control is drawn (the composer chip, a page's field select). */
export const PERMISSION_CONTROL_ICON = 'shield-check' as const;

export function createPermissionActionChip(params: Readonly<{
    anchorRef: React.RefObject<View | null>;
    tint: string;
    showLabel: boolean;
    label: string | null;
    /** The person chose how much agents ask, other than the usual: it stands in ink. */
    chosen?: boolean;
    /** Says more than the label: a chosen mode that applies from the next message. */
    accessibilityLabel?: string | null;
    chipStyle: (pressed: boolean) => any;
    textStyle: any;
    onPress: () => void;
}>): React.ReactNode {
    const testID = 'agent-input-permission-chip';
    return (
        <AgentInputRailChip
            shortcutCommandId="permission.open"
            ref={params.anchorRef}
            key="permission"
            testID={testID}
            // The glyph alone is drawn when chip labels are off; the mode still names the control.
            accessibilityLabel={params.accessibilityLabel || params.label || t('newSession.wizardSection.permission')}
            onPress={params.onPress}
            style={params.chipStyle}
        >
            {normalizeNodeForView(<AgentInputChipInkIcon name={PERMISSION_CONTROL_ICON} ink={params.chosen === true} tint={params.tint} />)}
            {params.showLabel && params.label ? (
                <Text style={[params.textStyle, params.chosen ? agentInputChipInkStyles.label : null]}>{params.label}</Text>
            ) : null}
        </AgentInputRailChip>
    );
}
