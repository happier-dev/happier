type Count = Readonly<{ count: number }>;

/** Keeping what a tester did in a Review as a test (QA lab `qsave`). */
export type ReviewTestCopy = Readonly<{
    open: (params: Count) => string;
    title: (params: Count) => string;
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
    openTest: string;
    runTest: string;
    openInEditor: string;
    loading: string;
}>;

export function createReviewTestTranslations(copy: ReviewTestCopy) {
    return { reviewTests: copy };
}
