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
    /** Not every step of the Run is loaded, so more of them may have stopped here. */
    onlyShown: string;
    before: string;
    now: string;
    nothingFits: string;
    inContext: (params: Readonly<{ context: string }>) => string;
    kind: Readonly<{
        button: string; link: string; field: string; checkbox: string; choice: string; list: string; tab: string; heading: string;
        menuItem: string; picture: string; text: string; testId: string; selector: string; other: string;
    }>;
    unsearched: Line;
    looking: Line;
    found: Readonly<{ title: (params: Name) => string; titleUnnamed: string; checksStay: string; partly: (params: Readonly<{ count: number; total: number }>) => string }>;
    nothing: Line & Readonly<{ undecided: string; unproven: string; changedMeanwhile: string; noAnswer: string }>;
    searchStopped: Line;
    /** The search’s own Agent when it is known, unless its sign-in is what’s missing. */
    searchStoppedBy: (params: Readonly<{ agent: string }>) => string;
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
    action: Readonly<{ find: string; again: string; accept: string; saveRest: string; start: string; openRun: string; openSearch: string }>;
    details: Readonly<{ title: string; before: string; now: string }>;
}>;

export function createWorkflowLocatorRepairTranslations(copy: WorkflowLocatorRepairCopy): Readonly<{ workflowLocatorRepair: WorkflowLocatorRepairCopy }> {
    return { workflowLocatorRepair: copy };
}
