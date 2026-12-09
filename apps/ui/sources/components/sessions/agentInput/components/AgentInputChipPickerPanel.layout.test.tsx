import React from 'react';
import { View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { measureNativeLayout } from '@/dev/testkit/render/measureNativeLayout';
import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installAgentInputCommonModuleMocks();

describe('AgentInputChipPickerPanel layout', () => {
    it('keeps overflowing detail content measurable inside the bounded split detail scroller', async () => {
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
                    } as any,
                    { id: 'two', label: 'Two', detailDescription: 'Feature checkout' } as any,
                ]}
                selectedOptionId="one"
                onSelect={() => {}}
                onRequestClose={() => {}}
            />,
        );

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
