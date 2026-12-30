export const BOARD_PALETTE_COMMAND_IDS = {
    askAgent: 'board.askAgent',
    scheduleDigest: 'board.scheduleDigest',
} as const;

export function isBoardPaletteCommandId(key: string | undefined): key is typeof BOARD_PALETTE_COMMAND_IDS[keyof typeof BOARD_PALETTE_COMMAND_IDS] {
    return key === BOARD_PALETTE_COMMAND_IDS.askAgent || key === BOARD_PALETTE_COMMAND_IDS.scheduleDigest;
}
