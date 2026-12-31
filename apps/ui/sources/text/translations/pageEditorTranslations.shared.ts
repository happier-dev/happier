import { fillTranslation } from './fillTranslation';

/** Changing a live page and pointing at what is counted, in the Browser (plans agents-at-work 14 and 15). */
export type PageEditorCopy = Readonly<{
    today: string;
    addVersion: string;
    undo: string;
    redo: string;
    holdToday: string;
    onlyYou: string;
    onlyUsSee: string;
    someSee: string;
    everybodySees: string;
    publish: string;
    close: string;
    done: string;
    countMode: string;
    tabChange: string;
    tabChanges: string;
    tabCode: string;
    sheetDown: string;
    emptyTitle: string;
    emptyBody: string;
    addTitle: string;
    addLine: string;
    addText: string;
    addButton: string;
    addWatchers: string;
    addGift: string;
    watchersWish: string;
    giftWish: string;
    placeTitle: string;
    placeBody: string;
    newText: string;
    newButton: string;
    newLine: string;
    wholePage: string;
    kindHeading: string;
    kindText: string;
    kindButton: string;
    kindLink: string;
    kindImage: string;
    kindBox: string;
    kindForm: string;
    letGo: string;
    words: string;
    picture: string;
    pictureAddress: string;
    pictureWords: string;
    style: string;
    size: string;
    width: string;
    corners: string;
    bold: string;
    space: string;
    lines: string;
    letters: string;
    fill: string;
    anotherColour: string;
    goesTo: string;
    place: string;
    up: string;
    down: string;
    hide: string;
    show: string;
    changedOn: string;
    both: string;
    computers: string;
    phones: string;
    manyTimes: string;
    onlyThis: string;
    allOfThem: string;
    changesEmpty: string;
    changesEmptyBody: string;
    leaveOut: string;
    putBack: string;
    undoThis: string;
    byAgent: string;
    scriptError: string;
    partNotFound: string;
    policyBlocked: string;
    unsupportedEdit: string;
    quoted: string;
    linesOfCodeOne: string;
    linesOfCodeMany: string;
    newPicture: string;
    goesToAddress: string;
    isHidden: string;
    isShown: string;
    isNew: string;
    counts: string;
    css: string;
    script: string;
    newScript: string;
    scriptNumber: string;
    codeRuns: string;
    scriptNotice: string;
    say: string;
    sayPart: string;
    send: string;
    stop: string;
    working: string;
    undoAll: string;
    needsCode: string;
    leaveIt: string;
    buildInCode: string;
    publishTitle: string;
    publishBody: string;
    sameAsNow: string;
    onlyUs: string;
    onlyUsBody: string;
    some: string;
    someBody: string;
    everybody: string;
    everybodyBody: string;
    ofHundred: string;
    compare: string;
    compareBody: string;
    addresses: string;
    thisPage: string;
    allLike: string;
    name: string;
    historyNote: string;
    flagNote: string;
    goOn: string;
    pictureToday: string;
    pictureNew: string;
    seenAs: string;
    visitorOutside: string;
    /** Holds {count}. */
    oneOf: string;
    backToFlag: string;
    todaysSecret: string;
    waitsForApproval: string;
    openApproval: string;
    changedMeanwhile: string;
    refused: string;
    addressUnchecked: string;
    addressNotPublic: string;
    checkAddress: string;
    unavailable: string;
    chromeTitle: string;
    chromeBody: string;
    openManaged: string;
    strangeTitle: string;
    strangeBody: string;
    unsupportedTitle: string;
    unsupportedBody: string;
    policyTitle: string;
    policyBody: string;
    ruleNow: string;
    ruleNew: string;
    addAddress: string;
    addAddressWish: string;
    notShownTitle: string;
    notShownBody: string;
    inApp: string;
    inAppWish: string;
    takeScriptsOut: string;
    stylesNotShown: string;
    bothNotShown: string;
    takeStylesOut: string;
    takeBothOut: string;
    stylesInAppWish: string;
    bothInAppWish: string;
    countTitle: string;
    countBody: string;
    lookingFor: string;
    /** Holds {sentence}. */
    lookingForBody: string;
    foundBy: string;
    noneFits: string;
    noneFitsBody: string;
    countedAlready: string;
    countedAsOne: string;
    countedAsMany: string;
    whatCounts: string;
    pressed: string;
    sent: string;
    onlyForm: string;
    seen: string;
    opened: string;
    confirmTitle: string;
    confirmBody: string;
    confirmedBy: string;
    tryIt: string;
    tryPress: string;
    trySend: string;
    trySee: string;
    tryOpen: string;
    nothingSent: string;
    wouldCountOne: string;
    wouldCountMany: string;
    tryAgain: string;
    where: string;
    anotherPlace: string;
    anotherPlaceTitle: string;
    eventNote: string;
    notOpened: string;
    notOpenedBody: string;
    menuChange: string;
    menuCount: string;
    notSent: string;
    notSentBody: string;
    pageNotOpen: string;
    noPublicAddress: string;
    notDone: string;
    changeIt: string;
    changesCountOne: string;
    changesCountMany: string;
    gettingReady: string;
    unclearTitle: string;
    unclearBody: string;
    meanPress: string;
    meanSent: string;
    meanSeen: string;
    meanPage: string;
    somebodyPresses: string;
    somebodySends: string;
    somebodySees: string;
    somebodyOpens: string;
    onTodaysPage: string;
    inVersion: string;
    leavePlaceOut: string;
    tryAgainPress: string;
    onScreenNow: string;
    countedNow: string;
    countedHere: string;
    seenWhile: string;
    publishChange: string;
    lettersIn: string;
    notBold: string;
    movedUp: string;
    movedDown: string;
    ownScript: string;
    ownCss: string;
    scriptsTakenBack: string;
    noSuchPart: string;
    codeNote: string;
    codePart: string;
    understood: string;
    ideaWarmer: string;
    ideaWarmerWish: string;
    ideaPhone: string;
    ideaPhoneWish: string;
    anotherRoundWish: string;
    compareOff: string;
    factFallback: string;
    factScript: string;
    factStop: string;
    lostTitle: string;
    lostBody: string;
    takeOut: string;
    colourBlack: string;
    colourWhite: string;
    colourGrey: string;
    colourBrown: string;
    colourSand: string;
    colourRed: string;
    colourOrange: string;
    colourYellow: string;
    colourGreen: string;
    colourBlue: string;
    colourPurple: string;
    colourPink: string;
}>;

