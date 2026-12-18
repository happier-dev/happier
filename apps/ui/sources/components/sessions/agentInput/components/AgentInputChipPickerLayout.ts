export const AGENT_INPUT_CHIP_PICKER_STACKED_WIDTH = 560;

export type AgentInputChipPickerLayout = 'split' | 'stacked';

/**
 * How a picker sets out its Agents: a rail beside the detail (`split`), or a strip of marks above it
 * (`stacked`). The choice follows the width its host gives it (a popover's room), so a narrow host in a
 * wide window, such as Side Chat, stacks the same way a phone does. A host that gives no width (a dialog)
 * lends the window's width.
 *
 * A single detailed option still splits: in-session there is exactly one Agent, but the detail pane is also
 * where the model is picked, so hiding it would make in-session model selection unreachable.
 */
export function resolveAgentInputChipPickerLayout(params: Readonly<{
    detailed: boolean;
    hostWidth: number | undefined;
    windowFitsRail: boolean;
}>): AgentInputChipPickerLayout {
    if (!params.detailed) return 'stacked';
    const fitsRail = params.hostWidth === undefined
        ? params.windowFitsRail
        : params.hostWidth >= AGENT_INPUT_CHIP_PICKER_STACKED_WIDTH;
    return fitsRail ? 'split' : 'stacked';
}
