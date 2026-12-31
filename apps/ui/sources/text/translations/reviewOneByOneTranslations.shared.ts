type Count = (params: { count: number }) => string;

/** A Review's findings decided one at a time, and the one message that asks for the chosen fixes. */
export type ReviewOneByOneCopy = Readonly<{
    open: string;
    position: (params: { current: number; total: number }) => string;
    /** Who reported the finding, first reporter first. */
    foundBy: (params: { reviewers: string }) => string;
    blockersDone: string;
    allDecided: string;
    stillOpen: Count;
    smallTitle: Count;
    smallHint: string;
    ask: string;
    goOn: string;
    undo: string;
    fixAll: Count;
    leaveAll: Count;
    /** The stop after the blockers. */
    blockersDecided: (params: { decided: number; total: number }) => string;
    /** What the stop still has ahead: findings that should be fixed, and small remarks. */
    left: (params: { should: number; small: number }) => string;
    arrived: Count;
    arrivedHint: string;
    addArrived: string;
    sendTitle: Count;
    send: Count;
    /** Who the chosen findings go to. */
    oneMessage: string;
    /** After the first findings of the message. */
    andMore: Count;
    addSomething: string;
    messageFailed: string;
    fixesIn: (params: { folder: string }) => string;
    fixesAnywhere: string;
    elsewhere: string;
    nothing: string;
    stays: Count;
    later: Count;
    staysNamed: (params: { titles: readonly string[] }) => string;
    laterNamed: (params: { titles: readonly string[] }) => string;
    askAbout: (params: { reviewer: string }) => string;
    wholeFile: string;
    goThrough: string;
    /** On the last card: the next Review shall not raise this kind again. */
    leaveKind: string;
    /** Whose agents read the sentence. */
    leaveKindForYou: string;
    leaveKindForProject: string;
    leaveKindForTeam: (params: { team: string }) => string;
    leaveKindSaved: string;
    openProjectContext: string;
    /** Why there is nowhere to write it. */
    leaveKindOff: string;
    leaveKindNotForEverybody: string;
    leaveKindApproval: string;
    leaveKindProposal: (params: { title: string }) => string;
}>;

export function createReviewOneByOneTranslations(copy: ReviewOneByOneCopy) {
    return { reviewOneByOne: copy };
}
