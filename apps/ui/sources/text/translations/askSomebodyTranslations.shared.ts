/**
 * Ask somebody (a question the person doesn't want to answer alone): the one window, and what a question says while
 * somebody looks at it. `count` is always the number of questions; the person's own product word is "question".
 */
export type AskSomebodyCopy = Readonly<{
    open: string;
    openDescription: string;
    /** The accessible name of a question's "…" menu. */
    more: string;
    /** Under "Dismiss question" there: what the asker does then. */
    dismissDescription: string;
    title: (params: { count: number }) => string;
    /** The radio group's accessible name. */
    who: string;
    kinds: Readonly<{ asker: string; agent: string; session: string; bot: string; person: string }>;
    /** One line under each choice: what they read. */
    reads: Readonly<{
        asker: (params: { count: number }) => string;
        agent: (params: { count: number; folder: string | null }) => string;
        session: (params: { count: number }) => string;
        bot: (params: { count: number }) => string;
        person: (params: { count: number }) => string;
    }>;
    /** Joined after the reading line. */
    otherAccount: string;
    somebodyElse: string;
    somebodyElseDescription: string;
    somebodyElseTitle: string;
    nobody: string;
    sendMode: string;
    iSend: (params: { count: number }) => string;
    theyAnswer: (params: { count: number }) => string;
    iSendLine: (params: { name: string }) => string;
    agentAnswersLine: (params: { name: string; count: number }) => string;
    personAnswersLine: (params: { name: string }) => string;
    gets: (params: { name: string }) => string;
    getsQuestions: (params: { count: number }) => string;
    getsLine: string;
    /** The chats the questions come from; `count` is the number of chats. */
    source: (params: { count: number }) => string;
    sourceStays: (params: { count: number }) => string;
    sourceOpen: (params: { name: string; count: number }) => string;
    looksAt: (params: { name: string }) => string;
    mayAnswer: (params: { name: string }) => string;
    youAnswer: string;
    permissionsStay: string;
    addLabel: string;
    addPlaceholder: string;
    lineFor: (params: { name: string }) => string;
    linePlaceholder: string;
    addPassage: string;
    passagesTitle: (params: { name: string }) => string;
    passagesSubtitle: string;
    passagesEmpty: string;
    usePassages: (params: { count: number }) => string;
    removePassage: string;
    noteTurn: string;
    notePerson: (params: { name: string }) => string;
    ask: (params: { name: string }) => string;
    shareFirst: (params: { count: number }) => string;
    shareFirstLine: (params: { name: string }) => string;
    failed: string;
    leftOutTitle: string;
    leftOut: (params: { name: string; questions: string }) => string;
    help: Readonly<{
        asking: (params: { name: string }) => string;
        looking: (params: { name: string }) => string;
        lookingMayAnswer: (params: { name: string }) => string;
        has: (params: { name: string }) => string;
        hasMayAnswer: (params: { name: string }) => string;
        waiting: (params: { name: string }) => string;
        /** Accepted, but the message that tells them is missing. */
        untold: (params: { name: string }) => string;
        /** Asking failed after the chat was opened to them. */
        questionNotSent: string;
        sharedSession: (params: { name: string }) => string;
        sharedSessions: (params: { name: string; shared: number; total: number }) => string;
        takingBack: (params: { name: string }) => string;
        stopped: (params: { name: string }) => string;
        failed: (params: { name: string }) => string;
        notConfirmed: (params: { name: string }) => string;
        noAnswer: (params: { name: string }) => string;
        stop: string;
        takeBack: string;
        tryAgain: string;
        checkAgain: string;
        askAgain: string;
        askElse: string;
        use: string;
        open: string;
        /** The advice stands in the answer as a draft. */
        filledIn: string;
        kept: string;
    }>;
}>;

export function createAskSomebodyTranslations(copy: AskSomebodyCopy) {
    return { askSomebody: copy };
}
