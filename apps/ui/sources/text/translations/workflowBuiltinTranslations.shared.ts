import { BUILTIN_WORKFLOW_TITLES_V1 } from '@happier-dev/protocol/workflows/workflowRunDisplayMetadataV1';

export type WorkflowBuiltinTranslations = typeof en;



export const en = {
    previewSteps: {
        'builtin:keep-going': {
            turns: "Keep going until done",
            "goal-met": "If the goal is met",
            "continue": "Keep going toward your goal",
            "check": "Check progress",
            "second-opinion": "Ask for a second opinion",
            "second-opinion-disagreed": "If the second opinion disagrees",
            "notify": "Tell me about it",
            "complete-goal": "Mark the goal complete",
            "detach": "Stop keeping going",
        },
        'builtin:review-and-converge': {
            "review-composition": "Run the selected Review steps",
            "review-steps": "Review the changes",
            "review": "Review the changes",
        },
        'builtin:plan-with-a-panel': {
            planners: "Plan with a panel",
            "participant-planners": "Plan with the selected participants",
            synthesis: "Synthesize the plan",
            "plan": "Draft a plan",
            "participant-plan": "Draft a plan",
        },
        'builtin:open-a-pull-request': {
            "second-opinion": "Ask for a second opinion",
            "second-opinion-disagreed": "If the second opinion disagrees",
            "open-pr": "Open a pull request",
            "confirm-open-pr": "Review the risks",
        },
        'builtin:fresh-opinions': {
            opinions: "Everyone answers on their own",
            outcomes: "Collect the answers",
            synthesize: "Sum up the answers",
            "answer": "Fresh opinions",
            "choose-synthesizer": "Who sums it up",
            "selected-synthesis": "Sum up the answers",
            "synthesis": "Sum up the answers",
        },
        'builtin:parallel-implementations': {
            implementations: "Implement independently",
            compare: "Compare implementations and choose",
            "first": "First",
            "second": "Second",
            "third": "Third",
            "implement-first": "Implement the task",
            "implement-second": "Implement the task",
            "implement-third": "Implement the task",
        },
        'builtin:answer-and-review': {
            answer: "Answer the question",
            reviewed: "Review the answer",
            "review": "Review the answer",
        },
        'builtin:debate': {
            rounds: "Debate the question",
            "context": "Prepare the round",
            "speakers": "Everyone answers",
            "reply": "Answer",
            "outcomes": "Collect the answers",
            "digest": "Sum up the round",
            "choose-digest-author": "Who sums it up",
            "selected-digest": "Sum up the round",
            "default-digest": "Sum up the round",
        },
        'builtin:repository-review': {
            "review-composition": "Review with the selected steps",
            "review-steps": "Review the repository",
            "review": "Review the repository",
        },
        'builtin:review-pull-request': {
            "resolve-pr": "Find the pull request in PRs & Issues",
            "observe-pr": "Read the pull request head",
            "quick-prepare": "Prepare the selected pull request",
            "quick-review": "Quick review",
            "pr-lifecycle": "Review an active pull request",
            "author-route": "Choose the review composition",
            "standard-prepare": "Prepare the selected pull request",
            "standard-review": "Standard review",
        },
    },
    previewInputs: { automationId: "Automation ID", instructions: "Instructions" },
    keepGoing: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:keep-going'], description: 'Continues until the goal is met' },
    reviewAndConverge: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:review-and-converge'], description: 'Review until the reviewers agree', apply: 'Apply', verifyAndFix: 'Verify and fix', verifyOnly: 'Verify only', rounds: 'Rounds before stopping', inputs: { engines: 'Reviewers', reviewSession: 'Session to review', useJudge: 'Let a judge settle disputes', focus: 'What to focus on', then: 'After the review', thenReport: 'Report findings', thenFix: 'Fix accepted findings' } },
    planWithAPanel: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:plan-with-a-panel'], description: 'Several agents plan side by side, then the plan waits for your review.', inputs: { request: 'Request', requestPlaceholder: 'What should the panel plan?', engines: 'Planners' } },
    parallelImplementations: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:parallel-implementations'], description: 'Implement in separate worktrees, compare the diffs, then choose a result.', inputs: { first: 'First model', second: 'Second model', third: 'Third model', modelHelp: 'Choose a model. It works in its own worktree.' } },
    freshOpinions: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:fresh-opinions'], description: 'Independent answers to the same question, with an optional summary.' },
    answerAndReview: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:answer-and-review'], description: 'One agent answers, then another reviews that exact answer.' },
    debate: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:debate'], description: 'Compare views over your chosen rounds, with a summary after each round.' },
    repositoryReview: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:repository-review'], description: 'Review the entire repository with the selected reviewers.' },
    patternInputs: { question: 'Question', participants: 'Participants', synthesis: 'Summarize the answers', synthesizer: 'Who summarizes', answerer: 'Who answers', reviewer: 'Who reviews', rounds: 'Rounds', digestAuthor: 'Who summarizes each round', previousRoundContext: 'Previous round' },
    openAPullRequest: { title: BUILTIN_WORKFLOW_TITLES_V1['builtin:open-a-pull-request'], description: 'Asks for a second opinion, then opens a pull request. If the second opinion disagrees, it waits for you.', inputs: { base: 'Base branch', title: 'Pull request title', body: 'Description', question: 'Question for the second opinion' } },
};


export const workflowBuiltinTranslationsEnglish = { en } as const;
