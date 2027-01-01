import { fillTranslation } from './fillTranslation';

/** Starting a test or a flag, and changing a live page (plans agents-at-work 14 and 15). */
export type PageChangesCopy = Readonly<{
    ask: string;
    askFlag: string;
    versionsTitle: string;
    versionsBody: string;
    editTitle: string;
    editBody: string;
    editFlagBody: string;
    haveTitle: string;
    haveBody: string;
    ready: string;
    buildTitle: string;
    buildBody: string;
    valueTitle: string;
    valueBody: string;
    valueBodyReady: string;
    notInApp: string;
    noAddress: string;
    noDomain: string;
    whichPage: string;
    whichPageEdit: string;
    searchPage: string;
    pointAtIt: string;
    takeAddress: string;
    personAWeek: string;
    peopleAWeek: string;
    noSuchPage: string;
    noPagesYet: string;
    pagesFailed: string;
    notCountedTitle: string;
    notCountedBody: string;
    whatBetter: string;
    whatBuild: string;
    sayPlaceholder: string;
    buildPlaceholder: string;
    anotherPage: string;
    howManyVersions: string;
    forExample: string;
    exampleVersions: string;
    flagNote: string;
    whatTest: string;
    readyToStart: string;
    builtFirst: string;
    nothingReady: string;
    whichValue: string;
    valueNow: string;
    anotherValue: string;
    firstValue: string;
    anotherValueBody: string;
    anotherValuePlaceholder: string;
    letAgent: string;
    composerFailed: string;
    noFolder: string;
    noFolderBody: string;
    computerOffline: string;
    computerOfflineBody: string;
    toProject: string;
    designNotOpened: string;
    designNotOpenedBody: string;
    sceneWish: string;
    sceneBuildWish: string;
    sceneNew: string;
    sceneHeadline: string;
    sceneTitle: string;
    sceneButton: string;
    quoted: string;
    designFrom: string;
    howMany: string;
    whoDraws: string;
    drawsAll: string;
    twoAgents: string;
    eachDraws: string;
    reach: string;
    reachAgent: string;
    reachAgentBody: string;
    reachPage: string;
    reachPageBody: string;
    reachRelease: string;
    reachReleaseBody: string;
    versionsMenu: string;
    oneVersion: string;
    manyVersions: string;
    forWhat: string;
    forPlace: string;
    siteSignUp: string;
    siteNews: string;
    siteLetter: string;
    siteNewPieces: string;
    siteBasket: string;
    siteCheckout: string;
    siteAlmostYours: string;
}>;

export function createPageChangesTranslations({ personAWeek, oneVersion, manyVersions, ...copy }: PageChangesCopy) {
    const peopleAWeek = fillTranslation<{ people: string }>(copy.peopleAWeek);
    const versions = fillTranslation<{ count: number }>(manyVersions);
    return {
        pageChanges: {
            ...copy,
            peopleAWeek: ({ count, people }: { count: number; people: string }) => count === 1 ? personAWeek : peopleAWeek({ people }),
            versionsChip: ({ count }: { count: number }) => count === 1 ? oneVersion : versions({ count }),
            quoted: fillTranslation<{ text: string }>(copy.quoted),
            designFrom: fillTranslation<{ when: string }>(copy.designFrom),
            twoAgents: fillTranslation<{ first: string; second: string }>(copy.twoAgents),
            reachAgent: fillTranslation<{ agent: string }>(copy.reachAgent),
            forPlace: fillTranslation<{ place: string }>(copy.forPlace),
            ready: fillTranslation<{ count: number }>(copy.ready),
            takeAddress: fillTranslation<{ address: string }>(copy.takeAddress),
            forExample: fillTranslation<{ example: string }>(copy.forExample),
            valueNow: fillTranslation<{ value: string }>(copy.valueNow),
            computerOffline: fillTranslation<{ computer: string }>(copy.computerOffline),
        },
    } as const;
}
