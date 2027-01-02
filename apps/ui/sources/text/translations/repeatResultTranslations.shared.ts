export type RepeatWord = 'month' | 'week' | 'day' | 'weekdays' | 'again' | 'schedule';

type Words = Readonly<Record<RepeatWord, string>>;
type Days = Readonly<{ days: string }>;

/** "One like this every month?": a result that comes again by itself. */
export type RepeatResultCopy = Readonly<{
    every: Words;
    everyMore: Words;
    ask: Words;
    isOn: Words;
    waiting: string;
    exampleBody: string;
    changeBody: string;
    nextComes: (params: Readonly<{ date: string }>) => string;
    nextBody: (params: Readonly<{ time: string }>) => string;
    nextBodyAbout: (params: Readonly<{ time: string; month: string }>) => string;
    nextLine: (params: Readonly<{ date: string; month: string | null }>) => string;
    covers: (params: Readonly<{ month: string }>) => string;
    dateLine: (params: Readonly<{ date: string; month: string | null; /** Its sources, already joined as a list. */ sources: string | null }>) => string;
    makeNow: string;
    makingOne: string;
    makingAbout: (params: Days) => string;
    example: string;
    exampleAbout: (params: Days) => string;
    /** It ended and gave nothing back. */
    madeNothing: string;
    openIt: string;
    onlyYou: string;
    turnOn: string;
    turnOff: string;
    needsPrompt: string;
    options: string;
    worksOn: (params: Readonly<{ computer: string }>) => string;
    worksOnBody: string;
    onlyWhile: (params: Readonly<{ computer: string }>) => string;
    /** A cloud computer is woken for the work and paid by the hour; `price` is null while nobody told it. */
    wakesItself: string;
    useCloud: (params: Readonly<{ price: string | null }>) => string;
    useComputer: (params: Readonly<{ computer: string }>) => string;
    readsSame: string;
    account: (params: Readonly<{ agent: string }>) => string;
    paidBy: (params: Readonly<{ agent: string }>) => string;
    paidByBody: string;
    limit: string;
    noLimit: string;
    limitMonth: (params: Readonly<{ amount: string }>) => string;
    limitBody: string;
    again: string;
    anotherMonth: string;
    anotherMonthBody: string;
    comesByItself: string;
    keepAsBot: string;
    keepAsBotBody: string;
    /** The chat is a Bot, perhaps since before this result: its row opens that chat. */
    botChatBody: string;
    saveSetup: string;
    saveSetupBody: string;
    repeatExactly: string;
    sameSteps: string;
    sameStepsAndFiles: string;
    /** One like this result whenever something happens, in the menu and in its own window. */
    event: Readonly<{
        menu: string;
        menuBody: string;
        onLine: (params: Readonly<{ event: string }>) => string;
        ask: string;
        askBody: string;
        /** The same where its own history shows on which days one came. */
        cameBody: string;
        choices: string;
        today: string;
        onTitle: (params: Readonly<{ event: string }>) => string;
        onBody: string;
        turnedOff: string;
    }>;
    /** "Save the setup": what the result is kept as, before the editor of that kind opens. */
    setup: Readonly<{
        title: string;
        body: string;
        reads: string;
        name: string;
        saveAs: string;
        template: string;
        templateBody: string;
        workflow: string;
        workflowBody: string;
        skill: string;
        skillBody: string;
        noName: string;
        namedNext: string;
        gone: string;
    }>;
    on: (params: Readonly<{ next: string }>) => string;
    whichMonth: string;
    whichMonthBody: string;
    haveIt: string;
    earlierMonth: string;
    makeMonth: (params: Readonly<{ month: string }>) => string;
    /** A finished Run other people saw, used again. */
    reuse: Readonly<{
        fresh: string;
        freshBody: string;
        exact: string;
        lastSteps: string;
        firstSteps: string;
        exactBody: string;
        changed: string;
        changedBody: string;
        changeFirst: string;
        goesTo: string;
        team: string;
        teamBody: string;
        discussionBody: string;
        sessionBody: string;
        happensAgain: string;
        notAgain: string;
        fileGone: (params: Readonly<{ name: string }>) => string;
        belongsToFirst: (params: Readonly<{ name: string }>) => string;
        startsAnother: (params: Readonly<{ name: string }>) => string;
        cannotStart: string;
        repeatTitle: (params: Readonly<{ name: string }>) => string;
        changedTitle: (params: Readonly<{ name: string }>) => string;
        freshTitle: (params: Readonly<{ name: string }>) => string;
        onlyYouBody: string;
        /** Under a repeat with its last or its first steps. */
        stepsBody: string;
        stepsOnlyYouBody: string;
        repeatIt: string;
        onlyYouGet: string;
        goOnWithout: string;
        goOnWithoutBody: string;
        stepNeedsFile: (params: { name: string }) => string;
        stepsNeedFile: string;
        gotLater: string;
        onceMore: string;
        itsFiles: (params: Readonly<{ count: number }>) => string;
        fromThen: (params: Readonly<{ count: number }>) => string;
        keptOn: (params: Readonly<{ date: string }>) => string;
        newest: (params: Readonly<{ count: number }>) => string;
        savedAgain: (params: Readonly<{ name: string; date: string }>) => string;
        goneFromThen: (params: Readonly<{ name: string }>) => string;
        takeNewest: string;
        canDiffer: (params: Readonly<{ date: string }>) => string;
        chooseTitle: string;
        noFiles: string;
        exactNeedsFile: string;
        readAgain: string;
        readFromChosen: (params: Readonly<{ path: string }>) => string;
        readThere: (params: Readonly<{ path: string }>) => string;
        youOnly: string;
        youNow: string;
        seeThen: string;
        /** What follows the link on its line. */
        seeThenRest: string;
        stepNeedsLeftOut: (params: Readonly<{ name: string }>) => string;
        savedOn: (params: Readonly<{ date: string }>) => string;
        chooseFile: string;
        thenAndNow: string;
        then: (params: Readonly<{ value: string }>) => string;
        sameAsThen: string;
        notAgainBody: (params: Readonly<{ count: number }>) => string;
    }>;
}>;

export function createRepeatResultTranslations(copy: RepeatResultCopy) {
    return { repeatResult: copy };
}
