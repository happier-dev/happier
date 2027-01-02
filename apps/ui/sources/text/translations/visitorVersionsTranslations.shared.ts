import { fillTranslation, type CountedTranslation } from './fillTranslation';

/** Tests with visitors and feature flags in Insights (plans agents-at-work 14 and 15). */
export type VisitorVersionsCopy = Readonly<{
    openDesign: string;
    linkSession: string;
    linkPullRequest: string;
    linkRelease: string;
    linkSessionNamed: string;
    linkReleaseNamed: string;
    putOnlineHidden: string;
    nextMergeFirst: string;
    nextMerged: string;
    nextOnline: string;
    nextOnlineRelease: string;
    nextGoingOnline: string;
    nextNotOnline: string;
    nextFailed: string;
    nextNewerFailed: string;
    nextOnlineNotRead: string;
    nextOnlineAsks: string;
    seeWhatHappened: string;
    onlyYouSee: string;
    seeItOnline: string;
    startOnlyWhereOnline: string;
    nextClosed: string;
    nextNotRead: string;
    openDeployments: string;
    buildAgain: string;
    tests: string;
    flags: string;
    events: string;
    newTest: string;
    newFlag: string;
    firstTest: string;
    testsEmptyTitle: string;
    testsEmptyBody: string;
    flagsEmptyTitle: string;
    flagsEmptyBody: string;
    flagsPurpose: string;
    flagsProtect: string;
    posthogTitle: string;
    posthogNotChosen: string;
    posthogChosen: string;
    posthogNoAccount: string;
    posthogConnect: string;
    posthogConnectAnother: string;
    posthogAccount: string;
    posthogChooseProject: string;
    posthogLoading: string;
    posthogSilent: string;
    posthogAccountsAway: string;
    posthogNoProjects: string;
    posthogSomeMissing: string;
    posthogNone: string;
    posthogChosenBy: string;
    posthogNotSaved: string;
    posthogNotSavedRest: string;
    connectedTitle: string;
    connectedChange: string;
    connectedLook: string;
    connectedNotConnected: string;
    connectedNoAccess: string;
    connectedEmpty: string;
    connectedRules: string;
    connectedDecidedThere: string;
    connectedFoot: string;
    connectedOpen: string;
    test: string;
    production: string;
    waitsForStart: string;
    running: string;
    planned: string;
    done: string;
    today: string;
    before: string;
    original: string;
    yourVisitors: string;
    nobody: string;
    everybody: string;
    everybodyElse: string;
    onlyBeforeStart: string;
    share: string;
    shareTakingPart: string;
    ofHundred: string;
    byName: string;
    onlyUs: string;
    us: string;
    giveUs: string;
    giveUsAnd: string;
    pullUs: string;
    pullUsChosen: string;
    lookFirst: string;
    openToLook: string;
    openOnce: string;
    whyTeam: string;
    start: string;
    startTitle: string;
    startNow: string;
    startAnyway: string;
    stop: string;
    stopTitle: string;
    stopBody: string;
    stopKeep: string;
    stopNote: string;
    startedAt: string;
    readyLine: string;
    runningUntil: string;
    stoppedTitle: string;
    stoppedLine: string;
    tryAgain: string;
    stepMade: string;
    stepRunning: string;
    stepDecided: string;
    keepsTheirs: string;
    notCounted: string;
    countedCloseUnavailable: string;
    filterReadable: string;
    filterCountAll: string;
    filterByHand: string;
    filterNotStarted: string;
    byHandNote: string;
    byHandBack: string;
    closePending: string;
    closePendingBody: string;
    closeAway: string;
    closeAwayBody: string;
    closeOff: string;
    closeIncomplete: string;
    closeNone: string;
    turnOnInsights: string;
    noRight: string;
    noRightNothing: string;
    changedMeanwhile: string;
    unavailable: string;
    failed: string;
    answerLost: string;
    asksFirst: string;
    openApproval: string;
    turnOff: string;
    off: string;
    offLine: string;
    offLineServer: string;
    giveTo: string;
    giveEverybody: string;
    giveNobody: string;
    giveChosen: string;
    pullEverybody: string;
    everybodyNow: string;
    pageNotOpened: string;
    pullNobody: string;
    pullShare: string;
    pullBack: string;
    onlyChosen: string;
    chosen: string;
    whoSees: string;
    lastAskedToday: string;
    lastAskedYesterday: string;
    notSeenYet: string;
    testDecides: string;
    testDecidesUntil: string;
    openTest: string;
    environment: string;
    sharesLabel: string;
    evenly: string;
    device: string;
    missing: string;
    copyToProduction: string;
    inTest: string;
    offInTest: string;
    offFor: string;
    offForLine: string;
    offTestRuns: string;
    offBackThese: string;
    offBackAll: string;
    startOffNow: string;
    startOffRest: string;
    /** Two wordings of one button, shown while there is no test yet. */
    sampleToday: string;
    sampleNew: string;
    ofHundredPlain: string;
    ofHundredSoFar: string;
    soFar: string;
    perVisitor: string;
    perVisitorSoFar: string;
    noNumbersYet: string;
    people: string;
    rangePeople: string;
    countRange: string;
    fromRange: string;
    resWinner: string;
    resWinners: string;
    resClose: string;
    resFew: string;
    resNobody: string;
    descNobody: string;
    descFewNone: string;
    resLimitOpen: string;
    resLimitBroken: string;
    resUneven: string;
    resDisplay: string;
    resMissing: string;
    resOrder: string;
    descBetter: string;
    descClose: string;
    descFew: string;
    descWinners: string;
    descLimitOpen: string;
    descLimitBroken: string;
    descUneven: string;
    descDisplay: string;
    descMissing: string;
    descOrder: string;
    gapAllowance: string;
    gapRetention: string;
    gapAway: string;
    gapRollback: string;
    gapMove: string;
    gapRefused: string;
    untilYouChoose: string;
    keep: string;
    keepAnyway: string;
    stay: string;
    round: string;
    designNotOpened: string;
    tryLater: string;
    roundByHand: string;
    chosenTitle: string;
    stayedTitle: string;
    factSeen: string;
    daysGone: string;
    startsOn: string;
    untilStart: string;
    justStarted: string;
    untilWithResult: string;
    lastVisitorsLine: string;
    visitorsPerWeek: string;
    eachVisitors: string;
    changePage: string;
    newUntilYouChoose: string;
    wholeEnds: string;
    noTimeAnew: string;
    closePendingNew: string;
    closeAwayNew: string;
    overKeepsVersions: string;
    overKeepsToEnd: string;
    afterLastDayWhole: string;
    afterLastDayToEnd: string;
    checksLimits: string;
    descBetterLeast: string;
    descCloseLeast: string;
    descFewLeast: string;
    eachVisitorsLeast: string;
    keptName: string;
    noDifference: string;
    stoppedRow: string;
    oldVersionInCode: string;
    newVersionInCode: string;
    newVersionsInCode: string;
    takeItOut: string;
    takeThemOut: string;
    readyRow: string;
    stepDesigns: string;
    stepBuilt: string;
    stepHidden: string;
    peopleSoFar: string;
    firstVisitors: string;
    afterLastDay: string;
    afterLastDayResults: string;
    /** What comes back after a test, inside “visitors get …” and “everybody sees …”. */
    backOriginal: string;
    backToday: string;
    backKept: string;
    clearlyBetter: string;
    clearlyBetterWhen: string;
    keptByResults: string;
    keptByResultsPlain: string;
    withinLimits: string;
    changeIt: string;
    changeSharesHint: string;
    shareHint: string;
    stopHint: string;
    pause: string;
    pauseHint: string;
    goOn: string;
    goOnHint: string;
    paused: string;
    pausedLine: string;
    stillEnds: string;
    histPaused: string;
    histResumed: string;
    overUntilYouChoose: string;
    moreAWeek: string;
    moreIfItStays: string;
    stoppedAfter: string;
    goBack: string;
    youChose: string;
    withoutRelease: string;
    valueStays: string;
    valueStaysBody: string;
    oneLeftInCode: string;
    leftInCode: string;
    oneLeftInCodeBody: string;
    leftInCodeBody: string;
    lookAtIt: string;
    openPagesLater: string;
    everybodySince: string;
    oldInCode: string;
    oldOneInCode: string;
    lastAskedIn: string;
    tryHint: string;
    closedOthers: string;
    ask: string;
    asked: string;
    askThem: string;
    askedThem: string;
    decidedNotice: string;
    decidedNoticeUnnamed: string;
    decidedNoticeBody: string;
    questionNotice: string;
    questionNoticeUnnamed: string;
    questionNoticeBody: string;
    questionNoticeBodyHere: string;
    stripedDays: string;
    timeNotOver: string;
    nothingCame: string;
    someUncounted: CountedTranslation<{ people: string }>;
    nobodyCounted: string;
    notComplete: string;
    theSame: string;
    slowerBy: string;
    fasterBy: string;
    moreBy: string;
    fewerBy: string;
    canBeChance: string;
    somewhereBetween: string;
    firstNumbers: string;
    phonesWere: string;
    computersWere: string;
    groupChance: string;
    groupNoAnswer: string;
    decides: string;
    toLookAt: string;
    measureTitle: string;
    lessIsBetter: string;
    byDayGiven: string;
    notWhatDecides: string;
    whoLabel: string;
    phones: string;
    computers: string;
    tablets: string;
    rangeOnly: string;
    fewerVisitors: string;
    moreVisitors: string;
    stayedWithin: string;
    gotWorse: string;
    notRuledOut: string;
    limitsToday: string;
    limitsBefore: string;
    limitVerdict: string;
    ofHundredVisitors: string;
    goesOn: string;
    backToShare: string;
    backToEverybody: string;
    backToUs: string;
    backToChosen: string;
    backToNobody: string;
    histStepsEnded: string;
    goesOnWhen: string;
    whenMe: string;
    whenDay: string;
    whenLabel: string;
    whenDayHint: string;
    guardIf: string;
    guardThenAll: string;
    guardThenShare: string;
    guardNone: string;
    guardNamed: string;
    guardNobody: string;
    guardSawNone: string;
    guardDidNone: string;
    guardOld: string;
    guardLabel: string;
    guardErrors: string;
    guardOnlyErrors: string;
    guardFirst: string;
    guardNothing: string;
    guardNothingHint: string;
    uncountedStays: string;
    uncountedStaysAuto: string;
    guardInsightsOff: string;
    guardDays: CountedTranslation;
    guardSince: string;
    guardOnly: string;
    guardCount: string;
    guardShare: string;
    guardNoNumber: string;
    guardTooFew: string;
    guardNotSeen: string;
    guardGap: string;
    guardAway: string;
    guardStays: string;
    guardLooks: string;
    guardFirstLook: string;
    guardAfterTest: string;
    guardErrorsRose: string;
    guardGotWorse: string;
    guardBackAll: string;
    guardBackShare: string;
    guardLookInto: string;
    guardHappened: string;
    guardNew: string;
    guardOldSide: string;
    guardSaw: string;
    guardDid: string;
    guardWhy: string;
    histGuard: string;
    histGuardShare: string;
    guardPrompt: string;
    guardGapPrompt: string;
    stepCheckAway: string;
    stepCheckOnComputer: string;
    stepCheckOnSomeComputer: string;
    stepCheckNeedsHome: string;
    guardNotice: string;
    guardNoticeBody: string;
    releaseGapChecking: string;
    releaseGapNone: string;
    releaseGapOne: string;
    releaseGapTest: string;
    releaseGapMany: CountedTranslation;
    releaseGapLine: string;
    releaseGapLineTest: string;
    releaseGapUnknown: CountedTranslation;
    releaseGapUnavailable: string;
    unversionedGoal: CountedTranslation;
    unversionedLimit: CountedTranslation;
    unversionedAnswer: CountedTranslation<{ event: string }>;
    unversionedAsk: string;
    unversionedPrompt: string;
    eventVersionPrompt: string;
    asNow: string;
    newNumber: string;
    numberLess: string;
    numberMore: string;
    numberDraft: string;
    smallNumbers: string;
    twoWeeks: string;
    tryTitle: string;
    tryTitlePlain: string;
    tryWhere: string;
    tryWhereTest: string;
    tryKeeps: string;
    tryUsToo: string;
    tryTheyToo: string;
    tryAnswer: string;
    tryHalf: string;
    tryFew: string;
    tryLetIn: string;
    tryTestOnly: string;
    tryNote: string;
    moreThanNow: string;
    fewerThanNow: string;
    sameAsNow: string;
    tryUncounted: string;
    tryUncountedBody: string;
    tryUncountedFlag: string;
    tryElsewhere: string;
    startNothing: string;
    startNoRight: string;
    canGoOne: string;
    canGoLong: string;
    canGoLongOne: string;
    removeAll: string;
    removeOne: string;
    unchangedOne: string;
    leftSince: string;
    asItIsSince: string;
    hasItSince: string;
    showAllCount: string;
    moreHere: CountedTranslation;
    moreHereWhy: string;
    daysLeft: CountedTranslation;
    keptVersion: string;
    noDifferenceShort: string;
    filterApp: string;
    filterClear: string;
    appWebsite: string;
    appPhone: string;
    appServer: string;
    staysOnPurpose: string;
    canGoShort: string;
    unchangedShort: string;
    atMostHead: string;
    notShown: string;
    notShownBody: string;
    devices: string;
    sources: string;
    pages: string;
    deviceKind: string;
    browser: string;
    system: string;
    cameFrom: string;
    campaign: string;
    cameInOn: string;
    wentOnTo: string;
    typedIn: string;
    noCampaign: string;
    leftSite: string;
    notKnown: string;
    partsGone: string;
    partsUnavailable: string;
    partsEmpty: string;
    openInProduct: string;
    onTheWay: string;
    sawPage: string;
    behindNotKept: string;
    oneTest: string;
    oneVersion: string;
    wayNote: string;
    previousVersion: string;
    nextVersion: string;
    furtherGoals: string;
    limitNumber: string;
    furtherGoalNumber: string;
    notStartedNumbers: string;
    tellAnswer: string;
    tellWorse: string;
    tellFew: string;
    tellWorseHow: string;
    tellAnswerWhen: string;
    tellNothing: string;
    tellWhere: string;
    tellOn: string;
    tellSaved: string;
    tellOff: string;
    resultNotice: string;
    resultNoticeOver: string;
    resultNoticeWorse: string;
    resultNoticeWorseBody: string;
    resultNoticeFew: string;
    resultNoticeFewBody: string;
    sharesHint: string;
    anewFresh: string;
    anewDates: string;
    anewPeople: string;
    anewPauseEnds: string;
    startedAnew: string;
    sharesSaved: string;
    writesPending: string;
    numbersAway: string;
    roundApart: string;
    roundApartBody: string;
    checkBelow: string;
    checkAbove: string;
    checkOff: string;
    checkPeople: string;
    checkEvents: string;
    chance: string;
    chanceUntil: string;
    newUntilHere: string;
    newAfterPhone: string;
    theResult: string;
    allNumbers: string;
    goalSentence: string;
    goalSentenceOften: string;
    thePage: string;
    theVersion: string;
    withinDay: string;
    withinDays: string;
    goal: string;
    searchEvents: string;
    perWeek: string;
    addEvent: string;
    addEventBody: string;
    whatCounted: string;
    pointAtIt: string;
    pointAtItBody: string;
    orSayIt: string;
    sayEvent: string;
    countedOne: string;
    drawnAsk: string;
    drawnSending: string;
    drawnTotal: string;
    drawnPay: string;
    onlyServer: string;
    onlyServerBody: string;
    pressedPay: string;
    moneyThere: string;
    serverAdds: string;
    ordinaryChange: string;
    letAgentAdd: string;
    countOnServerPrompt: string;
    countInCodePrompt: string;
    countLabel: string;
    countOnce: string;
    countOften: string;
    withinLabel: string;
    onlyWhen: string;
    anyOfThem: string;
    lengthReading: string;
    lengthUnknown: string;
    lengthPick: string;
    lengthFirst: string;
    goalFirst: string;
    lengthLong: string;
    lengthDates: string;
    lengthShorter: string;
    howSmall: string;
    insteadOf: string;
    forEach: string;
    hairBetter: string;
    lotBetter: string;
    smallerTakesMore: string;
    startAndRun: string;
    startsNow: string;
    howLong: string;
    asLongAsNeeded: string;
    onlyOneNew: string;
    countInstead: string;
    lineWho: string;
    whoSentence: string;
    takePartOfHundred: string;
    takePartGroup: string;
    takePartGroupOfHundred: string;
    allOfThem: string;
    spreadEven: string;
    withEverybody: string;
    peopleOnPhones: string;
    peopleOnComputers: string;
    peopleFrom: string;
    peopleTypedIn: string;
    peopleFromCampaign: string;
    comesFrom: string;
    comesTypedIn: string;
    comesFromCampaign: string;
    scopedPeople: string;
    scopedPhones: string;
    scopedComputers: string;
    scopedShare: string;
    scopedWith: string;
    scopedInGroup: string;
    scopedAlsoInGroup: string;
    scopedOnPhones: string;
    scopedOnComputers: string;
    scopedFrom: string;
    scopedTypedIn: string;
    scopedFromCampaign: string;
    moreSources: string;
    moreCampaigns: string;
    appGroup: string;
    halfOfThem: string;
    halfOfThemBody: string;
    goalSentenceAmount: string;
    theMost: string;
    theLeast: string;
    countAmount: string;
    countedIn: string;
    plainNumbers: string;
    lengthCantTell: string;
    chooseLength: string;
    wholeWeeks: string;
    wholeWeeksBody: string;
    otherDates: string;
    untilAndResult: string;
    lengthDatesFrom: string;
    whyVisitors: string;
    fewNew: string;
    lineAlso: string;
    nothingElse: string;
    lineLimits: string;
    limitsCard: string;
    somethingElse: string;
    atMostFewer: string;
    atMostMore: string;
    atMostSlower: string;
    lineEnd: string;
    youChoose: string;
    youChooseBody: string;
    byResults: string;
    byResultsBody: string;
    lineKnow: string;
    deviceShort: string;
    knowEnd: string;
    newGetToday: string;
    knowMessage: string;
    knowNumbers: string;
    knowRobots: string;
    knowOwn: string;
    knowFirst: string;
    overlap: string;
    limitTooFew: string;
    keepsTooShort: string;
    newOne: string;
    all: string;
    askAgent: string;
    canGoBody: string;
    changeValue: string;
    closePile: string;
    everybodySeesIt: string;
    filterPerson: string;
    filterState: string;
    histCreated: string;
    histKept: string;
    histOff: string;
    histOther: string;
    histStarted: string;
    histStopped: string;
    histValue: string;
    inTheCode: string;
    keepOnPurpose: string;
    keptOnPurpose: string;
    noFlagFound: string;
    nobodySeesIt: string;
    notANumber: string;
    notInCode: string;
    removeFromCode: string;
    removePrompt: string;
    askPrompt: string;
    onThePage: string;
    changeOnPage: string;
    lookAsVisitor: string;
    lookAsThey: string;
    keptHere: string;
    everybodyOnPage: string;
    compareToday: string;
    makePartOfCode: string;
    partOfCodeSub: string;
    partOfCodeBody: string;
    partOfCodeNote: string;
    leaveAsItIs: string;
    doIt: string;
    staysOnPage: string;
    staysOnPageBody: string;
    partOfCodePrompt: string;
    partOfCodeRefused: string;
    partOfCodeAway: string;
    searchFlags: string;
    seeThem: string;
    showAll: string;
    showAllFlags: string;
    someSeeIt: string;
    somebody: string;
    somebodyAdd: string;
    somebodyBody: string;
    somebodyElse: string;
    appKey: string;
    appKeyPurpose: string;
    appKeyStays: string;
    appKeyName: string;
    appKeyReady: string;
    appKeyOnce: string;
    appKeyCopy: string;
    appKeyStep: string;
    appKeyCopyCode: string;
    appKeyNew: string;
    appKeyMake: string;
    appGroups: string;
    appGroupsLine: string;
    appGroupsSetUp: string;
    tryWithVisitors: string;
    waitsForYou: string;
    whoChanged: string;
    whyAnybody: string;
    whyEverybody: string;
    whyNoRule: string;
    whyOff: string;
    whyOffOutsideTest: string;
    whyPage: string;
    whyPerson: string;
    whyPersonId: string;
    whyGroups: string;
    whySomebody: string;
    whyTest: string;
    whyThis: string;
    takeOut: string;
    whyGroup: string;
    whyRan: string;
    canGo: string;
    quietFor: string;
    chooseTitle: string;
    keepNowTitle: string;
    keepNowBody: string;
    stayNowTitle: string;
    stayNowBody: string;
    runsWith: string;
    notPublished: string;
    pagesKeptTitle: string;
    pagesKeptBody: string;
    draftPurpose: string;
    draftTitle: string;
    draftSentence: string;
    draftName: string;
    draftChangedMeanwhile: string;
    notRead: string;
    groupsNotRead: string;
    unchanged: string;
    whyShare: string;
    closedTitle: string;
    closedAsk: string;
    closedAskSeveral: string;
    closedAskAnybody: string;
    closedShort: string;
    eventsPurpose: string;
    eventsEmptyTitle: string;
    eventsEmptyBody: string;
    noEventFound: string;
    countsFromNow: string;
    firstComes: string;
    noneThisWeek: string;
    pointAgain: string;
    searchTests: string;
    noTestFound: string;
    audienceNow: string;
    audienceThen: string;
    chosenKeep: string;
    staysAsIs: string;
    removalTitle: string;
    removalBody: string;
    removalNote: string;
    removalGo: string;
    codeAway: string;
    lastOne: string;
    usedMore: string;
    partMissing: string;
    partMissed: string;
    eventPageview: string;
    partGone: string;
    firstArrived: string;
    useInTest: string;
    testCount: string;
    eventsEmptyCode: string;
    eventsSomeMissing: string;
    eventsOlder: string;
    eventsOlderBody: string;
    eventsOff: string;
    changeShares: string;
    changeSharesBody: string;
    startAnew: string;
    anewTitle: string;
    anewBody: string;
    tellMe: string;
    shareTest: string;
}>;

