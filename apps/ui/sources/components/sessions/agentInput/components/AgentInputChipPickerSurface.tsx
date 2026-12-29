import React from 'react';

import { AgentInputPopoverSurface } from '@/components/sessions/agentInput/components/AgentInputPopoverSurface';
import type { AgentInputChipPickerSelectionHandler } from './AgentInputChipPickerTypes';
import { PopoverScope } from '@/components/ui/popover';

import {
    AgentInputChipPickerPanel,
    type AgentInputChipPickerOption,
} from './AgentInputChipPickerPanel';

export type AgentInputChipPickerSurfaceProps = Readonly<{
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
    /**
     * The detail composition contains its own bounded scroll owner (for
     * example, a virtualized SelectionList), so the surface must not add a
     * competing outer ScrollView.
     */
    detailContentOwnsScroll?: boolean;
    maxHeight?: number | null;
    /** The width its host gives the picker; see the panel's `hostWidth`. */
    hostWidth?: number;
    testID?: string;
}>;

export function AgentInputChipPickerSurface(props: AgentInputChipPickerSurfaceProps) {
    const panel = (
        <PopoverScope>
            <AgentInputChipPickerPanel
                title={props.title}
                showCloseButton={props.showCloseButton}
                options={props.options}
                selectedOptionId={props.selectedOptionId}
                onSelect={props.onSelect}
                onRequestClose={props.onRequestClose}
                applyLabel={props.applyLabel}
                railWidth={props.railWidth}
                railMaxWidth={props.railMaxWidth}
                detailPaneHeaderAccessory={props.detailPaneHeaderAccessory}
                footer={props.footer}
                maxHeight={props.maxHeight}
                hostWidth={props.hostWidth}
                detailContentOwnsScroll={props.detailContentOwnsScroll}
            />
        </PopoverScope>
    );

    if (typeof props.maxHeight !== 'number') {
        return panel;
    }

    return (
        <AgentInputPopoverSurface
            testID={props.testID}
            maxHeight={props.maxHeight}
            scrollEnabled={props.detailContentOwnsScroll !== true}
            keyboardShouldPersistTaps="handled"
        >
            {panel}
        </AgentInputPopoverSurface>
    );
}
