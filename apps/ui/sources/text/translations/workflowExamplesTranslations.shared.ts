

export type ExampleCopy = Readonly<{ title: string; description: string }>;



export type Copy = Readonly<{
    title: string; fromExample: string; description: string; sessionDescription: string; use: string; chooseSession: string; builtInDescription: string;
    /** An example card's footer fact (07 S2 "{n} steps"). */
    stepCount: (params: { count: number }) => string;
    askOnce: ExampleCopy; reviewPullRequest: ExampleCopy & Readonly<{ inputs: Readonly<Record<'pullRequest' | 'session' | 'quickReview', string>> }>; workThroughEachFile: ExampleCopy;
    investigateFailingPrCheck: ExampleCopy; reviewOpenedPullRequest: ExampleCopy;
    weeklyDependencyCheck: ExampleCopy; investigateNewSentryIssue: ExampleCopy;
    dailySelfRepair: ExampleCopy; repoHygieneSweep: ExampleCopy;
    workALabelledQueue: ExampleCopy; fixAnIncident: ExampleCopy; workThroughAJob: ExampleCopy; taskResultPost: ExampleCopy;
    incidentTask: ExampleCopy; incidentTaskOwner: ExampleCopy; jobTask: ExampleCopy; watchCiUntil: ExampleCopy; pullRequestBase: ExampleCopy; independentReviewer: ExampleCopy;
    checkFirstCiFailure: ExampleCopy; checkFirstSentryRegression: ExampleCopy;
    checkFirstDeploymentHealth: ExampleCopy; checkFirstDependencyAdvisory: ExampleCopy;
    checkFirstFlakyTestEvidence: ExampleCopy;
    notifyWhenSessionBlocked: ExampleCopy; triageSessionQuestions: ExampleCopy; summarizeArrivedFile: ExampleCopy;
    repairUntilItPasses: ExampleCopy; triageAnIssue: ExampleCopy; fixAssignedIssue: ExampleCopy; morningDigest: ExampleCopy; deployOnPush: ExampleCopy;
    notifyWhenAgentWaits: ExampleCopy; dailySummaryInSession: ExampleCopy; memoryUpkeepInSession: ExampleCopy;
    installDepsInWorktree: ExampleCopy; testAfterEveryTurn: ExampleCopy; noSessions: string;
    checkForDrift: ExampleCopy; runJobOnSchedule: ExampleCopy;
    deploymentMove: ExampleCopy; deploymentDataMove: ExampleCopy; backupVerify: ExampleCopy; nightlyBackups: ExampleCopy; restoreDrill: ExampleCopy; dailyHealthDigest: ExampleCopy; restartWhenNeeded: ExampleCopy;
    /** What a session-bound example does when it is offered inside that Session (no session to choose). */
    sessionNotifyDescription: string; sessionDailySummaryDescription: string; sessionTestDescription: string;
    /** The quiet mark beside an example the catalog added recently (lab `b-habit T`, Memory upkeep). */
    newTag: string;
    /** The full picker's search: its placeholder and what it says when nothing matches. */
    searchPlaceholder: string;
    noMatch: (params: { query: string }) => string;
}>;


