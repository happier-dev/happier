import { overviewTranslations, type OverviewCopy } from './overviewTranslations';


export type SessionCompanionTranslations = Readonly<{
    recap: Readonly<{ title: string }>;
    status: Readonly<{
        waitingForYou: string;
        pausedBeforeStep: (params: Readonly<{ agent: string; step: number; total: number }>) => string;
        stepOfPlan: (params: Readonly<{ step: number; total: number }>) => string;
        agentFallback: string;
    }>;
    ask: Readonly<{
        moreWaiting: (params: Readonly<{ count: number }>) => string;
    }>;
    facts: Readonly<{
        changed: string;
        context: string;
        subagentsValue: (params: Readonly<{ live: number; total: number }>) => string;
        contextValue: (params: Readonly<{ percent: number }>) => string;
        opensAgents: string;
        opensGit: string;
        opensUsage: string;
    }>;
    plan: Readonly<{
        title: string;
        description: (params: Readonly<{ agent: string }>) => string;
        progress: (params: Readonly<{ done: number; total: number }>) => string;
        progressA11y: (params: Readonly<{ done: number; total: number }>) => string;
        emptyTitle: string;
        emptyReason: string;
        stepDone: string;
        stepCurrent: string;
    }>;
    picker: Readonly<{
        open: string;
        chooseWidget: string;
        onTheBoard: (params: Readonly<{ source: string }>) => string;
    }>;
    drop: Readonly<{ keepBesideChat: string }>;
    /** Overview's groups; Needs you and In progress keep the words Work has for them. */
    overview: OverviewCopy;
    sections: Readonly<{
        environment: string; running: string; usage: string; links: string; noLinks: string; noEnvironment: string; commit: string;
        pullRequest: string;
        pullRequestOpen: (params: Readonly<{ number: number }>) => string;
        agentsCount: (params: Readonly<{ count: number }>) => string;
        servicesCount: (params: Readonly<{ count: number }>) => string;
        filesCount: (params: Readonly<{ count: number }>) => string;
        more: (params: Readonly<{ count: number }>) => string;
        context: string;
        machineFolderA11y: (params: Readonly<{ machine: string; folder: string }>) => string;
    }>;
    freshness: Readonly<{ machineOffline: (params: Readonly<{ machine: string }>) => string; sessionDisconnected: string; waitingForUpdates: string }>;
    needsYouA11y: (params: Readonly<{ count: number }>) => string;
}>;


export const sessionCompanionTranslationsEnglish = { en: {
        recap: { title: 'Recap' },
        status: {
            waitingForYou: 'Waiting for you',
            pausedBeforeStep: ({ agent, step, total }) => `${agent} paused before step ${step} of ${total}`,
            stepOfPlan: ({ step, total }) => `Step ${step} of ${total} in the plan`,
            agentFallback: 'The agent',
        },
        ask: {
            moreWaiting: ({ count }) => `${count} more waiting`,
        },
        facts: {
            changed: 'changed',
            context: 'context',
            subagentsValue: ({ live, total }) => (live > 0 ? `${live} of ${total}` : `${total}`),
            contextValue: ({ percent }) => `${percent}%`,
            opensAgents: 'Opens Agents',
            opensGit: 'Opens Git',
            opensUsage: 'Opens usage',
        },
        plan: {
            title: 'Plan',
            description: ({ agent }) => `${agent}’s to-do list for this session`,
            progress: ({ done, total }) => `${done} of ${total}`,
            progressA11y: ({ done, total }) => `${done} of ${total} done`,
            emptyTitle: 'No plan yet',
            emptyReason: 'When the agent writes a to-do list, it shows up here, step by step.',
            stepDone: 'Done',
            stepCurrent: 'Current step',
        },
        picker: {
            open: 'Add to Overview',
            chooseWidget: 'Choose a widget…',
            onTheBoard: ({ source }) => `${source} · on the board`,
        },
        drop: { keepBesideChat: 'Keep beside your chat' },
        overview: overviewTranslations.en,
        sections: { environment: 'Environment', running: 'Running', usage: 'Usage', links: 'Links', noLinks: 'No links yet', noEnvironment: 'No folder or branch yet', commit: 'Commit',
            pullRequest: "Pull request", pullRequestOpen: ({ number }) => `#${number} · Open`, agentsCount: ({ count }) => (count === 1 ? "1 agent" : `${count} agents`), servicesCount: ({ count }) => (count === 1 ? "1 service on this Machine" : `${count} services on this Machine`), filesCount: ({ count }) => (count === 1 ? '1 file' : `${count} files`), more: ({ count }) => `${count} more`, context: 'Context', machineFolderA11y: ({ machine, folder }) => `${machine}, ${folder}` },
        freshness: { machineOffline: ({ machine }) => `${machine} is offline`, sessionDisconnected: "The session isn’t connected", waitingForUpdates: "Waiting for the session to check in" },
        needsYouA11y: ({ count }) => `Overview, ${count} waiting for you`,
    } } as const satisfies Pick<Readonly<Record<string, SessionCompanionTranslations>>, "en">;