export function createVisitorVersionsTranslations(copy: VisitorVersionsCopy) {
    return {
        visitorVersions: {
            ...copy,
            share: fillTranslation<{ percent: string }>(copy.share),
            shareTakingPart: fillTranslation<{ percent: string }>(copy.shareTakingPart),
            posthogNotChosen: fillTranslation<{ environment: string }>(copy.posthogNotChosen),
            posthogChosenBy: fillTranslation<{ name: string }>(copy.posthogChosenBy),
            connectedNoAccess: fillTranslation<{ project: string }>(copy.connectedNoAccess),
            ofHundred: fillTranslation<{ count: number | string }>(copy.ofHundred),
            startedAt: fillTranslation<{ when: string }>(copy.startedAt),
            runningUntil: fillTranslation<{ last: string; result: string }>(copy.runningUntil),
            stoppedLine: fillTranslation<{ when: string; version: string }>(copy.stoppedLine),
            giveTo: fillTranslation<{ count: number }>(copy.giveTo),
            ask: fillTranslation<{ name: string }>(copy.ask),
            asked: fillTranslation<{ name: string }>(copy.asked),
            decidedNotice: fillTranslation<{ name: string; change: string }>(copy.decidedNotice),
            decidedNoticeUnnamed: fillTranslation<{ change: string }>(copy.decidedNoticeUnnamed),
            decidedNoticeBody: copy.decidedNoticeBody,
            questionNotice: fillTranslation<{ name: string; change: string }>(copy.questionNotice),
            questionNoticeUnnamed: fillTranslation<{ change: string }>(copy.questionNoticeUnnamed),
            questionNoticeBody: fillTranslation<{ environment: string }>(copy.questionNoticeBody),
            stillEnds: fillTranslation<{ day: string }>(copy.stillEnds),
            giveUsAnd: fillTranslation<{ name: string }>(copy.giveUsAnd),
            pullShare: fillTranslation<{ count: number }>(copy.pullShare),
            testDecides: fillTranslation<{ environment: string }>(copy.testDecides),
            testDecidesUntil: fillTranslation<{ environment: string; when: string }>(copy.testDecidesUntil),
            appKeyStays: fillTranslation<{ environment: string }>(copy.appKeyStays),
            appKeyName: fillTranslation<{ environment: string }>(copy.appKeyName),
            environment: fillTranslation<{ name: string }>(copy.environment),
            filterReadable: fillTranslation<{ condition: string }>(copy.filterReadable),
            sharesLabel: fillTranslation<{ left: string; right: string }>(copy.sharesLabel),
            noRight: fillTranslation<{ environment: string }>(copy.noRight),
            whoSees: fillTranslation<{ name: string }>(copy.whoSees),
            people: fillTranslation<{ people: string }>(copy.people),
            rangePeople: fillTranslation<{ low: string; high: string; people: string }>(copy.rangePeople),
            countRange: fillTranslation<{ count: string; people: string; low: string; high: string }>(copy.countRange),
            fromRange: fillTranslation<{ people: string; low: string; high: string }>(copy.fromRange),
            linkSessionNamed: fillTranslation<{ title: string }>(copy.linkSessionNamed),
            linkReleaseNamed: fillTranslation<{ title: string }>(copy.linkReleaseNamed),
            nextOnlineRelease: fillTranslation<{ title: string }>(copy.nextOnlineRelease),
            resWinner: fillTranslation<{ version: string }>(copy.resWinner),
            resWinners: fillTranslation<{ versions: string }>(copy.resWinners),
            resLimitOpen: fillTranslation<{ version: string }>(copy.resLimitOpen),
            resLimitBroken: fillTranslation<{ version: string }>(copy.resLimitBroken),
            resDisplay: fillTranslation<{ version: string }>(copy.resDisplay),
            descBetter: fillTranslation<{ goal: string; now: string; before: string; people: string }>(copy.descBetter),
            descClose: fillTranslation<{ goal: string; now: string; before: string; people: string }>(copy.descClose),
            descFew: fillTranslation<{ people: string }>(copy.descFew),
            descWinners: fillTranslation<{ version: string }>(copy.descWinners),
            descLimitOpen: fillTranslation<{ limit: string }>(copy.descLimitOpen),
            descLimitBroken: fillTranslation<{ limit: string }>(copy.descLimitBroken),
            gapAllowance: fillTranslation<{ since: string }>(copy.gapAllowance),
            gapRetention: fillTranslation<{ since: string }>(copy.gapRetention),
            gapAway: fillTranslation<{ since: string }>(copy.gapAway),
            gapRollback: fillTranslation<{ since: string }>(copy.gapRollback),
            gapMove: fillTranslation<{ since: string }>(copy.gapMove),
            gapRefused: fillTranslation<{ since: string }>(copy.gapRefused),
            keep: fillTranslation<{ version: string }>(copy.keep),
            keepAnyway: fillTranslation<{ version: string }>(copy.keepAnyway),
            round: fillTranslation<{ version: string }>(copy.round),
            chosenTitle: fillTranslation<{ version: string }>(copy.chosenTitle),
            factSeen: fillTranslation<{ who: string }>(copy.factSeen),
            chanceUntil: fillTranslation<{ result: string }>(copy.chanceUntil),
            goalSentence: fillTranslation<{ thing: string; goal: string; time: string }>(copy.goalSentence),
            goalSentenceOften: fillTranslation<{ thing: string; goal: string; time: string }>(copy.goalSentenceOften),
            withinDays: fillTranslation<{ words: string; days: string }>(copy.withinDays),
            perWeek: fillTranslation<{ count: string }>(copy.perWeek),
            onlyWhen: fillTranslation<{ condition: string }>(copy.onlyWhen),
            lengthLong: fillTranslation<{ time: string }>(copy.lengthLong),
            lengthDates: fillTranslation<{ last: string; result: string }>(copy.lengthDates),
            insteadOf: fillTranslation<{ before: string }>(copy.insteadOf),
            smallerTakesMore: fillTranslation<{ people: string }>(copy.smallerTakesMore),
            startAndRun: fillTranslation<{ start: string; time: string }>(copy.startAndRun),
            countInstead: fillTranslation<{ goal: string }>(copy.countInstead),
            whoSentence: fillTranslation<{ who: string; part: string }>(copy.whoSentence),
            takePartOfHundred: fillTranslation<{ count: number }>(copy.takePartOfHundred),
            takePartGroup: fillTranslation<{ group: string }>(copy.takePartGroup),
            takePartGroupOfHundred: fillTranslation<{ group: string; count: number }>(copy.takePartGroupOfHundred),
            peopleFrom: fillTranslation<{ source: string }>(copy.peopleFrom),
            peopleFromCampaign: fillTranslation<{ campaign: string }>(copy.peopleFromCampaign),
            comesFrom: fillTranslation<{ source: string }>(copy.comesFrom),
            comesFromCampaign: fillTranslation<{ campaign: string }>(copy.comesFromCampaign),
            scopedShare: fillTranslation<{ count: number }>(copy.scopedShare),
            scopedWith: fillTranslation<{ who: string; condition: string }>(copy.scopedWith),
            scopedInGroup: fillTranslation<{ group: string }>(copy.scopedInGroup),
            scopedAlsoInGroup: fillTranslation<{ group: string }>(copy.scopedAlsoInGroup),
            scopedFrom: fillTranslation<{ source: string }>(copy.scopedFrom),
            scopedFromCampaign: fillTranslation<{ campaign: string }>(copy.scopedFromCampaign),
            goalSentenceAmount: fillTranslation<{ thing: string; most: string; number: string; goal: string; time: string }>(copy.goalSentenceAmount),
            countedIn: fillTranslation<{ unit: string }>(copy.countedIn),
            untilAndResult: fillTranslation<{ last: string; result: string }>(copy.untilAndResult),
            lengthDatesFrom: fillTranslation<{ start: string; last: string; result: string }>(copy.lengthDatesFrom),
            whyVisitors: fillTranslation<{ who: string }>(copy.whyVisitors),
            atMostFewer: fillTranslation<{ value: string }>(copy.atMostFewer),
            atMostMore: fillTranslation<{ value: string }>(copy.atMostMore),
            atMostSlower: fillTranslation<{ value: string }>(copy.atMostSlower),
            overlap: fillTranslation<{ name: string }>(copy.overlap),
            limitNumber: fillTranslation<{ number: string }>(copy.limitNumber),
            furtherGoalNumber: fillTranslation<{ number: string }>(copy.furtherGoalNumber),
            limitTooFew: fillTranslation<{ limit: string; can: string }>(copy.limitTooFew),
            keepsTooShort: fillTranslation<{ time: string }>(copy.keepsTooShort),
            closedTitle: fillTranslation<{ environment: string }>(copy.closedTitle),
            closedAsk: fillTranslation<{ names: string; environment: string }>(copy.closedAsk),
            closedAskSeveral: fillTranslation<{ names: string; environment: string }>(copy.closedAskSeveral),
            lastOne: fillTranslation<{ when: string }>(copy.lastOne),
            usedMore: fillTranslation<{ count: number }>(copy.usedMore),
            testCount: fillTranslation<{ count: number }>(copy.testCount),
            partMissing: fillTranslation<{ address: string; when: string }>(copy.partMissing),
            partMissed: fillTranslation<{ address: string; when: string }>(copy.partMissed),
            takeOut: fillTranslation<{ name: string }>(copy.takeOut),
            whyGroup: fillTranslation<{ group: string }>(copy.whyGroup),
            whyRan: fillTranslation<{ when: string }>(copy.whyRan),
            removePrompt: fillTranslation<{ flags: string }>(copy.removePrompt),
            askPrompt: fillTranslation<{ flags: string }>(copy.askPrompt),
            partOfCodePrompt: fillTranslation<{ name: string; key: string; path: string }>(copy.partOfCodePrompt),
            offFor: fillTranslation<{ who: string }>(copy.offFor),
            offForLine: fillTranslation<{ who: string }>(copy.offForLine),
            canGo: fillTranslation<{ count: string }>(copy.canGo),
            quietFor: fillTranslation<{ days: number }>(copy.quietFor),
            keepNowTitle: fillTranslation<{ version: string }>(copy.keepNowTitle),
            keepNowBody: fillTranslation<{ version: string }>(copy.keepNowBody),
            runsWith: fillTranslation<{ who: string }>(copy.runsWith),
            pagesKeptTitle: fillTranslation<{ environment: string }>(copy.pagesKeptTitle),
            pagesKeptBody: fillTranslation<{ environment: string }>(copy.pagesKeptBody),
            draftPurpose: fillTranslation<{ environment: string }>(copy.draftPurpose),
            unchanged: fillTranslation<{ count: string }>(copy.unchanged),
            daysGone: fillTranslation<{ gone: string | number; all: string | number }>(copy.daysGone),
            startsOn: fillTranslation<{ day: string }>(copy.startsOn),
            untilWithResult: fillTranslation<{ last: string }>(copy.untilWithResult),
            lastVisitorsLine: fillTranslation<{ last: string; result: string; version: string }>(copy.lastVisitorsLine),
            visitorsPerWeek: fillTranslation<{ count: string | number }>(copy.visitorsPerWeek),
            eachVisitors: fillTranslation<{ people: string }>(copy.eachVisitors),
            noTimeAnew: fillTranslation<{ end: string }>(copy.noTimeAnew),
            wholeEnds: fillTranslation<{ end: string }>(copy.wholeEnds),
            overKeepsToEnd: fillTranslation<{ end: string; version: string }>(copy.overKeepsToEnd),
            overKeepsVersions: fillTranslation<{ end: string; version: string }>(copy.overKeepsVersions),
            afterLastDayToEnd: fillTranslation<{ last: string; end: string; version: string }>(copy.afterLastDayToEnd),
            afterLastDayWhole: fillTranslation<{ last: string; end: string; version: string }>(copy.afterLastDayWhole),
            checksLimits: fillTranslation<{ limits: string }>(copy.checksLimits),
            descBetterLeast: fillTranslation<{ goal: string; now: string; before: string; people: string }>(copy.descBetterLeast),
            descCloseLeast: fillTranslation<{ goal: string; now: string; before: string; people: string }>(copy.descCloseLeast),
            descFewLeast: fillTranslation<{ people: string }>(copy.descFewLeast),
            eachVisitorsLeast: fillTranslation<{ people: string }>(copy.eachVisitorsLeast),
            keptName: fillTranslation<{ name: string }>(copy.keptName),
            peopleSoFar: fillTranslation<{ people: string }>(copy.peopleSoFar),
            afterLastDay: fillTranslation<{ last: string; version: string }>(copy.afterLastDay),
            afterLastDayResults: fillTranslation<{ last: string; version: string }>(copy.afterLastDayResults),
            stopBody: fillTranslation<{ version: string }>(copy.stopBody),
            stopHint: fillTranslation<{ version: string }>(copy.stopHint),
            closePendingBody: fillTranslation<{ version: string }>(copy.closePendingBody),
            closeAwayBody: fillTranslation<{ version: string }>(copy.closeAwayBody),
            untilYouChoose: fillTranslation<{ version: string }>(copy.untilYouChoose),
            knowEnd: fillTranslation<{ version: string }>(copy.knowEnd),
            newGetToday: fillTranslation<{ version: string }>(copy.newGetToday),
            youChooseBody: fillTranslation<{ version: string }>(copy.youChooseBody),
            newUntilYouChoose: fillTranslation<{ version: string }>(copy.newUntilYouChoose),
            closePendingNew: fillTranslation<{ version: string }>(copy.closePendingNew),
            closeAwayNew: fillTranslation<{ version: string }>(copy.closeAwayNew),
            overUntilYouChoose: fillTranslation<{ version: string }>(copy.overUntilYouChoose),
            byResultsBody: fillTranslation<{ version: string }>(copy.byResultsBody),
            clearlyBetter: fillTranslation<{ version: string }>(copy.clearlyBetter),
            keptByResults: fillTranslation<{ version: string }>(copy.keptByResults),
            keptByResultsPlain: fillTranslation<{ version: string }>(copy.keptByResultsPlain),
            withinLimits: fillTranslation<{ limits: string }>(copy.withinLimits),
            moreAWeek: fillTranslation<{ count: string | number }>(copy.moreAWeek),
            moreIfItStays: fillTranslation<{ goal: string; count: string | number }>(copy.moreIfItStays),
            stoppedAfter: fillTranslation<{ gone: string | number; all: string | number; version: string }>(copy.stoppedAfter),
            youChose: fillTranslation<{ version: string }>(copy.youChose),
            valueStays: fillTranslation<{ version: string }>(copy.valueStays),
            leftInCode: fillTranslation<{ count: string | number }>(copy.leftInCode),
            everybodySince: fillTranslation<{ when: string }>(copy.everybodySince),
            oldInCode: fillTranslation<{ name: string }>(copy.oldInCode),
            lastAskedIn: fillTranslation<{ environment: string }>(copy.lastAskedIn),
            closedOthers: fillTranslation<{ environment: string }>(copy.closedOthers),
            slowerBy: fillTranslation<{ amount: string }>(copy.slowerBy),
            fasterBy: fillTranslation<{ amount: string }>(copy.fasterBy),
            moreBy: fillTranslation<{ amount: string }>(copy.moreBy),
            fewerBy: fillTranslation<{ amount: string }>(copy.fewerBy),
            somewhereBetween: fillTranslation<{ high: string; low: string }>(copy.somewhereBetween),
            phonesWere: fillTranslation<{ before: string; now: string; version: string }>(copy.phonesWere),
            computersWere: fillTranslation<{ before: string; now: string; version: string }>(copy.computersWere),
            measureTitle: fillTranslation<{ goal: string; per: string }>(copy.measureTitle),
            rangeOnly: fillTranslation<{ high: string; low: string }>(copy.rangeOnly),
            fewerVisitors: fillTranslation<{ amount: string }>(copy.fewerVisitors),
            moreVisitors: fillTranslation<{ amount: string }>(copy.moreVisitors),
            limitsToday: fillTranslation<{ version: string }>(copy.limitsToday),
            limitsBefore: fillTranslation<{ version: string }>(copy.limitsBefore),
            limitVerdict: fillTranslation<{ limit: string; verdict: string }>(copy.limitVerdict),
            anewDates: fillTranslation<{ before: string; end: string; result: string }>(copy.anewDates),
            anewPeople: fillTranslation<{ people: string }>(copy.anewPeople),
            roundApart: fillTranslation<{ from: string; to: string }>(copy.roundApart),
            roundApartBody: fillTranslation<{ people: string }>(copy.roundApartBody),
            checkBelow: fillTranslation<{ goal: string; limit: string }>(copy.checkBelow),
            checkAbove: fillTranslation<{ goal: string; limit: string }>(copy.checkAbove),
            checkOff: fillTranslation<{ goal: string }>(copy.checkOff),
            checkPeople: fillTranslation<{ environment: string }>(copy.checkPeople),
            checkEvents: fillTranslation<{ environment: string }>(copy.checkEvents),
            tellWorseHow: fillTranslation<{ limits: string }>(copy.tellWorseHow),
            tellAnswerWhen: fillTranslation<{ day: string }>(copy.tellAnswerWhen),
            resultNotice: fillTranslation<{ change: string }>(copy.resultNotice),
            resultNoticeWorse: fillTranslation<{ change: string }>(copy.resultNoticeWorse),
            resultNoticeFew: fillTranslation<{ change: string }>(copy.resultNoticeFew),
            whyShare: fillTranslation<{ count: number }>(copy.whyShare),
            drawnTotal: fillTranslation<{ amount: string }>(copy.drawnTotal),
            tryTitle: fillTranslation<{ goal: string }>(copy.tryTitle),
            tryWhere: fillTranslation<{ environment: string; count: string }>(copy.tryWhere),
            startNoRight: fillTranslation<{ environment: string }>(copy.startNoRight),
            tryWhereTest: fillTranslation<{ environment: string }>(copy.tryWhereTest),
            tryTheyToo: fillTranslation<{ who: string }>(copy.tryTheyToo),
            tryAnswer: fillTranslation<{ time: string; goal: string }>(copy.tryAnswer),
            tryHalf: fillTranslation<{ time: string }>(copy.tryHalf),
            tryLetIn: fillTranslation<{ count: number }>(copy.tryLetIn),
            tryTestOnly: fillTranslation<{ environment: string }>(copy.tryTestOnly),
            moreThanNow: fillTranslation<{ count: number }>(copy.moreThanNow),
            fewerThanNow: fillTranslation<{ count: number }>(copy.fewerThanNow),
            removeAll: fillTranslation<{ count: string }>(copy.removeAll),
            leftSince: fillTranslation<{ when: string }>(copy.leftSince),
            asItIsSince: fillTranslation<{ when: string }>(copy.asItIsSince),
            hasItSince: fillTranslation<{ when: string }>(copy.hasItSince),
            showAllCount: fillTranslation<{ count: number }>(copy.showAllCount),
            keptVersion: fillTranslation<{ version: string }>(copy.keptVersion),
            backToShare: fillTranslation<{ count: number }>(copy.backToShare),
            unversionedPrompt: fillTranslation<{ event: string; test: string }>(copy.unversionedPrompt),
            eventVersionPrompt: fillTranslation<{ capture: string; read: string; confirm: string; answer: string; context: string }>(copy.eventVersionPrompt),
            releaseGapOne: fillTranslation<{ versions: string; flag: string }>(copy.releaseGapOne),
            releaseGapLine: fillTranslation<{ versions: string; flag: string }>(copy.releaseGapLine),
            releaseGapLineTest: fillTranslation<{ versions: string; flag: string }>(copy.releaseGapLineTest),
            releaseGapTest: fillTranslation<{ flag: string }>(copy.releaseGapTest),
            goesOnWhen: fillTranslation<{ when: string }>(copy.goesOnWhen),
            guardIf: fillTranslation<{ what: string; then: string }>(copy.guardIf),
            guardNamed: fillTranslation<{ name: string }>(copy.guardNamed),
            guardSawNone: fillTranslation<{ people: string }>(copy.guardSawNone),
            guardDidNone: fillTranslation<{ what: string; people: string }>(copy.guardDidNone),
            guardThenAll: fillTranslation<{ old: string }>(copy.guardThenAll),
            guardThenShare: fillTranslation<{ count: number }>(copy.guardThenShare),
            guardNone: fillTranslation<{ what: string }>(copy.guardNone),
            uncountedStays: fillTranslation<{ count: number }>(copy.uncountedStays),
            uncountedStaysAuto: fillTranslation<{ count: number }>(copy.uncountedStaysAuto),
            guardSince: fillTranslation<{ when: string }>(copy.guardSince),
            guardCount: fillTranslation<{ count: string; people: string; oldCount: string; oldPeople: string }>(copy.guardCount),
            guardShare: fillTranslation<{ value: string; people: string; old: string; oldPeople: string }>(copy.guardShare),
            guardStays: fillTranslation<{ count: number }>(copy.guardStays),
            guardLooks: fillTranslation<{ last: string; next: string }>(copy.guardLooks),
            guardFirstLook: fillTranslation<{ next: string }>(copy.guardFirstLook),
            guardGotWorse: fillTranslation<{ what: string }>(copy.guardGotWorse),
            guardBackAll: fillTranslation<{ old: string; when: string }>(copy.guardBackAll),
            guardBackShare: fillTranslation<{ count: number; when: string }>(copy.guardBackShare),
            guardSaw: fillTranslation<{ count: string; people: string }>(copy.guardSaw),
            guardDid: fillTranslation<{ what: string; count: string; people: string }>(copy.guardDid),
            histGuardShare: fillTranslation<{ count: number }>(copy.histGuardShare),
            guardPrompt: fillTranslation<{ flag: string; environment: string; what: string }>(copy.guardPrompt),
            guardGapPrompt: fillTranslation<{ flag: string; environment: string }>(copy.guardGapPrompt),
            stepCheckAway: fillTranslation<{ environment: string }>(copy.stepCheckAway),
            stepCheckOnComputer: fillTranslation<{ environment: string; computer: string }>(copy.stepCheckOnComputer),
            stepCheckOnSomeComputer: fillTranslation<{ environment: string }>(copy.stepCheckOnSomeComputer),
            guardNotice: fillTranslation<{ change: string }>(copy.guardNotice),
            countOnServerPrompt: fillTranslation<{ sentence: string }>(copy.countOnServerPrompt),
            countInCodePrompt: fillTranslation<{ meaning: string; name: string; address: string }>(copy.countInCodePrompt),
        },
    } as const;
}
