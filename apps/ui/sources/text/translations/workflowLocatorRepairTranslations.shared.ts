type Count = Readonly<{ count: number }>;
type Name = Readonly<{ name: string }>;
type Saved = Readonly<{ done: number; total: number }>;
/** One answer: what is known now, then what follows from it. */
type Line = Readonly<{ title: string; body: string }>;

/** What a stopped step says when its control wasn't found, and what a repair does about it (QA lab `qbroke`). */
export type WorkflowLocatorRepairCopy = Readonly<{
    notFound: (params: Name) => string;
    notFoundUnnamed: string;
    ambiguous: (params: Name) => string;
    ambiguousUnnamed: string;
    stoppedTests: (params: Count) => string;
    stoppedPlaces: (params: Count) => string;
    /** A page of failed steps couldn't be read, so more of them may have stopped here. */
    onlyShown: string;
    /** Not every failed step is loaded yet. Searching loads the rest first. */
    moreToLoad: string;
    /** A test's name inside a sentence, in the language's quotation marks. */
    testName: (params: Name) => string;
    /** The end of a list of test names: how many more tests there are. */
    moreTests: (params: Count) => string;
    before: string;
    now: string;
    nothingFits: string;
    inContext: (params: Readonly<{ context: string }>) => string;
    kind: Readonly<{
        button: string; link: string; field: string; checkbox: string; choice: string; list: string; tab: string; heading: string;
        menuItem: string; picture: string; text: string; testId: string; selector: string; other: string;
    }>;
    /** `notStarted`: why this Run’s own search never began. */
    unsearched: Line & Readonly<{ notStarted: string }>;
    looking: Line;
    found: Readonly<{ title: (params: Name) => string; titleUnnamed: string;
        /** `count`: the tests a repair changes; `null` while they can’t all be named. */
        /** What was checked, and what is only judged. */
        proof: string;
        checksStay: (params: Readonly<{ count: number | null }>) => string;
        partly: (params: Readonly<{ count: number; total: number }>) => string;
        /** `tests`: one name or a list of them. */
        changes: (params: Readonly<{ tests: string }>) => string; changesTitle: string;
        leftOut: (params: Readonly<{ tests: string }>) => string; leftOutTitle: string;
        /** Why a test is left out, after its name. */
        notSearched: string; stepChanged: string; stepUnread: string;
        /** Tests the repair changes couldn't be loaded, so nobody is asked for a yes. */
        unread: string }>;
    nothing: Line & Readonly<{ undecided: string; unproven: string; changedMeanwhile: string; noAnswer: string }>;
    searchStopped: Line;
    /** The search’s own Agent when it is known, unless its sign-in is what’s missing. */
    searchStoppedBy: (params: Readonly<{ agent: string }>) => string;
    /** The Agent the search would use can't run on the Run's computer. `field`: the suite's own name for its choice. */
    noAgent: Readonly<{ title: string; body: (params: Readonly<{ field: string }>) => string }>;
    changed: Line;
    conflicting: Line;
    halfSaved: (params: Saved) => string;
    notStarted: string;
    running: Line;
    passed: Line;
    red: Line;
    /** The new Run ended or waits without an answer; its own state word stands above this. */
    open: string;
    notYours: string;
    offline: (params: Readonly<{ machine: string }>) => string;
    action: Readonly<{ find: string; again: string; accept: string;
        /** Where there is room to say how many: exactly the tests the new Run runs. */
        acceptTests: (params: Readonly<{ count: number }>) => string; saveRest: string; start: string; openRun: string; openSearch: string }>;
    details: Readonly<{ title: string; before: string; now: string }>;
}>;

export function createWorkflowLocatorRepairTranslations(copy: WorkflowLocatorRepairCopy): Readonly<{ workflowLocatorRepair: WorkflowLocatorRepairCopy }> {
    return { workflowLocatorRepair: copy };
}
