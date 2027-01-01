type Count = (params: { count: number }) => string;
type Round = (params: { round: number }) => string;
type Name = (params: { name: string }) => string;

/** What follows a Review's findings, and how the page says that its fixes and rounds go on by themselves or stopped. */
export type ReviewImproveCopy = Readonly<{
    report: string;
    reportLine: string;
    fix: string;
    fixLine: string;
    improve: string;
    improveLine: string;
    /** Beside the number under that choice: how many times it fixes and reviews again. */
    improveTimes: string;
    working: Name;
    nextRound: Round;
    earlierResult: string;
    limit: string;
    /** The rounds are used up and something is left. */
    openAfterRounds: (params: { count: number; rounds: number }) => string;
    /** The rounds are used up and the person left what was open as it is. */
    nothingOpen: string;
    /** The round found again what had been marked fixed before it. */
    fixedFoundAgain: Count;
    goneInRound: Round;
    /** An accepted finding while the next round's fix is made. */
    beingFixed: string;
    newFinding: string;
    leftAsIs: string;
    leftForLater: string;
    stillOpen: Count;
    lastChecked: Round;
    changedNothing: string;
    /** How such a Review's Run ended when nothing is left to fix: the first round confirmed nothing, or the fixes did it. */
    nothingConfirmed: string;
    fixedConfirmed: string;
    stopped: string;
    fixFailed: string;
    anotherRound: string;
    /** What each way on from there means. */
    anotherRoundLine: (params: { name: string; count: number }) => string;
    giveAway: string;
    giveAwayLine: string;
    takeOver: string;
    takeOverLine: Name;
    leaveOpen: Count;
    leaveOpenLine: string;
    openWorker: Name;
    handOver: string;
    /** The same hand over, written in New session. */
    handOverInComposer: string;
    /** Who goes on with it: the window, and who has it since. */
    giveTitle: string;
    giveSubtitle: Count;
    /** Somebody who reviewed it, and in how many rounds. */
    giveKnows: Count;
    giveStarts: string;
    giveMessage: (params: { count: number; titles: string }) => string;
    giveMessageLabel: string;
    giveTo: Name;
    giveBranch: (params: { branch: string; round: number }) => string;
    giveFolder: (params: { folder: string | null; round: number }) => string;
    hasIt: Name;
    hasItLine: (params: { round: number; name: string }) => string;
    /** A person who can be given it, and who has it since: with what they got, or as the one who was given it. */
    givePersonLine: string;
    personHasItLine: (params: { name: string; rounds: number; yours: boolean }) => string;
    workerDone: Name;
    isYours: string;
    gaveYou: Name;
    gaveYouOpen: Count;
    messageOnTask: string;
    messageLocked: string;
    /** Why it couldn't be given or taken back, each with the next step. */
    giveNeedsAccess: Name;
    giveNeedsEdit: string;
    giveNewRound: string;
    giveNeedsMessage: string;
    giveNotSaved: string;
    giveOnTask: string;
    giveGone: string;
    giveSignedIn: string;
    /** The Review can be changed, its Task can't. */
    taskNotShared: string;
    taskOnHold: (params: Readonly<{ action: string }>) => string;
    /** Why Hand over can't be pressed: whether a fix is running could not be read. */
    giveOffline: string;
    holderUnknown: string;
    handOverWaits: string;
}>;

export function createReviewImproveTranslations(copy: ReviewImproveCopy) {
    return { reviewImprove: copy };
}
