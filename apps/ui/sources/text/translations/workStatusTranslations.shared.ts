

export type WorkStatusTranslations = Readonly<{
    buckets: Readonly<{
        needs_you: string;
        working: string;
        finished: string;
        idle: string;
        offline: string;
    }>;
    items: Readonly<{
        tab: string;
        done: (params: { done: string; total: string }) => string;
        tally: (params: { done: string; total: string }) => string;
        number: (params: { number: string }) => string;
        unread: string;
        more: (params: { count: string }) => string;
    }>;
    /** Where a piece of work stands: the groups of a Work Board and of a job's parts. */
    pieces: Readonly<{
        needs_you: string;
        can_start: string;
        working: string;
        waiting: string;
        ready_for_review: string;
        done: string;
        stopped: string;
        canceled: string;
    }>;
    /** The short word a pending request shows in a row's status slot. */
    words: Readonly<{
        permission: string;
        question: string;
        waiting: string;
    }>;
}>;



export const en: WorkStatusTranslations = {
    buckets: {
        needs_you: 'Needs you',
        working: 'Working',
        finished: 'Finished',
        idle: 'Idle',
        offline: 'Offline',
    },
    pieces: {
        needs_you: 'Needs you',
        can_start: 'Can start',
        working: 'Working',
        waiting: 'Waiting',
        ready_for_review: 'Ready for review',
        done: 'Done',
        stopped: 'Stopped',
        canceled: 'Canceled',
    },
    /** The items a Run goes over, as one picture and a Board. */
    items: {
        tab: 'Items',
        done: ({ done, total }: { done: string; total: string }) => `${done} of ${total} are done`,
        tally: ({ done, total }: { done: string; total: string }) => `${done} of ${total}`,
        number: ({ number }: { number: string }) => `Item ${number}`,
        unread: 'Not read yet',
        more: ({ count }: { count: string }) => `${count} not read yet`,
    },
    words: {
        permission: 'Permission',
        question: 'Question',
        waiting: 'Waiting',
    },
};


export const workStatusTranslationsEnglish = { en: { ...en, task: { stopped: 'Stopped', linkFailed: "The session was created, but its task link wasn’t saved. Retry to link the same session." } } };