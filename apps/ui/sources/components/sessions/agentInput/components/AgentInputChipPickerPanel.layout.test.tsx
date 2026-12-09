import React from 'react';
import { View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { measureNativeLayout } from '@/dev/testkit/render/measureNativeLayout';
import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installAgentInputCommonModuleMocks();

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: Record<string, unknown>) => React.createElement('Item', props, null),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: (props: { children?: React.ReactNode }) => React.createElement('ItemGroup', props, props.children),
}));

vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemListStatic: (props: { children?: React.ReactNode }) => React.createElement('ItemListStatic', props, props.children),
}));

vi.mock('./AgentInputChipPickerOptionSelector', () => ({
    AgentInputChipPickerOptionSelector: () => React.createElement(
        'View',
        { testID: 'agent-input-chip-picker.option-rail' },
        null,
    ),
}));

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
