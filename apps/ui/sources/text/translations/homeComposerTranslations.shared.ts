

export type HomeComposerTranslation = Readonly<{
    starter: Readonly<{ explain: string; fixTest: string; automation: string }>;
    chip: Readonly<{ changes: string; explain: string; fixTest: string; automation: string }>;
    goodFirstSession: string;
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
        suggestionsLabel: 'Suggestions',
        draftOpenBelow: 'Your draft is open below',
        summarizeProjectSince: ({ project, day }) => `Summarize what changed in ${project} since ${day}`,
        summarizeProjectToday: ({ project }) => `Summarize what changed in ${project} today`,
        sessionsSince: ({ count, day }) => (count === 1 ? `1 session since ${day}` : `${count} sessions since ${day}`),
        sessionsToday: ({ count }) => (count === 1 ? '1 session today' : `${count} sessions today`),
    } } satisfies Pick<Readonly<Record<string, HomeComposerTranslation>>, "en">;
