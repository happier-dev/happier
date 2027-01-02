type Named = Readonly<{ name: string }>;
type CheckUnit = 'hour' | 'day' | 'week' | 'reading';
type Limit = Readonly<{ side: 'above' | 'below'; limit: string }>;

/** "Tell me when…": one check of a number, from its bell to its message. */
export type ViewCheckCopy = Readonly<{
    open: string;
    /** Under it in a menu, where there is room to say what it does. */
    openHint: string;
    /** The window's title. `side` and `limit` are controls inside it, so each language places them itself; `row` is `rowWords`. */
    sentence: (params: Readonly<{ name: string; side: string; limit: string; row: string | null }>) => string;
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
    inARow: (params: Readonly<{ count: number; unit: CheckUnit }>) => string;
    /** The same inside a sentence, with the number as a word where the language writes small ones out. */
    rowWords: (params: Readonly<{ count: number; unit: CheckUnit }>) => string;
    /** How often an answer would have told you. */
    times: (params: Readonly<{ count: number }>) => string;
    toldTimes: (params: Readonly<{ count: number }>) => string;
    /** Days nobody has a number for, between the ones that counted. */
    missingBetween: (params: Readonly<{ dates: string; count: number }>) => string;
    more: string;
    /** When it may tell once more after it has told. */
    again: string;
    againValue: (params: Readonly<{ worse: boolean }>) => string;
    againTold: string;
    alsoWorse: string;
    /** The label of the second limit's own field. */
    limitSide: (params: Pick<Limit, 'side'>) => string;
    worseLine: (params: Limit & Readonly<{ row: string | null; unit: CheckUnit }>) => string;
    secondLimitCloser: string;
    /** The least the View has to have counted behind a number before it is judged. */
    atLeast: string;
    atLeastLine: string;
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
    messageText: string;
    /** Under a title that already says the side; short enough for one line of a phone. `value` is the number the check read; `words` stand last. */
    message: (params: Readonly<{ value: string; words: string }>) => string;
    /** The words after the number while nobody wrote their own. */
    messageWords: (params: Limit) => string;
    noAi: string;
    /** The answer that starts a Workflow the person already has; `workflow` is its own name. */
    runOwn: string;
    ownOrder: (params: Readonly<{ workflow: string }>) => string;
    /** Above its fields, each with where its value comes from. */
    ownFields: string;
    ownNoFields: string;
    fromNumber: string;
    fromLimit: string;
    fromDay: string;
    fromChart: string;
    fixedValue: string;
    /** A field of a saved Automation that keeps the value it was saved with. */
    savedValue: string;
    /** Names every field that still needs a value. */
    needsFields: (params: Readonly<{ fields: string }>) => string;
    ownGone: string;
    /** Under its name, in the picture of what arrives. */
    ownReturns: string;
    /** The same where the notice can't name its check. */
    ownReturnsApart: string;
    ownApart: (params: Readonly<{ workflow: string }>) => string;
    /** Stands for its name where that can't be read. */
    ownThing: string;
    /** The one choice of everything that can run: a Workflow, a script, a prompt or something that starts by itself. */
    ownWhich: string;
    needsOwn: string;
    ownScript: string;
    scripts: string;
    needsProject: string;
    needsScript: string;
    scriptGone: string;
    promptGone: string;
    promptsFailed: string;
    /** What a check hands to a script: names in a variable of its environment. */
    scriptGets: (params: Readonly<{ names: string; variable: string }>) => string;
    /** Under it, while scripts ask before they run for an Agent. */
    scriptAsks: string;
    /** Without a chart for a number of a plugin, a statement or a script. */
    promptGets: (params: Readonly<{ chart: boolean }>) => string;
    /** Stands where the Agent's words would be written. */
    promptThen: string;
    ownRunning: (params: Readonly<{ workflow: string }>) => string;
    ownDone: (params: Readonly<{ workflow: string }>) => string;
    ownStopped: (params: Readonly<{ workflow: string }>) => string;
    seeReturned: string;
    /** The two answers to "what happens then". */
    tellMe: string;
    lookInto: string;
    /** Under the second one: what arrives when. */
    lookOrder: string;
    /** Where the notice can't name its check, what was found stands with the check instead. */
    lookOrderApart: string;
    /** What the Agent is told while nobody wrote it; `value` is the number the check read. */
    lookPrompt: (params: Named & Readonly<{ value: string }>) => string;
    lookPromptHome: (params: Named) => string;
    startsWhenOn: (params: Readonly<{ computer: string }>) => string;
    /** Under a crossing whose work had no computer: the person starts it, it doesn't start by itself. */
    startOnceOn: (params: Readonly<{ computer: string }>) => string;
    /** Its button was pressed and the Home has nothing left to start it from. */
    startGone: string;
    needsAgent: string;
    /** The setting's row, with its line below. */
    noNumber: string;
    noNumberLine: string;
    /** What became of it, on the check, its row and its notice. */
    isLooking: (params: Readonly<{ agent: string }>) => string;
    looked: (params: Readonly<{ agent: string }>) => string;
    lookFailed: (params: Readonly<{ agent: string }>) => string;
    improveOrder: string;
    improveOrderApart: string;
    /** What an experiment that starts from the check may do by itself; each choice has a line under it. */
    howFar: string;
    farSuggest: string;
    farSuggestLine: string;
    farVersions: string;
    farVersionsLine: string;
    farVisitors: string;
    farVisitorsLine: string;
    /** Why visitors can’t be chosen where the app was never put online. */
    noVisitors: string;
    whoSees: string;
    /** How many of a hundred see a new version. */
    visitorShare: (params: Readonly<{ share: number }>) => string;
    /** Nobody named a number that must stay. */
    nothingNamed: string;
    experiment: string;
    experimentLine: string;
    setUp: string;
    /** The window stays open while an Agent finds a way to measure it. */
    askedAgent: string;
    needsExperiment: string;
    /** Under the number that went past its limit, while the experiment runs, waits, has ended or was stopped. */
    isImproving: string;
    improveAsks: string;
    improved: string;
    improveStopped: string;
    seeFound: string;
    /** In an Agent's place where the check names none. */
    anAgent: string;
    settings: string;
    /** What the number is called where it is a token in a text. */
    value: string;
    looks: string;
    computerLooks: (params: Readonly<{ computer: string }>) => string;
    /** Follows the schedule on its line: "Every day at 09:00 · your Home looks". */
    homeLooks: string;
    /** The choice between the Home and the computer, each with its condition below it. */
    whoLooks: string;
    yourHome: string;
    homeEven: string;
    computerWhile: string;
    homeLeast: (params: Readonly<{ minutes: number }>) => string;
    /** What the Home writes for an encrypted Account, where it knows neither the view nor its numbers. */
    homeSealed: string;
    /** A browser can't give the approval a check of the Home needs. */
    homeNeedsApp: string;
    /** The Home writes to a Telegram chat with the bot's token; without one, a computer can look and send instead. */
    needsSecret: string;
    computerCanSend: (params: Readonly<{ computer: string }>) => string;
    letComputerLook: (params: Readonly<{ computer: string }>) => string;
    /** The chosen places are ones the Home doesn't reach. */
    computerSends: (params: Readonly<{ computer: string }>) => string;
    /** The Home looks and tells; a computer only sends to the further `places`. */
    computerAlsoSends: (params: Readonly<{ computer: string; places: string }>) => string;
    needsSender: string;
    /** The Home told; the message to the places a computer sends to didn't go out. */
    notSent: string;
    sendOnceOn: (params: Readonly<{ computer: string }>) => string;
    sendGone: string;
    /** What a check of the Home starts failed, before anything says what it was. */
    followFailed: string;
    /** A check the Home makes is one the person approved; `limit` is the one that counts until then. */
    approveLimit: (params: Pick<Limit, 'limit'>) => string;
    approveRule: string;
    approve: string;
    approveSave: string;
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
    /** The page of one check: what it does, under its name. `row` is `rowWords`. */
    tellsYou: (params: Named & Limit & Readonly<{ row: string | null }>) => string;
    /** The limit's own row, whose value stands beside it. */
    crosses: (params: Pick<Limit, 'side'>) => string;
    /** What happened, over the page: past its limit, and the day. */
    pastOn: (params: Readonly<{ value: string; day: string }>) => string;
    /** `week` is the day an older week began; null for the last whole week. */
    pastWeek: (params: Readonly<{ value: string; week: string | null }>) => string;
    firstLook: (params: Readonly<{ date: string }>) => string;
    latestLimit: (params: Limit) => string;
    /** A fact's label; its value is `toldCount`. */
    toldYou: string;
    toldCount: (params: Readonly<{ count: number }>) => string;
    since: (params: Readonly<{ date: string }>) => string;
    within: string;
    quietFor: (params: Readonly<{ count: number; unit: CheckUnit; since: string }>) => string;
    toldSince: (params: Readonly<{ count: number; since: string }>) => string;
    /** `day` is "tomorrow" or "in 3 days"; null for later today. */
    looksAgain: (params: Readonly<{ day: string | null; time: string }>) => string;
    /** How the numbers follow each other, beside the chart's name. */
    each: (params: Readonly<{ unit: CheckUnit }>) => string;
    tells: string;
    counted: string;
    countedValue: (params: Readonly<{ unit: CheckUnit }>) => string;
    change: string;
    openWorkflow: string;
    looksAt: string;
    /** Over the places a check reaches by itself, and over the ones it can be sent to as well. */
    homeTells: string;
    alsoTo: string;
    inbox: string;
    phone: string;
    /** Under the bars of the last checks, where the first of them would be named. */
    noneYet: string;
    checksAgo: (params: Readonly<{ count: number }>) => string;
    pausedLine: string;
    goOnNow: string;
    stoppedForGood: string;
    /** An encrypted Account's Home knows that a limit was passed, never by which number. */
    sealedNumbers: string;
    /** `day` is "tomorrow" and the like, or null for today. */
    firstLookAt: (params: Readonly<{ day: string | null; time: string }>) => string;
    lastLookAt: (params: Readonly<{ time: string }>) => string;
    /** The quiet line of "Check now" in a menu. */
    usesNoAi: string;
    /** On the check's own line while it looks because somebody asked, and right after. */
    looking: string;
    readNow: string;
    checkNowFailed: string;
    checkNowPaused: string;
    /** `computer` is null where its name isn't known. */
    checkNowOffline: (params: Readonly<{ computer: string | null }>) => string;
    checkNowUnsupported: string;
    /** Written at the limit's line on the chart. */
    limitMark: (params: Limit) => string;
    /** After a change on the check's own page. */
    savedCounts: string;
}>;

export function createViewCheckTranslations(copy: ViewCheckCopy) {
    return { viewChecks: copy };
}
