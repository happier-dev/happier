

type WayOfWorkingTranslation = Readonly<{ title: string; summary: string; request: string; result: string }>;

export type HomeComposerTranslation = Readonly<{
    starter: Readonly<{ explain: string; fixTest: string; automation: string }>;
    chip: Readonly<{ changes: string; explain: string; fixTest: string; automation: string }>;
    goodFirstSession: string;
    /** Ways of working: ready first requests in Start as and the composer's slash menu. */
    ways: Readonly<{
        title: string; description: string; request: string; result: string; needs: string;
        crew: string; openCrew: string; crewFailed: string; use: string;
        items: Readonly<Record<'buildFeature' | 'fixBug' | 'research', WayOfWorkingTranslation>
            & Record<'keepHealthy' | 'answerCustomers', WayOfWorkingTranslation & Readonly<{ withoutGitHub: string }>>>;
    }>;
    suggestionsLabel: string;
    draftOpenBelow: string;
    summarizeProjectSince: (params: Readonly<{ project: string; day: string }>) => string;
    summarizeProjectToday: (params: Readonly<{ project: string }>) => string;
    sessionsSince: (params: Readonly<{ count: number; day: string }>) => string;
    sessionsToday: (params: Readonly<{ count: number }>) => string;
}>;



export const starterPrompts = {
    starter: {
        explain: 'Explain how this project is organized',
        fixTest: 'Find a failing test and fix it',
        automation: 'Create a workflow that runs every morning',
    },
    goodFirstSession: 'A good first session',
};


export const homeComposerTranslationsEnglish = { en: {
        ...starterPrompts,
        chip: { changes: "Project changes", explain: "Project structure", fixTest: "Failing test", automation: "Storage review" },
        ways: {
            title: 'Ways of working',
            description: 'A first request you can change before you send it',
            request: 'Your first request',
            result: 'What you get',
            needs: 'Works with',
            crew: 'With a crew',
            openCrew: 'Set up this crew',
            crewFailed: 'That crew couldn’t be opened. Try again.',
            use: 'Use this request',
            items: {
                buildFeature: {
                    title: 'Build a feature',
                    summary: 'From the idea to something you can try',
                    request: 'Build a feature from start to finish. If I haven’t said what it should do, ask me first. Then build it, test it and show me how to try it. Ask me before you bring in other agents.',
                    result: 'The working change in your project, what was tested, and how to try it.',
                },
                fixBug: {
                    title: 'Fix a bug',
                    summary: 'Find the cause, repair it and prove it',
                    request: 'Fix a bug. If I haven’t said what goes wrong, ask me first. Reproduce it, repair the cause and show that it no longer happens. Ask me before you bring in other agents.',
                    result: 'The cause in plain words, the repair, and a check that fails without it.',
                },
                keepHealthy: {
                    title: 'Keep it healthy',
                    summary: 'See what needs care before it breaks',
                    request: 'Look over this project and tell me what needs care: failing checks, outdated or unsafe packages, and loose ends. Put the most important first. Repair only what I pick.',
                    result: 'A short list, the most important first. Nothing changes until you pick.',
                    withoutGitHub: 'Without it, failing checks and alerts on GitHub are left out.',
                },
                answerCustomers: {
                    title: 'Answer customers',
                    summary: 'A draft for each open question, nothing sent',
                    request: 'Draft answers to our open customer questions. Take them from our GitHub issues or from what I paste here. Show each question, your draft and what it’s based on. Don’t send anything.',
                    result: 'One draft per question, with what it’s based on. You decide what goes out.',
                    withoutGitHub: 'Without it, paste the questions into your message.',
                },
                research: {
                    title: 'Research a question',
                    summary: 'A short answer with its sources',
                    request: 'Research a question and write a short answer. If I haven’t said what I want to know, ask me first. Compare the options, link each important claim to its source and say what’s still uncertain. Don’t change any files.',
                    result: 'A one-page answer, the options side by side, and a link for each claim.',
                },
            },
        },
        suggestionsLabel: 'Suggestions',
        draftOpenBelow: 'Your draft is open below',
        summarizeProjectSince: ({ project, day }) => `Summarize what changed in ${project} since ${day}`,
        summarizeProjectToday: ({ project }) => `Summarize what changed in ${project} today`,
        sessionsSince: ({ count, day }) => (count === 1 ? `1 session since ${day}` : `${count} sessions since ${day}`),
        sessionsToday: ({ count }) => (count === 1 ? '1 session today' : `${count} sessions today`),
    } } satisfies Pick<Readonly<Record<string, HomeComposerTranslation>>, "en">;
