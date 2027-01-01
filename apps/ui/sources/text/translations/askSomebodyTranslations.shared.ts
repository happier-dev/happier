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
    kinds: Readonly<{ asker: string; agent: string; session: string; bot: string; person: string; yourSession: string; yourBot: string }>;
    /** One line under each choice: what they read. */
    reads: Readonly<{
        asker: (params: { count: number }) => string;
        agent: (params: { count: number; folder: string | null }) => string;
        session: (params: { count: number }) => string;
        bot: (params: { count: number }) => string;
        person: (params: { count: number }) => string;
        /** With the chats behind the questions opened to them. */
        personOpen: (params: { count: number; chats: number }) => string;
    }>;
    /** Joined after the reading line. */
    otherAccount: string;
    somebodyElse: string;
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
    /** The chats the questions come from; `count` is the number of chats, `title` the only one's name. */
    source: (params: { count: number; title: string }) => string;
    sourceStays: (params: { count: number }) => string;
    sourceOpen: (params: { name: string; count: number }) => string;
    canOpen: (params: { count: number }) => string;
    alreadyOpen: (params: { name: string; count: number }) => string;
    /** Stands before a chat's link in the person's message. */
    sourceLink: string;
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
    /** Why a question can’t be given away; it stands under the question. */
    stays: Readonly<{
        moneyPerson: (params: { name: string }) => string;
        money: string;
        customers: string;
        people: string;
        borrowed: (params: { name: string }) => string;
        asksItself: (params: { name: string }) => string;
        notYours: string;
        notKnown: string;
    }>;
    /** What stays with a person: `action` says it of anything refused without a cause, the others of a question and why. */
    needsPerson: Readonly<{ action: string; question: string; secret: string; money: string; customers: string }>;
    /** They can open the chat but not answer in it. */
    shareEditLine: (params: { name: string; level: string }) => string;
    changed: string;
    failed: string;
    leftOutTitle: string;
    leftOut: (params: { name: string; questions: string }) => string;
    /** What the asked person sees in their own Inbox, and how they answer. */
    you: Readonly<{
        asks: (params: { name: string; count: number }) => string;
        /** Under it, when no line was written along: who sends the answer. */
        sends: (params: { name: string; count: number }) => string;
        orWrite: string;
        answer: string;
        why: string;
        more: string;
        openChat: (params: { title: string }) => string;
        cannotSay: string;
        /** The reply that button sends. */
        cannotSayWords: string;
        send: (params: { name: string }) => string;
        sees: (params: { name: string; count: number }) => string;
        seesOpen: (params: { count: number; chats: number }) => string;
        sent: string;
        couldNotSay: string;
        hasIt: (params: { name: string }) => string;
        /** The question was given to them: what stands in place of `sends`, `send` and `hasIt`. */
        counts: string;
        sendAnswer: string;
        settled: string;
        openToAnswer: string;
        fromYou: (params: { name: string }) => string;
        waits: string;
    }>;
    help: Readonly<{
        asking: (params: { name: string }) => string;
        looking: (params: { name: string }) => string;
        lookingMayAnswer: (params: { name: string }) => string;
        agentMayAnswer: string;
        has: (params: { name: string }) => string;
        /** The second line: what the person can still do, and what the other one may. */
        youCan: string;
        mayAnswer: string;
        mayOpen: string;
        mayAnswerAndOpen: string;
        waiting: (params: { name: string }) => string;
        /** Accepted, but the message that tells them is missing. */
        untold: (params: { name: string }) => string;
        /** Asking failed after the chat was opened to them. */
        questionNotSent: string;
        sharedSession: (params: { name: string }) => string;
        sharedSessions: (params: { name: string; shared: number; total: number }) => string;
        takingBack: (params: { name: string }) => string;
        failed: (params: { name: string }) => string;
        notConfirmed: (params: { name: string }) => string;
        noAnswer: (params: { name: string }) => string;
        takeBack: string;
        tryAgain: string;
        checkAgain: string;
        askAgain: string;
        askElse: string;
        /** Given away while the asking computer is off. */
        goesOver: (params: { name: string }) => string;
        tellAgain: string;
        use: string;
        kept: string;
    }>;
}>;

export function createAskSomebodyTranslations(copy: AskSomebodyCopy) {
    return { askSomebody: copy };
}
