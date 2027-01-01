type Count = (params: { count: number }) => string;
type Source = (params: { source: string }) => string;
type Round = (params: { round: number }) => string;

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
    /** Opens the exact text that is sent. */
    wholeMessage: string;
    /** A newer round settled while this one is gone through. */
    newerRound: Round;
    newerHint: Round;
    lookAtIt: string;
    lookAtRound: Round;
    /** Which round the chosen findings are from. */
    fromRound: (params: { count: number; round: number }) => string;
    sendAllTheSame: Count;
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
    /** The same walk over comments that live elsewhere, such as GitHub: `source` is that place's name. */
    comments: Readonly<{
        title: string;
        lookedAt: string;
        by: (params: { author: string; source: string }) => string;
        /** Under the author's name; the time comes in ready words. */
        written: (params: { source: string; time: string }) => string;
        writtenIn: Source;
        line: (params: { line: number }) => string;
        fileLine: (params: { file: string; line: number }) => string;
        openIn: Source;
        reply: string;
        replyIn: Source;
        posted: Source;
        you: string;
        open: Count;
        allLookedAt: string;
        /** `fix` is what the Fix it answer is called. */
        hint: (params: { source: string; fix: string; agent: string }) => string;
        hintNobody: (params: { source: string; fix: string }) => string;
        oneMessage: (params: { agent: string }) => string;
        unchanged: Source;
        /** Stands before the name of the agent that gets the message. */
        to: string;
        /** The message begins with it; the chosen comments follow. */
        ask: (params: { count: number; subject: string }) => string;
        replied: (params: { count: number; source: string }) => string;
        left: (params: { count: number; source: string }) => string;
        back: string;
    }>;
}>;

export function createReviewOneByOneTranslations(copy: ReviewOneByOneCopy) {
    return { reviewOneByOne: copy };
}
