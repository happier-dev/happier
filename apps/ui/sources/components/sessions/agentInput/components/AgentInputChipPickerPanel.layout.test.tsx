import React from 'react';
import { View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { measureNativeLayout } from '@/dev/testkit/render/measureNativeLayout';
import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';

installAgentInputCommonModuleMocks();

describe('AgentInputChipPickerPanel layout', () => {
    it('keeps newly focused tall details scrollable within the split column', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const screen = await renderScreen(
            <AgentInputChipPickerPanel
                title="Pick"
                maxHeight={400}
                options={[
                    {
                        id: 'one',
                        label: 'One',
                        detailContent: <View testID="detail-overflow-content" style={{ height: 800 }} />,
                    },
                    { id: 'two', label: 'Two', detailDescription: 'Feature checkout' },
                ]}
                selectedOptionId="two"
                onSelect={() => {}}
                onRequestClose={() => {}}
            />,
        );

        expect(screen.findByTestId('detail-overflow-content')).toBeNull();
        await screen.pressByTestIdAsync('agent-input-chip-picker.option:one');

        const panel = screen.findByTestId('agent-input-chip-picker');
        const scroller = screen.findByTestId('agent-input-chip-picker.detail-scroll');
        const content = screen.findByTestId('detail-overflow-content');
        expect(panel).toBeTruthy();
        expect(scroller).toBeTruthy();
        expect(content).toBeTruthy();

        const layout = measureNativeLayout(panel!, 700, 1);
        try {
            expect(layout.rect(scroller!).height).toBe(400);
            expect(layout.rect(content!).height).toBe(800);
        } finally {
            layout.free();
        }
    });
});
