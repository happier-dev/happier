type Count = Readonly<{ count: number }>;

/** Keeping what a tester did in a Review as a test (QA lab `qsave`). */
export type ReviewTestCopy = Readonly<{
    open: (params: Count) => string;
    title: (params: Count) => string;
    /** The report's offer to keep everything that worked. */
    keep: string;
    openAll: string;
    openAllLine: string;
    /** True of every step that no agent does; `agents` counts those it does. */
    subtitle: (params: Readonly<{ agents: number }>) => string;
    tests: string;
    steps: string;
    select: (params: Readonly<{ name: string }>) => string;
    summary: (params: Readonly<{ steps: number; checks: number }>) => string;
    opens: (params: Readonly<{ address: string }>) => string;
    asksAddress: string;
    address: string;
    addressHint: string;
    /** Stands apart before the tester's own sentence. */
    check: string;
    /** The test replays the steps, and no recorded check measures what comes of them. */
    noChecks: string;
    failsNow: string;
    needsDecision: (params: Count) => string;
    agentDoes: string;
    secretDoes: string;
    leftOut: string;
    whyAgent: string;
    whyNotDone: string;
    whySecret: string;
    whyWithheld: string;
    withAgent: string;
    withAgentLine: string;
    withSecret: string;
    withSecretLine: string;
    leaveOut: string;
    leaveOutLine: string;
    changeDecision: string;
    nothing: string;
    onlyBrowser: string;
    noSteps: string;
    chooseTest: string;
    keepIn: (params: Count) => string;
    repository: string;
    repositoryLine: string;
    account: string;
    accountLine: string;
    fileName: string;
    nameTaken: string;
    save: (params: Count) => string;
    saved: (params: Count) => string;
    savedSome: (params: Readonly<{ saved: number; total: number }>) => string;
    notCommitted: string;
    inWorkflows: string;
    linked: (params: { feature: string }) => string;
    linkFailed: (params: { feature: string }) => string;
    linkOutside: string;
    featureGone: string;
    featureChanged: string;
    openTest: string;
    runTest: string;
    openInEditor: string;
    loading: string;
    /** Trying the steps before they are saved. */
    try: (params: Count) => string;
    tryAgain: string;
    tryFirst: string;
    trying: (params: Readonly<{ step: number; total: number }>) => string;
    tryingMany: (params: Readonly<{ done: number; total: number }>) => string;
    worked: (params: Readonly<{ steps: number; time: string }>) => string;
    workedMany: (params: Readonly<{ worked: number; total: number }>) => string;
    /** The test stops where the tester saw the app fail. */
    failsLikeReview: (params: Readonly<{ step: number }>) => string;
    /** It stops somewhere else, so the test or the state of the app needs a look. */
    stopsAt: (params: Readonly<{ step: number }>) => string;
    /** A replay that stopped earlier says nothing about the problem in the Review. */
    checkNotReached: string;
    notTried: string;
    worksNow: string;
    /** Stands like `check` before what the page showed instead. */
    seen: string;
    notOnPage: string;
    stepFailed: string;
    testerGotPast: (params: Readonly<{ address: string | null }>) => string;
    notOpened: string;
    checkApp: (params: Readonly<{ address: string }>) => string;
    saveAnyway: string;
    stop: string;
    openRun: string;
    /** Stand like `check` before the exact text that the test types, chooses, opens or looks for. */
    types: string;
    chooses: string;
    goesTo: string;
    expects: string;
    /** The key by its name, where an exact text has nothing else to see; `noText` where it is empty. */
    spaceKey: string;
    noText: string;
    whyText: string;
    keepText: string;
    keepTextLine: string;
    whyProtected: string;
    whyUnreadable: string;
    whyCheck: string;
    whyNoCheck: string;
    withAgentCheck: string;
    withAgentCheckLine: (params: Readonly<{ expected: string }>) => string;
    /** Nobody said what to expect: the person who gives the check to an agent does. */
    writeCheckLine: string;
    mustHold: string;
    mustHoldExample: string;
    skipCheck: string;
    skipCheckLine: string;
    agentChecks: string;
    notChecked: string;
    /** The skill file that tells the next tester or agent how the repository's app is tried. */
    howToTry: Readonly<{
        title: string;
        savedTitle: string;
        subtitle: string;
        offer: (params: Readonly<{ app: string }>) => string;
        theApp: string;
        review: string;
        readOnly: string;
        noFolder: string;
        noBranch: string;
        loading: string;
        newFile: string;
        existingFile: string;
        then: string;
        commitTo: (params: Readonly<{ branch: string }>) => string;
        commitLine: string;
        openPullRequestLong: string;
        pullRequestLine: (params: Readonly<{ branch: string }>) => string;
        note: string;
        notNow: string;
        commit: string;
        openPullRequest: string;
        same: string;
        changed: string;
        readAgain: string;
        committed: (params: Readonly<{ branch: string }>) => string;
        opened: (params: Readonly<{ number: number | null }>) => string;
        toFinish: string;
        showPullRequest: string;
        leftover: (params: Readonly<{ folder: string }>) => string;
        folderThere: (params: Readonly<{ folder: string }>) => string;
        uncommitted: (params: Readonly<{ path: string }>) => string;
        afterCommit: string;
    }>;
}>;

export function createReviewTestTranslations(copy: ReviewTestCopy) {
    return { reviewTests: copy };
}
