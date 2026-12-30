import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import React from 'react';
import { Platform } from 'react-native';

import { AgentInputSelectionPopover } from '@/components/sessions/agentInput/selection/AgentInputSelectionPopover';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { t } from '@/text';

import { AgentInputChipPickerSurface } from './AgentInputChipPickerSurface';
import type { AgentInputChipPickerSelectionHandler } from './AgentInputChipPickerTypes';
import type { AgentInputChipPickerOption } from './AgentInputChipPickerPanel';

export type AgentInputChipPickerPopoverProps = Readonly<{
    open: boolean;
    /** The chip that opened the picker: the popover hangs from it, and focus returns to it on close. */
    anchorRef: React.RefObject<any>;
    boundaryRef?: React.RefObject<any> | null;
    title: string;
    showCloseButton?: boolean;
    options: ReadonlyArray<AgentInputChipPickerOption>;
    selectedOptionId?: string | null;
    onSelect: AgentInputChipPickerSelectionHandler;
    onRequestClose: () => void;
    applyLabel?: string;
    railWidth?: number;
    railMaxWidth?: number | `${number}%`;
    detailPaneHeaderAccessory?: React.ReactNode;
    footer?: React.ReactNode;
    detailContentOwnsScroll?: boolean;
    maxHeightCap?: number;
    maxWidthCap?: number;
}>;

function OpenAgentInputChipPickerPopover(props: AgentInputChipPickerPopoverProps) {
    const windowWidth = useWindowWidth();
    const portalTopBottomLayout =
        Platform.OS === 'web' && isMobileLayoutWidth(windowWidth)
            ? 'boundary'
            : undefined;
    const requestContentClose = React.useCallback(() => {
        props.onRequestClose();
        if (Platform.OS === 'web') {
            setTimeout(() => props.anchorRef.current?.focus?.(), 0);
        }
    }, [props.anchorRef, props.onRequestClose]);

    return (
        <AgentInputSelectionPopover
            open={props.open}
            autoFocusOnOpen
            anchorRef={props.anchorRef}
            boundaryRef={props.boundaryRef}
            maxHeightCap={props.maxHeightCap ?? 420}
            maxWidthCap={props.maxWidthCap ?? 720}
            portalTopBottomLayout={portalTopBottomLayout}
            accessibilityLabel={props.title || t('agentInput.chipPicker.agentsTitle')}
            onRequestClose={props.onRequestClose}
        >
            {({ maxHeight, maxWidth }) => (
                <AgentInputChipPickerSurface
                    testID="agent-input-chip-picker-popover"
                    // Agent-input popovers shouldn't render their own header chrome; the model section
                    // already provides the relevant header (e.g. MODEL) and refresh affordance.
                    title=""
                    // Align with other AgentInput popovers (close by outside press / selecting options).
                    showCloseButton={props.showCloseButton ?? false}
                    options={props.options}
                    selectedOptionId={props.selectedOptionId}
                    onSelect={props.onSelect}
                    onRequestClose={requestContentClose}
                    applyLabel={props.applyLabel}
                    railWidth={props.railWidth}
                    railMaxWidth={props.railMaxWidth}
                    detailPaneHeaderAccessory={props.detailPaneHeaderAccessory}
                    footer={props.footer}
                    detailContentOwnsScroll={props.detailContentOwnsScroll}
                    maxHeight={maxHeight}
                    hostWidth={maxWidth}
                />
            )}
        </AgentInputSelectionPopover>
    );
}

export function AgentInputChipPickerPopover(props: AgentInputChipPickerPopoverProps) {
    if (!props.open) return null;
    return <OpenAgentInputChipPickerPopover {...props} />;
}
