export const DESIGN_FRAME_ATTRIBUTE = 'data-sc-frame';
const frame = `[${DESIGN_FRAME_ATTRIBUTE}]`;

// Frame dimensions include padding and borders. Author declarations can override this default.
export const DESIGN_FRAME_BOX_SIZING_CSS =
    `:where(${frame}, ${frame} *), :where(${frame} *)::before, :where(${frame} *)::after { box-sizing: border-box; }\n`;
