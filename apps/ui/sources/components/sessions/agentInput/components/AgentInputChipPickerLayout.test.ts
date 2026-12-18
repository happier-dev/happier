import { describe, expect, it } from 'vitest';

import {
    AGENT_INPUT_CHIP_PICKER_STACKED_WIDTH,
    resolveAgentInputChipPickerLayout,
} from './AgentInputChipPickerLayout';

describe('resolveAgentInputChipPickerLayout', () => {
    it('splits a detailed picker whose host has room for the rail, even with a single Agent', () => {
        // The detail pane also hosts model selection, so a single Agent option still opens the two-pane layout.
        expect(resolveAgentInputChipPickerLayout({
            detailed: true, hostWidth: AGENT_INPUT_CHIP_PICKER_STACKED_WIDTH, windowFitsRail: true,
        })).toBe('split');
    });

    it('stacks in a host narrower than the rail layout, however wide the window', () => {
        expect(resolveAgentInputChipPickerLayout({
            detailed: true, hostWidth: AGENT_INPUT_CHIP_PICKER_STACKED_WIDTH - 1, windowFitsRail: true,
        })).toBe('stacked');
    });

    it('lends the window to a host that gives no width', () => {
        expect(resolveAgentInputChipPickerLayout({ detailed: true, hostWidth: undefined, windowFitsRail: true })).toBe('split');
        expect(resolveAgentInputChipPickerLayout({ detailed: true, hostWidth: undefined, windowFitsRail: false })).toBe('stacked');
    });
});
