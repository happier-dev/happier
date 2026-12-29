

export const en = {
    row: {
        notSet: 'Not set',
    },
    keepGoing: {
        title: 'Keep going until done',
        nativeDescription: ({ agent }: { agent: string }) => `${agent} keeps working toward the goal on its own.`,
        description: 'After each of your turns, an agent checks the goal and continues until it\'s done, out of budget or making no progress.',
        roundsPrefix: 'Stop after',
        roundsSuffix: 'rounds',
        roundsLabel: 'Rounds before stopping',
        strikesPrefix: 'Stop after',
        strikesSuffix: 'checks without progress',
        strikesLabel: 'Checks without progress before stopping',
        secondOpinionTitle: 'Independent check before finishing',
        secondOpinionDescription: 'Before the goal is marked done, a second agent checks it. If it disagrees, you get a notification and the goal stays open.',
        budgetUnreported: ({ agent }: { agent: string }) => `${agent} doesn't report token usage, so only the rounds and progress checks apply.`,
    },
    standing: {
        notStarted: 'Nothing has started yet.',
        thisIsTheGoal: 'This is the goal now. Nothing has started.',
        start: 'Start now',
        change: 'Change it',
        stillOpen: 'Goal still open',
        rounds: ({ count }: { count: number }) => count === 1 ? 'Stopped after one round' : `Stopped after ${count} rounds`,
        checks: ({ count }: { count: number }) => count === 1 ? 'Stopped after a check without progress' : `Stopped after ${count} checks without progress`,
        budget: 'Token budget used up',
        changeBudget: 'Change budget',
        secondOpinion: 'The independent check disagreed',
        goalChanged: 'The goal changed during the check',
        agentFinished: 'Agent finished',
        interrupted: 'Stopped before it was done',
        failed: 'The last run failed',
        paused: 'Paused. The agent won’t continue by itself.',
        pauseHint: 'The agent stops continuing by itself. Tasks can still start.',
        openRun: 'Open the run',
        startMessage: 'Start working toward the goal.',
        continueMessage: 'Keep working toward the goal.',
        othersHere: 'Others are in this session too. When the agent goes on by itself, it has only the rights everyone here has, so it asks more often.',
        resumeFirst: 'This agent takes a goal only while the session is open. Resume the session, then set the goal.',
    },
};


export const goalControlTranslationsEnglish = { en };