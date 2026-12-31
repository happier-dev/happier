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
        startWithFile: string;
        startItself: string;
        notAgainBody: (params: Readonly<{ count: number }>) => string;
    }>;
}>;

export function createRepeatResultTranslations(copy: RepeatResultCopy) {
    return { repeatResult: copy };
}
