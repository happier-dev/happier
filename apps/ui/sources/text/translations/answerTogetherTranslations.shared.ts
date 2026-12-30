/**
 * Several questions answered in one go: one at a time, then every answer once more before they go out. `count` is always
 * a number of questions; `name` is the Session that asked.
 */
export type AnswerTogetherCopy = Readonly<{
    open: string;
    resume: string;
    /** The selection bar's verb. */
    together: string;
    title: (params: { count: number }) => string;
    subtitle: string;
    position: (params: { current: number; total: number }) => string;
    openAsker: (params: { name: string }) => string;
    arrived: (params: { count: number }) => string;
    addArrived: string;
    skip: string;
    next: string;
    check: string;
    staysOpen: (params: { count: number }) => string;
    skipped: string;
    include: string;
    waiting: string;
    replaced: string;
    kept: string;
    notConfirmed: string;
    failed: string;
    selectAll: string;
    selectNone: string;
    /** One answer to several questions at once, in the person's own words. */
    say: string;
    sayHint: string;
    sayWho: string;
    /** The one line's own example: the first choices of these questions, joined as a list. */
    sayExample: (params: { examples: string }) => string;
    send: (params: { count: number }) => string;
    /** Every question has its answer: how many, and to whom. `chat` names the one Session when `chats` is 1. */
    goesTo: (params: { count: number; chats: number; chat: string }) => string;
    leaveOut: string;
    sending: string;
    youAnswered: string;
    lookFirst: (params: { name: string }) => string;
    stillHere: string;
    look: string;
    sendAgain: string;
    /** Under **Mark read** and **Dismiss** in the selection's menu. */
    readStays: string;
    dismissOnly: string;
    changeAnswer: string;
    /** Over the Inbox, once who was asked has answered several of its questions. */
    lookedAt: (params: { names: string; count: number; many: boolean }) => string;
    lookedAtHint: string;
    checkAndSend: string;
    /** What the chosen adviser gets, in the person's name; its answer must stay one per numbered question. */
    sayLine: (params: { words: string }) => string;
}>;

export function createAnswerTogetherTranslations(copy: AnswerTogetherCopy) {
    return { answerTogether: copy };
}
