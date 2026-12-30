type Count = Readonly<{ count: number }>;
type Value = Readonly<{ value: string }>;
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
    /** The test paused, asked or lost its computer, so what it had prepared for the app was no longer in place. */
    answersGone: string;
    problem: Readonly<{ notSetUp: string; testsFailed: string }>;
    /** What a check expected of the page and what the page showed, in the same words for both. */
    check: Readonly<{
        matched: string; notMatched: string; shown: string;
        textIs: (params: Value) => string; textContains: (params: Value) => string;
        addressIs: (params: Value) => string; addressContains: (params: Value) => string;
        fieldHolds: (params: Value) => string;
        ticked: string; notTicked: string;
        visible: string; hidden: string;
        /** `name` is the text or the accessible name the test looks for. */
        namedVisible: (params: Readonly<{ name: string }>) => string; namedHidden: (params: Readonly<{ name: string }>) => string;
        found: (params: Count) => string;
        empty: string; missing: string; protectedField: string;
    }>;
    basis: Readonly<{
        /** `version` is the Workflow file itself: a pull request can test other code than the file came from. */
        pullRequest: string; version: string; code: string; address: string; chosenTests: string;
        commit: (params: Readonly<{ commit: string }>) => string;
        chosenOf: (params: Readonly<{ chosen: number; total: number }>) => string;
        onlyFailed: string; onlyChosen: string; onlyChanged: string; changesUnknown: string;
        gone: (params: Count) => string;
    }>;
    /** What a suite does by itself after its tests ran; set in More settings and named beside a pull request trigger. */
    settings: Readonly<{
        pullRequest: string; pullRequestNote: string;
        repair: string; repairNote: string;
        /** The line beside the trigger. */
        result: string; posted: string; postedWithNames: string; change: string;
    }>;
    /** The page a suite opens on. `testCount` leads its line of facts. */
    page: Readonly<{
        testCount: (params: Count) => string; showAll: (params: Count) => string;
        lastRuns: string;
        seeAll: string;
        seeLess: string;
        noRuns: string;
        runsUnavailable: string;
        addTests: string;
        noTests: string;
        noOtherTests: string;
        testUnavailable: string;
        testUnavailableNote: string;
        startingState: string;
        asItIs: string;
        runsOn: string;
        when: string;
        afterwards: string;
        editSteps: string;
        suitePage: string;
        name: string;
        otherWorkflows: string;
        inSuite: string;
    }>;
    /** The result of a Run didn't reach its pull request. It never changes the test result. */
    publication: Readonly<{
        label: string; notPosted: string; unclear: string;
        /** Why, one sentence each. */
        notConnected: string; newerCommit: string; closed: string; otherComputer: string; notReached: string; startUnconfirmed: string;
    }>;
}>;

export function createWorkflowSuiteTranslations(copy: WorkflowSuiteCopy): Readonly<{ workflowSuites: WorkflowSuiteCopy }> {
    return { workflowSuites: copy };
}
