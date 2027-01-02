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
        countUncertain: (params: Count) => string; countStopped: (params: Count) => string;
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
    browserUnavailable: string;
    /** What there is to watch of a test. Where there is nothing, one line says why. */
    recording: Readonly<{ title: string; notYet: string; notRecorded: string; noStorage: string; couldNotRecord: string; notSaved: string; cutShort: string; passedNotKept: string; unreadable: string; }>;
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
        onPullRequest: string; comment: string; commentNever: string; commentOnFailure: string; commentAlways: string; statusOnly: string;
        pictures: string; picturesAll: string; picturesFailed: string; picturesNone: string; picturesNote: string;
        preview: string; previewFrom: (params: Readonly<{ when: string }>) => string; previewNoRun: string; previewNoRunNote: string; previewPassed: string; previewNoComment: string;
        previewNever: string; previewNothing: string; previewAuthor: string;
        /** Who can read the comment in the repository a pull request start names. */
        previewPrivate: (params: Readonly<{ repository: string }>) => string; previewPublic: (params: Readonly<{ repository: string }>) => string;
        previewAudienceUnknown: (params: Readonly<{ repository: string }>) => string; previewNoRepository: string; previewAudienceChecking: (params: Readonly<{ repository: string }>) => string;
        previewCommentStays: string; previewNoMatch: string; previewNoMatchNote: string; previewTrying: string; previewKeep: string;
        previewStatus: string; previewPassedPictures: string; previewPictureUnread: string;
        repair: string; repairNote: string;
        repairAgent: string; repairAgentTest: string; repairAgentTestNote: string; repairAgentStep: string;
        repairAgentWho: (params: Readonly<{ section: string }>) => string;
        /** The line beside the trigger. */
        result: string; posted: string; postedWithNames: string; change: string;
    }>;
    /** The window a suite is started from: what is chosen there leaves the suite as it is saved. */
    runWindow: Readonly<{ title: (params: Readonly<{ name: string }>) => string; thisRunOnly: string }>;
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
        runsOn: string;
        when: string;
        afterwards: string;
        editSteps: string;
        suitePage: string;
        name: string;
        otherWorkflows: string;
        inSuite: string;
        newSuite: string; newSuiteNote: string; create: string;
        addToSuite: string;
        /** A suite whose tests can't be arranged on its page takes another one only among its steps. */
        addInSteps: string;
    }>;
    /** The result of a Run didn't reach its pull request. It never changes the test result. */
    publication: Readonly<{
        label: string; notPosted: string; unclear: string;
        /** Why, one sentence each. */
        notConnected: string; newerCommit: string; closed: string; otherComputer: string; turnedOff: string; notReached: string; startUnconfirmed: string;
    }>;
    /** The browser sizes a suite runs its tests at, and the one size a single test is started with. */
    sizes: Readonly<{
        title: string; size: string;
        /** No size chosen: every test keeps the size it was saved with. */
        own: string;
        each: string; another: string; anotherTitle: string; anotherLead: string; width: string; height: string; use: string; wholeNumber: string;
        /** Names the change in the history. */
        change: string;
        /** Stands for a test's own size while the suite decides it. */
        chosen: string;
        /** Why the sizes stay as they are, one sentence each. `name` is the test, or what reads its result. */
        noSize: (params: Readonly<{ name: string }>) => string; addNoSize: string; addOwnSize: string; unreadable: string; ownSize: (params: Readonly<{ name: string }>) => string;
        apart: string; readsResult: (params: Readonly<{ name: string }>) => string; noTests: string;
    }>;
    /** What the tests of a suite start from (QA lab "Starting state"): its data, who is signed in, its outside services and the steps around the tests. */
    start: Readonly<{
        title: string; asItIs: string;
        add: string;
        data: string; signedInAs: string; services: string;
        /** The menu's own name, and what the line says while nobody is signed in: on its own, and beside "The app as it is". */
        signInTitle: string; nobody: string; nobodySignedIn: string; signedInWith: (params: Readonly<{ name: string }>) => string;
        moment: Readonly<{ beforeAll: string; beforeEach: string; afterEach: string; afterAll: string }>;
        /** Under the list something is picked from: when it will run. */
        runs: Readonly<{ beforeAll: string; beforeEach: string; afterEach: string; afterAll: string }>;
        /** Follow a script's name: "db:reset before each test". */
        each: string; once: string;
        appData: string; appDataNote: string;
        script: string; scriptNote: string;
        branch: string; branchNote: (params: Readonly<{ platform: string }>) => string;
        /** Follow the branch: "Neon, then db:seed". */
        thenScript: (params: Readonly<{ script: string }>) => string; withCopy: string;
        agent: string; agentNote: string;
        /** The menu of what can be added. */
        addData: string; addServices: string; addScript: string; addService: string; addTest: string; addCommand: string;
        /** Names the choice of when something added will run. */
        when: string;
        scriptTitle: string; addScriptTitle: string; testTitle: string;
        noScripts: string; noServices: string; noTests: string; noPlace: string; noPlaceNote: string;
        profilesOn: (params: Readonly<{ machine: string }>) => string; dontSignIn: string; noProfiles: string; profileGone: string; profile: string;
        stepMenu: (params: Readonly<{ name: string }>) => string; moveTo: (params: Readonly<{ moment: string }>) => string; moveUp: string; moveDown: string;
        /** The steps only this test has. */
        momentOf: Readonly<{ beforeEach: (params: Readonly<{ test: string }>) => string; afterEach: (params: Readonly<{ test: string }>) => string }>;
        /** Why the step that starts the app can't be moved while each run has its own database. */
        heldByBranch: string; heldByLocal: string;
        /** A database service of the project, started new for each run. */
        local: string; localNote: string; localFrom: (params: Readonly<{ service: string }>) => string; localFromSeeded: (params: Readonly<{ service: string }>) => string; noLocal: string; noLocalNote: string; needsDatabaseVariable: string; needsDatabaseVariableNote: string; setUpWith: string; thenRun: string; useLocal: string;
        branchLead: string; database: string; chooseDatabase: string; noDatabase: string; noDatabaseNote: string;
        /** Why this suite can't take the data choice, with what to do about it. */
        dataUnavailable: Readonly<Record<'missing_app_launch' | 'app_environment_already_bound' | 'missing_project_workspace' | 'unsupported_data_layout', string>>;
        fill: string; fillScript: string; fillScriptNote: string; fillCopy: string; fillCopyNote: string; fillCopyPrivacy: string;
        noScript: string; deletedAfter: string; useBranch: string;
        agentTitle: string; agentLead: string; agentExample: string; agentFoot: string; agentStart: string; agentFailed: string;
        servicesLead: string; fromLastRun: string; noOutside: string; noOutsideNote: string;
        live: string; liveNote: string; faked: string; fakedNote: string; blocked: string; blockedNote: string;
        /** One plain sentence in the service's own row. */
        liveLine: string; blockedLine: string; savedCount: (params: Count) => string; savedIn: (params: Readonly<{ file: string }>) => string; notSaved: string;
        /** In the page's line: "Stripe live". */
        isLive: (params: Readonly<{ name: string }>) => string; isFaked: (params: Readonly<{ name: string }>) => string; isBlocked: (params: Readonly<{ name: string }>) => string;
        seeAnswers: string; newService: string; address: string; addressInvalid: string; addressTaken: string; removeService: string;
        answersTitle: (params: Readonly<{ name: string }>) => string; answersLead: string; chooseReplayAnswers: string; doneChangesFile: string; answersChanged: string; answersFile: string; answersFilePick: string; answersFileInvalid: string;
        noAnswers: string; noAnswersNote: string; keysMaskedNote: string; keysMaskedFileNote: string; unsavedServiceChanged: string; answersWithheld: (params: { count: number }) => string; besideCode: string;
        /** Where a service of the suite answers now. */
        readyAt: (params: Readonly<{ address: string }>) => string;
        branchFrom: string; branchGone: string; fillCopyFrom: (params: Readonly<{ branch: string }>) => string;
        /** When the answers of a file were recorded. */
        answersFrom: (params: Readonly<{ when: string }>) => string; savedFrom: (params: Readonly<{ count: number; when: string }>) => string;
        notCommitted: string; commit: string;
        /** Bringing sign-ins into a profile: why it can't, while it runs, and a browser it left behind. */
        importNoAddress: string; importing: string; importLeftOpen: (params: Readonly<{ reason: string }>) => string;
        /** A run with one service live that keeps what it answers. */
        record: string; recordAgain: string; notRecorded: string; recordNoTests: string;
        recordingOn: (params: Readonly<{ name: string }>) => string; recordingCount: (params: Readonly<{ name: string }> & Count) => string; whileRecording: (params: Readonly<{ what: string }>) => string;
        /** Why a recording left nothing behind; a run that passed is said to have passed. */
        unsavedStopped: string; unsavedNotPassed: string; unsavedNoAnswers: (params: Readonly<{ name: string }>) => string; unsavedTooLarge: string; unsavedChanged: string; unsavedLost: string; unsavedOther: string;
        /** After the reason, where the service still has the answers from before. */
        unsavedKept: string;
        /** Other faked services without an answer would stop the run that records. */
        recordBlocked: (params: Readonly<{ names: string; count: number }>) => string;
        /** The app gets a test key of the service, or a mail server of the project, when a run starts it. */
        test: string; testNote: string; caught: string; caughtNote: string;
        /** One plain sentence in the service's own row. The Saved Secret's name ends the first. */
        testLine: (params: Readonly<{ name: string }>) => string; testLineOnly: string; testLineGone: string;
        caughtLine: (params: Readonly<{ service: string }>) => string; caughtLineOnly: string; caughtLineGone: string;
        /** In the page's line: "Stripe test mode". */
        isTest: (params: Readonly<{ name: string }>) => string; isCaught: (params: Readonly<{ name: string }>) => string;
        /** Why the service can't have one of the two, under its name in the menu. */
        needsKey: (params: Readonly<{ name: string }>) => string; needsSecret: (params: Readonly<{ name: string }>) => string; needsInbox: (params: Readonly<{ name: string }>) => string;
        needsMailVariable: string; caughtTaken: string;
        launchUnavailable: Readonly<Record<'missing_app_launch' | 'app_environment_already_bound' | 'unsupported_browser_rules' | 'invalid_service_binding', string>>;
        /** The sheet that asks for the key or the project service, and for the variable the app reads it from. */
        testModeTitle: (params: Readonly<{ name: string }>) => string; testModeLead: string; testModeFoot: string; useTestMode: string;
        caughtTitle: (params: Readonly<{ name: string }>) => string; caughtLead: string; caughtFoot: string; catchLocally: string;
        /** Where the suite starts several services and none is known to be the app: the question, answered with a step's name. */
        whichApp: string;
        testKey: string; chooseSecret: string; variable: string; chooseVariable: string; inbox: string; chooseInbox: string;
    }>;
}>;

export function createWorkflowSuiteTranslations(copy: WorkflowSuiteCopy): Readonly<{ workflowSuites: WorkflowSuiteCopy }> {
    return { workflowSuites: copy };
}
