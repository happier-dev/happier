

export type HomeWidgetTranslation = Readonly<{
    /** The frame's footer row: where the widget leads. */
    open: (params: Readonly<{ destination: string }>) => string;
    /** The stale footer: last-known rows are shown because the refresh did not answer. */
    refreshFailed: string;
    latestRunsTitle: string;
    latestRunsLoading: string;
    latestRunsEmptyTitle: string;
    latestRunsEmptyReason: string;
    latestRunsErrorTitle: string;
    latestRunsErrorReason: string;
    /** The "Your Home" widget: the Home as a planet, its machines as moons (atmosphere moment). */
    yourHomeTitle: string;
    yourHomeDescription: string;
    yourHomeOnline: (params: Readonly<{ online: number; total: number }>) => string;
    yourHomeSessions: (params: Readonly<{ count: number }>) => string;
    yourHomeWorking: (params: Readonly<{ count: number }>) => string;
    yourHomeWorkingOn: (params: Readonly<{ machines: number }>) => string;
    yourHomeOnlineOf: (params: Readonly<{ total: number }>) => string;
    /** Latest runs at Small (Home widgets r5): the runs that went well of those counted, over today or the recent window. */
    latestRunsSummaryOf: (params: Readonly<{ succeeded: number; total: number }>) => string;
    latestRunsWentWell: (params: Readonly<{ period: 'today' | 'recent'; total: number }>) => string;
    latestRunsLongest: (params: Readonly<{ duration: string }>) => string;
    latestRunsNow: string;
    yourHomeOffline: (params: Readonly<{ lastSeen: string }>) => string;
    yourHomeEmptyTitle: string;
    yourHomeEmptyBody: string;
    /** Machines that do not fit the legend, as one row. */
    yourHomeMore: (params: Readonly<{ count: number }>) => string;
}>;


export const homeWidgetTranslationsEnglish = { en: {
        open: ({ destination }) => `Open ${destination}`,
        refreshFailed: 'Couldn’t refresh',
        latestRunsTitle: 'Workflows',
        latestRunsLoading: 'Loading the latest runs',
        latestRunsEmptyTitle: 'No runs yet',
        latestRunsEmptyReason: 'Each workflow run shows here, with how it went.',
        latestRunsErrorTitle: 'Couldn’t load the latest runs',
        latestRunsErrorReason: 'Your Home didn’t answer. Check the connection, then try again.',
        yourHomeTitle: 'Your Home',
        yourHomeDescription: 'Your machines circling your Home, and what needs you',
        yourHomeOnline: ({ online, total }) => `${online} of ${total} online`,
        yourHomeSessions: ({ count }) => (count === 1 ? '1 session' : `${count} sessions`),
        yourHomeWorking: ({ count }) => `${count} working`,
        yourHomeWorkingOn: ({ machines }) => (machines === 1 ? 'working on 1 machine' : `working on ${machines} machines`),
        yourHomeOnlineOf: ({ total }) => `of ${total} online`,
        latestRunsSummaryOf: ({ succeeded, total }) => `${succeeded} of ${total}`,
        latestRunsWentWell: ({ period, total }) => period === 'today'
            ? (total === 1 ? 'run went well today' : 'runs went well today')
            : (total === 1 ? 'recent run went well' : 'recent runs went well'),
        latestRunsLongest: ({ duration }) => `The longest took ${duration}.`,
        latestRunsNow: 'Now',
        yourHomeOffline: ({ lastSeen }) => `Offline · last seen ${lastSeen}`,
        yourHomeEmptyTitle: 'No machines yet',
        yourHomeEmptyBody: 'Machines circle your Home once they join.',
        yourHomeMore: ({ count }) => `${count} more`,
    } } satisfies Pick<Readonly<Record<string, HomeWidgetTranslation>>, "en">;
