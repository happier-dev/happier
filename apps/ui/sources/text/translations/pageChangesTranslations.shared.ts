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
    notInApp: string;
    noAddress: string;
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
    exampleBuild: string;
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
    designNotOpened: string;
    designNotOpenedBody: string;
    sceneWish: string;
    sceneBuildWish: string;
    sceneNew: string;
    sceneHeadline: string;
    sceneTitle: string;
    sceneButton: string;
}>;

export function createPageChangesTranslations({ personAWeek, ...copy }: PageChangesCopy) {
    const peopleAWeek = fillTranslation<{ people: string }>(copy.peopleAWeek);
    return {
        pageChanges: {
            ...copy,
            peopleAWeek: ({ count, people }: { count: number; people: string }) => count === 1 ? personAWeek : peopleAWeek({ people }),
            ready: fillTranslation<{ count: number }>(copy.ready),
            takeAddress: fillTranslation<{ address: string }>(copy.takeAddress),
            forExample: fillTranslation<{ example: string }>(copy.forExample),
            valueNow: fillTranslation<{ value: string }>(copy.valueNow),
        },
    } as const;
}
