type Named = Readonly<{ name: string }>;
type Limit = Readonly<{ side: 'above' | 'below'; limit: string }>;

/** "Tell me when…": one check of a number, from its bell to its message. */
export type ViewCheckCopy = Readonly<{
    open: string;
    /** The window's title. `side` and `limit` are controls inside it, so each language places them itself. */
    sentence: (params: Readonly<{ name: string; side: string; limit: string }>) => string;
    above: string;
    below: string;
    side: string;
    limit: string;
    chart: (params: Named & Limit) => string;
    /** `dates` names the days while they are few enough to read. */
    would: (params: Readonly<{ count: number; since: string; dates: string | null }>) => string;
    howLong: string;
    atOnce: string;
    /** `count` readings one after another, each of them a day, a week or an hour. */
    inARow: (params: Readonly<{ count: number; unit: 'hour' | 'day' | 'week' | 'reading' }>) => string;
    /** How often an answer would have told you. */
    times: (params: Readonly<{ count: number }>) => string;
    more: string;
    less: string;
    secondLimit: string;
    secondLimitLine: string;
    secondLimitCloser: string;
    /** The least the View has to have counted behind a number before it is judged. */
    atLeast: string;
    atLeastLine: string;
    noSecondLimit: string;
    noLeast: string;
    startsNow: string;
    tooFew: string;
    noNumbers: string;
    notRead: string;
    then: string;
    /** The message as it stood on a day it would have been sent. */
    asOn: (params: Readonly<{ date: string }>) => string;
    asExample: string;
    messageTitle: string;
    defaultTitle: (params: Named & Limit) => string;
    /** Under a title that already says the side; short enough for one line of a phone. `value` is the number the check read. */
    message: (params: Readonly<{ value: string; limit: string }>) => string;
    /** What the number is called where it is a token in a text. */
    value: string;
    looks: string;
    computerLooks: (params: Readonly<{ computer: string }>) => string;
    thisComputer: string;
    on: string;
    paused: string;
    start: string;
    stop: string;
    /** Where an ordinary notice arrives. */
    where: string;
    needsLimit: string;
    needsMachine: string;
    needsSchedule: string;
    saveFailed: string;
    stopFailed: string;
    stopTitle: string;
    stopBody: string;
    stopped: (params: Named) => string;
    stoppedLine: string;
    loadFailed: string;
    /** Several checks of one view. */
    list: string;
    listLine: (params: Named & Readonly<{ count: number }>) => string;
    newCheck: string;
    otherCheck: string;
    openCheck: (params: Named) => string;
}>;

export function createViewCheckTranslations(copy: ViewCheckCopy) {
    return { viewChecks: copy };
}