export function createPageEditorTranslations({ linesOfCodeOne, linesOfCodeMany, wouldCountOne, wouldCountMany, countedAsOne, countedAsMany, changesCountOne, changesCountMany, ...copy }: PageEditorCopy) {
    const lines = fillTranslation<{ count: number }>(linesOfCodeMany), counted = fillTranslation<{ count: number }>(wouldCountMany);
    const once = fillTranslation<{ name: string }>(countedAsOne), often = fillTranslation<{ name: string; times: string }>(countedAsMany);
    const changes = fillTranslation<{ number: string }>(changesCountMany);
    return {
        pageEditor: {
            ...copy,
            linesOfCode: ({ count }: { count: number }) => count === 1 ? linesOfCodeOne : lines({ count }),
            wouldCount: ({ count }: { count: number }) => count === 1 ? wouldCountOne : counted({ count }),
            countedAs: ({ name, count, times }: { name: string; count: number; times: string }) => count === 1 ? once({ name }) : often({ name, times }),
            changesCount: ({ count, number }: { count: number; number: string }) => count === 1 ? changesCountOne : changes({ number }),
            manyTimes: fillTranslation<{ count: number }>(copy.manyTimes),
            allOfThem: fillTranslation<{ count: number }>(copy.allOfThem),
            quoted: fillTranslation<{ words: string }>(copy.quoted),
            goesToAddress: fillTranslation<{ address: string }>(copy.goesToAddress),
            addressUnchecked: fillTranslation<{ address: string }>(copy.addressUnchecked),
            addressNotPublic: fillTranslation<{ address: string }>(copy.addressNotPublic),
            counts: fillTranslation<{ name: string }>(copy.counts),
            scriptNumber: fillTranslation<{ number: number }>(copy.scriptNumber),
            working: fillTranslation<{ agent: string }>(copy.working),
            addAddressWish: fillTranslation<{ address: string; directive: string }>(copy.addAddressWish),
            lookingForBody: fillTranslation<{ sentence: string }>(copy.lookingForBody),
            foundBy: fillTranslation<{ agent: string }>(copy.foundBy),
            seenWhile: fillTranslation<{ who: string }>(copy.seenWhile),
            lettersIn: fillTranslation<{ colour: string }>(copy.lettersIn),
            lostBody: fillTranslation<{ part: string }>(copy.lostBody),
            somebodyPresses: fillTranslation<{ words: string }>(copy.somebodyPresses),
            somebodySees: fillTranslation<{ words: string }>(copy.somebodySees),
            somebodyOpens: fillTranslation<{ path: string }>(copy.somebodyOpens),
            inVersion: fillTranslation<{ letter: string }>(copy.inVersion),
            oneOf: fillTranslation<{ count: number }>(copy.oneOf),
            countedNow: fillTranslation<{ count: number }>(copy.countedNow),
            countedHere: fillTranslation<{ name: string }>(copy.countedHere),
        },
    } as const;
}