export const workflowExamplesTranslationsEnglish: Pick<Record<'en'|'de'|'es'|'fr'|'it'|'pt'|'ca'|'pl'|'ru'|'ja'|'zhHans'|'zhHant', Copy>, "en"> = { en: {
        investigateFailingPrCheck: { title: "Investigate failed PR checks", description: "Choose a GitHub source and investigate failed checks for a pull request." },
        reviewOpenedPullRequest: { title: "Review a newly opened pull request", description: "Choose a GitHub source and set up a review for newly opened pull requests." },
        weeklyDependencyCheck: { title: "Check dependencies weekly", description: "Choose a project and turn on the weekly schedule for a read-only dependency check." },
        investigateNewSentryIssue: { title: "Investigate a new Sentry issue", description: "Choose a Sentry source and investigate newly opened issues." },
        dailySelfRepair: { title: 'Daily self-repair', description: 'Review failed runs and file follow-up tasks. Add a daily schedule to run it automatically.' },
        repoHygieneSweep: { title: 'Repo hygiene sweep', description: 'Run a whole-repository Hunt with the reviewers and checks you choose.' },
        workALabelledQueue: { title: 'Work a labelled queue', description: 'Claim Tasks labelled agent-ok, review the fix, and open a pull request.' },
        taskResultPost: { title: 'Post the result on the issue or pull request', description: 'After the Task is ready for review, post a short summary and pull request link to its linked GitHub issue or pull request.' },
        incidentTask: { title: 'Task', description: 'The ID of the incident Task.' },
        incidentTaskOwner: { title: 'Task owner', description: 'The Account ID of the Task’s owner. It’s filled in when you start from a Task.' },
        watchCiUntil: { title: 'Stop watching CI at', description: 'A time in Unix milliseconds.' },
        pullRequestBase: { title: 'Base branch', description: 'The branch the pull request goes into.' },
        independentReviewer: { title: 'Reviewer', description: 'Reviews the work before the pull request opens.' },
        fixAnIncident: { title: 'Fix an incident', description: 'Choose an incident Task, get an independent review of the investigation, and open a pull request with the fix.' },
        workThroughAJob: { title: "Work through a job", description: "Work through the available Tasks in a job or phase one at a time, leave results for review, and report what remains." },
        jobTask: { title: "Job or phase", description: "The Task ID of the job or phase." },
        checkFirstCiFailure: { title: 'Check-first CI failure', description: 'Run a quiet check for failing CI jobs first; wake an agent only when something actually fails.' },
        checkFirstSentryRegression: { title: 'Check-first Sentry regression', description: 'Filter Sentry regressions with a quiet code check and wake an agent only when triage is needed.' },
        checkFirstDeploymentHealth: { title: 'Check-first deployment health', description: 'Check deployment health quietly on a schedule and wake an agent only when findings appear.' },
        checkFirstDependencyAdvisory: { title: 'Check-first dependency advisory', description: 'Review a supplied list of dependency advisories. Start an agent when the list contains findings.' },
        checkFirstFlakyTestEvidence: { title: 'Check-first flaky test evidence', description: 'Review a supplied list of flaky test evidence. Start an agent when the list contains findings.' },
        notifyWhenSessionBlocked: { title: 'Notify me when a session is blocked', description: 'Get a notification whenever a session is blocked and needs your attention to unblock it.' },
        triageSessionQuestions: { title: 'Triage session questions', description: 'Check the triggering question, answer within your approval profile, and leave uncertain questions for you.' },
        summarizeArrivedFile: { title: 'Summarize an arrived file', description: 'Classify a settled file in a watched folder with a tool-free decision step, then summarize and notify when it needs attention.' },
        sessionNotifyDescription: "A notification whenever this session’s agent needs your input.",
        sessionDailySummaryDescription: "A summary here every day at 09:00.",
        sessionTestDescription: "Run an editable test command after every completed, failed or cancelled turn.",
        newTag: 'New',
        searchPlaceholder: "Search examples",
        noMatch: ({ query }: { query: string }) => `No examples match “${query}”`,
        notifyWhenAgentWaits: { title: 'Notify me when an agent waits', description: 'Choose a session and get a notification whenever its agent needs your input.' },
        dailySummaryInSession: { title: 'Daily summary in this session', description: 'Choose a session for a summary every day at 09:00.' },
        memoryUpkeepInSession: { title: 'Memory upkeep', description: 'Review this session’s memory every Sunday at 09:00 and keep useful facts current.' },
        installDepsInWorktree: { title: 'Install deps on a new worktree', description: 'Create a new worktree and run an editable install command there.' },
        testAfterEveryTurn: { title: 'Test after every turn', description: 'Choose a session and run an editable test command after every completed, failed or cancelled turn.' },
        checkForDrift: { title: "Check for drift", description: "Compare a deployed service with its expected setup. Nothing is changed." },
        runJobOnSchedule: { title: "Run a job on a schedule", description: "Choose a service and edit the command in the draft, then turn on its schedule. No agent is involved." },
        deploymentMove: { title: 'Move to another Machine', description: 'Move a repository or stored Compose app without Domains or local data. Deploy saved changes first. The source stays online until the destination is healthy.' },
        deploymentDataMove: { title: "Move a database", description: "Pause source writes, verify a final backup, restore and check the destination, then connect and deploy the app in a Workflow. Old data stays. An uncertain cutover needs your decision." },
        backupVerify: { title: "Verify a backup", description: "Check one backup snapshot at the level you choose. Nothing is restored or changed." },
        nightlyBackups: { title: "Nightly backups", description: "Back up your data, verify every new snapshot, then keep only what your retention allows. Turn on its schedule to run it each night." },
        restoreDrill: { title: 'Restore drill', description: "Proves your backups restore: puts a copy in a separate environment, checks its data, then stops it." },
        dailyHealthDigest: { title: "Daily health digest", description: "Sum up how your environments and services did and send it to you. Add a trigger to get it every day." },
        restartWhenNeeded: { title: 'Restart when needed', description: 'Check Setup’s update facts on a schedule and restart only when needed. Maintenance windows and normal reboot approvals still apply.' },
        noSessions: 'Start a working session to use this template.',
        title: 'Start from an example', fromExample: 'From an example', description: 'Each one opens as a draft. Nothing runs until you choose Run now.', sessionDescription: 'Each one opens as a draft in this session. Nothing runs until you turn it on.', use: 'Use this', chooseSession: 'Choose a session…', builtInDescription: 'Part of Happier. Duplicate one to change it.', stepCount: ({ count }) => `${count} ${count === 1 ? 'step' : 'steps'}`,
        askOnce: { title: 'Ask once', description: 'One step: ask an agent for something and get its answer.' },
        reviewPullRequest: { title: 'Review a pull request', description: 'Paste a pull request link, or enter its number, to review the current head once.',
            inputs: { pullRequest: 'Pull request link or number', session: 'Session with the repository checkout', quickReview: 'Quick review composition' } },
        workThroughEachFile: { title: 'Work through each file', description: 'For each file in a list, one at a time: analyze it, then review the change.' },
        repairUntilItPasses: { title: 'Repair until it passes', description: 'Fix and check, repeating until the check passes or the attempts you allow run out. Then you review the last fix.' },
        triageAnIssue: { title: 'Triage an issue', description: "Classify an issue. If it's a bug, fix it; otherwise draft a reply." },
        fixAssignedIssue: { title: 'Fix issues given to me', description: 'When an issue is assigned to you, an agent takes it and begins.' },
        morningDigest: { title: 'Morning digest', description: 'Sum up what changed in your project and send it to you. Add a trigger to get it every morning.' },
        deployOnPush: { title: 'Deploy on push or merge', description: 'Configure an authorized repository trigger and a fixed Environment to deploy the event’s exact commit through an Action, without an agent.' },
    } };
