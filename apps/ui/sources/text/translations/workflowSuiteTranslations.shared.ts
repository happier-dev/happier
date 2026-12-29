type Count = Readonly<{ count: number }>;
type Progress = Readonly<{ done: number; total: number }>;

/** What a test or a suite of tests says about its Run (QA lab `qsetup`): "not set up" is never "failed". */
export type WorkflowSuiteCopy = Readonly<{
    word: Readonly<{
        passed: string; failed: string; secondTry: string; notSetUp: string; notRun: string; skipped: string; notChosen: string;
        running: string; waiting: string; stopped: string;
        /** A Run in a list, where nothing else says that it runs tests. */
        testsFailed: string;
    }>;
    headline: Readonly<{
        /** Leads the sentence: "2 of 14 tests failed". */
        failed: (params: Readonly<{ count: number; total: number }>) => string;
        allPassed: (params: Count) => string;
        nothingMatched: string;
        nothingRan: string;
        couldNotStart: (params: Count) => string;
        othersPassed: (params: Count) => string;
        secondTry: (params: Count) => string;
        noTestRan: string;
        stepStoppedAll: (params: Readonly<{ step: string }>) => string;
        stepStoppedTest: (params: Readonly<{ step: string }>) => string;
        failedAt: (params: Readonly<{ step: string }>) => string;
        nothingKnown: string;
        passedButUnanswered: (params: Count) => string;
        doneSoFar: (params: Progress) => string;
        finishedBefore: (params: Progress) => string;
        failedSoFar: (params: Count) => string;
    }>;
    counts: Readonly<{
        countFailed: (params: Count) => string; countNotSetUp: (params: Count) => string; countSecondTry: (params: Count) => string;
        countPassed: (params: Count) => string; countRunning: (params: Count) => string; countWaiting: (params: Count) => string;
        countNotRun: (params: Count) => string; countSkipped: (params: Count) => string;
    }>;
    tests: string;
    /** The group of steps that gets a test ready. */
    setup: string;
    /** Opens the step that kept the tests from starting; "See failures" would call it a failure. */
    seeWhatStopped: string;
    /** One data row of a test the suite repeats. */
    row: (params: Readonly<{ number: number }>) => string;
    resultsUnavailable: string;
    /** `request` names the service, the method and the address the app asked for. */
    unanswered: (params: Readonly<{ request: string }>) => string;
    problem: Readonly<{ notSetUp: string; testsFailed: string }>;
    basis: Readonly<{
        code: string; address: string; chosenTests: string;
        commit: (params: Readonly<{ commit: string }>) => string;
        chosenOf: (params: Readonly<{ chosen: number; total: number }>) => string;
        onlyFailed: string; onlyChosen: string; onlyChanged: string; changesUnknown: string;
        gone: (params: Count) => string;
    }>;
}>;

export function createWorkflowSuiteTranslations(copy: WorkflowSuiteCopy): Readonly<{ workflowSuites: WorkflowSuiteCopy }> {
    return { workflowSuites: copy };
}
