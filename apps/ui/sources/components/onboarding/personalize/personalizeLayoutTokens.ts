/** Personalize Happier's narration column and its action rail. */
export const personalizeLayoutTokens = {
    narration: {
        width: 440,
        minWidth: 400,
        maxWidth: 460,
    },
    /** The narrowest stage beside the narration: room for two style tiles a row with their badges. */
    stage: {
        minWidth: 360,
    },
    action: {
        trailingRailWidth: 136,
    },
} as const;
